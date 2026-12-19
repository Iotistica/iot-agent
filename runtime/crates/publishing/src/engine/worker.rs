use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::mpsc;

use crate::engine::{ConnectionState, DeliveryItem, DeliveryOutcome, Destination};

use super::stats::{QueueBudget, WorkerStats};

#[derive(Clone)]
pub struct WorkerConfig {
    pub delivery_timeout: Duration,
    pub connect_timeout: Duration,
    pub reconnect_delay: Duration,
    pub max_reconnect_delay: Duration,
}

impl Default for WorkerConfig {
    fn default() -> Self {
        Self {
            delivery_timeout: Duration::from_secs(30),
            connect_timeout: Duration::from_secs(10),
            reconnect_delay: Duration::from_secs(5),
            max_reconnect_delay: Duration::from_secs(60),
        }
    }
}

#[derive(Debug)]
pub struct ItemDeliveryResult {
    pub item: DeliveryItem,
    pub outcome: DeliveryOutcome,
}

pub struct DeliveryReport {
    pub destination_id: u32,
    pub results: Vec<ItemDeliveryResult>,
}

pub(crate) enum WorkerCommand {
    Deliver(Vec<DeliveryItem>),
}

fn payload_bytes(items: &[DeliveryItem]) -> u64 {
    items.iter().map(|i| i.payload.len() as u64).sum()
}

fn backoff_delay(config: &WorkerConfig, attempts: u32) -> Duration {
    let multiplier = 1u64.checked_shl(attempts.min(10)).unwrap_or(1024);
    let delay = config.reconnect_delay.saturating_mul(multiplier as u32);
    delay.min(config.max_reconnect_delay)
}

fn normalize_outcomes(outcomes: &mut Vec<DeliveryOutcome>, expected: usize) {
    if outcomes.len() < expected {
        outcomes.extend((outcomes.len()..expected).map(|_| {
            DeliveryOutcome::PermanentFailure {
                reason: "adapter returned fewer outcomes than items".into(),
            }
        }));
    } else if outcomes.len() > expected {
        outcomes.truncate(expected);
    }
}

pub(crate) async fn run_worker(
    destination_id: u32,
    destination: Box<dyn Destination>,
    mut rx: mpsc::UnboundedReceiver<WorkerCommand>,
    stats: Arc<WorkerStats>,
    budget: Arc<QueueBudget>,
    result_tx: mpsc::Sender<DeliveryReport>,
    config: WorkerConfig,
) {
    let mut reconnect_attempts: u32 = 0;

    while let Some(cmd) = rx.recv().await {
        let WorkerCommand::Deliver(items) = cmd;
        let item_count = items.len() as u32;
        let byte_count = payload_bytes(&items);

        if destination.connection_state() != ConnectionState::Connected {
            stats.set_connection_state(ConnectionState::Connecting);
            let connect_result = tokio::time::timeout(
                config.connect_timeout,
                destination.connect(),
            )
            .await;

            match connect_result {
                Ok(Ok(())) => {
                    stats.set_connection_state(ConnectionState::Connected);
                    reconnect_attempts = 0;
                }
                _ => {
                    stats.set_connection_state(ConnectionState::Disconnected);
                    reconnect_attempts = reconnect_attempts.saturating_add(1);
                    report_failures(
                        items,
                        destination_id,
                        "connection failed",
                        &stats,
                        &budget,
                        item_count,
                        byte_count,
                        &result_tx,
                    ).await;
                    tokio::time::sleep(backoff_delay(&config, reconnect_attempts)).await;
                    continue;
                }
            }
        }

        stats.increment_deliveries_attempted();
        let start = Instant::now();

        let deliver_result = tokio::time::timeout(
            config.delivery_timeout,
            destination.deliver(&items),
        )
        .await;

        let latency_us = start.elapsed().as_micros() as u64;
        stats.record_latency(latency_us);

        let outcomes = match deliver_result {
            Ok(mut outcomes) => {
                normalize_outcomes(&mut outcomes, items.len());
                outcomes
            }
            Err(_) => {
                stats.set_connection_state(ConnectionState::Disconnected);
                (0..items.len())
                    .map(|_| DeliveryOutcome::RetryableFailure {
                        reason: "delivery timeout".into(),
                    })
                    .collect()
            }
        };

        let results: Vec<ItemDeliveryResult> = items
            .into_iter()
            .zip(outcomes)
            .map(|(item, outcome)| {
                stats.record_outcome(&outcome);
                ItemDeliveryResult { item, outcome }
            })
            .collect();

        budget.release(item_count, byte_count);
        let _ = result_tx.send(DeliveryReport {
            destination_id,
            results,
        }).await;
    }

    let _ = tokio::time::timeout(
        config.connect_timeout,
        destination.disconnect(),
    )
    .await;
    stats.set_connection_state(ConnectionState::Disconnected);
}

async fn report_failures(
    items: Vec<DeliveryItem>,
    destination_id: u32,
    reason: &str,
    stats: &WorkerStats,
    budget: &QueueBudget,
    item_count: u32,
    byte_count: u64,
    result_tx: &mpsc::Sender<DeliveryReport>,
) {
    let results: Vec<ItemDeliveryResult> = items
        .into_iter()
        .map(|item| {
            let outcome = DeliveryOutcome::RetryableFailure {
                reason: reason.to_string(),
            };
            stats.record_outcome(&outcome);
            ItemDeliveryResult { item, outcome }
        })
        .collect();
    budget.release(item_count, byte_count);
    let _ = result_tx.send(DeliveryReport {
        destination_id,
        results,
    }).await;
}
