use rusqlite::{params, TransactionBehavior};

use super::{BufferError, BufferStoreCore, ID_DELETE_CHUNK_SIZE};
use super::{checkpoint_if_due, epoch_ms, iso_minus_ms, iso_plus_hours, now_iso, rand_hex};

const NATIVE_TABLE: &str = "native_delivery_buffer";

pub struct NativeEnqueueInput {
    pub destination_id: i32,
    pub subscription_id: i32,
    pub address: String,
    pub payload: Vec<u8>,
    pub reading_count: i32,
    pub options_json: Option<String>,
    pub format: Option<String>,
    pub compressed: bool,
    pub compression_ratio: Option<f64>,
    pub uncompressed_bytes: Option<i64>,
    pub ttl_hours: i64,
}

pub struct NativeBufferRecord {
    pub id: i64,
    pub destination_id: i32,
    pub subscription_id: i32,
    pub address: String,
    pub payload: Vec<u8>,
    pub payload_bytes: i64,
    pub reading_count: i32,
    pub options_json: Option<String>,
    pub format: Option<String>,
    pub compressed: bool,
    pub compression_ratio: Option<f64>,
    pub uncompressed_bytes: Option<i64>,
    pub retry_count: i32,
    pub last_retry_at: Option<String>,
    pub last_error: Option<String>,
    pub next_retry_at: Option<String>,
    pub created_at: String,
    pub expires_at: String,
    pub status: String,
    pub lease_id: Option<String>,
    pub leased_at: Option<String>,
}

pub struct NativeBufferStats {
    pub count: i64,
    pub bytes: i64,
    pub retry_pending: i64,
    pub oldest_created_at: Option<String>,
}

fn map_native_row(row: &rusqlite::Row) -> rusqlite::Result<NativeBufferRecord> {
    Ok(NativeBufferRecord {
        id: row.get("id")?,
        destination_id: row.get("destination_id")?,
        subscription_id: row.get("subscription_id")?,
        address: row.get("address")?,
        payload: row.get("payload")?,
        payload_bytes: row.get("payload_bytes")?,
        reading_count: row.get("reading_count")?,
        options_json: row.get("options_json")?,
        format: row.get("format")?,
        compressed: row.get::<_, i32>("compressed")? != 0,
        compression_ratio: row.get("compression_ratio")?,
        uncompressed_bytes: row.get("uncompressed_bytes")?,
        retry_count: row.get("retry_count")?,
        last_retry_at: row.get("last_retry_at")?,
        last_error: row.get("last_error")?,
        next_retry_at: row.get("next_retry_at")?,
        created_at: row.get("created_at")?,
        expires_at: row.get("expires_at")?,
        status: row.get("status")?,
        lease_id: row.get("lease_id")?,
        leased_at: row.get("leased_at")?,
    })
}

impl BufferStoreCore {
    pub fn native_enqueue(&mut self, input: &NativeEnqueueInput) -> Result<i64, BufferError> {
        let created_at = now_iso();
        let expires_at = iso_plus_hours(&created_at, input.ttl_hours);
        let payload_bytes = input.payload.len() as i64;
        let compressed_flag: i32 = if input.compressed { 1 } else { 0 };

        self.conn.execute(
            &format!(
                "INSERT INTO {NATIVE_TABLE} \
                 (destination_id, subscription_id, address, payload, payload_bytes, \
                  reading_count, options_json, format, compressed, compression_ratio, \
                  uncompressed_bytes, created_at, expires_at) \
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)"
            ),
            params![
                input.destination_id,
                input.subscription_id,
                input.address,
                input.payload,
                payload_bytes,
                input.reading_count,
                input.options_json,
                input.format,
                compressed_flag,
                input.compression_ratio,
                input.uncompressed_bytes,
                created_at,
                expires_at,
            ],
        )?;
        checkpoint_if_due(self);
        Ok(self.conn.last_insert_rowid())
    }

    pub fn native_enqueue_batch(
        &mut self,
        inputs: &[NativeEnqueueInput],
    ) -> Result<Vec<i64>, BufferError> {
        if inputs.is_empty() {
            return Ok(Vec::new());
        }
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut ids = Vec::with_capacity(inputs.len());

        for input in inputs {
            let created_at = now_iso();
            let expires_at = iso_plus_hours(&created_at, input.ttl_hours);
            let payload_bytes = input.payload.len() as i64;
            let compressed_flag: i32 = if input.compressed { 1 } else { 0 };

            tx.execute(
                &format!(
                    "INSERT INTO {NATIVE_TABLE} \
                     (destination_id, subscription_id, address, payload, payload_bytes, \
                      reading_count, options_json, format, compressed, compression_ratio, \
                      uncompressed_bytes, created_at, expires_at) \
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)"
                ),
                params![
                    input.destination_id,
                    input.subscription_id,
                    input.address,
                    input.payload,
                    payload_bytes,
                    input.reading_count,
                    input.options_json,
                    input.format,
                    compressed_flag,
                    input.compression_ratio,
                    input.uncompressed_bytes,
                    created_at,
                    expires_at,
                ],
            )?;
            ids.push(tx.last_insert_rowid());
        }

        tx.commit()?;
        checkpoint_if_due(self);
        Ok(ids)
    }

    pub fn native_dequeue_ready(
        &mut self,
        destination_id: i32,
        limit: u32,
        lock_timeout_ms: i64,
        max_retries: Option<u32>,
    ) -> Result<Vec<NativeBufferRecord>, BufferError> {
        if limit == 0 {
            return Ok(Vec::new());
        }

        let now = now_iso();
        let lease_id = format!("{}-{:08x}", epoch_ms(), rand_hex());
        let lock_cutoff = iso_minus_ms(&now, lock_timeout_ms);
        let max_r: Option<i64> = max_retries.map(|v| v as i64);

        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let ids: Vec<i64> = {
            let sql = format!(
                "SELECT id FROM {NATIVE_TABLE} \
                 WHERE destination_id = ?1 \
                 AND ((status='queued' AND lease_id IS NULL) \
                      OR (status='sending' AND leased_at < ?2)) \
                 AND (next_retry_at IS NULL OR next_retry_at <= ?3) \
                 AND (?4 IS NULL OR retry_count < ?4) \
                 AND expires_at > ?3 \
                 ORDER BY created_at ASC LIMIT ?5"
            );
            let mut stmt = tx.prepare(&sql)?;
            let rows = stmt.query_map(
                params![destination_id, lock_cutoff, now, max_r, limit],
                |r| r.get::<_, i64>(0),
            )?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };

        if ids.is_empty() {
            tx.commit()?;
            return Ok(Vec::new());
        }

        let placeholders = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let update_sql = format!(
            "UPDATE {NATIVE_TABLE} SET status='sending', lease_id=?, leased_at=? \
             WHERE id IN ({placeholders}) \
             AND ((status='queued' AND lease_id IS NULL) \
                  OR (status='sending' AND leased_at < ?))"
        );
        let mut update_params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
        update_params.push(Box::new(lease_id.clone()));
        update_params.push(Box::new(now.clone()));
        for id in &ids {
            update_params.push(Box::new(*id));
        }
        update_params.push(Box::new(lock_cutoff));
        let param_refs: Vec<&dyn rusqlite::types::ToSql> =
            update_params.iter().map(|b| b.as_ref()).collect();

        let updated = tx.execute(&update_sql, param_refs.as_slice())?;

        if updated == 0 {
            tx.commit()?;
            return Ok(Vec::new());
        }

        let records = {
            let select_sql = format!(
                "SELECT * FROM {NATIVE_TABLE} \
                 WHERE lease_id=?1 AND status='sending' ORDER BY created_at ASC"
            );
            let mut stmt = tx.prepare(&select_sql)?;
            let rows = stmt.query_map([&lease_id], map_native_row)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };

        tx.commit()?;
        Ok(records)
    }

    pub fn native_ack(&mut self, ids: &[i64], lease_id: &str) -> Result<usize, BufferError> {
        if ids.is_empty() {
            return Ok(0);
        }
        let mut total = 0usize;
        for chunk in ids.chunks(ID_DELETE_CHUNK_SIZE) {
            let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!(
                "DELETE FROM {NATIVE_TABLE} WHERE id IN ({placeholders}) AND lease_id = ?"
            );
            let mut p: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
            for id in chunk {
                p.push(Box::new(*id));
            }
            p.push(Box::new(lease_id.to_string()));
            let refs: Vec<&dyn rusqlite::types::ToSql> = p.iter().map(|b| b.as_ref()).collect();
            total += self.conn.execute(&sql, refs.as_slice())?;
        }
        if total > 0 {
            checkpoint_if_due(self);
        }
        Ok(total)
    }

    pub fn native_nack(
        &self,
        id: i64,
        lease_id: &str,
        error: &str,
        next_retry_at_iso: Option<&str>,
    ) -> Result<bool, BufferError> {
        let truncated = if error.len() > 500 { &error[..500] } else { error };
        let updated = self.conn.execute(
            &format!(
                "UPDATE {NATIVE_TABLE} SET retry_count=retry_count+1, \
                 last_retry_at=?1, last_error=?2, next_retry_at=?3, \
                 status='queued', lease_id=NULL, leased_at=NULL \
                 WHERE id=?4 AND lease_id=?5"
            ),
            params![now_iso(), truncated, next_retry_at_iso, id, lease_id],
        )?;
        Ok(updated > 0)
    }

    pub fn native_drop(&self, ids: &[i64], lease_id: &str) -> Result<usize, BufferError> {
        if ids.is_empty() {
            return Ok(0);
        }
        let mut total = 0usize;
        for chunk in ids.chunks(ID_DELETE_CHUNK_SIZE) {
            let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!(
                "DELETE FROM {NATIVE_TABLE} WHERE id IN ({placeholders}) AND lease_id = ?"
            );
            let mut p: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
            for id in chunk {
                p.push(Box::new(*id));
            }
            p.push(Box::new(lease_id.to_string()));
            let refs: Vec<&dyn rusqlite::types::ToSql> = p.iter().map(|b| b.as_ref()).collect();
            total += self.conn.execute(&sql, refs.as_slice())?;
        }
        Ok(total)
    }

    pub fn native_cleanup_expired(
        &mut self,
        max_retries: Option<u32>,
        lock_timeout_ms: i64,
    ) -> Result<usize, BufferError> {
        let now = now_iso();
        let lock_cutoff = iso_minus_ms(&now, lock_timeout_ms);

        let mut total = 0usize;

        // Delete expired records
        total += self.conn.execute(
            &format!("DELETE FROM {NATIVE_TABLE} WHERE expires_at <= ?1"),
            params![now],
        )?;

        // Delete records exceeding max retries
        if let Some(max) = max_retries {
            total += self.conn.execute(
                &format!("DELETE FROM {NATIVE_TABLE} WHERE retry_count >= ?1"),
                params![max as i64],
            )?;
        }

        // Reclaim stale leases
        self.conn.execute(
            &format!(
                "UPDATE {NATIVE_TABLE} SET status='queued', lease_id=NULL, leased_at=NULL \
                 WHERE status='sending' AND leased_at < ?1"
            ),
            params![lock_cutoff],
        )?;

        if total > 0 {
            checkpoint_if_due(self);
        }
        Ok(total)
    }

    pub fn native_stats_by_destination(
        &self,
        destination_id: i32,
    ) -> Result<NativeBufferStats, BufferError> {
        let (count, bytes, retry_pending) = self.conn.query_row(
            &format!(
                "SELECT COUNT(*), COALESCE(SUM(payload_bytes),0), \
                 COALESCE(SUM(CASE WHEN retry_count > 0 THEN 1 ELSE 0 END),0) \
                 FROM {NATIVE_TABLE} WHERE destination_id = ?1"
            ),
            params![destination_id],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)),
        )?;
        let oldest = self.conn.query_row(
            &format!(
                "SELECT MIN(created_at) FROM {NATIVE_TABLE} WHERE destination_id = ?1"
            ),
            params![destination_id],
            |r| r.get::<_, Option<String>>(0),
        )?;
        Ok(NativeBufferStats {
            count,
            bytes,
            retry_pending,
            oldest_created_at: oldest,
        })
    }

    pub fn native_stats(&self) -> Result<NativeBufferStats, BufferError> {
        let (count, bytes, retry_pending) = self.conn.query_row(
            &format!(
                "SELECT COUNT(*), COALESCE(SUM(payload_bytes),0), \
                 COALESCE(SUM(CASE WHEN retry_count > 0 THEN 1 ELSE 0 END),0) \
                 FROM {NATIVE_TABLE}"
            ),
            [],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)),
        )?;
        let oldest = self.conn.query_row(
            &format!("SELECT MIN(created_at) FROM {NATIVE_TABLE}"),
            [],
            |r| r.get::<_, Option<String>>(0),
        )?;
        Ok(NativeBufferStats {
            count,
            bytes,
            retry_pending,
            oldest_created_at: oldest,
        })
    }

    pub fn native_count_by_destination(
        &self,
        destination_id: i32,
    ) -> Result<i64, BufferError> {
        let count = self.conn.query_row(
            &format!(
                "SELECT COUNT(*) FROM {NATIVE_TABLE} WHERE destination_id = ?1"
            ),
            params![destination_id],
            |r| r.get::<_, i64>(0),
        )?;
        Ok(count)
    }

    pub fn native_delete_by_destination(
        &mut self,
        destination_id: i32,
    ) -> Result<usize, BufferError> {
        let deleted = self.conn.execute(
            &format!("DELETE FROM {NATIVE_TABLE} WHERE destination_id = ?1"),
            params![destination_id],
        )?;
        if deleted > 0 {
            checkpoint_if_due(self);
        }
        Ok(deleted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::buffer::BufferStoreCore;

    fn open_temp() -> BufferStoreCore {
        BufferStoreCore::open(":memory:").unwrap()
    }

    fn make_input(dest: i32, addr: &str, payload: &[u8]) -> NativeEnqueueInput {
        NativeEnqueueInput {
            destination_id: dest,
            subscription_id: 1,
            address: addr.to_string(),
            payload: payload.to_vec(),
            reading_count: 10,
            options_json: None,
            format: None,
            compressed: false,
            compression_ratio: None,
            uncompressed_bytes: None,
            ttl_hours: 72,
        }
    }

    #[test]
    fn native_enqueue_dequeue_round_trip() {
        let mut store = open_temp();
        let ids: Vec<i64> = (0..5)
            .map(|i| {
                store
                    .native_enqueue(&make_input(1, &format!("addr/{i}"), b"hello"))
                    .unwrap()
            })
            .collect();
        assert_eq!(ids.len(), 5);

        let records = store.native_dequeue_ready(1, 10, 60_000, None).unwrap();
        assert_eq!(records.len(), 5);
        let lease = records[0].lease_id.clone().unwrap();
        for r in &records {
            assert_eq!(r.payload, b"hello");
            assert_eq!(r.status, "sending");
            assert_eq!(r.lease_id.as_deref(), Some(lease.as_str()));
        }

        let acked = store
            .native_ack(&records.iter().map(|r| r.id).collect::<Vec<_>>(), &lease)
            .unwrap();
        assert_eq!(acked, 5);

        let remaining = store.native_stats_by_destination(1).unwrap();
        assert_eq!(remaining.count, 0);
    }

    #[test]
    fn binary_payload_round_trip() {
        let mut store = open_temp();
        let binary: Vec<u8> = (0..=255).collect();
        store
            .native_enqueue(&make_input(1, "bin/test", &binary))
            .unwrap();

        let records = store.native_dequeue_ready(1, 1, 60_000, None).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].payload, binary);
        assert_eq!(records[0].payload_bytes, 256);
    }

    #[test]
    fn compressed_payload_round_trip() {
        let mut store = open_temp();
        let input = NativeEnqueueInput {
            destination_id: 1,
            subscription_id: 2,
            address: "compress/test".into(),
            payload: vec![0x1f, 0x8b, 0x08, 0x00],
            reading_count: 50,
            options_json: Some(r#"{"qos":"1"}"#.into()),
            format: Some("custom".into()),
            compressed: true,
            compression_ratio: Some(0.42),
            uncompressed_bytes: Some(1024),
            ttl_hours: 24,
        };
        store.native_enqueue(&input).unwrap();

        let records = store.native_dequeue_ready(1, 1, 60_000, None).unwrap();
        let r = &records[0];
        assert_eq!(r.payload, vec![0x1f, 0x8b, 0x08, 0x00]);
        assert!(r.compressed);
        assert_eq!(r.compression_ratio, Some(0.42));
        assert_eq!(r.uncompressed_bytes, Some(1024));
        assert_eq!(r.format.as_deref(), Some("custom"));
        assert_eq!(r.options_json.as_deref(), Some(r#"{"qos":"1"}"#));
        assert_eq!(r.reading_count, 50);
        assert_eq!(r.subscription_id, 2);
    }

    #[test]
    fn lease_conditional_ack() {
        let mut store = open_temp();
        store
            .native_enqueue(&make_input(1, "addr", b"data"))
            .unwrap();

        let records = store.native_dequeue_ready(1, 1, 60_000, None).unwrap();
        let lease = records[0].lease_id.clone().unwrap();
        let id = records[0].id;

        // Wrong lease — ack should not delete
        let acked = store.native_ack(&[id], "wrong-lease").unwrap();
        assert_eq!(acked, 0);

        // Correct lease — ack should delete
        let acked = store.native_ack(&[id], &lease).unwrap();
        assert_eq!(acked, 1);
    }

    #[test]
    fn lease_conditional_nack() {
        let mut store = open_temp();
        store
            .native_enqueue(&make_input(1, "addr", b"data"))
            .unwrap();

        let records = store.native_dequeue_ready(1, 1, 60_000, None).unwrap();
        let lease = records[0].lease_id.clone().unwrap();
        let id = records[0].id;

        // Wrong lease — nack should not modify
        let updated = store.native_nack(id, "wrong-lease", "err", None).unwrap();
        assert!(!updated);

        // Correct lease — nack should work
        let updated = store.native_nack(id, &lease, "timeout", None).unwrap();
        assert!(updated);

        // Record should be queued again with retry_count=1
        let records = store.native_dequeue_ready(1, 1, 60_000, None).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].retry_count, 1);
    }

    #[test]
    fn stale_lease_recovery() {
        let mut store = open_temp();
        store
            .native_enqueue(&make_input(1, "addr", b"data"))
            .unwrap();

        // Dequeue to claim
        let records = store.native_dequeue_ready(1, 1, 60_000, None).unwrap();
        assert_eq!(records.len(), 1);

        // Brief pause so leased_at is in the past, then reclaim with 1ms lock timeout
        std::thread::sleep(std::time::Duration::from_millis(5));
        let records2 = store.native_dequeue_ready(1, 1, 1, None).unwrap();
        assert_eq!(records2.len(), 1);
        assert_ne!(
            records[0].lease_id.as_deref(),
            records2[0].lease_id.as_deref()
        );
    }

    #[test]
    fn max_retries_respected() {
        let mut store = open_temp();
        store
            .native_enqueue(&make_input(1, "addr", b"data"))
            .unwrap();

        // Dequeue, nack 3 times
        for _ in 0..3 {
            let records = store.native_dequeue_ready(1, 1, 60_000, None).unwrap();
            assert_eq!(records.len(), 1);
            let lease = records[0].lease_id.clone().unwrap();
            store
                .native_nack(records[0].id, &lease, "fail", None)
                .unwrap();
        }

        // With max_retries=3, should not be dequeued
        let records = store.native_dequeue_ready(1, 1, 60_000, Some(3)).unwrap();
        assert_eq!(records.len(), 0);
    }

    #[test]
    fn batch_enqueue() {
        let mut store = open_temp();
        let inputs: Vec<NativeEnqueueInput> = (0..100)
            .map(|i| make_input(1, &format!("addr/{i}"), &[i as u8; 10]))
            .collect();
        let ids = store.native_enqueue_batch(&inputs).unwrap();
        assert_eq!(ids.len(), 100);

        let stats = store.native_stats_by_destination(1).unwrap();
        assert_eq!(stats.count, 100);
    }

    #[test]
    fn cleanup_expired() {
        let mut store = open_temp();
        let input = NativeEnqueueInput {
            ttl_hours: 0,
            ..make_input(1, "addr", b"expire-me")
        };
        store.native_enqueue(&input).unwrap();

        // Record should exist
        let stats = store.native_stats().unwrap();
        assert_eq!(stats.count, 1);

        // Cleanup should remove it (TTL 0 hours = already expired)
        let cleaned = store.native_cleanup_expired(None, 60_000).unwrap();
        assert_eq!(cleaned, 1);

        let stats = store.native_stats().unwrap();
        assert_eq!(stats.count, 0);
    }

    #[test]
    fn legacy_schema_preservation() {
        let mut store = open_temp();

        // Write to legacy table
        use crate::buffer::EnqueueInput;
        let legacy_input = EnqueueInput {
            endpoint_name: "test-ep".into(),
            topic: "data/test".into(),
            qos: Some(1),
            payload: r#"{"value":42}"#.into(),
            msg_id: None,
            is_critical: Some(0),
            payload_bytes: 13,
            destination_id: None,
            ttl_hours: Some(72),
        };
        let legacy_id = store.enqueue(&legacy_input).unwrap();
        assert!(legacy_id > 0);

        // Write to native table
        store
            .native_enqueue(&make_input(1, "native/test", b"native-data"))
            .unwrap();

        // Legacy still readable
        let legacy_stats = store.get_stats().unwrap();
        assert_eq!(legacy_stats.current_count, 1);

        // Native readable
        let native_stats = store.native_stats().unwrap();
        assert_eq!(native_stats.count, 1);

        // Tables are independent
        store.native_delete_by_destination(1).unwrap();
        let legacy_stats = store.get_stats().unwrap();
        assert_eq!(legacy_stats.current_count, 1);
    }

    #[test]
    fn migration_rollback_compatibility() {
        // v3 DB should still work with v2-only code (new table ignored)
        let store = open_temp();
        let version: i32 = store
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, 3);

        // Legacy table exists and is functional
        let count: i64 = store
            .conn
            .query_row(
                "SELECT COUNT(*) FROM message_buffer",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);

        // Native table exists
        let count: i64 = store
            .conn
            .query_row(
                "SELECT COUNT(*) FROM native_delivery_buffer",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
    }
}
