use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use iotistica_runtime_publishing::routing::batch_router::CompiledBinding;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointConfig {
    pub endpoint_name: String,
    pub external_node_name: String,
    pub external_group_name: String,
    pub protocol: Option<String>,
}

pub struct EndpointBindings {
    pub config: EndpointConfig,
    pub bindings: Vec<CompiledBinding>,
}

pub struct ConfigSnapshot {
    pub endpoint_bindings: HashMap<String, EndpointBindings>,
}

impl ConfigSnapshot {
    pub fn empty() -> Self {
        Self {
            endpoint_bindings: HashMap::new(),
        }
    }

    pub fn bindings_for_endpoint(&self, endpoint: &str) -> Option<&EndpointBindings> {
        self.endpoint_bindings.get(endpoint)
    }
}

pub struct ConfigStore {
    inner: RwLock<Arc<ConfigSnapshot>>,
}

impl ConfigStore {
    pub fn new(initial: ConfigSnapshot) -> Self {
        Self {
            inner: RwLock::new(Arc::new(initial)),
        }
    }

    pub fn snapshot(&self) -> Arc<ConfigSnapshot> {
        Arc::clone(&self.inner.read().unwrap())
    }

    pub fn update(&self, snapshot: ConfigSnapshot) {
        *self.inner.write().unwrap() = Arc::new(snapshot);
    }
}
