use crossbeam_channel::{Receiver, Sender, TrySendError};
use iotistica_runtime_core::telemetry::{
    BatchSink, IngestionBatch, QueueDepth, SinkError, SinkStats,
};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

pub struct ChannelBatchSink {
    tx: Sender<IngestionBatch>,
    rx: Receiver<IngestionBatch>,
    max_batches: usize,
    max_bytes: usize,
    current_bytes: AtomicU64,
    closed: AtomicBool,
    accepted: AtomicU64,
    rejected_full: AtomicU64,
    rejected_closed: AtomicU64,
    total_bytes: AtomicU64,
    total_messages: AtomicU64,
}

impl ChannelBatchSink {
    pub fn new(max_batches: usize, max_bytes: usize) -> Self {
        let (tx, rx) = crossbeam_channel::bounded(max_batches);
        Self {
            tx,
            rx,
            max_batches,
            max_bytes,
            current_bytes: AtomicU64::new(0),
            closed: AtomicBool::new(false),
            accepted: AtomicU64::new(0),
            rejected_full: AtomicU64::new(0),
            rejected_closed: AtomicU64::new(0),
            total_bytes: AtomicU64::new(0),
            total_messages: AtomicU64::new(0),
        }
    }

    pub fn receiver(&self) -> &Receiver<IngestionBatch> {
        &self.rx
    }

    pub fn close(&self) {
        self.closed.store(true, Ordering::Release);
    }

    fn would_exceed_bytes(&self, batch: &IngestionBatch) -> bool {
        if self.max_bytes == 0 {
            return false;
        }
        let current = self.current_bytes.load(Ordering::Relaxed);
        current + batch.payload_len() as u64 > self.max_bytes as u64
    }
}

impl BatchSink for ChannelBatchSink {
    fn accept(&self, batch: IngestionBatch) -> Result<(), SinkError> {
        if self.closed.load(Ordering::Acquire) {
            self.rejected_closed.fetch_add(1, Ordering::Relaxed);
            return Err(SinkError::Closed);
        }
        if self.would_exceed_bytes(&batch) {
            self.rejected_full.fetch_add(1, Ordering::Relaxed);
            return Err(SinkError::Full(batch));
        }
        let payload_len = batch.payload_len() as u64;
        let msg_count = batch.message_count as u64;
        match self.tx.try_send(batch) {
            Ok(()) => {
                self.current_bytes.fetch_add(payload_len, Ordering::Relaxed);
                self.accepted.fetch_add(1, Ordering::Relaxed);
                self.total_bytes.fetch_add(payload_len, Ordering::Relaxed);
                self.total_messages.fetch_add(msg_count, Ordering::Relaxed);
                Ok(())
            }
            Err(TrySendError::Full(batch)) => {
                self.rejected_full.fetch_add(1, Ordering::Relaxed);
                Err(SinkError::Full(batch))
            }
            Err(TrySendError::Disconnected(_)) => {
                self.rejected_closed.fetch_add(1, Ordering::Relaxed);
                Err(SinkError::Closed)
            }
        }
    }

    fn try_accept_timeout(&self, batch: IngestionBatch, timeout: Duration) -> Result<(), SinkError> {
        if self.closed.load(Ordering::Acquire) {
            self.rejected_closed.fetch_add(1, Ordering::Relaxed);
            return Err(SinkError::Closed);
        }
        if self.would_exceed_bytes(&batch) {
            self.rejected_full.fetch_add(1, Ordering::Relaxed);
            return Err(SinkError::Full(batch));
        }
        let payload_len = batch.payload_len() as u64;
        let msg_count = batch.message_count as u64;
        match self.tx.send_timeout(batch, timeout) {
            Ok(()) => {
                self.current_bytes.fetch_add(payload_len, Ordering::Relaxed);
                self.accepted.fetch_add(1, Ordering::Relaxed);
                self.total_bytes.fetch_add(payload_len, Ordering::Relaxed);
                self.total_messages.fetch_add(msg_count, Ordering::Relaxed);
                Ok(())
            }
            Err(crossbeam_channel::SendTimeoutError::Timeout(batch)) => {
                self.rejected_full.fetch_add(1, Ordering::Relaxed);
                Err(SinkError::Full(batch))
            }
            Err(crossbeam_channel::SendTimeoutError::Disconnected(_)) => {
                self.rejected_closed.fetch_add(1, Ordering::Relaxed);
                Err(SinkError::Closed)
            }
        }
    }

    fn queue_depth(&self) -> QueueDepth {
        QueueDepth {
            batch_count: self.tx.len(),
            byte_count: self.current_bytes.load(Ordering::Relaxed) as usize,
            batch_capacity: self.max_batches,
            byte_capacity: self.max_bytes,
        }
    }

    fn stats(&self) -> SinkStats {
        SinkStats {
            accepted: self.accepted.load(Ordering::Relaxed),
            rejected_full: self.rejected_full.load(Ordering::Relaxed),
            rejected_closed: self.rejected_closed.load(Ordering::Relaxed),
            shed: 0,
            total_bytes: self.total_bytes.load(Ordering::Relaxed),
            total_messages: self.total_messages.load(Ordering::Relaxed),
        }
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
}

impl ChannelBatchSink {
    pub fn drain_received_bytes(&self, bytes: u64) {
        self.current_bytes.fetch_sub(bytes, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_batch(size: usize, count: u32) -> IngestionBatch {
        let payload = vec![0u8; size];
        IngestionBatch::new(payload, "test".into(), "opcua".into(), count, size as u32)
    }

    #[test]
    fn accept_and_receive() {
        let sink = ChannelBatchSink::new(10, 0);
        let batch = make_batch(100, 5);
        sink.accept(batch).unwrap();
        let received = sink.receiver().try_recv().unwrap();
        assert_eq!(received.message_count, 5);
        assert_eq!(received.payload_len(), 100);
    }

    #[test]
    fn reject_when_full_by_count() {
        let sink = ChannelBatchSink::new(2, 0);
        sink.accept(make_batch(10, 1)).unwrap();
        sink.accept(make_batch(10, 1)).unwrap();
        match sink.accept(make_batch(10, 1)) {
            Err(SinkError::Full(_)) => {}
            other => panic!("expected Full, got {:?}", other),
        }
        assert_eq!(sink.stats().rejected_full, 1);
    }

    #[test]
    fn reject_when_full_by_bytes() {
        let sink = ChannelBatchSink::new(100, 50);
        sink.accept(make_batch(30, 1)).unwrap();
        match sink.accept(make_batch(30, 1)) {
            Err(SinkError::Full(_)) => {}
            other => panic!("expected Full, got {:?}", other),
        }
        assert_eq!(sink.stats().rejected_full, 1);
    }

    #[test]
    fn reject_when_closed() {
        let sink = ChannelBatchSink::new(10, 0);
        sink.close();
        match sink.accept(make_batch(10, 1)) {
            Err(SinkError::Closed) => {}
            other => panic!("expected Closed, got {:?}", other),
        }
        assert_eq!(sink.stats().rejected_closed, 1);
    }

    #[test]
    fn stats_accumulate() {
        let sink = ChannelBatchSink::new(100, 0);
        sink.accept(make_batch(50, 3)).unwrap();
        sink.accept(make_batch(70, 5)).unwrap();
        let stats = sink.stats();
        assert_eq!(stats.accepted, 2);
        assert_eq!(stats.total_bytes, 120);
        assert_eq!(stats.total_messages, 8);
    }

    #[test]
    fn queue_depth_tracking() {
        let sink = ChannelBatchSink::new(10, 1024);
        sink.accept(make_batch(100, 1)).unwrap();
        sink.accept(make_batch(200, 1)).unwrap();
        let depth = sink.queue_depth();
        assert_eq!(depth.batch_count, 2);
        assert_eq!(depth.byte_count, 300);
        assert_eq!(depth.batch_capacity, 10);
        assert_eq!(depth.byte_capacity, 1024);
    }

    #[test]
    fn drain_bytes_updates_budget() {
        let sink = ChannelBatchSink::new(10, 200);
        sink.accept(make_batch(100, 1)).unwrap();
        let _ = sink.receiver().try_recv().unwrap();
        sink.drain_received_bytes(100);
        sink.accept(make_batch(100, 1)).unwrap();
        assert_eq!(sink.queue_depth().byte_count, 100);
    }

    #[test]
    fn try_accept_timeout_returns_full() {
        let sink = ChannelBatchSink::new(1, 0);
        sink.accept(make_batch(10, 1)).unwrap();
        match sink.try_accept_timeout(make_batch(10, 1), Duration::from_millis(1)) {
            Err(SinkError::Full(_)) => {}
            other => panic!("expected Full, got {:?}", other),
        }
    }
}
