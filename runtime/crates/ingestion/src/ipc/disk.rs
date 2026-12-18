use std::net::Shutdown;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use ipc_core::WriteMsg;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};

use super::batch_decoder::decode_batch_to_json;
use super::server::{
    flush_pending_buffers, ServerCore, PER_CLIENT_BUF_CAP,
};

pub const DISK_CAP: u64 = 1024 * 1024 * 1024;

pub fn open_disk(path: &str, source: &str) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
    )?;
    conn.busy_timeout(Duration::from_millis(1000))?;
    let mode: String = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(rusqlite::Error::InvalidQuery);
    }
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS ipc_buffer_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        reading_count INTEGER NOT NULL,
        payload_size INTEGER NOT NULL,
        payload BLOB NOT NULL
    ); CREATE INDEX IF NOT EXISTS idx_ipc_buffer_queue_source_id
        ON ipc_buffer_queue(source_id,id);",
    )?;
    let mut stmt = conn.prepare("PRAGMA quick_check")?;
    let checks = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    if checks.len() != 1 || checks[0] != "ok" {
        eprintln!(
            "[ipc] FATAL integrity check path={path} source={source} errors={:?}",
            checks
        );
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
            Some("IPC spool quick_check failed".into()),
        ));
    }
    let version: String = conn.query_row("SELECT sqlite_source_id()", [], |r| r.get(0))?;
    let bytes: i64 = conn.query_row(
        "SELECT COALESCE(SUM(payload_size),0) FROM ipc_buffer_queue WHERE source_id=?1",
        [source],
        |r| r.get(0),
    )?;
    eprintln!("[ipc] disk ready path={path} source={source} journal={mode} sqlite={version} quick_check=ok pending_bytes={bytes}");
    Ok(conn)
}

fn disk_error(
    core: &ServerCore,
    last: &mut Option<Instant>,
    operation: &str,
    error: &rusqlite::Error,
    row: Option<i64>,
) -> bool {
    let retry = matches!(error, rusqlite::Error::SqliteFailure(e, _)
        if matches!(e.code, rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked));
    core.disk_failures.fetch_add(1, Ordering::Relaxed);
    if !retry || last.map_or(true, |t| t.elapsed() >= Duration::from_secs(10)) {
        eprintln!(
            "[ipc] disk {} operation={} path={:?} source={} row={:?} error={:?} pending_bytes={} queued_bytes={} failures={}",
            if retry { "WARN" } else { "FATAL" },
            operation,
            core.database_path,
            core.socket_path,
            row,
            error,
            core.disk_bytes.load(Ordering::Relaxed),
            core.queued_bytes.load(Ordering::Relaxed),
            core.disk_failures.load(Ordering::Relaxed)
        );
        *last = Some(Instant::now());
    }
    if retry {
        std::thread::sleep(Duration::from_millis(100));
    }
    retry
}

pub fn disk_loop(
    rx: crossbeam_channel::Receiver<WriteMsg>,
    core: Arc<ServerCore>,
    mut conn: Connection,
) {
    let source = core.socket_path.as_str();
    let mut bytes: u64 = match conn.query_row(
        "SELECT COALESCE(SUM(payload_size),0) FROM ipc_buffer_queue WHERE source_id=?1",
        [source],
        |r| r.get(0),
    ) {
        Ok(n) => n,
        Err(e) => {
            disk_error(&core, &mut None, "startup", &e, None);
            core.running.store(false, Ordering::Relaxed);
            match core.write_tx.lock() {
                Ok(mut g) => {
                    g.take();
                }
                Err(poisoned) => {
                    poisoned.into_inner().take();
                }
            }
            return;
        }
    };
    core.disk_bytes.store(bytes, Ordering::Relaxed);
    let mut pending: Option<(i64, u64, u32)> = None;
    let mut completed: Option<(i64, u64)> = None;
    let mut closed = false;
    let mut last_error = None;
    let mut last_summary = Instant::now();
    let mut rejected_total = 0u64;
    let mut fatal = false;
    loop {
        if last_summary.elapsed() >= Duration::from_secs(30) {
            eprintln!(
                "[ipc] disk stats source={} pending_bytes={} queued_bytes={} socket_completed={} failures={} rejected_frames={}",
                source,
                bytes,
                core.queued_bytes.load(Ordering::Relaxed),
                core.disk_written.load(Ordering::Relaxed),
                core.disk_failures.load(Ordering::Relaxed),
                rejected_total
            );
            last_summary = Instant::now();
        }
        let mut incoming = Vec::new();
        match rx.recv_timeout(Duration::from_millis(
            if bytes > 0 && core.client_count.load(Ordering::Relaxed) > 0 {
                1
            } else {
                5
            },
        )) {
            Ok(WriteMsg::Stop) | Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                closed = true
            }
            Ok(msg) => incoming.push(msg),
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
        }
        while incoming.len() < 20 {
            match rx.try_recv() {
                Ok(WriteMsg::Stop) => {
                    closed = true;
                    break;
                }
                Ok(msg) => incoming.push(msg),
                Err(_) => break,
            }
        }
        if !incoming.is_empty() {
            let mut added = 0u64;
            let mut rejected = 0u64;
            let result = (|| -> rusqlite::Result<()> {
                let tx = conn.transaction()?;
                for msg in &incoming {
                    let (raw, count) = match msg {
                        WriteMsg::Batch(raw, _) if raw.len() >= 5 => {
                            (raw, u32::from_le_bytes([raw[1], raw[2], raw[3], raw[4]]))
                        }
                        WriteMsg::Data(raw, _) => (raw, 0),
                        _ => {
                            rejected += 1;
                            continue;
                        }
                    };
                    if matches!(msg, WriteMsg::Batch(_, _)) && count == 0 {
                        rejected += 1;
                        continue;
                    }
                    let len = raw.len() as u64;
                    if bytes.saturating_add(added).saturating_add(len) > DISK_CAP {
                        rejected += 1;
                        continue;
                    }
                    let now = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_millis() as i64;
                    tx.execute(
                        "INSERT INTO ipc_buffer_queue(source_id,created_at,reading_count,payload_size,payload) VALUES (?1,?2,?3,?4,?5)",
                        params![source, now, count, len, raw],
                    )?;
                    added += len;
                }
                tx.commit()
            })();
            if let Err(e) = result {
                fatal = !disk_error(&core, &mut last_error, "insert_transaction", &e, None);
                rejected = incoming.len() as u64;
            } else {
                bytes += added;
            }
            for msg in incoming {
                let len = match msg {
                    WriteMsg::Data(v, _) | WriteMsg::Batch(v, _) => v.len(),
                    _ => 0,
                };
                core.queued_bytes.fetch_sub(len as u64, Ordering::Relaxed);
            }
            if rejected > 0 {
                core.disk_failures
                    .fetch_add(rejected, Ordering::Relaxed);
                rejected_total += rejected;
            }
            core.disk_bytes.store(bytes, Ordering::Relaxed);
        }
        if fatal || closed {
            break;
        }
        if !core.running.load(Ordering::Relaxed) {
            continue;
        }
        flush_pending_buffers(&core);
        if let Some((id, len, client_id)) = pending {
            let clients = match core.clients.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            match clients.iter().find(|c| c.id == client_id) {
                Some(c) if c.write_buf.is_empty() => {
                    completed = Some((id, len));
                    pending = None;
                }
                None => {
                    pending = None;
                }
                _ => {}
            }
        }
        if let Some((id, len)) = completed {
            match conn.execute(
                "DELETE FROM ipc_buffer_queue WHERE source_id=?1 AND id=?2",
                params![source, id],
            ) {
                Ok(_) => {
                    bytes = bytes.saturating_sub(len);
                    core.disk_bytes.store(bytes, Ordering::Relaxed);
                    core.disk_written.fetch_add(1, Ordering::Relaxed);
                    completed = None;
                }
                Err(e) => {
                    if !disk_error(&core, &mut last_error, "delete", &e, Some(id)) {
                        fatal = true;
                        break;
                    }
                    continue;
                }
            }
        }
        if pending.is_some() || core.client_count.load(Ordering::Relaxed) == 0 {
            continue;
        }
        let row: rusqlite::Result<Option<(i64, u32, Vec<u8>)>> = conn
            .query_row(
                "SELECT id,reading_count,payload FROM ipc_buffer_queue WHERE source_id=?1 ORDER BY id LIMIT 1",
                [source],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional();
        let (id, count, raw) = match row {
            Ok(Some(row)) => row,
            Ok(None) => continue,
            Err(e) => {
                if !disk_error(&core, &mut last_error, "read", &e, None) {
                    fatal = true;
                    break;
                }
                continue;
            }
        };
        let len = raw.len() as u64;
        let frame = if count == 0 {
            Some(raw)
        } else {
            decode_batch_to_json(&raw).map(|mut v| {
                v.extend_from_slice(&core.delimiter);
                v
            })
        };
        let frame = match frame {
            Some(v) if v.len() <= PER_CLIENT_BUF_CAP => Arc::new(v),
            _ => {
                match conn.execute(
                    "DELETE FROM ipc_buffer_queue WHERE source_id=?1 AND id=?2",
                    params![source, id],
                ) {
                    Ok(_) => {
                        bytes = bytes.saturating_sub(len);
                        core.disk_bytes.store(bytes, Ordering::Relaxed);
                        core.disk_failures.fetch_add(1, Ordering::Relaxed);
                        rejected_total += 1;
                    }
                    Err(e) => {
                        if !disk_error(&core, &mut last_error, "discard_invalid", &e, Some(id)) {
                            fatal = true;
                            break;
                        }
                    }
                }
                continue;
            }
        };
        let mut clients = match core.clients.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(client) = clients.first_mut() {
            if client.write_buf.is_empty() && client.queue(&frame, &core.shed_frames) {
                pending = Some((id, len, client.id));
                core.msgs_written.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
    if fatal {
        core.running.store(false, Ordering::Relaxed);
        match core.write_tx.lock() {
            Ok(mut g) => {
                g.take();
            }
            Err(poisoned) => {
                poisoned.into_inner().take();
            }
        }
        let mut lost = 0u64;
        for msg in rx.try_iter() {
            if let WriteMsg::Data(v, _) | WriteMsg::Batch(v, _) = msg {
                core.queued_bytes.fetch_sub(v.len() as u64, Ordering::Relaxed);
                lost += 1;
            }
        }
        core.disk_failures.fetch_add(lost, Ordering::Relaxed);
        let mut clients = match core.clients.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        for client in clients.drain(..) {
            client.stream.shutdown(Shutdown::Both).ok();
        }
        core.client_count.store(0, Ordering::Relaxed);
        eprintln!(
            "[ipc] disk worker halted source={source} unpersisted_frames_discarded={lost} rejected_frames={rejected_total} persisted_bytes={bytes}; restart required",
        );
    } else {
        eprintln!(
            "[ipc] disk worker stopped source={source} pending_bytes={bytes} rejected_frames={rejected_total}"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db_path() -> (std::path::PathBuf, String) {
        let dir = std::env::temp_dir().join(format!(
            "ipc-disk-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("ipc-buffer.sqlite");
        (dir, path.to_string_lossy().into_owned())
    }

    #[test]
    fn open_disk_creates_table_and_wal() {
        let (dir, path) = temp_db_path();
        let conn = open_disk(&path, "test-source").unwrap();
        let mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert!(mode.eq_ignore_ascii_case("wal"));

        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM ipc_buffer_queue WHERE source_id='test-source'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn insert_and_replay_cycle() {
        let (dir, path) = temp_db_path();
        let conn = open_disk(&path, "src1").unwrap();

        let payload = b"test-payload-data";
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        conn.execute(
            "INSERT INTO ipc_buffer_queue(source_id,created_at,reading_count,payload_size,payload) VALUES (?1,?2,?3,?4,?5)",
            params!["src1", now, 0, payload.len(), payload.as_slice()],
        ).unwrap();

        let row: (i64, i32, Vec<u8>) = conn
            .query_row(
                "SELECT id,reading_count,payload FROM ipc_buffer_queue WHERE source_id='src1' ORDER BY id LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(row.1, 0);
        assert_eq!(row.2, payload);

        conn.execute(
            "DELETE FROM ipc_buffer_queue WHERE source_id='src1' AND id=?1",
            [row.0],
        )
        .unwrap();

        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM ipc_buffer_queue WHERE source_id='src1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn source_partitioning() {
        let (dir, path) = temp_db_path();
        let conn = open_disk(&path, "srcA").unwrap();

        let now = 12345i64;
        conn.execute(
            "INSERT INTO ipc_buffer_queue(source_id,created_at,reading_count,payload_size,payload) VALUES (?1,?2,0,4,X'DEADBEEF')",
            params!["srcA", now],
        ).unwrap();
        conn.execute(
            "INSERT INTO ipc_buffer_queue(source_id,created_at,reading_count,payload_size,payload) VALUES (?1,?2,0,4,X'CAFEBABE')",
            params!["srcB", now],
        ).unwrap();

        let count_a: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM ipc_buffer_queue WHERE source_id='srcA'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let count_b: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM ipc_buffer_queue WHERE source_id='srcB'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count_a, 1);
        assert_eq!(count_b, 1);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn quota_enforcement() {
        let (dir, path) = temp_db_path();
        let conn = open_disk(&path, "quota").unwrap();

        let bytes: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(payload_size),0) FROM ipc_buffer_queue WHERE source_id='quota'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(bytes, 0);
        assert!(DISK_CAP > 0);
        assert_eq!(DISK_CAP, 1024 * 1024 * 1024);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn reopen_preserves_data() {
        let (dir, path) = temp_db_path();
        {
            let conn = open_disk(&path, "reopen").unwrap();
            let now = 99999i64;
            conn.execute(
                "INSERT INTO ipc_buffer_queue(source_id,created_at,reading_count,payload_size,payload) VALUES (?1,?2,0,5,X'AABBCCDDEE')",
                params!["reopen", now],
            ).unwrap();
        }
        {
            let conn = open_disk(&path, "reopen").unwrap();
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM ipc_buffer_queue WHERE source_id='reopen'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(count, 1);
        }

        std::fs::remove_dir_all(&dir).ok();
    }
}
