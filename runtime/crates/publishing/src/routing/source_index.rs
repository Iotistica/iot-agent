use serde_json::Value;
use std::collections::HashMap;

/// Pre-grouped telemetry readings indexed by resolved device name.
///
/// Built once per batch, shared across all subscription filters via borrowed
/// references. Preserves encounter order within each device group and across
/// groups via `source_order`.
pub struct SourceIndex<'a> {
    index: HashMap<String, Vec<&'a Value>>,
    source_endpoint_map: HashMap<String, String>,
    source_order: Vec<String>,
    endpoint_name: String,
    total_readings: usize,
}

impl<'a> SourceIndex<'a> {
    pub fn build(messages: &'a Value, endpoint_name: &str) -> Self {
        let mut index: HashMap<String, Vec<&'a Value>> = HashMap::new();
        let mut source_endpoint_map: HashMap<String, String> = HashMap::new();
        let mut source_order: Vec<String> = Vec::new();
        let mut total_readings: usize = 0;

        if let Some(arr) = messages.as_array() {
            for msg in arr {
                let msg_sen = msg.get("sourceEndpointName").and_then(Value::as_str);

                if let Some(readings) = msg.get("readings").and_then(Value::as_array) {
                    for reading in readings {
                        let src = super::read_device_name(reading)
                            .unwrap_or(endpoint_name)
                            .to_string();
                        if !source_endpoint_map.contains_key(&src) {
                            if let Some(sen) = reading
                                .get("sourceEndpointName")
                                .and_then(Value::as_str)
                                .or(msg_sen)
                            {
                                source_endpoint_map.insert(src.clone(), sen.to_string());
                            }
                        }
                        if !index.contains_key(&src) {
                            source_order.push(src.clone());
                        }
                        index.entry(src).or_default().push(reading);
                        total_readings += 1;
                    }
                } else {
                    let src = super::read_device_name(msg)
                        .unwrap_or(endpoint_name)
                        .to_string();
                    if !source_endpoint_map.contains_key(&src) {
                        if let Some(sen) = msg_sen {
                            source_endpoint_map.insert(src.clone(), sen.to_string());
                        }
                    }
                    if !index.contains_key(&src) {
                        source_order.push(src.clone());
                    }
                    index.entry(src).or_default().push(msg);
                    total_readings += 1;
                }
            }
        }

        Self {
            index,
            source_endpoint_map,
            source_order,
            endpoint_name: endpoint_name.to_string(),
            total_readings,
        }
    }

    pub fn readings_for(&self, source: &str) -> Option<&[&'a Value]> {
        self.index.get(source).map(|v| v.as_slice())
    }

    pub fn source_endpoint_name(&self, source: &str) -> Option<&str> {
        self.source_endpoint_map.get(source).map(|s| s.as_str())
    }

    /// Source names in first-encounter order.
    pub fn all_sources(&self) -> &[String] {
        &self.source_order
    }

    pub fn endpoint_name(&self) -> &str {
        &self.endpoint_name
    }

    pub fn total_readings(&self) -> usize {
        self.total_readings
    }
}
