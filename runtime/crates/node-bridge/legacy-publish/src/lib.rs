// Temporary compatibility modules: compiled into the original publish addon.
#[path = "../../../metrics/src/activity/native.rs"]
mod activity;
#[path = "../../../storage/src/buffer/native.rs"]
mod buffer;
mod formatter;

pub use activity::*;
pub use buffer::*;
pub use formatter::*;

#[napi::module_init]
fn init() {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .thread_name("iot-pub-rt")
        .enable_all()
        .build()
        .expect("Failed to create iot-publish tokio runtime");
    napi::bindgen_prelude::create_custom_tokio_runtime(rt);
}

#[cfg(unix)]
pub(crate) fn set_thread_name(name: &str) {
    use libc::{prctl, PR_SET_NAME};
    let name_cstr = std::ffi::CString::new(&name[..15.min(name.len())])
        .unwrap_or_default();
    unsafe {
        let _ = prctl(PR_SET_NAME, name_cstr.as_ptr() as u64, 0, 0, 0);
    }
}

#[cfg(not(unix))]
pub(crate) fn set_thread_name(_name: &str) {}
