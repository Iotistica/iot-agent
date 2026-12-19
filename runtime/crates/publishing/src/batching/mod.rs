//! Batch splitting, reading count limits, and publish cycle statistics.
//!
//! Phase 4A defines only the stats contract. Batch splitting logic
//! (currently in `publish-core::process_batch_impl`) will be integrated
//! in Phase 4B.

/// Statistics from a single publish cycle across all destinations.
#[derive(Clone, Debug, Default)]
pub struct PublishCycleStats {
    pub readings_input: u32,
    pub readings_filtered: u32,
    pub readings_delivered: u32,
    pub bytes_delivered: u64,
    pub destinations_online: u32,
    pub destinations_offline: u32,
    pub filter_ms: f64,
    pub format_ms: f64,
    pub deliver_ms: f64,
    pub total_ms: f64,
}
