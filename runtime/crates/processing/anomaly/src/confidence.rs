/// Confidence normalization functions.
/// Faithful port of src/analytics/anomaly/confidence.ts.

pub fn sigmoid(deviation: f64, threshold: f64, steepness: f64) -> f64 {
    if threshold == 0.0 {
        return 0.5;
    }
    let x = deviation / threshold;
    1.0 / (1.0 + (-steepness * x).exp())
}

pub fn sigmoid_default(deviation: f64, threshold: f64) -> f64 {
    sigmoid(deviation, threshold, 2.0)
}

pub fn binary_confidence(deviation: f64, threshold: f64) -> f64 {
    if deviation > threshold {
        1.0
    } else {
        0.0
    }
}

pub fn exponential_confidence(deviation: f64, threshold: f64, steepness: f64) -> f64 {
    if threshold == 0.0 {
        return 0.0;
    }
    let x = deviation / threshold;
    (1.0 - (-steepness * x).exp()).clamp(0.0, 1.0)
}

pub fn exponential_confidence_default(deviation: f64, threshold: f64) -> f64 {
    exponential_confidence(deviation, threshold, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sigmoid_at_threshold() {
        let c = sigmoid_default(3.0, 3.0);
        // At x=1.0 (deviation/threshold=1), sigmoid(2*1) ≈ 0.88
        assert!((c - 0.8807970779778823).abs() < 1e-6);
    }

    #[test]
    fn test_sigmoid_zero_threshold() {
        assert_eq!(sigmoid_default(1.0, 0.0), 0.5);
    }

    #[test]
    fn test_binary_confidence() {
        assert_eq!(binary_confidence(0.5, 0.0), 1.0);
        assert_eq!(binary_confidence(0.0, 0.0), 0.0);
        assert_eq!(binary_confidence(0.0, 1.0), 0.0);
    }

    #[test]
    fn test_exponential_zero_threshold() {
        assert_eq!(exponential_confidence_default(1.0, 0.0), 0.0);
    }

    #[test]
    fn test_exponential_clamped() {
        let c = exponential_confidence_default(100.0, 1.0);
        assert!(c >= 0.0 && c <= 1.0);
    }
}
