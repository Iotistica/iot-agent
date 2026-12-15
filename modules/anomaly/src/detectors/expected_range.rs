use crate::buffer::CircularBuffer;
use crate::confidence::binary_confidence;
use crate::types::{DetectionResult, DetectorBaseline, MetricConfig};
use super::{no_detection, Detector, MIN_RANGE_BASELINE_SAMPLES};

pub struct ExpectedRangeDetector;

impl Detector for ExpectedRangeDetector {
    fn method(&self) -> &str {
        "expected_range"
    }

    fn detect(
        &mut self,
        value: f64,
        buffer: &mut CircularBuffer,
        config: &MetricConfig,
        _db_baseline: Option<&DetectorBaseline>,
    ) -> DetectionResult {
        if !value.is_finite() {
            return no_detection("expected_range", value, "Invalid numeric input".into(), (value, value));
        }

        let range = match config.expected_range {
            Some(r) => r,
            None => {
                return no_detection(
                    "expected_range",
                    value,
                    "No expected range configured".into(),
                    (value, value),
                );
            }
        };

        if buffer.size < MIN_RANGE_BASELINE_SAMPLES {
            return no_detection(
                "expected_range",
                value,
                format!(
                    "Collecting baseline data ({}/{} samples)",
                    buffer.size, MIN_RANGE_BASELINE_SAMPLES
                ),
                range,
            );
        }

        let (min, max) = range;
        let is_anomaly = value < min || value > max;

        let deviation = if value < min {
            (min - value) / (max - min)
        } else if value > max {
            (value - max) / (max - min)
        } else {
            0.0
        };

        let confidence = binary_confidence(deviation.abs(), 0.0);

        DetectionResult {
            method: "expected_range".into(),
            is_anomaly,
            confidence,
            deviation: deviation.abs(),
            expected_range: range,
            message: if is_anomaly {
                format!("Value {:.2} outside expected range [{}, {}]", value, min, max)
            } else {
                format!("Value within expected range [{}, {}]", min, max)
            },
            baseline_source: None,
            effective_threshold: None,
        }
    }
}
