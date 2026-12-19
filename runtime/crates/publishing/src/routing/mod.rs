//! Subscription matching, fan-out, topic resolution, and per-subscription filtering.
//!
//! The routing layer operates entirely on borrowed JSON references until
//! the format boundary, where readings are materialized into owned Values
//! for publish-core. Filter sets are pre-compiled into HashSets for O(1)
//! lookups.

pub mod batch_router;
pub mod filter;
pub mod format_bridge;
pub mod source_index;
pub mod throttle;

use serde_json::Value;

/// Source/device/metric filter mode.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SourceFilterMode {
    /// All sources pass through — no filtering.
    #[default]
    All,
    /// Only explicitly included sources pass through.
    Specific,
}

/// Source, device, and metric filter extracted from subscription route
/// configuration (`route_json` in the publish_subscriptions table).
#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFilter {
    pub mode: SourceFilterMode,
    pub include_sources: Vec<String>,
    pub include_devices: Vec<String>,
    pub exclude_devices: Vec<String>,
    pub include_metrics: Vec<String>,
    pub exclude_metrics: Vec<String>,
}

impl SourceFilter {
    pub fn has_any_filter(&self) -> bool {
        self.mode == SourceFilterMode::Specific
            || !self.include_devices.is_empty()
            || !self.exclude_devices.is_empty()
            || !self.include_metrics.is_empty()
            || !self.exclude_metrics.is_empty()
    }
}

/// A resolved binding between one subscription and one destination.
///
/// Produced by the routing layer from the publish_destinations and
/// publish_subscriptions DB tables. The engine uses these to drive
/// per-subscription formatting, filtering, and delivery without
/// knowing about the underlying DB schema.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteBinding {
    pub subscription_id: u32,
    pub destination_id: u32,
    /// Destination-interpreted address (MQTT topic, HTTP URL, table name).
    pub address: String,
    /// Payload format for this subscription (custom, tags, ecp, ml).
    pub payload_format: String,
    pub filter_bad_quality: bool,
    pub compress: bool,
    pub compression_level: i32,
    pub max_readings_per_chunk: u32,
    pub max_packet_size_bytes: Option<u32>,
    pub source_filter: SourceFilter,
    /// Minimum interval (ms) between deliveries of the same point.
    /// Zero means no throttling.
    pub min_interval_ms: u32,
    /// ML schema string for ML payload format.
    pub ml_schema: Option<String>,
    /// Per-subscription context included in custom format envelopes.
    pub context: Option<Value>,
    /// Dataset configuration for ML/dataset payloads.
    pub dataset_config: Option<publish_core::DatasetConfig>,
}

/// Resolve device name from a reading or message Value.
///
/// Tries fields in priority order: deviceName, device_name,
/// resolvedDisplayName, resolved_display_name, sourceDeviceName,
/// source_device_name. Returns None if no field is present.
pub fn read_device_name(msg: &Value) -> Option<&str> {
    msg.get("deviceName")
        .and_then(Value::as_str)
        .or_else(|| msg.get("device_name").and_then(Value::as_str))
        .or_else(|| msg.get("resolvedDisplayName").and_then(Value::as_str))
        .or_else(|| msg.get("resolved_display_name").and_then(Value::as_str))
        .or_else(|| msg.get("sourceDeviceName").and_then(Value::as_str))
        .or_else(|| msg.get("source_device_name").and_then(Value::as_str))
}

/// Resolve metric name from a reading Value.
///
/// Tries fields in priority order: metric, metric_name, nodeName,
/// name, tag, id. Falls back to "—" if no field is present.
pub fn read_metric(msg: &Value) -> &str {
    msg.get("metric")
        .and_then(Value::as_str)
        .or_else(|| msg.get("metric_name").and_then(Value::as_str))
        .or_else(|| msg.get("nodeName").and_then(Value::as_str))
        .or_else(|| msg.get("name").and_then(Value::as_str))
        .or_else(|| msg.get("tag").and_then(Value::as_str))
        .or_else(|| msg.get("id").and_then(Value::as_str))
        .unwrap_or("\u{2014}")
}
