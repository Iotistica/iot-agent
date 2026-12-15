use std::collections::HashMap;

use crate::buffer::CircularBuffer;
use crate::confidence::sigmoid_default;
use crate::types::{DetectionResult, DetectorBaseline, MetricConfig};
use super::{
    expected_range_override, no_detection, scale_aware_epsilon, Detector,
    DEFAULT_STDDEV_EPSILON, DEFAULT_STDDEV_RELATIVE_EPSILON, MIN_DB_BASELINE_SAMPLES,
    MIN_STATISTICAL_BASELINE_SAMPLES,
};

const DEFAULT_CUSUM_THRESHOLD: f64 = 5.0;
const DEFAULT_CUSUM_SLACK_FACTOR: f64 = 0.5;
const CACHE_MAX_SIZE: usize = 1000;
const EVICTION_THRESHOLD: f64 = 0.9;
const EVICTION_FRACTION: f64 = 0.1;

struct CusumState {
    sh: f64,
    sl: f64,
    last_used: u64,
}

pub struct CUSUMDetector {
    state: HashMap<String, CusumState>,
}

impl CUSUMDetector {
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

impl Detector for CUSUMDetector {
    fn method(&self) -> &str {
        "cusum"
    }

    fn clear(&mut self) {
        self.state.clear();
    }

    fn detect(
        &mut self,
        value: f64,
        buffer: &mut CircularBuffer,
        config: &MetricConfig,
        db_baseline: Option<&DetectorBaseline>,
    ) -> DetectionResult {
        if !value.is_finite() {
            return no_detection("cusum", value, "Invalid numeric input".into(), (value, value));
        }

        if buffer.size < MIN_STATISTICAL_BASELINE_SAMPLES {
            return no_detection(
                "cusum",
                value,
                format!(
                    "Collecting baseline data ({}/{} samples)",
                    buffer.size, MIN_STATISTICAL_BASELINE_SAMPLES
                ),
                (value, value),
            );
        }

        if let Some(override_result) = expected_range_override("cusum", value, config, "CUSUM") {
            return override_result;
        }

        let use_db = buffer.size < MIN_DB_BASELINE_SAMPLES
            && db_baseline
                .map(|b| b.sample_count >= MIN_DB_BASELINE_SAMPLES && b.has_zscore())
                .unwrap_or(false);

        let (target, std_dev, baseline_source) = if use_db {
            let b = db_baseline.unwrap();
            (b.mean.unwrap(), b.std_dev.unwrap(), "database")
        } else {
            (buffer.mean, buffer.std_dev, "buffer")
        };

        let eps = config.std_dev_epsilon.unwrap_or(DEFAULT_STDDEV_EPSILON);
        let rel_eps = config.std_dev_relative_epsilon.unwrap_or(DEFAULT_STDDEV_RELATIVE_EPSILON);
        let sigma = std_dev.max(scale_aware_epsilon(target, eps, rel_eps));

        let raw_h = config.threshold;
        let h = if raw_h == 0.0 {
            DEFAULT_CUSUM_THRESHOLD
        } else {
            raw_h.max(DEFAULT_CUSUM_THRESHOLD)
        };
        let k = DEFAULT_CUSUM_SLACK_FACTOR;

        let metric_key = &config.name;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        if buffer.reset {
            self.state.remove(metric_key);
        }

        let prev = self
            .state
            .get(metric_key)
            .map(|s| (s.sh, s.sl))
            .unwrap_or((0.0, 0.0));

        let z = (value - target) / sigma;
        let sh = (prev.0 + z - k).max(0.0);
        let sl = (prev.1 - z - k).max(0.0);

        self.state.insert(
            metric_key.clone(),
            CusumState {
                sh,
                sl,
                last_used: now,
            },
        );

        if self.state.len() >= (CACHE_MAX_SIZE as f64 * EVICTION_THRESHOLD) as usize {
            self.evict_lru();
        }

        let score = sh.max(sl);
        let is_anomaly = score > h;
        let direction = if sh >= sl { "upward" } else { "downward" };

        let confidence = sigmoid_default(score, h);

        let expected_range = (target - sigma, target + sigma);

        DetectionResult {
            method: "cusum".into(),
            is_anomaly,
            confidence,
            deviation: score,
            expected_range,
            baseline_source: Some(baseline_source.into()),
            effective_threshold: Some(h),
            message: if is_anomaly {
                format!(
                    "Sustained {} drift: cumulative deviation {:.2} exceeds {} (target {:.2}, current {:.2}, {})",
                    direction, score, h, target, value, baseline_source
                )
            } else {
                format!(
                    "Cumulative deviation {:.2} within {} ({})",
                    score, h, baseline_source
                )
            },
        }
    }
}
