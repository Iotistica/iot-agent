use super::IngestionBatch;
use std::time::Duration;

/// Trait for anything that can receive ingestion batches.
///
/// Implementations must handle:
/// - **Queue saturation**: return `SinkError::Full` with the batch so the
///   caller can decide to retry, shed, or buffer.
/// - **Disconnected consumer**: return `SinkError::Closed`.
/// - **Cancellation**: `is_closed()` lets producers check before building a batch.
/// - **Observable statistics**: `stats()` and `queue_depth()` for monitoring.
///
/// Queue memory is bounded by both batch count and byte size.
pub trait BatchSink: Send + Sync {
    /// Attempt to deliver a batch without blocking.
    /// Returns `SinkError::Full(batch)` if the queue is at capacity.
    fn accept(&self, batch: IngestionBatch) -> Result<(), SinkError>;

    /// Attempt to deliver a batch, blocking up to `timeout`.
    /// Default implementation delegates to non-blocking `accept`.
    fn try_accept_timeout(
        &self,
        batch: IngestionBatch,
        _timeout: Duration,
    ) -> Result<(), SinkError> {
        self.accept(batch)
    }

    /// Current queue depth in both batch count and bytes.
    fn queue_depth(&self) -> QueueDepth;

    /// Cumulative statistics since creation.
    fn stats(&self) -> SinkStats;

    /// True if the consumer side has been dropped / the sink will never accept again.
    fn is_closed(&self) -> bool;
}

/// Snapshot of current queue occupancy.
#[derive(Debug, Clone, Copy, Default, serde::Serialize)]
pub struct QueueDepth {
    pub batch_count: usize,
    pub byte_count: usize,
    pub batch_capacity: usize,
    pub byte_capacity: usize,
}

impl QueueDepth {
    pub fn utilization_pct(&self) -> f64 {
        if self.batch_capacity == 0 {
            return 0.0;
        }
        let batch_pct = self.batch_count as f64 / self.batch_capacity as f64;
        let byte_pct = if self.byte_capacity > 0 {
            self.byte_count as f64 / self.byte_capacity as f64
        } else {
            0.0
        };
        batch_pct.max(byte_pct) * 100.0
    }
}

/// Cumulative sink statistics.
#[derive(Debug, Clone, Copy, Default)]
pub struct SinkStats {
    pub accepted: u64,
    pub rejected_full: u64,
    pub rejected_closed: u64,
    pub shed: u64,
    pub total_bytes: u64,
    pub total_messages: u64,
}

/// Error returned when a batch cannot be accepted.
pub enum SinkError {
    /// Queue is at capacity. The batch is returned so the caller can retry or shed.
    Full(IngestionBatch),
    /// The consumer side has been dropped; this sink will never accept again.
    Closed,
    /// A cancellation signal was received.
    Cancelled,
}

impl std::fmt::Debug for SinkError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SinkError::Full(_) => f.write_str("SinkError::Full(...)"),
            SinkError::Closed => f.write_str("SinkError::Closed"),
            SinkError::Cancelled => f.write_str("SinkError::Cancelled"),
        }
    }
}

impl std::fmt::Display for SinkError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SinkError::Full(_) => f.write_str("batch sink full"),
            SinkError::Closed => f.write_str("batch sink closed"),
            SinkError::Cancelled => f.write_str("batch sink cancelled"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queue_depth_utilization() {
        let depth = QueueDepth {
            batch_count: 50,
            byte_count: 500,
            batch_capacity: 100,
            byte_capacity: 1000,
        };
        assert!((depth.utilization_pct() - 50.0).abs() < 0.01);
    }

    #[test]
    fn queue_depth_utilization_byte_dominant() {
        let depth = QueueDepth {
            batch_count: 10,
            byte_count: 900,
            batch_capacity: 100,
            byte_capacity: 1000,
        };
        assert!((depth.utilization_pct() - 90.0).abs() < 0.01);
    }

    #[test]
    fn queue_depth_zero_capacity() {
        let depth = QueueDepth::default();
        assert!((depth.utilization_pct() - 0.0).abs() < 0.01);
    }

    #[test]
    fn sink_error_display() {
        let batch = IngestionBatch::new(vec![], String::new(), String::new(), 0, 0);
        let err = SinkError::Full(batch);
        assert_eq!(format!("{err}"), "batch sink full");
        assert_eq!(format!("{}", SinkError::Closed), "batch sink closed");
        assert_eq!(format!("{}", SinkError::Cancelled), "batch sink cancelled");
    }
}
