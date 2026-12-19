use publish_core::{BatchConfig, BatchResult, BatchTiming, PublishCoreError};
use serde_json::Value;

use super::RouteBinding;

/// Batch-level context shared across all subscriptions in one routing cycle.
pub struct BatchContext {
    pub endpoint_name: String,
    pub external_node_name: String,
    pub external_group_name: String,
    pub timestamp_ms: f64,
    pub timestamp_iso: Option<String>,
    pub protocol: Option<String>,
    pub msg_id: Option<String>,
}

/// Reconstruct the message array structure expected by publish-core.
///
/// Clones readings into an owned Value — the single materialization point
/// in the pipeline. All prior stages (filter, throttle) operate on
/// borrowed references.
pub fn reconstruct_messages(readings: &[&Value]) -> Value {
    if readings.is_empty() {
        return Value::Array(vec![]);
    }
    let readings_array: Vec<Value> = readings.iter().map(|r| (*r).clone()).collect();
    Value::Array(vec![serde_json::json!({ "readings": readings_array })])
}

/// Format filtered+throttled readings for one subscription via publish-core.
pub fn format_for_binding(
    messages: Value,
    binding: &RouteBinding,
    context: &BatchContext,
) -> Result<BatchResult, PublishCoreError> {
    let config = BatchConfig {
        payload_format: binding.payload_format.clone(),
        max_readings_per_chunk: binding.max_readings_per_chunk,
        max_packet_size_bytes: binding.max_packet_size_bytes,
        filter_bad_quality: binding.filter_bad_quality,
        compress: binding.compress,
        compression_level: if binding.compress {
            Some(binding.compression_level)
        } else {
            None
        },
        external_node_name: context.external_node_name.clone(),
        external_group_name: context.external_group_name.clone(),
        timestamp_ms: context.timestamp_ms,
        timestamp_iso: context.timestamp_iso.clone(),
        protocol: context.protocol.clone(),
        msg_id: context.msg_id.clone(),
        ml_schema: binding.ml_schema.clone(),
        context: binding.context.clone(),
        dataset: binding.dataset_config.clone(),
    };

    publish_core::process_batch_impl(messages, &config)
}

pub fn empty_batch_result() -> BatchResult {
    BatchResult {
        chunks: Vec::new(),
        quarantined_count: 0,
        failed_count: 0,
        total_readings_input: 0,
        successfully_chunked: 0,
        timing: BatchTiming {
            json_parse_ms: 0.0,
            flatten_ms: 0.0,
            chunk_ms: 0.0,
            enrich_ms: 0.0,
            serialize_ms: 0.0,
            compress_ms: 0.0,
            total_ms: 0.0,
        },
    }
}
