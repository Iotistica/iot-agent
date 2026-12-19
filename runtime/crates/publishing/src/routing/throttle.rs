use serde_json::Value;
use std::collections::HashMap;

use super::filter::FilteredReading;

const DEFAULT_MAX_ENTRIES: usize = 500_000;

/// Per-subscription, per-point publish interval throttle.
///
/// Tracks the last-admitted timestamp for each (source, metric) pair
/// within each subscription. Readings that arrive within `min_interval_ms`
/// of the last admitted reading for the same point are dropped.
///
/// **State update semantics:** Timestamps are updated on admission, before
/// downstream formatting. If formatting subsequently fails, timestamps are
/// NOT rolled back — the readings were admitted by the throttle. On retry
/// with the same data within the interval, those readings will be blocked.
/// This matches the existing MQTT engine and TypeScript behaviors.
pub struct ThrottleState {
    state: HashMap<u32, HashMap<String, u64>>,
    max_entries_per_subscription: usize,
}

impl ThrottleState {
    pub fn new() -> Self {
        Self {
            state: HashMap::new(),
            max_entries_per_subscription: DEFAULT_MAX_ENTRIES,
        }
    }

    pub fn with_max_entries(mut self, max: usize) -> Self {
        self.max_entries_per_subscription = max;
        self
    }

    /// Filter readings by publish interval. Returns borrowed references to
    /// readings that passed — no cloning.
    ///
    /// Throttle keys include `sourceEndpointName` when available to prevent
    /// collisions between devices sharing display names across endpoints.
    pub fn apply<'a>(
        &mut self,
        readings: &[FilteredReading<'a>],
        subscription_id: u32,
        min_interval_ms: u32,
        now_ms: u64,
    ) -> Vec<&'a Value> {
        if min_interval_ms == 0 {
            return readings.iter().map(|fr| fr.reading).collect();
        }

        let interval = min_interval_ms as u64;
        let sub_state = self.state.entry(subscription_id).or_default();
        let mut result = Vec::with_capacity(readings.len());

        for fr in readings {
            let metric = super::read_metric(fr.reading);
            let key = throttle_key(fr.source_name, fr.source_endpoint_name, metric);
            let last = sub_state.get(&key).copied().unwrap_or(0);

            if now_ms.saturating_sub(last) < interval {
                continue;
            }

            sub_state.insert(key, now_ms);
            result.push(fr.reading);
        }

        if sub_state.len() > self.max_entries_per_subscription {
            self.evict_oldest(subscription_id);
        }

        result
    }

    /// Remove state for subscriptions no longer active.
    pub fn cleanup(&mut self, active_ids: &[u32]) {
        self.state.retain(|id, _| active_ids.contains(id));
    }

    /// Remove entries older than `max_age_ms` from all subscriptions.
    pub fn cleanup_stale(&mut self, now_ms: u64, max_age_ms: u64) {
        for sub_state in self.state.values_mut() {
            sub_state.retain(|_, ts| now_ms.saturating_sub(*ts) < max_age_ms);
        }
    }

    pub fn subscription_count(&self) -> usize {
        self.state.len()
    }

    pub fn point_count(&self, subscription_id: u32) -> usize {
        self.state.get(&subscription_id).map_or(0, |m| m.len())
    }

    fn evict_oldest(&mut self, subscription_id: u32) {
        if let Some(sub_state) = self.state.get_mut(&subscription_id) {
            if sub_state.len() <= self.max_entries_per_subscription {
                return;
            }
            let mut timestamps: Vec<u64> = sub_state.values().copied().collect();
            timestamps.sort_unstable();
            let cutoff = timestamps[timestamps.len() / 2];
            sub_state.retain(|_, ts| *ts >= cutoff);
        }
    }
}

/// Build a throttle key that disambiguates devices sharing display names.
/// Includes sourceEndpointName when available and distinct from source_name
/// to prevent cross-endpoint collisions.
fn throttle_key(source_name: &str, source_endpoint_name: Option<&str>, metric: &str) -> String {
    match source_endpoint_name {
        Some(sen) if sen != source_name => format!("{sen}/{source_name}\0{metric}"),
        _ => format!("{source_name}\0{metric}"),
    }
}

#[cfg(test)]
mod key_tests {
    use super::*;

    #[test]
    fn throttle_key_includes_endpoint_when_different() {
        let key = throttle_key("Device1", Some("opc-endpoint"), "Temp");
        assert_eq!(key, "opc-endpoint/Device1\0Temp");
    }

    #[test]
    fn throttle_key_omits_endpoint_when_same() {
        let key = throttle_key("Device1", Some("Device1"), "Temp");
        assert_eq!(key, "Device1\0Temp");
    }

    #[test]
    fn throttle_key_omits_endpoint_when_absent() {
        let key = throttle_key("Device1", None, "Temp");
        assert_eq!(key, "Device1\0Temp");
    }
}
