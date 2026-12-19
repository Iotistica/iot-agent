//! Contract tests for the publishing engine traits.
//!
//! Validates the Destination trait contract using NoopDestination and a
//! mock non-MQTT destination that simulates partial batch failures.

use crate::engine::*;
use crate::engine::registry::*;
use crate::engine::stats::*;
use crate::engine::worker::*;
use crate::destinations::noop::NoopDestination;
use crate::routing::*;
use crate::routing::batch_router::{BatchRouter, CompiledBinding};
use crate::routing::filter::{CompiledFilter, apply_source_filter};
use crate::routing::format_bridge::BatchContext;
use crate::routing::source_index::SourceIndex;
use crate::routing::throttle::ThrottleState;
use crate::batching::*;
use serde_json::{json, Value};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

fn block_on<F: Future>(f: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(f)
}

// ── Mock destination: simulates a non-MQTT transport with partial failures ──

struct MockHttpDestination {
    name: String,
    connected: AtomicBool,
    deliver_count: AtomicU32,
    fail_indices: Vec<usize>,
    permanent_fail_indices: Vec<usize>,
}

impl MockHttpDestination {
    fn new(name: &str) -> Self {
        Self {
            name: name.to_string(),
            connected: AtomicBool::new(false),
            deliver_count: AtomicU32::new(0),
            fail_indices: Vec::new(),
            permanent_fail_indices: Vec::new(),
        }
    }

    fn with_retryable_failures(mut self, indices: Vec<usize>) -> Self {
        self.fail_indices = indices;
        self
    }

    fn with_permanent_failures(mut self, indices: Vec<usize>) -> Self {
        self.permanent_fail_indices = indices;
        self
    }
}

impl Destination for MockHttpDestination {
    fn name(&self) -> &str {
        &self.name
    }

    fn destination_type(&self) -> &str {
        "mock-http"
    }

    fn connection_state(&self) -> ConnectionState {
        if self.connected.load(Ordering::Acquire) {
            ConnectionState::Connected
        } else {
            ConnectionState::Disconnected
        }
    }

    fn deliver<'a>(
        &'a self,
        items: &'a [DeliveryItem],
    ) -> Pin<Box<dyn Future<Output = Vec<DeliveryOutcome>> + Send + 'a>> {
        self.deliver_count.fetch_add(1, Ordering::Relaxed);
        let results: Vec<DeliveryOutcome> = items
            .iter()
            .enumerate()
            .map(|(i, item)| {
                if self.permanent_fail_indices.contains(&i) {
                    DeliveryOutcome::PermanentFailure {
                        reason: format!("item {i}: schema rejected"),
                    }
                } else if self.fail_indices.contains(&i) {
                    DeliveryOutcome::RetryableFailure {
                        reason: format!("item {i}: connection reset"),
                    }
                } else {
                    DeliveryOutcome::Confirmed {
                        bytes: item.payload.len() as u64,
                    }
                }
            })
            .collect();
        Box::pin(std::future::ready(results))
    }

    fn connect(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        self.connected.store(true, Ordering::Release);
        Box::pin(std::future::ready(Ok(())))
    }

    fn disconnect(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        self.connected.store(false, Ordering::Release);
        Box::pin(std::future::ready(Ok(())))
    }
}

// ── Object safety: dyn Destination behind Arc ──

#[test]
fn destination_is_object_safe() {
    let noop: Arc<dyn Destination> = Arc::new(NoopDestination::new("obj-safe"));
    assert_eq!(noop.name(), "obj-safe");
    assert_eq!(noop.destination_type(), "noop");
    assert_eq!(noop.connection_state(), ConnectionState::Connected);

    let mock: Arc<dyn Destination> = Arc::new(MockHttpDestination::new("obj-safe-mock"));
    assert_eq!(mock.destination_type(), "mock-http");
}

#[test]
fn dyn_destination_deliver() {
    let dest: Arc<dyn Destination> = Arc::new(NoopDestination::new("dyn-test"));
    let items = vec![DeliveryItem::new("addr", vec![1, 2], 1)];
    let results = block_on(dest.deliver(&items));
    assert_eq!(results.len(), 1);
    assert!(results[0].is_success());
}

// ── Mock destination lifecycle ──

#[test]
fn mock_connect_disconnect_lifecycle() {
    let dest = MockHttpDestination::new("http-test");
    assert_eq!(dest.connection_state(), ConnectionState::Disconnected);

    block_on(async {
        dest.connect().await.unwrap();
        assert_eq!(dest.connection_state(), ConnectionState::Connected);

        dest.disconnect().await.unwrap();
        assert_eq!(dest.connection_state(), ConnectionState::Disconnected);
    });
}

#[test]
fn mock_full_success_batch() {
    let dest = MockHttpDestination::new("http-ok");
    let items = vec![
        DeliveryItem::new("https://api/v1/write", b"payload-a".to_vec(), 5),
        DeliveryItem::new("https://api/v1/write", b"payload-b".to_vec(), 10),
        DeliveryItem::new("https://api/v1/write", b"payload-c".to_vec(), 3),
    ];

    let results = block_on(dest.deliver(&items));
    assert_eq!(results.len(), 3);
    for r in &results {
        assert!(r.is_success());
        assert!(matches!(r, DeliveryOutcome::Confirmed { .. }));
    }
    assert_eq!(results[0].bytes(), 9);
    assert_eq!(results[1].bytes(), 9);
    assert_eq!(results[2].bytes(), 9);
}

// ── Partial batch failures ──

#[test]
fn partial_retryable_failure() {
    let dest = MockHttpDestination::new("http-partial")
        .with_retryable_failures(vec![1]);

    let items = vec![
        DeliveryItem::new("addr", b"ok".to_vec(), 1),
        DeliveryItem::new("addr", b"fail".to_vec(), 1),
        DeliveryItem::new("addr", b"ok".to_vec(), 1),
    ];

    let results = block_on(dest.deliver(&items));
    assert_eq!(results.len(), 3);

    assert!(matches!(results[0], DeliveryOutcome::Confirmed { bytes: 2 }));
    assert!(matches!(results[1], DeliveryOutcome::RetryableFailure { .. }));
    assert!(!results[1].is_success());
    assert_eq!(results[1].bytes(), 0);
    assert!(matches!(results[2], DeliveryOutcome::Confirmed { bytes: 2 }));
}

#[test]
fn partial_permanent_failure() {
    let dest = MockHttpDestination::new("http-perm-fail")
        .with_permanent_failures(vec![0, 2]);

    let items = vec![
        DeliveryItem::new("table", b"bad-schema".to_vec(), 1),
        DeliveryItem::new("table", b"good".to_vec(), 1),
        DeliveryItem::new("table", b"also-bad".to_vec(), 1),
    ];

    let results = block_on(dest.deliver(&items));
    assert_eq!(results.len(), 3);

    assert!(matches!(results[0], DeliveryOutcome::PermanentFailure { .. }));
    assert!(!results[0].is_success());
    assert!(matches!(results[1], DeliveryOutcome::Confirmed { bytes: 4 }));
    assert!(matches!(results[2], DeliveryOutcome::PermanentFailure { .. }));
}

#[test]
fn mixed_failure_types() {
    let dest = MockHttpDestination::new("http-mixed")
        .with_retryable_failures(vec![1])
        .with_permanent_failures(vec![3]);

    let items = vec![
        DeliveryItem::new("a", b"ok".to_vec(), 1),
        DeliveryItem::new("b", b"retry".to_vec(), 1),
        DeliveryItem::new("c", b"ok".to_vec(), 1),
        DeliveryItem::new("d", b"perm".to_vec(), 1),
    ];

    let results = block_on(dest.deliver(&items));
    assert_eq!(results.len(), 4);

    assert!(results[0].is_success());
    assert!(matches!(results[1], DeliveryOutcome::RetryableFailure { .. }));
    assert!(results[2].is_success());
    assert!(matches!(results[3], DeliveryOutcome::PermanentFailure { .. }));

    let successful: Vec<_> = results.iter().filter(|r| r.is_success()).collect();
    assert_eq!(successful.len(), 2);
}

// ── DeliveryItem builder ──

#[test]
fn delivery_item_builder() {
    let item = DeliveryItem::new("mqtt/topic/data", vec![1, 2, 3], 10)
        .with_option("qos", "1")
        .with_option("retain", "false");

    assert_eq!(item.address, "mqtt/topic/data");
    assert_eq!(item.payload, vec![1, 2, 3]);
    assert_eq!(item.reading_count, 10);
    assert_eq!(item.options.get("qos"), Some(&"1".to_string()));
    assert_eq!(item.options.get("retain"), Some(&"false".to_string()));
}

#[test]
fn delivery_item_no_options() {
    let item = DeliveryItem::new("addr", vec![], 0);
    assert!(item.options.is_empty());
}

// ── DeliveryOutcome classification ──

#[test]
fn outcome_is_success() {
    assert!(DeliveryOutcome::Accepted { bytes: 10 }.is_success());
    assert!(DeliveryOutcome::Confirmed { bytes: 10 }.is_success());
    assert!(DeliveryOutcome::Uncertain { bytes: 10 }.is_success());
    assert!(!DeliveryOutcome::RetryableFailure { reason: "timeout".into() }.is_success());
    assert!(!DeliveryOutcome::PermanentFailure { reason: "auth".into() }.is_success());
}

#[test]
fn outcome_bytes() {
    assert_eq!(DeliveryOutcome::Accepted { bytes: 100 }.bytes(), 100);
    assert_eq!(DeliveryOutcome::Confirmed { bytes: 200 }.bytes(), 200);
    assert_eq!(DeliveryOutcome::Uncertain { bytes: 300 }.bytes(), 300);
    assert_eq!(DeliveryOutcome::RetryableFailure { reason: "".into() }.bytes(), 0);
    assert_eq!(DeliveryOutcome::PermanentFailure { reason: "".into() }.bytes(), 0);
}

// ── DestinationError ──

#[test]
fn destination_error_display() {
    assert_eq!(
        DestinationError::ConnectionFailed("refused".into()).to_string(),
        "connection failed: refused"
    );
    assert_eq!(
        DestinationError::Transport("broken pipe".into()).to_string(),
        "transport error: broken pipe"
    );
    assert_eq!(
        DestinationError::Configuration("missing host".into()).to_string(),
        "configuration error: missing host"
    );
    assert_eq!(DestinationError::Shutdown.to_string(), "destination shut down");
}

// ── ConnectionState ──

#[test]
fn connection_state_equality() {
    assert_eq!(ConnectionState::Connected, ConnectionState::Connected);
    assert_ne!(ConnectionState::Connected, ConnectionState::Disconnected);
    assert_ne!(ConnectionState::Connecting, ConnectionState::Connected);
}

// ── Routing types ──

#[test]
fn source_filter_default_is_all() {
    let filter = SourceFilter::default();
    assert_eq!(filter.mode, SourceFilterMode::All);
    assert!(!filter.has_any_filter());
}

#[test]
fn source_filter_has_any_filter() {
    let mut f = SourceFilter::default();
    assert!(!f.has_any_filter());

    f.mode = SourceFilterMode::Specific;
    assert!(f.has_any_filter());

    f.mode = SourceFilterMode::All;
    f.include_devices.push("device-1".into());
    assert!(f.has_any_filter());

    let mut f2 = SourceFilter::default();
    f2.exclude_metrics.push("temp".into());
    assert!(f2.has_any_filter());
}

#[test]
fn route_binding_construction() {
    let binding = RouteBinding {
        subscription_id: 1,
        destination_id: 42,
        address: "metrics/temperature".into(),
        payload_format: "tags".into(),
        filter_bad_quality: true,
        compress: false,
        compression_level: 3,
        max_readings_per_chunk: 1000,
        max_packet_size_bytes: Some(1_048_576),
        source_filter: SourceFilter::default(),
        min_interval_ms: 5000,
        ml_schema: None,
        context: None,
        dataset_config: None,
    };

    assert_eq!(binding.subscription_id, 1);
    assert_eq!(binding.destination_id, 42);
    assert_eq!(binding.address, "metrics/temperature");
    assert_eq!(binding.min_interval_ms, 5000);
    assert!(!binding.source_filter.has_any_filter());
}

// ── Batching stats ──

#[test]
fn publish_cycle_stats_default() {
    let stats = PublishCycleStats::default();
    assert_eq!(stats.readings_input, 0);
    assert_eq!(stats.bytes_delivered, 0);
    assert_eq!(stats.destinations_online, 0);
}

// ── Deliver count tracking ──

#[test]
fn mock_tracks_deliver_calls() {
    let dest = MockHttpDestination::new("counted");
    assert_eq!(dest.deliver_count.load(Ordering::Relaxed), 0);

    block_on(async {
        dest.deliver(&[]).await;
        dest.deliver(&[DeliveryItem::new("a", vec![1], 1)]).await;
        dest.deliver(&[
            DeliveryItem::new("b", vec![2], 1),
            DeliveryItem::new("c", vec![3], 1),
        ]).await;
    });

    assert_eq!(dest.deliver_count.load(Ordering::Relaxed), 3);
}

// ── Concurrent access via Arc<dyn Destination> ──

#[test]
fn concurrent_deliver_via_arc() {
    let dest: Arc<dyn Destination> = Arc::new(NoopDestination::new("concurrent"));

    let rt = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();

    rt.block_on(async {
        let mut handles = Vec::new();
        for i in 0..10 {
            let d = dest.clone();
            handles.push(async move {
                let items = vec![DeliveryItem::new(
                    format!("topic-{i}"),
                    vec![i as u8; 100],
                    1,
                )];
                let results = d.deliver(&items).await;
                assert_eq!(results.len(), 1);
                assert!(results[0].is_success());
                assert_eq!(results[0].bytes(), 100);
            });
        }
        for h in handles {
            h.await;
        }
    });
}

// ══════════════════════════════════════════════════════════════════════
// Phase 4B: Routing, filtering, throttling, and formatting tests
// ══════════════════════════════════════════════════════════════════════

fn make_reading(device: &str, metric: &str, value: f64) -> Value {
    json!({
        "deviceName": device,
        "metric": metric,
        "value": value,
        "quality": "GOOD",
        "timestamp": 1700000000000u64
    })
}

fn make_reading_with_quality(device: &str, metric: &str, value: f64, quality: &str) -> Value {
    json!({
        "deviceName": device,
        "metric": metric,
        "value": value,
        "quality": quality,
        "timestamp": 1700000000000u64
    })
}

fn make_message(sen: &str, readings: Vec<Value>) -> Value {
    json!({
        "sourceEndpointName": sen,
        "readings": readings
    })
}

fn make_batch(msgs: Vec<Value>) -> Value {
    Value::Array(msgs)
}

fn make_binding(id: u32, dest_id: u32) -> RouteBinding {
    RouteBinding {
        subscription_id: id,
        destination_id: dest_id,
        address: format!("test/topic/{id}"),
        payload_format: "tags".into(),
        filter_bad_quality: false,
        compress: false,
        compression_level: 3,
        max_readings_per_chunk: 1000,
        max_packet_size_bytes: None,
        source_filter: SourceFilter::default(),
        min_interval_ms: 0,
        ml_schema: None,
        context: None,
        dataset_config: None,
    }
}

fn make_context() -> BatchContext {
    BatchContext {
        endpoint_name: "test-endpoint".into(),
        external_node_name: "node-1".into(),
        external_group_name: "group-1".into(),
        timestamp_ms: 1700000000000.0,
        timestamp_iso: None,
        protocol: Some("opcua".into()),
        msg_id: Some("msg-001".into()),
    }
}

// ── Source index tests ──

#[test]
fn source_index_groups_by_device_name() {
    let batch = make_batch(vec![make_message(
        "opc1",
        vec![
            make_reading("DevA", "Temp", 23.0),
            make_reading("DevB", "Humidity", 55.0),
            make_reading("DevA", "Pressure", 101.0),
        ],
    )]);
    let idx = SourceIndex::build(&batch, "fallback");

    assert_eq!(idx.total_readings(), 3);
    assert_eq!(idx.all_sources().len(), 2);
    assert_eq!(idx.readings_for("DevA").unwrap().len(), 2);
    assert_eq!(idx.readings_for("DevB").unwrap().len(), 1);
}

#[test]
fn source_index_handles_flat_messages() {
    let batch = Value::Array(vec![
        json!({"deviceName": "Flat1", "metric": "V", "value": 1.0}),
        json!({"deviceName": "Flat2", "metric": "V", "value": 2.0}),
    ]);
    let idx = SourceIndex::build(&batch, "ep");

    assert_eq!(idx.total_readings(), 2);
    assert_eq!(idx.readings_for("Flat1").unwrap().len(), 1);
    assert_eq!(idx.readings_for("Flat2").unwrap().len(), 1);
}

#[test]
fn source_index_mixed_flat_and_nested() {
    let batch = Value::Array(vec![
        json!({"deviceName": "FlatDev", "metric": "V", "value": 1.0}),
        make_message("ep1", vec![make_reading("Nested", "T", 2.0)]),
    ]);
    let idx = SourceIndex::build(&batch, "ep");

    assert_eq!(idx.total_readings(), 2);
    assert!(idx.readings_for("FlatDev").is_some());
    assert!(idx.readings_for("Nested").is_some());
}

#[test]
fn source_index_falls_back_to_endpoint_name() {
    let batch = Value::Array(vec![json!({"metric": "V", "value": 1.0})]);
    let idx = SourceIndex::build(&batch, "my-endpoint");

    assert_eq!(idx.total_readings(), 1);
    assert!(idx.readings_for("my-endpoint").is_some());
}

#[test]
fn source_index_tracks_source_endpoint_name() {
    let batch = make_batch(vec![make_message(
        "opc-server-1",
        vec![make_reading("DevA", "T", 1.0)],
    )]);
    let idx = SourceIndex::build(&batch, "ep");

    assert_eq!(idx.source_endpoint_name("DevA"), Some("opc-server-1"));
}

#[test]
fn source_index_empty_messages() {
    let batch = Value::Array(vec![]);
    let idx = SourceIndex::build(&batch, "ep");
    assert_eq!(idx.total_readings(), 0);
    assert!(idx.all_sources().is_empty());
}

#[test]
fn source_index_duplicate_device_names_across_messages() {
    let batch = make_batch(vec![
        make_message("ep1", vec![make_reading("SameName", "T", 1.0)]),
        make_message("ep2", vec![make_reading("SameName", "H", 2.0)]),
    ]);
    let idx = SourceIndex::build(&batch, "ep");

    assert_eq!(idx.all_sources().len(), 1);
    assert_eq!(idx.readings_for("SameName").unwrap().len(), 2);
    // sourceEndpointName captures first encounter
    assert_eq!(idx.source_endpoint_name("SameName"), Some("ep1"));
}

// ── Filter tests ──

#[test]
fn filter_all_pass_returns_everything() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![make_reading("D1", "T", 1.0), make_reading("D2", "H", 2.0)],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter::default());

    let result = apply_source_filter(&idx, &filter);
    assert_eq!(result.len(), 2);
    assert!(filter.is_pass_all());
}

#[test]
fn filter_include_devices() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![
            make_reading("D1", "T", 1.0),
            make_reading("D2", "H", 2.0),
            make_reading("D3", "P", 3.0),
        ],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter {
        include_devices: vec!["D1".into(), "D3".into()],
        ..Default::default()
    });

    let result = apply_source_filter(&idx, &filter);
    assert_eq!(result.len(), 2);
}

#[test]
fn filter_exclude_devices() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![
            make_reading("D1", "T", 1.0),
            make_reading("D2", "H", 2.0),
            make_reading("D3", "P", 3.0),
        ],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter {
        exclude_devices: vec!["D2".into()],
        ..Default::default()
    });

    let result = apply_source_filter(&idx, &filter);
    assert_eq!(result.len(), 2);
    assert!(result.iter().all(|fr| fr.source_name != "D2"));
}

#[test]
fn filter_exclude_takes_precedence_over_include() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![make_reading("D1", "T", 1.0), make_reading("D2", "H", 2.0)],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter {
        include_devices: vec!["D1".into(), "D2".into()],
        exclude_devices: vec!["D2".into()],
        ..Default::default()
    });

    let result = apply_source_filter(&idx, &filter);
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].source_name, "D1");
}

#[test]
fn filter_include_metrics() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![
            make_reading("D1", "Temp", 1.0),
            make_reading("D1", "Humidity", 2.0),
            make_reading("D1", "Pressure", 3.0),
        ],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter {
        include_metrics: vec!["Temp".into(), "Pressure".into()],
        ..Default::default()
    });

    let result = apply_source_filter(&idx, &filter);
    assert_eq!(result.len(), 2);
}

#[test]
fn filter_exclude_metrics() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![
            make_reading("D1", "Temp", 1.0),
            make_reading("D1", "Humidity", 2.0),
        ],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter {
        exclude_metrics: vec!["Humidity".into()],
        ..Default::default()
    });

    let result = apply_source_filter(&idx, &filter);
    assert_eq!(result.len(), 1);
}

#[test]
fn filter_specific_mode_empty_includes_returns_nothing() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![make_reading("D1", "T", 1.0)],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter {
        mode: SourceFilterMode::Specific,
        include_sources: vec![],
        ..Default::default()
    });

    let result = apply_source_filter(&idx, &filter);
    assert!(result.is_empty());
}

#[test]
fn filter_specific_mode_with_sources() {
    let batch = make_batch(vec![
        make_message("ep1", vec![make_reading("D1", "T", 1.0)]),
        make_message("ep2", vec![make_reading("D2", "T", 2.0)]),
    ]);
    let idx = SourceIndex::build(&batch, "fallback");
    let filter = CompiledFilter::compile(&SourceFilter {
        mode: SourceFilterMode::Specific,
        include_sources: vec!["ep1".into()],
        ..Default::default()
    });

    let result = apply_source_filter(&idx, &filter);
    assert_eq!(result.len(), 1);
}

#[test]
fn filter_matches_via_source_endpoint_name() {
    let batch = make_batch(vec![make_message(
        "broad-endpoint",
        vec![make_reading("DeviceX", "T", 1.0)],
    )]);
    let idx = SourceIndex::build(&batch, "fallback");
    let filter = CompiledFilter::compile(&SourceFilter {
        include_devices: vec!["broad-endpoint".into()],
        ..Default::default()
    });

    let result = apply_source_filter(&idx, &filter);
    assert_eq!(result.len(), 1);
}

#[test]
fn filter_repeated_metrics_across_devices() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![
            make_reading("D1", "Temp", 20.0),
            make_reading("D2", "Temp", 25.0),
            make_reading("D3", "Temp", 30.0),
        ],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter {
        include_devices: vec!["D1".into(), "D3".into()],
        include_metrics: vec!["Temp".into()],
        ..Default::default()
    });

    let result = apply_source_filter(&idx, &filter);
    assert_eq!(result.len(), 2);
}

// ── Throttle tests ──

#[test]
fn throttle_basic_interval() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![
            make_reading("D1", "T", 1.0),
            make_reading("D1", "H", 2.0),
        ],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter::default());
    let filtered = apply_source_filter(&idx, &filter);
    let mut throttle = ThrottleState::new();

    let t0 = 1_700_000_000_000u64;
    let r1 = throttle.apply(&filtered, 1, 5000, t0);
    assert_eq!(r1.len(), 2);

    let r2 = throttle.apply(&filtered, 1, 5000, t0 + 2000);
    assert_eq!(r2.len(), 0);

    let r3 = throttle.apply(&filtered, 1, 5000, t0 + 6000);
    assert_eq!(r3.len(), 2);
}

#[test]
fn throttle_zero_interval_passes_all() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![make_reading("D1", "T", 1.0)],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter::default());
    let filtered = apply_source_filter(&idx, &filter);
    let mut throttle = ThrottleState::new();

    let t0 = 1_700_000_000_000u64;
    let r1 = throttle.apply(&filtered, 1, 0, t0);
    let r2 = throttle.apply(&filtered, 1, 0, t0 + 1);
    assert_eq!(r1.len(), 1);
    assert_eq!(r2.len(), 1);
}

#[test]
fn throttle_independent_subscriptions() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![make_reading("D1", "T", 1.0)],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter::default());
    let filtered = apply_source_filter(&idx, &filter);
    let mut throttle = ThrottleState::new();

    let t0 = 1_700_000_000_000u64;
    let r1 = throttle.apply(&filtered, 1, 5000, t0);
    assert_eq!(r1.len(), 1);

    let r2 = throttle.apply(&filtered, 2, 5000, t0);
    assert_eq!(r2.len(), 1);

    let r3 = throttle.apply(&filtered, 1, 5000, t0 + 2000);
    assert_eq!(r3.len(), 0);
}

#[test]
fn throttle_persists_across_batches() {
    let mut throttle = ThrottleState::new();
    let t0 = 1_700_000_000_000u64;

    let batch1 = make_batch(vec![make_message(
        "ep",
        vec![make_reading("D1", "T", 1.0)],
    )]);
    let idx1 = SourceIndex::build(&batch1, "ep");
    let filter = CompiledFilter::compile(&SourceFilter::default());
    let filtered1 = apply_source_filter(&idx1, &filter);
    let r1 = throttle.apply(&filtered1, 1, 5000, t0);
    assert_eq!(r1.len(), 1);

    let batch2 = make_batch(vec![make_message(
        "ep",
        vec![make_reading("D1", "T", 2.0)],
    )]);
    let idx2 = SourceIndex::build(&batch2, "ep");
    let filtered2 = apply_source_filter(&idx2, &filter);
    let r2 = throttle.apply(&filtered2, 1, 5000, t0 + 2000);
    assert_eq!(r2.len(), 0);
}

#[test]
fn throttle_cleanup_removes_inactive_subscriptions() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![make_reading("D1", "T", 1.0)],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter::default());
    let filtered = apply_source_filter(&idx, &filter);
    let mut throttle = ThrottleState::new();
    let t0 = 1_700_000_000_000u64;

    throttle.apply(&filtered, 1, 5000, t0);
    throttle.apply(&filtered, 2, 5000, t0);
    throttle.apply(&filtered, 3, 5000, t0);
    assert_eq!(throttle.subscription_count(), 3);

    throttle.cleanup(&[1, 3]);
    assert_eq!(throttle.subscription_count(), 2);
    assert_eq!(throttle.point_count(2), 0);
}

#[test]
fn throttle_cleanup_stale_entries() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![
            make_reading("D1", "T", 1.0),
            make_reading("D1", "H", 2.0),
        ],
    )]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter::default());
    let filtered = apply_source_filter(&idx, &filter);
    let mut throttle = ThrottleState::new();
    let t0 = 1_700_000_000_000u64;

    throttle.apply(&filtered, 1, 5000, t0);
    assert_eq!(throttle.point_count(1), 2);

    throttle.cleanup_stale(t0 + 100_000, 50_000);
    assert_eq!(throttle.point_count(1), 0);
}

#[test]
fn throttle_duplicate_devices_different_endpoints() {
    let batch = make_batch(vec![
        make_message("opc-server", vec![make_reading("SameName", "T", 1.0)]),
        make_message("bacnet-server", vec![make_reading("SameName", "T", 2.0)]),
    ]);
    let idx = SourceIndex::build(&batch, "ep");
    let filter = CompiledFilter::compile(&SourceFilter::default());
    let filtered = apply_source_filter(&idx, &filter);
    let t0 = 1_700_000_000_000u64;

    // Both readings share index key "SameName" and metric "T", producing
    // the same throttle key. The first reading passes and updates state;
    // the second reading is blocked (same now_ms, interval check fails).
    // On a later call within the interval, both are blocked.
    let mut throttle = ThrottleState::new();
    let r1 = throttle.apply(&filtered, 1, 5000, t0);
    assert_eq!(r1.len(), 1);

    let r2 = throttle.apply(&filtered, 1, 5000, t0 + 2000);
    assert_eq!(r2.len(), 0);

    // After the interval, one reading passes again
    let r3 = throttle.apply(&filtered, 1, 5000, t0 + 6000);
    assert_eq!(r3.len(), 1);
}

// ── Format bridge tests ──

#[test]
fn format_bridge_tags_format() {
    let readings: Vec<&Value> = vec![];
    let messages = crate::routing::format_bridge::reconstruct_messages(&readings);
    assert!(messages.as_array().unwrap().is_empty());
}

#[test]
fn format_bridge_produces_chunks() {
    let r1 = make_reading("D1", "Temp", 23.5);
    let r2 = make_reading("D1", "Humidity", 55.0);
    let readings: Vec<&Value> = vec![&r1, &r2];
    let messages = crate::routing::format_bridge::reconstruct_messages(&readings);

    let binding = make_binding(1, 1);
    let context = make_context();

    let result = crate::routing::format_bridge::format_for_binding(
        messages, &binding, &context,
    );
    assert!(result.is_ok());
    let batch = result.unwrap();
    assert!(batch.chunks.len() >= 1);
    assert!(batch.total_readings_input >= 2);
}

#[test]
fn format_bridge_filter_bad_quality_propagated() {
    let r1 = make_reading_with_quality("D1", "Temp", 23.5, "GOOD");
    let r2 = make_reading_with_quality("D1", "Humidity", 55.0, "BAD");
    let readings: Vec<&Value> = vec![&r1, &r2];
    let messages = crate::routing::format_bridge::reconstruct_messages(&readings);

    let mut binding = make_binding(1, 1);
    binding.payload_format = "ecp".into();
    binding.filter_bad_quality = true;
    let context = make_context();

    let result = crate::routing::format_bridge::format_for_binding(
        messages, &binding, &context,
    );
    assert!(result.is_ok());
}

#[test]
fn format_bridge_unknown_format_returns_error() {
    let r1 = make_reading("D1", "T", 1.0);
    let readings: Vec<&Value> = vec![&r1];
    let messages = crate::routing::format_bridge::reconstruct_messages(&readings);

    let mut binding = make_binding(1, 1);
    binding.payload_format = "nonexistent_format".into();
    let context = make_context();

    let result = crate::routing::format_bridge::format_for_binding(
        messages, &binding, &context,
    );
    assert!(result.is_err());
}

// ── BatchRouter integration tests ──

#[test]
fn router_multi_destination_routing() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![
            make_reading("D1", "Temp", 1.0),
            make_reading("D2", "Humidity", 2.0),
            make_reading("D3", "Pressure", 3.0),
        ],
    )]);

    let bindings = vec![
        CompiledBinding::compile(make_binding(1, 10)),
        CompiledBinding::compile({
            let mut b = make_binding(2, 20);
            b.source_filter.include_devices = vec!["D1".into()];
            b
        }),
        CompiledBinding::compile({
            let mut b = make_binding(3, 30);
            b.source_filter.exclude_devices = vec!["D3".into()];
            b
        }),
    ];

    let mut router = BatchRouter::new();
    let context = make_context();
    let result = router.route_batch(&batch, &bindings, &context, 1000);

    assert_eq!(result.subscriptions.len(), 3);
    assert_eq!(result.total_readings_input, 3);

    assert_eq!(result.subscriptions[0].readings_after_filter, 3);
    assert_eq!(result.subscriptions[1].readings_after_filter, 1);
    assert_eq!(result.subscriptions[2].readings_after_filter, 2);

    for sub in &result.subscriptions {
        assert!(sub.result.is_ok());
    }
}

#[test]
fn router_overlapping_subscriptions() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![
            make_reading("D1", "Temp", 1.0),
            make_reading("D1", "Humidity", 2.0),
            make_reading("D1", "Pressure", 3.0),
        ],
    )]);

    let bindings = vec![
        CompiledBinding::compile({
            let mut b = make_binding(1, 10);
            b.source_filter.include_metrics = vec!["Temp".into(), "Humidity".into()];
            b
        }),
        CompiledBinding::compile({
            let mut b = make_binding(2, 10);
            b.source_filter.include_metrics = vec!["Humidity".into(), "Pressure".into()];
            b
        }),
    ];

    let mut router = BatchRouter::new();
    let context = make_context();
    let result = router.route_batch(&batch, &bindings, &context, 1000);

    assert_eq!(result.subscriptions[0].readings_after_filter, 2);
    assert_eq!(result.subscriptions[1].readings_after_filter, 2);
}

#[test]
fn router_independent_throttle_state() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![make_reading("D1", "T", 1.0)],
    )]);

    let bindings = vec![
        CompiledBinding::compile({
            let mut b = make_binding(1, 10);
            b.min_interval_ms = 5000;
            b
        }),
        CompiledBinding::compile({
            let mut b = make_binding(2, 20);
            b.min_interval_ms = 5000;
            b
        }),
    ];

    let mut router = BatchRouter::new();
    let context = make_context();
    let t0 = 1_700_000_000_000u64;

    let r1 = router.route_batch(&batch, &bindings, &context, t0);
    assert_eq!(r1.subscriptions[0].readings_after_throttle, 1);
    assert_eq!(r1.subscriptions[1].readings_after_throttle, 1);

    let r2 = router.route_batch(&batch, &bindings, &context, t0 + 2000);
    assert_eq!(r2.subscriptions[0].readings_after_throttle, 0);
    assert_eq!(r2.subscriptions[1].readings_after_throttle, 0);
}

#[test]
fn router_format_error_isolation() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![make_reading("D1", "T", 1.0)],
    )]);

    let bindings = vec![
        CompiledBinding::compile(make_binding(1, 10)),
        CompiledBinding::compile({
            let mut b = make_binding(2, 20);
            b.payload_format = "invalid_format_xyz".into();
            b
        }),
        CompiledBinding::compile(make_binding(3, 30)),
    ];

    let mut router = BatchRouter::new();
    let context = make_context();
    let result = router.route_batch(&batch, &bindings, &context, 1000);

    assert!(result.subscriptions[0].result.is_ok());
    assert!(result.subscriptions[1].result.is_err());
    assert!(result.subscriptions[2].result.is_ok());
}

#[test]
fn router_empty_after_filter_skips_format() {
    let batch = make_batch(vec![make_message(
        "ep",
        vec![make_reading("D1", "T", 1.0)],
    )]);

    let bindings = vec![CompiledBinding::compile({
        let mut b = make_binding(1, 10);
        b.source_filter.include_devices = vec!["NonExistent".into()];
        b
    })];

    let mut router = BatchRouter::new();
    let context = make_context();
    let result = router.route_batch(&batch, &bindings, &context, 1000);

    assert_eq!(result.subscriptions[0].readings_after_filter, 0);
    assert!(result.subscriptions[0].result.is_ok());
    assert!(result.subscriptions[0].result.as_ref().unwrap().chunks.is_empty());
}

// ── Benchmark: 120K readings ──

fn generate_large_batch(num_devices: usize, metrics_per_device: usize) -> Value {
    let mut messages = Vec::with_capacity(num_devices);
    for d in 0..num_devices {
        let device = format!("Device_{d:04}");
        let mut readings = Vec::with_capacity(metrics_per_device);
        for m in 0..metrics_per_device {
            readings.push(json!({
                "deviceName": &device,
                "metric": format!("metric_{m:04}"),
                "value": (d * metrics_per_device + m) as f64 * 0.01,
                "quality": "GOOD",
                "timestamp": 1700000000000u64 + m as u64
            }));
        }
        messages.push(json!({
            "sourceEndpointName": format!("endpoint_{}", d / 50),
            "readings": readings
        }));
    }
    Value::Array(messages)
}

#[test]
fn benchmark_120k_routing() {
    let batch = generate_large_batch(200, 600);
    let total_readings = 200 * 600;

    let bindings: Vec<CompiledBinding> = vec![
        // Sub 1: all-pass
        CompiledBinding::compile(make_binding(1, 1)),
        // Sub 2: include 100 devices
        CompiledBinding::compile({
            let mut b = make_binding(2, 2);
            b.source_filter.include_devices =
                (0..100).map(|d| format!("Device_{d:04}")).collect();
            b
        }),
        // Sub 3: exclude 20 devices
        CompiledBinding::compile({
            let mut b = make_binding(3, 3);
            b.source_filter.exclude_devices =
                (180..200).map(|d| format!("Device_{d:04}")).collect();
            b
        }),
        // Sub 4: include 10 specific metrics
        CompiledBinding::compile({
            let mut b = make_binding(4, 4);
            b.source_filter.include_metrics =
                (0..10).map(|m| format!("metric_{m:04}")).collect();
            b
        }),
        // Sub 5: exclude 100 metrics
        CompiledBinding::compile({
            let mut b = make_binding(5, 5);
            b.source_filter.exclude_metrics =
                (0..100).map(|m| format!("metric_{m:04}")).collect();
            b
        }),
        // Sub 6: include 25 devices + include 50 metrics
        CompiledBinding::compile({
            let mut b = make_binding(6, 6);
            b.source_filter.include_devices =
                (0..25).map(|d| format!("Device_{d:04}")).collect();
            b.source_filter.include_metrics =
                (0..50).map(|m| format!("metric_{m:04}")).collect();
            b
        }),
        // Sub 7: 5000ms throttle
        CompiledBinding::compile({
            let mut b = make_binding(7, 7);
            b.min_interval_ms = 5000;
            b
        }),
        // Sub 8: include 1 device (600 readings)
        CompiledBinding::compile({
            let mut b = make_binding(8, 8);
            b.source_filter.include_devices = vec!["Device_0099".into()];
            b
        }),
        // Sub 9: all-pass with compression
        CompiledBinding::compile({
            let mut b = make_binding(9, 9);
            b.compress = true;
            b.compression_level = 3;
            b
        }),
        // Sub 10: specific mode with 50 sources
        CompiledBinding::compile({
            let mut b = make_binding(10, 10);
            b.source_filter.mode = SourceFilterMode::Specific;
            b.source_filter.include_sources =
                (0..2).map(|e| format!("endpoint_{e}")).collect();
            b
        }),
    ];

    let context = make_context();
    let mut router = BatchRouter::new();
    let t0 = 1_700_000_000_000u64;

    // Warm-up
    let _ = router.route_batch(&batch, &bindings, &context, t0);

    // Measure repeated batches (each 10s apart — well above 5s throttle)
    let iterations = 5u64;
    let start = Instant::now();
    for i in 0..iterations {
        let _ = router.route_batch(&batch, &bindings, &context, t0 + 10_000 + i * 10_000);
    }
    let elapsed = start.elapsed();
    let avg_ms = elapsed.as_secs_f64() * 1000.0 / iterations as f64;

    eprintln!("\n=== 120K Routing Benchmark ({iterations} iterations) ===");
    eprintln!("Total readings: {total_readings}");
    eprintln!("Subscriptions: {}", bindings.len());
    eprintln!("Average batch time: {avg_ms:.1}ms");
    eprintln!(
        "Throughput: {:.0} readings×subs/sec",
        (total_readings as f64 * bindings.len() as f64) / (avg_ms / 1000.0)
    );

    // Report per-subscription breakdown from last run
    let final_result = router.route_batch(&batch, &bindings, &context, t0 + 100_000);
    eprintln!("\nPer-subscription (last run):");
    for sub in &final_result.subscriptions {
        eprintln!(
            "  Sub {:2}: filter={:6} throttle={:6} | filter={:.1}ms format={:.1}ms total={:.1}ms | {}",
            sub.subscription_id,
            sub.readings_after_filter,
            sub.readings_after_throttle,
            sub.timing.filter_ms,
            sub.timing.format_ms,
            sub.timing.total_ms,
            if sub.result.is_ok() { "OK" } else { "ERR" },
        );
    }
    eprintln!(
        "  Source index: {:.1}ms | Total: {:.1}ms",
        final_result.source_index_ms, final_result.total_ms
    );
    eprintln!(
        "  Throttle state: {} subscriptions, {} points (sub 7)",
        router.throttle_state().subscription_count(),
        router.throttle_state().point_count(7),
    );

    // Basic assertions
    assert_eq!(final_result.total_readings_input, total_readings as u32);
    assert_eq!(final_result.subscriptions.len(), 10);
    for sub in &final_result.subscriptions {
        assert!(sub.result.is_ok(), "Sub {} failed", sub.subscription_id);
    }
    // Sub 1 (all-pass): all readings
    assert_eq!(final_result.subscriptions[0].readings_after_filter, total_readings as u32);
    // Sub 8 (1 device): 600 readings
    assert_eq!(final_result.subscriptions[7].readings_after_filter, 600);
    // Sub 7 (throttle): all pass (intervals between calls exceed 5s throttle)
    assert_eq!(final_result.subscriptions[6].readings_after_throttle, total_readings as u32);
}

// ═══════════════════════════════════════════════════════════════════════
// Phase 4C: Destination Registry and Independent Workers
// ═══════════════════════════════════════════════════════════════════════

// ── Mock destinations for Phase 4C testing ─────────────────────────────

struct SlowDestination {
    name: String,
    delay: Duration,
    connected: AtomicBool,
}

impl SlowDestination {
    fn new(name: &str, delay: Duration) -> Self {
        Self {
            name: name.to_string(),
            delay,
            connected: AtomicBool::new(false),
        }
    }
}

impl Destination for SlowDestination {
    fn name(&self) -> &str { &self.name }
    fn destination_type(&self) -> &str { "slow" }
    fn connection_state(&self) -> ConnectionState {
        if self.connected.load(Ordering::Acquire) {
            ConnectionState::Connected
        } else {
            ConnectionState::Disconnected
        }
    }
    fn deliver<'a>(
        &'a self,
        items: &'a [DeliveryItem],
    ) -> Pin<Box<dyn Future<Output = Vec<DeliveryOutcome>> + Send + 'a>> {
        Box::pin(async move {
            tokio::time::sleep(self.delay).await;
            items
                .iter()
                .map(|i| DeliveryOutcome::Confirmed { bytes: i.payload.len() as u64 })
                .collect()
        })
    }
    fn connect(&self) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move {
            self.connected.store(true, Ordering::Release);
            Ok(())
        })
    }
    fn disconnect(&self) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move {
            self.connected.store(false, Ordering::Release);
            Ok(())
        })
    }
}

struct FailingDestination {
    name: String,
    fail_count: AtomicU32,
    max_failures: u32,
    connected: AtomicBool,
}

impl FailingDestination {
    fn new(name: &str, max_failures: u32) -> Self {
        Self {
            name: name.to_string(),
            fail_count: AtomicU32::new(0),
            max_failures,
            connected: AtomicBool::new(false),
        }
    }
}

impl Destination for FailingDestination {
    fn name(&self) -> &str { &self.name }
    fn destination_type(&self) -> &str { "failing" }
    fn connection_state(&self) -> ConnectionState {
        if self.connected.load(Ordering::Acquire) {
            ConnectionState::Connected
        } else {
            ConnectionState::Disconnected
        }
    }
    fn deliver<'a>(
        &'a self,
        items: &'a [DeliveryItem],
    ) -> Pin<Box<dyn Future<Output = Vec<DeliveryOutcome>> + Send + 'a>> {
        Box::pin(async move {
            let n = self.fail_count.fetch_add(1, Ordering::AcqRel);
            if n < self.max_failures {
                items
                    .iter()
                    .map(|_| DeliveryOutcome::RetryableFailure {
                        reason: "simulated failure".into(),
                    })
                    .collect()
            } else {
                items
                    .iter()
                    .map(|i| DeliveryOutcome::Confirmed { bytes: i.payload.len() as u64 })
                    .collect()
            }
        })
    }
    fn connect(&self) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move {
            self.connected.store(true, Ordering::Release);
            Ok(())
        })
    }
    fn disconnect(&self) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move {
            self.connected.store(false, Ordering::Release);
            Ok(())
        })
    }
}

struct DisconnectingDestination {
    name: String,
    connect_attempts: AtomicU32,
    fail_until: u32,
    connected: AtomicBool,
}

impl DisconnectingDestination {
    fn new(name: &str, fail_until: u32) -> Self {
        Self {
            name: name.to_string(),
            connect_attempts: AtomicU32::new(0),
            fail_until,
            connected: AtomicBool::new(false),
        }
    }
}

impl Destination for DisconnectingDestination {
    fn name(&self) -> &str { &self.name }
    fn destination_type(&self) -> &str { "disconnecting" }
    fn connection_state(&self) -> ConnectionState {
        if self.connected.load(Ordering::Acquire) {
            ConnectionState::Connected
        } else {
            ConnectionState::Disconnected
        }
    }
    fn deliver<'a>(
        &'a self,
        items: &'a [DeliveryItem],
    ) -> Pin<Box<dyn Future<Output = Vec<DeliveryOutcome>> + Send + 'a>> {
        Box::pin(async move {
            items
                .iter()
                .map(|i| DeliveryOutcome::Confirmed { bytes: i.payload.len() as u64 })
                .collect()
        })
    }
    fn connect(&self) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move {
            let n = self.connect_attempts.fetch_add(1, Ordering::AcqRel);
            if n < self.fail_until {
                Err(DestinationError::ConnectionFailed("simulated".into()))
            } else {
                self.connected.store(true, Ordering::Release);
                Ok(())
            }
        })
    }
    fn disconnect(&self) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move {
            self.connected.store(false, Ordering::Release);
            Ok(())
        })
    }
}

struct CardinalityBugDestination {
    name: String,
    outcomes_to_return: usize,
    connected: AtomicBool,
}

impl CardinalityBugDestination {
    fn new(name: &str, outcomes_to_return: usize) -> Self {
        Self {
            name: name.to_string(),
            outcomes_to_return,
            connected: AtomicBool::new(false),
        }
    }
}

impl Destination for CardinalityBugDestination {
    fn name(&self) -> &str { &self.name }
    fn destination_type(&self) -> &str { "cardinality-bug" }
    fn connection_state(&self) -> ConnectionState {
        if self.connected.load(Ordering::Acquire) {
            ConnectionState::Connected
        } else {
            ConnectionState::Disconnected
        }
    }
    fn deliver<'a>(
        &'a self,
        _items: &'a [DeliveryItem],
    ) -> Pin<Box<dyn Future<Output = Vec<DeliveryOutcome>> + Send + 'a>> {
        let n = self.outcomes_to_return;
        Box::pin(async move {
            (0..n)
                .map(|_| DeliveryOutcome::Confirmed { bytes: 1 })
                .collect()
        })
    }
    fn connect(&self) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move {
            self.connected.store(true, Ordering::Release);
            Ok(())
        })
    }
    fn disconnect(&self) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move { Ok(()) })
    }
}

fn make_items(count: usize, payload_size: usize) -> Vec<DeliveryItem> {
    (0..count)
        .map(|i| DeliveryItem::new(format!("addr/{i}"), vec![0u8; payload_size], 1))
        .collect()
}

// ── QueueBudget tests ──────────────────────────────────────────────────

#[test]
fn budget_reserve_and_release() {
    let budget = QueueBudget::new(10, 1000);
    assert!(budget.try_reserve(5, 500));
    assert_eq!(budget.current_items(), 5);
    assert_eq!(budget.current_bytes(), 500);
    budget.release(3, 200);
    assert_eq!(budget.current_items(), 2);
    assert_eq!(budget.current_bytes(), 300);
}

#[test]
fn budget_rejects_over_item_limit() {
    let budget = QueueBudget::new(5, 10000);
    assert!(budget.try_reserve(5, 100));
    assert!(!budget.try_reserve(1, 1));
    assert_eq!(budget.current_items(), 5);
}

#[test]
fn budget_rejects_over_byte_limit() {
    let budget = QueueBudget::new(1000, 100);
    assert!(budget.try_reserve(1, 100));
    assert!(!budget.try_reserve(1, 1));
    assert_eq!(budget.current_items(), 1);
    assert_eq!(budget.current_bytes(), 100);
}

#[test]
fn budget_rollback_on_byte_failure() {
    let budget = QueueBudget::new(100, 50);
    assert!(budget.try_reserve(10, 40));
    assert!(!budget.try_reserve(5, 20));
    assert_eq!(budget.current_items(), 10);
    assert_eq!(budget.current_bytes(), 40);
}

#[test]
fn budget_reset_clears_all() {
    let budget = QueueBudget::new(100, 1000);
    budget.try_reserve(50, 500);
    budget.reset();
    assert_eq!(budget.current_items(), 0);
    assert_eq!(budget.current_bytes(), 0);
}

// ── WorkerStats tests ──────────────────────────────────────────────────

#[test]
fn stats_record_all_outcome_variants() {
    let stats = WorkerStats::new();
    let budget = QueueBudget::new(100, 10000);

    stats.record_outcome(&DeliveryOutcome::Accepted { bytes: 10 });
    stats.record_outcome(&DeliveryOutcome::Confirmed { bytes: 20 });
    stats.record_outcome(&DeliveryOutcome::Uncertain { bytes: 30 });
    stats.record_outcome(&DeliveryOutcome::RetryableFailure {
        reason: "timeout".into(),
    });
    stats.record_outcome(&DeliveryOutcome::PermanentFailure {
        reason: "auth".into(),
    });

    let snap = stats.snapshot(1, "test", &budget, true);
    assert_eq!(snap.accepted_count, 1);
    assert_eq!(snap.confirmed_count, 1);
    assert_eq!(snap.uncertain_count, 1);
    assert_eq!(snap.retryable_failure_count, 1);
    assert_eq!(snap.permanent_failure_count, 1);
    assert_eq!(snap.accepted_bytes, 10);
    assert_eq!(snap.confirmed_bytes, 20);
    assert_eq!(snap.uncertain_bytes, 30);
    assert_eq!(snap.total_success(), 3);
    assert_eq!(snap.total_failure(), 2);
    assert_eq!(snap.total_bytes(), 60);
}

#[test]
fn stats_connection_state_roundtrip() {
    let stats = WorkerStats::new();
    assert_eq!(stats.connection_state(), ConnectionState::Disconnected);

    stats.set_connection_state(ConnectionState::Connecting);
    assert_eq!(stats.connection_state(), ConnectionState::Connecting);

    stats.set_connection_state(ConnectionState::Connected);
    assert_eq!(stats.connection_state(), ConnectionState::Connected);

    stats.set_connection_state(ConnectionState::Disconnected);
    assert_eq!(stats.connection_state(), ConnectionState::Disconnected);
}

// ── Registry tests ─────────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn registry_register_and_enqueue() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let mut rx = reg.take_result_receiver().unwrap();

    reg.register(1, Box::new(NoopDestination::new("noop-1")), None, None, None)
        .unwrap();

    let items = make_items(3, 100);
    let outcome = reg.enqueue(1, items);
    assert!(outcome.is_accepted());

    let report = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(report.destination_id, 1);
    assert_eq!(report.results.len(), 3);
    for r in &report.results {
        assert!(r.outcome.is_success());
    }

    reg.shutdown(Duration::from_secs(5)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn registry_register_duplicate_errors() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    reg.register(1, Box::new(NoopDestination::new("a")), None, None, None)
        .unwrap();
    let err = reg
        .register(1, Box::new(NoopDestination::new("b")), None, None, None)
        .unwrap_err();
    assert!(matches!(err, RegistryError::AlreadyRegistered(1)));
    reg.shutdown(Duration::from_secs(1)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn registry_enqueue_to_unknown_returns_items() {
    let reg = DestinationRegistry::new(RegistryConfig::default());
    let items = make_items(2, 50);
    match reg.enqueue(999, items) {
        EnqueueOutcome::Rejected { items, reason } => {
            assert_eq!(reason, RejectReason::NotFound);
            assert_eq!(items.len(), 2);
        }
        _ => panic!("expected rejection"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn registry_remove_returns_shutdown_handle() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    reg.register(1, Box::new(NoopDestination::new("noop")), None, None, None)
        .unwrap();

    let handle = reg.remove(1).unwrap();
    let report = handle.complete(Duration::from_secs(5)).await;
    assert!(report.clean_exit);
    assert_eq!(report.destination_id, 1);
    assert!(!reg.is_registered(1));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn registry_remove_unknown_errors() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    assert!(matches!(reg.remove(42), Err(RegistryError::NotFound(42))));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn registry_snapshot_all_workers() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    reg.register(1, Box::new(NoopDestination::new("a")), None, None, None)
        .unwrap();
    reg.register(2, Box::new(NoopDestination::new("b")), None, None, None)
        .unwrap();

    let snapshots = reg.snapshot();
    assert_eq!(snapshots.len(), 2);
    reg.shutdown(Duration::from_secs(1)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn registry_multiple_instances_same_type() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let mut rx = reg.take_result_receiver().unwrap();

    reg.register(1, Box::new(NoopDestination::new("noop-1")), None, None, None)
        .unwrap();
    reg.register(2, Box::new(NoopDestination::new("noop-2")), None, None, None)
        .unwrap();

    reg.enqueue(1, make_items(1, 10));
    reg.enqueue(2, make_items(1, 10));

    let r1 = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    let r2 = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();

    let ids: Vec<u32> = vec![r1.destination_id, r2.destination_id];
    assert!(ids.contains(&1) && ids.contains(&2));

    reg.shutdown(Duration::from_secs(1)).await;
}

// ── Worker delivery tests ──────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn worker_delivers_and_updates_stats() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let mut rx = reg.take_result_receiver().unwrap();

    reg.register(1, Box::new(NoopDestination::new("noop")), None, None, None)
        .unwrap();

    reg.enqueue(1, make_items(5, 200));

    let report = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(report.results.len(), 5);

    tokio::time::sleep(Duration::from_millis(50)).await;
    let snap = reg.destination_snapshot(1).unwrap();
    assert_eq!(snap.confirmed_count, 5);
    assert_eq!(snap.confirmed_bytes, 1000);
    assert_eq!(snap.deliveries_attempted, 1);
    assert!(snap.worker_alive);

    reg.shutdown(Duration::from_secs(1)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn worker_queue_depth_tracks_pending() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let slow = SlowDestination::new("slow", Duration::from_millis(500));
    reg.register(1, Box::new(slow), None, None, None).unwrap();

    reg.enqueue(1, make_items(3, 100));
    reg.enqueue(1, make_items(2, 100));

    tokio::time::sleep(Duration::from_millis(50)).await;
    let snap = reg.destination_snapshot(1).unwrap();
    assert!(snap.queue_depth > 0 || snap.confirmed_count > 0);

    reg.shutdown(Duration::from_secs(5)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn worker_queue_full_rejects_items() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let slow = SlowDestination::new("slow", Duration::from_secs(10));
    reg.register(1, Box::new(slow), None, Some(5), None).unwrap();

    // Fill the queue
    assert!(reg.enqueue(1, make_items(5, 10)).is_accepted());

    // This should be rejected (queue full)
    match reg.enqueue(1, make_items(1, 10)) {
        EnqueueOutcome::Rejected { items, reason } => {
            assert_eq!(reason, RejectReason::QueueFull);
            assert_eq!(items.len(), 1);
        }
        _ => panic!("expected queue full rejection"),
    }

    reg.shutdown(Duration::from_secs(1)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn worker_byte_limit_rejects_oversized_batch() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let slow = SlowDestination::new("slow", Duration::from_secs(10));
    reg.register(1, Box::new(slow), None, Some(1000), Some(100))
        .unwrap();

    // 5 items × 50 bytes = 250 bytes > 100 byte limit
    match reg.enqueue(1, make_items(5, 50)) {
        EnqueueOutcome::Rejected { items, reason } => {
            assert_eq!(reason, RejectReason::QueueFull);
            assert_eq!(items.len(), 5);
        }
        _ => panic!("expected byte limit rejection"),
    }

    reg.shutdown(Duration::from_secs(1)).await;
}

// ── Delivery outcome preservation ──────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failing_destination_outcomes_preserved() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let mut rx = reg.take_result_receiver().unwrap();

    let failing = FailingDestination::new("fail-then-ok", 2);
    reg.register(1, Box::new(failing), None, None, None).unwrap();

    // First delivery: failures
    reg.enqueue(1, make_items(2, 10));
    let r1 = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(r1.results.iter().all(|r| matches!(
        r.outcome,
        DeliveryOutcome::RetryableFailure { .. }
    )));

    // Second delivery: still failures (fail_count < max_failures=2)
    reg.enqueue(1, make_items(2, 10));
    let r2 = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(r2.results.iter().all(|r| matches!(
        r.outcome,
        DeliveryOutcome::RetryableFailure { .. }
    )));

    // Third delivery: success (fail_count >= max_failures)
    reg.enqueue(1, make_items(2, 10));
    let r3 = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(r3.results.iter().all(|r| matches!(
        r.outcome,
        DeliveryOutcome::Confirmed { .. }
    )));

    let snap = reg.destination_snapshot(1).unwrap();
    assert_eq!(snap.retryable_failure_count, 4);
    assert_eq!(snap.confirmed_count, 2);

    reg.shutdown(Duration::from_secs(1)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rejected_items_returned_with_full_ownership() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let slow = SlowDestination::new("slow", Duration::from_secs(10));
    reg.register(1, Box::new(slow), None, Some(2), None).unwrap();

    reg.enqueue(1, make_items(2, 100));

    let rejected_items = make_items(3, 200);
    let original_addrs: Vec<String> =
        rejected_items.iter().map(|i| i.address.clone()).collect();

    match reg.enqueue(1, rejected_items) {
        EnqueueOutcome::Rejected { items, .. } => {
            let returned_addrs: Vec<String> =
                items.iter().map(|i| i.address.clone()).collect();
            assert_eq!(original_addrs, returned_addrs);
            assert_eq!(items[0].payload.len(), 200);
        }
        _ => panic!("expected rejection"),
    }

    reg.shutdown(Duration::from_secs(1)).await;
}

// ── Connection lifecycle ───────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disconnecting_destination_reconnects() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let mut rx = reg.take_result_receiver().unwrap();

    let disc = DisconnectingDestination::new("disc", 2);
    let config = WorkerConfig {
        reconnect_delay: Duration::from_millis(10),
        max_reconnect_delay: Duration::from_millis(50),
        connect_timeout: Duration::from_secs(1),
        delivery_timeout: Duration::from_secs(5),
    };
    reg.register(1, Box::new(disc), Some(config), None, None)
        .unwrap();

    // First two deliveries fail to connect
    reg.enqueue(1, make_items(1, 10));
    let r1 = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(r1.results[0].outcome.is_success() == false);

    reg.enqueue(1, make_items(1, 10));
    let r2 = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(!r2.results[0].outcome.is_success());

    // Third should succeed (connect_attempts >= fail_until)
    reg.enqueue(1, make_items(1, 10));
    let r3 = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(r3.results[0].outcome.is_success());

    reg.shutdown(Duration::from_secs(1)).await;
}

// ── Cardinality validation ─────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cardinality_fewer_outcomes_than_items() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let mut rx = reg.take_result_receiver().unwrap();

    let buggy = CardinalityBugDestination::new("too-few", 1);
    reg.register(1, Box::new(buggy), None, None, None).unwrap();

    reg.enqueue(1, make_items(3, 10));
    let report = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();

    assert_eq!(report.results.len(), 3);
    assert!(matches!(report.results[0].outcome, DeliveryOutcome::Confirmed { .. }));
    assert!(matches!(
        report.results[1].outcome,
        DeliveryOutcome::PermanentFailure { .. }
    ));
    assert!(matches!(
        report.results[2].outcome,
        DeliveryOutcome::PermanentFailure { .. }
    ));

    reg.shutdown(Duration::from_secs(1)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cardinality_more_outcomes_than_items() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let mut rx = reg.take_result_receiver().unwrap();

    let buggy = CardinalityBugDestination::new("too-many", 10);
    reg.register(1, Box::new(buggy), None, None, None).unwrap();

    reg.enqueue(1, make_items(2, 10));
    let report = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();

    assert_eq!(report.results.len(), 2);

    reg.shutdown(Duration::from_secs(1)).await;
}

// ── Graceful shutdown ──────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_drains_pending_items() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let mut rx = reg.take_result_receiver().unwrap();

    reg.register(1, Box::new(NoopDestination::new("noop")), None, None, None)
        .unwrap();

    for _ in 0..5 {
        reg.enqueue(1, make_items(2, 10));
    }

    let report = reg.shutdown(Duration::from_secs(5)).await;
    assert!(!report.deadline_exceeded);
    assert_eq!(report.destinations.len(), 1);
    assert!(report.destinations[0].clean_exit);
    assert_eq!(report.destinations[0].unresolved_items, 0);

    // Drain result channel to verify all deliveries completed
    let mut total_delivered = 0u32;
    while let Ok(Some(r)) = tokio::time::timeout(Duration::from_millis(100), rx.recv()).await {
        total_delivered += r.results.len() as u32;
    }
    assert_eq!(total_delivered, 10);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_hard_deadline_aborts_slow_workers() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());

    let slow = SlowDestination::new("very-slow", Duration::from_secs(60));
    reg.register(1, Box::new(slow), None, None, None).unwrap();

    reg.enqueue(1, make_items(1, 10));
    tokio::time::sleep(Duration::from_millis(50)).await;

    let report = reg.shutdown(Duration::from_millis(200)).await;
    assert!(report.deadline_exceeded || !report.destinations[0].clean_exit);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_rejects_new_enqueues() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    reg.register(1, Box::new(NoopDestination::new("noop")), None, None, None)
        .unwrap();

    reg.shutdown(Duration::from_secs(1)).await;

    match reg.enqueue(1, make_items(1, 10)) {
        EnqueueOutcome::Rejected { reason, .. } => {
            assert_eq!(reason, RejectReason::ShuttingDown);
        }
        _ => panic!("expected rejection after shutdown"),
    }
}

// ── Worker isolation ───────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn slow_worker_does_not_block_fast_worker() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let mut rx = reg.take_result_receiver().unwrap();

    let slow = SlowDestination::new("slow", Duration::from_secs(5));
    reg.register(1, Box::new(slow), None, None, None).unwrap();
    reg.register(2, Box::new(NoopDestination::new("fast")), None, None, None)
        .unwrap();

    reg.enqueue(1, make_items(1, 10));
    reg.enqueue(2, make_items(1, 10));

    // Fast worker should deliver almost immediately
    let start = Instant::now();
    let mut fast_delivered = false;
    for _ in 0..2 {
        if let Ok(Some(r)) =
            tokio::time::timeout(Duration::from_secs(2), rx.recv()).await
        {
            if r.destination_id == 2 {
                fast_delivered = true;
                assert!(start.elapsed() < Duration::from_secs(1));
                break;
            }
        }
    }
    assert!(fast_delivered, "fast worker should deliver before slow worker");

    reg.shutdown(Duration::from_secs(1)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remove_one_destination_while_others_continue() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let mut rx = reg.take_result_receiver().unwrap();

    reg.register(1, Box::new(NoopDestination::new("a")), None, None, None)
        .unwrap();
    reg.register(2, Box::new(NoopDestination::new("b")), None, None, None)
        .unwrap();

    let handle = reg.remove(1).unwrap();
    handle.complete(Duration::from_secs(1)).await;

    // Destination 2 still works
    reg.enqueue(2, make_items(1, 10));
    let report = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(report.destination_id, 2);

    // Destination 1 is gone
    match reg.enqueue(1, make_items(1, 10)) {
        EnqueueOutcome::Rejected { reason, .. } => {
            assert_eq!(reason, RejectReason::NotFound);
        }
        _ => panic!("expected not found"),
    }

    reg.shutdown(Duration::from_secs(1)).await;
}

// ── Delivery result reporting ──────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delivery_reports_contain_original_items() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let mut rx = reg.take_result_receiver().unwrap();

    reg.register(1, Box::new(NoopDestination::new("noop")), None, None, None)
        .unwrap();

    let items = vec![
        DeliveryItem::new("topic/a", vec![1, 2, 3], 10),
        DeliveryItem::new("topic/b", vec![4, 5], 20),
    ];
    reg.enqueue(1, items);

    let report = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
        .unwrap();

    assert_eq!(report.results[0].item.address, "topic/a");
    assert_eq!(report.results[0].item.payload, vec![1, 2, 3]);
    assert_eq!(report.results[0].item.reading_count, 10);
    assert_eq!(report.results[1].item.address, "topic/b");

    reg.shutdown(Duration::from_secs(1)).await;
}

// ── Concurrent saturation ──────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_enqueue_respects_budget() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    let slow = SlowDestination::new("slow", Duration::from_secs(30));
    reg.register(1, Box::new(slow), None, Some(10), None).unwrap();

    let mut accepted = 0u32;
    let mut rejected = 0u32;

    for _ in 0..20 {
        match reg.enqueue(1, make_items(1, 10)) {
            EnqueueOutcome::Accepted { .. } => accepted += 1,
            EnqueueOutcome::Rejected { .. } => rejected += 1,
        }
    }

    assert_eq!(accepted, 10);
    assert_eq!(rejected, 10);

    reg.shutdown(Duration::from_secs(1)).await;
}

// ── Throughput benchmark ───────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn benchmark_registry_throughput() {
    let mut reg = DestinationRegistry::new(RegistryConfig {
        result_channel_bound: 10000,
        ..RegistryConfig::default()
    });
    let mut rx = reg.take_result_receiver().unwrap();

    for i in 0..10u32 {
        reg.register(i, Box::new(NoopDestination::new(format!("noop-{i}"))), None, None, None)
            .unwrap();
    }

    let items_per_dest = 100u32;
    let start = Instant::now();

    for dest_id in 0..10u32 {
        for _ in 0..items_per_dest {
            reg.enqueue(dest_id, make_items(10, 100));
        }
    }

    let total_items = 10 * items_per_dest * 10;
    let mut received = 0u32;
    while received < total_items {
        match tokio::time::timeout(Duration::from_secs(10), rx.recv()).await {
            Ok(Some(r)) => received += r.results.len() as u32,
            _ => break,
        }
    }

    let elapsed = start.elapsed();
    eprintln!(
        "\n=== Registry Throughput Benchmark ===\n\
         Destinations: 10\n\
         Total items: {total_items}\n\
         Delivered: {received}\n\
         Time: {:.1}ms\n\
         Throughput: {:.0} items/sec",
        elapsed.as_secs_f64() * 1000.0,
        received as f64 / elapsed.as_secs_f64()
    );

    assert_eq!(received, total_items);

    reg.shutdown(Duration::from_secs(5)).await;
}

// ── Worker panic recovery ──────────────────────────────────────────────

struct PanicDestination {
    name: String,
    connected: AtomicBool,
}

impl PanicDestination {
    fn new(name: &str) -> Self {
        Self {
            name: name.to_string(),
            connected: AtomicBool::new(false),
        }
    }
}

impl Destination for PanicDestination {
    fn name(&self) -> &str { &self.name }
    fn destination_type(&self) -> &str { "panic" }
    fn connection_state(&self) -> ConnectionState {
        if self.connected.load(Ordering::Acquire) {
            ConnectionState::Connected
        } else {
            ConnectionState::Disconnected
        }
    }
    fn deliver<'a>(
        &'a self,
        _items: &'a [DeliveryItem],
    ) -> Pin<Box<dyn Future<Output = Vec<DeliveryOutcome>> + Send + 'a>> {
        Box::pin(async move {
            panic!("adapter panic in deliver");
        })
    }
    fn connect(&self) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move {
            self.connected.store(true, Ordering::Release);
            Ok(())
        })
    }
    fn disconnect(&self) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move { Ok(()) })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn worker_panic_detected_and_items_returned() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    reg.register(1, Box::new(PanicDestination::new("panic")), None, None, None)
        .unwrap();

    // Enqueue items — worker will panic processing them
    reg.enqueue(1, make_items(3, 100));

    // Wait for the worker to die
    tokio::time::sleep(Duration::from_millis(200)).await;

    // Snapshot should show worker is dead
    let snap = reg.destination_snapshot(1).unwrap();
    assert!(!snap.worker_alive);

    // Subsequent enqueue returns items with WorkerDead reason
    match reg.enqueue(1, make_items(2, 50)) {
        EnqueueOutcome::Rejected { items, reason } => {
            assert_eq!(reason, RejectReason::WorkerDead);
            assert_eq!(items.len(), 2);
        }
        _ => panic!("expected rejection for dead worker"),
    }

    reg.shutdown(Duration::from_secs(1)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn worker_panic_cleans_up_budget_reservations() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());
    reg.register(1, Box::new(PanicDestination::new("panic")), None, Some(100), None)
        .unwrap();

    // Reserve budget for 5 items
    assert!(reg.enqueue(1, make_items(5, 100)).is_accepted());

    // Wait for panic
    tokio::time::sleep(Duration::from_millis(200)).await;

    // Trigger detection: enqueue returns rejected and resets budget
    let _ = reg.enqueue(1, make_items(1, 10));

    // Budget should be reset (not leaking the original 5-item reservation)
    let snap = reg.destination_snapshot(1).unwrap();
    assert_eq!(snap.queue_depth, 0);
    assert_eq!(snap.queue_bytes, 0);

    reg.shutdown(Duration::from_secs(1)).await;
}

// ── Forced shutdown unresolved accounting ──────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forced_shutdown_reports_unresolved_items() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());

    let slow = SlowDestination::new("very-slow", Duration::from_secs(60));
    reg.register(1, Box::new(slow), None, None, None).unwrap();

    // Enqueue items — worker will be blocked in deliver
    reg.enqueue(1, make_items(3, 100));
    tokio::time::sleep(Duration::from_millis(100)).await;

    // Enqueue more (will be in channel, not yet delivered)
    reg.enqueue(1, make_items(2, 200));

    // Force shutdown with very short deadline
    let report = reg.shutdown(Duration::from_millis(100)).await;

    assert_eq!(report.destinations.len(), 1);
    let dest = &report.destinations[0];

    // Worker was aborted — budget still holds reservations for unprocessed items
    assert!(
        dest.unresolved_items > 0 || !dest.clean_exit,
        "forced shutdown should show unresolved items or unclean exit"
    );
    assert!(
        report.deadline_exceeded || !dest.clean_exit,
        "deadline should be exceeded or exit unclean"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn forced_shutdown_aborts_worker_task() {
    let mut reg = DestinationRegistry::new(RegistryConfig::default());

    let slow = SlowDestination::new("blocker", Duration::from_secs(300));
    reg.register(1, Box::new(slow), None, None, None).unwrap();
    reg.enqueue(1, make_items(1, 10));
    tokio::time::sleep(Duration::from_millis(100)).await;

    let start = Instant::now();
    let _report = reg.shutdown(Duration::from_millis(200)).await;
    let elapsed = start.elapsed();

    // Shutdown should complete near the deadline, not wait for the 300s deliver
    assert!(
        elapsed < Duration::from_secs(2),
        "shutdown took {:?}, should be near deadline",
        elapsed
    );
}

// ── Payload compatibility: native Rust pipeline wire format ──

fn make_opcua_reading(device: &str, metric: &str, value: f64) -> Value {
    json!({
        "deviceName": device,
        "metric": metric,
        "value": value,
        "quality": "GOOD",
        "timestamp": 1700000000000u64,
        "pointIdentity": {
            "normalizedName": format!("{device}/{metric}"),
            "provisionalPointId": null
        }
    })
}

#[test]
fn payload_compat_tags_format_wire_structure() {
    let readings = vec![
        make_opcua_reading("AHU-01", "SupplyAirTemp", 72.5),
        make_opcua_reading("AHU-01", "ReturnAirTemp", 68.3),
    ];
    let refs: Vec<&Value> = readings.iter().collect();
    let messages = crate::routing::format_bridge::reconstruct_messages(&refs);

    let binding = make_binding(1, 1);
    let context = BatchContext {
        endpoint_name: "opcua-server-1".into(),
        external_node_name: "building-a".into(),
        external_group_name: "hvac".into(),
        timestamp_ms: 1700000000000.0,
        timestamp_iso: Some("2023-11-14T22:13:20.000Z".into()),
        protocol: Some("opcua".into()),
        msg_id: Some("batch-001".into()),
    };

    let result = crate::routing::format_bridge::format_for_binding(
        messages, &binding, &context,
    ).expect("tags format should succeed");

    assert_eq!(result.chunks.len(), 1);
    assert_eq!(result.total_readings_input, 2);
    assert_eq!(result.successfully_chunked, 2);

    let json_str = result.chunks[0].json_string.as_ref()
        .expect("uncompressed chunk should have json_string");
    let envelope: Value = serde_json::from_str(json_str)
        .expect("chunk should be valid JSON");

    assert_eq!(envelope["node"], "building-a");
    assert_eq!(envelope["group"], "hvac");
    assert_eq!(envelope["timestamp"], 1700000000000.0_f64);

    let tags = envelope["tags"].as_array().expect("tags array");
    assert_eq!(tags.len(), 2);

    assert_eq!(tags[0]["name"], "AHU-01/SupplyAirTemp");
    assert_eq!(tags[0]["value"], 72.5);
    assert!(tags[0].get("rawName").is_some());

    assert_eq!(tags[1]["name"], "AHU-01/ReturnAirTemp");
    assert_eq!(tags[1]["value"], 68.3);
}

#[test]
fn payload_compat_ecp_format_wire_structure() {
    let readings = vec![
        make_opcua_reading("AHU-01", "SupplyAirTemp", 72.5),
    ];
    let refs: Vec<&Value> = readings.iter().collect();
    let messages = crate::routing::format_bridge::reconstruct_messages(&refs);

    let mut binding = make_binding(1, 1);
    binding.payload_format = "ecp".into();
    let context = make_context();

    let result = crate::routing::format_bridge::format_for_binding(
        messages, &binding, &context,
    ).expect("ecp format should succeed");

    assert_eq!(result.chunks.len(), 1);
    let json_str = result.chunks[0].json_string.as_ref()
        .expect("uncompressed chunk should have json_string");
    let envelope: Value = serde_json::from_str(json_str)
        .expect("chunk should be valid JSON");

    let tags = envelope["tags"].as_array().expect("tags array");
    assert_eq!(tags.len(), 1);

    assert_eq!(tags[0]["name"], "AHU-01/SupplyAirTemp");
    assert_eq!(tags[0]["value"], 72.5);
    assert!(tags[0].get("type").is_some(), "ecp must include numeric type field");
}

#[test]
fn payload_compat_bad_quality_filtered_in_ecp() {
    let readings = vec![
        make_opcua_reading("AHU-01", "SupplyAirTemp", 72.5),
        json!({
            "deviceName": "AHU-01",
            "metric": "FaultyTemp",
            "value": 0.0,
            "quality": "BAD",
            "timestamp": 1700000000000u64
        }),
    ];
    let refs: Vec<&Value> = readings.iter().collect();
    let messages = crate::routing::format_bridge::reconstruct_messages(&refs);

    let mut binding = make_binding(1, 1);
    binding.payload_format = "ecp".into();
    binding.filter_bad_quality = true;
    let context = make_context();

    let result = crate::routing::format_bridge::format_for_binding(
        messages, &binding, &context,
    ).expect("ecp with filter should succeed");

    let json_str = result.chunks[0].json_string.as_ref()
        .expect("uncompressed chunk should have json_string");
    let envelope: Value = serde_json::from_str(json_str)
        .expect("chunk should be valid JSON");
    let tags = envelope["tags"].as_array().expect("tags array");
    assert_eq!(tags.len(), 1, "BAD quality reading should be filtered out");
    assert_eq!(tags[0]["name"], "AHU-01/SupplyAirTemp");
}

#[test]
fn payload_compat_full_router_pipeline() {
    let batch = make_batch(vec![make_message(
        "opcua-server-1",
        vec![
            make_opcua_reading("AHU-01", "SupplyAirTemp", 72.5),
            make_opcua_reading("AHU-01", "ReturnAirTemp", 68.3),
            make_opcua_reading("AHU-02", "SupplyAirTemp", 71.0),
        ],
    )]);

    let bindings = vec![
        CompiledBinding::compile({
            let mut b = make_binding(1, 10);
            b.source_filter.include_devices = vec!["AHU-01".into()];
            b
        }),
        CompiledBinding::compile(make_binding(2, 20)),
    ];

    let mut router = BatchRouter::new();
    let context = BatchContext {
        endpoint_name: "opcua-server-1".into(),
        external_node_name: "site-1".into(),
        external_group_name: "hvac".into(),
        timestamp_ms: 1700000000000.0,
        timestamp_iso: None,
        protocol: Some("opcua".into()),
        msg_id: None,
    };

    let result = router.route_batch(&batch, &bindings, &context, 1_700_000_000_000);

    // Sub 1: device filter → only AHU-01 readings
    assert_eq!(result.subscriptions[0].readings_after_filter, 2);
    let br0 = result.subscriptions[0].result.as_ref().expect("sub 1 should succeed");
    assert_eq!(br0.total_readings_input, 2);

    let json0 = br0.chunks[0].json_string.as_ref().unwrap();
    let env0: Value = serde_json::from_str(json0).unwrap();
    let tags0 = env0["tags"].as_array().unwrap();
    assert_eq!(tags0.len(), 2);
    assert!(tags0.iter().all(|t| t["name"].as_str().unwrap().starts_with("AHU-01/")));

    // Sub 2: no filter → all 3 readings
    assert_eq!(result.subscriptions[1].readings_after_filter, 3);
    let br1 = result.subscriptions[1].result.as_ref().expect("sub 2 should succeed");
    assert_eq!(br1.total_readings_input, 3);

    let json1 = br1.chunks[0].json_string.as_ref().unwrap();
    let env1: Value = serde_json::from_str(json1).unwrap();
    let tags1 = env1["tags"].as_array().unwrap();
    assert_eq!(tags1.len(), 3);
}
