//! N-API control-plane bridge. Telemetry stays in Rust — only configuration
//! and stats cross the boundary.

use std::collections::HashMap;
use std::sync::Mutex;

use napi::bindgen_prelude::*;
use napi_derive::napi;
use serde::Deserialize;

use iotistica_runtime_engine::configuration::{
    ConfigSnapshot, EndpointBindings, EndpointConfig,
};
use iotistica_runtime_engine::lifecycle::{
    OrchestratorConfig, PublishOrchestrator,
};
use iotistica_runtime_ingestion::ipc::consumer::ConsumerConfig;
use iotistica_runtime_publishing::destinations::mqtt::{MqttConfig, MqttDestination};
use iotistica_runtime_publishing::routing::batch_router::CompiledBinding;
use iotistica_runtime_publishing::routing::RouteBinding;

#[napi(js_name = "getStatus")]
pub fn get_status() -> String {
    iotistica_runtime_engine::implementation_status().to_owned()
}

// ── Bridge config DTOs ────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeConfig {
    sink_capacity: Option<usize>,
    sink_byte_limit: Option<usize>,
    dispatch_channel_capacity: Option<usize>,
    shutdown_timeout_ms: Option<u64>,
    dispatch_max_items: Option<u32>,
    dispatch_max_bytes: Option<u64>,
    buffering_enabled: Option<bool>,
    buffering_db_path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MqttDestinationConfig {
    destination_id: u32,
    #[serde(flatten)]
    mqtt: MqttConfig,
    queue_items: Option<u32>,
    queue_bytes: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConfigUpdatePayload {
    endpoints: HashMap<String, EndpointBindingsPayload>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EndpointBindingsPayload {
    config: EndpointConfig,
    bindings: Vec<RouteBinding>,
}

// ── RuntimeBridge ─────────────────────────────────────────────────────────

#[napi]
pub struct RuntimeBridge {
    inner: Mutex<Option<PublishOrchestrator>>,
}

#[napi]
impl RuntimeBridge {
    #[napi(constructor)]
    pub fn new(config_json: String) -> Result<Self> {
        let cfg: BridgeConfig = serde_json::from_str(&config_json)
            .map_err(|e| Error::from_reason(format!("invalid config: {e}")))?;

        let mut oc = OrchestratorConfig::default();
        if let Some(v) = cfg.sink_capacity {
            oc.sink_capacity = v;
        }
        if let Some(v) = cfg.sink_byte_limit {
            oc.sink_byte_limit = v;
        }
        if let Some(v) = cfg.dispatch_channel_capacity {
            oc.dispatch_channel_capacity = v;
        }
        if let Some(ms) = cfg.shutdown_timeout_ms {
            oc.shutdown_timeout = std::time::Duration::from_millis(ms);
        }
        if let Some(v) = cfg.dispatch_max_items {
            oc.pipeline.dispatch_max_items = v;
        }
        if let Some(v) = cfg.dispatch_max_bytes {
            oc.pipeline.dispatch_max_bytes = v;
        }
        if let Some(true) = cfg.buffering_enabled {
            oc.buffering.enabled = true;
            if let Some(ref path) = cfg.buffering_db_path {
                oc.buffering.db_path = path.clone();
            }
        }

        let orchestrator = PublishOrchestrator::new(oc);
        Ok(Self {
            inner: Mutex::new(Some(orchestrator)),
        })
    }

    #[napi]
    pub fn register_mqtt_destination(&self, config_json: String) -> Result<()> {
        let cfg: MqttDestinationConfig = serde_json::from_str(&config_json)
            .map_err(|e| Error::from_reason(format!("invalid mqtt config: {e}")))?;

        let destination = MqttDestination::new(cfg.mqtt)
            .map_err(|e| Error::from_reason(format!("mqtt destination init: {e}")))?;

        let mut guard = self.inner.lock().unwrap();
        let orch = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("bridge already shut down"))?;
        orch.register_destination(
            cfg.destination_id,
            Box::new(destination),
            None,
            cfg.queue_items,
            cfg.queue_bytes,
        )
        .map_err(|e| Error::from_reason(e))
    }

    #[napi]
    pub fn update_config(&self, config_json: String) -> Result<()> {
        let payload: ConfigUpdatePayload = serde_json::from_str(&config_json)
            .map_err(|e| Error::from_reason(format!("invalid config update: {e}")))?;

        let mut endpoint_bindings = HashMap::new();
        for (name, ep) in payload.endpoints {
            let bindings = ep
                .bindings
                .into_iter()
                .map(CompiledBinding::compile)
                .collect();
            endpoint_bindings.insert(name, EndpointBindings {
                config: ep.config,
                bindings,
            });
        }

        let snapshot = ConfigSnapshot { endpoint_bindings };
        let guard = self.inner.lock().unwrap();
        let orch = guard
            .as_ref()
            .ok_or_else(|| Error::from_reason("bridge already shut down"))?;
        orch.update_config(snapshot);
        Ok(())
    }

    #[napi]
    pub fn add_endpoint(&self, config_json: String) -> Result<()> {
        let config: ConsumerConfig = serde_json::from_str(&config_json)
            .map_err(|e| Error::from_reason(format!("invalid endpoint config: {e}")))?;

        let mut guard = self.inner.lock().unwrap();
        let orch = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("bridge already shut down"))?;
        orch.add_endpoint(config)
            .map_err(|e| Error::from_reason(e))
    }

    #[napi]
    pub fn remove_endpoint(&self, endpoint_name: String) -> Result<()> {
        let mut guard = self.inner.lock().unwrap();
        let orch = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("bridge already shut down"))?;
        orch.remove_endpoint(&endpoint_name)
            .map_err(|e| Error::from_reason(e))
    }

    #[napi]
    pub fn start(&self) -> Result<()> {
        let mut guard = self.inner.lock().unwrap();
        let orch = guard
            .as_mut()
            .ok_or_else(|| Error::from_reason("bridge already shut down"))?;
        orch.start();
        Ok(())
    }

    #[napi]
    pub fn get_health(&self) -> Result<String> {
        let guard = self.inner.lock().unwrap();
        let orch = guard
            .as_ref()
            .ok_or_else(|| Error::from_reason("bridge already shut down"))?;
        let health = orch.health();
        serde_json::to_string(&health)
            .map_err(|e| Error::from_reason(format!("serialize health: {e}")))
    }

    #[napi]
    pub fn get_stats(&self) -> Result<String> {
        let guard = self.inner.lock().unwrap();
        let orch = guard
            .as_ref()
            .ok_or_else(|| Error::from_reason("bridge already shut down"))?;
        let (pipeline, accounting) = orch.stats();
        let endpoints = orch.endpoint_snapshots();
        let stats = serde_json::json!({
            "pipeline": pipeline,
            "accounting": accounting,
            "endpoints": endpoints,
        });
        serde_json::to_string(&stats)
            .map_err(|e| Error::from_reason(format!("serialize stats: {e}")))
    }

    #[napi]
    pub fn shutdown(&self) -> Result<String> {
        let mut guard = self.inner.lock().unwrap();
        let mut orch = guard
            .take()
            .ok_or_else(|| Error::from_reason("bridge already shut down"))?;
        let report = orch.shutdown();
        let json = serde_json::json!({
            "deadlineExceeded": report.deadline_exceeded,
            "destinationCount": report.destinations.len(),
        });
        Ok(json.to_string())
    }
}
