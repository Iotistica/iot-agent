use std::time::Instant;

use publish_core::{BatchResult, PublishCoreError};
use serde_json::Value;

use super::RouteBinding;
use super::filter::{CompiledFilter, apply_source_filter};
use super::format_bridge::{BatchContext, empty_batch_result, format_for_binding, reconstruct_messages};
use super::source_index::SourceIndex;
use super::throttle::ThrottleState;

/// A RouteBinding with pre-compiled filter sets for efficient batch processing.
///
/// Build once when subscriptions are loaded. Reuse across batches until
/// bindings change.
pub struct CompiledBinding {
    pub binding: RouteBinding,
    pub filter: CompiledFilter,
}

impl CompiledBinding {
    pub fn compile(binding: RouteBinding) -> Self {
        let filter = CompiledFilter::compile(&binding.source_filter);
        Self { binding, filter }
    }
}

pub struct RouteTiming {
    pub filter_ms: f64,
    pub throttle_ms: f64,
    pub format_ms: f64,
    pub total_ms: f64,
}

pub struct RoutedSubscription {
    pub subscription_id: u32,
    pub destination_id: u32,
    pub address: String,
    pub readings_input: u32,
    pub readings_after_filter: u32,
    pub readings_after_throttle: u32,
    pub result: Result<BatchResult, PublishCoreError>,
    pub timing: RouteTiming,
}

pub struct RoutedBatch {
    pub subscriptions: Vec<RoutedSubscription>,
    pub total_readings_input: u32,
    pub source_index_ms: f64,
    pub total_ms: f64,
}

/// Destination-agnostic batch router.
///
/// Owns persistent throttle state across batches. Pre-compile bindings via
/// [`CompiledBinding::compile()`] when subscriptions are loaded — not per batch.
///
/// Formatting errors are isolated per subscription: one invalid subscription
/// does not cause other subscriptions in the batch to fail.
pub struct BatchRouter {
    throttle: ThrottleState,
}

impl BatchRouter {
    pub fn new() -> Self {
        Self {
            throttle: ThrottleState::new(),
        }
    }

    pub fn with_throttle(throttle: ThrottleState) -> Self {
        Self { throttle }
    }

    /// Route a batch of parsed messages through all compiled bindings.
    ///
    /// Pipeline per binding: source-index lookup → filter → throttle → format.
    /// The source index is built once and shared across all bindings.
    /// Filter and throttle operate on borrowed references; owned JSON is
    /// materialized only at the format boundary.
    pub fn route_batch(
        &mut self,
        messages: &Value,
        bindings: &[CompiledBinding],
        context: &BatchContext,
        now_ms: u64,
    ) -> RoutedBatch {
        let start = Instant::now();

        let idx_start = Instant::now();
        let source_index = SourceIndex::build(messages, &context.endpoint_name);
        let source_index_ms = idx_start.elapsed().as_secs_f64() * 1000.0;

        let total_input = source_index.total_readings() as u32;
        let mut subscriptions = Vec::with_capacity(bindings.len());

        for cb in bindings {
            let sub_start = Instant::now();
            let binding = &cb.binding;

            let filter_start = Instant::now();
            let filtered = apply_source_filter(&source_index, &cb.filter);
            let filter_ms = filter_start.elapsed().as_secs_f64() * 1000.0;
            let readings_after_filter = filtered.len() as u32;

            let throttle_start = Instant::now();
            let throttled = if binding.min_interval_ms > 0 {
                self.throttle.apply(
                    &filtered,
                    binding.subscription_id,
                    binding.min_interval_ms,
                    now_ms,
                )
            } else {
                filtered.iter().map(|fr| fr.reading).collect()
            };
            let throttle_ms = throttle_start.elapsed().as_secs_f64() * 1000.0;
            let readings_after_throttle = throttled.len() as u32;

            let format_start = Instant::now();
            let result = if throttled.is_empty() {
                Ok(empty_batch_result())
            } else {
                let messages_value = reconstruct_messages(&throttled);
                format_for_binding(messages_value, binding, context)
            };
            let format_ms = format_start.elapsed().as_secs_f64() * 1000.0;

            let total_ms = sub_start.elapsed().as_secs_f64() * 1000.0;

            subscriptions.push(RoutedSubscription {
                subscription_id: binding.subscription_id,
                destination_id: binding.destination_id,
                address: binding.address.clone(),
                readings_input: total_input,
                readings_after_filter,
                readings_after_throttle,
                result,
                timing: RouteTiming {
                    filter_ms,
                    throttle_ms,
                    format_ms,
                    total_ms,
                },
            });
        }

        RoutedBatch {
            subscriptions,
            total_readings_input: total_input,
            source_index_ms,
            total_ms: start.elapsed().as_secs_f64() * 1000.0,
        }
    }

    pub fn throttle_state(&self) -> &ThrottleState {
        &self.throttle
    }

    pub fn throttle_state_mut(&mut self) -> &mut ThrottleState {
        &mut self.throttle
    }
}
