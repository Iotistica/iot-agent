mod alert;
mod buffer;
mod confidence;
mod detectors;
mod device_state;
mod forecaster;
mod fusion;
mod seasonality;
mod types;
mod storage;
mod worker;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use napi::bindgen_prelude::*;
use napi_derive::napi;

use buffer::CircularBuffer;
use detectors::DetectorRegistry;
use forecaster::ForecastCadenceState;
use types::*;

fn is_uuid_like(s: &str) -> bool {
    s.len() == 36
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() || b == b'-')
}

fn strip_system_prefix(metric: &str) -> Option<&str> {
    // pattern: {uuid}_system_{bare}  where uuid is 36 chars
    if metric.len() > 44 && metric.as_bytes().get(36) == Some(&b'_') {
        let prefix_tag = &metric[37..43];
        if prefix_tag == "system" && metric.as_bytes().get(43) == Some(&b'_') {
            let uuid_part = &metric[..36];
            if is_uuid_like(uuid_part) {
                return Some(&metric[44..]);
            }
        }
    }
    None
}

fn strip_endpoint_prefix(metric: &str) -> Option<&str> {
    // pattern: {uuid}_{uuid}_{bare}  (36 + 1 + 36 + 1 = 74 prefix)
    if metric.len() > 74
        && metric.as_bytes().get(36) == Some(&b'_')
        && metric.as_bytes().get(73) == Some(&b'_')
    {
        let first = &metric[..36];
        let second = &metric[37..73];
        if is_uuid_like(first) && is_uuid_like(second) {
            return Some(&metric[74..]);
        }
    }
    None
}

fn create_alert(
    point: &DataPointInput,
    buffer: &mut CircularBuffer,
    config: &MetricConfig,
    result: &DetectionResult,
) -> AlertOutput {
    let method_threshold = result.effective_threshold.unwrap_or(config.threshold);
    let severity = alert::calculate_severity(
        result.confidence,
        result.deviation,
        Some(result.method.as_str()),
        Some(method_threshold),
    );
    let severity_reason = alert::generate_severity_reason(
        result.confidence,
        result.deviation,
        severity,
        Some(result.method.as_str()),
        Some(method_threshold),
    );

    AlertOutput {
        method: result.method.clone(),
        metric: point.metric.clone(),
        value: point.value,
        device_state: point.device_state.clone(),
        device_id: point.device_id.clone(),
        severity: severity.into(),
        severity_reason,
        confidence: result.confidence,
        deviation: result.deviation,
        expected_range: result.expected_range,
        message: result.message.clone(),
        baseline_source: result.baseline_source.clone(),
        effective_threshold: result.effective_threshold,
        recent_values: buffer.get_recent_values(10),
        baseline_mean: buffer.mean,
        baseline_std_dev: buffer.std_dev,
        trend: buffer.get_trend().into(),
        window_size: buffer.size,
    }
}

fn get_methods_to_run(config: &MetricConfig) -> Vec<String> {
    let mut methods = config.methods.clone();
    if config.expected_range.is_some() && !methods.contains(&"expected_range".to_string()) {
        methods.insert(0, "expected_range".to_string());
    }
    methods
}

pub(crate) struct EngineInner {
    pub(crate) configs: Vec<MetricConfig>,
    pub(crate) config_map: HashMap<String, usize>,
    pub(crate) buffers: HashMap<String, CircularBuffer>,
    pub(crate) buffer_rule_map: HashMap<String, String>,
    pub(crate) baselines: HashMap<String, DetectorBaseline>,
    pub(crate) detectors: DetectorRegistry,
    pub(crate) anomaly_scores: HashMap<String, f64>,
    pub(crate) anomaly_metadata: HashMap<String, MetadataEntry>,
    pub(crate) prediction_state: HashMap<String, ForecastCadenceState>,
    pub(crate) predictions: HashMap<String, PredictionOutput>,
    pub(crate) min_confidence: f64,
    pub(crate) prediction_cadence: PredictionCadenceConfig,
    pub(crate) dirty_keys: std::collections::HashSet<String>,
}

impl EngineInner {
    pub(crate) fn new() -> Self {
        Self {
            configs: Vec::new(),
            config_map: HashMap::new(),
            buffers: HashMap::new(),
            buffer_rule_map: HashMap::new(),
            baselines: HashMap::new(),
            detectors: DetectorRegistry::new(),
            anomaly_scores: HashMap::new(),
            anomaly_metadata: HashMap::new(),
            prediction_state: HashMap::new(),
            predictions: HashMap::new(),
            min_confidence: 0.6,
            prediction_cadence: PredictionCadenceConfig::default(),
            dirty_keys: std::collections::HashSet::new(),
        }
    }

    fn get_config(&self, config_name: &str) -> Option<&MetricConfig> {
        self.config_map
            .get(config_name)
            .and_then(|&idx| self.configs.get(idx))
    }

    pub(crate) fn match_config(&self, metric: &str, source_name: &str, protocol: &str) -> Option<&MetricConfig> {
        let point_scoped: Vec<&MetricConfig> = self
            .configs
            .iter()
            .filter(|m| m.scope.is_none() || m.scope.as_deref() == Some("point"))
            .collect();

        // Exact name match
        if let Some(c) = point_scoped.iter().find(|c| c.name == metric) {
            return Some(c);
        }

        // deviceName prefix: "{deviceName}_{name}" === metricName
        for c in &point_scoped {
            if let Some(ref dn) = c.device_name {
                let combined = format!("{}_{}", dn, c.name);
                if combined == metric {
                    return Some(c);
                }
            }
        }

        // System prefix: strip uuid_system_ prefix, match bare name
        if let Some(bare) = strip_system_prefix(metric) {
            if let Some(c) = point_scoped.iter().find(|c| c.name == bare) {
                return Some(c);
            }
        }

        // Endpoint prefix: strip uuid_uuid_ prefix, match bare name
        if let Some(bare) = strip_endpoint_prefix(metric) {
            if let Some(c) = point_scoped.iter().find(|c| c.name == bare) {
                return Some(c);
            }
        }

        // Source-scoped
        if !source_name.is_empty() {
            for c in &self.configs {
                if c.scope.as_deref() == Some("source")
                    && c.enabled
                    && c.source_pattern.as_deref() == Some(source_name)
                {
                    return Some(c);
                }
            }
        }

        // Protocol-scoped
        if !protocol.is_empty() {
            let proto_lower = protocol.to_lowercase();
            for c in &self.configs {
                if c.scope.as_deref() == Some("protocol")
                    && c.enabled
                    && c.protocol_pattern
                        .as_deref()
                        .map(|p| p.to_lowercase())
                        .as_deref()
                        == Some(proto_lower.as_str())
                {
                    return Some(c);
                }
            }
        }

        None
    }

    fn make_buffer_key(metric: &str, time_slot: i32) -> String {
        format!("{}::{}", metric, time_slot)
    }

    fn ensure_buffer(&mut self, buffer_key: &str, window_size: usize) {
        if !self.buffers.contains_key(buffer_key) {
            self.buffers
                .insert(buffer_key.to_string(), CircularBuffer::new(window_size.max(100)));
        }
    }

    pub(crate) fn process_point(&mut self, point: &DataPointInput) -> Option<AlertOutput> {
        let config = self.get_config(&point.config_name)?.clone();

        if !config.enabled {
            return None;
        }

        let pattern = config.seasonality.as_deref().unwrap_or("none");
        let time_slot = seasonality::get_time_slot(point.timestamp, pattern);
        let buffer_key =
            Self::make_buffer_key(&point.metric, time_slot);

        self.ensure_buffer(&buffer_key, config.window_size);
        if !self.buffer_rule_map.contains_key(&buffer_key) {
            self.buffer_rule_map
                .insert(buffer_key.clone(), config.name.clone());
        }

        self.buffers
            .get_mut(&buffer_key)
            .unwrap()
            .add_value(point.value, point.timestamp);

        let db_baseline = self.baselines.get(&buffer_key).cloned();

        let methods_to_run = get_methods_to_run(&config);
        let min_confidence = config.min_confidence.unwrap_or(self.min_confidence);

        let alert = if methods_to_run.contains(&"fusion".to_string()) {
            self.run_fusion_detection(point, &buffer_key, &config, db_baseline.as_ref(), min_confidence)
        } else {
            self.run_individual_detection(point, &buffer_key, &config, &methods_to_run, db_baseline.as_ref(), min_confidence)
        };

        let buffer_size = self.buffers.get(&buffer_key).map(|b| b.size).unwrap_or(0);
        self.dirty_keys.insert(buffer_key.clone());
        self.anomaly_metadata.insert(
            buffer_key,
            MetadataEntry {
                threshold: config.threshold,
                methods: methods_to_run,
                samples: buffer_size,
                config_name: point.config_name.clone(),
            },
        );

        alert
    }

    fn run_fusion_detection(
        &mut self,
        point: &DataPointInput,
        buffer_key: &str,
        config: &MetricConfig,
        db_baseline: Option<&DetectorBaseline>,
        min_confidence: f64,
    ) -> Option<AlertOutput> {
        let buffer = self.buffers.get_mut(buffer_key).unwrap();
        let fusion_config = config.fusion.as_ref();

        let result = fusion::run_fusion(
            point.value,
            buffer,
            config,
            db_baseline,
            fusion_config,
            &mut self.detectors,
        );

        let max_confidence = result.detection.confidence;
        self.anomaly_scores
            .insert(buffer_key.to_string(), max_confidence);

        if result.detection.is_anomaly && result.detection.confidence >= min_confidence {
            let buffer = self.buffers.get_mut(buffer_key).unwrap();
            Some(create_alert(point, buffer, config, &result.detection))
        } else {
            None
        }
    }

    fn run_individual_detection(
        &mut self,
        point: &DataPointInput,
        buffer_key: &str,
        config: &MetricConfig,
        methods: &[String],
        db_baseline: Option<&DetectorBaseline>,
        min_confidence: f64,
    ) -> Option<AlertOutput> {
        let mut best_alert: Option<AlertOutput> = None;
        let mut max_confidence = 0.0_f64;

        for method in methods {
            let result = {
                let buffer = self.buffers.get_mut(buffer_key).unwrap();
                let detector = match self.detectors.get_mut(method) {
                    Some(d) => d,
                    None => continue,
                };
                detector.detect(point.value, buffer, config, db_baseline)
            };

            if result.confidence > max_confidence {
                max_confidence = result.confidence;
            }

            if result.is_anomaly && result.confidence >= min_confidence && best_alert.is_none() {
                let buffer = self.buffers.get_mut(buffer_key).unwrap();
                best_alert = Some(create_alert(point, buffer, config, &result));
            }
        }

        self.anomaly_scores
            .insert(buffer_key.to_string(), max_confidence);

        best_alert
    }

    pub(crate) fn run_forecasts(&mut self, points: &[DataPointInput], now: u64) {
        let cadence_config = self.prediction_cadence.clone();

        let mut keys: Vec<(String, String)> = Vec::new();
        for point in points {
            let config = match self.get_config(&point.config_name) {
                Some(c) => c,
                None => continue,
            };
            if !config.enabled {
                continue;
            }
            let pattern = config.seasonality.as_deref().unwrap_or("none");
            let time_slot = seasonality::get_time_slot(point.timestamp, pattern);
            let buffer_key =
                Self::make_buffer_key(&point.metric, time_slot);
            keys.push((buffer_key, point.config_name.clone()));
        }
        keys.dedup_by(|a, b| a.0 == b.0);

        for (buffer_key, config_name) in keys {
            let should_run = {
                let buffer = match self.buffers.get(&buffer_key) {
                    Some(b) => b,
                    None => continue,
                };
                let state = self
                    .prediction_state
                    .entry(buffer_key.clone())
                    .or_insert_with(ForecastCadenceState::new);
                forecaster::should_run_forecast(buffer, state, &cadence_config, now)
            };

            if !should_run {
                continue;
            }

            let prediction = {
                let buffer = self.buffers.get(&buffer_key).unwrap();
                forecaster::predict_linear(buffer)
            };

            let should_publish = if let Some(ref pred) = prediction {
                let state = self.prediction_state.get(&buffer_key).unwrap();
                forecaster::should_publish_forecast(pred, state, &cadence_config)
            } else {
                false
            };

            if should_publish {
                let mut output = prediction.as_ref().unwrap().clone();

                let expected_upper = self
                    .get_config(&config_name)
                    .and_then(|c| c.expected_range.map(|(_, upper)| upper));

                if let Some(upper) = expected_upper {
                    let buffer = self.buffers.get(&buffer_key).unwrap();
                    if let Some(ttt) = forecaster::estimate_time_to_threshold(
                        buffer,
                        upper,
                        cadence_config.min_interval_ms.unwrap_or(60_000),
                    ) {
                        output.time_to_threshold = Some(ttt);
                    }
                }

                self.predictions.insert(buffer_key.clone(), output);
            }

            let state = self.prediction_state.get_mut(&buffer_key).unwrap();
            forecaster::record_forecast_result(state, prediction.as_ref(), now);
        }
    }
}

#[napi]
pub struct AnomalyEngine {
    inner: Arc<Mutex<EngineInner>>,
}

#[napi]
impl AnomalyEngine {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(EngineInner::new())),
        }
    }

    #[napi]
    pub fn update_config(&self, configs_json: String) -> Result<()> {
        let configs: Vec<MetricConfig> = serde_json::from_str(&configs_json)
            .map_err(|e| Error::from_reason(format!("Invalid config JSON: {}", e)))?;

        let mut inner = self.inner.lock().unwrap();
        inner.config_map.clear();
        for (i, config) in configs.iter().enumerate() {
            inner.config_map.insert(config.name.clone(), i);
        }
        inner.configs = configs;
        Ok(())
    }

    #[napi]
    pub fn load_baselines(&self, baselines_json: String) -> Result<()> {
        let baselines: HashMap<String, DetectorBaseline> =
            serde_json::from_str(&baselines_json)
                .map_err(|e| Error::from_reason(format!("Invalid baselines JSON: {}", e)))?;

        let mut inner = self.inner.lock().unwrap();
        inner.baselines = baselines;
        Ok(())
    }

    #[napi]
    pub fn export_baselines(&self) -> Result<String> {
        let mut inner = self.inner.lock().unwrap();
        let mut exports: HashMap<String, BaselineExport> = HashMap::new();

        for (key, buffer) in &mut inner.buffers {
            if buffer.size == 0 {
                continue;
            }
            exports.insert(
                key.clone(),
                BaselineExport {
                    mean: buffer.mean,
                    std_dev: buffer.std_dev,
                    median: buffer.get_median(),
                    mad: buffer.get_mad(),
                    sample_count: buffer.size,
                },
            );
        }

        serde_json::to_string(&exports)
            .map_err(|e| Error::from_reason(format!("Baseline export serialization failed: {}", e)))
    }

    #[napi]
    pub fn process_batch(&self, points_json: String) -> Result<String> {
        let points: Vec<DataPointInput> = serde_json::from_str(&points_json)
            .map_err(|e| Error::from_reason(format!("Invalid batch JSON: {}", e)))?;

        let mut inner = self.inner.lock().unwrap();
        let mut alerts: Vec<AlertOutput> = Vec::new();

        inner.dirty_keys.clear();

        for point in &points {
            if let Some(alert) = inner.process_point(point) {
                alerts.push(alert);
            }
        }

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        inner.run_forecasts(&points, now);

        let mut delta_scores: HashMap<String, f64> = HashMap::with_capacity(inner.dirty_keys.len());
        let mut delta_metadata: HashMap<String, MetadataEntry> = HashMap::with_capacity(inner.dirty_keys.len());
        let mut delta_predictions: HashMap<String, PredictionOutput> = HashMap::new();

        for key in &inner.dirty_keys {
            if let Some(&score) = inner.anomaly_scores.get(key) {
                delta_scores.insert(key.clone(), score);
            }
            if let Some(meta) = inner.anomaly_metadata.get(key) {
                delta_metadata.insert(key.clone(), meta.clone());
            }
            if let Some(pred) = inner.predictions.get(key) {
                delta_predictions.insert(key.clone(), pred.clone());
            }
        }

        let result = BatchResult {
            scores: delta_scores,
            metadata: delta_metadata,
            alerts,
            predictions: delta_predictions,
        };

        serde_json::to_string(&result)
            .map_err(|e| Error::from_reason(format!("Batch result serialization failed: {}", e)))
    }

    #[napi]
    pub fn process_feed_batch(
        &self,
        readings_json: String,
        source_name: String,
        protocol: String,
    ) -> Result<String> {
        let readings: Vec<FeedReading> = serde_json::from_str(&readings_json)
            .map_err(|e| Error::from_reason(format!("Invalid feed batch JSON: {}", e)))?;

        let mut inner = self.inner.lock().unwrap();
        let mut alerts: Vec<AlertOutput> = Vec::new();
        let mut observed: Vec<ObservedMetric> = Vec::with_capacity(readings.len());
        let mut processed_points: Vec<DataPointInput> = Vec::new();

        inner.dirty_keys.clear();

        for reading in &readings {
            let proto = reading.proto.as_deref().unwrap_or(&protocol);

            observed.push(ObservedMetric {
                name: reading.m.clone(),
                source_id: reading.did.clone(),
                source: reading.dn.clone().unwrap_or_else(|| source_name.to_string()),
                protocol: Some(proto.to_string()),
                unit: reading.unit.clone(),
                timestamp: reading.ts,
            });

            if reading.w == Some(true) {
                continue;
            }

            if reading.q.as_deref() == Some("BAD") {
                continue;
            }

            let effective_source = reading.dn.as_deref().unwrap_or(&source_name);
            let config = match inner.match_config(&reading.m, effective_source, proto) {
                Some(c) if c.enabled => c.clone(),
                _ => continue,
            };

            let device_state = device_state::normalize_device_state(proto, &reading.ds);

            let point = DataPointInput {
                metric: reading.m.clone(),
                value: reading.v,
                timestamp: reading.ts,
                device_state,
                device_id: reading.did.clone(),
                config_name: config.name.clone(),
                quality: reading.q.clone(),
            };

            if let Some(alert) = inner.process_point(&point) {
                alerts.push(alert);
            }

            processed_points.push(point);
        }

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        inner.run_forecasts(&processed_points, now);

        // Delta: only serialize scores/metadata for keys touched in this batch
        let mut delta_scores: HashMap<String, f64> = HashMap::with_capacity(inner.dirty_keys.len());
        let mut delta_metadata: HashMap<String, MetadataEntry> = HashMap::with_capacity(inner.dirty_keys.len());
        let mut delta_predictions: HashMap<String, PredictionOutput> = HashMap::new();

        for key in &inner.dirty_keys {
            if let Some(&score) = inner.anomaly_scores.get(key) {
                delta_scores.insert(key.clone(), score);
            }
            if let Some(meta) = inner.anomaly_metadata.get(key) {
                delta_metadata.insert(key.clone(), meta.clone());
            }
            if let Some(pred) = inner.predictions.get(key) {
                delta_predictions.insert(key.clone(), pred.clone());
            }
        }

        let result = FeedBatchResult {
            scores: delta_scores,
            metadata: delta_metadata,
            alerts,
            predictions: delta_predictions,
            observed,
        };

        serde_json::to_string(&result)
            .map_err(|e| Error::from_reason(format!("Feed batch result serialization failed: {}", e)))
    }

    #[napi]
    pub fn get_anomaly_score(&self, buffer_key: String) -> f64 {
        let inner = self.inner.lock().unwrap();
        inner.anomaly_scores.get(&buffer_key).copied().unwrap_or(-1.0)
    }

    #[napi]
    pub fn get_anomaly_score_by_metric(&self, metric_name: String) -> f64 {
        let inner = self.inner.lock().unwrap();
        // Buffer key format: {deviceId}::{deviceState}::{metric}::{timeSlot}
        // Match the metric segment (3rd from left, 2nd from right)
        let needle = format!("::{}::", metric_name);
        for (key, &score) in &inner.anomaly_scores {
            if key.contains(&needle) {
                return score;
            }
        }
        -1.0
    }

    #[napi]
    pub fn get_anomaly_metadata(&self, buffer_key: String) -> String {
        let inner = self.inner.lock().unwrap();
        match inner.anomaly_metadata.get(&buffer_key) {
            Some(meta) => serde_json::to_string(meta).unwrap_or_default(),
            None => String::new(),
        }
    }

    #[napi]
    pub fn get_predictions(&self) -> String {
        let inner = self.inner.lock().unwrap();
        serde_json::to_string(&inner.predictions).unwrap_or_else(|_| "{}".into())
    }

    #[napi]
    pub fn get_baseline_progress(&self) -> String {
        let inner = self.inner.lock().unwrap();
        let mut progress: HashMap<String, usize> = HashMap::new();
        for (key, buffer) in &inner.buffers {
            progress.insert(key.clone(), buffer.size);
        }
        serde_json::to_string(&progress).unwrap_or_else(|_| "{}".into())
    }

    #[napi]
    pub fn get_tracked_metrics(&self) -> String {
        let inner = self.inner.lock().unwrap();
        let keys: Vec<&String> = inner.buffers.keys().collect();
        serde_json::to_string(&keys).unwrap_or_else(|_| "[]".into())
    }

    #[napi]
    pub fn clear(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.buffers.clear();
        inner.anomaly_scores.clear();
        inner.anomaly_metadata.clear();
        inner.predictions.clear();
        inner.prediction_state.clear();
        inner.detectors.clear_all();
    }

    #[napi]
    pub fn clear_detector_state(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.detectors.clear_all();
    }

    #[napi]
    pub fn set_options(&self, options_json: String) -> Result<()> {
        let options: EngineOptions = serde_json::from_str(&options_json)
            .map_err(|e| Error::from_reason(format!("Invalid options JSON: {}", e)))?;

        let mut inner = self.inner.lock().unwrap();
        if let Some(mc) = options.min_confidence {
            inner.min_confidence = mc;
        }
        if let Some(pc) = options.prediction_cadence {
            inner.prediction_cadence = pc;
        }
        Ok(())
    }
}
