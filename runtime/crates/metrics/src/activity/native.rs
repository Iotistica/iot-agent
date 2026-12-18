use napi::bindgen_prelude::*;
use napi_derive::napi;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const MAX_EVENTS_PER_PROTOCOL: usize = 2000;
const MAX_HISTORY_SAMPLES_PER_POINT: usize = 500;
const HISTORY_WINDOW_MS: u64 = 60 * 60 * 1000;
const MAX_HISTORY_POINTS: usize = 5000;
const EVICTION_HEADROOM: usize = 500;
const POINT_SNAPSHOT_TTL_MS: u64 = 500;
const OVERVIEW_SNAPSHOT_TTL_MS: u64 = 1000;
const POINT_STALE_MS: u64 = 60 * 60 * 1000;
const STATS_SNAPSHOT_TTL_MS: u64 = 2000;
const RECENT_THRESHOLD_MS: u64 = 5 * 60 * 1000;
const QUALITY_BUCKET_MS: u64 = 15_000;
const QUALITY_BUCKET_COUNT: usize = 20;

// ── Input types ──────────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordParams {
    subscription_id: Option<u32>,
    destination_id: u32,
    destination_name: String,
    destination_type: String,
    protocol: String,
    endpoint_name: String,
    source_endpoint_uuid: Option<String>,
    device_uuid: Option<String>,
    device_display_name: Option<String>,
    metric: String,
    value: Value,
    unit: Option<String>,
    quality: Option<String>,
    quality_code: Option<String>,
    raw_value: Option<Value>,
    raw_unit: Option<String>,
    source_timestamp: Option<String>,
    dq_status: Option<String>,
    dq_unit_confidence: Option<f64>,
    dq_issue_codes: Option<Vec<String>>,
    point_count: u32,
    normalized_name: Option<String>,
    point_identity_endpoint_name: Option<String>,
    provisional_point_id: Option<String>,
    point_uuid: Option<String>,
    rules_version: Option<String>,
    raw_object_name: Option<String>,
    raw_point_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompressionInput {
    method: String,
    original_size: u64,
    compressed_size: u64,
    ratio: f64,
    compression_ms: f64,
    #[serde(default)]
    is_baseline: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PaginationOpts {
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    offset: Option<usize>,
    #[serde(default)]
    search: Option<String>,
    #[serde(default)]
    protocol: Option<String>,
    #[serde(default)]
    source_uuid: Option<String>,
    #[serde(default)]
    quality: Option<String>,
    #[serde(default)]
    sort: Option<String>,
    #[serde(default)]
    order: Option<String>,
}

// ── Serialized output types ──────────────────────────────────────────────────

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SubscriptionActivity {
    key: String,
    subscription_id: Option<u32>,
    destination_id: u32,
    destination_name: String,
    destination_type: String,
    protocol: String,
    endpoint_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_endpoint_uuid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    device_uuid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    device_display_name: Option<String>,
    last_metric: String,
    last_value: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_quality: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_quality_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_raw_value: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_raw_unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_source_timestamp: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_dq_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_dq_unit_confidence: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_dq_issue_codes: Option<Vec<String>>,
    point_count: u32,
    total_batches: u64,
    last_publish_time: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    normalized_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    point_identity_endpoint_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    provisional_point_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    point_uuid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rules_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    raw_object_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    raw_point_name: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ActivityEvent {
    id: u64,
    timestamp: String,
    endpoint_name: String,
    protocol: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_endpoint_uuid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    device_uuid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    device_display_name: Option<String>,
    metric: String,
    value: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    quality: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    quality_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    raw_value: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    raw_unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_timestamp: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dq_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dq_unit_confidence: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dq_issue_codes: Option<Vec<String>>,
    subscription_id: Option<u32>,
    destination_id: u32,
    destination_name: String,
    point_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    normalized_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    point_identity_endpoint_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    provisional_point_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    point_uuid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rules_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    raw_object_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    raw_point_name: Option<String>,
}

impl ActivityEvent {
    fn bad_source_quality(&self) -> bool {
        self.quality.as_deref() == Some("BAD")
    }

    fn bad_data_quality(&self) -> bool {
        self.dq_status.as_deref().is_some_and(|status| status.eq_ignore_ascii_case("bad"))
    }

    fn degraded_data_quality(&self) -> bool {
        self.dq_status.as_deref().is_some_and(|status| status.eq_ignore_ascii_case("degraded"))
    }

    fn bad_any_quality(&self) -> bool {
        self.bad_source_quality() || self.bad_data_quality()
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct CompressionSnapshot {
    topic: String,
    method: String,
    original_size: u64,
    compressed_size: u64,
    saved_bytes: i64,
    saved_percent: f64,
    compression_ms: f64,
    recorded_at: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PointStats {
    total: u32,
    bad: u32,
    bad_any: u32,
    stale: u32,
    recent_in5m: u32,
    subscriptions: u32,
    revision: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct OverviewStats {
    active_points: u32,
    active_devices: u32,
    good_quality_pct: Option<f64>,
}

#[derive(Serialize, Clone)]
struct PointHistorySample {
    ts: u64,
    value: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExplorerHealth {
    timestamp: u64,
    processing_samples: u64,
    shed_frames: u64,
    shed_readings: u64,
    uptime_seconds: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PaginatedResult {
    points: Vec<ActivityEvent>,
    total: usize,
    revision: u64,
}

// ── Ring buffers ─────────────────────────────────────────────────────────────

struct EventRing {
    buf: Vec<Option<ActivityEvent>>,
    head: usize,
    count: usize,
    capacity: usize,
}

impl EventRing {
    fn new(capacity: usize) -> Self {
        let mut buf = Vec::with_capacity(capacity);
        buf.resize_with(capacity, || None);
        Self { buf, head: 0, count: 0, capacity }
    }

    fn push(&mut self, event: ActivityEvent) {
        self.buf[self.head] = Some(event);
        self.head = (self.head + 1) % self.capacity;
        if self.count < self.capacity {
            self.count += 1;
        }
    }

    fn to_vec(&self) -> Vec<ActivityEvent> {
        if self.count == 0 {
            return vec![];
        }
        let mut result = Vec::with_capacity(self.count);
        let start = (self.head + self.capacity - self.count) % self.capacity;
        for i in 0..self.count {
            if let Some(ref event) = self.buf[(start + i) % self.capacity] {
                result.push(event.clone());
            }
        }
        result
    }

    fn tail(&self, n: usize) -> Vec<ActivityEvent> {
        let len = n.min(self.count);
        if len == 0 {
            return vec![];
        }
        let mut result = Vec::with_capacity(len);
        for i in 0..len {
            let idx = (self.head + self.capacity - len + i) % self.capacity;
            if let Some(ref event) = self.buf[idx] {
                result.push(event.clone());
            }
        }
        result
    }
}

struct HistoryRing {
    samples: Vec<Option<PointHistorySample>>,
    head: usize,
    count: usize,
}

impl HistoryRing {
    fn new() -> Self {
        let mut samples = Vec::with_capacity(MAX_HISTORY_SAMPLES_PER_POINT);
        samples.resize_with(MAX_HISTORY_SAMPLES_PER_POINT, || None);
        Self { samples, head: 0, count: 0 }
    }

    fn last(&self) -> Option<&PointHistorySample> {
        if self.count == 0 {
            return None;
        }
        let idx = (self.head + self.count - 1) % MAX_HISTORY_SAMPLES_PER_POINT;
        self.samples[idx].as_ref()
    }

    fn push(&mut self, sample: PointHistorySample) {
        if self.count == MAX_HISTORY_SAMPLES_PER_POINT {
            self.samples[self.head] = Some(sample);
            self.head = (self.head + 1) % MAX_HISTORY_SAMPLES_PER_POINT;
        } else {
            let idx = (self.head + self.count) % MAX_HISTORY_SAMPLES_PER_POINT;
            self.samples[idx] = Some(sample);
            self.count += 1;
        }
    }

    fn prune(&mut self, cutoff: u64) {
        while self.count > 0 {
            if let Some(ref s) = self.samples[self.head] {
                if s.ts < cutoff {
                    self.samples[self.head] = None;
                    self.head = (self.head + 1) % MAX_HISTORY_SAMPLES_PER_POINT;
                    self.count -= 1;
                    continue;
                }
            }
            break;
        }
    }

    fn read(&self, cutoff: u64) -> Vec<PointHistorySample> {
        let mut result = Vec::new();
        for i in 0..self.count {
            let idx = (self.head + i) % MAX_HISTORY_SAMPLES_PER_POINT;
            if let Some(ref s) = self.samples[idx] {
                if s.ts >= cutoff {
                    result.push(s.clone());
                }
            }
        }
        result
    }

    fn last_ts(&self) -> u64 {
        self.last().map(|s| s.ts).unwrap_or(0)
    }
}

// ── Quality bucket ───────────────────────────────────────────────────────────

struct QualityBucket {
    bucket_start: u64,
    good: u64,
    total: u64,
}

// ── Last-seen tracking ───────────────────────────────────────────────────────

struct LastSeenEntry {
    protocol: String,
    device_name: String,
    last_seen: u64,
}

// ── Snapshot caches ──────────────────────────────────────────────────────────

struct PointsCache {
    expires_at: u64,
    points: Vec<ActivityEvent>,
    revision: u64,
}

struct StatsCache {
    expires_at: u64,
    stats: PointStats,
}

struct OverviewCache {
    expires_at: u64,
    stats: OverviewStats,
}

// ── Inner state ──────────────────────────────────────────────────────────────

struct Inner {
    by_subscription: HashMap<String, SubscriptionActivity>,
    latest_by_point: HashMap<String, (ActivityEvent, u64)>,
    points_revision: u64,
    points_cache: Option<PointsCache>,
    stats_cache: Option<StatsCache>,
    overview_cache: Option<OverviewCache>,
    events_by_protocol: HashMap<String, EventRing>,
    next_event_id: u64,
    history_by_point: HashMap<String, HistoryRing>,
    flush_now: Option<String>,
    flush_now_ms: Option<u64>,
    total_points_by_protocol: HashMap<String, u64>,
    last_seen_by_point: HashMap<String, LastSeenEntry>,
    compression_by_topic: HashMap<String, CompressionSnapshot>,
    quality_buckets: Vec<QualityBucket>,
    processing_samples: u64,
    shed_frames: u64,
    shed_readings: u64,
    display_name_cache: HashMap<String, String>,
    started_at: Instant,
}

impl Inner {
    fn new() -> Self {
        Self {
            by_subscription: HashMap::new(),
            latest_by_point: HashMap::new(),
            points_revision: 0,
            points_cache: None,
            stats_cache: None,
            overview_cache: None,
            events_by_protocol: HashMap::new(),
            next_event_id: 1,
            history_by_point: HashMap::new(),
            flush_now: None,
            flush_now_ms: None,
            total_points_by_protocol: HashMap::new(),
            last_seen_by_point: HashMap::new(),
            compression_by_topic: HashMap::new(),
            quality_buckets: (0..QUALITY_BUCKET_COUNT)
                .map(|_| QualityBucket { bucket_start: 0, good: 0, total: 0 })
                .collect(),
            processing_samples: 0,
            shed_frames: 0,
            shed_readings: 0,
            display_name_cache: HashMap::new(),
            started_at: Instant::now(),
        }
    }

    fn now(&self) -> (String, u64) {
        if let (Some(ref iso), Some(ms)) = (&self.flush_now, self.flush_now_ms) {
            return (iso.clone(), ms);
        }
        let ms = now_ms();
        (ms_to_iso(ms), ms)
    }

    fn display_endpoint_name(&mut self, name: &str) -> String {
        if let Some(cached) = self.display_name_cache.get(name) {
            return cached.clone();
        }
        let result = strip_pipe_suffix(name);
        self.display_name_cache.insert(name.to_string(), result.clone());
        result
    }

    fn update_snapshot(&mut self, params: &RecordParams, now: &str, now_ms: u64) {
        let key = format!(
            "{}:{}",
            params.subscription_id.map_or("default".to_string(), |id| id.to_string()),
            params.destination_id
        );

        if let Some(existing) = self.by_subscription.get_mut(&key) {
            existing.subscription_id = params.subscription_id;
            existing.destination_id = params.destination_id;
            existing.destination_name.clone_from(&params.destination_name);
            existing.destination_type.clone_from(&params.destination_type);
            existing.protocol.clone_from(&params.protocol);
            existing.endpoint_name.clone_from(&params.endpoint_name);
            existing.source_endpoint_uuid.clone_from(&params.source_endpoint_uuid);
            existing.device_uuid.clone_from(&params.device_uuid);
            existing.device_display_name.clone_from(&params.device_display_name);
            existing.last_metric.clone_from(&params.metric);
            existing.last_value = params.value.clone();
            existing.last_unit.clone_from(&params.unit);
            existing.last_quality.clone_from(&params.quality);
            existing.last_quality_code.clone_from(&params.quality_code);
            existing.last_raw_value = params.raw_value.clone();
            existing.last_raw_unit.clone_from(&params.raw_unit);
            existing.last_source_timestamp.clone_from(&params.source_timestamp);
            existing.last_dq_status.clone_from(&params.dq_status);
            existing.last_dq_unit_confidence = params.dq_unit_confidence;
            existing.last_dq_issue_codes.clone_from(&params.dq_issue_codes);
            existing.point_count = params.point_count;
            existing.total_batches += 1;
            existing.last_publish_time = now.to_string();
            existing.normalized_name.clone_from(&params.normalized_name);
            existing.point_identity_endpoint_name.clone_from(&params.point_identity_endpoint_name);
            existing.provisional_point_id.clone_from(&params.provisional_point_id);
            existing.point_uuid.clone_from(&params.point_uuid);
            existing.rules_version.clone_from(&params.rules_version);
            existing.raw_object_name.clone_from(&params.raw_object_name);
            existing.raw_point_name.clone_from(&params.raw_point_name);
        } else {
            self.by_subscription.insert(key.clone(), SubscriptionActivity {
                key,
                subscription_id: params.subscription_id,
                destination_id: params.destination_id,
                destination_name: params.destination_name.clone(),
                destination_type: params.destination_type.clone(),
                protocol: params.protocol.clone(),
                endpoint_name: params.endpoint_name.clone(),
                source_endpoint_uuid: params.source_endpoint_uuid.clone(),
                device_uuid: params.device_uuid.clone(),
                device_display_name: params.device_display_name.clone(),
                last_metric: params.metric.clone(),
                last_value: params.value.clone(),
                last_unit: params.unit.clone(),
                last_quality: params.quality.clone(),
                last_quality_code: params.quality_code.clone(),
                last_raw_value: params.raw_value.clone(),
                last_raw_unit: params.raw_unit.clone(),
                last_source_timestamp: params.source_timestamp.clone(),
                last_dq_status: params.dq_status.clone(),
                last_dq_unit_confidence: params.dq_unit_confidence,
                last_dq_issue_codes: params.dq_issue_codes.clone(),
                point_count: params.point_count,
                total_batches: 1,
                last_publish_time: now.to_string(),
                normalized_name: params.normalized_name.clone(),
                point_identity_endpoint_name: params.point_identity_endpoint_name.clone(),
                provisional_point_id: params.provisional_point_id.clone(),
                point_uuid: params.point_uuid.clone(),
                rules_version: params.rules_version.clone(),
                raw_object_name: params.raw_object_name.clone(),
                raw_point_name: params.raw_point_name.clone(),
            });
        }

        let protocol_key = params.protocol.to_ascii_lowercase();
        let ls_key = format!("{}:{}:{}", protocol_key, params.endpoint_name, params.metric);
        if let Some(existing) = self.last_seen_by_point.get_mut(&ls_key) {
            existing.last_seen = now_ms;
        } else {
            self.last_seen_by_point.insert(ls_key, LastSeenEntry {
                protocol: protocol_key,
                device_name: params.endpoint_name.clone(),
                last_seen: now_ms,
            });
        }
    }

    fn record_impl(&mut self, params: RecordParams) {
        let (now, now_ms) = self.now();
        self.update_snapshot(&params, &now, now_ms);

        let event = ActivityEvent {
            id: self.next_event_id,
            timestamp: now,
            endpoint_name: params.endpoint_name.clone(),
            protocol: params.protocol.clone(),
            source_endpoint_uuid: params.source_endpoint_uuid.clone(),
            device_uuid: params.device_uuid.clone(),
            device_display_name: params.device_display_name.clone(),
            metric: params.metric.clone(),
            value: params.value.clone(),
            unit: params.unit.clone(),
            quality: params.quality.clone(),
            quality_code: params.quality_code.clone(),
            raw_value: params.raw_value.clone(),
            raw_unit: params.raw_unit.clone(),
            source_timestamp: params.source_timestamp.clone(),
            dq_status: params.dq_status.clone(),
            dq_unit_confidence: params.dq_unit_confidence,
            dq_issue_codes: params.dq_issue_codes.clone(),
            subscription_id: params.subscription_id,
            destination_id: params.destination_id,
            destination_name: params.destination_name.clone(),
            point_count: params.point_count,
            normalized_name: params.normalized_name.clone(),
            point_identity_endpoint_name: params.point_identity_endpoint_name.clone(),
            provisional_point_id: params.provisional_point_id.clone(),
            point_uuid: params.point_uuid.clone(),
            rules_version: params.rules_version.clone(),
            raw_object_name: params.raw_object_name.clone(),
            raw_point_name: params.raw_point_name.clone(),
        };
        self.next_event_id += 1;

        let protocol_key = params.protocol.to_ascii_lowercase();
        let point_key = format!("{}\0{}\0{}", protocol_key, params.endpoint_name, params.metric);
        self.latest_by_point.insert(point_key, (event.clone(), now_ms));
        self.points_revision += 1;

        self.record_history(&event, now_ms);

        let ring = self.events_by_protocol
            .entry(protocol_key.clone())
            .or_insert_with(|| EventRing::new(MAX_EVENTS_PER_PROTOCOL));
        ring.push(event);

        *self.total_points_by_protocol.entry(protocol_key).or_insert(0) += 1;
    }

    fn record_subscription_only_impl(&mut self, params: RecordParams) {
        let (now, now_ms) = self.now();
        self.update_snapshot(&params, &now, now_ms);
    }

    fn record_history(&mut self, event: &ActivityEvent, now_ms: u64) {
        let ep = self.display_endpoint_name(&event.endpoint_name);
        let resolved_ep = event.point_identity_endpoint_name.as_deref().unwrap_or(&ep);
        let resolved_metric = event.normalized_name.as_deref().unwrap_or(&event.metric);
        let key = serde_json::to_string(&(&event.protocol, resolved_ep, resolved_metric))
            .unwrap_or_default();

        if !self.history_by_point.contains_key(&key) {
            if self.history_by_point.len() >= MAX_HISTORY_POINTS {
                let mut aged: Vec<(String, u64)> = self.history_by_point.iter()
                    .map(|(k, ring)| (k.clone(), ring.last_ts()))
                    .collect();
                aged.sort_unstable_by_key(|(_, ts)| *ts);
                for (evict_key, _) in aged.iter().take(EVICTION_HEADROOM) {
                    self.history_by_point.remove(evict_key);
                }
            }
            let mut ring = HistoryRing::new();
            ring.push(PointHistorySample { ts: now_ms, value: event.value.clone() });
            self.history_by_point.insert(key, ring);
            return;
        }

        let ring = self.history_by_point.get_mut(&key).unwrap();
        if let Some(last) = ring.last() {
            if now_ms - last.ts < 1000 && values_equal_primitive(&last.value, &event.value) {
                return;
            }
        }
        ring.push(PointHistorySample { ts: now_ms, value: event.value.clone() });
        ring.prune(now_ms.saturating_sub(HISTORY_WINDOW_MS));
    }

    fn get_subscriptions_impl(&mut self) -> String {
        let mut subs: Vec<SubscriptionActivity> = self.by_subscription.values().cloned().collect();
        subs.sort_by(|a, b| b.last_publish_time.cmp(&a.last_publish_time));
        for sub in &mut subs {
            sub.endpoint_name = self.display_endpoint_name(&sub.endpoint_name);
        }
        serde_json::to_string(&subs).unwrap_or_else(|_| "[]".into())
    }

    fn get_recent_events_impl(&mut self, limit: u32, protocol: Option<String>) -> String {
        let limit = limit as usize;
        let mut merged = if let Some(ref proto) = protocol {
            let key = proto.to_ascii_lowercase();
            self.events_by_protocol.get(&key)
                .map(|ring| ring.tail(limit))
                .unwrap_or_default()
        } else {
            let mut all: Vec<ActivityEvent> = self.events_by_protocol.values()
                .flat_map(|ring| ring.to_vec())
                .collect();
            all.sort_by_key(|e| e.id);
            all
        };

        let start = if merged.len() > limit { merged.len() - limit } else { 0 };
        merged = merged[start..].to_vec();
        merged.reverse();

        for event in &mut merged {
            event.endpoint_name = self.display_endpoint_name(&event.endpoint_name);
        }
        serde_json::to_string(&merged).unwrap_or_else(|_| "[]".into())
    }

    fn get_latest_points_impl(&mut self) -> Vec<ActivityEvent> {
        let now = now_ms();
        if let Some(ref cache) = self.points_cache {
            if now < cache.expires_at {
                return cache.points.clone();
            }
        }

        let stale_before = now.saturating_sub(POINT_STALE_MS);
        let mut entries: Vec<(ActivityEvent, u64)> = Vec::new();
        self.latest_by_point.retain(|_, (_, ts)| *ts >= stale_before);
        for (event, ts) in self.latest_by_point.values() {
            entries.push((event.clone(), *ts));
        }
        entries.sort_by(|a, b| b.1.cmp(&a.1));

        let points: Vec<ActivityEvent> = entries.into_iter()
            .map(|(mut event, _)| {
                event.endpoint_name = self.display_endpoint_name(&event.endpoint_name);
                event
            })
            .collect();

        self.points_cache = Some(PointsCache {
            expires_at: now + POINT_SNAPSHOT_TTL_MS,
            points: points.clone(),
            revision: self.points_revision,
        });
        points
    }

    fn get_point_stats_impl(&mut self) -> PointStats {
        let now = now_ms();
        if let Some(ref cache) = self.stats_cache {
            if now < cache.expires_at {
                return cache.stats.clone();
            }
        }

        let stale_before = now.saturating_sub(POINT_STALE_MS);
        let recent_before = now.saturating_sub(RECENT_THRESHOLD_MS);
        let mut total: u32 = 0;
        let mut bad: u32 = 0;
        let mut bad_any: u32 = 0;
        let mut stale: u32 = 0;
        let mut recent_in5m: u32 = 0;

        self.latest_by_point.retain(|_, (_, ts)| *ts >= stale_before);
        for (event, ts) in self.latest_by_point.values() {
            total += 1;
            if event.bad_source_quality() {
                bad += 1;
            }
            if event.bad_any_quality() {
                bad_any += 1;
            }
            if *ts < recent_before {
                stale += 1;
            } else {
                recent_in5m += 1;
            }
        }

        let stats = PointStats {
            total,
            bad,
            bad_any,
            stale,
            recent_in5m,
            subscriptions: self.by_subscription.len() as u32,
            revision: self.points_revision,
        };
        self.stats_cache = Some(StatsCache {
            expires_at: now + STATS_SNAPSHOT_TTL_MS,
            stats: stats.clone(),
        });
        stats
    }

    fn get_latest_points_paginated_impl(&mut self, opts: PaginationOpts) -> String {
        let all = self.get_latest_points_impl();
        let revision = self.points_cache.as_ref()
            .map(|c| c.revision)
            .unwrap_or(self.points_revision);
        let now = now_ms();
        let mut filtered: Vec<ActivityEvent> = all;

        if let Some(ref proto) = opts.protocol {
            let p = proto.to_ascii_lowercase();
            filtered.retain(|e| e.protocol.to_ascii_lowercase() == p);
        }
        if let Some(ref uuid) = opts.source_uuid {
            filtered.retain(|e| {
                e.source_endpoint_uuid.as_deref() == Some(uuid.as_str())
                    || e.device_uuid.as_deref() == Some(uuid.as_str())
            });
        }
        if let Some(ref q) = opts.quality {
            let q_upper = q.to_ascii_uppercase();
            match q_upper.as_str() {
                "BAD" | "BAD_SOURCE" => filtered.retain(ActivityEvent::bad_source_quality),
                "BAD_DATA" => filtered.retain(ActivityEvent::bad_data_quality),
                "BAD_ANY" => filtered.retain(ActivityEvent::bad_any_quality),
                "DEGRADED_DATA" => filtered.retain(ActivityEvent::degraded_data_quality),
                "STALE" => {
                    let threshold = now.saturating_sub(RECENT_THRESHOLD_MS);
                    filtered.retain(|e| {
                        parse_iso_ms(&e.timestamp).map_or(false, |ts| ts < threshold)
                    });
                }
                "GOOD" => {
                    let threshold = now.saturating_sub(RECENT_THRESHOLD_MS);
                    filtered.retain(|e| {
                        if e.bad_any_quality() {
                            return false;
                        }
                        parse_iso_ms(&e.timestamp).map_or(true, |ts| ts >= threshold)
                    });
                }
                _ => {}
            }
        }
        if let Some(ref search) = opts.search {
            let q = search.to_ascii_lowercase();
            filtered.retain(|e| {
                e.endpoint_name.to_ascii_lowercase().contains(&q)
                    || e.metric.to_ascii_lowercase().contains(&q)
                    || e.normalized_name.as_ref().map_or(false, |n| n.to_ascii_lowercase().contains(&q))
                    || e.raw_point_name.as_ref().map_or(false, |n| n.to_ascii_lowercase().contains(&q))
                    || e.raw_object_name.as_ref().map_or(false, |n| n.to_ascii_lowercase().contains(&q))
                    || e.device_display_name.as_ref().map_or(false, |n| n.to_ascii_lowercase().contains(&q))
                    || e.destination_name.to_ascii_lowercase().contains(&q)
                    || e.point_uuid.as_ref().map_or(false, |n| n.to_ascii_lowercase().contains(&q))
            });
        }

        if let Some(ref sort_key) = opts.sort {
            let desc = opts.order.as_deref() == Some("desc");
            let mul: i32 = if desc { -1 } else { 1 };
            match sort_key.as_str() {
                "point" => filtered.sort_by(|a, b| {
                    let cmp = a.metric.cmp(&b.metric);
                    if mul < 0 { cmp.reverse() } else { cmp }
                }),
                "source" => filtered.sort_by(|a, b| {
                    let cmp = a.endpoint_name.cmp(&b.endpoint_name);
                    if mul < 0 { cmp.reverse() } else { cmp }
                }),
                "value" => filtered.sort_by(|a, b| {
                    let na = value_as_f64(&a.value);
                    let nb = value_as_f64(&b.value);
                    let cmp = match (na, nb) {
                        (Some(a), Some(b)) => a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal),
                        (None, None) => std::cmp::Ordering::Equal,
                        (None, Some(_)) => std::cmp::Ordering::Greater,
                        (Some(_), None) => std::cmp::Ordering::Less,
                    };
                    if mul < 0 { cmp.reverse() } else { cmp }
                }),
                _ => filtered.sort_by(|a, b| {
                    let ta = parse_iso_ms(&a.timestamp).unwrap_or(0);
                    let tb = parse_iso_ms(&b.timestamp).unwrap_or(0);
                    let cmp = tb.cmp(&ta);
                    if mul < 0 { cmp.reverse() } else { cmp }
                }),
            }
        }

        let total = filtered.len();
        let offset = opts.offset.unwrap_or(0);
        let limit = opts.limit.unwrap_or(total);
        let page: Vec<ActivityEvent> = filtered.into_iter().skip(offset).take(limit).collect();

        serde_json::to_string(&PaginatedResult { points: page, total, revision })
            .unwrap_or_else(|_| r#"{"points":[],"total":0,"revision":0}"#.into())
    }

    fn get_point_history_impl(&self, key: &str) -> String {
        let cutoff = now_ms().saturating_sub(HISTORY_WINDOW_MS);
        let samples = self.history_by_point.get(key)
            .map(|ring| ring.read(cutoff))
            .unwrap_or_default();
        serde_json::to_string(&samples).unwrap_or_else(|_| "[]".into())
    }

    fn get_overview_stats_impl(&mut self, window_ms: u64) -> OverviewStats {
        let now = now_ms();
        let cacheable = window_ms == 5 * 60 * 1000;
        if cacheable {
            if let Some(ref cache) = self.overview_cache {
                if now < cache.expires_at {
                    return cache.stats.clone();
                }
            }
        }

        let stale_ms: u64 = 60 * 60 * 1000;
        let mut active_points: u32 = 0;
        let mut active_device_keys = std::collections::HashSet::new();

        self.last_seen_by_point.retain(|_, entry| {
            now.saturating_sub(entry.last_seen) <= stale_ms
        });

        for entry in self.last_seen_by_point.values() {
            let age = now.saturating_sub(entry.last_seen);
            if age <= window_ms {
                active_points += 1;
                active_device_keys.insert(format!("{}:{}", entry.protocol, entry.device_name));
            }
        }

        let good_quality_pct = self.get_rolling_quality_pct(window_ms);
        let stats = OverviewStats {
            active_points,
            active_devices: active_device_keys.len() as u32,
            good_quality_pct,
        };

        if cacheable {
            self.overview_cache = Some(OverviewCache {
                expires_at: now + OVERVIEW_SNAPSHOT_TTL_MS,
                stats: stats.clone(),
            });
        }
        stats
    }

    fn get_rolling_quality_pct(&self, window_ms: u64) -> Option<f64> {
        let now = now_ms();
        let mut good: u64 = 0;
        let mut total: u64 = 0;
        for bucket in &self.quality_buckets {
            if bucket.bucket_start == 0 || now.saturating_sub(bucket.bucket_start) > window_ms {
                continue;
            }
            good += bucket.good;
            total += bucket.total;
        }
        if total > 0 {
            Some((good as f64 / total as f64) * 100.0)
        } else {
            None
        }
    }

    fn record_quality_sample_impl(&mut self, quality: Option<&str>) {
        self.processing_samples += 1;
        let now = now_ms();
        let bucket_start = (now / QUALITY_BUCKET_MS) * QUALITY_BUCKET_MS;
        let idx = ((now / QUALITY_BUCKET_MS) % QUALITY_BUCKET_COUNT as u64) as usize;
        let bucket = &mut self.quality_buckets[idx];
        if bucket.bucket_start != bucket_start {
            bucket.bucket_start = bucket_start;
            bucket.good = 0;
            bucket.total = 0;
        }
        bucket.total += 1;
        if quality == Some("GOOD") {
            bucket.good += 1;
        }
    }

    fn record_compression_impl(&mut self, topic: String, info: CompressionInput) {
        if info.is_baseline {
            return;
        }
        let saved_bytes = info.original_size as i64 - info.compressed_size as i64;
        let saved_percent = (info.ratio * 10.0).round() / 10.0;
        self.compression_by_topic.insert(topic.clone(), CompressionSnapshot {
            topic,
            method: info.method,
            original_size: info.original_size,
            compressed_size: info.compressed_size,
            saved_bytes,
            saved_percent,
            compression_ms: info.compression_ms,
            recorded_at: ms_to_iso(now_ms()),
        });
    }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn ms_to_iso(ms: u64) -> String {
    let total_secs = ms / 1000;
    let frac_ms = (ms % 1000) as u32;
    let hours = ((total_secs % 86400) / 3600) as u32;
    let minutes = ((total_secs % 3600) / 60) as u32;
    let seconds = (total_secs % 60) as u32;
    let mut days = (total_secs / 86400) as u32;
    let mut year = 1970u32;
    loop {
        let diy = if is_leap(year) { 366 } else { 365 };
        if days < diy {
            break;
        }
        days -= diy;
        year += 1;
    }
    let leap = usize::from(is_leap(year));
    static DIM: [[u32; 12]; 2] = [
        [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31],
        [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31],
    ];
    let mut month = 0u32;
    for m in 0..12 {
        if days < DIM[leap][m as usize] {
            month = m;
            break;
        }
        days -= DIM[leap][m as usize];
    }
    let day = days + 1;
    let month = month + 1;
    format!("{year:04}-{month:02}-{day:02}T{hours:02}:{minutes:02}:{seconds:02}.{frac_ms:03}Z")
}

fn is_leap(y: u32) -> bool {
    y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)
}

fn strip_pipe_suffix(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    if lower.len() >= 4 && lower.ends_with("pipe") {
        let prefix = &name[..name.len() - 4];
        if prefix.is_empty() {
            return name.to_string();
        }
        let last = prefix.as_bytes()[prefix.len() - 1];
        if last == b'-' || last == b'_' || last == b' ' || last == b'\t' {
            let trimmed = prefix.trim_end_matches(|c: char| c == '-' || c == '_' || c.is_ascii_whitespace());
            if trimmed.is_empty() {
                return name.to_string();
            }
            return trimmed.to_string();
        }
    }
    let trimmed = name.trim_end_matches(|c: char| c == '-' || c == '_' || c.is_ascii_whitespace());
    if trimmed.is_empty() { name.to_string() } else { trimmed.to_string() }
}

fn values_equal_primitive(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Number(a), Value::Number(b)) => a == b,
        (Value::String(a), Value::String(b)) => a == b,
        _ => false,
    }
}

fn value_as_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse::<f64>().ok(),
        _ => None,
    }
}

fn parse_iso_ms(iso: &str) -> Option<u64> {
    // Fast path for our own "YYYY-MM-DDTHH:MM:SS.mmmZ" format
    if iso.len() < 24 || !iso.ends_with('Z') {
        return None;
    }
    let b = iso.as_bytes();
    let year: u64 = fast_parse4(b, 0)?;
    let month: u64 = fast_parse2(b, 5)?;
    let day: u64 = fast_parse2(b, 8)?;
    let hour: u64 = fast_parse2(b, 11)?;
    let min: u64 = fast_parse2(b, 14)?;
    let sec: u64 = fast_parse2(b, 17)?;
    let ms: u64 = fast_parse3(b, 20)?;

    static CUM_DAYS: [u64; 12] = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
    if month < 1 || month > 12 {
        return None;
    }
    let mut days = (year - 1970) * 365 + ((year - 1969) / 4) - ((year - 1901) / 100) + ((year - 1601) / 400);
    days += CUM_DAYS[(month - 1) as usize] + (day - 1);
    if month > 2 && is_leap(year as u32) {
        days += 1;
    }
    Some(days * 86400_000 + hour * 3600_000 + min * 60_000 + sec * 1000 + ms)
}

fn fast_parse2(b: &[u8], off: usize) -> Option<u64> {
    let d1 = b.get(off)?.wrapping_sub(b'0') as u64;
    let d2 = b.get(off + 1)?.wrapping_sub(b'0') as u64;
    if d1 > 9 || d2 > 9 { return None; }
    Some(d1 * 10 + d2)
}

fn fast_parse3(b: &[u8], off: usize) -> Option<u64> {
    let d1 = b.get(off)?.wrapping_sub(b'0') as u64;
    let d2 = b.get(off + 1)?.wrapping_sub(b'0') as u64;
    let d3 = b.get(off + 2)?.wrapping_sub(b'0') as u64;
    if d1 > 9 || d2 > 9 || d3 > 9 { return None; }
    Some(d1 * 100 + d2 * 10 + d3)
}

fn fast_parse4(b: &[u8], off: usize) -> Option<u64> {
    let d1 = b.get(off)?.wrapping_sub(b'0') as u64;
    let d2 = b.get(off + 1)?.wrapping_sub(b'0') as u64;
    let d3 = b.get(off + 2)?.wrapping_sub(b'0') as u64;
    let d4 = b.get(off + 3)?.wrapping_sub(b'0') as u64;
    if d1 > 9 || d2 > 9 || d3 > 9 || d4 > 9 { return None; }
    Some(d1 * 1000 + d2 * 100 + d3 * 10 + d4)
}

// ── NAPI class ───────────────────────────────────────────────────────────────

#[napi]
pub struct ActivityMonitor {
    inner: Mutex<Inner>,
}

#[napi]
impl ActivityMonitor {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner::new()),
        }
    }

    #[napi]
    pub fn record(&self, params_json: String) -> Result<()> {
        let params: RecordParams = serde_json::from_str(&params_json)
            .map_err(|e| Error::from_reason(format!("record: {e}")))?;
        self.inner.lock().unwrap().record_impl(params);
        Ok(())
    }

    #[napi]
    pub fn record_subscription_only(&self, params_json: String) -> Result<()> {
        let params: RecordParams = serde_json::from_str(&params_json)
            .map_err(|e| Error::from_reason(format!("recordSubscriptionOnly: {e}")))?;
        self.inner.lock().unwrap().record_subscription_only_impl(params);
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
                inner.record_impl(entry.params);
            } else {
                inner.record_subscription_only_impl(entry.params);
            }
        }
        Ok(())
    }

    #[napi]
    pub fn record_quality_sample(&self, quality: Option<String>) {
        self.inner.lock().unwrap().record_quality_sample_impl(quality.as_deref());
    }

    #[napi]
    pub fn record_quality_batch(&self, total: u32, good: u32) {
        let mut inner = self.inner.lock().unwrap();
        inner.processing_samples += total as u64;
        let now = now_ms();
        let bucket_start = (now / QUALITY_BUCKET_MS) * QUALITY_BUCKET_MS;
        let idx = ((now / QUALITY_BUCKET_MS) % QUALITY_BUCKET_COUNT as u64) as usize;
        let bucket = &mut inner.quality_buckets[idx];
        if bucket.bucket_start != bucket_start {
            bucket.bucket_start = bucket_start;
            bucket.good = 0;
            bucket.total = 0;
        }
        bucket.total += total as u64;
        bucket.good += good as u64;
    }

    #[napi]
    pub fn record_compression(&self, topic: String, info_json: String) -> Result<()> {
        let info: CompressionInput = serde_json::from_str(&info_json)
            .map_err(|e| Error::from_reason(format!("recordCompression: {e}")))?;
        self.inner.lock().unwrap().record_compression_impl(topic, info);
        Ok(())
    }

    #[napi]
    pub fn set_flush_timestamp(&self, iso: String, ms: f64) {
        let mut inner = self.inner.lock().unwrap();
        inner.flush_now = Some(iso);
        inner.flush_now_ms = Some(ms as u64);
    }

    #[napi]
    pub fn clear_flush_timestamp(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.flush_now = None;
        inner.flush_now_ms = None;
    }

    #[napi]
    pub fn get_subscriptions(&self) -> String {
        self.inner.lock().unwrap().get_subscriptions_impl()
    }

    #[napi]
    pub fn get_recent_events(&self, limit: u32, protocol: Option<String>) -> String {
        self.inner.lock().unwrap().get_recent_events_impl(limit, protocol)
    }

    #[napi]
    pub fn get_latest_points(&self) -> String {
        serde_json::to_string(&self.inner.lock().unwrap().get_latest_points_impl())
            .unwrap_or_else(|_| "[]".into())
    }

    #[napi]
    pub fn get_latest_points_paginated(&self, opts_json: String) -> Result<String> {
        let opts: PaginationOpts = serde_json::from_str(&opts_json)
            .map_err(|e| Error::from_reason(format!("getLatestPointsPaginated: {e}")))?;
        Ok(self.inner.lock().unwrap().get_latest_points_paginated_impl(opts))
    }

    #[napi]
    pub fn get_points_revision(&self) -> u32 {
        self.inner.lock().unwrap().points_revision as u32
    }

    #[napi]
    pub fn get_point_stats(&self) -> String {
        serde_json::to_string(&self.inner.lock().unwrap().get_point_stats_impl())
            .unwrap_or_else(|_| r#"{"total":0,"bad":0,"badAny":0,"stale":0,"recentIn5m":0,"subscriptions":0,"revision":0}"#.into())
    }

    #[napi]
    pub fn get_point_history(&self, key: String) -> String {
        self.inner.lock().unwrap().get_point_history_impl(&key)
    }

    #[napi]
    pub fn get_throughput_counters(&self) -> String {
        let inner = self.inner.lock().unwrap();
        serde_json::to_string(&inner.total_points_by_protocol)
            .unwrap_or_else(|_| "{}".into())
    }

    #[napi]
    pub fn get_overview_stats(&self, window_ms: Option<u32>) -> String {
        let w = window_ms.unwrap_or(5 * 60 * 1000) as u64;
        serde_json::to_string(&self.inner.lock().unwrap().get_overview_stats_impl(w))
            .unwrap_or_else(|_| r#"{"activePoints":0,"activeDevices":0,"goodQualityPct":null}"#.into())
    }

    #[napi]
    pub fn get_compression(&self, topic: String) -> Option<String> {
        self.inner.lock().unwrap()
            .compression_by_topic.get(&topic)
            .and_then(|s| serde_json::to_string(s).ok())
    }

    #[napi]
    pub fn get_explorer_health(&self) -> String {
        let inner = self.inner.lock().unwrap();
        let health = ExplorerHealth {
            timestamp: now_ms(),
            processing_samples: inner.processing_samples,
            shed_frames: inner.shed_frames,
            shed_readings: inner.shed_readings,
            uptime_seconds: inner.started_at.elapsed().as_secs_f64(),
        };
        serde_json::to_string(&health).unwrap_or_else(|_| "{}".into())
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn record(inner: &mut Inner, metric: &str, quality: &str, dq_status: Option<&str>) {
        let params: RecordParams = serde_json::from_value(json!({
            "destinationId": 1,
            "destinationName": "destination",
            "destinationType": "mqtt",
            "protocol": "opcua",
            "endpointName": "source",
            "metric": metric,
            "value": 1,
            "quality": quality,
            "dqStatus": dq_status,
            "pointCount": 1
        })).unwrap();
        inner.record_impl(params);
    }

    fn filtered_metrics(inner: &mut Inner, quality: &str) -> Vec<String> {
        let opts: PaginationOpts = serde_json::from_value(json!({
            "quality": quality, "sort": "point", "order": "asc"
        })).unwrap();
        let result: Value = serde_json::from_str(&inner.get_latest_points_paginated_impl(opts)).unwrap();
        result["points"].as_array().unwrap().iter()
            .map(|point| point["metric"].as_str().unwrap().to_string())
            .collect()
    }

    #[test]
    fn quality_filters_and_stats_include_data_quality_without_double_counting() {
        let mut inner = Inner::new();
        record(&mut inner, "source_bad", "BAD", Some("good"));
        record(&mut inner, "data_bad", "GOOD", Some("Bad"));
        record(&mut inner, "both_bad", "BAD", Some("bad"));
        record(&mut inner, "degraded", "GOOD", Some("Degraded"));
        record(&mut inner, "unknown", "GOOD", None);

        let stats = inner.get_point_stats_impl();
        assert_eq!(stats.total, 5);
        assert_eq!(stats.bad, 2);
        assert_eq!(stats.bad_any, 3);
        assert_eq!(filtered_metrics(&mut inner, "BAD_ANY"), ["both_bad", "data_bad", "source_bad"]);
        assert_eq!(filtered_metrics(&mut inner, "BAD_SOURCE"), ["both_bad", "source_bad"]);
        assert_eq!(filtered_metrics(&mut inner, "BAD"), ["both_bad", "source_bad"]);
        assert_eq!(filtered_metrics(&mut inner, "BAD_DATA"), ["both_bad", "data_bad"]);
        assert_eq!(filtered_metrics(&mut inner, "DEGRADED_DATA"), ["degraded"]);
        assert_eq!(filtered_metrics(&mut inner, "GOOD"), ["degraded", "unknown"]);

        let opts: PaginationOpts = serde_json::from_value(json!({
            "quality": "BAD_ANY", "sort": "point", "order": "asc", "limit": 1, "offset": 1
        })).unwrap();
        let page: Value = serde_json::from_str(&inner.get_latest_points_paginated_impl(opts)).unwrap();
        assert_eq!(page["total"], 3);
        assert_eq!(page["points"].as_array().unwrap().len(), 1);
        assert_eq!(page["points"][0]["metric"], "data_bad");
    }
}
