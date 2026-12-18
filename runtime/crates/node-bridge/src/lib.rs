//! Thin N-API control-plane boundary. Do not route telemetry through this crate.

use napi_derive::napi;

#[napi(js_name = "getStatus")]
pub fn get_status() -> String {
    iotistica_runtime_engine::implementation_status().to_owned()
}
