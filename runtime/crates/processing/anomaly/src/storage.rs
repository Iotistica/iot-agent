use rusqlite::{Connection, params};
use std::collections::HashMap;
use crate::buffer::CircularBuffer;
use crate::types::DetectorBaseline;

pub fn save_baselines(
    db_path: &str,
    buffers: &mut HashMap<String, CircularBuffer>,
    min_samples: usize,
) -> Result<usize, String> {
    let eligible = buffers.values().filter(|b| b.size >= min_samples).count();
    eprintln!("[iot-anomaly] save_baselines: {} total buffers, {} eligible (min_samples={}), db={}",
        buffers.len(), eligible, min_samples, db_path);

    let mut conn = Connection::open(db_path)
        .map_err(|e| format!("open db: {e}"))?;

    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;")
        .map_err(|e| format!("pragma: {e}"))?;

    let tx = conn.transaction().map_err(|e| format!("begin tx: {e}"))?;
    let mut count = 0usize;

    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO anomaly_baselines (metric, profile, time_slot, device_state, device_id, mean, median, std_dev, mad, min, max, q1, q3, iqr, sample_count, calculated_at, window_start, window_end)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, NULL, NULL, NULL, NULL, ?10, ?11, NULL, NULL)
             ON CONFLICT(metric, profile, time_slot, device_state, device_id) DO UPDATE SET
                mean = excluded.mean,
                median = excluded.median,
                std_dev = excluded.std_dev,
                mad = excluded.mad,
                sample_count = excluded.sample_count,
                calculated_at = excluded.calculated_at,
                updated_at = CURRENT_TIMESTAMP"
        ).map_err(|e| format!("prepare: {e}"))?;

        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;

        for (key, buffer) in buffers.iter_mut() {
            if buffer.size < min_samples {
                continue;
            }

            let parts: Vec<&str> = key.splitn(2, "::").collect();
            if parts.len() != 2 { continue; }
            let metric = parts[0];
            let time_slot: i32 = parts[1].parse().unwrap_or(-1);

            let median = buffer.get_median();
            let mad = buffer.get_mad();

            stmt.execute(params![
                metric,
                "",
                time_slot,
                "",
                "",
                buffer.mean,
                median,
                buffer.std_dev,
                mad,
                buffer.size as i64,
                now_ms,
            ]).map_err(|e| format!("insert {metric}: {e}"))?;

            count += 1;
        }
    }

    tx.commit().map_err(|e| format!("commit: {e}"))?;
    Ok(count)
}

pub fn load_baselines(
    db_path: &str,
    min_samples: usize,
) -> Result<HashMap<String, DetectorBaseline>, String> {
    let conn = Connection::open_with_flags(
        db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ).map_err(|e| format!("open db: {e}"))?;

    conn.execute_batch("PRAGMA busy_timeout=3000;")
        .map_err(|e| format!("pragma: {e}"))?;

    let mut stmt = conn.prepare(
        "SELECT metric, device_state, device_id, time_slot, mean, std_dev, median, mad, sample_count
         FROM anomaly_baselines
         WHERE sample_count >= ?1
         ORDER BY calculated_at DESC"
    ).map_err(|e| format!("prepare: {e}"))?;

    let mut baselines = HashMap::new();

    let rows = stmt.query_map(params![min_samples as i64], |row| {
        Ok((
            row.get::<_, String>(0)?,      // metric
            row.get::<_, String>(1)?,      // device_state
            row.get::<_, String>(2)?,      // device_id
            row.get::<_, i32>(3)?,         // time_slot
            row.get::<_, Option<f64>>(4)?, // mean
            row.get::<_, Option<f64>>(5)?, // std_dev
            row.get::<_, Option<f64>>(6)?, // median
            row.get::<_, Option<f64>>(7)?, // mad
            row.get::<_, i64>(8)?,         // sample_count
        ))
    }).map_err(|e| format!("query: {e}"))?;

    for row in rows {
        let (metric, device_state, device_id, time_slot, mean, std_dev, median, mad, sample_count) =
            row.map_err(|e| format!("row: {e}"))?;

        let buffer_key = format!("{metric}::{time_slot}");

        if baselines.contains_key(&buffer_key) {
            continue;
        }

        baselines.insert(buffer_key, DetectorBaseline {
            kind: "composite".into(),
            sample_count: sample_count as usize,
            mean,
            std_dev,
            median,
            mad,
        });
    }

    Ok(baselines)
}
