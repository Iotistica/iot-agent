mod batch_sink;

pub use batch_sink::{BatchSink, QueueDepth, SinkError, SinkStats};

use std::time::Instant;

/// Protocol-independent transport envelope for ingested telemetry.
///
/// Preserves the existing JSON payload bytes verbatim — no deserialization or
/// reserialization on the legacy compatibility path. Unknown fields and existing
/// JSON naming conventions are preserved by carrying raw bytes.
pub struct IngestionBatch {
    /// Raw JSON bytes — typically a JSON array of messages as produced by the
    /// IPC consumer's `build_json_array`. Consumers that need structured access
    /// parse this; the legacy N-API path forwards it as-is.
    pub payload: Vec<u8>,
    /// Which adapter/endpoint produced this batch (e.g. "opc-ua-1", "modbus-rtu-0").
    pub source_endpoint: String,
    /// Ingestion protocol identifier ("opcua", "modbus", "mqtt", "bacnet", …).
    pub protocol: String,
    /// Number of individual messages/readings in `payload`.
    pub message_count: u32,
    /// Original byte size of the frames before JSON array wrapping.
    pub byte_count: u32,
    /// Monotonic timestamp of batch creation, for age-based shedding/eviction.
    pub created_at: Instant,
}

impl IngestionBatch {
    pub fn new(
        payload: Vec<u8>,
        source_endpoint: String,
        protocol: String,
        message_count: u32,
        byte_count: u32,
    ) -> Self {
        Self {
            payload,
            source_endpoint,
            protocol,
            message_count,
            byte_count,
            created_at: Instant::now(),
        }
    }

    pub fn payload_len(&self) -> usize {
        self.payload.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ingestion_batch_construction() {
        let batch = IngestionBatch::new(
            b"[{\"metric\":\"temp\",\"value\":42}]".to_vec(),
            "opc-ua-1".into(),
            "opcua".into(),
            1,
            30,
        );
        assert_eq!(batch.source_endpoint, "opc-ua-1");
        assert_eq!(batch.protocol, "opcua");
        assert_eq!(batch.message_count, 1);
        assert_eq!(batch.byte_count, 30);
        assert_eq!(batch.payload_len(), 30);
    }

    #[test]
    fn sink_stats_default() {
        let stats = SinkStats::default();
        assert_eq!(stats.accepted, 0);
        assert_eq!(stats.rejected_full, 0);
        assert_eq!(stats.rejected_closed, 0);
        assert_eq!(stats.total_bytes, 0);
        assert_eq!(stats.total_messages, 0);
    }
}
