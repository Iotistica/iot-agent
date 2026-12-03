mod activity;
mod buffer;
mod formatter;

pub use activity::*;
pub use buffer::*;
pub use formatter::*;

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
