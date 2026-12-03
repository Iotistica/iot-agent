use napi::bindgen_prelude::*;
use napi::threadsafe_function::{
    ErrorStrategy, ThreadSafeCallContext, ThreadsafeFunction, ThreadsafeFunctionCallMode,
};
use napi::JsFunction;
use napi_derive::napi;
use std::io::{self, Read as IoRead, Write as IoWrite};
use std::net::Shutdown;
use std::sync::atomic::{AtomicU8, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::net::UnixStream;
#[cfg(windows)]
type UnixStream = std::net::TcpStream;

// Connection states
const STATE_DISCONNECTED: u8 = 0;
const STATE_CONNECTING: u8 = 1;
const STATE_CONNECTED: u8 = 2;

fn state_str(s: u8) -> &'static str {
    match s {
        STATE_CONNECTED => "connected",
        STATE_CONNECTING => "connecting",
        _ => "disconnected",
    }
}

// ── NAPI config ─────────────────────────────────────────────────────────────

#[napi(object)]
#[derive(Clone)]
pub struct IpcConsumerConfig {
    pub endpoint_name: String,
    pub socket_addr: String,
    pub delimiter: String,
    pub protocol: String,
    pub buffer_time_ms: u32,
    pub buffer_size: u32,
    pub max_messages_per_flush: u32,
    pub max_batch_bytes: u32,
    pub max_backlog: u32,
    pub buffer_capacity: Option<u32>,
}

// ── Batch payload passed to JS callback ─────────────────────────────────────

struct BatchPayload {
    data: Vec<u8>,
    count: u32,
    bytes: u32,
}

// ── Frame reassembly ────────────────────────────────────────────────────────

struct FrameReader {
    buf: Vec<u8>,
    delimiter: Vec<u8>,
    capacity: usize,
}

impl FrameReader {
    fn new(delimiter: &[u8], capacity: usize) -> Self {
        Self {
            buf: Vec::with_capacity(4096),
            delimiter: delimiter.to_vec(),
            capacity,
        }
    }

    fn append(&mut self, data: &[u8]) -> Vec<Vec<u8>> {
        let mut frames = Vec::new();

        if self.buf.is_empty() && data.is_empty() {
            return frames;
        }

        self.buf.extend_from_slice(data);

        if self.buf.len() > self.capacity {
            eprintln!(
                "[ipc-consumer] Buffer overflow ({} > {}), discarding",
                self.buf.len(),
                self.capacity
            );
            self.buf.clear();
            return frames;
        }

        let delim_len = self.delimiter.len();
        if delim_len == 0 {
            return frames;
        }

        let mut scan = 0;
        loop {
            let haystack = &self.buf[scan..];
            let pos = memchr_find(haystack, &self.delimiter);
            match pos {
                Some(idx) => {
                    let abs = scan + idx;
                    if abs > scan {
                        frames.push(self.buf[scan..abs].to_vec());
                    }
                    scan = abs + delim_len;
                }
                None => break,
            }
        }

        if scan > 0 {
            if scan >= self.buf.len() {
                self.buf.clear();
            } else {
                let tail = self.buf[scan..].to_vec();
                self.buf = tail;
            }
        }

        frames
    }

    fn reset(&mut self) {
        self.buf.clear();
    }
}

fn memchr_find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.len() == 1 {
        return memchr_single(haystack, needle[0]);
    }
    if needle.len() > haystack.len() {
        return None;
    }
    for i in 0..=(haystack.len() - needle.len()) {
        if &haystack[i..i + needle.len()] == needle {
            return Some(i);
        }
    }
    None
}

fn memchr_single(haystack: &[u8], byte: u8) -> Option<usize> {
    haystack.iter().position(|&b| b == byte)
}

// ── Batcher ─────────────────────────────────────────────────────────────────

struct Batcher {
    frames: Vec<Vec<u8>>,
    total_bytes: usize,
    first_frame_time: Option<Instant>,
    buffer_size: u32,
    buffer_time_ms: u32,
    max_batch_bytes: u32,
    max_backlog: u32,
    lifetime_shed: u64,
    shed_counter: Arc<AtomicU64>,
    endpoint_name: String,
}

impl Batcher {
    fn new(config: &IpcConsumerConfig, shed_counter: Arc<AtomicU64>) -> Self {
        Self {
            frames: Vec::with_capacity(256),
            total_bytes: 0,
            first_frame_time: None,
            buffer_size: config.buffer_size,
            buffer_time_ms: config.buffer_time_ms,
            max_batch_bytes: config.max_batch_bytes,
            max_backlog: config.max_backlog,
            lifetime_shed: 0,
            shed_counter,
            endpoint_name: config.endpoint_name.clone(),
        }
    }

    fn add(&mut self, frame: Vec<u8>) {
        let len = frame.len();
        if self.frames.is_empty() {
            self.first_frame_time = Some(Instant::now());
        }
        self.frames.push(frame);
        self.total_bytes += len;

        // Backlog shedding: drop oldest to 80% when exceeding max_backlog
        if self.max_backlog > 0 && self.frames.len() > self.max_backlog as usize {
            let target = (self.max_backlog as usize) * 80 / 100;
            let drop_count = self.frames.len() - target;
            let dropped: Vec<Vec<u8>> = self.frames.drain(..drop_count).collect();
            let dropped_bytes: usize = dropped.iter().map(|f| f.len()).sum();
            self.total_bytes = self.total_bytes.saturating_sub(dropped_bytes);
            self.lifetime_shed += drop_count as u64;
            self.shed_counter.fetch_add(drop_count as u64, Ordering::Relaxed);
            eprintln!(
                "[ipc-consumer] Shed {} oldest frames for '{}' (backlog was {}, capped to {}, lifetime shed: {})",
                drop_count,
                self.endpoint_name,
                target + drop_count,
                self.frames.len(),
                self.lifetime_shed
            );
        }
    }

    fn has_data(&self) -> bool {
        !self.frames.is_empty()
    }

    fn should_flush(&self) -> bool {
        if self.frames.is_empty() {
            return false;
        }
        // Hard limits
        if self.frames.len() >= 10000 || self.total_bytes >= 10 * 1024 * 1024 {
            return true;
        }
        // No buffering: flush every frame when both thresholds are zero
        if self.buffer_size == 0 && self.buffer_time_ms == 0 {
            return true;
        }
        // Count threshold
        if self.buffer_size > 0 && self.frames.len() >= self.buffer_size as usize {
            return true;
        }
        // Byte threshold
        if self.max_batch_bytes > 0 && self.total_bytes >= self.max_batch_bytes as usize {
            return true;
        }
        false
    }

    fn take_up_to(&mut self, limit: u32) -> (Vec<Vec<u8>>, usize) {
        let take_count = if limit == 0 {
            self.frames.len()
        } else {
            self.frames.len().min(limit as usize)
        };

        if take_count >= self.frames.len() {
            let frames = std::mem::take(&mut self.frames);
            let bytes = self.total_bytes;
            self.total_bytes = 0;
            self.first_frame_time = None;
            (frames, bytes)
        } else {
            let taken: Vec<Vec<u8>> = self.frames.drain(..take_count).collect();
            let taken_bytes: usize = taken.iter().map(|f| f.len()).sum();
            self.total_bytes = self.total_bytes.saturating_sub(taken_bytes);
            if self.frames.is_empty() {
                self.first_frame_time = None;
            }
            (taken, taken_bytes)
        }
    }

    fn flush_all(&mut self) -> (Vec<Vec<u8>>, usize) {
        self.take_up_to(0)
    }
}

fn build_json_array(frames: &[Vec<u8>]) -> Vec<u8> {
    if frames.is_empty() {
        return b"[]".to_vec();
    }
    let total: usize = frames.iter().map(|f| f.len()).sum::<usize>()
        + 2 // [ ]
        + frames.len().saturating_sub(1); // commas
    let mut buf = Vec::with_capacity(total);
    buf.push(b'[');
    for (i, frame) in frames.iter().enumerate() {
        if i > 0 {
            buf.push(b',');
        }
        buf.extend_from_slice(frame);
    }
    buf.push(b']');
    buf
}

// ── Control frame detection ─────────────────────────────────────────────────

const CONTROL_MARKER: &[u8] = b"\"__control\"";

fn is_control_frame(frame: &[u8]) -> bool {
    if frame.len() < 15 {
        return false;
    }
    memchr_find(frame, CONTROL_MARKER).is_some()
}

// ── Platform-aware connect ──────────────────────────────────────────────────

#[cfg(unix)]
fn connect_to_socket(addr: &str) -> io::Result<UnixStream> {
    UnixStream::connect(addr)
}

#[cfg(windows)]
fn connect_to_socket(addr: &str) -> io::Result<UnixStream> {
    let tcp_addr = if addr.contains(':') {
        addr.to_string()
    } else {
        let hash: u16 = addr.bytes().fold(0u16, |acc, b| acc.wrapping_add(b as u16));
        let port = 10000 + (hash % 50000);
        format!("127.0.0.1:{port}")
    };
    std::net::TcpStream::connect(&tcp_addr)
}

// ── Handshake ───────────────────────────────────────────────────────────────

fn handshake(stream: &mut UnixStream, protocol: &str) -> io::Result<Vec<u8>> {
    // Send subscription first (matches JS SocketConnection behavior)
    let sub = format!("{{\"subscribe\":[\"{protocol}\"]}}\n");
    stream.write_all(sub.as_bytes())?;

    // Read ACK line: {"ok":true}\n
    // The server sends this immediately on accept, so it should already be
    // in the socket buffer. Read into a small buf and find the newline.
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut ack_buf = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    loop {
        match stream.read(&mut byte) {
            Ok(0) => return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "EOF during handshake")),
            Ok(_) => {
                ack_buf.push(byte[0]);
                if byte[0] == b'\n' {
                    break;
                }
                if ack_buf.len() > 4096 {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, "ACK line too long"));
                }
            }
            Err(e) => return Err(e),
        }
    }

    // Validate ACK
    let ack_str = std::str::from_utf8(&ack_buf)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    if !ack_str.contains("\"ok\"") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("unexpected ACK: {ack_str}"),
        ));
    }

    // Return any remaining bytes read after the newline
    // (in this byte-by-byte approach there won't be any, but
    //  the design handles it for safety)
    Ok(Vec::new())
}

// ── Reconnection backoff ────────────────────────────────────────────────────

fn backoff_ms(attempt: u32) -> u64 {
    if attempt < 5 {
        // 500, 1000, 2000, 4000, 8000
        500 * (1u64 << attempt)
    } else {
        30_000 // fixed 30s poll
    }
}

fn sleep_interruptible(shutdown: &std::sync::atomic::AtomicBool, ms: u64) {
    let end = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < end {
        if shutdown.load(Ordering::Relaxed) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

// ── Reader thread ───────────────────────────────────────────────────────────

fn reader_loop(
    config: IpcConsumerConfig,
    shutdown: Arc<std::sync::atomic::AtomicBool>,
    state: Arc<AtomicU8>,
    shed_counter: Arc<AtomicU64>,
    tsfn_batch: ThreadsafeFunction<BatchPayload, ErrorStrategy::Fatal>,
    tsfn_control: ThreadsafeFunction<Vec<u8>, ErrorStrategy::Fatal>,
    tsfn_state: ThreadsafeFunction<String, ErrorStrategy::Fatal>,
) {
    let delimiter = config.delimiter.as_bytes().to_vec();
    let buffer_capacity = config.buffer_capacity.unwrap_or(1_048_576) as usize;
    let mut attempt = 0u32;

    while !shutdown.load(Ordering::Relaxed) {
        // Connect
        state.store(STATE_CONNECTING, Ordering::Relaxed);
        tsfn_state.call(
            "connecting".to_string(),
            ThreadsafeFunctionCallMode::NonBlocking,
        );

        let mut stream = match connect_to_socket(&config.socket_addr) {
            Ok(s) => s,
            Err(e) => {
                if attempt == 0 {
                    eprintln!(
                        "[ipc-consumer] '{}' connect failed: {e}",
                        config.endpoint_name
                    );
                }
                state.store(STATE_DISCONNECTED, Ordering::Relaxed);
                tsfn_state.call(
                    "reconnecting".to_string(),
                    ThreadsafeFunctionCallMode::NonBlocking,
                );
                sleep_interruptible(&shutdown, backoff_ms(attempt));
                attempt += 1;
                continue;
            }
        };

        // Handshake
        match handshake(&mut stream, &config.protocol) {
            Ok(_remaining) => {}
            Err(e) => {
                eprintln!(
                    "[ipc-consumer] '{}' handshake failed: {e}",
                    config.endpoint_name
                );
                stream.shutdown(Shutdown::Both).ok();
                state.store(STATE_DISCONNECTED, Ordering::Relaxed);
                tsfn_state.call(
                    "reconnecting".to_string(),
                    ThreadsafeFunctionCallMode::NonBlocking,
                );
                sleep_interruptible(&shutdown, backoff_ms(attempt));
                attempt += 1;
                continue;
            }
        }

        // Connected
        attempt = 0;
        state.store(STATE_CONNECTED, Ordering::Relaxed);
        tsfn_state.call(
            "connected".to_string(),
            ThreadsafeFunctionCallMode::NonBlocking,
        );
        eprintln!(
            "[ipc-consumer] '{}' connected to {}",
            config.endpoint_name, config.socket_addr
        );

        // Set read timeout for timer-based flush polling
        stream
            .set_read_timeout(Some(Duration::from_millis(50)))
            .ok();

        let mut reader = FrameReader::new(&delimiter, buffer_capacity);
        let mut batcher = Batcher::new(&config, Arc::clone(&shed_counter));
        let mut last_timer_flush = Instant::now();
        let mut read_buf = [0u8; 64 * 1024];

        // Read loop
        loop {
            if shutdown.load(Ordering::Relaxed) {
                break;
            }

            match (&stream).read(&mut read_buf) {
                Ok(0) => {
                    // EOF — server closed connection
                    eprintln!(
                        "[ipc-consumer] '{}' EOF from server",
                        config.endpoint_name
                    );
                    break;
                }
                Ok(n) => {
                    let frames = reader.append(&read_buf[..n]);
                    for frame in frames {
                        if is_control_frame(&frame) {
                            tsfn_control.call(frame, ThreadsafeFunctionCallMode::NonBlocking);
                        } else {
                            batcher.add(frame);
                        }
                    }
                }
                Err(ref e)
                    if e.kind() == io::ErrorKind::WouldBlock
                        || e.kind() == io::ErrorKind::TimedOut =>
                {
                    // Read timeout — fall through to flush check
                }
                Err(e) => {
                    eprintln!(
                        "[ipc-consumer] '{}' read error: {e}",
                        config.endpoint_name
                    );
                    break;
                }
            }

            // Check flush triggers
            let timer_due = config.buffer_time_ms > 0
                && last_timer_flush.elapsed()
                    >= Duration::from_millis(config.buffer_time_ms as u64);

            if batcher.should_flush() || (timer_due && batcher.has_data()) {
                flush_batch(&batcher_take(&mut batcher, config.max_messages_per_flush), &tsfn_batch);
                last_timer_flush = Instant::now();
            }
        }

        // Disconnected: flush remaining data before reconnect
        stream.shutdown(Shutdown::Both).ok();
        reader.reset();
        state.store(STATE_DISCONNECTED, Ordering::Relaxed);

        if batcher.has_data() {
            let (frames, bytes) = batcher.flush_all();
            flush_batch(&(frames, bytes), &tsfn_batch);
        }

        tsfn_state.call(
            "disconnected".to_string(),
            ThreadsafeFunctionCallMode::NonBlocking,
        );

        if !shutdown.load(Ordering::Relaxed) {
            eprintln!(
                "[ipc-consumer] '{}' disconnected, will reconnect",
                config.endpoint_name
            );
        }
    }

    eprintln!(
        "[ipc-consumer] '{}' reader thread exiting",
        config.endpoint_name
    );
}

fn batcher_take(batcher: &mut Batcher, max_per_flush: u32) -> (Vec<Vec<u8>>, usize) {
    batcher.take_up_to(max_per_flush)
}

fn flush_batch(
    batch: &(Vec<Vec<u8>>, usize),
    tsfn: &ThreadsafeFunction<BatchPayload, ErrorStrategy::Fatal>,
) {
    let (frames, bytes) = batch;
    if frames.is_empty() {
        return;
    }
    let json_buf = build_json_array(frames);
    let count = frames.len() as u32;
    tsfn.call(
        BatchPayload {
            data: json_buf,
            count,
            bytes: *bytes as u32,
        },
        ThreadsafeFunctionCallMode::NonBlocking,
    );
}

// ── NativeIpcConsumer NAPI class ────────────────────────────────────────────

#[napi]
pub struct NativeIpcConsumer {
    shutdown: Arc<std::sync::atomic::AtomicBool>,
    state: Arc<AtomicU8>,
    shed_readings: Arc<AtomicU64>,
    thread: std::sync::Mutex<Option<std::thread::JoinHandle<()>>>,
}

#[napi]
impl NativeIpcConsumer {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            shutdown: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            state: Arc::new(AtomicU8::new(STATE_DISCONNECTED)),
            shed_readings: Arc::new(AtomicU64::new(0)),
            thread: std::sync::Mutex::new(None),
        }
    }

    #[napi(ts_args_type = "config: IpcConsumerConfig, onBatch: (messagesJson: Buffer, messageCount: number, totalBytes: number) => void, onControl: (controlJson: Buffer) => void, onStateChange: (state: string) => void")]
    pub fn start(
        &self,
        config: IpcConsumerConfig,
        on_batch: JsFunction,
        on_control: JsFunction,
        on_state_change: JsFunction,
    ) -> Result<()> {
        let mut guard = self.thread.lock().map_err(|_| {
            Error::from_reason("lock poisoned")
        })?;
        if guard.is_some() {
            return Err(Error::from_reason("consumer already started"));
        }

        self.shutdown.store(false, Ordering::Relaxed);
        self.state.store(STATE_DISCONNECTED, Ordering::Relaxed);

        // Create threadsafe functions for cross-thread callbacks

        // onBatch: (Buffer, number, number) => void
        let tsfn_batch: ThreadsafeFunction<BatchPayload, ErrorStrategy::Fatal> =
            on_batch.create_threadsafe_function(0, |ctx: ThreadSafeCallContext<BatchPayload>| unsafe {
                let env = ctx.env.raw();
                Ok(vec![
                    ToNapiValue::to_napi_value(env, Buffer::from(ctx.value.data))?,
                    ToNapiValue::to_napi_value(env, ctx.value.count)?,
                    ToNapiValue::to_napi_value(env, ctx.value.bytes)?,
                ])
            })?;

        // onControl: (Buffer) => void
        let tsfn_control: ThreadsafeFunction<Vec<u8>, ErrorStrategy::Fatal> =
            on_control.create_threadsafe_function(0, |ctx: ThreadSafeCallContext<Vec<u8>>| unsafe {
                let env = ctx.env.raw();
                Ok(vec![
                    ToNapiValue::to_napi_value(env, Buffer::from(ctx.value))?,
                ])
            })?;

        // onStateChange: (string) => void
        let tsfn_state: ThreadsafeFunction<String, ErrorStrategy::Fatal> =
            on_state_change.create_threadsafe_function(0, |ctx: ThreadSafeCallContext<String>| unsafe {
                let env = ctx.env.raw();
                Ok(vec![
                    ToNapiValue::to_napi_value(env, ctx.value)?,
                ])
            })?;

        let shutdown = Arc::clone(&self.shutdown);
        let state = Arc::clone(&self.state);
        let shed_readings = Arc::clone(&self.shed_readings);

        let handle = std::thread::Builder::new()
            .name(format!("ipc-consumer-{}", config.endpoint_name))
            .spawn(move || {
                reader_loop(config, shutdown, state, shed_readings, tsfn_batch, tsfn_control, tsfn_state);
            })
            .map_err(|e| Error::from_reason(format!("spawn failed: {e}")))?;

        *guard = Some(handle);
        Ok(())
    }

    #[napi(getter)]
    pub fn state(&self) -> String {
        state_str(self.state.load(Ordering::Relaxed)).to_string()
    }

    #[napi(getter, js_name = "shedReadings")]
    pub fn shed_readings(&self) -> u32 {
        self.shed_readings.load(Ordering::Relaxed) as u32
    }

    #[napi]
    pub fn stop(&self) -> Result<()> {
        self.shutdown.store(true, Ordering::Relaxed);
        let handle = {
            let mut guard = self.thread.lock().map_err(|_| {
                Error::from_reason("lock poisoned")
            })?;
            guard.take()
        };
        if let Some(h) = handle {
            let _ = h.join();
        }
        Ok(())
    }
}
