use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::RwLock;

use iotistica_runtime_core::telemetry::{BatchSink, QueueDepth};
use iotistica_runtime_ingestion::ipc::channel_sink::ChannelBatchSink;
use iotistica_runtime_publishing::engine::Destination;
use iotistica_runtime_publishing::engine::registry::{
    DestinationRegistry, EnqueueOutcome, RegistryConfig, ShutdownReport, WorkerSnapshot,
};
use iotistica_runtime_publishing::engine::worker::{DeliveryReport, WorkerConfig};

use crate::configuration::{ConfigSnapshot, ConfigStore};
use crate::pipeline::{
    DispatchBudget, PipelineConfig, PipelineStats, PipelineStatsSnapshot, RoutedDelivery,
};

pub struct OrchestratorConfig {
    pub sink_capacity: usize,
    pub sink_byte_limit: usize,
    pub pipeline: PipelineConfig,
    pub registry: RegistryConfig,
    pub dispatch_channel_capacity: usize,
    pub shutdown_timeout: Duration,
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
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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
        }
    }
}

#[derive(Debug, Clone)]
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
}

#[derive(Debug)]
pub struct HealthStatus {
    pub state: OrchestratorState,
    pub pipeline_alive: bool,
    pub ingestion_depth: QueueDepth,
    pub dispatch_in_flight_items: u64,
    pub dispatch_in_flight_bytes: u64,
    pub destinations: Vec<WorkerSnapshot>,
    pub pipeline_stats: PipelineStatsSnapshot,
    pub accounting: AccountingSnapshot,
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

    pub fn start(&mut self) {
        assert_eq!(self.state, OrchestratorState::Created, "already started");

        let result_rx = {
            let reg = Arc::clone(&self.registry);
            self.runtime
                .block_on(async { reg.write().await.take_result_receiver() })
        };

        let (dispatch_tx, dispatch_rx) =
            tokio::sync::mpsc::channel::<Vec<RoutedDelivery>>(self.config.dispatch_channel_capacity);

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
        self.dispatch_handle = Some(self.runtime.spawn(run_dispatch(
            dispatch_rx,
            reg_dispatch,
            accounting_dispatch,
            budget_dispatch,
        )));

        // Report collector task
        if let Some(rx) = result_rx {
            let accounting_report = Arc::clone(&self.accounting);
            self.report_handle = Some(self.runtime.spawn(run_report_collector(
                rx,
                accounting_report,
            )));
        }

        self.state = OrchestratorState::Running;
    }

    pub fn health(&self) -> HealthStatus {
        let destinations = self.runtime.block_on(async {
            self.registry.read().await.snapshot()
        });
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

        // 1. Close ingestion sink
        self.sink.close();
        self.shutdown_flag.store(true, Ordering::Release);

        // 2. Join pipeline thread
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

        // 3. Wait for dispatch task to drain
        if let Some(handle) = self.dispatch_handle.take() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let _ = self.runtime.block_on(async {
                tokio::time::timeout(remaining, handle).await
            });
        }

        // 4. Shutdown registry (workers drain with remaining deadline)
        let report = {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let reg = Arc::clone(&self.registry);
            self.runtime.block_on(async {
                let mut guard = reg.write().await;
                guard.shutdown(remaining).await
            })
        };

        // 5. Wait for report collector
        if let Some(handle) = self.report_handle.take() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let _ = self.runtime.block_on(async {
                tokio::time::timeout(remaining, handle).await
            });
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
) {
    while let Some(batch) = rx.recv().await {
        let guard = registry.read().await;
        for delivery in batch {
            let item_count = delivery.items.len() as u32;
            let byte_count = delivery.item_bytes;
            match guard.enqueue(delivery.destination_id, delivery.items) {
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
                }
            }
            budget.release(item_count, byte_count);
        }
        drop(guard);
    }
}

async fn run_report_collector(
    mut rx: tokio::sync::mpsc::Receiver<DeliveryReport>,
    accounting: Arc<AccountingState>,
) {
    use iotistica_runtime_publishing::engine::DeliveryOutcome;

    while let Some(report) = rx.recv().await {
        accounting
            .reports_received
            .fetch_add(1, Ordering::Relaxed);
        for result in &report.results {
            match &result.outcome {
                DeliveryOutcome::Confirmed { .. } => {
                    accounting.items_confirmed.fetch_add(1, Ordering::Relaxed);
                }
                DeliveryOutcome::Accepted { .. } => {
                    accounting.items_accepted.fetch_add(1, Ordering::Relaxed);
                }
                DeliveryOutcome::Uncertain { .. } => {
                    accounting.items_uncertain.fetch_add(1, Ordering::Relaxed);
                }
                DeliveryOutcome::RetryableFailure { .. } => {
                    accounting
                        .items_retryable_fail
                        .fetch_add(1, Ordering::Relaxed);
                }
                DeliveryOutcome::PermanentFailure { .. } => {
                    accounting
                        .items_permanent_fail
                        .fetch_add(1, Ordering::Relaxed);
                }
            }
        }
    }
}
