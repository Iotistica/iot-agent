/// Seasonality helpers — temporal baseline bucketing.
///
/// Reduces false positives for non-stationary metrics by maintaining
/// separate baselines for different time periods (hour-of-day, day/night, etc.)

/// Get time slot for a given UTC timestamp (ms) and seasonality pattern.
/// Returns -1 for no seasonality (overall baseline).
pub fn get_time_slot(timestamp_ms: u64, pattern: &str) -> i32 {
    if pattern == "none" || pattern.is_empty() {
        return -1;
    }

    // Convert ms timestamp to hours (UTC)
    let total_secs = timestamp_ms / 1000;
    let hour = ((total_secs % 86400) / 3600) as i32; // 0-23

    match pattern {
        "day-night" => {
            // Day: 6am-10pm (hour 6-21), Night: 10pm-6am (hour 22-23, 0-5)
            if hour >= 6 && hour < 22 { 1 } else { 0 }
        }
        "hourly" => hour, // 0-23
        "weekly" => {
            // 168 baselines: dayOfWeek * 24 + hour
            // JS Date.getDay() returns 0=Sunday..6=Saturday
            // Unix epoch (Jan 1 1970) was a Thursday (day 4)
            let days_since_epoch = (total_secs / 86400) as i32;
            let day_of_week = (days_since_epoch + 4) % 7; // 0=Sunday
            day_of_week * 24 + hour
        }
        _ => -1,
    }
}

/// Number of distinct time slots for a seasonality pattern.
pub fn get_time_slot_count(pattern: &str) -> usize {
    match pattern {
        "none" | "" => 1,
        "day-night" => 2,
        "hourly" => 24,
        "weekly" => 168,
        _ => 1,
    }
}

/// Minimum samples needed before using a seasonal baseline.
/// More granular patterns need more samples to be statistically significant.
pub fn get_minimum_samples(pattern: &str) -> usize {
    match pattern {
        "none" | "" => 30,
        "day-night" => 20,
        "hourly" => 30,
        "weekly" => 50,
        _ => 30,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_none_returns_minus_one() {
        assert_eq!(get_time_slot(1_700_000_000_000, "none"), -1);
        assert_eq!(get_time_slot(1_700_000_000_000, ""), -1);
    }

    #[test]
    fn test_day_night() {
        // 2024-01-15 10:00 UTC → daytime
        let ts_10am = 1_705_312_800_000; // Mon Jan 15 2024 10:00:00 UTC
        assert_eq!(get_time_slot(ts_10am, "day-night"), 1);

        // 2024-01-15 03:00 UTC → nighttime
        let ts_3am = 1_705_287_600_000; // Mon Jan 15 2024 03:00:00 UTC
        assert_eq!(get_time_slot(ts_3am, "day-night"), 0);

        // 2024-01-15 22:00 UTC → nighttime (boundary)
        let ts_10pm = 1_705_356_000_000; // Mon Jan 15 2024 22:00:00 UTC
        assert_eq!(get_time_slot(ts_10pm, "day-night"), 0);

        // 2024-01-15 06:00 UTC → daytime (boundary)
        let ts_6am = 1_705_298_400_000; // Mon Jan 15 2024 06:00:00 UTC
        assert_eq!(get_time_slot(ts_6am, "day-night"), 1);
    }

    #[test]
    fn test_hourly() {
        // 2024-01-15 14:30 UTC → slot 14
        let ts = 1_705_329_000_000; // Mon Jan 15 2024 14:30:00 UTC
        assert_eq!(get_time_slot(ts, "hourly"), 14);

        // Midnight UTC → slot 0
        let ts_midnight = 1_705_276_800_000; // Mon Jan 15 2024 00:00:00 UTC
        assert_eq!(get_time_slot(ts_midnight, "hourly"), 0);
    }

    #[test]
    fn test_weekly() {
        // 2024-01-15 is Monday → day_of_week = 1
        // 14:00 UTC → slot = 1 * 24 + 14 = 38
        let ts = 1_705_327_200_000; // Mon Jan 15 2024 14:00:00 UTC
        assert_eq!(get_time_slot(ts, "weekly"), 38);

        // 2024-01-14 is Sunday → day_of_week = 0
        // 10:00 UTC → slot = 0 * 24 + 10 = 10
        let ts_sun = 1_705_226_400_000; // Sun Jan 14 2024 10:00:00 UTC
        assert_eq!(get_time_slot(ts_sun, "weekly"), 10);
    }

    #[test]
    fn test_slot_counts() {
        assert_eq!(get_time_slot_count("none"), 1);
        assert_eq!(get_time_slot_count("day-night"), 2);
        assert_eq!(get_time_slot_count("hourly"), 24);
        assert_eq!(get_time_slot_count("weekly"), 168);
    }

    #[test]
    fn test_minimum_samples() {
        assert_eq!(get_minimum_samples("none"), 30);
        assert_eq!(get_minimum_samples("day-night"), 20);
        assert_eq!(get_minimum_samples("hourly"), 30);
        assert_eq!(get_minimum_samples("weekly"), 50);
    }
}
