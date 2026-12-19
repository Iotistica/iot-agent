use serde_json::Value;

#[derive(Clone, Debug)]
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

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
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

#[derive(Clone, Debug)]
pub struct SerializeResult {
    pub json_string: String,
    pub json_bytes: u32,
    pub compressed: Option<Vec<u8>>,
    pub compressed_bytes: u32,
    pub compression_ratio: f64,
    pub serialize_ms: f64,
    pub compress_ms: f64,
    pub total_ms: f64,
}

pub struct ProcessedChunk {
    pub chunk_index: u32,
    pub total_chunks: u32,
    pub readings_in_chunk: u32,
    pub json_string: Option<String>,
    pub compressed: Option<Vec<u8>>,
    pub json_bytes: u32,
    pub compressed_bytes: u32,
    pub compression_ratio: f64,
}

pub struct BatchTiming {
    pub json_parse_ms: f64,
    pub flatten_ms: f64,
    pub chunk_ms: f64,
    pub enrich_ms: f64,
    pub serialize_ms: f64,
    pub compress_ms: f64,
    pub total_ms: f64,
}

pub struct BatchResult {
    pub chunks: Vec<ProcessedChunk>,
    pub quarantined_count: u32,
    pub failed_count: u32,
    pub total_readings_input: u32,
    pub successfully_chunked: u32,
    pub timing: BatchTiming,
}

#[derive(Debug)]
pub enum PublishCoreError {
    Serialization(String),
    UnknownFormat(String),
}

impl std::fmt::Display for PublishCoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Serialization(e) => write!(f, "Serialization failed: {e}"),
            Self::UnknownFormat(fmt) => write!(f, "Unknown payload format: {fmt}"),
        }
    }
}

impl std::error::Error for PublishCoreError {}
