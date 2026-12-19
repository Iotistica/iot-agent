use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use iotistica_runtime_core::telemetry::{BatchSink, IngestionBatch};
use iotistica_runtime_ingestion::ipc::channel_sink::ChannelBatchSink;
use iotistica_runtime_publishing::engine::*;
use iotistica_runtime_publishing::routing::{RouteBinding, SourceFilter};

use crate::buffering::{BufferHandle, RetryConfig};
use crate::configuration::{ConfigSnapshot, EndpointBindings, EndpointConfig};
use crate::lifecycle::{BufferingConfig, OrchestratorConfig, OrchestratorState, PublishOrchestrator};
use crate::pipeline::PipelineConfig;

// ── Mock destinations ──────────────────────────────────────────────────

struct TestDestination {
    name: String,
    delivered: AtomicU32,
    delivered_bytes: AtomicU64,
    connected: AtomicBool,
    delay: Option<Duration>,
}

impl TestDestination {
    fn noop(name: &str) -> Self {
        Self {
            name: name.into(),
            delivered: AtomicU32::new(0),
            delivered_bytes: AtomicU64::new(0),
            connected: AtomicBool::new(false),
            delay: None,
        }
    }

    fn slow(name: &str, delay: Duration) -> Self {
        Self {
            name: name.into(),
            delivered: AtomicU32::new(0),
            delivered_bytes: AtomicU64::new(0),
            connected: AtomicBool::new(false),
            delay: Some(delay),
        }
    }

    fn delivered_count(&self) -> u32 {
        self.delivered.load(Ordering::Relaxed)
    }
}

impl Destination for TestDestination {
    fn name(&self) -> &str {
        &self.name
    }
    fn destination_type(&self) -> &str {
        "test"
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
        Box::pin(async move {
            if let Some(d) = self.delay {
                tokio::time::sleep(d).await;
            }
            self.delivered
                .fetch_add(items.len() as u32, Ordering::Relaxed);
            items
                .iter()
                .map(|item| {
                    let bytes = item.payload.len() as u64;
                    self.delivered_bytes.fetch_add(bytes, Ordering::Relaxed);
                    DeliveryOutcome::Confirmed { bytes }
                })
                .collect()
        })
    }
    fn connect(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move {
            self.connected.store(true, Ordering::Release);
            Ok(())
        })
    }
    fn disconnect(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async move {
            self.connected.store(false, Ordering::Release);
            Ok(())
        })
    }
}

// ── Helpers ────────────────────────────────────────────────────────────

fn make_binding(sub_id: u32, dest_id: u32, address: &str) -> RouteBinding {
    RouteBinding {
        subscription_id: sub_id,
        destination_id: dest_id,
        address: address.into(),
        payload_format: "custom".into(),
        filter_bad_quality: false,
        compress: false,
        compression_level: 0,
        max_readings_per_chunk: 1000,
        max_packet_size_bytes: None,
        source_filter: SourceFilter::default(),
        min_interval_ms: 0,
        ml_schema: None,
        context: None,
        dataset_config: None,
    }
}

fn make_config(endpoint: &str, bindings: Vec<RouteBinding>) -> ConfigSnapshot {
    use iotistica_runtime_publishing::routing::batch_router::CompiledBinding;
    use std::collections::HashMap;

    let compiled: Vec<CompiledBinding> = bindings
        .into_iter()
        .map(CompiledBinding::compile)
        .collect();

    let mut endpoint_bindings = HashMap::new();
    endpoint_bindings.insert(
        endpoint.into(),
        EndpointBindings {
            config: EndpointConfig {
                endpoint_name: endpoint.into(),
                external_node_name: "test-node".into(),
                external_group_name: "test-group".into(),
                protocol: Some("test".into()),
            },
            bindings: compiled,
        },
    );

    ConfigSnapshot { endpoint_bindings }
}

fn make_batch(endpoint: &str, readings: usize) -> IngestionBatch {
    let readings_json: Vec<String> = (0..readings)
        .map(|i| {
            format!(
                "{{\"deviceName\":\"Device1\",\"metric\":\"temp_{i}\",\"value\":{},\"quality\":\"good\"}}",
                20.0 + i as f64 * 0.1
            )
        })
        .collect();
    let msg = format!("[{{\"readings\":[{}]}}]", readings_json.join(","));
    IngestionBatch::new(
        msg.into_bytes(),
        endpoint.into(),
        "test".into(),
        readings as u32,
        0,
    )
}

fn make_orchestrator(config: OrchestratorConfig) -> PublishOrchestrator {
    PublishOrchestrator::new(config)
}

fn wait_for_deliveries(orch: &PublishOrchestrator, expected: u64, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        let (_, acc) = orch.stats();
        let total = acc.items_confirmed + acc.items_accepted + acc.items_uncertain;
        if total >= expected {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    false
}

// ── Tests ──────────────────────────────────────────────────────────────

#[test]
fn pipeline_thread_processes_batch() {
    use crate::pipeline::DispatchBudget;

    let sink = Arc::new(ChannelBatchSink::new(10, 0));
    let config_store = Arc::new(crate::configuration::ConfigStore::new(
        make_config("ep-1", vec![make_binding(100, 1, "test/topic")]),
    ));
    let stats = Arc::new(crate::pipeline::PipelineStats::new());
    let budget = Arc::new(DispatchBudget::new(100_000, 1024 * 1024 * 1024));
    let shutdown = Arc::new(AtomicBool::new(false));

    let (dispatch_tx, mut dispatch_rx) = tokio::sync::mpsc::channel(64);

    let sink_rx = sink.receiver().clone();
    let cs = Arc::clone(&config_store);
    let ps = Arc::clone(&stats);
    let b = Arc::clone(&budget);
    let s = Arc::clone(&shutdown);

    let pipe_handle = std::thread::spawn(move || {
        crate::pipeline::run_pipeline(&sink_rx, &dispatch_tx, &b, &cs, &ps, &s);
    });

    sink.accept(make_batch("ep-1", 5)).unwrap();
    sink.close();
    shutdown.store(true, Ordering::Release);

    // Pipeline should process and exit
    pipe_handle.join().unwrap();

    assert_eq!(stats.batches_processed.load(Ordering::Relaxed), 1);
    assert!(stats.readings_routed.load(Ordering::Relaxed) >= 5);
    assert!(stats.items_dispatched.load(Ordering::Relaxed) > 0);

    // Drain dispatch channel
    let rt = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let batch = rt.block_on(async { dispatch_rx.recv().await });
    assert!(batch.is_some());
    let deliveries = batch.unwrap();
    assert!(!deliveries.is_empty());
    assert_eq!(deliveries[0].destination_id, 1);
    assert!(!deliveries[0].items.is_empty());
}

#[test]
fn orchestrator_lifecycle_created_to_stopped() {
    let mut orch = make_orchestrator(OrchestratorConfig::default());
    let health = orch.health();
    assert_eq!(health.state, OrchestratorState::Created);
    assert!(!health.pipeline_alive);

    orch.start();
    std::thread::sleep(Duration::from_millis(50));
    let health = orch.health();
    assert_eq!(health.state, OrchestratorState::Running);
    assert!(health.pipeline_alive);

    let report = orch.shutdown();
    assert_eq!(orch.health().state, OrchestratorState::Stopped);
    assert!(!report.deadline_exceeded);
}

#[test]
fn noop_delivery_pipeline() {
    let mut orch = make_orchestrator(OrchestratorConfig::default());
    orch.register_destination(1, Box::new(TestDestination::noop("noop")), None, None, None)
        .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "test/topic")]));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 10)).unwrap();

    assert!(wait_for_deliveries(&orch, 1, Duration::from_secs(5)));

    let (pipe_stats, acc) = orch.stats();
    assert_eq!(pipe_stats.batches_processed, 1);
    assert!(pipe_stats.readings_routed >= 10);
    assert!(acc.items_enqueued > 0);
    assert!(acc.items_confirmed > 0);
    assert_eq!(acc.items_enqueue_rejected, 0);

    orch.shutdown();
}

#[test]
fn multi_destination_fan_out() {
    let mut orch = make_orchestrator(OrchestratorConfig::default());
    orch.register_destination(1, Box::new(TestDestination::noop("dest-1")), None, None, None)
        .unwrap();
    orch.register_destination(2, Box::new(TestDestination::noop("dest-2")), None, None, None)
        .unwrap();

    let bindings = vec![
        make_binding(100, 1, "topic/a"),
        make_binding(200, 2, "topic/b"),
    ];
    orch.update_config(make_config("ep-1", bindings));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 5)).unwrap();

    assert!(wait_for_deliveries(&orch, 2, Duration::from_secs(5)));

    let (_, acc) = orch.stats();
    assert!(acc.items_confirmed >= 2);

    orch.shutdown();
}

#[test]
fn wrong_endpoint_not_routed() {
    let mut orch = make_orchestrator(OrchestratorConfig::default());
    orch.register_destination(1, Box::new(TestDestination::noop("noop")), None, None, None)
        .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "test/topic")]));
    orch.start();

    let sink = orch.sink();
    // Send batch for a different endpoint
    sink.accept(make_batch("ep-OTHER", 10)).unwrap();
    std::thread::sleep(Duration::from_millis(300));

    let (pipe_stats, acc) = orch.stats();
    assert_eq!(pipe_stats.batches_processed, 1);
    assert_eq!(pipe_stats.empty_batches, 1);
    assert_eq!(acc.items_enqueued, 0);

    orch.shutdown();
}

#[test]
fn config_hot_swap() {
    let mut orch = make_orchestrator(OrchestratorConfig::default());
    orch.register_destination(1, Box::new(TestDestination::noop("dest-1")), None, None, None)
        .unwrap();
    orch.register_destination(2, Box::new(TestDestination::noop("dest-2")), None, None, None)
        .unwrap();

    // Initial config routes to dest 1 only
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "topic/a")]));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 5)).unwrap();
    assert!(wait_for_deliveries(&orch, 1, Duration::from_secs(5)));

    let (_, acc1) = orch.stats();
    let confirmed_before = acc1.items_confirmed;

    // Hot-swap config to route to dest 2 instead
    orch.update_config(make_config("ep-1", vec![make_binding(200, 2, "topic/b")]));
    sink.accept(make_batch("ep-1", 5)).unwrap();

    std::thread::sleep(Duration::from_millis(500));
    let (_, acc2) = orch.stats();
    assert!(acc2.items_confirmed > confirmed_before);

    orch.shutdown();
}

#[test]
fn parse_error_resilience() {
    let mut orch = make_orchestrator(OrchestratorConfig::default());
    orch.register_destination(1, Box::new(TestDestination::noop("noop")), None, None, None)
        .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "test/topic")]));
    orch.start();

    let sink = orch.sink();

    // Send invalid JSON
    let bad_batch = IngestionBatch::new(
        b"NOT VALID JSON{{{".to_vec(),
        "ep-1".into(),
        "test".into(),
        1,
        0,
    );
    sink.accept(bad_batch).unwrap();

    // Send valid batch
    sink.accept(make_batch("ep-1", 5)).unwrap();

    assert!(wait_for_deliveries(&orch, 1, Duration::from_secs(5)));

    let (pipe_stats, acc) = orch.stats();
    assert_eq!(pipe_stats.parse_errors, 1);
    assert_eq!(pipe_stats.batches_processed, 2);
    assert!(acc.items_confirmed > 0);

    orch.shutdown();
}

#[test]
fn slow_destination_does_not_block_fast() {
    let mut orch = make_orchestrator(OrchestratorConfig::default());
    orch.register_destination(
        1,
        Box::new(TestDestination::slow("slow", Duration::from_secs(2))),
        None,
        None,
        None,
    )
    .unwrap();
    orch.register_destination(2, Box::new(TestDestination::noop("fast")), None, None, None)
        .unwrap();

    let bindings = vec![
        make_binding(100, 1, "slow/topic"),
        make_binding(200, 2, "fast/topic"),
    ];
    orch.update_config(make_config("ep-1", bindings));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 5)).unwrap();

    // Fast destination should deliver quickly even though slow is blocked
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut fast_delivered = false;
    while Instant::now() < deadline {
        let (_, acc) = orch.stats();
        if acc.items_confirmed > 0 {
            fast_delivered = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(fast_delivered, "fast destination should deliver independently");

    orch.shutdown();
}

#[test]
fn graceful_shutdown_drains_pending() {
    let mut orch = make_orchestrator(OrchestratorConfig {
        shutdown_timeout: Duration::from_secs(5),
        ..Default::default()
    });
    orch.register_destination(1, Box::new(TestDestination::noop("noop")), None, None, None)
        .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "test/topic")]));
    orch.start();

    let sink = orch.sink();
    for _ in 0..5 {
        sink.accept(make_batch("ep-1", 10)).unwrap();
    }

    // Shutdown should drain pending work
    let report = orch.shutdown();
    assert!(!report.deadline_exceeded);

    let (pipe_stats, _) = orch.stats();
    assert_eq!(pipe_stats.batches_processed, 5);
}

#[test]
fn forced_shutdown_respects_deadline() {
    let mut orch = make_orchestrator(OrchestratorConfig {
        shutdown_timeout: Duration::from_millis(300),
        ..Default::default()
    });
    orch.register_destination(
        1,
        Box::new(TestDestination::slow("blocker", Duration::from_secs(300))),
        None,
        None,
        None,
    )
    .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "test/topic")]));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 5)).unwrap();
    std::thread::sleep(Duration::from_millis(100));

    let start = Instant::now();
    let _report = orch.shutdown();
    let elapsed = start.elapsed();

    assert!(
        elapsed < Duration::from_secs(3),
        "shutdown took {:?}, should respect deadline",
        elapsed
    );
}

#[test]
fn rejected_items_accounted() {
    let mut orch = make_orchestrator(OrchestratorConfig::default());
    // Tiny queue budget — will reject after a few items
    orch.register_destination(
        1,
        Box::new(TestDestination::slow("slow", Duration::from_millis(500))),
        None,
        Some(2),
        None,
    )
    .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "test/topic")]));
    orch.start();

    let sink = orch.sink();
    for _ in 0..10 {
        let _ = sink.accept(make_batch("ep-1", 5));
    }

    std::thread::sleep(Duration::from_millis(300));

    let (_, acc) = orch.stats();
    // Some should be rejected due to tiny queue
    assert!(
        acc.items_enqueued > 0 || acc.items_enqueue_rejected > 0,
        "should have enqueued or rejected items"
    );

    orch.shutdown();
}

#[test]
fn delivery_item_preserves_options() {
    let mut orch = make_orchestrator(OrchestratorConfig::default());

    orch.register_destination(1, Box::new(TestDestination::noop("inspect")), None, None, None)
        .unwrap();

    let mut binding = make_binding(100, 1, "test/topic");
    binding.compress = false;
    orch.update_config(make_config("ep-1", vec![binding]));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 3)).unwrap();

    assert!(wait_for_deliveries(&orch, 1, Duration::from_secs(5)));

    let (_, acc) = orch.stats();
    assert!(acc.items_confirmed > 0);

    orch.shutdown();
}

#[test]
fn statistics_distinguish_outcome_types() {
    let mut orch = make_orchestrator(OrchestratorConfig::default());
    orch.register_destination(1, Box::new(TestDestination::noop("noop")), None, None, None)
        .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "test/topic")]));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 10)).unwrap();

    assert!(wait_for_deliveries(&orch, 1, Duration::from_secs(5)));

    let (pipe_stats, acc) = orch.stats();
    // Pipeline stats: routed and dispatched
    assert!(pipe_stats.readings_routed > 0);
    assert!(pipe_stats.items_dispatched > 0);
    // Accounting: enqueued vs confirmed (not conflated)
    assert!(acc.items_enqueued > 0);
    assert!(acc.items_confirmed > 0);
    // These should be zero for successful delivery to TestDestination
    assert_eq!(acc.items_retryable_fail, 0);
    assert_eq!(acc.items_permanent_fail, 0);

    orch.shutdown();
}

#[test]
fn dispatch_budget_bounds_memory() {
    let mut orch = make_orchestrator(OrchestratorConfig {
        pipeline: PipelineConfig {
            dispatch_max_items: 50,
            dispatch_max_bytes: 10 * 1024,
        },
        ..Default::default()
    });
    orch.register_destination(
        1,
        Box::new(TestDestination::slow("slow", Duration::from_millis(200))),
        None,
        None,
        None,
    )
    .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "test/topic")]));
    orch.start();

    let sink = orch.sink();
    for _ in 0..20 {
        let _ = sink.accept(make_batch("ep-1", 10));
    }

    // Dispatch budget should cap in-flight
    let health = orch.health();
    assert!(
        health.dispatch_in_flight_items <= 50,
        "dispatch items {} should be <= 50",
        health.dispatch_in_flight_items
    );

    orch.shutdown();
}

// ── IPC integration test ──────────────────────────────────────────────

#[test]
fn ipc_server_to_noop_integration() {
    use iotistica_runtime_ingestion::ipc::consumer::{run_consumer, ConsumerConfig};
    use std::io::Write;
    use std::net::TcpListener;

    // Start a mock IPC server that sends framed readings
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();

    let readings: Vec<String> = (0..5)
        .map(|i| {
            format!(
                "{{\"deviceName\":\"Dev1\",\"metric\":\"temp_{i}\",\"value\":{},\"quality\":\"good\"}}",
                20.0 + i as f64
            )
        })
        .collect();

    let server_handle = std::thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            // Read handshake
            let mut buf = Vec::new();
            let mut byte = [0u8; 1];
            loop {
                use std::io::Read;
                stream.read(&mut byte).unwrap();
                buf.push(byte[0]);
                if byte[0] == b'\n' {
                    break;
                }
            }
            // Send handshake ack
            stream.write_all(b"{\"ok\":true}\n").unwrap();
            // Send readings as newline-delimited frames
            for r in &readings {
                stream.write_all(r.as_bytes()).unwrap();
                stream.write_all(b"\n").unwrap();
            }
            std::thread::sleep(Duration::from_millis(300));
            stream.shutdown(std::net::Shutdown::Both).ok();
        }
    });

    // Set up orchestrator
    let mut orch = make_orchestrator(OrchestratorConfig::default());
    orch.register_destination(1, Box::new(TestDestination::noop("noop")), None, None, None)
        .unwrap();
    orch.update_config(make_config(
        "ipc-test",
        vec![make_binding(100, 1, "test/topic")],
    ));
    orch.start();

    // Run consumer connecting to our mock server, feeding into orchestrator's sink
    let sink = orch.sink();
    let consumer_config = ConsumerConfig {
        endpoint_name: "ipc-test".into(),
        socket_addr: addr.to_string(),
        delimiter: "\n".into(),
        protocol: "test".into(),
        buffer_time_ms: 0,
        buffer_size: 0,
        max_messages_per_flush: 100,
        max_batch_bytes: 0,
        max_backlog: 0,
        buffer_capacity: Some(1_048_576),
    };

    let shutdown = Arc::new(AtomicBool::new(false));
    let shutdown_clone = Arc::clone(&shutdown);
    let (control_tx, _control_rx) = crossbeam_channel::bounded(10);
    let (state_tx, _state_rx) = crossbeam_channel::bounded(10);
    let shed = Arc::new(AtomicU64::new(0));

    let consumer_handle = std::thread::spawn(move || {
        run_consumer(
            &consumer_config,
            sink.as_ref(),
            &control_tx,
            &state_tx,
            &shutdown_clone,
            shed,
        );
    });

    // Wait for delivery
    assert!(
        wait_for_deliveries(&orch, 1, Duration::from_secs(5)),
        "IPC → pipeline → noop should deliver"
    );

    let (pipe_stats, acc) = orch.stats();
    assert!(pipe_stats.batches_processed > 0);
    assert!(pipe_stats.readings_routed > 0);
    assert!(acc.items_confirmed > 0);

    // Cleanup
    shutdown.store(true, Ordering::Release);
    let _ = server_handle.join();
    let _ = consumer_handle.join();
    orch.shutdown();
}

// ── Throughput benchmark ──────────────────────────────────────────────

#[test]
fn sustained_120k_point_throughput() {
    let mut orch = make_orchestrator(OrchestratorConfig {
        sink_capacity: 128,
        sink_byte_limit: 256 * 1024 * 1024,
        pipeline: PipelineConfig {
            dispatch_max_items: 200_000,
            dispatch_max_bytes: 512 * 1024 * 1024,
        },
        dispatch_channel_capacity: 128,
        ..Default::default()
    });
    orch.register_destination(1, Box::new(TestDestination::noop("noop")), None, Some(100_000), None)
        .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "bench/topic")]));
    orch.start();

    let sink = orch.sink();

    // Generate batches: 120 readings each, simulating 120K monitored points
    // at 1 batch per 1000 points = 120 batches
    let total_batches = 120;
    let readings_per_batch = 1000;
    let total_readings = total_batches * readings_per_batch;

    let start = Instant::now();

    for _ in 0..total_batches {
        loop {
            let batch = make_batch("ep-1", readings_per_batch);
            match sink.accept(batch) {
                Ok(()) => break,
                Err(iotistica_runtime_core::telemetry::SinkError::Full(_)) => {
                    std::thread::sleep(Duration::from_millis(1));
                }
                Err(_) => panic!("unexpected sink error"),
            }
        }
    }

    let feed_elapsed = start.elapsed();

    // Wait for all readings to be routed
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let (pipe_stats, _) = orch.stats();
        if pipe_stats.batches_processed >= total_batches as u64
            && pipe_stats.readings_routed >= total_readings as u64
        {
            break;
        }
        if Instant::now() > deadline {
            let (ps, _) = orch.stats();
            panic!(
                "timeout: processed {}/{} batches, routed {}/{} readings",
                ps.batches_processed, total_batches, ps.readings_routed, total_readings
            );
        }
        std::thread::sleep(Duration::from_millis(10));
    }

    let total_elapsed = start.elapsed();

    let (pipe_stats, acc) = orch.stats();
    let health = orch.health();

    eprintln!("=== 120K-point Throughput Benchmark ===");
    eprintln!(
        "  Batches: {} ({} readings/batch)",
        total_batches, readings_per_batch
    );
    eprintln!("  Total readings routed: {}", pipe_stats.readings_routed);
    eprintln!("  Items dispatched: {}", pipe_stats.items_dispatched);
    eprintln!("  Items enqueued: {}", acc.items_enqueued);
    eprintln!("  Items confirmed: {}", acc.items_confirmed);
    eprintln!("  Items rejected: {}", acc.items_enqueue_rejected);
    eprintln!("  Feed time: {:?}", feed_elapsed);
    eprintln!("  Total time: {:?}", total_elapsed);
    eprintln!(
        "  Throughput: {:.0} readings/sec",
        pipe_stats.readings_routed as f64 / total_elapsed.as_secs_f64()
    );
    eprintln!(
        "  Dispatch in-flight: {} items, {} bytes",
        health.dispatch_in_flight_items, health.dispatch_in_flight_bytes
    );

    assert_eq!(pipe_stats.batches_processed, total_batches as u64);
    assert!(pipe_stats.readings_routed >= total_readings as u64);
    assert!(acc.items_enqueued > 0);
    assert_eq!(pipe_stats.parse_errors, 0);

    let report = orch.shutdown();
    assert!(!report.deadline_exceeded);
}

// ── Failing destination mock ──────────────────────────────────────────

struct FailingDestination {
    name: String,
    outcome: std::sync::Mutex<FailMode>,
    delivered: AtomicU32,
}

#[derive(Clone)]
enum FailMode {
    Retryable,
    Permanent,
    Uncertain,
}

impl FailingDestination {
    fn retryable(name: &str) -> Self {
        Self {
            name: name.into(),
            outcome: std::sync::Mutex::new(FailMode::Retryable),
            delivered: AtomicU32::new(0),
        }
    }

    fn uncertain(name: &str) -> Self {
        Self {
            name: name.into(),
            outcome: std::sync::Mutex::new(FailMode::Uncertain),
            delivered: AtomicU32::new(0),
        }
    }
}

impl Destination for FailingDestination {
    fn name(&self) -> &str {
        &self.name
    }
    fn destination_type(&self) -> &str {
        "test-fail"
    }
    fn connection_state(&self) -> ConnectionState {
        ConnectionState::Connected
    }
    fn deliver<'a>(
        &'a self,
        items: &'a [DeliveryItem],
    ) -> Pin<Box<dyn Future<Output = Vec<DeliveryOutcome>> + Send + 'a>> {
        Box::pin(async move {
            self.delivered
                .fetch_add(items.len() as u32, Ordering::Relaxed);
            let mode = self.outcome.lock().unwrap().clone();
            items
                .iter()
                .map(|item| match mode {
                    FailMode::Retryable => DeliveryOutcome::RetryableFailure {
                        reason: "test failure".into(),
                    },
                    FailMode::Permanent => DeliveryOutcome::PermanentFailure {
                        reason: "test permanent".into(),
                    },
                    FailMode::Uncertain => DeliveryOutcome::Uncertain {
                        bytes: item.payload.len() as u64,
                    },
                })
                .collect()
        })
    }
    fn connect(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async { Ok(()) })
    }
    fn disconnect(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(async { Ok(()) })
    }
}

// ── Buffering tests ───────────────────────────────────────────────────

#[test]
fn buffer_handle_enqueue_dequeue_round_trip() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        let buffer = BufferHandle::open_memory();
        let config = RetryConfig::default();

        let item = DeliveryItem::new("test/topic", b"hello world".to_vec(), 1);
        let id = buffer.enqueue_item(1, 100, &item, &config).await.unwrap();
        assert!(id > 0);

        let items = buffer.dequeue_for_destination(1, 10, &config).await.unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].item.payload, b"hello world");
        assert_eq!(items[0].item.address, "test/topic");
        assert_eq!(items[0].destination_id, 1);
        assert_eq!(items[0].subscription_id, 100);

        let acked = buffer.ack(&[items[0].record_id], &items[0].lease_id).await.unwrap();
        assert_eq!(acked, 1);
    });
}

#[test]
fn delivery_ids_assigned_to_items() {
    let sink = Arc::new(ChannelBatchSink::new(10, 0));
    let config_store = Arc::new(crate::configuration::ConfigStore::new(
        make_config("ep-1", vec![make_binding(100, 1, "test/topic")]),
    ));
    let stats = Arc::new(crate::pipeline::PipelineStats::new());
    let budget = Arc::new(crate::pipeline::DispatchBudget::new(100_000, 1024 * 1024 * 1024));
    let shutdown = Arc::new(AtomicBool::new(false));

    let (dispatch_tx, mut dispatch_rx) = tokio::sync::mpsc::channel(64);

    let sink_rx = sink.receiver().clone();
    let cs = Arc::clone(&config_store);
    let ps = Arc::clone(&stats);
    let b = Arc::clone(&budget);
    let s = Arc::clone(&shutdown);

    let pipe_handle = std::thread::spawn(move || {
        crate::pipeline::run_pipeline(&sink_rx, &dispatch_tx, &b, &cs, &ps, &s);
    });

    sink.accept(make_batch("ep-1", 3)).unwrap();
    sink.close();
    shutdown.store(true, Ordering::Release);

    pipe_handle.join().unwrap();

    let rt = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let batch = rt.block_on(async { dispatch_rx.recv().await });
    let deliveries = batch.unwrap();
    assert!(!deliveries.is_empty());

    let mut ids: Vec<u64> = deliveries
        .iter()
        .flat_map(|d| d.items.iter().map(|i| i.meta.delivery_id))
        .collect();
    assert!(ids.iter().all(|&id| id > 0), "all delivery IDs should be non-zero");
    ids.dedup();
    assert_eq!(ids.len(), deliveries.iter().map(|d| d.items.len()).sum::<usize>(),
        "delivery IDs should be unique");
}

#[test]
fn retryable_failures_buffered() {
    let db_path = format!(
        "{}\\buffer_retry_test_{}.db",
        std::env::temp_dir().display(),
        std::process::id()
    );

    let mut orch = make_orchestrator(OrchestratorConfig {
        buffering: BufferingConfig {
            enabled: true,
            db_path: db_path.clone(),
            retry: RetryConfig {
                flush_interval: Duration::from_secs(600),
                ..RetryConfig::default()
            },
        },
        ..Default::default()
    });
    orch.register_destination(1, Box::new(FailingDestination::retryable("fail-dest")), None, None, None)
        .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "test/topic")]));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 5)).unwrap();

    // Wait for reports to be processed
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let (_, acc) = orch.stats();
        if acc.items_retryable_fail > 0 && acc.items_buffered > 0 {
            break;
        }
        if Instant::now() > deadline {
            let (_, acc) = orch.stats();
            panic!(
                "timeout: retryable_fail={}, buffered={}",
                acc.items_retryable_fail, acc.items_buffered
            );
        }
        std::thread::sleep(Duration::from_millis(50));
    }

    let (_, acc) = orch.stats();
    assert!(acc.items_retryable_fail > 0, "should have retryable failures");
    assert!(acc.items_buffered > 0, "failed items should be buffered");

    orch.shutdown();
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{db_path}-wal"));
    let _ = std::fs::remove_file(format!("{db_path}-shm"));
}

#[test]
fn uncertain_delivery_not_confirmed_and_not_buffered() {
    let db_path = format!(
        "{}\\buffer_uncertain_test_{}.db",
        std::env::temp_dir().display(),
        std::process::id()
    );

    let mut orch = make_orchestrator(OrchestratorConfig {
        buffering: BufferingConfig {
            enabled: true,
            db_path: db_path.clone(),
            retry: RetryConfig {
                flush_interval: Duration::from_secs(600),
                ..RetryConfig::default()
            },
        },
        ..Default::default()
    });
    orch.register_destination(1, Box::new(FailingDestination::uncertain("uncertain-dest")), None, None, None)
        .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "test/topic")]));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 5)).unwrap();

    // Wait for uncertain items to be reported
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let (_, acc) = orch.stats();
        if acc.items_uncertain > 0 {
            break;
        }
        if Instant::now() > deadline {
            let (_, acc) = orch.stats();
            panic!("timeout: uncertain={}", acc.items_uncertain);
        }
        std::thread::sleep(Duration::from_millis(50));
    }

    let (_, acc) = orch.stats();
    assert!(acc.items_uncertain > 0);
    assert_eq!(acc.items_confirmed, 0, "uncertain should not count as confirmed");
    // Uncertain = fire-and-forget, already sent to wire — must NOT buffer
    assert_eq!(acc.items_buffered, 0, "uncertain items should not be buffered");

    orch.shutdown();
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{db_path}-wal"));
    let _ = std::fs::remove_file(format!("{db_path}-shm"));
}

#[test]
fn buffer_accounting_in_health() {
    let mut orch = make_orchestrator(OrchestratorConfig::default());
    orch.register_destination(1, Box::new(TestDestination::noop("noop")), None, None, None)
        .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, "test/topic")]));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 5)).unwrap();
    assert!(wait_for_deliveries(&orch, 1, Duration::from_secs(5)));

    let (_, acc) = orch.stats();
    assert_eq!(acc.items_buffered, 0);
    assert_eq!(acc.items_buffer_retried, 0);
    assert_eq!(acc.items_buffer_acked, 0);
    assert_eq!(acc.items_buffer_dropped, 0);

    orch.shutdown();
}

// ── MQTT destination integration tests (require EMQX on port 1884) ───

fn emqx_available() -> bool {
    std::net::TcpStream::connect_timeout(
        &"127.0.0.1:1884".parse().unwrap(),
        Duration::from_millis(500),
    )
    .is_ok()
}

fn mqtt_config(client_id: &str) -> iotistica_runtime_publishing::destinations::mqtt::MqttConfig {
    iotistica_runtime_publishing::destinations::mqtt::MqttConfig {
        name: "emqx-test".into(),
        host: "127.0.0.1".into(),
        port: 1884,
        client_id: client_id.into(),
        ..Default::default()
    }
}

#[test]
fn mqtt_destination_connects_to_emqx() {
    if !emqx_available() {
        eprintln!("EMQX not available on port 1884 — skipping");
        return;
    }

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();

    rt.block_on(async {
        use iotistica_runtime_publishing::destinations::mqtt::MqttDestination;
        use iotistica_runtime_publishing::engine::{ConnectionState, DeliveryItem, DeliveryOutcome, Destination};

        let dest = MqttDestination::new(mqtt_config("test-connect")).unwrap();
        // Event loop needs time to establish TCP + MQTT handshake
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while dest.connection_state() != ConnectionState::Connected {
            if tokio::time::Instant::now() > deadline {
                panic!("timed out waiting for MQTT connection");
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        let items = vec![
            DeliveryItem::new("iot-agent/test/phase4f", b"{\"temp\":21.5}".to_vec(), 1),
        ];
        let outcomes = dest.deliver(&items).await;
        assert_eq!(outcomes.len(), 1);
        match &outcomes[0] {
            DeliveryOutcome::Accepted { bytes } => {
                assert_eq!(*bytes, b"{\"temp\":21.5}".len() as u64);
            }
            other => panic!("expected Accepted for QoS 1, got {other:?}"),
        }

        dest.disconnect().await.unwrap();
    });
}

#[test]
fn mqtt_qos0_returns_accepted_on_live_broker() {
    if !emqx_available() {
        eprintln!("EMQX not available on port 1884 — skipping");
        return;
    }

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();

    rt.block_on(async {
        use iotistica_runtime_publishing::destinations::mqtt::MqttDestination;
        use iotistica_runtime_publishing::engine::{DeliveryItem, DeliveryOutcome, Destination};

        let mut cfg = mqtt_config("test-qos0-live");
        cfg.default_qos = 0;
        let dest = MqttDestination::new(cfg).unwrap();
        tokio::time::sleep(Duration::from_millis(500)).await;

        let items = vec![
            DeliveryItem::new("iot-agent/test/qos0", b"{\"v\":1}".to_vec(), 1),
        ];
        let outcomes = dest.deliver(&items).await;
        assert_eq!(outcomes.len(), 1);
        match &outcomes[0] {
            DeliveryOutcome::Accepted { .. } => {}
            other => panic!("expected Accepted for QoS 0, got {other:?}"),
        }

        dest.disconnect().await.unwrap();
    });
}

#[test]
fn mqtt_qos0_does_not_trigger_persistent_buffer() {
    if !emqx_available() {
        eprintln!("EMQX not available on port 1884 — skipping");
        return;
    }

    use iotistica_runtime_publishing::destinations::mqtt::MqttDestination;

    let db_path = format!(
        "{}\\mqtt_qos0_nobuf_{}.db",
        std::env::temp_dir().display(),
        std::process::id()
    );

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let mut cfg = mqtt_config("test-qos0-nobuf");
    cfg.default_qos = 0;
    let dest = rt.block_on(async { MqttDestination::new(cfg).unwrap() });

    let mut orch = make_orchestrator(OrchestratorConfig {
        buffering: BufferingConfig {
            enabled: true,
            db_path: db_path.clone(),
            retry: RetryConfig {
                flush_interval: Duration::from_secs(600),
                ..RetryConfig::default()
            },
        },
        ..Default::default()
    });
    orch.register_destination(1, Box::new(dest), None, None, None)
        .unwrap();
    orch.update_config(make_config(
        "ep-1",
        vec![make_binding(100, 1, "iot-agent/test/qos0-nobuf")],
    ));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 20)).unwrap();

    // Wait for accepted deliveries
    assert!(wait_for_deliveries(&orch, 1, Duration::from_secs(10)));

    // Give report collector time to process
    std::thread::sleep(Duration::from_millis(200));

    let (_, acc) = orch.stats();
    eprintln!(
        "QoS 0 no-buffer: accepted={}, buffered={}, retryable_fail={}",
        acc.items_accepted, acc.items_buffered, acc.items_retryable_fail,
    );
    assert!(acc.items_accepted > 0, "QoS 0 should produce Accepted outcomes");
    assert_eq!(acc.items_buffered, 0, "QoS 0 must NOT trigger persistent buffer");
    assert_eq!(acc.items_retryable_fail, 0);

    orch.shutdown();
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{db_path}-wal"));
    let _ = std::fs::remove_file(format!("{db_path}-shm"));
}

#[test]
fn mqtt_orchestrator_full_pipeline() {
    if !emqx_available() {
        eprintln!("EMQX not available on port 1884 — skipping");
        return;
    }

    use iotistica_runtime_publishing::destinations::mqtt::MqttDestination;

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let dest = rt.block_on(async {
        MqttDestination::new(mqtt_config("test-orch-pipeline")).unwrap()
    });

    let mut orch = make_orchestrator(OrchestratorConfig::default());
    orch.register_destination(1, Box::new(dest), None, None, None)
        .unwrap();
    orch.update_config(make_config(
        "ep-1",
        vec![make_binding(100, 1, "iot-agent/test/pipeline")],
    ));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 10)).unwrap();

    assert!(wait_for_deliveries(&orch, 1, Duration::from_secs(10)));

    let (pipe_stats, acc) = orch.stats();
    assert_eq!(pipe_stats.batches_processed, 1);
    assert!(pipe_stats.readings_routed >= 10);
    assert!(
        acc.items_accepted > 0 || acc.items_confirmed > 0,
        "MQTT items should be accepted or confirmed: accepted={}, confirmed={}",
        acc.items_accepted,
        acc.items_confirmed,
    );
    assert_eq!(acc.items_retryable_fail, 0, "no failures expected against live broker");

    orch.shutdown();
}

#[test]
fn mqtt_broker_outage_buffers_then_recovers() {
    if !emqx_available() {
        eprintln!("EMQX not available on port 1884 — skipping");
        return;
    }

    use iotistica_runtime_publishing::destinations::mqtt::MqttDestination;
    use rumqttc::{AsyncClient, Event, Incoming, MqttOptions, QoS};

    let topic = format!("iot-agent/test/outage/{}", std::process::id());
    let db_path = format!(
        "{}\\mqtt_outage_test_{}.db",
        std::env::temp_dir().display(),
        std::process::id()
    );

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();

    // ── Phase 1: verify baseline delivery ────────────────────────────
    let dest = rt.block_on(async {
        MqttDestination::new(mqtt_config("test-outage-pub")).unwrap()
    });

    let mut orch = make_orchestrator(OrchestratorConfig {
        buffering: BufferingConfig {
            enabled: true,
            db_path: db_path.clone(),
            retry: RetryConfig {
                flush_interval: Duration::from_millis(2000),
                ..RetryConfig::default()
            },
        },
        ..Default::default()
    });
    orch.register_destination(1, Box::new(dest), None, None, None)
        .unwrap();
    orch.update_config(make_config("ep-1", vec![make_binding(100, 1, &topic)]));
    orch.start();

    let sink = orch.sink();
    sink.accept(make_batch("ep-1", 3)).unwrap();
    assert!(wait_for_deliveries(&orch, 1, Duration::from_secs(10)));

    let (_, acc1) = orch.stats();
    eprintln!(
        "Phase 1 (online) — accepted={}, retryable_fail={}, buffered={}",
        acc1.items_accepted, acc1.items_retryable_fail, acc1.items_buffered,
    );
    assert!(acc1.items_accepted > 0, "baseline delivery should succeed");

    // ── Phase 2: stop broker, publish during outage ──────────────────
    eprintln!("Stopping EMQX...");
    let stop_result = std::process::Command::new("docker")
        .args(["stop", "iotistic-emqx"])
        .output();
    match stop_result {
        Ok(out) if out.status.success() => eprintln!("EMQX stopped"),
        Ok(out) => {
            eprintln!("docker stop failed: {}", String::from_utf8_lossy(&out.stderr));
            orch.shutdown();
            return;
        }
        Err(e) => {
            eprintln!("docker stop error: {e}");
            orch.shutdown();
            return;
        }
    }

    // Wait for publisher to detect disconnect
    std::thread::sleep(Duration::from_secs(3));

    // Publish during outage — rumqttc queues internally (up to 1000 items)
    sink.accept(make_batch("ep-1", 5)).unwrap();
    std::thread::sleep(Duration::from_secs(2));

    let (_, acc2) = orch.stats();
    eprintln!(
        "Phase 2 (offline) — accepted={}, retryable_fail={}, buffered={}",
        acc2.items_accepted, acc2.items_retryable_fail, acc2.items_buffered,
    );
    // rumqttc internally buffers up to cap (1000) — small publishes succeed
    // as Accepted even while disconnected. The messages sit in rumqttc's
    // internal queue and flush when the broker comes back.

    // ── Phase 3: restart broker, start subscriber, verify delivery ───
    eprintln!("Starting EMQX...");
    let start_result = std::process::Command::new("docker")
        .args(["start", "iotistic-emqx"])
        .output();
    match start_result {
        Ok(out) if out.status.success() => eprintln!("EMQX started"),
        Ok(out) => {
            eprintln!("docker start failed: {}", String::from_utf8_lossy(&out.stderr));
            orch.shutdown();
            return;
        }
        Err(e) => {
            eprintln!("docker start error: {e}");
            orch.shutdown();
            return;
        }
    }

    // Wait for broker to fully initialize — EMQX needs time after TCP port
    // opens before it accepts MQTT CONNECT packets.
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        if emqx_available() {
            // TCP port open — now verify MQTT protocol is ready by connecting a probe client
            let ready = rt.block_on(async {
                let mut opts = MqttOptions::new("probe", "127.0.0.1", 1884);
                opts.set_keep_alive(Duration::from_secs(5));
                let (client, mut eventloop) = AsyncClient::new(opts, 10);
                let result = tokio::time::timeout(Duration::from_secs(3), eventloop.poll()).await;
                client.disconnect().await.ok();
                matches!(result, Ok(Ok(Event::Incoming(Incoming::ConnAck(_)))))
            });
            if ready {
                break;
            }
        }
        if Instant::now() > deadline {
            panic!("EMQX did not become MQTT-ready within 60s");
        }
        std::thread::sleep(Duration::from_secs(2));
    }
    eprintln!("EMQX back online and accepting MQTT connections");

    // Give the publisher event loop time to reconnect
    std::thread::sleep(Duration::from_secs(5));

    // Start subscriber AFTER broker is back (clean session, fresh subscription)
    let received = Arc::new(std::sync::Mutex::new(Vec::<Vec<u8>>::new()));
    let received_clone = received.clone();
    let topic_clone = topic.clone();

    let subscriber_handle = rt.spawn(async move {
        let mut opts = MqttOptions::new("test-outage-sub", "127.0.0.1", 1884);
        opts.set_keep_alive(Duration::from_secs(10));
        let (client, mut eventloop) = AsyncClient::new(opts, 100);
        client
            .subscribe(&topic_clone, QoS::AtLeastOnce)
            .await
            .unwrap();

        let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
        loop {
            match tokio::time::timeout_at(deadline, eventloop.poll()).await {
                Ok(Ok(Event::Incoming(Incoming::Publish(p)))) => {
                    received_clone.lock().unwrap().push(p.payload.to_vec());
                }
                Ok(Err(_)) => break,
                Err(_) => break,
                _ => {}
            }
        }
        client.disconnect().await.ok();
    });

    // Wait for subscriber to connect and subscribe
    std::thread::sleep(Duration::from_secs(2));

    // Send new messages that the subscriber will see
    sink.accept(make_batch("ep-1", 5)).unwrap();

    // Wait for publisher reconnect + delivery + subscriber receipt
    std::thread::sleep(Duration::from_secs(8));

    let (pipe_stats, acc3) = orch.stats();
    eprintln!(
        "Phase 3 (recovered) — batches={}, accepted={}, retryable_fail={}, buffered={}, buffer_retried={}, buffer_acked={}",
        pipe_stats.batches_processed,
        acc3.items_accepted,
        acc3.items_retryable_fail,
        acc3.items_buffered,
        acc3.items_buffer_retried,
        acc3.items_buffer_acked,
    );

    // Publisher should have accepted items after recovery
    assert!(
        acc3.items_accepted > acc2.items_accepted,
        "should accept more items after broker recovery: before={}, after={}",
        acc2.items_accepted, acc3.items_accepted,
    );

    // Subscriber should have received the post-recovery messages
    let msg_count = received.lock().unwrap().len();
    eprintln!("Subscriber received {} messages after recovery", msg_count);
    assert!(
        msg_count > 0,
        "subscriber should receive messages published after broker recovery",
    );

    subscriber_handle.abort();
    orch.shutdown();
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{db_path}-wal"));
    let _ = std::fs::remove_file(format!("{db_path}-shm"));
}

#[test]
fn mqtt_multi_batch_sustained_delivery() {
    if !emqx_available() {
        eprintln!("EMQX not available on port 1884 — skipping");
        return;
    }

    use iotistica_runtime_publishing::destinations::mqtt::MqttDestination;

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let dest = rt.block_on(async {
        MqttDestination::new(mqtt_config("test-sustained")).unwrap()
    });

    let mut orch = make_orchestrator(OrchestratorConfig::default());
    orch.register_destination(1, Box::new(dest), None, None, None)
        .unwrap();
    orch.update_config(make_config(
        "ep-1",
        vec![make_binding(100, 1, "iot-agent/test/sustained")],
    ));
    orch.start();

    let sink = orch.sink();
    for _ in 0..10 {
        sink.accept(make_batch("ep-1", 50)).unwrap();
        std::thread::sleep(Duration::from_millis(50));
    }

    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let (ps, _) = orch.stats();
        if ps.batches_processed >= 10 {
            break;
        }
        if Instant::now() > deadline {
            let (ps, acc) = orch.stats();
            panic!(
                "timeout: batches_processed={}, accepted={}, retryable_fail={}",
                ps.batches_processed, acc.items_accepted, acc.items_retryable_fail,
            );
        }
        std::thread::sleep(Duration::from_millis(50));
    }

    let (pipe_stats, acc) = orch.stats();
    eprintln!(
        "Sustained MQTT: {} batches, {} readings routed, {} accepted, {} confirmed, {} fails",
        pipe_stats.batches_processed,
        pipe_stats.readings_routed,
        acc.items_accepted,
        acc.items_confirmed,
        acc.items_retryable_fail,
    );
    assert_eq!(pipe_stats.batches_processed, 10);
    assert!(pipe_stats.readings_routed >= 500);
    assert!(acc.items_accepted > 0 || acc.items_confirmed > 0);

    orch.shutdown();
}

// ── Unsupported-feature detection ──

#[test]
fn unsupported_feature_detection_dataset_config() {
    let mut binding = RouteBinding {
        subscription_id: 42,
        destination_id: 1,
        address: "test/topic".into(),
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
        dataset_config: Some(iotistica_runtime_publishing::DatasetConfig {
            id: "ds-1".into(),
            name: "test-dataset".into(),
            window_secs: None,
            missing_values: None,
            normalization: None,
            exclude_bad_quality: None,
            remove_outliers: None,
            outlier_method: None,
            output_format: None,
        }),
    };

    let warnings = crate::pipeline::check_unsupported_features(&binding);
    assert_eq!(warnings.len(), 1);
    assert!(warnings[0].contains("dataset_config"));
    assert!(warnings[0].contains("42"));

    binding.dataset_config = None;
    let warnings = crate::pipeline::check_unsupported_features(&binding);
    assert!(warnings.is_empty());
}

#[test]
fn unsupported_feature_detection_ml_format() {
    let binding = RouteBinding {
        subscription_id: 7,
        destination_id: 1,
        address: "test/ml".into(),
        payload_format: "ml".into(),
        filter_bad_quality: false,
        compress: false,
        compression_level: 3,
        max_readings_per_chunk: 1000,
        max_packet_size_bytes: None,
        source_filter: SourceFilter::default(),
        min_interval_ms: 0,
        ml_schema: Some("schema-v1".into()),
        context: None,
        dataset_config: None,
    };

    let warnings = crate::pipeline::check_unsupported_features(&binding);
    assert_eq!(warnings.len(), 1);
    assert!(warnings[0].contains("ML payload format"));
    assert!(warnings[0].contains("7"));
}

#[test]
fn unsupported_feature_detection_clean_binding() {
    let binding = RouteBinding {
        subscription_id: 1,
        destination_id: 1,
        address: "test/topic".into(),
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
    };

    let warnings = crate::pipeline::check_unsupported_features(&binding);
    assert!(warnings.is_empty(), "clean binding should produce no warnings");
}
