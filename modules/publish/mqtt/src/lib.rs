use napi::bindgen_prelude::*;
use napi_derive::napi;
use parking_lot::RwLock;
use rumqttc::{AsyncClient, Event, Incoming, MqttOptions, QoS, Transport};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

// ── NAPI config objects ─────────────────────────────────────────────────────

#[napi(object)]
#[derive(Clone)]
pub struct MqttBrokerConfig {
    pub destination_id: u32,
    pub destination_name: String,
    pub host: String,
    pub port: u16,
    pub protocol: String,
    pub path: Option<String>,
    pub client_id: String,
    pub username: Option<String>,
    pub password: Option<String>,
    pub topic_template: String,
    pub ca: Option<String>,
    pub cert: Option<String>,
    pub key: Option<String>,
    pub reject_unauthorized: Option<bool>,
    pub max_inflight: Option<u16>,
    pub keep_alive_secs: Option<u16>,
}

#[napi(object)]
#[derive(Clone)]
pub struct SubscriptionConfig {
    pub subscription_id: u32,
    pub destination_id: u32,
    pub destination_topic: String,
    pub payload_format: String,
    pub filter_bad_quality: bool,
    pub compress: bool,
    pub compression_level: Option<i32>,
    pub max_readings_per_chunk: Option<u32>,
    pub max_packet_size_bytes: Option<u32>,
    pub qos: Option<u8>,
    pub source_filter_mode: Option<String>,
    pub include_sources: Option<Vec<String>>,
    pub include_devices: Option<Vec<String>>,
    pub exclude_devices: Option<Vec<String>>,
    pub include_metrics: Option<Vec<String>>,
    pub exclude_metrics: Option<Vec<String>>,
    pub min_interval_ms: Option<u32>,
    pub external_node_name: String,
    pub external_group_name: String,
    pub timestamp_ms: f64,
    pub protocol: Option<String>,
    pub msg_id: Option<String>,
    pub ml_schema: Option<String>,
    pub context_json: Option<String>,
    pub dataset_json: Option<String>,
}

// ── Result types ────────────────────────────────────────────────────────────

#[napi(object)]
pub struct SubscriptionPublishResult {
    pub subscription_id: u32,
    pub destination_id: u32,
    pub published_chunks: u32,
    pub failed_chunks: u32,
    pub readings_published: u32,
    pub bytes_published: f64,
    pub error: Option<String>,
}

#[napi(object)]
pub struct BatchPublishResult {
    pub subscriptions: Vec<SubscriptionPublishResult>,
    pub total_readings_input: u32,
    pub json_parse_ms: f64,
    pub total_ms: f64,
}

#[napi(object)]
pub struct ConnectionStatus {
    pub destination_id: u32,
    pub destination_name: String,
    pub connected: bool,
}

// ── Internal types ──────────────────────────────────────────────────────────

struct MqttConnection {
    client: AsyncClient,
    event_loop_handle: tokio::task::JoinHandle<()>,
    connected: Arc<AtomicBool>,
    config: MqttBrokerConfig,
}

struct EngineInner {
    connections: RwLock<HashMap<u32, MqttConnection>>,
    subscriptions: RwLock<Vec<SubscriptionConfig>>,
    total_published: AtomicU64,
    total_bytes: AtomicU64,
    total_failed: AtomicU64,
    // Per-subscription throttle state: subscription_id → { "sourceName\0metric" → last_allowed_at_ms }
    throttle_state: RwLock<HashMap<u32, HashMap<String, u64>>>,
}

// ── Main engine ─────────────────────────────────────────────────────────────

#[napi]
pub struct MqttPublishEngine {
    inner: Arc<EngineInner>,
}

#[napi]
impl MqttPublishEngine {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            inner: Arc::new(EngineInner {
                connections: RwLock::new(HashMap::new()),
                subscriptions: RwLock::new(Vec::new()),
                total_published: AtomicU64::new(0),
                total_bytes: AtomicU64::new(0),
                total_failed: AtomicU64::new(0),
                throttle_state: RwLock::new(HashMap::new()),
            }),
        }
    }

    #[napi]
    pub async fn add_connection(&self, config: MqttBrokerConfig) -> Result<()> {
        let dest_id = config.destination_id;

        let old_conn = {
            let mut conns = self.inner.connections.write();
            conns.remove(&dest_id)
        };
        if let Some(old) = old_conn {
            old.event_loop_handle.abort();
            let _ = old.client.disconnect().await;
        }

        let mut mqtt_opts = MqttOptions::new(
            &config.client_id,
            &config.host,
            config.port,
        );
        mqtt_opts.set_keep_alive(std::time::Duration::from_secs(
            config.keep_alive_secs.unwrap_or(60) as u64,
        ));
        mqtt_opts.set_inflight(config.max_inflight.unwrap_or(100));
        mqtt_opts.set_max_packet_size(1024 * 1024, 1024 * 1024);
        mqtt_opts.set_clean_session(true);

        if let Some(ref user) = config.username {
            mqtt_opts.set_credentials(user, config.password.as_deref().unwrap_or(""));
        }

        if config.protocol == "mqtts" || config.protocol == "wss" {
            let ca = config.ca.as_ref()
                .map(|s| s.replace("\\n", "\n").into_bytes())
                .unwrap_or_default();

            let client_auth = match (&config.cert, &config.key) {
                (Some(cert), Some(key)) => {
                    let cert_bytes = cert.replace("\\n", "\n").into_bytes();
                    let key_bytes = key.replace("\\n", "\n").into_bytes();
                    Some((cert_bytes, key_bytes))
                }
                _ => None,
            };

            if config.reject_unauthorized == Some(false) {
                eprintln!("[mqtt-publish] WARNING: reject_unauthorized=false not yet supported in Rust engine, using verified TLS");
            }

            mqtt_opts.set_transport(Transport::tls_with_config(
                rumqttc::TlsConfiguration::Simple {
                    ca,
                    alpn: None,
                    client_auth,
                },
            ));
        }

        let (client, mut event_loop) = AsyncClient::new(mqtt_opts, 1000);
        let connected = Arc::new(AtomicBool::new(false));
        let connected_clone = connected.clone();
        let name = config.destination_name.clone();

        let event_loop_handle = tokio::spawn(async move {
            let mut rapid_drop_count = 0u32;
            let mut connected_at: Option<Instant> = None;

            loop {
                match event_loop.poll().await {
                    Ok(Event::Incoming(Incoming::ConnAck(_))) => {
                        connected_clone.store(true, Ordering::Release);
                        connected_at = Some(Instant::now());
                        rapid_drop_count = 0;
                        eprintln!("[mqtt-publish] Connected to {name}");
                    }
                    Ok(Event::Incoming(Incoming::Disconnect)) => {
                        connected_clone.store(false, Ordering::Release);
                        if let Some(at) = connected_at {
                            if at.elapsed().as_millis() < 3000 {
                                rapid_drop_count += 1;
                                if rapid_drop_count >= 3 {
                                    eprintln!("[mqtt-publish] {name}: rapid disconnect cycle detected (clientId collision?)");
                                }
                            }
                        }
                        connected_at = None;
                    }
                    Err(e) => {
                        connected_clone.store(false, Ordering::Release);
                        connected_at = None;
                        eprintln!("[mqtt-publish] {name} event loop error: {e}");
                        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                    }
                    _ => {}
                }
            }
        });

        let conn = MqttConnection {
            client,
            event_loop_handle,
            connected,
            config,
        };

        self.inner.connections.write().insert(dest_id, conn);
        Ok(())
    }

    #[napi]
    pub async fn remove_connection(&self, destination_id: u32) -> Result<()> {
        let old = {
            let mut conns = self.inner.connections.write();
            conns.remove(&destination_id)
        };
        if let Some(old) = old {
            old.event_loop_handle.abort();
            let _ = old.client.disconnect().await;
        }
        Ok(())
    }

    #[napi]
    pub fn load_subscriptions(&self, subscriptions: Vec<SubscriptionConfig>) {
        *self.inner.subscriptions.write() = subscriptions;
    }

    #[napi]
    pub fn get_connection_statuses(&self) -> Vec<ConnectionStatus> {
        let conns = self.inner.connections.read();
        conns.values().map(|c| ConnectionStatus {
            destination_id: c.config.destination_id,
            destination_name: c.config.destination_name.clone(),
            connected: c.connected.load(Ordering::Acquire),
        }).collect()
    }

    #[napi]
    pub fn get_stats(&self) -> String {
        format!(
            "published={} bytes={} failed={}",
            self.inner.total_published.load(Ordering::Relaxed),
            self.inner.total_bytes.load(Ordering::Relaxed),
            self.inner.total_failed.load(Ordering::Relaxed),
        )
    }

    /// Hot path: parse messages once, route through all subscriptions, format, publish.
    /// When `subscriptions` is provided, uses those directly (caller-managed routing).
    /// When omitted, falls back to the engine's internal subscription list (legacy path).
    #[napi]
    pub async fn process_and_publish(
        &self,
        messages_json: Buffer,
        endpoint_name: String,
        subscriptions: Option<Vec<SubscriptionConfig>>,
    ) -> Result<BatchPublishResult> {
        let total_start = Instant::now();

        let parse_start = Instant::now();
        let messages: Value = serde_json::from_slice(&messages_json)
            .map_err(|e| Error::from_reason(format!("JSON parse: {e}")))?;
        let json_parse_ms = parse_start.elapsed().as_secs_f64() * 1000.0;

        let flat = publish_core::flatten_messages(&messages);
        let total_readings_input = flat.len() as u32;

        let owned_subs;
        let subscriptions = match subscriptions {
            Some(s) => { owned_subs = s; &owned_subs }
            None => {
                owned_subs = self.inner.subscriptions.read().clone();
                &owned_subs
            }
        };
        let mut results: Vec<SubscriptionPublishResult> = Vec::with_capacity(subscriptions.len());

        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;

        for sub in subscriptions {
            let mut result = SubscriptionPublishResult {
                subscription_id: sub.subscription_id,
                destination_id: sub.destination_id,
                published_chunks: 0,
                failed_chunks: 0,
                readings_published: 0,
                bytes_published: 0.0,
                error: None,
            };

            let (client, topic_template, client_id, is_connected) = {
                let conns = self.inner.connections.read();
                match conns.get(&sub.destination_id) {
                    Some(c) => (
                        c.client.clone(),
                        c.config.topic_template.clone(),
                        c.config.client_id.clone(),
                        c.connected.load(Ordering::Acquire),
                    ),
                    None => {
                        result.error = Some(format!("No connection for destination {}", sub.destination_id));
                        results.push(result);
                        continue;
                    }
                }
            };

            if !is_connected {
                result.error = Some("Destination offline".into());
                results.push(result);
                continue;
            }

            let filtered = filter_messages(&messages, sub, &endpoint_name);
            if filtered.as_array().map_or(true, |a| a.is_empty()) {
                results.push(result);
                continue;
            }

            // Apply publish interval throttle
            let throttled = if sub.min_interval_ms.unwrap_or(0) > 0 {
                self.apply_throttle(&filtered, sub, &endpoint_name, now_ms)
            } else {
                filtered
            };
            if throttled.as_array().map_or(true, |a| a.is_empty()) {
                results.push(result);
                continue;
            }

            let context: Option<Value> = sub.context_json.as_ref()
                .and_then(|s| serde_json::from_str(s).ok());
            let dataset: Option<publish_core::DatasetConfig> = sub.dataset_json.as_ref()
                .and_then(|s| serde_json::from_str::<DatasetJson>(s).ok())
                .map(|d| d.into());

            let batch_config = publish_core::BatchConfig {
                payload_format: sub.payload_format.clone(),
                max_readings_per_chunk: sub.max_readings_per_chunk.unwrap_or(1000),
                max_packet_size_bytes: sub.max_packet_size_bytes,
                filter_bad_quality: sub.filter_bad_quality,
                compress: sub.compress,
                compression_level: sub.compression_level,
                external_node_name: sub.external_node_name.clone(),
                external_group_name: sub.external_group_name.clone(),
                timestamp_ms: sub.timestamp_ms,
                timestamp_iso: Some(ms_to_iso8601(sub.timestamp_ms)),
                protocol: sub.protocol.clone(),
                msg_id: sub.msg_id.clone(),
                ml_schema: sub.ml_schema.clone(),
                context,
                dataset,
            };

            let batch_result = match publish_core::process_batch_impl(throttled, &batch_config) {
                Ok(r) => r,
                Err(e) => {
                    result.error = Some(e.to_string());
                    results.push(result);
                    continue;
                }
            };

            let qos = match sub.qos.unwrap_or(1) {
                0 => QoS::AtMostOnce,
                2 => QoS::ExactlyOnce,
                _ => QoS::AtLeastOnce,
            };

            // Use destination_topic directly when provided (JS resolves it),
            // fall back to topic template only when empty.
            let topic = if !sub.destination_topic.is_empty() {
                sub.destination_topic.clone()
            } else {
                apply_topic_template(
                    &topic_template,
                    &client_id,
                    &endpoint_name,
                    &sub.destination_topic,
                )
            };

            for chunk in &batch_result.chunks {
                let payload_bytes = if let Some(ref compressed) = chunk.compressed {
                    compressed.as_slice()
                } else if let Some(ref json) = chunk.json_string {
                    json.as_bytes()
                } else {
                    continue;
                };

                let payload_len = payload_bytes.len();

                match client.publish(&topic, qos, false, payload_bytes.to_vec()).await {
                    Ok(_) => {
                        result.published_chunks += 1;
                        result.readings_published += chunk.readings_in_chunk;
                        result.bytes_published += payload_len as f64;
                        self.inner.total_published.fetch_add(1, Ordering::Relaxed);
                        self.inner.total_bytes.fetch_add(payload_len as u64, Ordering::Relaxed);
                    }
                    Err(e) => {
                        result.failed_chunks += 1;
                        self.inner.total_failed.fetch_add(1, Ordering::Relaxed);
                        if result.error.is_none() {
                            result.error = Some(e.to_string());
                        }
                    }
                }
            }

            results.push(result);
        }

        let total_ms = total_start.elapsed().as_secs_f64() * 1000.0;

        Ok(BatchPublishResult {
            subscriptions: results,
            total_readings_input,
            json_parse_ms,
            total_ms,
        })
    }

    /// Publish a pre-formatted payload (for buffer replay).
    #[napi]
    pub async fn publish_raw(
        &self,
        destination_id: u32,
        topic: String,
        payload: Buffer,
        qos: Option<u8>,
    ) -> Result<()> {
        let client = {
            let conns = self.inner.connections.read();
            conns.get(&destination_id)
                .map(|c| c.client.clone())
                .ok_or_else(|| Error::from_reason(format!("No connection for destination {destination_id}")))?
        };

        let q = match qos.unwrap_or(1) {
            0 => QoS::AtMostOnce,
            2 => QoS::ExactlyOnce,
            _ => QoS::AtLeastOnce,
        };

        client.publish(topic, q, false, payload.to_vec()).await
            .map_err(|e| Error::from_reason(format!("MQTT publish failed: {e}")))
    }

    #[napi]
    pub async fn shutdown(&self) -> Result<()> {
        let drained: Vec<MqttConnection> = {
            let mut conns = self.inner.connections.write();
            conns.drain().map(|(_, c)| c).collect()
        };
        for conn in drained {
            conn.event_loop_handle.abort();
            let _ = conn.client.disconnect().await;
        }
        Ok(())
    }
}

impl MqttPublishEngine {
    fn apply_throttle(&self, messages: &Value, sub: &SubscriptionConfig, endpoint_name: &str, now_ms: u64) -> Value {
        let min_interval = sub.min_interval_ms.unwrap_or(0) as u64;
        if min_interval == 0 {
            return messages.clone();
        }

        let arr = match messages.as_array() {
            Some(a) => a,
            None => return Value::Array(vec![]),
        };

        let mut throttle = self.inner.throttle_state.write();
        let sub_state = throttle.entry(sub.subscription_id).or_default();

        let mut result = Vec::with_capacity(arr.len());

        for msg in arr {
            let source_name = msg.get("deviceName")
                .or_else(|| msg.get("sourceName"))
                .and_then(Value::as_str)
                .unwrap_or(endpoint_name);

            if let Some(readings) = msg.get("readings").and_then(Value::as_array) {
                let filtered_readings: Vec<Value> = readings.iter()
                    .filter(|r| {
                        let metric = r.get("metric")
                            .or_else(|| r.get("name"))
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let key = format!("{}\0{}", source_name, metric);
                        let last = sub_state.get(&key).copied().unwrap_or(0);
                        if now_ms.saturating_sub(last) < min_interval {
                            return false;
                        }
                        sub_state.insert(key, now_ms);
                        true
                    })
                    .cloned()
                    .collect();

                if !filtered_readings.is_empty() {
                    let mut clone = msg.clone();
                    if let Some(obj) = clone.as_object_mut() {
                        obj.insert("readings".into(), Value::Array(filtered_readings));
                    }
                    result.push(clone);
                }
            } else {
                let metric = msg.get("metric")
                    .or_else(|| msg.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let key = format!("{}\0{}", source_name, metric);
                let last = sub_state.get(&key).copied().unwrap_or(0);
                if now_ms.saturating_sub(last) >= min_interval {
                    sub_state.insert(key, now_ms);
                    result.push(msg.clone());
                }
            }
        }

        Value::Array(result)
    }
}

// ── Message filtering ───────────────────────────────────────────────────────

fn filter_messages(messages: &Value, sub: &SubscriptionConfig, _endpoint_name: &str) -> Value {
    let arr = match messages.as_array() {
        Some(a) => a,
        None => return Value::Array(vec![]),
    };

    let has_source_filter = sub.source_filter_mode.as_deref() == Some("specific")
        && sub.include_sources.as_ref().is_some_and(|s| !s.is_empty());
    let has_device_filter = sub.include_devices.as_ref().is_some_and(|d| !d.is_empty())
        || sub.exclude_devices.as_ref().is_some_and(|d| !d.is_empty());
    let has_metric_filter = sub.include_metrics.as_ref().is_some_and(|m| !m.is_empty())
        || sub.exclude_metrics.as_ref().is_some_and(|m| !m.is_empty());

    if !has_source_filter && !has_device_filter && !has_metric_filter {
        return messages.clone();
    }

    let include_sources = sub.include_sources.as_deref().unwrap_or(&[]);

    let include_devices = sub.include_devices.as_deref().unwrap_or(&[]);
    let exclude_devices = sub.exclude_devices.as_deref().unwrap_or(&[]);
    let include_metrics = sub.include_metrics.as_deref().unwrap_or(&[]);
    let exclude_metrics = sub.exclude_metrics.as_deref().unwrap_or(&[]);

    let mut result = Vec::with_capacity(arr.len());

    for msg in arr {
        let device_name = msg.get("deviceName")
            .or_else(|| msg.get("sourceName"))
            .and_then(Value::as_str)
            .unwrap_or("");

        if has_source_filter && !include_sources.iter().any(|s| s == device_name) {
            continue;
        }

        if !include_devices.is_empty() && !include_devices.iter().any(|d| d == device_name) {
            continue;
        }
        if !exclude_devices.is_empty() && exclude_devices.iter().any(|d| d == device_name) {
            continue;
        }

        if has_metric_filter {
            if let Some(readings) = msg.get("readings").and_then(Value::as_array) {
                let filtered_readings: Vec<Value> = readings.iter()
                    .filter(|r| {
                        let metric = r.get("metric")
                            .or_else(|| r.get("name"))
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        if !include_metrics.is_empty() && !include_metrics.iter().any(|m| m == metric) {
                            return false;
                        }
                        if !exclude_metrics.is_empty() && exclude_metrics.iter().any(|m| m == metric) {
                            return false;
                        }
                        true
                    })
                    .cloned()
                    .collect();

                if !filtered_readings.is_empty() {
                    let mut clone = msg.clone();
                    if let Some(obj) = clone.as_object_mut() {
                        obj.insert("readings".into(), Value::Array(filtered_readings));
                    }
                    result.push(clone);
                }
            } else {
                let metric = msg.get("metric")
                    .or_else(|| msg.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if !include_metrics.is_empty() && !include_metrics.iter().any(|m| m == metric) {
                    continue;
                }
                if !exclude_metrics.is_empty() && exclude_metrics.iter().any(|m| m == metric) {
                    continue;
                }
                result.push(msg.clone());
            }
        } else {
            result.push(msg.clone());
        }
    }

    Value::Array(result)
}

// ── Topic template ──────────────────────────────────────────────────────────

fn apply_topic_template(
    template: &str,
    client_id: &str,
    endpoint: &str,
    topic: &str,
) -> String {
    template
        .replace("{deviceId}", client_id)
        .replace("{endpoint}", endpoint)
        .replace("{topic}", topic)
        .replace("{assetPath}", "")
}

// ── Helpers ─────────────────────────────────────────────────────────────────

fn ms_to_iso8601(timestamp_ms: f64) -> String {
    const DAYS_IN_MONTH: [[u32; 12]; 2] = [
        [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31],
        [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31],
    ];

    let total_ms = timestamp_ms as u64;
    let total_secs = total_ms / 1000;
    let ms = (total_ms % 1000) as u32;

    let hours = ((total_secs % 86400) / 3600) as u32;
    let minutes = ((total_secs % 3600) / 60) as u32;
    let seconds = (total_secs % 60) as u32;
    let mut days = (total_secs / 86400) as u32;

    let mut year = 1970u32;
    loop {
        let days_in_year = if is_leap(year) { 366 } else { 365 };
        if days < days_in_year {
            break;
        }
        days -= days_in_year;
        year += 1;
    }

    let leap = usize::from(is_leap(year));
    let mut month = 0u32;
    for m in 0..12 {
        if days < DAYS_IN_MONTH[leap][m as usize] {
            month = m;
            break;
        }
        days -= DAYS_IN_MONTH[leap][m as usize];
    }
    let day = days + 1;
    let month = month + 1;

    format!("{year:04}-{month:02}-{day:02}T{hours:02}:{minutes:02}:{seconds:02}.{ms:03}Z")
}

fn is_leap(y: u32) -> bool {
    y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)
}

#[derive(serde::Deserialize)]
struct DatasetJson {
    id: String,
    name: String,
    #[serde(rename = "windowSecs")]
    window_secs: Option<f64>,
    #[serde(rename = "missingValues")]
    missing_values: Option<String>,
    normalization: Option<String>,
    #[serde(rename = "excludeBadQuality")]
    exclude_bad_quality: Option<bool>,
    #[serde(rename = "removeOutliers")]
    remove_outliers: Option<bool>,
    #[serde(rename = "outlierMethod")]
    outlier_method: Option<String>,
    #[serde(rename = "outputFormat")]
    output_format: Option<String>,
}

impl From<DatasetJson> for publish_core::DatasetConfig {
    fn from(d: DatasetJson) -> Self {
        Self {
            id: d.id,
            name: d.name,
            window_secs: d.window_secs,
            missing_values: d.missing_values,
            normalization: d.normalization,
            exclude_bad_quality: d.exclude_bad_quality,
            remove_outliers: d.remove_outliers,
            outlier_method: d.outlier_method,
            output_format: d.output_format,
        }
    }
}
