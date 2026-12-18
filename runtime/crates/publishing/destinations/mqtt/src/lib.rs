use napi::bindgen_prelude::*;
use napi_derive::napi;
use parking_lot::RwLock;
use rumqttc::{AsyncClient, Event, Incoming, MqttOptions, QoS, Transport};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[napi::module_init]
fn init() {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .thread_name("iot-mqtt-rt")
        .enable_all()
        .build()
        .expect("Failed to create iot-mqtt tokio runtime");
    create_custom_tokio_runtime(rt);
}

const PUBLISH_TIMEOUT: Duration = Duration::from_secs(30);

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
    pub destination_name: Option<String>,
    pub destination_type: Option<String>,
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
    pub activity_records_json: Option<String>,
    pub filter_ms: f64,
    pub format_ms: f64,
    pub publish_ms: f64,
    pub activity_ms: f64,
    pub readings_filtered: u32,
}

#[napi(object)]
pub struct BatchPublishResult {
    pub subscriptions: Vec<SubscriptionPublishResult>,
    pub total_readings_input: u32,
    pub quality_good_count: u32,
    pub quality_total_count: u32,
    pub json_parse_ms: f64,
    pub flatten_ms: f64,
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
        endpoint_protocol: Option<String>,
    ) -> Result<BatchPublishResult> {
        let total_start = Instant::now();

        let parse_start = Instant::now();
        let messages: Value = serde_json::from_slice(&messages_json)
            .map_err(|e| Error::from_reason(format!("JSON parse: {e}")))?;
        let json_parse_ms = parse_start.elapsed().as_secs_f64() * 1000.0;

        let flatten_start = Instant::now();
        let flat = publish_core::flatten_messages(&messages);
        let total_readings_input = flat.len() as u32;

        let mut quality_good_count: u32 = 0;
        let quality_total_count = flat.len() as u32;
        for reading in &flat {
            if reading.get("quality").and_then(Value::as_str) == Some("GOOD") {
                quality_good_count += 1;
            }
        }
        let flatten_ms = flatten_start.elapsed().as_secs_f64() * 1000.0;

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

        let proto = endpoint_protocol.as_deref().unwrap_or("");
        let mut event_recorded_points: HashSet<String> = HashSet::new();

        // Pre-group readings by source name so each subscription does O(1) lookups
        // instead of re-scanning all readings. Each entry: (source_name, readings_vec).
        // Also track sourceEndpointName for each source key — the Rust filter must
        // match it the same way the JS filterMessagesForSourceRoute checks rawName.
        let mut source_endpoint_map: HashMap<String, String> = HashMap::new();
        let source_index: HashMap<String, Vec<&Value>> = {
            let mut idx: HashMap<String, Vec<&Value>> = HashMap::new();
            if let Some(arr) = messages.as_array() {
                for msg in arr {
                    let msg_sen = msg.get("sourceEndpointName").and_then(Value::as_str);
                    if let Some(readings) = msg.get("readings").and_then(Value::as_array) {
                        for reading in readings {
                            let src = read_device_name(reading)
                                .unwrap_or(&endpoint_name)
                                .to_string();
                            if !source_endpoint_map.contains_key(&src) {
                                if let Some(sen) = reading.get("sourceEndpointName").and_then(Value::as_str).or(msg_sen) {
                                    source_endpoint_map.insert(src.clone(), sen.to_string());
                                }
                            }
                            idx.entry(src).or_default().push(reading);
                        }
                    } else {
                        let src = read_device_name(msg)
                            .unwrap_or(&endpoint_name)
                            .to_string();
                        if !source_endpoint_map.contains_key(&src) {
                            if let Some(sen) = msg_sen {
                                source_endpoint_map.insert(src.clone(), sen.to_string());
                            }
                        }
                        idx.entry(src).or_default().push(msg);
                    }
                }
            }
            idx
        };
        let all_source_names: Vec<&String> = source_index.keys().collect();

        for sub in subscriptions {
            let mut result = SubscriptionPublishResult {
                subscription_id: sub.subscription_id,
                destination_id: sub.destination_id,
                published_chunks: 0,
                failed_chunks: 0,
                readings_published: 0,
                bytes_published: 0.0,
                error: None,
                activity_records_json: None,
                filter_ms: 0.0,
                format_ms: 0.0,
                publish_ms: 0.0,
                activity_ms: 0.0,
                readings_filtered: 0,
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

            let filter_start = Instant::now();
            let filtered_readings = filter_indexed(&source_index, &all_source_names, sub, &endpoint_name, &source_endpoint_map);
            if filtered_readings.is_empty() {
                results.push(result);
                continue;
            }

            // Wrap flat readings into message structure for throttle/format compatibility
            let filtered = Value::Array(vec![{
                let mut msg = serde_json::Map::new();
                msg.insert("readings".into(), Value::Array(filtered_readings));
                Value::Object(msg)
            }]);

            // Apply publish interval throttle
            let throttled = if sub.min_interval_ms.unwrap_or(0) > 0 {
                self.apply_throttle(&filtered, sub, &endpoint_name, now_ms)
            } else {
                filtered
            };
            result.filter_ms = filter_start.elapsed().as_secs_f64() * 1000.0;
            if throttled.as_array().map_or(true, |a| a.is_empty()) {
                results.push(result);
                continue;
            }
            result.readings_filtered = publish_core::flatten_messages(&throttled).len() as u32;

            // Build activity records from filtered+throttled readings
            let activity_start = Instant::now();
            if sub.destination_name.is_some() {
                let activity_flat = publish_core::flatten_messages(&throttled);
                let point_count = activity_flat.len() as u32;
                if point_count > 0 {
                    let dest_name = sub.destination_name.as_deref().unwrap_or("");
                    let dest_type = sub.destination_type.as_deref().unwrap_or("");
                    let mut by_point: Vec<ActivityEntry> = Vec::new();
                    let mut seen_in_sub: HashSet<String> = HashSet::new();

                    for reading in &activity_flat {
                        let source_name = reading.get("sourceEndpointName")
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .or_else(|| read_device_name(reading))
                            .unwrap_or(&endpoint_name);
                        let metric = read_metric(reading);
                        let dedup_key = format!("{}\0{}", source_name, metric);
                        if !seen_in_sub.insert(dedup_key.clone()) {
                            continue;
                        }
                        let event_key = format!("{}\0{}", proto, dedup_key);
                        let full = event_recorded_points.insert(event_key);

                        by_point.push(ActivityEntry {
                            subscription_id: Some(sub.subscription_id),
                            destination_id: sub.destination_id,
                            destination_name: dest_name.to_string(),
                            destination_type: dest_type.to_string(),
                            protocol: proto.to_string(),
                            endpoint_name: source_name.to_string(),
                            source_endpoint_uuid: reading.get("endpoint_uuid").and_then(Value::as_str).map(String::from),
                            device_uuid: reading.get("device_uuid").and_then(Value::as_str).map(String::from),
                            device_display_name: reading.get("deviceDisplayName").and_then(Value::as_str).map(String::from),
                            point_uuid: reading.get("pointUuid").and_then(Value::as_str).map(String::from),
                            metric,
                            value: reading.get("value").cloned()
                                .or_else(|| reading.get("rawValue").cloned())
                                .unwrap_or(Value::Null),
                            unit: reading.get("unit").and_then(Value::as_str).map(String::from),
                            quality: reading.get("quality").and_then(Value::as_str).map(String::from),
                            point_count,
                            normalized_name: reading.get("pointIdentity")
                                .and_then(|pi| pi.get("normalizedName"))
                                .and_then(Value::as_str).map(String::from),
                            point_identity_endpoint_name: reading.get("pointIdentity")
                                .and_then(|pi| pi.get("endpointName"))
                                .and_then(Value::as_str).map(String::from),
                            provisional_point_id: reading.get("pointIdentity")
                                .and_then(|pi| pi.get("provisionalPointId"))
                                .and_then(Value::as_str).map(String::from),
                            rules_version: reading.get("pointIdentity")
                                .and_then(|pi| pi.get("rulesVersion"))
                                .and_then(Value::as_str).map(String::from),
                            raw_object_name: reading.get("rawObjectName").and_then(Value::as_str).map(String::from),
                            raw_point_name: reading.get("rawPointName").and_then(Value::as_str).map(String::from),
                            source_timestamp: reading.get("timestamp").and_then(Value::as_str).map(String::from),
                            quality_code: reading.get("qualityCode").and_then(Value::as_str).map(String::from),
                            raw_value: reading.get("unitValue")
                                .and_then(|uv| if uv.get("converted")?.as_bool() == Some(true) { uv.get("rawValue").cloned() } else { None }),
                            raw_unit: reading.get("unitValue")
                                .and_then(|uv| if uv.get("converted")?.as_bool() == Some(true) { uv.get("rawUnit").and_then(Value::as_str).map(|s| s.to_string()) } else { None }),
                            dq_status: reading.get("dataQuality")
                                .and_then(|dq| dq.get("status")).and_then(Value::as_str).map(String::from),
                            dq_unit_confidence: reading.get("dataQuality")
                                .and_then(|dq| dq.get("checks")).and_then(|c| c.get("unit"))
                                .and_then(|u| u.get("confidence")).and_then(Value::as_f64),
                            dq_issue_codes: read_dq_issue_codes(reading),
                            full,
                        });
                    }
                    if !by_point.is_empty() {
                        result.activity_records_json = serde_json::to_string(&by_point).ok();
                    }
                }
            }
            result.activity_ms = activity_start.elapsed().as_secs_f64() * 1000.0;

            let format_start = Instant::now();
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
            result.format_ms = format_start.elapsed().as_secs_f64() * 1000.0;

            let publish_start = Instant::now();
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

                match tokio::time::timeout(
                    PUBLISH_TIMEOUT,
                    client.publish(&topic, qos, false, payload_bytes.to_vec()),
                ).await {
                    Ok(Ok(_)) => {
                        result.published_chunks += 1;
                        result.readings_published += chunk.readings_in_chunk;
                        result.bytes_published += payload_len as f64;
                        self.inner.total_published.fetch_add(1, Ordering::Relaxed);
                        self.inner.total_bytes.fetch_add(payload_len as u64, Ordering::Relaxed);
                    }
                    Ok(Err(e)) => {
                        result.failed_chunks += 1;
                        self.inner.total_failed.fetch_add(1, Ordering::Relaxed);
                        if result.error.is_none() {
                            result.error = Some(e.to_string());
                        }
                    }
                    Err(_) => {
                        eprintln!(
                            "[RustMqttEngine] Publish timeout after {}s — broker stall detected (dest={}, topic={}, chunk={}B)",
                            PUBLISH_TIMEOUT.as_secs(), sub.destination_id, topic, payload_len,
                        );
                        result.failed_chunks += 1;
                        self.inner.total_failed.fetch_add(1, Ordering::Relaxed);
                        if result.error.is_none() {
                            result.error = Some(format!(
                                "Publish timed out after {}s", PUBLISH_TIMEOUT.as_secs()
                            ));
                        }
                        break;
                    }
                }
            }
            result.publish_ms = publish_start.elapsed().as_secs_f64() * 1000.0;

            results.push(result);
        }

        let total_ms = total_start.elapsed().as_secs_f64() * 1000.0;

        Ok(BatchPublishResult {
            subscriptions: results,
            total_readings_input,
            quality_good_count,
            quality_total_count,
            json_parse_ms,
            flatten_ms,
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

        match tokio::time::timeout(
            PUBLISH_TIMEOUT,
            client.publish(&topic, q, false, payload.to_vec()),
        ).await {
            Ok(Ok(_)) => Ok(()),
            Ok(Err(e)) => Err(Error::from_reason(format!("MQTT publish failed: {e}"))),
            Err(_) => {
                eprintln!(
                    "[RustMqttEngine] publishRaw timeout after {}s — broker stall detected (dest={})",
                    PUBLISH_TIMEOUT.as_secs(), destination_id,
                );
                Err(Error::from_reason(format!(
                    "Publish timed out after {}s", PUBLISH_TIMEOUT.as_secs()
                )))
            }
        }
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

/// O(matching_sources) filter using the pre-built source index.
/// Returns flat readings (cloned Values) that match the subscription's
/// source/device/metric filters. No per-reading field extraction — source
/// names were resolved once during index construction.
fn filter_indexed(
    source_index: &HashMap<String, Vec<&Value>>,
    all_sources: &[&String],
    sub: &SubscriptionConfig,
    endpoint_name: &str,
    source_endpoint_map: &HashMap<String, String>,
) -> Vec<Value> {
    let include_devices = sub.include_devices.as_deref().unwrap_or(&[]);
    let exclude_devices = sub.exclude_devices.as_deref().unwrap_or(&[]);
    let include_sources = sub.include_sources.as_deref().unwrap_or(&[]);
    let include_metrics = sub.include_metrics.as_deref().unwrap_or(&[]);
    let exclude_metrics = sub.exclude_metrics.as_deref().unwrap_or(&[]);

    let has_source_filter = sub.source_filter_mode.as_deref() == Some("specific")
        && !include_sources.is_empty();
    let has_device_filter = !include_devices.is_empty() || !exclude_devices.is_empty();
    let has_metric_filter = !include_metrics.is_empty() || !exclude_metrics.is_empty();

    // Collect which source keys pass the source/device filter.
    // Also check sourceEndpointName (the broader endpoint identity) so that
    // subscriptions filtering by endpoint name match readings whose deviceName
    // includes a per-device suffix (e.g. "host:1884-uuid" vs filter "host:1884").
    let matching_sources: Vec<&String> = if !has_source_filter && !has_device_filter {
        all_sources.to_vec()
    } else {
        all_sources.iter()
            .filter(|src| {
                let s: &str = src;
                let sen = source_endpoint_map.get(src.as_str()).map(|v| v.as_str());
                if has_source_filter
                    && !include_sources.iter().any(|is| is == s || is == endpoint_name
                        || sen.map_or(false, |n| is == n))
                {
                    return false;
                }
                if !include_devices.is_empty()
                    && !include_devices.iter().any(|d| d == s || d == endpoint_name
                        || sen.map_or(false, |n| d == n))
                {
                    return false;
                }
                if !exclude_devices.is_empty()
                    && (exclude_devices.iter().any(|d| d == s)
                        || exclude_devices.iter().any(|d| d == endpoint_name)
                        || sen.map_or(false, |n| exclude_devices.iter().any(|d| d == n)))
                {
                    return false;
                }
                true
            })
            .copied()
            .collect()
    };

    let mut result = Vec::new();
    for src_key in &matching_sources {
        if let Some(readings) = source_index.get(src_key.as_str()) {
            if has_metric_filter {
                for r in readings {
                    let metric = r.get("metric")
                        .or_else(|| r.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if !include_metrics.is_empty() && !include_metrics.iter().any(|m| m == metric) {
                        continue;
                    }
                    if !exclude_metrics.is_empty() && exclude_metrics.iter().any(|m| m == metric) {
                        continue;
                    }
                    result.push((*r).clone());
                }
            } else {
                for r in readings {
                    result.push((*r).clone());
                }
            }
        }
    }
    result
}

#[allow(dead_code)]
fn filter_messages(messages: &Value, sub: &SubscriptionConfig, endpoint_name: &str) -> Value {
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

    // One-time diagnostic: log the first message's device fields and filter config
    static FILTER_DIAG: std::sync::Once = std::sync::Once::new();
    FILTER_DIAG.call_once(|| {
        if let Some(first) = arr.first() {
            let dn = first.get("deviceName").and_then(Value::as_str);
            let d_n = first.get("device_name").and_then(Value::as_str);
            let sn = first.get("sourceName").and_then(Value::as_str);
            let rdn = first.get("resolvedDisplayName").and_then(Value::as_str);
            let sen = first.get("sourceEndpointName").and_then(Value::as_str);
            let sdn = first.get("sourceDeviceName").and_then(Value::as_str);
            let resolved = read_device_name(first);
            eprintln!("[mqtt-publish] FILTER DIAG: endpoint_name={endpoint_name:?} \
                deviceName={dn:?} device_name={d_n:?} sourceName={sn:?} \
                resolvedDisplayName={rdn:?} sourceEndpointName={sen:?} sourceDeviceName={sdn:?} \
                resolved={resolved:?} \
                include_devices={include_devices:?} exclude_devices={exclude_devices:?} \
                include_sources={include_sources:?} \
                has_source_filter={has_source_filter} has_device_filter={has_device_filter}");
        }
    });

    let has_source_or_device = has_source_filter || has_device_filter;

    let matches_source = |item: &Value, fallback: &str| -> bool {
        if !has_source_or_device { return true; }
        let source_name = read_device_name(item).unwrap_or(fallback);
        let raw_name = item.get("sourceEndpointName")
            .and_then(Value::as_str)
            .unwrap_or(source_name);

        if has_source_filter
            && !include_sources.iter().any(|s| s == source_name || s == raw_name || s == endpoint_name)
        {
            return false;
        }
        if !include_devices.is_empty()
            && !include_devices.iter().any(|d| d == source_name || d == raw_name || d == endpoint_name)
        {
            return false;
        }
        if !exclude_devices.is_empty()
            && (exclude_devices.iter().any(|d| d == source_name)
                || exclude_devices.iter().any(|d| d == raw_name)
                || exclude_devices.iter().any(|d| d == endpoint_name))
        {
            return false;
        }
        true
    };

    let matches_metric = |item: &Value| -> bool {
        if !has_metric_filter { return true; }
        let metric = item.get("metric")
            .or_else(|| item.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if !include_metrics.is_empty() && !include_metrics.iter().any(|m| m == metric) {
            return false;
        }
        if !exclude_metrics.is_empty() && exclude_metrics.iter().any(|m| m == metric) {
            return false;
        }
        true
    };

    let mut result = Vec::with_capacity(arr.len());

    for msg in arr {
        if let Some(readings) = msg.get("readings").and_then(Value::as_array) {
            let msg_source = read_device_name(msg).unwrap_or(endpoint_name);
            let msg_raw = msg.get("sourceEndpointName")
                .and_then(Value::as_str)
                .unwrap_or(msg_source);

            let filtered_readings: Vec<Value> = readings.iter()
                .filter(|r| matches_source(r, msg_raw) && matches_metric(r))
                .cloned()
                .collect();

            if !filtered_readings.is_empty() {
                if filtered_readings.len() == readings.len() {
                    result.push(msg.clone());
                } else {
                    let mut clone = msg.clone();
                    if let Some(obj) = clone.as_object_mut() {
                        obj.insert("readings".into(), Value::Array(filtered_readings));
                    }
                    result.push(clone);
                }
            }
        } else {
            if matches_source(msg, endpoint_name) && matches_metric(msg) {
                result.push(msg.clone());
            }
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

// ── Activity record helpers ─────────────────────────────────────────────────

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ActivityEntry {
    subscription_id: Option<u32>,
    destination_id: u32,
    destination_name: String,
    destination_type: String,
    protocol: String,
    endpoint_name: String,
    source_endpoint_uuid: Option<String>,
    device_uuid: Option<String>,
    device_display_name: Option<String>,
    point_uuid: Option<String>,
    metric: String,
    value: Value,
    unit: Option<String>,
    quality: Option<String>,
    point_count: u32,
    normalized_name: Option<String>,
    point_identity_endpoint_name: Option<String>,
    provisional_point_id: Option<String>,
    rules_version: Option<String>,
    raw_object_name: Option<String>,
    raw_point_name: Option<String>,
    source_timestamp: Option<String>,
    quality_code: Option<String>,
    raw_value: Option<Value>,
    raw_unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dq_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dq_unit_confidence: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dq_issue_codes: Option<Vec<String>>,
    full: bool,
}

/// Issue codes across source -> unit -> value checks, deduplicated in first-seen order.
fn read_dq_issue_codes(msg: &Value) -> Option<Vec<String>> {
    let checks = msg.get("dataQuality")?.get("checks")?;
    let mut codes: Vec<String> = Vec::new();
    for dimension in ["source", "unit", "value"] {
        let issues = checks.get(dimension).and_then(|c| c.get("issues")).and_then(Value::as_array);
        for issue in issues.into_iter().flatten() {
            if let Some(code) = issue.get("code").and_then(Value::as_str) {
                if !codes.iter().any(|c| c == code) {
                    codes.push(code.to_string());
                }
            }
        }
    }
    if codes.is_empty() { None } else { Some(codes) }
}

fn read_device_name<'a>(msg: &'a Value) -> Option<&'a str> {
    msg.get("deviceName").and_then(Value::as_str)
        .or_else(|| msg.get("device_name").and_then(Value::as_str))
        .or_else(|| msg.get("resolvedDisplayName").and_then(Value::as_str))
        .or_else(|| msg.get("resolved_display_name").and_then(Value::as_str))
        .or_else(|| msg.get("sourceDeviceName").and_then(Value::as_str))
        .or_else(|| msg.get("source_device_name").and_then(Value::as_str))
}

fn read_metric(msg: &Value) -> String {
    msg.get("metric").and_then(Value::as_str)
        .or_else(|| msg.get("metric_name").and_then(Value::as_str))
        .or_else(|| msg.get("nodeName").and_then(Value::as_str))
        .or_else(|| msg.get("name").and_then(Value::as_str))
        .or_else(|| msg.get("tag").and_then(Value::as_str))
        .or_else(|| msg.get("id").and_then(Value::as_str))
        .unwrap_or("—")
        .to_string()
}

// ── Dataset config ─────────────────────────────────────────────────────────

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
