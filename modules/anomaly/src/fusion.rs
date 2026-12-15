use std::collections::{HashMap, HashSet};

use crate::buffer::CircularBuffer;
use crate::detectors::DetectorRegistry;
use crate::types::{DetectionResult, DetectorBaseline, FusionConfig, MetricConfig};

const DEFAULT_FUSION_THRESHOLD: f64 = 0.6;

fn default_weights() -> HashMap<&'static str, f64> {
    let mut w = HashMap::new();
    w.insert("expected_range", 1.5);
    w.insert("rate_change", 1.2);
    w.insert("mad", 1.0);
    w.insert("zscore", 0.8);
    w.insert("iqr", 0.8);
    w.insert("cusum", 0.7);
    w.insert("ewma", 0.6);
    w
}

static HARD_DETECTORS: &[&str] = &["expected_range", "rate_change"];
static SOFT_DETECTORS: &[&str] = &["zscore", "mad", "iqr", "ewma", "cusum"];
static ALL_METHODS: &[&str] = &[
    "expected_range",
    "zscore",
    "mad",
    "iqr",
    "rate_change",
    "ewma",
    "cusum",
];

pub struct FusionResult {
    pub detection: DetectionResult,
    pub fusion_score: f64,
    pub contributing: Vec<(String, DetectionResult, f64)>,
    pub triggered_by: Vec<String>,
    pub suggested_severity: Option<String>,
    pub is_hard_detector_triggered: bool,
}

pub fn run_fusion(
    value: f64,
    buffer: &mut CircularBuffer,
    config: &MetricConfig,
    db_baseline: Option<&DetectorBaseline>,
    fusion_config: Option<&FusionConfig>,
    detectors: &mut DetectorRegistry,
) -> FusionResult {
    let threshold = fusion_config
        .and_then(|f| f.threshold)
        .unwrap_or(DEFAULT_FUSION_THRESHOLD);
    let minimum_agreement = fusion_config.and_then(|f| f.minimum_agreement).unwrap_or(1);
    let enable_overrides = fusion_config
        .and_then(|f| f.enable_overrides)
        .unwrap_or(true);

    let custom_weights: Option<&HashMap<String, f64>> =
        fusion_config.and_then(|f| f.weights.as_ref());

    let defaults = default_weights();

    let mut results: Vec<(String, DetectionResult, f64)> = Vec::new();
    let mut triggered_by: Vec<String> = Vec::new();

    for &method in ALL_METHODS {
        if let Some(detector) = detectors.get_mut(method) {
            let result = detector.detect(value, buffer, config, db_baseline);
            let weight = custom_weights
                .and_then(|w| w.get(method))
                .copied()
                .unwrap_or_else(|| defaults.get(method).copied().unwrap_or(1.0));

            if result.is_anomaly {
                triggered_by.push(method.to_string());
            }
            results.push((method.to_string(), result, weight));
        }
    }

    if results.is_empty() {
        return FusionResult {
            detection: DetectionResult {
                method: "fusion".into(),
                is_anomaly: false,
                confidence: 0.0,
                deviation: 0.0,
                expected_range: (value, value),
                message: "No detectors available for fusion".into(),
                baseline_source: None,
                effective_threshold: None,
            },
            fusion_score: 0.0,
            contributing: results,
            triggered_by,
            suggested_severity: None,
            is_hard_detector_triggered: false,
        };
    }

    let mut weighted_sum = 0.0;
    let mut total_weight = 0.0;
    for (_, result, weight) in &results {
        let score = if result.is_anomaly {
            result.confidence * weight
        } else {
            0.0
        };
        weighted_sum += score;
        total_weight += weight;
    }
    let fusion_score = if total_weight > 0.0 {
        weighted_sum / total_weight
    } else {
        0.0
    };

    let hard_set: HashSet<&str> = HARD_DETECTORS.iter().copied().collect();
    let soft_set: HashSet<&str> = SOFT_DETECTORS.iter().copied().collect();

    let mut is_hard_triggered = false;
    let mut hard_triggered: Vec<String> = Vec::new();
    let mut soft_triggered: Vec<String> = Vec::new();

    if enable_overrides {
        for (method, result, _) in &results {
            if result.is_anomaly {
                if hard_set.contains(method.as_str()) {
                    is_hard_triggered = true;
                    hard_triggered.push(method.clone());
                } else if soft_set.contains(method.as_str()) {
                    soft_triggered.push(method.clone());
                }
            }
        }
    }

    let suggested_severity = if is_hard_triggered {
        Some(if fusion_score > 0.8 { "critical" } else { "warning" }.into())
    } else if !soft_triggered.is_empty() {
        Some(if fusion_score > 0.7 { "warning" } else { "info" }.into())
    } else {
        None
    };

    let has_minimum_agreement = triggered_by.len() >= minimum_agreement;
    let is_anomaly =
        is_hard_triggered || (fusion_score > threshold && has_minimum_agreement);

    let mut min_expected = f64::NEG_INFINITY;
    let mut max_expected = f64::INFINITY;
    for (_, result, _) in &results {
        min_expected = min_expected.max(result.expected_range.0);
        max_expected = max_expected.min(result.expected_range.1);
    }
    let expected_range = (
        if min_expected.is_finite() { min_expected } else { value },
        if max_expected.is_finite() { max_expected } else { value },
    );

    let message = if is_hard_triggered {
        let mut msg = format!(
            "HARD LIMIT VIOLATED by: {} (severity: {})",
            hard_triggered.join(", "),
            suggested_severity.as_deref().unwrap_or("unknown")
        );
        if !soft_triggered.is_empty() {
            msg.push_str(&format!(
                " | Also detected by soft methods: {}",
                soft_triggered.join(", ")
            ));
        }
        msg
    } else if is_anomaly {
        let mut msg = format!(
            "Statistical anomaly detected: fusion score {:.2} > {} ({}/{} detectors)",
            fusion_score,
            threshold,
            triggered_by.len(),
            results.len()
        );
        if !soft_triggered.is_empty() {
            msg.push_str(&format!(
                " | Triggered by: {}",
                soft_triggered.join(", ")
            ));
        }
        msg
    } else {
        format!("Normal: fusion score {:.2} < {}", fusion_score, threshold)
    };

    FusionResult {
        detection: DetectionResult {
            method: "fusion".into(),
            is_anomaly,
            confidence: fusion_score,
            deviation: fusion_score,
            expected_range,
            message,
            baseline_source: None,
            effective_threshold: None,
        },
        fusion_score,
        contributing: results,
        triggered_by,
        suggested_severity,
        is_hard_detector_triggered: is_hard_triggered,
    }
}
