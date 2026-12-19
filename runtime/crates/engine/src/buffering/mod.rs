use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::{mpsc, RwLock};
use tokio_util::sync::CancellationToken;

use iotistica_runtime_publishing::engine::{DeliveryItem, DeliveryMeta};
use iotistica_runtime_publishing::engine::registry::DestinationRegistry;
use iotistica_runtime_storage::buffer::BufferStoreCore;
use iotistica_runtime_storage::buffer::native::{
    NativeBufferRecord, NativeBufferStats, NativeEnqueueInput,
};
use iotistica_runtime_storage::buffer::BufferError;

use crate::pipeline::RoutedDelivery;

#[derive(Clone)]
pub struct RetryConfig {
    pub max_retries: u32,
    pub backoff_schedule: Vec<Duration>,
    pub ttl_hours: i64,
    pub flush_batch_size: u32,
    pub flush_interval: Duration,
    pub lock_timeout_ms: i64,
}

impl Default for RetryConfig {
    fn default() -> Self {
        Self {
            max_retries: 3,
            backoff_schedule: vec![
                Duration::from_secs(5),
                Duration::from_secs(30),
                Duration::from_secs(300),
            ],
            ttl_hours: 72,
            flush_batch_size: 100,
            flush_interval: Duration::from_secs(30),
            lock_timeout_ms: 60_000,
        }
    }
}

impl RetryConfig {
    pub fn backoff_for_retry(&self, retry_count: u32) -> Duration {
        let idx = (retry_count as usize).min(self.backoff_schedule.len().saturating_sub(1));
        self.backoff_schedule.get(idx).copied().unwrap_or(Duration::from_secs(300))
    }

    pub fn next_retry_iso(&self, retry_count: u32) -> String {
        let delay = self.backoff_for_retry(retry_count);
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        let target_ms = now_ms + delay.as_millis() as i64;
        epoch_ms_to_iso(target_ms)
    }
}

fn epoch_ms_to_iso(ms: i64) -> String {
    let secs = (ms / 1000) as u64;
    let frac = (ms % 1000).unsigned_abs() as u32;
    let days = secs / 86400;
    let rem = secs % 86400;
    let h = rem / 3600;
    let m = (rem % 3600) / 60;
    let s = rem % 60;
    let (y, mo, d) = days_to_ymd(days);
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}.{frac:03}Z")
}

fn days_to_ymd(days: u64) -> (u64, u64, u64) {
    let mut y = 1970;
    let mut remaining = days;
    loop {
        let yd = if is_leap(y) { 366 } else { 365 };
        if remaining < yd {
            break;
        }
        remaining -= yd;
        y += 1;
    }
    let leap = is_leap(y);
    let months: [u64; 12] = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let mut mo = 1u64;
    for &md in &months {
        if remaining < md {
            break;
        }
        remaining -= md;
        mo += 1;
    }
    (y, mo, remaining + 1)
}

fn is_leap(y: u64) -> bool {
    y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)
}

pub struct BufferedItem {
    pub record_id: i64,
    pub lease_id: String,
    pub destination_id: u32,
    pub subscription_id: u32,
    pub item: DeliveryItem,
    pub retry_count: u32,
}

#[derive(Clone)]
pub struct BufferHandle {
    inner: Arc<Mutex<BufferStoreCore>>,
}

impl BufferHandle {
    pub fn open(path: &str) -> Result<Self, BufferError> {
        let store = BufferStoreCore::open(path)?;
        Ok(Self {
            inner: Arc::new(Mutex::new(store)),
        })
    }

    #[cfg(test)]
    pub fn open_memory() -> Self {
        let store = BufferStoreCore::open(":memory:").unwrap();
        Self {
            inner: Arc::new(Mutex::new(store)),
        }
    }

    pub async fn enqueue_item(
        &self,
        destination_id: u32,
        subscription_id: u32,
        item: &DeliveryItem,
        config: &RetryConfig,
    ) -> Result<i64, String> {
        let input = item_to_input(destination_id, subscription_id, item, config.ttl_hours);
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| e.to_string())?;
            guard.native_enqueue(&input).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("spawn_blocking: {e}"))?
    }

    pub async fn enqueue_items(
        &self,
        destination_id: u32,
        subscription_id: u32,
        items: &[DeliveryItem],
        config: &RetryConfig,
    ) -> Result<Vec<i64>, String> {
        let inputs: Vec<NativeEnqueueInput> = items
            .iter()
            .map(|item| item_to_input(destination_id, subscription_id, item, config.ttl_hours))
            .collect();
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| e.to_string())?;
            guard.native_enqueue_batch(&inputs).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("spawn_blocking: {e}"))?
    }

    pub async fn dequeue_for_destination(
        &self,
        destination_id: u32,
        limit: u32,
        config: &RetryConfig,
    ) -> Result<Vec<BufferedItem>, String> {
        let dest_id = destination_id as i32;
        let lock_timeout = config.lock_timeout_ms;
        let max_retries = config.max_retries;
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| e.to_string())?;
            let records = guard
                .native_dequeue_ready(dest_id, limit, lock_timeout, Some(max_retries))
                .map_err(|e| e.to_string())?;
            Ok(records.into_iter().map(record_to_buffered).collect())
        })
        .await
        .map_err(|e| format!("spawn_blocking: {e}"))?
    }

    pub async fn ack(&self, ids: &[i64], lease_id: &str) -> Result<usize, String> {
        let ids = ids.to_vec();
        let lease = lease_id.to_string();
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| e.to_string())?;
            guard.native_ack(&ids, &lease).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("spawn_blocking: {e}"))?
    }

    pub async fn nack(
        &self,
        id: i64,
        lease_id: &str,
        error: &str,
        config: &RetryConfig,
        retry_count: u32,
    ) -> Result<bool, String> {
        let lease = lease_id.to_string();
        let err = error.to_string();
        let next_retry = config.next_retry_iso(retry_count);
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| e.to_string())?;
            guard
                .native_nack(id, &lease, &err, Some(&next_retry))
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("spawn_blocking: {e}"))?
    }

    pub async fn drop_items(&self, ids: &[i64], lease_id: &str) -> Result<usize, String> {
        let ids = ids.to_vec();
        let lease = lease_id.to_string();
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| e.to_string())?;
            guard.native_drop(&ids, &lease).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("spawn_blocking: {e}"))?
    }

    pub async fn cleanup(&self, config: &RetryConfig) -> Result<usize, String> {
        let max_retries = config.max_retries;
        let lock_timeout = config.lock_timeout_ms;
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = inner.lock().map_err(|e| e.to_string())?;
            guard
                .native_cleanup_expired(Some(max_retries), lock_timeout)
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("spawn_blocking: {e}"))?
    }

    pub async fn stats_for_destination(
        &self,
        destination_id: u32,
    ) -> Result<NativeBufferStats, String> {
        let dest_id = destination_id as i32;
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| e.to_string())?;
            guard
                .native_stats_by_destination(dest_id)
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("spawn_blocking: {e}"))?
    }

    pub async fn stats(&self) -> Result<NativeBufferStats, String> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| e.to_string())?;
            guard.native_stats().map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("spawn_blocking: {e}"))?
    }

    pub async fn shutdown(&self) -> Result<(), String> {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || {
            let guard = inner.lock().map_err(|e| e.to_string())?;
            guard.shutdown().map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("spawn_blocking: {e}"))?
    }
}

fn item_to_input(
    destination_id: u32,
    subscription_id: u32,
    item: &DeliveryItem,
    ttl_hours: i64,
) -> NativeEnqueueInput {
    let compressed = item.options.get("compressed").map_or(false, |v| v == "true");
    let compression_ratio = item.options.get("compression_ratio").and_then(|v| v.parse().ok());
    let uncompressed_bytes = item.options.get("uncompressed_bytes").and_then(|v| v.parse().ok());
    let format = item.options.get("format").cloned();
    let options_json = if item.options.is_empty() {
        None
    } else {
        serde_json::to_string(&item.options).ok()
    };

    NativeEnqueueInput {
        destination_id: destination_id as i32,
        subscription_id: subscription_id as i32,
        address: item.address.clone(),
        payload: item.payload.clone(),
        reading_count: item.reading_count as i32,
        options_json,
        format,
        compressed,
        compression_ratio,
        uncompressed_bytes,
        ttl_hours,
    }
}

fn record_to_buffered(r: NativeBufferRecord) -> BufferedItem {
    let mut options: HashMap<String, String> = r
        .options_json
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_default();

    if r.compressed {
        options.insert("compressed".into(), "true".into());
        if let Some(ratio) = r.compression_ratio {
            options.insert("compression_ratio".into(), format!("{ratio:.2}"));
        }
        if let Some(ub) = r.uncompressed_bytes {
            options.insert("uncompressed_bytes".into(), ub.to_string());
        }
    }

    let mut item = DeliveryItem::new(r.address, r.payload, r.reading_count as u32);
    item.options = options;
    item.meta = DeliveryMeta {
        delivery_id: 0,
        buffer_record_id: Some(r.id),
        lease_id: r.lease_id.clone(),
    };

    BufferedItem {
        record_id: r.id,
        lease_id: r.lease_id.unwrap_or_default(),
        destination_id: r.destination_id as u32,
        subscription_id: r.subscription_id as u32,
        item,
        retry_count: r.retry_count as u32,
    }
}

pub(crate) struct RetryScheduler {
    destination_id: u32,
    buffer: BufferHandle,
    dispatch_tx: mpsc::Sender<Vec<RoutedDelivery>>,
    config: RetryConfig,
    cancel: CancellationToken,
}

impl RetryScheduler {
    pub fn new(
        destination_id: u32,
        buffer: BufferHandle,
        dispatch_tx: mpsc::Sender<Vec<RoutedDelivery>>,
        _registry: Arc<RwLock<DestinationRegistry>>,
        config: RetryConfig,
        cancel: CancellationToken,
    ) -> Self {
        Self {
            destination_id,
            buffer,
            dispatch_tx,
            config,
            cancel,
        }
    }

    pub async fn run(self) {
        let mut interval = tokio::time::interval(self.config.flush_interval);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        loop {
            tokio::select! {
                _ = interval.tick() => {}
                _ = self.cancel.cancelled() => break,
            }

            if let Err(_) = self.try_flush().await {
                break;
            }
        }
    }

    async fn try_flush(&self) -> Result<(), ()> {
        let items = match self
            .buffer
            .dequeue_for_destination(
                self.destination_id,
                self.config.flush_batch_size,
                &self.config,
            )
            .await
        {
            Ok(items) if items.is_empty() => return Ok(()),
            Ok(items) => items,
            Err(_) => return Ok(()),
        };

        let delivery_items: Vec<DeliveryItem> = items.iter().map(|bi| bi.item.clone()).collect();
        let item_bytes: u64 = delivery_items.iter().map(|i| i.payload.len() as u64).sum();

        let delivery = RoutedDelivery {
            destination_id: self.destination_id,
            subscription_id: items.first().map_or(0, |i| i.subscription_id),
            items: delivery_items,
            item_bytes,
            buffer_record_ids: items.iter().map(|i| i.record_id).collect(),
            buffer_lease_id: Some(items.first().map_or(String::new(), |i| i.lease_id.clone())),
        };

        if self.dispatch_tx.send(vec![delivery]).await.is_err() {
            // Channel closed — nack all for recovery on next restart
            for bi in &items {
                let _ = self
                    .buffer
                    .nack(
                        bi.record_id,
                        &bi.lease_id,
                        "dispatch channel closed",
                        &self.config,
                        bi.retry_count,
                    )
                    .await;
            }
            return Err(());
        }

        Ok(())
    }
}

