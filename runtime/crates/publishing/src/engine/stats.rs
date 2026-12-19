use std::sync::atomic::{AtomicU8, AtomicU32, AtomicU64, Ordering};
use std::time::Instant;

use crate::engine::{ConnectionState, DeliveryOutcome};

/// Concurrency-safe queue capacity tracker.
///
/// Tracks both item count and payload byte count. Reservations are made
/// atomically before enqueuing; released on delivery completion,
/// cancellation, or worker failure.
pub struct QueueBudget {
    items: AtomicU32,
    bytes: AtomicU64,
    max_items: u32,
    max_bytes: u64,
}

impl QueueBudget {
    pub fn new(max_items: u32, max_bytes: u64) -> Self {
        Self {
            items: AtomicU32::new(0),
            bytes: AtomicU64::new(0),
            max_items,
            max_bytes,
        }
    }

    /// Atomically reserve capacity for a batch. Returns false if either
    /// item count or byte count would exceed the limit. On failure, no
    /// reservation is held.
    pub fn try_reserve(&self, item_count: u32, byte_count: u64) -> bool {
        loop {
            let current = self.items.load(Ordering::Acquire);
            if current.saturating_add(item_count) > self.max_items {
                return false;
            }
            if self
                .items
                .compare_exchange_weak(
                    current,
                    current + item_count,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                )
                .is_ok()
            {
                break;
            }
        }
        loop {
            let current = self.bytes.load(Ordering::Acquire);
            if current.saturating_add(byte_count) > self.max_bytes {
                self.items.fetch_sub(item_count, Ordering::Release);
                return false;
            }
            if self
                .bytes
                .compare_exchange_weak(
                    current,
                    current + byte_count,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                )
                .is_ok()
            {
                break;
            }
        }
        true
    }

    pub fn release(&self, item_count: u32, byte_count: u64) {
        self.items.fetch_sub(item_count, Ordering::Release);
        self.bytes.fetch_sub(byte_count, Ordering::Release);
    }

    pub fn reset(&self) {
        self.items.store(0, Ordering::Release);
        self.bytes.store(0, Ordering::Release);
    }

    pub fn current_items(&self) -> u32 {
        self.items.load(Ordering::Relaxed)
    }

    pub fn current_bytes(&self) -> u64 {
        self.bytes.load(Ordering::Relaxed)
    }

    pub fn max_items(&self) -> u32 {
        self.max_items
    }

    pub fn max_bytes(&self) -> u64 {
        self.max_bytes
    }
}

/// Lock-free per-worker statistics.
///
/// All reads are approximate point-in-time snapshots unless the caller
/// explicitly synchronizes. Workers update counters with Release
/// ordering; readers use Relaxed.
pub struct WorkerStats {
    connection_state: AtomicU8,
    accepted_count: AtomicU64,
    confirmed_count: AtomicU64,
    uncertain_count: AtomicU64,
    retryable_count: AtomicU64,
    permanent_count: AtomicU64,
    accepted_bytes: AtomicU64,
    confirmed_bytes: AtomicU64,
    uncertain_bytes: AtomicU64,
    deliveries_attempted: AtomicU64,
    total_delivery_latency_us: AtomicU64,
    last_delivery_epoch_ms: AtomicU64,
    last_error_epoch_ms: AtomicU64,
    items_enqueued: AtomicU64,
    items_rejected: AtomicU64,
    created_at: Instant,
}

impl WorkerStats {
    pub fn new() -> Self {
        Self {
            connection_state: AtomicU8::new(0),
            accepted_count: AtomicU64::new(0),
            confirmed_count: AtomicU64::new(0),
            uncertain_count: AtomicU64::new(0),
            retryable_count: AtomicU64::new(0),
            permanent_count: AtomicU64::new(0),
            accepted_bytes: AtomicU64::new(0),
            confirmed_bytes: AtomicU64::new(0),
            uncertain_bytes: AtomicU64::new(0),
            deliveries_attempted: AtomicU64::new(0),
            total_delivery_latency_us: AtomicU64::new(0),
            last_delivery_epoch_ms: AtomicU64::new(0),
            last_error_epoch_ms: AtomicU64::new(0),
            items_enqueued: AtomicU64::new(0),
            items_rejected: AtomicU64::new(0),
            created_at: Instant::now(),
        }
    }

    pub fn set_connection_state(&self, state: ConnectionState) {
        let val = match state {
            ConnectionState::Disconnected => 0,
            ConnectionState::Connecting => 1,
            ConnectionState::Connected => 2,
        };
        self.connection_state.store(val, Ordering::Release);
    }

    pub fn connection_state(&self) -> ConnectionState {
        match self.connection_state.load(Ordering::Acquire) {
            1 => ConnectionState::Connecting,
            2 => ConnectionState::Connected,
            _ => ConnectionState::Disconnected,
        }
    }

    pub fn record_outcome(&self, outcome: &DeliveryOutcome) {
        match outcome {
            DeliveryOutcome::Accepted { bytes } => {
                self.accepted_count.fetch_add(1, Ordering::Release);
                self.accepted_bytes.fetch_add(*bytes, Ordering::Release);
                self.last_delivery_epoch_ms
                    .store(epoch_ms(), Ordering::Release);
            }
            DeliveryOutcome::Confirmed { bytes } => {
                self.confirmed_count.fetch_add(1, Ordering::Release);
                self.confirmed_bytes.fetch_add(*bytes, Ordering::Release);
                self.last_delivery_epoch_ms
                    .store(epoch_ms(), Ordering::Release);
            }
            DeliveryOutcome::Uncertain { bytes } => {
                self.uncertain_count.fetch_add(1, Ordering::Release);
                self.uncertain_bytes.fetch_add(*bytes, Ordering::Release);
                self.last_delivery_epoch_ms
                    .store(epoch_ms(), Ordering::Release);
            }
            DeliveryOutcome::RetryableFailure { .. } => {
                self.retryable_count.fetch_add(1, Ordering::Release);
                self.last_error_epoch_ms
                    .store(epoch_ms(), Ordering::Release);
            }
            DeliveryOutcome::PermanentFailure { .. } => {
                self.permanent_count.fetch_add(1, Ordering::Release);
                self.last_error_epoch_ms
                    .store(epoch_ms(), Ordering::Release);
            }
        }
    }

    pub fn record_latency(&self, latency_us: u64) {
        self.total_delivery_latency_us
            .fetch_add(latency_us, Ordering::Release);
    }

    pub fn increment_deliveries_attempted(&self) {
        self.deliveries_attempted.fetch_add(1, Ordering::Release);
    }

    pub fn increment_enqueued(&self, count: u64) {
        self.items_enqueued.fetch_add(count, Ordering::Release);
    }

    pub fn increment_rejected(&self, count: u64) {
        self.items_rejected.fetch_add(count, Ordering::Release);
    }

    pub fn snapshot(
        &self,
        destination_id: u32,
        destination_type: &str,
        budget: &QueueBudget,
        worker_alive: bool,
    ) -> DeliverySnapshot {
        let deliveries = self.deliveries_attempted.load(Ordering::Relaxed);
        let total_latency = self.total_delivery_latency_us.load(Ordering::Relaxed);
        let avg_latency_ms = if deliveries > 0 {
            (total_latency as f64 / deliveries as f64) / 1000.0
        } else {
            0.0
        };

        DeliverySnapshot {
            destination_id,
            destination_type: destination_type.to_string(),
            connection_state: self.connection_state(),
            accepted_count: self.accepted_count.load(Ordering::Relaxed),
            confirmed_count: self.confirmed_count.load(Ordering::Relaxed),
            uncertain_count: self.uncertain_count.load(Ordering::Relaxed),
            retryable_failure_count: self.retryable_count.load(Ordering::Relaxed),
            permanent_failure_count: self.permanent_count.load(Ordering::Relaxed),
            accepted_bytes: self.accepted_bytes.load(Ordering::Relaxed),
            confirmed_bytes: self.confirmed_bytes.load(Ordering::Relaxed),
            uncertain_bytes: self.uncertain_bytes.load(Ordering::Relaxed),
            deliveries_attempted: deliveries,
            avg_delivery_latency_ms: avg_latency_ms,
            last_delivery_epoch_ms: self.last_delivery_epoch_ms.load(Ordering::Relaxed),
            last_error_epoch_ms: self.last_error_epoch_ms.load(Ordering::Relaxed),
            items_enqueued: self.items_enqueued.load(Ordering::Relaxed),
            items_rejected: self.items_rejected.load(Ordering::Relaxed),
            queue_depth: budget.current_items(),
            queue_bytes: budget.current_bytes(),
            uptime_ms: self.created_at.elapsed().as_millis() as u64,
            worker_alive,
        }
    }
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct DeliverySnapshot {
    pub destination_id: u32,
    pub destination_type: String,
    pub connection_state: ConnectionState,
    pub accepted_count: u64,
    pub confirmed_count: u64,
    pub uncertain_count: u64,
    pub retryable_failure_count: u64,
    pub permanent_failure_count: u64,
    pub accepted_bytes: u64,
    pub confirmed_bytes: u64,
    pub uncertain_bytes: u64,
    pub deliveries_attempted: u64,
    pub avg_delivery_latency_ms: f64,
    pub last_delivery_epoch_ms: u64,
    pub last_error_epoch_ms: u64,
    pub items_enqueued: u64,
    pub items_rejected: u64,
    pub queue_depth: u32,
    pub queue_bytes: u64,
    pub uptime_ms: u64,
    pub worker_alive: bool,
}

impl DeliverySnapshot {
    pub fn total_success(&self) -> u64 {
        self.accepted_count + self.confirmed_count + self.uncertain_count
    }

    pub fn total_failure(&self) -> u64 {
        self.retryable_failure_count + self.permanent_failure_count
    }

    pub fn total_bytes(&self) -> u64 {
        self.accepted_bytes + self.confirmed_bytes + self.uncertain_bytes
    }
}

fn epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
