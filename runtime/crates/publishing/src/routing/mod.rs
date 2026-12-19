//! Subscription matching, fan-out, topic resolution, and per-subscription filtering.
//!
//! Types here are data-only structs produced by the routing layer and
//! consumed by the engine to decide which readings reach which destination.
//! Routing logic (the actual filter evaluation) will be implemented in
//! Phase 4B; Phase 4A defines only the contracts.

/// Source/device/metric filter mode.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum SourceFilterMode {
    /// All sources pass through — no filtering.
    #[default]
    All,
    /// Only explicitly included sources pass through.
    Specific,
}

/// Source, device, and metric filter extracted from subscription route
/// configuration (`route_json` in the publish_subscriptions table).
#[derive(Clone, Debug, Default)]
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
#[derive(Clone, Debug)]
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
}
