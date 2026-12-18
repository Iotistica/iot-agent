pub mod zscore;
pub mod mad;
pub mod iqr;
pub mod expected_range;
pub mod rate_change;
pub mod ewma;
pub mod cusum;

use crate::buffer::CircularBuffer;
use crate::types::{DetectionResult, DetectorBaseline, MetricConfig};

pub const MIN_STATISTICAL_BASELINE_SAMPLES: usize = 50;
pub const MIN_RANGE_BASELINE_SAMPLES: usize = 30;
pub const MIN_DB_BASELINE_SAMPLES: usize = 100;
pub const MIN_RATE_CHANGE_SAMPLES: usize = 2;
pub const MIN_EWMA_SAMPLES: usize = 5;

pub const DEFAULT_STDDEV_EPSILON: f64 = 0.05;
pub const DEFAULT_MAD_EPSILON: f64 = 0.05;
pub const DEFAULT_MAD_RELATIVE_EPSILON: f64 = 0.01;
pub const DEFAULT_STDDEV_RELATIVE_EPSILON: f64 = 0.01;

pub fn scale_aware_epsilon(center: f64, absolute_epsilon: f64, relative_fraction: f64) -> f64 {
    absolute_epsilon.max(center.abs() * relative_fraction)
}

pub fn no_detection(method: &str, _value: f64, message: String, expected_range: (f64, f64)) -> DetectionResult {
    DetectionResult {
        method: method.to_string(),
        is_anomaly: false,
        confidence: 0.0,
        deviation: 0.0,
        expected_range,
        message,
        baseline_source: None,
        effective_threshold: None,
    }
}

pub fn expected_range_override(method: &str, value: f64, config: &MetricConfig, detector_label: &str) -> Option<DetectionResult> {
    let range = config.expected_range?;
    if value < range.0 || value > range.1 {
        return None;
    }
    Some(DetectionResult {
        method: method.to_string(),
        is_anomaly: false,
        confidence: 0.0,
        deviation: 0.0,
        expected_range: range,
        message: format!(
            "[OVERRIDE] Value within expected range [{:.2}, {:.2}] - skipping {} checks",
            range.0, range.1, detector_label
        ),
        baseline_source: None,
        effective_threshold: None,
    })
}

pub trait Detector {
    fn method(&self) -> &str;
    fn detect(
        &mut self,
        value: f64,
        buffer: &mut CircularBuffer,
        config: &MetricConfig,
        db_baseline: Option<&DetectorBaseline>,
    ) -> DetectionResult;
    fn clear(&mut self) {}
}

pub struct DetectorRegistry {
    pub expected_range: expected_range::ExpectedRangeDetector,
    pub zscore: zscore::ZScoreDetector,
    pub mad: mad::MADDetector,
    pub iqr: iqr::IQRDetector,
    pub rate_change: rate_change::RateChangeDetector,
    pub ewma: ewma::EWMADetector,
    pub cusum: cusum::CUSUMDetector,
}

impl DetectorRegistry {
    pub fn new() -> Self {
        Self {
            expected_range: expected_range::ExpectedRangeDetector,
            zscore: zscore::ZScoreDetector,
            mad: mad::MADDetector,
            iqr: iqr::IQRDetector,
            rate_change: rate_change::RateChangeDetector,
            ewma: ewma::EWMADetector::new(),
            cusum: cusum::CUSUMDetector::new(),
        }
    }

    pub fn get_mut(&mut self, method: &str) -> Option<&mut dyn Detector> {
        match method {
            "expected_range" => Some(&mut self.expected_range),
            "zscore" => Some(&mut self.zscore),
            "mad" => Some(&mut self.mad),
            "iqr" => Some(&mut self.iqr),
            "rate_change" => Some(&mut self.rate_change),
            "ewma" => Some(&mut self.ewma),
            "cusum" => Some(&mut self.cusum),
            _ => None,
        }
    }

    pub fn clear_all(&mut self) {
        self.ewma.clear();
        self.cusum.clear();
    }
}
