//! Contract tests for the publishing engine traits.
//!
//! Validates the Destination trait contract using NoopDestination and a
//! mock non-MQTT destination that simulates partial batch failures.

use crate::engine::*;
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
use std::time::Instant;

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
