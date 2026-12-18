use serde::{Deserialize, Serialize};
use std::collections::HashMap;

// --- Config types (deserialized from JSON pushed by JS) ---

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MetricConfig {
    pub name: String,
    pub device_name: Option<String>,
    pub scope: Option<String>,
    pub source_pattern: Option<String>,
    pub protocol_pattern: Option<String>,
    pub enabled: bool,
    pub methods: Vec<String>,
    pub threshold: f64,
    pub window_size: usize,
    pub expected_range: Option<(f64, f64)>,
    pub min_confidence: Option<f64>,
    pub cooldown_ms: Option<u64>,
    pub mad_epsilon: Option<f64>,
    pub mad_relative_epsilon: Option<f64>,
    pub std_dev_epsilon: Option<f64>,
    pub std_dev_relative_epsilon: Option<f64>,
    pub seasonality: Option<String>,
    pub fusion: Option<FusionConfig>,
    pub temporal: Option<TemporalConfig>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FusionConfig {
    pub enabled: Option<bool>,
    pub threshold: Option<f64>,
    pub weights: Option<HashMap<String, f64>>,
    pub minimum_agreement: Option<usize>,
    pub enable_overrides: Option<bool>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TemporalConfig {
    pub enabled: Option<bool>,
    pub required: Option<usize>,
    pub window_size: Option<usize>,
    pub bypass_on_critical: Option<bool>,
    pub require_consecutive: Option<bool>,
    pub preset: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PredictionCadenceConfig {
    pub min_interval_ms: Option<u64>,
    pub min_samples: Option<usize>,
    pub min_trend_change: Option<f64>,
    pub min_confidence_delta: Option<f64>,
    pub min_prediction_delta: Option<f64>,
}

impl Default for PredictionCadenceConfig {
    fn default() -> Self {
        Self {
            min_interval_ms: Some(60_000),
            min_samples: Some(10),
            min_trend_change: Some(0.1),
            min_confidence_delta: Some(0.1),
            min_prediction_delta: Some(0.05),
        }
    }
}

// --- Detection types ---

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DetectionResult {
    pub method: String,
    pub is_anomaly: bool,
    pub confidence: f64,
    pub deviation: f64,
    pub expected_range: (f64, f64),
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub baseline_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effective_threshold: Option<f64>,
}

// --- Baseline types (loaded from SQLite via JS) ---

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DetectorBaseline {
    pub kind: String,
    pub sample_count: usize,
    pub mean: Option<f64>,
    pub std_dev: Option<f64>,
    pub median: Option<f64>,
    pub mad: Option<f64>,
}

impl DetectorBaseline {
    pub fn has_zscore(&self) -> bool {
        self.mean.is_some() && self.std_dev.is_some()
    }

    pub fn has_mad(&self) -> bool {
        self.median.is_some() && self.mad.is_some()
    }

    pub fn to_composite(&self, fallback_sample_count: usize) -> CompositeBaseline {
        CompositeBaseline {
            sample_count: if self.sample_count > 0 {
                self.sample_count
            } else {
                fallback_sample_count
            },
            mean: self.mean,
            std_dev: self.std_dev,
            median: self.median,
            mad: self.mad,
        }
    }
}

#[derive(Clone, Debug)]
pub struct CompositeBaseline {
    pub sample_count: usize,
    pub mean: Option<f64>,
    pub std_dev: Option<f64>,
    pub median: Option<f64>,
    pub mad: Option<f64>,
}

impl CompositeBaseline {
    pub fn has_mad(&self) -> bool {
        self.median.is_some() && self.mad.is_some()
    }

    pub fn has_zscore(&self) -> bool {
        self.mean.is_some() && self.std_dev.is_some()
    }
}

// --- Batch I/O types ---

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DataPointInput {
    pub metric: String,
    pub value: f64,
    pub timestamp: u64,
    pub device_state: String,
    pub device_id: String,
    pub config_name: String,
    pub quality: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BatchResult {
    pub scores: HashMap<String, f64>,
    pub metadata: HashMap<String, MetadataEntry>,
    pub alerts: Vec<AlertOutput>,
    pub predictions: HashMap<String, PredictionOutput>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MetadataEntry {
    pub threshold: f64,
    pub methods: Vec<String>,
    pub samples: usize,
    pub config_name: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AlertOutput {
    pub method: String,
    pub metric: String,
    pub value: f64,
    pub device_state: String,
    pub device_id: String,
    pub severity: String,
    pub severity_reason: String,
    pub confidence: f64,
    pub deviation: f64,
    pub expected_range: (f64, f64),
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub baseline_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effective_threshold: Option<f64>,
    pub recent_values: Vec<f64>,
    pub baseline_mean: f64,
    pub baseline_std_dev: f64,
    pub trend: String,
    pub window_size: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PredictionOutput {
    pub current: f64,
    pub predicted_next: f64,
    pub trend: String,
    pub trend_strength: f64,
    pub confidence: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_to_threshold: Option<TimeToThresholdOutput>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TimeToThresholdOutput {
    pub threshold: f64,
    pub estimated_seconds: f64,
    pub direction: String,
}

// --- Feed batch types (new fast path — bypasses per-point JS overhead) ---

#[derive(Deserialize, Debug)]
pub struct FeedReading {
    pub m: String,
    pub v: f64,
    pub ts: u64,
    pub did: String,
    pub ds: String,
    pub q: Option<String>,
    pub w: Option<bool>,
    pub src: Option<String>,
    pub proto: Option<String>,
    pub unit: Option<String>,
    pub dn: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FeedBatchResult {
    pub scores: HashMap<String, f64>,
    pub metadata: HashMap<String, MetadataEntry>,
    pub alerts: Vec<AlertOutput>,
    pub predictions: HashMap<String, PredictionOutput>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[serde(default)]
    pub observed: Vec<ObservedMetric>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ObservedMetric {
    pub name: String,
    pub source_id: String,
    pub source: String,
    pub protocol: Option<String>,
    pub unit: Option<String>,
    pub timestamp: u64,
}

// --- Engine options ---

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EngineOptions {
    pub min_confidence: Option<f64>,
    pub prediction_cadence: Option<PredictionCadenceConfig>,
}

// --- Baseline export ---

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BaselineExport {
    pub mean: f64,
    pub std_dev: f64,
    pub median: f64,
    pub mad: f64,
    pub sample_count: usize,
}
