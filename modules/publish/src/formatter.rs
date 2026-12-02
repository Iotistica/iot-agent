use napi::bindgen_prelude::*;
use napi_derive::napi;
use serde_json::Value;
use std::time::Instant;

use crate::set_thread_name;

// ── NAPI wrapper types (delegate to publish_core types) ─────────────────────

#[napi(object)]
#[derive(Clone)]
pub struct SerializeResult {
    pub json_string: String,
    pub json_bytes: u32,
    pub compressed: Option<Buffer>,
    pub compressed_bytes: u32,
    pub compression_ratio: f64,
    pub serialize_ms: f64,
    pub compress_ms: f64,
    pub total_ms: f64,
}

impl From<publish_core::SerializeResult> for SerializeResult {
    fn from(r: publish_core::SerializeResult) -> Self {
        Self {
            json_string: r.json_string,
            json_bytes: r.json_bytes,
            compressed: r.compressed.map(Buffer::from),
            compressed_bytes: r.compressed_bytes,
            compression_ratio: r.compression_ratio,
            serialize_ms: r.serialize_ms,
            compress_ms: r.compress_ms,
            total_ms: r.total_ms,
        }
    }
}

#[napi(object)]
#[derive(Clone)]
pub struct BatchConfig {
    pub payload_format: String,
    pub max_readings_per_chunk: u32,
    pub max_packet_size_bytes: Option<u32>,
    pub filter_bad_quality: bool,
    pub compress: bool,
    pub compression_level: Option<i32>,
    pub external_node_name: String,
    pub external_group_name: String,
    pub timestamp_ms: f64,
    pub timestamp_iso: Option<String>,
    pub protocol: Option<String>,
    pub msg_id: Option<String>,
    pub ml_schema: Option<String>,
    pub context: Option<Value>,
    pub dataset: Option<DatasetConfig>,
}

#[napi(object)]
#[derive(Clone)]
pub struct DatasetConfig {
    pub id: String,
    pub name: String,
    pub window_secs: Option<f64>,
    pub missing_values: Option<String>,
    pub normalization: Option<String>,
    pub exclude_bad_quality: Option<bool>,
    pub remove_outliers: Option<bool>,
    pub outlier_method: Option<String>,
    pub output_format: Option<String>,
}

#[napi(object)]
pub struct ProcessedChunk {
    pub chunk_index: u32,
    pub total_chunks: u32,
    pub readings_in_chunk: u32,
    pub json_string: Option<String>,
    pub compressed: Option<Buffer>,
    pub json_bytes: u32,
    pub compressed_bytes: u32,
    pub compression_ratio: f64,
}

#[napi(object)]
pub struct BatchTiming {
    pub json_parse_ms: f64,
    pub flatten_ms: f64,
    pub chunk_ms: f64,
    pub enrich_ms: f64,
    pub serialize_ms: f64,
    pub compress_ms: f64,
    pub total_ms: f64,
}

#[napi(object)]
pub struct BatchResult {
    pub chunks: Vec<ProcessedChunk>,
    pub quarantined_count: u32,
    pub failed_count: u32,
    pub total_readings_input: u32,
    pub successfully_chunked: u32,
    pub timing: BatchTiming,
}

// ── Conversion helpers ──────────────────────────────────────────────────────

fn to_core_config(c: &BatchConfig) -> publish_core::BatchConfig {
    publish_core::BatchConfig {
        payload_format: c.payload_format.clone(),
        max_readings_per_chunk: c.max_readings_per_chunk,
        max_packet_size_bytes: c.max_packet_size_bytes,
        filter_bad_quality: c.filter_bad_quality,
        compress: c.compress,
        compression_level: c.compression_level,
        external_node_name: c.external_node_name.clone(),
        external_group_name: c.external_group_name.clone(),
        timestamp_ms: c.timestamp_ms,
        timestamp_iso: c.timestamp_iso.clone(),
        protocol: c.protocol.clone(),
        msg_id: c.msg_id.clone(),
        ml_schema: c.ml_schema.clone(),
        context: c.context.clone(),
        dataset: c.dataset.as_ref().map(to_core_dataset),
    }
}

fn to_core_dataset(d: &DatasetConfig) -> publish_core::DatasetConfig {
    publish_core::DatasetConfig {
        id: d.id.clone(),
        name: d.name.clone(),
        window_secs: d.window_secs,
        missing_values: d.missing_values.clone(),
        normalization: d.normalization.clone(),
        exclude_bad_quality: d.exclude_bad_quality,
        remove_outliers: d.remove_outliers,
        outlier_method: d.outlier_method.clone(),
        output_format: d.output_format.clone(),
    }
}

fn from_core_result(r: publish_core::BatchResult) -> BatchResult {
    BatchResult {
        chunks: r.chunks.into_iter().map(|c| ProcessedChunk {
            chunk_index: c.chunk_index,
            total_chunks: c.total_chunks,
            readings_in_chunk: c.readings_in_chunk,
            json_string: c.json_string,
            compressed: c.compressed.map(Buffer::from),
            json_bytes: c.json_bytes,
            compressed_bytes: c.compressed_bytes,
            compression_ratio: c.compression_ratio,
        }).collect(),
        quarantined_count: r.quarantined_count,
        failed_count: r.failed_count,
        total_readings_input: r.total_readings_input,
        successfully_chunked: r.successfully_chunked,
        timing: BatchTiming {
            json_parse_ms: r.timing.json_parse_ms,
            flatten_ms: r.timing.flatten_ms,
            chunk_ms: r.timing.chunk_ms,
            enrich_ms: r.timing.enrich_ms,
            serialize_ms: r.timing.serialize_ms,
            compress_ms: r.timing.compress_ms,
            total_ms: r.timing.total_ms,
        },
    }
}

fn core_err(e: publish_core::PublishCoreError) -> Error {
    Error::from_reason(e.to_string())
}

// ── NAPI exports ─────────────────────────────────────────────────────────────

#[napi]
pub struct PublishFormatter;

#[napi]
impl PublishFormatter {
    #[napi]
    pub async fn serialize_payload(
        payload: Value,
        compress: bool,
        compression_level: Option<i32>,
    ) -> Result<SerializeResult> {
        tokio::task::spawn_blocking(move || {
            set_thread_name("publish-legacy");
            publish_core::serialize_payload_impl(payload, compress, compression_level.unwrap_or(3))
                .map(SerializeResult::from)
                .map_err(core_err)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn process_batch(
        messages: Value,
        config: BatchConfig,
    ) -> Result<BatchResult> {
        tokio::task::spawn_blocking(move || {
            set_thread_name("publish-batch");
            let core_config = to_core_config(&config);
            publish_core::process_batch_impl(messages, &core_config)
                .map(from_core_result)
                .map_err(core_err)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }

    #[napi]
    pub async fn process_batch_from_json(
        json_buf: Buffer,
        config: BatchConfig,
    ) -> Result<BatchResult> {
        let json_bytes = json_buf.to_vec();
        tokio::task::spawn_blocking(move || {
            set_thread_name("publish-batch");
            let parse_start = Instant::now();
            let messages: Value = serde_json::from_slice(&json_bytes)
                .map_err(|e| Error::from_reason(format!("JSON parse: {e}")))?;
            let json_parse_ms = parse_start.elapsed().as_secs_f64() * 1000.0;
            let core_config = to_core_config(&config);
            let mut result = publish_core::process_batch_impl(messages, &core_config)
                .map(from_core_result)
                .map_err(core_err)?;
            result.timing.json_parse_ms = json_parse_ms;
            result.timing.total_ms += json_parse_ms;
            Ok(result)
        })
        .await
        .map_err(|e| Error::from_reason(format!("Task panicked: {e}")))?
    }
}
