const DEFAULT_RATE_CHANGE_THRESHOLD_PERCENT: f64 = 10.0;

pub fn calculate_severity(
    confidence: f64,
    deviation: f64,
    method: Option<&str>,
    method_threshold: Option<f64>,
) -> &'static str {
    match method {
        Some("mad") => {
            if confidence >= 0.7 || deviation >= 3.0 {
                "warning"
            } else {
                "info"
            }
        }
        Some("rate_change") => {
            let threshold = method_threshold.unwrap_or(DEFAULT_RATE_CHANGE_THRESHOLD_PERCENT);
            if deviation >= threshold * 2.0 {
                "critical"
            } else if deviation >= threshold {
                "warning"
            } else {
                "info"
            }
        }
        Some("cusum") => {
            let h = method_threshold.unwrap_or(5.0).max(5.0);
            if deviation >= h * 3.0 {
                "critical"
            } else if deviation >= h * 1.5 {
                "warning"
            } else {
                "info"
            }
        }
        _ => {
            if confidence >= 0.85 || deviation >= 5.0 {
                "critical"
            } else if confidence >= 0.7 || deviation >= 3.0 {
                "warning"
            } else {
                "info"
            }
        }
    }
}

pub fn generate_severity_reason(
    score: f64,
    deviation: f64,
    severity: &str,
    method: Option<&str>,
    method_threshold: Option<f64>,
) -> String {
    match method {
        Some("rate_change") => {
            let threshold = method_threshold.unwrap_or(DEFAULT_RATE_CHANGE_THRESHOLD_PERCENT);
            format!(
                "{}: rate_change {:.1}% (threshold {}%, critical at {:.1}%)",
                severity,
                deviation,
                threshold,
                threshold * 2.0
            )
        }
        Some("cusum") => {
            let h = method_threshold.unwrap_or(5.0).max(5.0);
            format!(
                "{}: cusum score {:.1} (threshold {}, warning at {:.1}, critical at {:.1})",
                severity,
                deviation,
                h,
                h * 1.5,
                h * 3.0
            )
        }
        _ => {
            let mut reasons: Vec<&str> = Vec::new();

            if score >= 0.85 {
                reasons.push("score>=0.85");
            } else if score >= 0.7 {
                reasons.push("score>=0.7");
            }

            if deviation >= 5.0 {
                reasons.push("deviation>=5.0");
            } else if deviation >= 3.0 {
                reasons.push("deviation>=3.0");
            }

            if reasons.is_empty() {
                reasons.push("score<0.7");
            }

            format!("{}: {}", severity, reasons.join(" || "))
        }
    }
}

pub fn calculate_confidence(
    anomaly_score: f64,
    sample_count: usize,
    source: &str,
    std_dev: f64,
    mean: f64,
) -> f64 {
    let mut confidence = anomaly_score;

    if sample_count < 30 {
        let sample_penalty = sample_count as f64 / 30.0;
        confidence *= 0.7 + 0.3 * sample_penalty;
    }

    if source == "database" {
        confidence = (confidence * 1.05).min(1.0);
    }

    if std_dev > mean * 0.5 {
        confidence *= 0.9;
    }

    confidence.clamp(0.0, 1.0)
}
