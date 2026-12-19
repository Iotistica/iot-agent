use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::RwLock;
use tokio_util::sync::CancellationToken;

use iotistica_runtime_core::telemetry::{BatchSink, QueueDepth};
use iotistica_runtime_ingestion::ipc::channel_sink::ChannelBatchSink;
use iotistica_runtime_ingestion::ipc::consumer::{ConsumerConfig, ConsumerState, run_consumer};
use iotistica_runtime_publishing::engine::{Destination, DeliveryOutcome};
use iotistica_runtime_publishing::engine::registry::{
    DestinationRegistry, EnqueueOutcome, RegistryConfig, ShutdownReport, WorkerSnapshot,
};
use iotistica_runtime_publishing::engine::worker::{DeliveryReport, WorkerConfig};

use crate::buffering::{BufferHandle, RetryConfig, RetryScheduler};
use crate::configuration::{ConfigSnapshot, ConfigStore};
use crate::pipeline::{
    DispatchBudget, PipelineConfig, PipelineStats, PipelineStatsSnapshot, RoutedDelivery,
};

pub struct BufferingConfig {
    pub enabled: bool,
    pub db_path: String,
    pub retry: RetryConfig,
}

impl Default for BufferingConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            db_path: String::new(),
            retry: RetryConfig::default(),
        }
    }
}

pub struct OrchestratorConfig {
    pub sink_capacity: usize,
    pub sink_byte_limit: usize,
    pub pipeline: PipelineConfig,
    pub registry: RegistryConfig,
    pub dispatch_channel_capacity: usize,
    pub shutdown_timeout: Duration,
    pub buffering: BufferingConfig,
}

impl Default for OrchestratorConfig {
    fn default() -> Self {
        Self {
            sink_capacity: 64,
            sink_byte_limit: 64 * 1024 * 1024,
            pipeline: PipelineConfig::default(),
            registry: RegistryConfig::default(),
            dispatch_channel_capacity: 64,
            shutdown_timeout: Duration::from_secs(10),
            buffering: BufferingConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub enum OrchestratorState {
    Created,
    Running,
    ShuttingDown,
    Stopped,
}

pub struct AccountingState {
    pub items_enqueued: AtomicU64,
    pub items_enqueue_rejected: AtomicU64,
    pub bytes_enqueued: AtomicU64,
    pub bytes_enqueue_rejected: AtomicU64,
    pub reports_received: AtomicU64,
    pub items_confirmed: AtomicU64,
    pub items_accepted: AtomicU64,
    pub items_uncertain: AtomicU64,
    pub items_retryable_fail: AtomicU64,
    pub items_permanent_fail: AtomicU64,
    pub items_buffered: AtomicU64,
    pub items_buffer_retried: AtomicU64,
    pub items_buffer_acked: AtomicU64,
    pub items_buffer_dropped: AtomicU64,
}

impl AccountingState {
    pub fn new() -> Self {
        Self {
            items_enqueued: AtomicU64::new(0),
            items_enqueue_rejected: AtomicU64::new(0),
            bytes_enqueued: AtomicU64::new(0),
            bytes_enqueue_rejected: AtomicU64::new(0),
            reports_received: AtomicU64::new(0),
            items_confirmed: AtomicU64::new(0),
            items_accepted: AtomicU64::new(0),
            items_uncertain: AtomicU64::new(0),
            items_retryable_fail: AtomicU64::new(0),
            items_permanent_fail: AtomicU64::new(0),
            items_buffered: AtomicU64::new(0),
            items_buffer_retried: AtomicU64::new(0),
            items_buffer_acked: AtomicU64::new(0),
            items_buffer_dropped: AtomicU64::new(0),
        }
    }

    pub fn snapshot(&self) -> AccountingSnapshot {
        AccountingSnapshot {
            items_enqueued: self.items_enqueued.load(Ordering::Relaxed),
            items_enqueue_rejected: self.items_enqueue_rejected.load(Ordering::Relaxed),
            bytes_enqueued: self.bytes_enqueued.load(Ordering::Relaxed),
            bytes_enqueue_rejected: self.bytes_enqueue_rejected.load(Ordering::Relaxed),
            reports_received: self.reports_received.load(Ordering::Relaxed),
            items_confirmed: self.items_confirmed.load(Ordering::Relaxed),
            items_accepted: self.items_accepted.load(Ordering::Relaxed),
            items_uncertain: self.items_uncertain.load(Ordering::Relaxed),
            items_retryable_fail: self.items_retryable_fail.load(Ordering::Relaxed),
            items_permanent_fail: self.items_permanent_fail.load(Ordering::Relaxed),
            items_buffered: self.items_buffered.load(Ordering::Relaxed),
            items_buffer_retried: self.items_buffer_retried.load(Ordering::Relaxed),
            items_buffer_acked: self.items_buffer_acked.load(Ordering::Relaxed),
            items_buffer_dropped: self.items_buffer_dropped.load(Ordering::Relaxed),
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AccountingSnapshot {
    pub items_enqueued: u64,
    pub items_enqueue_rejected: u64,
    pub bytes_enqueued: u64,
    pub bytes_enqueue_rejected: u64,
    pub reports_received: u64,
    pub items_confirmed: u64,
    pub items_accepted: u64,
    pub items_uncertain: u64,
    pub items_retryable_fail: u64,
    pub items_permanent_fail: u64,
    pub items_buffered: u64,
    pub items_buffer_retried: u64,
    pub items_buffer_acked: u64,
    pub items_buffer_dropped: u64,
}

#[derive(Debug, serde::Serialize)]
pub struct HealthStatus {
    pub state: OrchestratorState,
    pub pipeline_alive: bool,
    pub ingestion_depth: QueueDepth,
    pub dispatch_in_flight_items: u64,
    pub dispatch_in_flight_bytes: u64,
    pub destinations: Vec<WorkerSnapshot>,
    pub endpoints: Vec<EndpointSnapshot>,
    pub pipeline_stats: PipelineStatsSnapshot,
    pub accounting: AccountingSnapshot,
}

struct EndpointHandle {
    shutdown: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
    _control_rx: crossbeam_channel::Receiver<Vec<u8>>,
    state_rx: crossbeam_channel::Receiver<ConsumerState>,
    shed_counter: Arc<AtomicU64>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct EndpointSnapshot {
    pub endpoint_name: String,
    pub state: String,
    pub shed_readings: u64,
}

pub struct PublishOrchestrator {
    config: OrchestratorConfig,
    runtime: tokio::runtime::Runtime,
    sink: Arc<ChannelBatchSink>,
    config_store: Arc<ConfigStore>,
    pipeline_stats: Arc<PipelineStats>,
    dispatch_budget: Arc<DispatchBudget>,
    accounting: Arc<AccountingState>,
    registry: Arc<RwLock<DestinationRegistry>>,
    pipeline_handle: Option<std::thread::JoinHandle<()>>,
    dispatch_handle: Option<tokio::task::JoinHandle<()>>,
    report_handle: Option<tokio::task::JoinHandle<()>>,
    shutdown_flag: Arc<AtomicBool>,
    state: OrchestratorState,
    buffer: Option<BufferHandle>,
    scheduler_cancel: CancellationToken,
    scheduler_handles: Vec<tokio::task::JoinHandle<()>>,
    consumer_handles: HashMap<String, EndpointHandle>,
}

impl PublishOrchestrator {
    pub fn new(config: OrchestratorConfig) -> Self {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .thread_name("publish-engine")
            .build()
            .expect("failed to create tokio runtime");

        let sink = Arc::new(ChannelBatchSink::new(
            config.sink_capacity,
            config.sink_byte_limit,
        ));

        let registry = runtime.block_on(async {
            Arc::new(RwLock::new(DestinationRegistry::new(config.registry.clone())))
        });

        let buffer = if config.buffering.enabled {
            BufferHandle::open(&config.buffering.db_path).ok()
        } else {
            None
        };

        Self {
            config_store: Arc::new(ConfigStore::new(ConfigSnapshot::empty())),
            pipeline_stats: Arc::new(PipelineStats::new()),
            dispatch_budget: Arc::new(DispatchBudget::new(
                config.pipeline.dispatch_max_items,
                config.pipeline.dispatch_max_bytes,
            )),
            accounting: Arc::new(AccountingState::new()),
            pipeline_handle: None,
            dispatch_handle: None,
            report_handle: None,
            shutdown_flag: Arc::new(AtomicBool::new(false)),
            state: OrchestratorState::Created,
            sink,
            registry,
            runtime,
            buffer,
            scheduler_cancel: CancellationToken::new(),
            scheduler_handles: Vec::new(),
            consumer_handles: HashMap::new(),
            config,
        }
    }

    pub fn sink(&self) -> Arc<ChannelBatchSink> {
        Arc::clone(&self.sink)
    }

    pub fn register_destination(
        &mut self,
        destination_id: u32,
        destination: Box<dyn Destination>,
        worker_config: Option<WorkerConfig>,
        queue_items: Option<u32>,
        queue_bytes: Option<u64>,
    ) -> Result<(), String> {
        let reg = Arc::clone(&self.registry);
        self.runtime.block_on(async {
            let mut guard = reg.write().await;
            guard
                .register(destination_id, destination, worker_config, queue_items, queue_bytes)
                .map_err(|e| e.to_string())
        })
    }

    pub fn update_config(&self, snapshot: ConfigSnapshot) {
        self.config_store.update(snapshot);
    }

    pub fn add_endpoint(&mut self, config: ConsumerConfig) -> Result<(), String> {
        if self.consumer_handles.contains_key(&config.endpoint_name) {
            return Err(format!("endpoint '{}' already registered", config.endpoint_name));
        }

        let name = config.endpoint_name.clone();
        let shutdown = Arc::new(AtomicBool::new(false));
        let shed_counter = Arc::new(AtomicU64::new(0));
        let (control_tx, control_rx) = crossbeam_channel::bounded(64);
        let (state_tx, state_rx) = crossbeam_channel::bounded(32);

        let sink = Arc::clone(&self.sink);
        let shutdown_clone = Arc::clone(&shutdown);
        let shed_clone = Arc::clone(&shed_counter);

        let thread = std::thread::Builder::new()
            .name(format!("ipc-consumer-{name}"))
            .spawn(move || {
                run_consumer(
                    &config,
                    sink.as_ref(),
                    &control_tx,
                    &state_tx,
                    &shutdown_clone,
                    shed_clone,
                );
            })
            .map_err(|e| format!("failed to spawn consumer thread: {e}"))?;

        self.consumer_handles.insert(name, EndpointHandle {
            shutdown,
            thread: Some(thread),
            _control_rx: control_rx,
            state_rx,
            shed_counter,
        });

        Ok(())
    }

    pub fn remove_endpoint(&mut self, name: &str) -> Result<(), String> {
        let mut handle = self.consumer_handles
            .remove(name)
            .ok_or_else(|| format!("endpoint '{}' not found", name))?;

        handle.shutdown.store(true, Ordering::Release);
        if let Some(thread) = handle.thread.take() {
            let _ = thread.join();
        }
        Ok(())
    }

    fn stop_all_consumers(&mut self) {
        for handle in self.consumer_handles.values() {
            handle.shutdown.store(true, Ordering::Release);
        }
        for handle in self.consumer_handles.values_mut() {
            if let Some(thread) = handle.thread.take() {
                let _ = thread.join();
            }
        }
        self.consumer_handles.clear();
    }

    pub fn endpoint_snapshots(&self) -> Vec<EndpointSnapshot> {
        self.consumer_handles.iter().map(|(name, handle)| {
            let state = drain_latest_state(&handle.state_rx);
            EndpointSnapshot {
                endpoint_name: name.clone(),
                state: state.as_str().to_string(),
                shed_readings: handle.shed_counter.load(Ordering::Relaxed),
            }
        }).collect()
    }

    pub fn start(&mut self) {
        assert_eq!(self.state, OrchestratorState::Created, "already started");

        let result_rx = {
            let reg = Arc::clone(&self.registry);
            self.runtime
                .block_on(async { reg.write().await.take_result_receiver() })
        };

        let (dispatch_tx, dispatch_rx) =
            tokio::sync::mpsc::channel::<Vec<RoutedDelivery>>(self.config.dispatch_channel_capacity);

        // Clone dispatch_tx for schedulers before pipeline thread takes ownership
        let scheduler_tx = dispatch_tx.clone();

        // Pipeline thread
        let sink_rx = self.sink.receiver().clone();
        let config_store = Arc::clone(&self.config_store);
        let pipeline_stats = Arc::clone(&self.pipeline_stats);
        let dispatch_budget = Arc::clone(&self.dispatch_budget);
        let shutdown = Arc::clone(&self.shutdown_flag);
        self.pipeline_handle = Some(std::thread::Builder::new()
            .name("publish-pipeline".into())
            .spawn(move || {
                crate::pipeline::run_pipeline(
                    &sink_rx,
                    &dispatch_tx,
                    &dispatch_budget,
                    &config_store,
                    &pipeline_stats,
                    &shutdown,
                );
            })
            .expect("failed to spawn pipeline thread"));

        // Dispatch task
        let reg_dispatch = Arc::clone(&self.registry);
        let accounting_dispatch = Arc::clone(&self.accounting);
        let budget_dispatch = Arc::clone(&self.dispatch_budget);
        let buffer_dispatch = self.buffer.clone();
        let retry_config_dispatch = self.config.buffering.retry.clone();
        self.dispatch_handle = Some(self.runtime.spawn(run_dispatch(
            dispatch_rx,
            reg_dispatch,
            accounting_dispatch,
            budget_dispatch,
            buffer_dispatch,
            retry_config_dispatch,
        )));

        // Report collector task
        if let Some(rx) = result_rx {
            let accounting_report = Arc::clone(&self.accounting);
            let buffer_report = self.buffer.clone();
            let retry_config_report = self.config.buffering.retry.clone();
            self.report_handle = Some(self.runtime.spawn(run_report_collector(
                rx,
                accounting_report,
                buffer_report,
                retry_config_report,
            )));
        }

        // Retry schedulers for each registered destination
        if let Some(ref buffer) = self.buffer {
            let destinations: Vec<u32> = self.runtime.block_on(async {
                self.registry.read().await.destination_ids()
            });
            for dest_id in destinations {
                let scheduler = RetryScheduler::new(
                    dest_id,
                    buffer.clone(),
                    scheduler_tx.clone(),
                    Arc::clone(&self.registry),
                    self.config.buffering.retry.clone(),
                    self.scheduler_cancel.clone(),
                );
                self.scheduler_handles.push(self.runtime.spawn(scheduler.run()));
            }
        }

        self.state = OrchestratorState::Running;
    }

    pub fn health(&self) -> HealthStatus {
        let destinations = self.runtime.block_on(async {
            self.registry.read().await.snapshot()
        });
        let endpoints = self.endpoint_snapshots();
        HealthStatus {
            state: self.state,
            pipeline_alive: self
                .pipeline_handle
                .as_ref()
                .map_or(false, |h| !h.is_finished()),
            ingestion_depth: self.sink.queue_depth(),
            dispatch_in_flight_items: self.dispatch_budget.current_items(),
            dispatch_in_flight_bytes: self.dispatch_budget.current_bytes(),
            destinations,
            endpoints,
            pipeline_stats: self.pipeline_stats.snapshot(),
            accounting: self.accounting.snapshot(),
        }
    }

    pub fn stats(&self) -> (PipelineStatsSnapshot, AccountingSnapshot) {
        (self.pipeline_stats.snapshot(), self.accounting.snapshot())
    }

    pub fn shutdown(&mut self) -> ShutdownReport {
        if self.state == OrchestratorState::Stopped {
            return ShutdownReport {
                destinations: vec![],
                deadline_exceeded: false,
            };
        }
        self.state = OrchestratorState::ShuttingDown;
        let deadline = Instant::now() + self.config.shutdown_timeout;

        // 1. Stop all IPC consumers first (ingestion stops before pipeline drain)
        self.stop_all_consumers();

        // 2. Cancel retry schedulers (stops new buffer flushes)
        self.scheduler_cancel.cancel();
        for handle in self.scheduler_handles.drain(..) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let _ = self.runtime.block_on(async {
                tokio::time::timeout(remaining, handle).await
            });
        }

        // 3. Close ingestion sink
        self.sink.close();
        self.shutdown_flag.store(true, Ordering::Release);

        // 4. Join pipeline thread
        if let Some(handle) = self.pipeline_handle.take() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let _ = self.runtime.block_on(async {
                tokio::time::timeout(
                    remaining,
                    tokio::task::spawn_blocking(move || {
                        let _ = handle.join();
                    }),
                )
                .await
            });
        }

        // 5. Wait for dispatch task to drain
        if let Some(handle) = self.dispatch_handle.take() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let _ = self.runtime.block_on(async {
                tokio::time::timeout(remaining, handle).await
            });
        }

        // 6. Shutdown registry (workers drain with remaining deadline)
        let report = {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let reg = Arc::clone(&self.registry);
            self.runtime.block_on(async {
                let mut guard = reg.write().await;
                guard.shutdown(remaining).await
            })
        };

        // 7. Wait for report collector (stays alive through worker drain)
        if let Some(handle) = self.report_handle.take() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let _ = self.runtime.block_on(async {
                tokio::time::timeout(remaining, handle).await
            });
        }

        // 8. Checkpoint buffer store
        if let Some(ref buffer) = self.buffer {
            let _ = self.runtime.block_on(buffer.shutdown());
        }

        self.state = OrchestratorState::Stopped;
        report
    }
}

impl Drop for PublishOrchestrator {
    fn drop(&mut self) {
        if self.state == OrchestratorState::Running {
            self.shutdown();
        }
    }
}

async fn run_dispatch(
    mut rx: tokio::sync::mpsc::Receiver<Vec<RoutedDelivery>>,
    registry: Arc<RwLock<DestinationRegistry>>,
    accounting: Arc<AccountingState>,
    budget: Arc<DispatchBudget>,
    buffer: Option<BufferHandle>,
    retry_config: RetryConfig,
) {
    while let Some(batch) = rx.recv().await {
        let mut to_buffer: Vec<(u32, u32, Vec<iotistica_runtime_publishing::engine::DeliveryItem>, Vec<i64>, Option<String>)> = Vec::new();
        {
            let guard = registry.read().await;
            for delivery in batch {
                let item_count = delivery.items.len() as u32;
                let byte_count = delivery.item_bytes;
                let dest_id = delivery.destination_id;
                let sub_id = delivery.subscription_id;
                let is_buffer_retry = !delivery.buffer_record_ids.is_empty();
                match guard.enqueue(dest_id, delivery.items) {
                    EnqueueOutcome::Accepted {
                        item_count: accepted,
                        byte_count: accepted_bytes,
                    } => {
                        accounting
                            .items_enqueued
                            .fetch_add(accepted as u64, Ordering::Relaxed);
                        accounting
                            .bytes_enqueued
                            .fetch_add(accepted_bytes, Ordering::Relaxed);
                        if is_buffer_retry {
                            accounting
                                .items_buffer_retried
                                .fetch_add(accepted as u64, Ordering::Relaxed);
                        }
                    }
                    EnqueueOutcome::Rejected { items, .. } => {
                        accounting
                            .items_enqueue_rejected
                            .fetch_add(items.len() as u64, Ordering::Relaxed);
                        let rejected_bytes: u64 =
                            items.iter().map(|i| i.payload.len() as u64).sum();
                        accounting
                            .bytes_enqueue_rejected
                            .fetch_add(rejected_bytes, Ordering::Relaxed);
                        if buffer.is_some() {
                            to_buffer.push((
                                dest_id,
                                sub_id,
                                items,
                                delivery.buffer_record_ids.clone(),
                                delivery.buffer_lease_id.clone(),
                            ));
                        }
                    }
                }
                budget.release(item_count, byte_count);
            }
            // Guard dropped here before any buffer operations
        }

        // Buffer rejected items (outside registry lock)
        if let Some(ref buffer) = buffer {
            for (dest_id, sub_id, items, record_ids, lease_id) in to_buffer {
                if record_ids.is_empty() {
                    // Fresh items rejected from queue — buffer them
                    let count = items.len() as u64;
                    let _ = buffer
                        .enqueue_items(dest_id, sub_id, &items, &retry_config)
                        .await;
                    accounting.items_buffered.fetch_add(count, Ordering::Relaxed);
                } else {
                    // Buffered retries re-rejected — nack them back
                    if let Some(ref lease) = lease_id {
                        for id in &record_ids {
                            let _ = buffer
                                .nack(*id, lease, "queue full on retry", &retry_config, 0)
                                .await;
                        }
                    }
                }
            }
        }
    }
}

async fn run_report_collector(
    mut rx: tokio::sync::mpsc::Receiver<DeliveryReport>,
    accounting: Arc<AccountingState>,
    buffer: Option<BufferHandle>,
    retry_config: RetryConfig,
) {
    while let Some(report) = rx.recv().await {
        accounting
            .reports_received
            .fetch_add(1, Ordering::Relaxed);

        let mut to_ack: Vec<(i64, String)> = Vec::new();
        let mut to_buffer: Vec<(u32, u32, iotistica_runtime_publishing::engine::DeliveryItem)> = Vec::new();
        let mut to_nack: Vec<(i64, String, String, u32)> = Vec::new();
        let mut to_drop: Vec<(i64, String)> = Vec::new();

        let dest_id = report.destination_id;
        for result in report.results {
            let buffer_record_id = result.item.meta.buffer_record_id;
            let lease_id = result.item.meta.lease_id.clone();
            let is_buffered = buffer_record_id.is_some();

            match &result.outcome {
                DeliveryOutcome::Confirmed { .. } => {
                    accounting.items_confirmed.fetch_add(1, Ordering::Relaxed);
                    if let (Some(rid), Some(lease)) = (buffer_record_id, lease_id.as_ref()) {
                        to_ack.push((rid, lease.clone()));
                    }
                }
                DeliveryOutcome::Accepted { .. } => {
                    accounting.items_accepted.fetch_add(1, Ordering::Relaxed);
                    if let (Some(rid), Some(lease)) = (buffer_record_id, lease_id.as_ref()) {
                        to_ack.push((rid, lease.clone()));
                    }
                }
                DeliveryOutcome::Uncertain { .. } => {
                    accounting.items_uncertain.fetch_add(1, Ordering::Relaxed);
                    // Uncertain = genuinely unknown delivery outcome. The
                    // destination could not determine whether the message was
                    // delivered. Do not buffer fresh items (we have no reason to
                    // believe delivery failed). Ack buffered retries to avoid
                    // infinite retry loops on destinations that always return
                    // Uncertain.
                    if let (Some(rid), Some(lease)) = (buffer_record_id, lease_id.as_ref()) {
                        to_ack.push((rid, lease.clone()));
                    }
                }
                DeliveryOutcome::RetryableFailure { reason } => {
                    accounting.items_retryable_fail.fetch_add(1, Ordering::Relaxed);
                    if is_buffered {
                        if let (Some(rid), Some(lease)) = (buffer_record_id, lease_id.as_ref()) {
                            to_nack.push((rid, lease.clone(), reason.clone(), 0));
                        }
                    } else if buffer.is_some() {
                        to_buffer.push((dest_id, 0, result.item));
                        continue;
                    }
                }
                DeliveryOutcome::PermanentFailure { .. } => {
                    accounting.items_permanent_fail.fetch_add(1, Ordering::Relaxed);
                    if let (Some(rid), Some(lease)) = (buffer_record_id, lease_id.as_ref()) {
                        to_drop.push((rid, lease.clone()));
                    }
                }
            }
        }

        // Process buffer operations outside of iteration
        if let Some(ref buffer) = buffer {
            // Ack confirmed/accepted buffered items (batch by lease)
            if !to_ack.is_empty() {
                let mut by_lease: std::collections::HashMap<String, Vec<i64>> = std::collections::HashMap::new();
                for (rid, lease) in to_ack {
                    by_lease.entry(lease).or_default().push(rid);
                }
                for (lease, ids) in &by_lease {
                    if let Ok(count) = buffer.ack(ids, lease).await {
                        accounting.items_buffer_acked.fetch_add(count as u64, Ordering::Relaxed);
                    }
                }
            }

            // Nack retryable/uncertain buffered items
            for (rid, lease, error, retry_count) in to_nack {
                let _ = buffer.nack(rid, &lease, &error, &retry_config, retry_count).await;
            }

            // Drop permanently failed buffered items
            if !to_drop.is_empty() {
                let mut by_lease: std::collections::HashMap<String, Vec<i64>> = std::collections::HashMap::new();
                for (rid, lease) in to_drop {
                    by_lease.entry(lease).or_default().push(rid);
                }
                for (lease, ids) in &by_lease {
                    if let Ok(count) = buffer.drop_items(ids, lease).await {
                        accounting.items_buffer_dropped.fetch_add(count as u64, Ordering::Relaxed);
                    }
                }
            }

            // Buffer fresh failures
            for (dest_id, sub_id, item) in &to_buffer {
                let _ = buffer.enqueue_item(*dest_id, *sub_id, item, &retry_config).await;
                accounting.items_buffered.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
}

fn drain_latest_state(rx: &crossbeam_channel::Receiver<ConsumerState>) -> ConsumerState {
    let mut last = ConsumerState::Disconnected;
    while let Ok(s) = rx.try_recv() {
        last = s;
    }
    last
}
