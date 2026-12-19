//! Destination-agnostic publishing engine.
//!
//! This library crate defines the contracts for routing telemetry to
//! arbitrary publish destinations. It has no N-API dependencies —
//! transport adapters run here, while N-API wrappers live in separate
//! cdylib addon crates.
//!
//! # Phase 4A scope
//!
//! Core traits ([`engine::Destination`]), delivery types, routing
//! contracts, and the [`destinations::noop::NoopDestination`] reference
//! implementation. No modifications to the existing MQTT engine,
//! TypeScript code, or database schemas.

pub mod engine;
pub mod routing;
pub mod batching;
pub mod formatter;
pub mod destinations;

#[cfg(test)]
mod tests;
