//! Destination-agnostic publishing engine.
//!
//! This library crate defines the contracts and routing logic for
//! telemetry delivery to arbitrary publish destinations. It has no
//! N-API dependencies — transport adapters run here, while N-API
//! wrappers live in separate cdylib addon crates.
//!
//! The routing pipeline (source index → filter → throttle → format)
//! operates on borrowed JSON references until the format boundary,
//! where readings are materialized for publish-core.

pub mod batching;
pub mod destinations;
pub mod engine;
pub mod formatter;
pub mod routing;

pub use publish_core::{
    BatchConfig, BatchResult, BatchTiming, DatasetConfig, ProcessedChunk, PublishCoreError,
    SerializeResult,
};

#[cfg(test)]
mod tests;
