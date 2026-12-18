use crate::buffer::CircularBuffer;
use crate::confidence::sigmoid_default;
use crate::types::{DetectionResult, DetectorBaseline, MetricConfig};
use super::{no_detection, Detector, MIN_STATISTICAL_BASELINE_SAMPLES};

const DEFAULT_IQR_MULTIPLIER: f64 = 1.5;
const SIGMOID_NORMALIZED_THRESHOLD: f64 = 1.0;

pub struct IQRDetector;

impl Detector for IQRDetector {
    fn method(&self) -> &str {
        "iqr"
    }

    fn detect(
        &mut self,
        value: f64,
        buffer: &mut CircularBuffer,
        config: &MetricConfig,
        _db_baseline: Option<&DetectorBaseline>,
    ) -> DetectionResult {
        if !value.is_finite() {
            return no_detection("iqr", value, "Invalid numeric input".into(), (value, value));
        }

        if buffer.size < MIN_STATISTICAL_BASELINE_SAMPLES {
            return no_detection(
                "iqr",
                value,
                format!(
                    "Collecting baseline data ({}/{} samples)",
                    buffer.size, MIN_STATISTICAL_BASELINE_SAMPLES
                ),
                (value, value),
            );
        }

        let q1 = buffer.get_percentile(0.25);
        let q3 = buffer.get_percentile(0.75);
        let iqr = buffer.get_iqr();

        let multiplier = config.threshold;
        let multiplier = if multiplier == 0.0 { DEFAULT_IQR_MULTIPLIER } else { multiplier };
        let lower_fence = q1 - multiplier * iqr;
        let upper_fence = q3 + multiplier * iqr;

        let is_anomaly = value < lower_fence || value > upper_fence;

        let distance = if value < lower_fence {
            lower_fence - value
        } else if value > upper_fence {
            value - upper_fence
        } else {
            0.0
        };

        let deviation = if iqr > 0.0 { distance / iqr } else { 0.0 };
        let confidence = sigmoid_default(deviation, SIGMOID_NORMALIZED_THRESHOLD);

        DetectionResult {
            method: "iqr".into(),
            is_anomaly,
            confidence,
            deviation,
            expected_range: (lower_fence, upper_fence),
            message: if is_anomaly {
                format!(
                    "Value {:.2} outside IQR fences [{:.2}, {:.2}]",
                    value, lower_fence, upper_fence
                )
            } else {
                "Value within IQR fences".into()
            },
            baseline_source: None,
            effective_threshold: None,
        }
    }
}
