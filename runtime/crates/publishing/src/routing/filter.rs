use serde_json::Value;
use std::collections::HashSet;

use super::source_index::SourceIndex;
use super::{SourceFilter, SourceFilterMode};

/// Pre-compiled filter with HashSet-based O(1) lookups.
///
/// Build once per binding set (not per batch). Reuse across batches
/// until bindings change.
pub struct CompiledFilter {
    include_sources: HashSet<String>,
    include_devices: HashSet<String>,
    exclude_devices: HashSet<String>,
    include_metrics: HashSet<String>,
    exclude_metrics: HashSet<String>,
    has_source_filter: bool,
    pub(crate) has_metric_filter: bool,
    is_pass_all: bool,
}

impl CompiledFilter {
    /// Compile a SourceFilter into HashSet-based lookups.
    ///
    /// Specific mode with empty include_sources means "match nothing" — this
    /// follows the TypeScript PublishManager behavior. The existing Rust MQTT
    /// engine treats this case as "no source filter" (all pass), which is a
    /// known divergence.
    pub fn compile(filter: &SourceFilter) -> Self {
        let has_source_filter = filter.mode == SourceFilterMode::Specific;
        let has_metric_filter =
            !filter.include_metrics.is_empty() || !filter.exclude_metrics.is_empty();
        let has_device_filter =
            !filter.include_devices.is_empty() || !filter.exclude_devices.is_empty();
        let is_pass_all = !has_source_filter && !has_device_filter && !has_metric_filter;

        Self {
            include_sources: filter.include_sources.iter().cloned().collect(),
            include_devices: filter.include_devices.iter().cloned().collect(),
            exclude_devices: filter.exclude_devices.iter().cloned().collect(),
            include_metrics: filter.include_metrics.iter().cloned().collect(),
            exclude_metrics: filter.exclude_metrics.iter().cloned().collect(),
            has_source_filter,
            has_metric_filter,
            is_pass_all,
        }
    }

    pub fn is_pass_all(&self) -> bool {
        self.is_pass_all
    }

    fn matches_source(&self, source: &str, endpoint: &str, sen: Option<&str>) -> bool {
        if self.has_source_filter {
            if self.include_sources.is_empty() {
                return false;
            }
            if !self.include_sources.contains(source)
                && !self.include_sources.contains(endpoint)
                && !sen.map_or(false, |n| self.include_sources.contains(n))
            {
                return false;
            }
        }
        if !self.include_devices.is_empty()
            && !self.include_devices.contains(source)
            && !self.include_devices.contains(endpoint)
            && !sen.map_or(false, |n| self.include_devices.contains(n))
        {
            return false;
        }
        if !self.exclude_devices.is_empty()
            && (self.exclude_devices.contains(source)
                || self.exclude_devices.contains(endpoint)
                || sen.map_or(false, |n| self.exclude_devices.contains(n)))
        {
            return false;
        }
        true
    }

    fn matches_metric(&self, metric: &str) -> bool {
        if !self.include_metrics.is_empty() && !self.include_metrics.contains(metric) {
            return false;
        }
        if !self.exclude_metrics.is_empty() && self.exclude_metrics.contains(metric) {
            return false;
        }
        true
    }
}

/// A reading that passed source/device/metric filtering, with source context
/// for downstream throttle key construction.
pub struct FilteredReading<'a> {
    pub source_name: &'a str,
    pub source_endpoint_name: Option<&'a str>,
    pub reading: &'a Value,
}

/// Apply source/device/metric filters to indexed readings.
///
/// Returns borrowed reading references in source-encounter order.
/// No cloning occurs — readings reference the original parsed JSON.
pub fn apply_source_filter<'a>(
    index: &'a SourceIndex<'a>,
    filter: &CompiledFilter,
) -> Vec<FilteredReading<'a>> {
    if filter.has_source_filter && filter.include_sources.is_empty() {
        return Vec::new();
    }

    let endpoint = index.endpoint_name();

    if filter.is_pass_all {
        let mut result = Vec::with_capacity(index.total_readings());
        for source_name in index.all_sources() {
            let sen = index.source_endpoint_name(source_name);
            if let Some(readings) = index.readings_for(source_name) {
                for reading in readings {
                    result.push(FilteredReading {
                        source_name,
                        source_endpoint_name: sen,
                        reading,
                    });
                }
            }
        }
        return result;
    }

    let mut result = Vec::new();

    for source_name in index.all_sources() {
        let sen = index.source_endpoint_name(source_name);

        if !filter.matches_source(source_name, endpoint, sen) {
            continue;
        }

        if let Some(readings) = index.readings_for(source_name) {
            if filter.has_metric_filter {
                for reading in readings {
                    let metric = super::read_metric(reading);
                    if filter.matches_metric(metric) {
                        result.push(FilteredReading {
                            source_name,
                            source_endpoint_name: sen,
                            reading,
                        });
                    }
                }
            } else {
                for reading in readings {
                    result.push(FilteredReading {
                        source_name,
                        source_endpoint_name: sen,
                        reading,
                    });
                }
            }
        }
    }

    result
}
