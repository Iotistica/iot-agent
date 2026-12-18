/// Circular buffer with incremental statistics.
/// Faithful port of src/analytics/anomaly/buffer.ts.

pub struct CircularBuffer {
    pub values: Vec<f64>,
    pub timestamps: Vec<u64>,
    pub size: usize,
    pub max_size: usize,
    pub head: usize,

    // Incremental statistics
    pub sum: f64,
    pub sum_squares: f64,
    pub mean: f64,
    pub variance: f64,
    pub std_dev: f64,

    // Lazy sorted cache
    sorted_values: Option<Vec<f64>>,
    sorted_dirty: bool,

    // Reset flag for EWMA/CUSUM state clearing
    pub reset: bool,
}

impl CircularBuffer {
    pub fn new(max_size: usize) -> Self {
        Self {
            values: vec![0.0; max_size],
            timestamps: vec![0; max_size],
            size: 0,
            max_size,
            head: 0,
            sum: 0.0,
            sum_squares: 0.0,
            mean: 0.0,
            variance: 0.0,
            std_dev: 0.0,
            sorted_values: None,
            sorted_dirty: true,
            reset: false,
        }
    }

    pub fn add_value(&mut self, value: f64, timestamp: u64) {
        let index = self.head;
        let old_value = self.values[index];
        let had_value = self.size > index;

        self.values[index] = value;
        self.timestamps[index] = timestamp;

        if self.size < self.max_size {
            self.size += 1;
        }

        self.head = (self.head + 1) % self.max_size;

        if had_value {
            self.sum = self.sum - old_value + value;
            self.sum_squares = self.sum_squares - (old_value * old_value) + (value * value);
        } else {
            self.sum += value;
            self.sum_squares += value * value;
        }

        self.mean = self.sum / self.size as f64;

        if self.size > 1 {
            let n = self.size as f64;
            self.variance = (self.sum_squares - n * self.mean * self.mean) / (n - 1.0);
            self.std_dev = self.variance.max(0.0).sqrt();
        } else {
            self.variance = 0.0;
            self.std_dev = 0.0;
        }

        self.sorted_dirty = true;

        if self.reset {
            self.reset = false;
        }
    }

    pub fn get_sorted_values(&mut self) -> &[f64] {
        if self.sorted_dirty || self.sorted_values.is_none() {
            let mut vals: Vec<f64> = self.values[..self.size].to_vec();
            vals.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            self.sorted_values = Some(vals);
            self.sorted_dirty = false;
        }
        self.sorted_values.as_ref().unwrap()
    }

    pub fn get_median(&mut self) -> f64 {
        if self.size == 0 {
            return 0.0;
        }
        let sorted = self.get_sorted_values().to_vec();
        let mid = sorted.len() / 2;
        if sorted.len() % 2 == 0 {
            (sorted[mid - 1] + sorted[mid]) / 2.0
        } else {
            sorted[mid]
        }
    }

    pub fn get_percentile(&mut self, p: f64) -> f64 {
        if self.size == 0 {
            return 0.0;
        }
        let sorted = self.get_sorted_values().to_vec();
        let index = ((sorted.len() - 1) as f64 * p).floor() as usize;
        sorted[index]
    }

    pub fn get_mad(&mut self) -> f64 {
        if self.size == 0 {
            return 0.0;
        }
        let median = self.get_median();
        let mut deviations: Vec<f64> = self.values[..self.size]
            .iter()
            .map(|v| (v - median).abs())
            .collect();
        deviations.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));

        let mid = deviations.len() / 2;
        if deviations.len() % 2 == 0 {
            (deviations[mid - 1] + deviations[mid]) / 2.0
        } else {
            deviations[mid]
        }
    }

    pub fn get_iqr(&mut self) -> f64 {
        let q1 = self.get_percentile(0.25);
        let q3 = self.get_percentile(0.75);
        q3 - q1
    }

    pub fn get_recent_values(&self, count: usize) -> Vec<f64> {
        if self.size == 0 {
            return Vec::new();
        }
        let actual_count = count.min(self.size);
        let mut result = Vec::with_capacity(actual_count);
        for i in 0..actual_count {
            let index = (self.head + self.max_size - 1 - i) % self.max_size;
            result.push(self.values[index]);
        }
        result.reverse();
        result
    }

    pub fn get_trend(&mut self) -> &'static str {
        if self.size < 3 {
            return "stable";
        }

        let recent = self.get_recent_values(self.size.min(20));
        let n = recent.len() as f64;

        let mut sum_x = 0.0;
        let mut sum_y = 0.0;
        let mut sum_xy = 0.0;
        let mut sum_x2 = 0.0;

        for (i, &y) in recent.iter().enumerate() {
            let x = i as f64;
            sum_x += x;
            sum_y += y;
            sum_xy += x * y;
            sum_x2 += x * x;
        }

        let denom = n * sum_x2 - sum_x * sum_x;
        if denom.abs() < f64::EPSILON {
            return "stable";
        }
        let slope = (n * sum_xy - sum_x * sum_y) / denom;

        let threshold = self.mean.abs() * 0.001;
        if slope.abs() < threshold {
            "stable"
        } else if slope > 0.0 {
            "increasing"
        } else {
            "decreasing"
        }
    }

    pub fn get_rate_of_change(&self) -> f64 {
        if self.size < 2 {
            return 0.0;
        }
        let idx1 = (self.head + self.max_size - 2) % self.max_size;
        let idx2 = (self.head + self.max_size - 1) % self.max_size;

        let v1 = self.values[idx1];
        let v2 = self.values[idx2];
        let t1 = self.timestamps[idx1];
        let t2 = self.timestamps[idx2];

        let time_diff = (t2 as f64 - t1 as f64) / 1000.0;
        if time_diff == 0.0 {
            return 0.0;
        }
        (v2 - v1) / time_diff
    }

    pub fn clear(&mut self) {
        self.values.fill(0.0);
        self.timestamps.fill(0);
        self.size = 0;
        self.head = 0;
        self.sum = 0.0;
        self.sum_squares = 0.0;
        self.mean = 0.0;
        self.variance = 0.0;
        self.std_dev = 0.0;
        self.sorted_dirty = true;
        self.sorted_values = None;
    }

    pub fn reset_buffer(&mut self) {
        self.clear();
        self.reset = true;
    }

    pub fn get_previous_value(&self) -> Option<f64> {
        if self.size < 2 {
            return None;
        }
        let index = (self.head + self.max_size - 2) % self.max_size;
        Some(self.values[index])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_basic_add_and_stats() {
        let mut buf = CircularBuffer::new(100);
        for i in 1..=10 {
            buf.add_value(i as f64, i as u64 * 1000);
        }
        assert_eq!(buf.size, 10);
        assert!((buf.mean - 5.5).abs() < 1e-10);
        assert!(buf.std_dev > 0.0);
    }

    #[test]
    fn test_circular_wrap() {
        let mut buf = CircularBuffer::new(5);
        for i in 1..=10 {
            buf.add_value(i as f64, i as u64 * 1000);
        }
        assert_eq!(buf.size, 5);
        // Buffer should contain 6,7,8,9,10
        assert!((buf.mean - 8.0).abs() < 1e-10);
    }

    #[test]
    fn test_median_odd() {
        let mut buf = CircularBuffer::new(100);
        for v in [3.0, 1.0, 4.0, 1.0, 5.0] {
            buf.add_value(v, 0);
        }
        // sorted: 1,1,3,4,5 → median = 3
        assert!((buf.get_median() - 3.0).abs() < 1e-10);
    }

    #[test]
    fn test_median_even() {
        let mut buf = CircularBuffer::new(100);
        for v in [3.0, 1.0, 4.0, 2.0] {
            buf.add_value(v, 0);
        }
        // sorted: 1,2,3,4 → median = (2+3)/2 = 2.5
        assert!((buf.get_median() - 2.5).abs() < 1e-10);
    }

    #[test]
    fn test_mad() {
        let mut buf = CircularBuffer::new(100);
        for v in [1.0, 2.0, 3.0, 4.0, 5.0] {
            buf.add_value(v, 0);
        }
        // median=3, deviations=[2,1,0,1,2], sorted=[0,1,1,2,2], MAD=1
        assert!((buf.get_mad() - 1.0).abs() < 1e-10);
    }

    #[test]
    fn test_recent_values() {
        let mut buf = CircularBuffer::new(100);
        for i in 1..=5 {
            buf.add_value(i as f64, i as u64 * 1000);
        }
        let recent = buf.get_recent_values(3);
        assert_eq!(recent, vec![3.0, 4.0, 5.0]);
    }

    #[test]
    fn test_reset_flag() {
        let mut buf = CircularBuffer::new(100);
        buf.add_value(1.0, 1000);
        buf.reset_buffer();
        assert!(buf.reset);
        assert_eq!(buf.size, 0);
        buf.add_value(2.0, 2000);
        assert!(!buf.reset);
    }
}
