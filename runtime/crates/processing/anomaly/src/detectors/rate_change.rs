use crate::buffer::CircularBuffer;
use crate::confidence::exponential_confidence_default;
use crate::types::{DetectionResult, DetectorBaseline, MetricConfig};
use super::{no_detection, Detector, MIN_RATE_CHANGE_SAMPLES};

const DEFAULT_RATE_CHANGE_THRESHOLD_PERCENT: f64 = 10.0;
const RATE_CHANGE_EPSILON: f64 = 0.001;
const PERCENT_SCALE: f64 = 100.0;

pub struct RateChangeDetector;

impl Detector for RateChangeDetector {
    fn method(&self) -> &str {
        "rate_change"
    }

    fn detect(
        &mut self,
        value: f64,
        buffer: &mut CircularBuffer,
        config: &MetricConfig,
        _db_baseline: Option<&DetectorBaseline>,
    ) -> DetectionResult {
        if !value.is_finite() {
            return no_detection("rate_change", value, "Invalid numeric input".into(), (value, value));
        }

        if buffer.size < MIN_RATE_CHANGE_SAMPLES {
            return no_detection(
                "rate_change",
                value,
                format!(
                    "Insufficient data for rate change detection (need at least {} samples)",
                    MIN_RATE_CHANGE_SAMPLES
                ),
                (value, value),
            );
        }

        let previous_value = buffer.get_previous_value().unwrap_or(buffer.mean);

        let threshold = config.threshold;
        let threshold = if threshold == 0.0 {
            DEFAULT_RATE_CHANGE_THRESHOLD_PERCENT
        } else {
            threshold
        };

        let percent_change = (value - previous_value).abs()
            / previous_value.abs().max(RATE_CHANGE_EPSILON)
            * PERCENT_SCALE;

        let is_anomaly = percent_change > threshold;

        let confidence = exponential_confidence_default(percent_change, threshold);

        let margin = previous_value.abs() * (threshold / PERCENT_SCALE);
        let expected_range = (previous_value - margin, previous_value + margin);

        DetectionResult {
            method: "rate_change".into(),
            is_anomaly,
            confidence,
            deviation: percent_change,
            expected_range,
            message: if is_anomaly {
                format!(
                    "Rate of change {:.2}%/s exceeds threshold {}%/s",
                    percent_change, threshold
                )
            } else {
                "Rate of change within threshold".into()
            },
            baseline_source: None,
            effective_threshold: None,
        }
    }
}
