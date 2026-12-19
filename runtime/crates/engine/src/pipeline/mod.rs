//! Native publish pipeline — receives ingestion batches, routes through
//! per-subscription bindings (source filter, throttle, format/serialize/compress),
//! and dispatches DeliveryItems to destination workers.
//!
//! # Supported features (OPC UA → MQTT)
//! - Source filtering (include/exclude devices)
//! - Per-point min-interval throttling
//! - Payload formats: tags, ecp, custom, ml (structural only)
//! - Quality filtering (filter_bad_quality in ecp format)
//! - Zstd compression
//! - Multi-destination fan-out
//! - Chunking by readings count and packet size
//! - Persistent buffering and retry on delivery failure
//!
//! # Features requiring TypeScript hot-path (not yet native)
//! - Anomaly detection: cdylib N-API addon, needs Node.js runtime
//! - Schema drift detection: implemented in TypeScript only
//! - ML dataset integration: feature enrichment happens in TS PublishManager
//! - Device context resolution: external node/group lookup from TS layer
//! - `timestamp_iso` population: currently set to None (TS sets from batch metadata)
//!
//! Bindings with these features configured will produce warnings via
//! `check_unsupported_features()` so they are not silently bypassed.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::Instant;

use crossbeam_channel::Receiver;
use iotistica_runtime_core::telemetry::IngestionBatch;
use iotistica_runtime_publishing::engine::DeliveryItem;
use iotistica_runtime_publishing::routing::batch_router::{BatchRouter, RoutedSubscription};
use iotistica_runtime_publishing::routing::format_bridge::BatchContext;
use iotistica_runtime_publishing::routing::RouteBinding;
use serde_json::Value;

use crate::configuration::ConfigStore;

pub struct PipelineConfig {
    pub dispatch_max_items: u32,
    pub dispatch_max_bytes: u64,
}

impl Default for PipelineConfig {
    fn default() -> Self {
        Self {
            dispatch_max_items: 50_000,
            dispatch_max_bytes: 128 * 1024 * 1024,
        }
    }
}

pub struct PipelineStats {
    pub batches_processed: AtomicU64,
    pub readings_routed: AtomicU64,
    pub items_dispatched: AtomicU64,
    pub parse_errors: AtomicU64,
    pub empty_batches: AtomicU64,
    pub total_routing_us: AtomicU64,
    pub total_format_us: AtomicU64,
    pub total_convert_us: AtomicU64,
}

impl PipelineStats {
    pub fn new() -> Self {
        Self {
            batches_processed: AtomicU64::new(0),
            readings_routed: AtomicU64::new(0),
            items_dispatched: AtomicU64::new(0),
            parse_errors: AtomicU64::new(0),
            empty_batches: AtomicU64::new(0),
            total_routing_us: AtomicU64::new(0),
            total_format_us: AtomicU64::new(0),
            total_convert_us: AtomicU64::new(0),
        }
    }

    pub fn snapshot(&self) -> PipelineStatsSnapshot {
        PipelineStatsSnapshot {
            batches_processed: self.batches_processed.load(Ordering::Relaxed),
            readings_routed: self.readings_routed.load(Ordering::Relaxed),
            items_dispatched: self.items_dispatched.load(Ordering::Relaxed),
            parse_errors: self.parse_errors.load(Ordering::Relaxed),
            empty_batches: self.empty_batches.load(Ordering::Relaxed),
            total_routing_us: self.total_routing_us.load(Ordering::Relaxed),
            total_format_us: self.total_format_us.load(Ordering::Relaxed),
            total_convert_us: self.total_convert_us.load(Ordering::Relaxed),
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct PipelineStatsSnapshot {
    pub batches_processed: u64,
    pub readings_routed: u64,
    pub items_dispatched: u64,
    pub parse_errors: u64,
    pub empty_batches: u64,
    pub total_routing_us: u64,
    pub total_format_us: u64,
    pub total_convert_us: u64,
}

pub struct RoutedDelivery {
    pub destination_id: u32,
    pub subscription_id: u32,
    pub items: Vec<DeliveryItem>,
    pub item_bytes: u64,
    pub buffer_record_ids: Vec<i64>,
    pub buffer_lease_id: Option<String>,
}

pub struct DispatchBudget {
    current_items: AtomicU64,
    current_bytes: AtomicU64,
    max_items: u64,
    max_bytes: u64,
    lock: Mutex<()>,
    available: Condvar,
}

impl DispatchBudget {
    pub fn new(max_items: u32, max_bytes: u64) -> Self {
        Self {
            current_items: AtomicU64::new(0),
            current_bytes: AtomicU64::new(0),
            max_items: max_items as u64,
            max_bytes,
            lock: Mutex::new(()),
            available: Condvar::new(),
        }
    }

    pub fn reserve_blocking(&self, items: u32, bytes: u64) {
        let mut guard = self.lock.lock().unwrap();
        loop {
            let ci = self.current_items.load(Ordering::Relaxed);
            let cb = self.current_bytes.load(Ordering::Relaxed);
            if ci + items as u64 <= self.max_items && cb + bytes <= self.max_bytes {
                self.current_items.fetch_add(items as u64, Ordering::Relaxed);
                self.current_bytes.fetch_add(bytes, Ordering::Relaxed);
                return;
            }
            guard = self.available.wait(guard).unwrap();
        }
    }

    pub fn release(&self, items: u32, bytes: u64) {
        self.current_items.fetch_sub(items as u64, Ordering::Relaxed);
        self.current_bytes.fetch_sub(bytes, Ordering::Relaxed);
        self.available.notify_all();
    }

    pub fn current_items(&self) -> u64 {
        self.current_items.load(Ordering::Relaxed)
    }

    pub fn current_bytes(&self) -> u64 {
        self.current_bytes.load(Ordering::Relaxed)
    }
}

fn chunks_to_items(routed: RoutedSubscription) -> Vec<DeliveryItem> {
    let batch_result = match routed.result {
        Ok(r) => r,
        Err(_) => return vec![],
    };
    batch_result
        .chunks
        .into_iter()
        .map(|mut chunk| {
            let payload = if let Some(compressed) = chunk.compressed.take() {
                compressed
            } else if let Some(json) = chunk.json_string.take() {
                json.into_bytes()
            } else {
                vec![]
            };
            let mut item = DeliveryItem::new(
                routed.address.clone(),
                payload,
                chunk.readings_in_chunk,
            );
            item.options
                .insert("subscription_id".into(), routed.subscription_id.to_string());
            if chunk.compressed_bytes > 0 {
                item.options.insert("compressed".into(), "true".into());
                item.options.insert(
                    "compression_ratio".into(),
                    format!("{:.2}", chunk.compression_ratio),
                );
                item.options.insert(
                    "uncompressed_bytes".into(),
                    chunk.json_bytes.to_string(),
                );
            }
            item
        })
        .collect()
}

/// Returns warning strings for features configured on a binding that the native
/// pipeline does not yet support. These features are handled by the TypeScript
/// hot-path; the native path will silently skip them without this check.
pub fn check_unsupported_features(binding: &RouteBinding) -> Vec<String> {
    let mut warnings = Vec::new();
    if binding.dataset_config.is_some() {
        warnings.push(format!(
            "subscription {}: dataset_config is set but ML dataset integration is not supported on the native pipeline",
            binding.subscription_id,
        ));
    }
    if binding.payload_format == "ml" && binding.ml_schema.is_some() {
        warnings.push(format!(
            "subscription {}: ML payload format requires feature enrichment from the TypeScript pipeline",
            binding.subscription_id,
        ));
    }
    warnings
}

fn epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn run_pipeline(
    rx: &Receiver<IngestionBatch>,
    dispatch_tx: &tokio::sync::mpsc::Sender<Vec<RoutedDelivery>>,
    dispatch_budget: &DispatchBudget,
    config_store: &ConfigStore,
    stats: &PipelineStats,
    shutdown: &AtomicBool,
) {
    use crossbeam_channel::RecvTimeoutError;
    use std::time::Duration;

    let mut router = BatchRouter::new();
    let mut next_delivery_id: u64 = 1;
    let mut warned_subscriptions: HashSet<u32> = HashSet::new();

    loop {
        let batch = match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(batch) => batch,
            Err(RecvTimeoutError::Timeout) => {
                if shutdown.load(Ordering::Relaxed) {
                    break;
                }
                continue;
            }
            Err(RecvTimeoutError::Disconnected) => break,
        };

        stats.batches_processed.fetch_add(1, Ordering::Relaxed);

        let messages: Value = match serde_json::from_slice(&batch.payload) {
            Ok(v) => v,
            Err(_) => {
                stats.parse_errors.fetch_add(1, Ordering::Relaxed);
                continue;
            }
        };

        let snap = config_store.snapshot();
        let ep_bindings = match snap.bindings_for_endpoint(&batch.source_endpoint) {
            Some(eb) if !eb.bindings.is_empty() => eb,
            _ => {
                stats.empty_batches.fetch_add(1, Ordering::Relaxed);
                continue;
            }
        };

        for cb in &ep_bindings.bindings {
            let sub_id = cb.binding.subscription_id;
            if !warned_subscriptions.contains(&sub_id) {
                for warning in check_unsupported_features(&cb.binding) {
                    eprintln!("[native-pipeline] WARNING: {warning}");
                    warned_subscriptions.insert(sub_id);
                }
            }
        }

        let context = BatchContext {
            endpoint_name: ep_bindings.config.endpoint_name.clone(),
            external_node_name: ep_bindings.config.external_node_name.clone(),
            external_group_name: ep_bindings.config.external_group_name.clone(),
            timestamp_ms: epoch_ms() as f64,
            timestamp_iso: None,
            protocol: ep_bindings.config.protocol.clone(),
            msg_id: None,
        };

        let route_start = Instant::now();
        let now_ms = epoch_ms();
        let routed_batch = router.route_batch(&messages, &ep_bindings.bindings, &context, now_ms);
        let routing_us = route_start.elapsed().as_micros() as u64;
        stats.total_routing_us.fetch_add(routing_us, Ordering::Relaxed);
        stats.readings_routed.fetch_add(routed_batch.total_readings_input as u64, Ordering::Relaxed);

        let convert_start = Instant::now();
        let mut deliveries = Vec::new();
        for sub in routed_batch.subscriptions {
            let dest_id = sub.destination_id;
            let sub_id = sub.subscription_id;
            let mut items = chunks_to_items(sub);
            if items.is_empty() {
                continue;
            }
            for item in &mut items {
                item.meta.delivery_id = next_delivery_id;
                next_delivery_id += 1;
            }
            let item_bytes: u64 = items.iter().map(|i| i.payload.len() as u64).sum();
            deliveries.push(RoutedDelivery {
                destination_id: dest_id,
                subscription_id: sub_id,
                items,
                item_bytes,
                buffer_record_ids: Vec::new(),
                buffer_lease_id: None,
            });
        }
        let convert_us = convert_start.elapsed().as_micros() as u64;
        stats.total_convert_us.fetch_add(convert_us, Ordering::Relaxed);

        if deliveries.is_empty() {
            continue;
        }

        let total_items: u32 = deliveries.iter().map(|d| d.items.len() as u32).sum();
        let total_bytes: u64 = deliveries.iter().map(|d| d.item_bytes).sum();
        stats.items_dispatched.fetch_add(total_items as u64, Ordering::Relaxed);

        dispatch_budget.reserve_blocking(total_items, total_bytes);

        if dispatch_tx.blocking_send(deliveries).is_err() {
            dispatch_budget.release(total_items, total_bytes);
            break;
        }
    }
}
