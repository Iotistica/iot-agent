use std::collections::HashMap;

use crate::buffer::CircularBuffer;
use crate::confidence::sigmoid_default;
use crate::types::{DetectionResult, DetectorBaseline, MetricConfig};
use super::{no_detection, Detector, MIN_EWMA_SAMPLES};

const DEFAULT_EWMA_ALPHA: f64 = 0.3;
const DEFAULT_EWMA_THRESHOLD: f64 = 2.0;
const CACHE_MAX_SIZE: usize = 1000;
const EVICTION_THRESHOLD: f64 = 0.9;
const EVICTION_FRACTION: f64 = 0.1;

struct EwmaState {
    value: f64,
    last_used: u64,
}

pub struct EWMADetector {
    state: HashMap<String, EwmaState>,
}

impl EWMADetector {
    pub fn new() -> Self {
        Self {
            state: HashMap::new(),
        }
    }

    fn evict_lru(&mut self) {
        let mut entries: Vec<(String, u64)> = self
            .state
            .iter()
            .map(|(k, v)| (k.clone(), v.last_used))
            .collect();
        entries.sort_by_key(|(_, ts)| *ts);

        let remove_count = (CACHE_MAX_SIZE as f64 * EVICTION_FRACTION).floor() as usize;
        for (key, _) in entries.iter().take(remove_count) {
            self.state.remove(key);
        }
    }
}

impl Detector for EWMADetector {
    fn method(&self) -> &str {
        "ewma"
    }

    fn clear(&mut self) {
        self.state.clear();
    }

    fn detect(
        &mut self,
        value: f64,
        buffer: &mut CircularBuffer,
        config: &MetricConfig,
        _db_baseline: Option<&DetectorBaseline>,
    ) -> DetectionResult {
        if !value.is_finite() {
            return no_detection("ewma", value, "Invalid numeric input".into(), (value, value));
        }

        if buffer.size < MIN_EWMA_SAMPLES {
            return no_detection(
                "ewma",
                value,
                format!(
                    "Insufficient data for EWMA detection (need at least {} samples)",
                    MIN_EWMA_SAMPLES
                ),
                (value, value),
            );
        }

        let alpha = DEFAULT_EWMA_ALPHA;
        let metric_key = &config.name;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        if buffer.reset {
            self.state.remove(metric_key);
        }

        let prev_ewma = self
            .state
            .get(metric_key)
            .map(|s| s.value)
            .unwrap_or(buffer.mean);

        let ewma = alpha * value + (1.0 - alpha) * prev_ewma;

        self.state.insert(
            metric_key.clone(),
            EwmaState {
                value: ewma,
                last_used: now,
            },
        );

        if self.state.len() >= (CACHE_MAX_SIZE as f64 * EVICTION_THRESHOLD) as usize {
            self.evict_lru();
        }

        let deviation = (value - ewma).abs();
        let threshold_base = config.threshold;
        let threshold_base = if threshold_base == 0.0 {
            DEFAULT_EWMA_THRESHOLD
        } else {
            threshold_base
        };
        let threshold = threshold_base * buffer.std_dev;

        let is_anomaly = deviation > threshold;

        let normalized_deviation = if buffer.std_dev > 0.0 {
            deviation / buffer.std_dev
        } else {
            0.0
        };
        let confidence = sigmoid_default(normalized_deviation, threshold_base);

        let expected_range = (ewma - threshold, ewma + threshold);

        DetectionResult {
            method: "ewma".into(),
            is_anomaly,
            confidence,
            deviation: normalized_deviation,
            expected_range,
            message: if is_anomaly {
                format!(
                    "Value {:.2} deviates {:.2} from EWMA {:.2}",
                    value, deviation, ewma
                )
            } else {
                "Value within EWMA band".into()
            },
            baseline_source: None,
            effective_threshold: None,
        }
    }
}
