use crate::buffer::CircularBuffer;
use crate::confidence::sigmoid_default;
use crate::types::{DetectionResult, DetectorBaseline, MetricConfig};
use super::{
    expected_range_override, no_detection, scale_aware_epsilon, Detector,
    DEFAULT_STDDEV_EPSILON, DEFAULT_STDDEV_RELATIVE_EPSILON, MIN_DB_BASELINE_SAMPLES,
    MIN_STATISTICAL_BASELINE_SAMPLES,
};

const DEFAULT_ZSCORE_THRESHOLD: f64 = 3.0;

pub struct ZScoreDetector;

impl Detector for ZScoreDetector {
    fn method(&self) -> &str {
        "zscore"
    }

    fn detect(
        &mut self,
        value: f64,
        buffer: &mut CircularBuffer,
        config: &MetricConfig,
        db_baseline: Option<&DetectorBaseline>,
    ) -> DetectionResult {
        if !value.is_finite() {
            return no_detection("zscore", value, "Invalid numeric input".into(), (value, value));
        }

        if buffer.size < MIN_STATISTICAL_BASELINE_SAMPLES {
            return no_detection(
                "zscore",
                value,
                format!(
                    "Collecting baseline data ({}/{} samples)",
                    buffer.size, MIN_STATISTICAL_BASELINE_SAMPLES
                ),
                (value, value),
            );
        }

        if let Some(override_result) = expected_range_override("zscore", value, config, "Z-score") {
            return override_result;
        }

        let use_db = buffer.size < MIN_DB_BASELINE_SAMPLES
            && db_baseline
                .map(|b| b.sample_count >= MIN_DB_BASELINE_SAMPLES && b.has_zscore())
                .unwrap_or(false);

        let (mean, std_dev, baseline_source) = if use_db {
            let b = db_baseline.unwrap();
            (b.mean.unwrap(), b.std_dev.unwrap(), "database")
        } else {
            (buffer.mean, buffer.std_dev, "buffer")
        };

        let eps = config.std_dev_epsilon.unwrap_or(DEFAULT_STDDEV_EPSILON);
        let rel_eps = config.std_dev_relative_epsilon.unwrap_or(DEFAULT_STDDEV_RELATIVE_EPSILON);
        let effective_std_dev = std_dev.max(scale_aware_epsilon(mean, eps, rel_eps));

        let threshold = config.threshold;
        let threshold = if threshold == 0.0 { DEFAULT_ZSCORE_THRESHOLD } else { threshold };
        let z_score = ((value - mean) / effective_std_dev).abs();
        let is_anomaly = z_score > threshold;

        let confidence = sigmoid_default(z_score, threshold);

        let expected_range = (
            mean - threshold * effective_std_dev,
            mean + threshold * effective_std_dev,
        );

        DetectionResult {
            method: "zscore".into(),
            is_anomaly,
            confidence,
            deviation: z_score,
            expected_range,
            baseline_source: Some(baseline_source.into()),
            message: if is_anomaly {
                format!(
                    "Value {:.2} is {:.2}σ from mean {:.2} ({})",
                    value, z_score, mean, baseline_source
                )
            } else {
                format!("Value within {}σ of mean ({})", threshold, baseline_source)
            },
            effective_threshold: None,
        }
    }
}
