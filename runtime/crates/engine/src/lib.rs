//! Native runtime composition root, independent of Node.js.
//!
//! Connects the ingestion consumer's [`ChannelBatchSink`] to the publishing
//! [`BatchRouter`] and [`DestinationRegistry`], forming a fully-native
//! telemetry pipeline: parse → route → format → deliver.

pub mod buffering;
pub mod commands;
pub mod configuration;
pub mod lifecycle;
pub mod pipeline;

#[cfg(test)]
mod tests;

pub fn implementation_status() -> &'static str {
    "phase-4e"
}
