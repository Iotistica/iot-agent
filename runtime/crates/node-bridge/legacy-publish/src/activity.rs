use napi::bindgen_prelude::*;
use napi_derive::napi;
use iotistica_runtime_metrics::activity::{
    ActivityMonitorCore, RecordParams, CompressionInput, PaginationOpts,
};
use serde::Deserialize;
use std::sync::Mutex;

#[napi]
pub struct ActivityMonitor {
    inner: Mutex<ActivityMonitorCore>,
}

#[napi]
impl ActivityMonitor {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(ActivityMonitorCore::new()),
        }
    }

    #[napi]
    pub fn record(&self, params_json: String) -> Result<()> {
        let params: RecordParams = serde_json::from_str(&params_json)
            .map_err(|e| Error::from_reason(format!("record: {e}")))?;
        self.inner.lock().unwrap().record(params);
        Ok(())
    }

    #[napi]
    pub fn record_subscription_only(&self, params_json: String) -> Result<()> {
        let params: RecordParams = serde_json::from_str(&params_json)
            .map_err(|e| Error::from_reason(format!("recordSubscriptionOnly: {e}")))?;
        self.inner.lock().unwrap().record_subscription_only(params);
        Ok(())
    }

    #[napi]
    pub fn record_batch(&self, entries_json: String) -> Result<()> {
        #[derive(Deserialize)]
        struct Entry {
            #[serde(flatten)]
            params: RecordParams,
            full: bool,
        }
        let entries: Vec<Entry> = serde_json::from_str(&entries_json)
            .map_err(|e| Error::from_reason(format!("recordBatch: {e}")))?;
        let mut inner = self.inner.lock().unwrap();
        for entry in entries {
            if entry.full {
                inner.record(entry.params);
            } else {
                inner.record_subscription_only(entry.params);
            }
        }
        Ok(())
    }

    #[napi]
    pub fn record_quality_sample(&self, quality: Option<String>) {
        self.inner.lock().unwrap().record_quality_sample(quality.as_deref());
    }

    #[napi]
    pub fn record_quality_batch(&self, total: u32, good: u32) {
        self.inner.lock().unwrap().record_quality_batch(total, good);
    }

    #[napi]
    pub fn record_compression(&self, topic: String, info_json: String) -> Result<()> {
        let info: CompressionInput = serde_json::from_str(&info_json)
            .map_err(|e| Error::from_reason(format!("recordCompression: {e}")))?;
        self.inner.lock().unwrap().record_compression(topic, info);
        Ok(())
    }

    #[napi]
    pub fn set_flush_timestamp(&self, iso: String, ms: f64) {
        self.inner.lock().unwrap().set_flush_timestamp(iso, ms as u64);
    }

    #[napi]
    pub fn clear_flush_timestamp(&self) {
        self.inner.lock().unwrap().clear_flush_timestamp();
    }

    #[napi]
    pub fn get_subscriptions(&self) -> String {
        self.inner.lock().unwrap().get_subscriptions()
    }

    #[napi]
    pub fn get_recent_events(&self, limit: u32, protocol: Option<String>) -> String {
        self.inner.lock().unwrap().get_recent_events(limit, protocol.as_deref())
    }

    #[napi]
    pub fn get_latest_points(&self) -> String {
        serde_json::to_string(&self.inner.lock().unwrap().get_latest_points())
            .unwrap_or_else(|_| "[]".into())
    }

    #[napi]
    pub fn get_latest_points_paginated(&self, opts_json: String) -> Result<String> {
        let opts: PaginationOpts = serde_json::from_str(&opts_json)
            .map_err(|e| Error::from_reason(format!("getLatestPointsPaginated: {e}")))?;
        Ok(self.inner.lock().unwrap().get_latest_points_paginated(opts))
    }

    #[napi]
    pub fn get_points_revision(&self) -> u32 {
        self.inner.lock().unwrap().get_points_revision() as u32
    }

    #[napi]
    pub fn get_point_stats(&self) -> String {
        serde_json::to_string(&self.inner.lock().unwrap().get_point_stats())
            .unwrap_or_else(|_| r#"{"total":0,"bad":0,"badAny":0,"stale":0,"recentIn5m":0,"subscriptions":0,"revision":0}"#.into())
    }

    #[napi]
    pub fn get_point_history(&self, key: String) -> String {
        self.inner.lock().unwrap().get_point_history(&key)
    }

    #[napi]
    pub fn get_throughput_counters(&self) -> String {
        serde_json::to_string(self.inner.lock().unwrap().get_throughput_counters())
            .unwrap_or_else(|_| "{}".into())
    }

    #[napi]
    pub fn get_overview_stats(&self, window_ms: Option<u32>) -> String {
        let w = window_ms.unwrap_or(5 * 60 * 1000) as u64;
        serde_json::to_string(&self.inner.lock().unwrap().get_overview_stats(w))
            .unwrap_or_else(|_| r#"{"activePoints":0,"activeDevices":0,"goodQualityPct":null}"#.into())
    }

    #[napi]
    pub fn get_compression(&self, topic: String) -> Option<String> {
        self.inner.lock().unwrap()
            .get_compression(&topic)
            .and_then(|s| serde_json::to_string(s).ok())
    }

    #[napi]
    pub fn get_explorer_health(&self) -> String {
        serde_json::to_string(&self.inner.lock().unwrap().get_explorer_health())
            .unwrap_or_else(|_| "{}".into())
    }

    #[napi]
    pub fn record_shed_frames(&self, count: u32) {
        self.inner.lock().unwrap().shed_frames += count as u64;
    }

    #[napi]
    pub fn record_shed_readings(&self, count: u32) {
        self.inner.lock().unwrap().shed_readings += count as u64;
    }
}
