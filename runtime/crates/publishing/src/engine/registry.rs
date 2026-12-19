use std::collections::HashMap;
use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::engine::{DeliveryItem, Destination};

use super::stats::{DeliverySnapshot, QueueBudget, WorkerStats};
use super::worker::{DeliveryReport, WorkerCommand, WorkerConfig, run_worker};

#[derive(Clone)]
pub struct RegistryConfig {
    pub default_queue_items: u32,
    pub default_queue_bytes: u64,
    pub default_worker_config: WorkerConfig,
    pub result_channel_bound: usize,
}

impl Default for RegistryConfig {
    fn default() -> Self {
        Self {
            default_queue_items: 1000,
            default_queue_bytes: 64 * 1024 * 1024,
            default_worker_config: WorkerConfig::default(),
            result_channel_bound: 256,
        }
    }
}

struct WorkerHandle {
    tx: mpsc::UnboundedSender<WorkerCommand>,
    stats: Arc<WorkerStats>,
    budget: Arc<QueueBudget>,
    join_handle: JoinHandle<()>,
    destination_type: String,
    destination_id: u32,
    admission_closed: AtomicBool,
}

impl WorkerHandle {
    fn is_alive(&self) -> bool {
        !self.join_handle.is_finished()
    }
}

pub struct DestinationRegistry {
    workers: HashMap<u32, WorkerHandle>,
    result_tx: mpsc::Sender<DeliveryReport>,
    result_rx: Option<mpsc::Receiver<DeliveryReport>>,
    config: RegistryConfig,
    shutting_down: bool,
}

impl DestinationRegistry {
    pub fn new(config: RegistryConfig) -> Self {
        let (result_tx, result_rx) =
            mpsc::channel::<DeliveryReport>(config.result_channel_bound);
        Self {
            workers: HashMap::new(),
            result_tx,
            result_rx: Some(result_rx),
            config,
            shutting_down: false,
        }
    }

    /// Take the result receiver. Can only be called once — subsequent
    /// calls return None. The receiver yields DeliveryReports as workers
    /// complete deliveries.
    pub fn take_result_receiver(&mut self) -> Option<mpsc::Receiver<DeliveryReport>> {
        self.result_rx.take()
    }

    pub fn register(
        &mut self,
        destination_id: u32,
        destination: Box<dyn Destination>,
        worker_config: Option<WorkerConfig>,
        queue_items: Option<u32>,
        queue_bytes: Option<u64>,
    ) -> Result<(), RegistryError> {
        if self.shutting_down {
            return Err(RegistryError::ShuttingDown);
        }
        if self.workers.contains_key(&destination_id) {
            return Err(RegistryError::AlreadyRegistered(destination_id));
        }

        let dest_type = destination.destination_type().to_string();
        let config = worker_config.unwrap_or_else(|| {
            WorkerConfig {
                delivery_timeout: self.config.default_worker_config.delivery_timeout,
                connect_timeout: self.config.default_worker_config.connect_timeout,
                reconnect_delay: self.config.default_worker_config.reconnect_delay,
                max_reconnect_delay: self.config.default_worker_config.max_reconnect_delay,
            }
        });

        let stats = Arc::new(WorkerStats::new());
        let budget = Arc::new(QueueBudget::new(
            queue_items.unwrap_or(self.config.default_queue_items),
            queue_bytes.unwrap_or(self.config.default_queue_bytes),
        ));

        let (tx, rx) = mpsc::unbounded_channel();

        let worker_stats = Arc::clone(&stats);
        let worker_budget = Arc::clone(&budget);
        let worker_result_tx = self.result_tx.clone();
        let worker_dest_id = destination_id;

        let join_handle = tokio::spawn(async move {
            run_worker(
                worker_dest_id,
                destination,
                rx,
                worker_stats,
                worker_budget,
                worker_result_tx,
                config,
            )
            .await;
        });

        self.workers.insert(
            destination_id,
            WorkerHandle {
                tx,
                stats,
                budget,
                join_handle,
                destination_type: dest_type,
                destination_id,
                admission_closed: AtomicBool::new(false),
            },
        );

        Ok(())
    }

    /// Remove a destination. Returns a ShutdownHandle for async completion.
    /// The handle must be awaited to drain pending items.
    pub fn remove(&mut self, destination_id: u32) -> Result<ShutdownHandle, RegistryError> {
        let handle = self
            .workers
            .remove(&destination_id)
            .ok_or(RegistryError::NotFound(destination_id))?;

        handle.admission_closed.store(true, Ordering::Release);

        Ok(ShutdownHandle {
            tx: Some(handle.tx),
            join_handle: Some(handle.join_handle),
            stats: handle.stats,
            budget: handle.budget,
            destination_id: handle.destination_id,
            destination_type: handle.destination_type,
        })
    }

    /// Enqueue items for delivery. Non-blocking: returns immediately with
    /// accepted or rejected (with ownership of items returned).
    pub fn enqueue(
        &self,
        destination_id: u32,
        items: Vec<DeliveryItem>,
    ) -> EnqueueOutcome {
        if self.shutting_down {
            return EnqueueOutcome::Rejected {
                items,
                reason: RejectReason::ShuttingDown,
            };
        }

        let handle = match self.workers.get(&destination_id) {
            Some(h) => h,
            None => {
                return EnqueueOutcome::Rejected {
                    items,
                    reason: RejectReason::NotFound,
                }
            }
        };

        if handle.admission_closed.load(Ordering::Acquire) || !handle.is_alive() {
            if !handle.is_alive() {
                if !handle.admission_closed.swap(true, Ordering::AcqRel) {
                    handle.budget.reset();
                }
            }
            handle.stats.increment_rejected(items.len() as u64);
            return EnqueueOutcome::Rejected {
                items,
                reason: RejectReason::WorkerDead,
            };
        }

        let item_count = items.len() as u32;
        let byte_count: u64 = items.iter().map(|i| i.payload.len() as u64).sum();

        if !handle.budget.try_reserve(item_count, byte_count) {
            handle.stats.increment_rejected(items.len() as u64);
            return EnqueueOutcome::Rejected {
                items,
                reason: RejectReason::QueueFull,
            };
        }

        match handle.tx.send(WorkerCommand::Deliver(items)) {
            Ok(()) => {
                handle.stats.increment_enqueued(item_count as u64);
                EnqueueOutcome::Accepted {
                    item_count,
                    byte_count,
                }
            }
            Err(mpsc::error::SendError(WorkerCommand::Deliver(items))) => {
                handle.budget.release(item_count, byte_count);
                if !handle.admission_closed.swap(true, Ordering::AcqRel) {
                    handle.budget.reset();
                }
                handle.stats.increment_rejected(item_count as u64);
                EnqueueOutcome::Rejected {
                    items,
                    reason: RejectReason::WorkerDead,
                }
            }
        }
    }

    pub fn destination_ids(&self) -> Vec<u32> {
        self.workers.keys().copied().collect()
    }

    pub fn snapshot(&self) -> Vec<WorkerSnapshot> {
        self.workers
            .values()
            .map(|h| WorkerSnapshot {
                destination_id: h.destination_id,
                snapshot: h.stats.snapshot(
                    h.destination_id,
                    &h.destination_type,
                    &h.budget,
                    h.is_alive(),
                ),
            })
            .collect()
    }

    pub fn destination_snapshot(&self, destination_id: u32) -> Option<DeliverySnapshot> {
        self.workers.get(&destination_id).map(|h| {
            h.stats.snapshot(
                h.destination_id,
                &h.destination_type,
                &h.budget,
                h.is_alive(),
            )
        })
    }

    pub fn destination_count(&self) -> usize {
        self.workers.len()
    }

    pub fn is_registered(&self, destination_id: u32) -> bool {
        self.workers.contains_key(&destination_id)
    }

    /// Graceful shutdown: close admission, signal all workers, await
    /// drain with hard deadline. Returns report of final state.
    pub async fn shutdown(&mut self, timeout: Duration) -> ShutdownReport {
        self.shutting_down = true;

        let mut handles: Vec<ShutdownHandle> = self
            .workers
            .drain()
            .map(|(_, h)| {
                h.admission_closed.store(true, Ordering::Release);
                ShutdownHandle {
                    tx: Some(h.tx),
                    join_handle: Some(h.join_handle),
                    stats: h.stats,
                    budget: h.budget,
                    destination_id: h.destination_id,
                    destination_type: h.destination_type,
                }
            })
            .collect();

        // Drop all senders to signal workers to drain and exit
        for h in &mut handles {
            h.tx.take();
        }

        let deadline = tokio::time::Instant::now() + timeout;
        let mut destinations = Vec::with_capacity(handles.len());
        let mut deadline_exceeded = false;

        for mut h in handles {
            if let Some(mut jh) = h.join_handle.take() {
                let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
                let clean = tokio::select! {
                    result = &mut jh => result.is_ok(),
                    _ = tokio::time::sleep(remaining) => {
                        jh.abort();
                        deadline_exceeded = true;
                        false
                    }
                };

                let unresolved_items = h.budget.current_items();
                let unresolved_bytes = h.budget.current_bytes();

                destinations.push(ShutdownDestinationReport {
                    destination_id: h.destination_id,
                    destination_type: h.destination_type.clone(),
                    final_stats: h.stats.snapshot(
                        h.destination_id,
                        &h.destination_type,
                        &h.budget,
                        false,
                    ),
                    unresolved_items,
                    unresolved_bytes,
                    clean_exit: clean,
                });
            }
        }

        ShutdownReport {
            destinations,
            deadline_exceeded,
        }
    }
}

pub struct ShutdownHandle {
    tx: Option<mpsc::UnboundedSender<WorkerCommand>>,
    join_handle: Option<JoinHandle<()>>,
    stats: Arc<WorkerStats>,
    budget: Arc<QueueBudget>,
    destination_id: u32,
    destination_type: String,
}

impl ShutdownHandle {
    /// Signal the worker to drain and await completion with timeout.
    pub async fn complete(mut self, timeout: Duration) -> ShutdownDestinationReport {
        self.tx.take(); // drop sender → worker drains and exits

        let clean = if let Some(mut jh) = self.join_handle.take() {
            tokio::select! {
                result = &mut jh => result.is_ok(),
                _ = tokio::time::sleep(timeout) => {
                    jh.abort();
                    false
                }
            }
        } else {
            true
        };

        ShutdownDestinationReport {
            destination_id: self.destination_id,
            destination_type: self.destination_type.clone(),
            final_stats: self.stats.snapshot(
                self.destination_id,
                &self.destination_type,
                &self.budget,
                false,
            ),
            unresolved_items: self.budget.current_items(),
            unresolved_bytes: self.budget.current_bytes(),
            clean_exit: clean,
        }
    }
}

#[derive(Debug)]
pub struct ShutdownReport {
    pub destinations: Vec<ShutdownDestinationReport>,
    pub deadline_exceeded: bool,
}

#[derive(Debug)]
pub struct ShutdownDestinationReport {
    pub destination_id: u32,
    pub destination_type: String,
    pub final_stats: DeliverySnapshot,
    pub unresolved_items: u32,
    pub unresolved_bytes: u64,
    pub clean_exit: bool,
}

#[derive(Debug, serde::Serialize)]
pub struct WorkerSnapshot {
    pub destination_id: u32,
    pub snapshot: DeliverySnapshot,
}

pub enum EnqueueOutcome {
    Accepted {
        item_count: u32,
        byte_count: u64,
    },
    Rejected {
        items: Vec<DeliveryItem>,
        reason: RejectReason,
    },
}

impl EnqueueOutcome {
    pub fn is_accepted(&self) -> bool {
        matches!(self, Self::Accepted { .. })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RejectReason {
    NotFound,
    WorkerDead,
    QueueFull,
    ShuttingDown,
}

impl fmt::Display for RejectReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound => write!(f, "destination not found"),
            Self::WorkerDead => write!(f, "worker dead"),
            Self::QueueFull => write!(f, "queue full"),
            Self::ShuttingDown => write!(f, "shutting down"),
        }
    }
}

#[derive(Debug)]
pub enum RegistryError {
    NotFound(u32),
    AlreadyRegistered(u32),
    ShuttingDown,
}

impl fmt::Display for RegistryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound(id) => write!(f, "destination {id} not found"),
            Self::AlreadyRegistered(id) => write!(f, "destination {id} already registered"),
            Self::ShuttingDown => write!(f, "registry is shutting down"),
        }
    }
}

impl std::error::Error for RegistryError {}
