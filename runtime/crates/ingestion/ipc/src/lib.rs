mod consumer;

use iotistica_runtime_ingestion::ipc::server::{ServerConfig, ServerError, ServerHandle};
use napi::bindgen_prelude::*;
use napi_derive::napi;

#[napi::module_init]
fn init() {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .thread_name("iot-ipc-rt")
        .enable_all()
        .build()
        .expect("Failed to create iot-ipc tokio runtime");
    create_custom_tokio_runtime(rt);
}

fn server_err(e: ServerError) -> Error {
    Error::from_reason(e.to_string())
}

#[napi]
pub struct NativeIpcServer {
    handle: ServerHandle,
}

#[napi]
impl NativeIpcServer {
    #[napi(constructor)]
    pub fn new(
        socket_path: String,
        delimiter: String,
        label: Option<String>,
        database_path: Option<String>,
    ) -> Self {
        Self {
            handle: ServerHandle::new(ServerConfig {
                socket_path,
                delimiter,
                label,
                database_path,
            }),
        }
    }

    #[napi]
    pub fn start(&self) -> Result<()> {
        self.handle.start().map_err(server_err)
    }

    #[napi]
    pub fn send(&self, data: String) -> bool {
        self.handle.send(data)
    }

    #[napi]
    pub fn send_batch(&self, data: Buffer) -> bool {
        self.handle.send_batch(data.to_vec())
    }

    #[napi]
    pub fn create_batch_sender_ptr(&self) -> Result<i64> {
        let sender = self.handle.create_batch_sender().map_err(server_err)?;
        Ok(Box::into_raw(Box::new(sender)) as i64)
    }

    #[napi]
    pub fn release_batch_sender_ptr(&self, ptr: i64) {
        if ptr != 0 {
            unsafe {
                drop(Box::from_raw(ptr as *mut ipc_core::BatchSender));
            }
        }
    }

    #[napi]
    pub fn get_client_count(&self) -> u32 {
        self.handle.get_client_count()
    }

    #[napi]
    pub fn is_running(&self) -> bool {
        self.handle.is_running()
    }

    #[napi]
    pub fn get_stats(&self) -> String {
        self.handle.get_stats()
    }

    #[napi]
    pub fn get_queued_bytes(&self) -> f64 {
        self.handle.get_queued_bytes()
    }

    #[napi]
    pub fn get_eviction_stats(&self) -> String {
        self.handle.get_eviction_stats()
    }

    #[napi]
    pub fn stop(&self) -> Result<()> {
        self.handle.stop().map_err(server_err)
    }
}
