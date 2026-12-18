use napi::bindgen_prelude::*;
use napi_derive::napi;
use iotistica_runtime_storage::buffer::{
    BufferStoreCore, BufferError, EnqueueInput, DequeueScope,
};
use std::sync::{Arc, Mutex};

fn map_err(e: BufferError) -> Error {
    Error::from_reason(e.to_string())
}

#[napi]
pub struct NativeBufferStore {
    inner: Arc<Mutex<BufferStoreCore>>,
}

#[napi]
impl NativeBufferStore {
    #[napi(constructor)]
    pub fn new(database_path: String) -> Result<Self> {
        let core = BufferStoreCore::open(&database_path)
            .map_err(|e| Error::from_reason(format!("Failed to open buffer DB: {e}")))?;
        Ok(Self {
            inner: Arc::new(Mutex::new(core)),
        })
    }

    #[napi]
    pub async fn enqueue(&self, record_json: String) -> Result<f64> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let input: EnqueueInput = serde_json::from_str(&record_json)
                .map_err(|e| Error::from_reason(format!("JSON parse: {e}")))?;
            let id = guard.enqueue(&input).map_err(map_err)?;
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
            let id = guard
                .enqueue_claimed(&input, &lock_id, locked_at_iso.as_deref())
                .map_err(map_err)?;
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
            let scope: Option<DequeueScope> = match scope_json {
                Some(ref s) => serde_json::from_str(s).ok(),
                None => None,
            };
            let records = guard
                .dequeue_ready(limit, lock_timeout_ms as i64, max_retries, scope.as_ref())
                .map_err(map_err)?;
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
            let deleted = guard.delete_by_ids(&ids).map_err(map_err)?;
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
            guard
                .mark_retry_failed(id as i64, &error, next_retry_at_iso.as_deref())
                .map_err(map_err)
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
            let deleted = guard.drop_by_ids(&ids).map_err(map_err)?;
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
            let deleted = guard.delete_oldest(limit as i64, preserve_critical).map_err(map_err)?;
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
            let deleted = guard
                .cleanup_expired(max_retries, lock_timeout_ms as i64)
                .map_err(map_err)?;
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
            let stats = guard.get_stats().map_err(map_err)?;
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
            let stats = guard.get_explorer_destination_queue().map_err(map_err)?;
            serde_json::to_string(&stats)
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
            let decision = guard.can_accept_message(payload_bytes as i64).map_err(map_err)?;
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
            guard.clear().map_err(map_err)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn get_by_endpoint(&self, endpoint_name: String, limit: u32) -> Result<String> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| Error::from_reason(e.to_string()))?;
            let records = guard.get_by_endpoint(&endpoint_name, limit).map_err(map_err)?;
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
            let deleted = guard.delete_by_destination(destination_id).map_err(map_err)?;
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
            let stats = guard.get_stats_by_destination(destination_id).map_err(map_err)?;
            serde_json::to_string(&stats)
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
            guard.wal_checkpoint();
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
            guard.shutdown().map_err(map_err)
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
            guard.increment_dropped(amt).map_err(map_err)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }
}
