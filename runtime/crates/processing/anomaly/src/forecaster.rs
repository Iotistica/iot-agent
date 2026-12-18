use crate::buffer::CircularBuffer;
use crate::types::{PredictionCadenceConfig, PredictionOutput, TimeToThresholdOutput};

pub const LINEAR_PREDICTOR_LOOKBACK: usize = 20;
pub const TIME_TO_THRESHOLD_LOOKBACK: usize = 30;
pub const EMA_PREDICTOR_LOOKBACK: usize = 10;
pub const MAX_FORECAST_SECONDS: f64 = 24.0 * 60.0 * 60.0;

const FLOAT_EPSILON: f64 = 1e-9;
const TREND_EPSILON: f64 = 1e-6;
const MIN_SLOPE_THRESHOLD: f64 = 0.01;
const TREND_MEAN_RATIO: f64 = 0.01;
const TREND_STDDEV_THRESHOLD_FACTOR: f64 = 0.1;
const TREND_MEAN_THRESHOLD_FACTOR: f64 = 0.001;

fn calculate_trend_threshold(std_dev: f64, mean: f64) -> f64 {
    (std_dev * TREND_STDDEV_THRESHOLD_FACTOR)
        .max(mean.abs() * TREND_MEAN_THRESHOLD_FACTOR)
        .max(TREND_EPSILON)
}

struct RegressionResult {
    slope: f64,
    intercept: f64,
    r_squared: f64,
}

fn linear_regression(values: &[f64]) -> Option<RegressionResult> {
    if values.len() < 2 {
        return None;
    }
    let n = values.len() as f64;
    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    let mut sum_xy = 0.0;
    let mut sum_x2 = 0.0;

    for (i, &y) in values.iter().enumerate() {
        let x = i as f64;
        sum_x += x;
        sum_y += y;
        sum_xy += x * y;
        sum_x2 += x * x;
    }

    let denom = n * sum_x2 - sum_x * sum_x;
    if denom == 0.0 {
        return None;
    }

    let slope = (n * sum_xy - sum_x * sum_y) / denom;
    let intercept = (sum_y - slope * sum_x) / n;

    let mean = sum_y / n;
    let mut ss_res = 0.0;
    let mut ss_tot = 0.0;
    for (i, &y) in values.iter().enumerate() {
        let predicted = slope * i as f64 + intercept;
        let residual = y - predicted;
        let total_delta = y - mean;
        ss_res += residual * residual;
        ss_tot += total_delta * total_delta;
    }

    let r_squared = if ss_tot == 0.0 {
        0.0
    } else {
        (1.0 - ss_res / ss_tot).clamp(0.0, 1.0)
    };

    Some(RegressionResult {
        slope,
        intercept,
        r_squared,
    })
}

fn calculate_trend_direction(slope: f64, std_dev: f64, mean: f64) -> &'static str {
    let threshold = calculate_trend_threshold(std_dev, mean);
    if slope > threshold {
        "increasing"
    } else if slope < -threshold {
        "decreasing"
    } else {
        "stable"
    }
}

fn calculate_trend_strength(slope: f64, std_dev: f64, mean: f64) -> f64 {
    let denom = std_dev.max(mean.abs() * TREND_MEAN_RATIO).max(FLOAT_EPSILON);
    (slope.abs() / denom).min(1.0)
}

fn calculate_prediction_confidence(n: usize, slope: f64, std_dev: f64, r_squared: f64) -> f64 {
    let normalized_r = r_squared.max(0.0);
    let slope_signal = (slope.abs() / (std_dev + FLOAT_EPSILON)).min(1.0);
    let size_factor = (n as f64 / 20.0).min(1.0);
    (normalized_r * slope_signal * size_factor).clamp(0.0, 1.0)
}

pub fn predict_linear(buffer: &CircularBuffer) -> Option<PredictionOutput> {
    if buffer.size < 5 {
        return None;
    }

    let recent = buffer.get_recent_values(LINEAR_PREDICTOR_LOOKBACK);
    if recent.len() < 5 {
        return None;
    }

    let reg = linear_regression(&recent)?;
    let n = recent.len();
    let predicted_next = reg.slope * n as f64 + reg.intercept;
    let trend = calculate_trend_direction(reg.slope, buffer.std_dev, buffer.mean);
    let trend_strength = calculate_trend_strength(reg.slope, buffer.std_dev, buffer.mean);
    let confidence =
        calculate_prediction_confidence(recent.len(), reg.slope, buffer.std_dev, reg.r_squared);

    Some(PredictionOutput {
        current: recent[recent.len() - 1],
        predicted_next,
        trend: trend.into(),
        trend_strength,
        confidence,
        time_to_threshold: None,
    })
}

pub fn estimate_time_to_threshold(
    buffer: &CircularBuffer,
    threshold: f64,
    sampling_interval_ms: u64,
) -> Option<TimeToThresholdOutput> {
    if buffer.size < 10 {
        return None;
    }

    let recent = buffer.get_recent_values(TIME_TO_THRESHOLD_LOOKBACK);
    let reg = linear_regression(&recent)?;
    let n = recent.len();
    let current = recent[n - 1];

    let moving_toward = (reg.slope > 0.0 && threshold > current)
        || (reg.slope < 0.0 && threshold < current);

    if !moving_toward || reg.slope.abs() < MIN_SLOPE_THRESHOLD {
        return None;
    }

    let steps = (threshold - reg.intercept) / reg.slope;
    if !steps.is_finite() || steps < 0.0 {
        return None;
    }

    let estimated_seconds =
        (steps * (sampling_interval_ms as f64 / 1000.0)).min(MAX_FORECAST_SECONDS).max(0.0);

    let direction = if reg.slope > 0.0 {
        "increasing"
    } else {
        "decreasing"
    };

    Some(TimeToThresholdOutput {
        threshold,
        estimated_seconds,
        direction: direction.into(),
    })
}

pub fn predict_ema(buffer: &CircularBuffer, alpha: f64) -> Option<PredictionOutput> {
    if buffer.size < 3 {
        return None;
    }

    let recent = buffer.get_recent_values(EMA_PREDICTOR_LOOKBACK);
    if recent.len() < 3 {
        return None;
    }

    let mut ema = recent[0];
    for &v in &recent[1..] {
        ema = alpha * v + (1.0 - alpha) * ema;
    }

    let current = recent[recent.len() - 1];
    let previous = recent[recent.len() - 2];
    let change = current - previous;
    let predicted_next = ema + change;

    let trend_threshold = calculate_trend_threshold(buffer.std_dev, buffer.mean);
    let trend = if change.abs() < trend_threshold {
        "stable"
    } else if change > 0.0 {
        "increasing"
    } else {
        "decreasing"
    };

    let recent_mean = recent.iter().sum::<f64>() / recent.len() as f64;
    let recent_variance = recent
        .iter()
        .map(|v| {
            let d = v - recent_mean;
            d * d
        })
        .sum::<f64>()
        / recent.len() as f64;
    let variance_denom = (buffer.std_dev * buffer.std_dev).max(FLOAT_EPSILON);
    let confidence = (-recent_variance / variance_denom).exp();

    let trend_denom = buffer
        .std_dev
        .max(buffer.mean.abs() * TREND_MEAN_RATIO)
        .max(FLOAT_EPSILON);
    let trend_strength = (change.abs() / trend_denom).min(1.0);

    Some(PredictionOutput {
        current,
        predicted_next,
        trend: trend.into(),
        trend_strength,
        confidence,
        time_to_threshold: None,
    })
}

pub struct ForecastCadenceState {
    pub last_run_at: Option<u64>,
    pub last_published: Option<PredictionOutput>,
}

impl ForecastCadenceState {
    pub fn new() -> Self {
        Self {
            last_run_at: None,
            last_published: None,
        }
    }
}

pub fn should_run_forecast(
    buffer: &CircularBuffer,
    state: &ForecastCadenceState,
    config: &PredictionCadenceConfig,
    now: u64,
) -> bool {
    let min_samples = config.min_samples.unwrap_or(10);
    if buffer.size < min_samples {
        return false;
    }

    let min_interval = config.min_interval_ms.unwrap_or(60_000);
    if let Some(last) = state.last_run_at {
        if now - last < min_interval {
            return false;
        }
    }

    true
}

pub fn should_publish_forecast(
    prediction: &PredictionOutput,
    state: &ForecastCadenceState,
    config: &PredictionCadenceConfig,
) -> bool {
    let previous = match &state.last_published {
        Some(p) => p,
        None => return true,
    };

    let trend_delta = config.min_trend_change.unwrap_or(0.1);
    let confidence_delta = config.min_confidence_delta.unwrap_or(0.1);
    let prediction_delta = config.min_prediction_delta.unwrap_or(0.05);

    let trend_changed = prediction.trend != previous.trend
        || (prediction.trend_strength - previous.trend_strength).abs() >= trend_delta;

    let confidence_changed =
        (prediction.confidence - previous.confidence).abs() >= confidence_delta;

    let predicted_change = (prediction.predicted_next - previous.predicted_next).abs();
    let predicted_baseline = previous.predicted_next.abs().max(1.0);
    let prediction_shifted = predicted_change / predicted_baseline >= prediction_delta;

    trend_changed || confidence_changed || prediction_shifted
}

pub fn record_forecast_result(
    state: &mut ForecastCadenceState,
    prediction: Option<&PredictionOutput>,
    now: u64,
) {
    state.last_run_at = Some(now);
    if let Some(p) = prediction {
        state.last_published = Some(p.clone());
    }
}
