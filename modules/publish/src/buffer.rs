use napi::bindgen_prelude::*;
use napi_derive::napi;
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::Instant;

const TABLE: &str = "message_buffer";
const META_TABLE: &str = "message_buffer_metadata";
const ID_DELETE_CHUNK_SIZE: usize = 500;
const TTL_CACHE_MS: u128 = 10_000;
const PASSIVE_CHECKPOINT_INTERVAL_MS: u128 = 60_000;

const CURRENT_SCHEMA_VERSION: i32 = 2;

struct Migration {
    version: i32,
    sql: &'static str,
}

const MIGRATIONS: &[Migration] = &[
    // v1: initial schema — tables, metadata seed, indexes
    Migration {
        version: 1,
        sql: r#"
CREATE TABLE IF NOT EXISTS message_buffer (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint_name  VARCHAR(255) NOT NULL,
    topic          VARCHAR(500) NOT NULL,
    qos            INTEGER NOT NULL DEFAULT 1,
    payload        TEXT NOT NULL,
    payload_bytes  INTEGER NOT NULL,
    retry_count    INTEGER NOT NULL DEFAULT 0,
    last_retry_at  DATETIME,
    last_error     TEXT,
    created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at     DATETIME NOT NULL,
    msg_id         VARCHAR(255),
    next_retry_at  DATETIME,
    is_critical    INTEGER NOT NULL DEFAULT 0,
    status         VARCHAR(20) NOT NULL DEFAULT 'queued',
    lock_id        VARCHAR(64),
    locked_at      DATETIME
);

CREATE TABLE IF NOT EXISTS message_buffer_metadata (
    key        VARCHAR(100) PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT OR IGNORE INTO message_buffer_metadata (key, value, updated_at) VALUES
    ('max_records',     '10000',                        datetime('now')),
    ('max_bytes',       '52428800',                     datetime('now')),
    ('ttl_hours',       '72',                           datetime('now')),
    ('last_cleanup_at', '1970-01-01T00:00:00.000Z',    datetime('now')),
    ('total_buffered',  '0',                            datetime('now')),
    ('total_flushed',   '0',                            datetime('now')),
    ('total_dropped',   '0',                            datetime('now'));

CREATE INDEX IF NOT EXISTS idx_message_buffer_endpoint_name ON message_buffer (endpoint_name);
CREATE INDEX IF NOT EXISTS idx_message_buffer_expires_at ON message_buffer (expires_at);
CREATE INDEX IF NOT EXISTS idx_message_buffer_lock_id ON message_buffer (lock_id);
CREATE INDEX IF NOT EXISTS idx_message_buffer_lock_recovery ON message_buffer (status, locked_at);
CREATE INDEX IF NOT EXISTS idx_message_buffer_ready ON message_buffer (status, next_retry_at, created_at);
CREATE INDEX IF NOT EXISTS idx_message_buffer_status_lock_created ON message_buffer (status, lock_id, created_at);
CREATE INDEX IF NOT EXISTS idx_message_buffer_status_retry ON message_buffer (status, next_retry_at);
CREATE INDEX IF NOT EXISTS message_buffer_created_at_index ON message_buffer (created_at);
CREATE INDEX IF NOT EXISTS message_buffer_endpoint_name_created_at_index ON message_buffer (endpoint_name, created_at);
CREATE INDEX IF NOT EXISTS message_buffer_is_critical_index ON message_buffer (is_critical);
CREATE INDEX IF NOT EXISTS message_buffer_msg_id_index ON message_buffer (msg_id);
"#,
    },
    // v2: add destination_id column for per-destination buffer partitioning
    Migration {
        version: 2,
        sql: r#"
ALTER TABLE message_buffer ADD COLUMN destination_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_message_buffer_destination_id ON message_buffer (destination_id);
CREATE INDEX IF NOT EXISTS idx_message_buffer_dest_status ON message_buffer (destination_id, status, next_retry_at, created_at);
UPDATE message_buffer SET destination_id = CAST(REPLACE(endpoint_name, 'ext-dest-', '') AS INTEGER) WHERE endpoint_name LIKE 'ext-dest-%';
"#,
    },
];

fn has_column(conn: &Connection, table: &str, column: &str) -> bool {
    conn.query_row(
        &format!("SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name = '{column}'"),
        [],
        |r| r.get::<_, i64>(0),
    )
    .unwrap_or(0)
        > 0
}

fn run_migrations(conn: &Connection) -> std::result::Result<(), String> {
    let mut current_version: i32 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap_or(0);

    // Detect databases created before the migration system: tables exist but user_version is 0.
    // Stamp them at v1 so v1 DDL (all IF NOT EXISTS) is a harmless no-op and v2+ runs normally.
    if current_version == 0 {
        let table_exists: bool = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='message_buffer'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0)
            > 0;

        if table_exists {
            // Pre-migration DB. If destination_id already exists (from ad-hoc migration), stamp v2.
            current_version = if has_column(conn, "message_buffer", "destination_id") { 2 } else { 1 };
            conn.execute_batch(&format!("PRAGMA user_version = {current_version}"))
                .map_err(|e| format!("Failed to stamp existing DB at v{current_version}: {e}"))?;
        }
    }

    if current_version >= CURRENT_SCHEMA_VERSION {
        return Ok(());
    }

    for migration in MIGRATIONS {
        if migration.version > current_version {
            conn.execute_batch(migration.sql)
                .map_err(|e| format!("Migration v{} failed: {e}", migration.version))?;
            conn.execute_batch(&format!("PRAGMA user_version = {}", migration.version))
                .map_err(|e| format!("Failed to set user_version to {}: {e}", migration.version))?;
        }
    }

    Ok(())
}

// ── Serde types for JSON exchange with Node.js ──────────────────────────────

#[derive(Deserialize)]
struct EnqueueInput {
    endpoint_name: String,
    topic: String,
    qos: Option<i32>,
    payload: String,
    msg_id: Option<String>,
    is_critical: Option<i32>,
    payload_bytes: i64,
    destination_id: Option<i32>,
    ttl_hours: Option<i64>,
}

#[derive(Deserialize)]
struct DequeueScope {
    exact: Option<String>,
    #[serde(rename = "excludePrefix")]
    exclude_prefix: Option<String>,
    #[serde(rename = "destinationId")]
    destination_id: Option<i32>,
    #[serde(rename = "iotisticaOnly")]
    iotistica_only: Option<bool>,
}

#[derive(Serialize)]
struct BufferRecord {
    id: i64,
    endpoint_name: String,
    topic: String,
    qos: i32,
    payload: String,
    msg_id: Option<String>,
    is_critical: i32,
    status: String,
    lock_id: Option<String>,
    locked_at: Option<String>,
    payload_bytes: i64,
    retry_count: i32,
    last_retry_at: Option<String>,
    next_retry_at: Option<String>,
    last_error: Option<String>,
    created_at: String,
    expires_at: String,
    destination_id: Option<i32>,
}

#[derive(Serialize)]
struct BufferStats {
    current_count: i64,
    current_bytes: i64,
    total_buffered: i64,
    total_flushed: i64,
    total_dropped: i64,
    oldest_record_age_hours: Option<i64>,
}

#[derive(Serialize)]
struct QueueStats {
    count: i64,
    bytes: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AdmissionDecision {
    can_accept: bool,
    current_count: i64,
    current_bytes: i64,
    max_records: i64,
    max_bytes: i64,
    projected_count: i64,
    projected_bytes: i64,
    exceeds_count: bool,
    exceeds_bytes: bool,
}

// ── Internal state held alongside the connection ────────────────────────────

struct BufferInner {
    conn: Connection,
    ttl_cache_hours: Option<i64>,
    ttl_cache_at: Option<Instant>,
    last_checkpoint: Instant,
}

// ── NativeBufferStore ───────────────────────────────────────────────────────

#[napi]
pub struct NativeBufferStore {
    inner: Arc<Mutex<BufferInner>>,
}

#[napi]
impl NativeBufferStore {
    #[napi(constructor)]
    pub fn new(database_path: String) -> Result<Self> {
        let conn = Connection::open(&database_path)
            .map_err(|e| Error::from_reason(format!("Failed to open buffer DB: {e}")))?;

        conn.execute_batch(
            "PRAGMA busy_timeout = 15000;\
             PRAGMA journal_mode = WAL;\
             PRAGMA synchronous = NORMAL;\
             PRAGMA foreign_keys = ON;",
        )
        .map_err(|e| Error::from_reason(format!("Buffer DB pragmas failed: {e}")))?;

        run_migrations(&conn)
            .map_err(|e| Error::from_reason(format!("Buffer DB migration failed: {e}")))?;

        // Integrity check
        let ok: String = conn
            .query_row("PRAGMA quick_check", [], |r| r.get(0))
            .map_err(|e| Error::from_reason(format!("quick_check failed: {e}")))?;
        if ok != "ok" {
            return Err(Error::from_reason(format!(
                "Buffer DB corruption detected: {ok}"
            )));
        }

        // Startup WAL checkpoint
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .map_err(|e| Error::from_reason(format!("WAL checkpoint failed: {e}")))?;

        Ok(Self {
            inner: Arc::new(Mutex::new(BufferInner {
                conn,
                ttl_cache_hours: None,
                ttl_cache_at: None,
                last_checkpoint: Instant::now(),
            })),
        })
    }

    #[napi]
    pub async fn enqueue(&self, record_json: String) -> Result<f64> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let input: EnqueueInput = serde_json::from_str(&record_json)
                .map_err(|e| Error::from_reason(format!("JSON parse: {e}")))?;
            let id = insert_record(&mut guard, &input, "queued", None, None)?;
            Ok(id as f64)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn enqueue_claimed(
        &self,
        record_json: String,
        lock_id: String,
        locked_at_iso: Option<String>,
    ) -> Result<f64> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let input: EnqueueInput = serde_json::from_str(&record_json)
                .map_err(|e| Error::from_reason(format!("JSON parse: {e}")))?;
            let locked_at = locked_at_iso.unwrap_or_else(now_iso);
            let id = insert_record(&mut guard, &input, "sending", Some(&lock_id), Some(&locked_at))?;
            Ok(id as f64)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn dequeue_ready(
        &self,
        limit: u32,
        lock_timeout_ms: f64,
        max_retries: Option<u32>,
        scope_json: Option<String>,
    ) -> Result<String> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            if limit == 0 {
                return Ok("[]".to_string());
            }

            let scope: Option<DequeueScope> = match scope_json {
                Some(ref s) => serde_json::from_str(s).ok(),
                None => None,
            };

            let now = now_iso();
            let lock_id = format!("{}-{:08x}", epoch_ms(), rand_hex());
            let lock_cutoff = iso_minus_ms(&now, lock_timeout_ms as i64);
            let scope_exact = scope.as_ref().and_then(|s| s.exact.as_deref());
            let scope_exclude = scope
                .as_ref()
                .and_then(|s| s.exclude_prefix.as_deref())
                .map(|p| format!("{p}%"));
            let scope_dest_id = scope.as_ref().and_then(|s| s.destination_id);
            let scope_iotistica = scope.as_ref().and_then(|s| s.iotistica_only).unwrap_or(false);

            let tx = guard.conn.transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|e| Error::from_reason(format!("BEGIN: {e}")))?;

            let ids = select_candidate_ids(
                &tx,
                &lock_cutoff,
                &now,
                max_retries,
                scope_exact,
                scope_exclude.as_deref(),
                scope_dest_id,
                scope_iotistica,
                limit,
            )?;

            if ids.is_empty() {
                tx.commit().map_err(|e| Error::from_reason(format!("COMMIT: {e}")))?;
                return Ok("[]".to_string());
            }

            let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let update_sql = format!(
                "UPDATE {TABLE} SET status='sending', lock_id=?, locked_at=? \
                 WHERE id IN ({placeholders}) \
                 AND ((status='queued' AND lock_id IS NULL) OR (status='sending' AND locked_at < ?))"
            );
            let mut update_params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
            update_params.push(Box::new(lock_id.clone()));
            update_params.push(Box::new(now.clone()));
            for id in &ids {
                update_params.push(Box::new(*id));
            }
            update_params.push(Box::new(lock_cutoff.clone()));
            let param_refs: Vec<&dyn rusqlite::types::ToSql> =
                update_params.iter().map(|b| b.as_ref()).collect();

            let updated = tx
                .execute(&update_sql, param_refs.as_slice())
                .map_err(|e| Error::from_reason(format!("UPDATE lock: {e}")))?;

            if updated == 0 {
                tx.commit().map_err(|e| Error::from_reason(format!("COMMIT: {e}")))?;
                return Ok("[]".to_string());
            }

            let records = {
                let select_sql = format!(
                    "SELECT * FROM {TABLE} WHERE lock_id=?1 AND status='sending' ORDER BY created_at ASC"
                );
                let mut stmt = tx
                    .prepare(&select_sql)
                    .map_err(|e| Error::from_reason(format!("SELECT locked: {e}")))?;
                let rows = stmt
                    .query_map([&lock_id], map_record_row)
                    .map_err(|e| Error::from_reason(format!("query_map: {e}")))?;

                let mut out = Vec::new();
                for row in rows {
                    out.push(row.map_err(|e| Error::from_reason(format!("row: {e}")))?);
                }
                out
            };

            tx.commit()
                .map_err(|e| Error::from_reason(format!("COMMIT: {e}")))?;

            serde_json::to_string(&records)
                .map_err(|e| Error::from_reason(format!("JSON serialize: {e}")))
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn delete_by_ids(&self, ids_json: String) -> Result<u32> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let ids: Vec<i64> = serde_json::from_str(&ids_json)
                .map_err(|e| Error::from_reason(format!("JSON parse: {e}")))?;
            if ids.is_empty() {
                return Ok(0u32);
            }
            let deleted = delete_ids_chunked(&guard.conn, &ids)?;
            if deleted > 0 {
                increment_metric(&guard.conn, "total_flushed", deleted as i64)?;
                checkpoint_if_due(&mut guard);
            }
            Ok(deleted as u32)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn mark_retry_failed(
        &self,
        id: f64,
        error: String,
        next_retry_at_iso: Option<String>,
    ) -> Result<()> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let truncated_error = if error.len() > 500 { &error[..500] } else { &error };
            guard
                .conn
                .execute(
                    &format!(
                        "UPDATE {TABLE} SET retry_count=retry_count+1, last_retry_at=?1, \
                         last_error=?2, next_retry_at=?3, status='queued', \
                         lock_id=NULL, locked_at=NULL WHERE id=?4"
                    ),
                    params![now_iso(), truncated_error, next_retry_at_iso, id as i64],
                )
                .map_err(|e| Error::from_reason(format!("markRetryFailed: {e}")))?;
            Ok(())
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn drop_by_ids(&self, ids_json: String) -> Result<u32> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let ids: Vec<i64> = serde_json::from_str(&ids_json)
                .map_err(|e| Error::from_reason(format!("JSON parse: {e}")))?;
            if ids.is_empty() {
                return Ok(0u32);
            }
            let deleted = delete_ids_chunked(&guard.conn, &ids)?;
            if deleted > 0 {
                increment_metric(&guard.conn, "total_dropped", deleted as i64)?;
            }
            Ok(deleted as u32)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn delete_oldest(&self, limit: u32, preserve_critical: bool) -> Result<u32> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            if limit == 0 {
                return Ok(0u32);
            }
            let deleted = delete_oldest_impl(&guard.conn, limit as i64, preserve_critical)?;
            Ok(deleted as u32)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn cleanup_expired(
        &self,
        max_retries: Option<u32>,
        lock_timeout_ms: f64,
    ) -> Result<u32> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let deleted = cleanup_expired_impl(&mut guard.conn, max_retries, lock_timeout_ms as i64)?;
            Ok(deleted as u32)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn get_stats(&self) -> Result<String> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let stats = get_stats_impl(&guard.conn)?;
            serde_json::to_string(&stats)
                .map_err(|e| Error::from_reason(format!("JSON: {e}")))
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn get_explorer_destination_queue(&self) -> Result<String> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let (count, bytes) = guard
                .conn
                .query_row(
                    &format!(
                        "SELECT COUNT(*) AS c, COALESCE(SUM(payload_bytes),0) AS b \
                         FROM {TABLE} WHERE destination_id IS NOT NULL"
                    ),
                    [],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
                )
                .map_err(|e| Error::from_reason(format!("query: {e}")))?;
            serde_json::to_string(&QueueStats { count, bytes })
                .map_err(|e| Error::from_reason(format!("JSON: {e}")))
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn can_accept_message(&self, payload_bytes: f64) -> Result<String> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let decision = can_accept_impl(&guard.conn, payload_bytes as i64)?;
            serde_json::to_string(&decision)
                .map_err(|e| Error::from_reason(format!("JSON: {e}")))
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn clear(&self) -> Result<()> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            guard
                .conn
                .execute(&format!("DELETE FROM {TABLE}"), [])
                .map_err(|e| Error::from_reason(format!("clear: {e}")))?;
            guard
                .conn
                .execute(&format!("DELETE FROM {META_TABLE}"), [])
                .map_err(|e| Error::from_reason(format!("clear meta: {e}")))?;
            Ok(())
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn get_by_endpoint(&self, endpoint_name: String, limit: u32) -> Result<String> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            if limit == 0 {
                return Ok("[]".to_string());
            }
            let sql = format!(
                "SELECT * FROM {TABLE} WHERE endpoint_name=?1 ORDER BY created_at DESC LIMIT ?2"
            );
            let mut stmt = guard
                .conn
                .prepare(&sql)
                .map_err(|e| Error::from_reason(format!("prepare: {e}")))?;
            let rows = stmt
                .query_map(params![endpoint_name, limit], map_record_row)
                .map_err(|e| Error::from_reason(format!("query: {e}")))?;
            let mut records = Vec::new();
            for row in rows {
                records.push(row.map_err(|e| Error::from_reason(format!("row: {e}")))?);
            }
            serde_json::to_string(&records)
                .map_err(|e| Error::from_reason(format!("JSON: {e}")))
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn delete_by_destination(&self, destination_id: i32) -> Result<u32> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let deleted = guard
                .conn
                .execute(
                    &format!("DELETE FROM {TABLE} WHERE destination_id = ?1"),
                    params![destination_id],
                )
                .map_err(|e| Error::from_reason(format!("delete_by_destination: {e}")))?;
            if deleted > 0 {
                increment_metric(&guard.conn, "total_dropped", deleted as i64)?;
                checkpoint_if_due(&mut guard);
            }
            Ok(deleted as u32)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn get_stats_by_destination(&self, destination_id: i32) -> Result<String> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let (count, bytes) = guard
                .conn
                .query_row(
                    &format!(
                        "SELECT COUNT(*), COALESCE(SUM(payload_bytes),0) FROM {TABLE} WHERE destination_id = ?1"
                    ),
                    params![destination_id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
                )
                .map_err(|e| Error::from_reason(format!("stats_by_destination: {e}")))?;
            serde_json::to_string(&QueueStats { count, bytes })
                .map_err(|e| Error::from_reason(format!("JSON: {e}")))
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn wal_checkpoint(&self) -> Result<()> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            checkpoint_if_due(&mut guard);
            Ok(())
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn shutdown(&self) -> Result<()> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            guard
                .conn
                .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
                .map_err(|e| Error::from_reason(format!("shutdown checkpoint: {e}")))?;
            Ok(())
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn increment_dropped(&self, amount: Option<u32>) -> Result<()> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let amt = amount.unwrap_or(1) as i64;
            if amt > 0 {
                increment_metric(&guard.conn, "total_dropped", amt)?;
            }
            Ok(())
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }
}

// ── Free functions (run on blocking thread, hold lock) ──────────────────────

fn insert_record(
    inner: &mut BufferInner,
    input: &EnqueueInput,
    status: &str,
    lock_id: Option<&str>,
    locked_at_iso: Option<&str>,
) -> Result<i64> {
    let ttl_hours = input.ttl_hours.unwrap_or_else(|| get_ttl_hours(inner));
    let payload_bytes = if input.payload_bytes > 0 {
        input.payload_bytes
    } else {
        input.payload.len() as i64
    };
    let created_at = now_iso();
    let expires_at = iso_plus_hours(&created_at, ttl_hours);

    let tx = inner
        .conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| Error::from_reason(format!("BEGIN: {e}")))?;

    let rowid = {
        tx.execute(
            &format!(
                "INSERT INTO {TABLE} (endpoint_name, topic, qos, payload, msg_id, is_critical, \
                 status, lock_id, locked_at, payload_bytes, retry_count, next_retry_at, \
                 created_at, expires_at, destination_id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,0,NULL,?11,?12,?13)"
            ),
            params![
                input.endpoint_name,
                input.topic,
                input.qos.unwrap_or(1),
                input.payload,
                input.msg_id,
                input.is_critical.unwrap_or(0),
                status,
                lock_id,
                locked_at_iso,
                payload_bytes,
                created_at,
                expires_at,
                input.destination_id,
            ],
        )
        .map_err(|e| Error::from_reason(format!("INSERT: {e}")))?;
        tx.last_insert_rowid()
    };

    increment_metric_tx(&tx, "total_buffered", 1)?;
    enforce_quotas_tx(&tx)?;

    tx.commit()
        .map_err(|e| Error::from_reason(format!("COMMIT: {e}")))?;

    Ok(rowid)
}

fn select_candidate_ids(
    conn: &Connection,
    lock_cutoff: &str,
    now: &str,
    max_retries: Option<u32>,
    scope_exact: Option<&str>,
    scope_exclude_pattern: Option<&str>,
    scope_destination_id: Option<i32>,
    scope_iotistica_only: bool,
    limit: u32,
) -> Result<Vec<i64>> {
    let sql = format!(
        "SELECT id FROM {TABLE} \
         WHERE ((status='queued' AND lock_id IS NULL) OR (status='sending' AND locked_at < ?1)) \
         AND (next_retry_at IS NULL OR next_retry_at <= ?2) \
         AND (?3 IS NULL OR retry_count < ?3) \
         AND expires_at > ?2 \
         AND (?4 IS NULL OR endpoint_name = ?4) \
         AND (?5 IS NULL OR endpoint_name NOT LIKE ?5) \
         AND (?6 IS NULL OR destination_id = ?6) \
         AND (?7 = 0 OR destination_id IS NULL) \
         ORDER BY created_at ASC LIMIT ?8"
    );
    let max_r: Option<i64> = max_retries.map(|v| v as i64);
    let iotistica_flag: i32 = if scope_iotistica_only { 1 } else { 0 };
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| Error::from_reason(format!("prepare candidates: {e}")))?;
    let rows = stmt
        .query_map(
            params![lock_cutoff, now, max_r, scope_exact, scope_exclude_pattern, scope_destination_id, iotistica_flag, limit],
            |r| r.get::<_, i64>(0),
        )
        .map_err(|e| Error::from_reason(format!("query candidates: {e}")))?;
    let mut ids = Vec::new();
    for row in rows {
        ids.push(row.map_err(|e| Error::from_reason(format!("row: {e}")))?);
    }
    Ok(ids)
}

fn map_record_row(row: &rusqlite::Row) -> rusqlite::Result<BufferRecord> {
    Ok(BufferRecord {
        id: row.get("id")?,
        endpoint_name: row.get("endpoint_name")?,
        topic: row.get("topic")?,
        qos: row.get("qos")?,
        payload: row.get("payload")?,
        msg_id: row.get("msg_id")?,
        is_critical: row.get("is_critical")?,
        status: row.get("status")?,
        lock_id: row.get("lock_id")?,
        locked_at: row.get("locked_at")?,
        payload_bytes: row.get("payload_bytes")?,
        retry_count: row.get("retry_count")?,
        last_retry_at: row.get("last_retry_at")?,
        next_retry_at: row.get("next_retry_at")?,
        last_error: row.get("last_error")?,
        created_at: row.get("created_at")?,
        expires_at: row.get("expires_at")?,
        destination_id: row.get("destination_id")?,
    })
}

fn delete_ids_chunked(conn: &Connection, ids: &[i64]) -> Result<usize> {
    let mut total = 0usize;
    for chunk in ids.chunks(ID_DELETE_CHUNK_SIZE) {
        let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!("DELETE FROM {TABLE} WHERE id IN ({placeholders})");
        let params: Vec<Box<dyn rusqlite::types::ToSql>> =
            chunk.iter().map(|id| Box::new(*id) as Box<dyn rusqlite::types::ToSql>).collect();
        let refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|b| b.as_ref()).collect();
        total += conn
            .execute(&sql, refs.as_slice())
            .map_err(|e| Error::from_reason(format!("DELETE chunk: {e}")))?;
    }
    Ok(total)
}

fn increment_metric(conn: &Connection, key: &str, amount: i64) -> Result<()> {
    conn.execute(
        &format!(
            "INSERT INTO {META_TABLE} (key, value, updated_at) VALUES (?1, CAST(?2 AS TEXT), ?3) \
             ON CONFLICT(key) DO UPDATE SET \
             value = CAST(COALESCE(CAST({META_TABLE}.value AS INTEGER),0) + \
             COALESCE(CAST(excluded.value AS INTEGER),0) AS TEXT), \
             updated_at = excluded.updated_at"
        ),
        params![key, amount, now_iso()],
    )
    .map_err(|e| Error::from_reason(format!("increment_metric: {e}")))?;
    Ok(())
}

fn increment_metric_tx(tx: &Transaction, key: &str, amount: i64) -> Result<()> {
    tx.execute(
        &format!(
            "INSERT INTO {META_TABLE} (key, value, updated_at) VALUES (?1, CAST(?2 AS TEXT), ?3) \
             ON CONFLICT(key) DO UPDATE SET \
             value = CAST(COALESCE(CAST({META_TABLE}.value AS INTEGER),0) + \
             COALESCE(CAST(excluded.value AS INTEGER),0) AS TEXT), \
             updated_at = excluded.updated_at"
        ),
        params![key, amount, now_iso()],
    )
    .map_err(|e| Error::from_reason(format!("increment_metric_tx: {e}")))?;
    Ok(())
}

fn get_metric(conn: &Connection, key: &str) -> i64 {
    conn.query_row(
        &format!("SELECT value FROM {META_TABLE} WHERE key=?1"),
        [key],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .and_then(|v| v.parse::<i64>().ok())
    .unwrap_or(0)
}

fn get_ttl_hours(inner: &mut BufferInner) -> i64 {
    if let (Some(hours), Some(at)) = (inner.ttl_cache_hours, inner.ttl_cache_at) {
        if at.elapsed().as_millis() < TTL_CACHE_MS {
            return hours;
        }
    }
    let hours = get_metric(&inner.conn, "ttl_hours").max(1);
    inner.ttl_cache_hours = Some(hours);
    inner.ttl_cache_at = Some(Instant::now());
    hours
}

fn enforce_quotas_tx(tx: &Transaction) -> Result<()> {
    let max_records = get_metric_tx(tx, "max_records");
    let max_bytes = get_metric_tx(tx, "max_bytes");

    let (mut count, mut bytes) = queue_count_bytes_tx(tx)?;
    let mut total_deleted = 0i64;

    while count > max_records {
        let excess = (count - max_records).max(1);
        let fetch = (excess * 3).max(100);
        let candidates = fetch_oldest_queued_tx(tx, fetch)?;
        if candidates.is_empty() {
            break;
        }
        let mut ids = Vec::new();
        for c in &candidates {
            if ids.len() as i64 >= excess {
                break;
            }
            if is_critical(c.2, &c.3) {
                continue;
            }
            ids.push(c.0);
        }
        if ids.is_empty() {
            break;
        }
        total_deleted += delete_ids_in_tx(tx, &ids)? as i64;
        let (c, b) = queue_count_bytes_tx(tx)?;
        count = c;
        bytes = b;
    }

    while bytes > max_bytes {
        let avg = if count > 0 { (bytes / count).max(1) } else { 1 };
        let needed = ((bytes - max_bytes) / avg).max(1);
        let fetch = (needed * 3).max(100);
        let candidates = fetch_oldest_queued_tx(tx, fetch)?;
        if candidates.is_empty() {
            break;
        }
        let mut ids = Vec::new();
        let mut bytes_removed = 0i64;
        for c in &candidates {
            if bytes - bytes_removed <= max_bytes {
                break;
            }
            if is_critical(c.2, &c.3) {
                continue;
            }
            ids.push(c.0);
            bytes_removed += c.1;
        }
        if ids.is_empty() {
            break;
        }
        total_deleted += delete_ids_in_tx(tx, &ids)? as i64;
        count = (count - ids.len() as i64).max(0);
        bytes = (bytes - bytes_removed).max(0);
    }

    if total_deleted > 0 {
        increment_metric_tx(tx, "total_dropped", total_deleted)?;
    }
    Ok(())
}

fn get_metric_tx(tx: &Transaction, key: &str) -> i64 {
    tx.query_row(
        &format!("SELECT value FROM {META_TABLE} WHERE key=?1"),
        [key],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .and_then(|v| v.parse::<i64>().ok())
    .unwrap_or(0)
}

fn queue_count_bytes_tx(tx: &Transaction) -> Result<(i64, i64)> {
    tx.query_row(
        &format!("SELECT COUNT(*), COALESCE(SUM(payload_bytes),0) FROM {TABLE}"),
        [],
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
    )
    .map_err(|e| Error::from_reason(format!("count/bytes: {e}")))
}

// Returns (id, payload_bytes, is_critical, topic)
fn fetch_oldest_queued_tx(tx: &Transaction, limit: i64) -> Result<Vec<(i64, i64, i32, String)>> {
    let sql = format!(
        "SELECT id, payload_bytes, is_critical, topic FROM {TABLE} \
         WHERE status='queued' AND lock_id IS NULL ORDER BY created_at ASC LIMIT ?1"
    );
    let mut stmt = tx
        .prepare(&sql)
        .map_err(|e| Error::from_reason(format!("prepare oldest: {e}")))?;
    let rows = stmt
        .query_map([limit], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i32>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(|e| Error::from_reason(format!("query oldest: {e}")))?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| Error::from_reason(format!("row: {e}")))?);
    }
    Ok(result)
}

fn delete_ids_in_tx(tx: &Transaction, ids: &[i64]) -> Result<usize> {
    let mut total = 0usize;
    for chunk in ids.chunks(ID_DELETE_CHUNK_SIZE) {
        let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!("DELETE FROM {TABLE} WHERE id IN ({placeholders})");
        let params: Vec<Box<dyn rusqlite::types::ToSql>> =
            chunk.iter().map(|id| Box::new(*id) as Box<dyn rusqlite::types::ToSql>).collect();
        let refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|b| b.as_ref()).collect();
        total += tx
            .execute(&sql, refs.as_slice())
            .map_err(|e| Error::from_reason(format!("DELETE tx chunk: {e}")))?;
    }
    Ok(total)
}

fn is_critical(is_critical_flag: i32, topic: &str) -> bool {
    is_critical_flag == 1 || topic.starts_with("alerts/") || topic.starts_with("events/")
}

fn delete_oldest_impl(conn: &Connection, limit: i64, preserve_critical: bool) -> Result<usize> {
    let fetch = (limit * 3).max(limit);
    let sql = format!(
        "SELECT id, topic, is_critical FROM {TABLE} \
         WHERE status='queued' AND lock_id IS NULL ORDER BY created_at ASC LIMIT ?1"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| Error::from_reason(format!("prepare: {e}")))?;
    let rows = stmt
        .query_map([fetch], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i32>(2)?))
        })
        .map_err(|e| Error::from_reason(format!("query: {e}")))?;

    let mut ids = Vec::new();
    for row in rows {
        if ids.len() as i64 >= limit {
            break;
        }
        let (id, topic, crit) = row.map_err(|e| Error::from_reason(format!("row: {e}")))?;
        if preserve_critical && is_critical(crit, &topic) {
            continue;
        }
        ids.push(id);
    }

    if ids.is_empty() {
        return Ok(0);
    }

    let deleted = delete_ids_chunked(conn, &ids)?;
    if deleted > 0 {
        increment_metric(conn, "total_dropped", deleted as i64)?;
    }
    Ok(deleted)
}

fn cleanup_expired_impl(
    conn: &mut Connection,
    max_retries: Option<u32>,
    lock_timeout_ms: i64,
) -> Result<usize> {
    let locked_cutoff = iso_minus_ms(&now_iso(), lock_timeout_ms);
    let retry_future_cutoff_ms = 30 * 24 * 60 * 60 * 1000i64;
    let retry_future_cutoff = iso_plus_ms(&now_iso(), retry_future_cutoff_ms);
    let now = now_iso();

    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| Error::from_reason(format!("BEGIN: {e}")))?;

    // Recover orphaned locks
    tx.execute(
        &format!(
            "UPDATE {TABLE} SET status='queued', lock_id=NULL, locked_at=NULL \
             WHERE status='sending' AND locked_at < ?1"
        ),
        [&locked_cutoff],
    )
    .map_err(|e| Error::from_reason(format!("recover locks: {e}")))?;

    // Sanitize bad next_retry_at
    tx.execute(
        &format!(
            "UPDATE {TABLE} SET next_retry_at=NULL, \
             last_error=COALESCE(last_error,'') || ' | retry_at_sanitized' \
             WHERE status='queued' AND next_retry_at > ?1"
        ),
        [&retry_future_cutoff],
    )
    .map_err(|e| Error::from_reason(format!("sanitize retry: {e}")))?;

    let deleted = if let Some(mr) = max_retries {
        tx.execute(
            &format!("DELETE FROM {TABLE} WHERE expires_at < ?1 OR retry_count >= ?2"),
            params![now, mr],
        )
        .map_err(|e| Error::from_reason(format!("delete expired: {e}")))?
    } else {
        tx.execute(
            &format!("DELETE FROM {TABLE} WHERE expires_at < ?1"),
            [&now],
        )
        .map_err(|e| Error::from_reason(format!("delete expired: {e}")))?
    };

    if deleted > 0 {
        increment_metric_tx(&tx, "total_dropped", deleted as i64)?;
        tx.execute(
            &format!(
                "INSERT INTO {META_TABLE} (key, value, updated_at) VALUES ('last_cleanup_at', ?1, ?1) \
                 ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at"
            ),
            [&now],
        )
        .map_err(|e| Error::from_reason(format!("set last_cleanup: {e}")))?;
    }

    tx.commit()
        .map_err(|e| Error::from_reason(format!("COMMIT: {e}")))?;

    Ok(deleted)
}

fn get_stats_impl(conn: &Connection) -> Result<BufferStats> {
    let (count, bytes) = conn
        .query_row(
            &format!("SELECT COUNT(*), COALESCE(SUM(payload_bytes),0) FROM {TABLE}"),
            [],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        )
        .map_err(|e| Error::from_reason(format!("stats count: {e}")))?;

    let oldest_age = conn
        .query_row(
            &format!("SELECT created_at FROM {TABLE} ORDER BY created_at ASC LIMIT 1"),
            [],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .and_then(|ts| {
            let now = epoch_ms();
            parse_iso_to_epoch_ms(&ts).map(|created| {
                let age_ms = now.saturating_sub(created);
                (age_ms / (1000 * 60 * 60)) as i64
            })
        });

    Ok(BufferStats {
        current_count: count,
        current_bytes: bytes,
        total_buffered: get_metric(conn, "total_buffered"),
        total_flushed: get_metric(conn, "total_flushed"),
        total_dropped: get_metric(conn, "total_dropped"),
        oldest_record_age_hours: oldest_age,
    })
}

fn can_accept_impl(conn: &Connection, payload_bytes: i64) -> Result<AdmissionDecision> {
    let (count, bytes) = conn
        .query_row(
            &format!("SELECT COUNT(*), COALESCE(SUM(payload_bytes),0) FROM {TABLE}"),
            [],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        )
        .map_err(|e| Error::from_reason(format!("count: {e}")))?;

    let max_records = get_metric(conn, "max_records");
    let max_bytes = get_metric(conn, "max_bytes");
    let sanitized = payload_bytes.max(0);
    let projected_count = count + 1;
    let projected_bytes = bytes + sanitized;

    Ok(AdmissionDecision {
        can_accept: projected_count <= max_records && projected_bytes <= max_bytes,
        current_count: count,
        current_bytes: bytes,
        max_records,
        max_bytes,
        projected_count,
        projected_bytes,
        exceeds_count: projected_count > max_records,
        exceeds_bytes: projected_bytes > max_bytes,
    })
}

fn checkpoint_if_due(inner: &mut BufferInner) {
    if inner.last_checkpoint.elapsed().as_millis() < PASSIVE_CHECKPOINT_INTERVAL_MS {
        return;
    }
    inner.last_checkpoint = Instant::now();
    let _ = inner.conn.execute_batch("PRAGMA wal_checkpoint(PASSIVE)");
}

// ── Time helpers ────────────────────────────────────────────────────────────

fn now_iso() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let d = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = d.as_secs();
    let millis = d.subsec_millis();

    let (year, month, day, hour, min, sec) = epoch_to_parts(secs);
    format!(
        "{year:04}-{month:02}-{day:02}T{hour:02}:{min:02}:{sec:02}.{millis:03}Z"
    )
}

fn epoch_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn rand_hex() -> u32 {
    use std::time::{SystemTime, UNIX_EPOCH};
    let d = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    (d.subsec_nanos() ^ 0xDEAD_BEEF) & 0xFFFF_FFFF
}

fn iso_plus_hours(iso: &str, hours: i64) -> String {
    if let Some(ms) = parse_iso_to_epoch_ms(iso) {
        let new_ms = ms + hours * 3_600_000;
        epoch_ms_to_iso(new_ms)
    } else {
        iso.to_string()
    }
}

fn iso_minus_ms(iso: &str, millis: i64) -> String {
    if let Some(ms) = parse_iso_to_epoch_ms(iso) {
        epoch_ms_to_iso(ms - millis)
    } else {
        iso.to_string()
    }
}

fn iso_plus_ms(iso: &str, millis: i64) -> String {
    if let Some(ms) = parse_iso_to_epoch_ms(iso) {
        epoch_ms_to_iso(ms + millis)
    } else {
        iso.to_string()
    }
}

fn epoch_ms_to_iso(ms: i64) -> String {
    let secs = (ms / 1000) as u64;
    let frac = (ms % 1000).unsigned_abs() as u32;
    let (y, mo, d, h, mi, s) = epoch_to_parts(secs);
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{frac:03}Z")
}

fn parse_iso_to_epoch_ms(iso: &str) -> Option<i64> {
    // Minimal parser for "YYYY-MM-DDTHH:MM:SS.mmmZ" or "YYYY-MM-DD HH:MM:SS"
    let s = iso.trim();
    if s.len() < 19 {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    let hour: u32 = s[11..13].parse().ok()?;
    let min: u32 = s[14..16].parse().ok()?;
    let sec: u32 = s[17..19].parse().ok()?;
    let millis: i64 = if s.len() > 20 && s.as_bytes()[19] == b'.' {
        let end = s[20..].find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len() - 20);
        let frac = &s[20..20 + end];
        match frac.len() {
            1 => frac.parse::<i64>().unwrap_or(0) * 100,
            2 => frac.parse::<i64>().unwrap_or(0) * 10,
            3 => frac.parse::<i64>().unwrap_or(0),
            _ => frac[..3].parse::<i64>().unwrap_or(0),
        }
    } else {
        0
    };

    let days = days_from_civil(year, month, day);
    let epoch_secs = days * 86400 + hour as i64 * 3600 + min as i64 * 60 + sec as i64;
    Some(epoch_secs * 1000 + millis)
}

fn epoch_to_parts(epoch_secs: u64) -> (i64, u32, u32, u32, u32, u32) {
    let s = epoch_secs;
    let sec = (s % 60) as u32;
    let min = ((s / 60) % 60) as u32;
    let hour = ((s / 3600) % 24) as u32;
    let days = (s / 86400) as i64;
    let (y, m, d) = civil_from_days(days);
    (y, m, d, hour, min, sec)
}

// Howard Hinnant's algorithms
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u32;
    let m = m as i64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d as i64 - 1;
    let doe = yoe as i64 * 365 + yoe as i64 / 4 - yoe as i64 / 100 + doy;
    era * 146097 + doe - 719468
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y, m, d)
}
