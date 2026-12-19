//! Northbound destination adapters.
//!
//! Each submodule implements the [`Destination`](crate::engine::Destination)
//! trait for one transport protocol. Destinations are independent crates
//! or modules — a slow or unavailable destination never blocks others.

pub mod noop;

// Structural placeholders — implementations in future phases.
pub mod aws;
pub mod azure;
pub mod databricks;
pub mod gcp;
pub mod influxdb;
pub mod mqtt;
pub mod socket;
pub mod timescaledb;
