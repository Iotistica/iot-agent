use crate::buffer::CircularBuffer;
use crate::confidence::sigmoid_default;
use crate::types::{DetectionResult, DetectorBaseline, MetricConfig};
use super::{
    expected_range_override, no_detection, scale_aware_epsilon, Detector,
    DEFAULT_MAD_EPSILON, DEFAULT_MAD_RELATIVE_EPSILON, MIN_DB_BASELINE_SAMPLES,
    MIN_STATISTICAL_BASELINE_SAMPLES,
};

const DEFAULT_MAD_THRESHOLD: f64 = 3.0;
const MAD_SCALE_FACTOR: f64 = 1.4826;

pub struct MADDetector;

impl Detector for MADDetector {
    fn method(&self) -> &str {
        "mad"
    }

    fn detect(
        &mut self,
        value: f64,
        buffer: &mut CircularBuffer,
        config: &MetricConfig,
        db_baseline: Option<&DetectorBaseline>,
    ) -> DetectionResult {
        if !value.is_finite() {
            return no_detection("mad", value, "Invalid numeric input".into(), (value, value));
        }

        let composite = db_baseline.map(|b| b.to_composite(buffer.size));
        let composite_sample_count = composite.as_ref().map(|c| c.sample_count).unwrap_or(0);

        if buffer.size < MIN_STATISTICAL_BASELINE_SAMPLES
            && composite_sample_count < MIN_STATISTICAL_BASELINE_SAMPLES
        {
            return no_detection(
                "mad",
                value,
                format!(
                    "Collecting baseline data ({}/{} samples)",
                    buffer.size, MIN_STATISTICAL_BASELINE_SAMPLES
                ),
                (value, value),
            );
        }

        if let Some(override_result) = expected_range_override("mad", value, config, "MAD") {
            return override_result;
        }

        let use_db = buffer.size < MIN_DB_BASELINE_SAMPLES
            && composite
                .as_ref()
                .map(|c| c.sample_count >= MIN_DB_BASELINE_SAMPLES && c.has_mad())
                .unwrap_or(false);

        let (mad_val, median_val, baseline_source) = if use_db {
            let c = composite.as_ref().unwrap();
            (c.mad.unwrap(), c.median.unwrap(), "database")
        } else {
            (buffer.get_mad(), buffer.get_median(), "buffer")
        };

        let eps = config.mad_epsilon.unwrap_or(DEFAULT_MAD_EPSILON);
        let rel_eps = config.mad_relative_epsilon.unwrap_or(DEFAULT_MAD_RELATIVE_EPSILON);
        let effective_mad = mad_val.max(scale_aware_epsilon(median_val, eps, rel_eps));

        let scaled_mad = effective_mad * MAD_SCALE_FACTOR;
        let threshold = config.threshold;
        let threshold = if threshold == 0.0 { DEFAULT_MAD_THRESHOLD } else { threshold };
        let mad_score = ((value - median_val) / scaled_mad).abs();
        let is_anomaly = mad_score > threshold;

        let confidence = sigmoid_default(mad_score, threshold);

        let expected_range = (
            median_val - threshold * scaled_mad,
            median_val + threshold * scaled_mad,
        );

        DetectionResult {
            method: "mad".into(),
            is_anomaly,
            confidence,
            deviation: mad_score,
            expected_range,
            baseline_source: Some(baseline_source.into()),
            message: if is_anomaly {
                format!(
                    "Value {:.2} is {:.2} MADs from median {:.2} ({})",
                    value, mad_score, median_val, baseline_source
                )
            } else {
                format!(
                    "Value within {} MADs of median ({})",
                    threshold, baseline_source
                )
            },
            effective_threshold: None,
        }
    }
}
