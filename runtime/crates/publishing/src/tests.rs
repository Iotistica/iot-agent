//! Contract tests for the publishing engine traits.
//!
//! Validates the Destination trait contract using NoopDestination and a
//! mock non-MQTT destination that simulates partial batch failures.

use crate::engine::*;
use crate::destinations::noop::NoopDestination;
use crate::routing::*;
use crate::batching::*;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;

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
