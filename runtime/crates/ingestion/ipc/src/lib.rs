mod consumer;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use crossbeam_channel::{bounded, Sender, TrySendError};
use ipc_core::WriteMsg;
use napi::bindgen_prelude::*;
use napi_derive::napi;
use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[napi::module_init]
fn init() {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .thread_name("iot-ipc-rt")
        .enable_all()
        .build()
        .expect("Failed to create iot-ipc tokio runtime");
    create_custom_tokio_runtime(rt);
}

#[cfg(unix)]
use std::os::unix::net::{UnixListener, UnixStream};
#[cfg(unix)]
use std::os::unix::io::AsRawFd;

#[cfg(windows)]
type UnixListener = std::net::TcpListener;
#[cfg(windows)]
type UnixStream = std::net::TcpStream;

const SEND_CHANNEL_CAP: usize = 2048;
const MAX_QUEUED_BYTES: u64 = 128 * 1024 * 1024;
const PER_CLIENT_BUF_CAP: usize = 128 * 1024 * 1024;
const WRITER_THREADS: usize = 2;
const MAX_BATCH_AGE: Duration = Duration::from_secs(30);
const CLIENT_STALL_TIMEOUT: Duration = Duration::from_secs(60);
const COALESCE_MAX_BYTES: usize = 4 * 1024 * 1024;
const COALESCE_MAX_MSGS: u32 = 512;

struct PendingFrame {
    data: Arc<Vec<u8>>,
    offset: usize,
}

struct ClientState {
    stream: UnixStream,
    id: u32,
    write_buf: VecDeque<PendingFrame>,
    pending_bytes: usize,
    stalled_since: Option<Instant>,
}

impl ClientState {
    fn new(stream: UnixStream, id: u32) -> Self {
        Self { stream, id, write_buf: VecDeque::new(), pending_bytes: 0, stalled_since: None }
    }

    fn queue(&mut self, data: &Arc<Vec<u8>>, shed_counter: &AtomicU64) -> bool {
        if data.is_empty() { return true; }
        let Some(next) = self.pending_bytes.checked_add(data.len()) else { return false; };
        if next > PER_CLIENT_BUF_CAP {
            let target = PER_CLIENT_BUF_CAP * 80 / 100;
            let mut shed = 0u64;
            while self.pending_bytes + data.len() > target {
                match self.write_buf.pop_front() {
                    Some(frame) => {
                        let remaining = frame.data.len() - frame.offset;
                        self.pending_bytes -= remaining;
                        shed += 1;
                    }
                    None => break,
                }
            }
            if shed > 0 {
                shed_counter.fetch_add(shed, Ordering::Relaxed);
            }
            if self.pending_bytes + data.len() > PER_CLIENT_BUF_CAP {
                return false;
            }
        }
        self.write_buf.push_back(PendingFrame { data: Arc::clone(data), offset: 0 });
        self.pending_bytes += data.len();
        true
    }

    fn flush_buf(&mut self) -> io::Result<usize> {
        let mut total = 0;
        while let Some(frame) = self.write_buf.front_mut() {
            match self.stream.write(&frame.data[frame.offset..]) {
                Ok(0) => return Err(io::Error::new(io::ErrorKind::WriteZero, "write returned 0")),
                Ok(n) => {
                    frame.offset += n;
                    self.pending_bytes -= n;
                    total += n;
                    self.stalled_since = None;
                    if frame.offset == frame.data.len() {
                        self.write_buf.pop_front();
                    }
                }
                Err(ref e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(ref e) if e.kind() == io::ErrorKind::WouldBlock => {
                    self.stalled_since.get_or_insert_with(Instant::now);
                    break;
                }
                Err(e) => return Err(e),
            }
        }
        Ok(total)
    }
}

struct ServerInner {
    disk_worker: Mutex<Option<std::thread::JoinHandle<()>>>,
    acceptor_handle: Mutex<Option<std::thread::JoinHandle<()>>>,
    database_path: Option<String>,
    disk_bytes: AtomicU64,
    disk_failures: AtomicU64,
    disk_written: AtomicU64,
    socket_path: String,
    delimiter: Vec<u8>,
    label: String,
    running: AtomicBool,
    client_count: AtomicU32,
    next_client_id: AtomicU32,
    queued_bytes: AtomicU64,
    bytes_written: AtomicU64,
    msgs_written: AtomicU64,
    write_tx: Mutex<Option<Sender<WriteMsg>>>,
    clients: Mutex<Vec<ClientState>>,
    last_backpressure_log: Mutex<Instant>,
    last_stats_log: Mutex<Instant>,
    evicted_batches: AtomicU64,
    evicted_bytes: AtomicU64,
    stall_disconnects: AtomicU64,
    shed_frames: AtomicU64,
}

// WriteMsg is re-exported from ipc_core

#[napi]
pub struct NativeIpcServer {
    inner: Arc<ServerInner>,
}

#[cfg(unix)]
fn enlarge_send_buffer(stream: &UnixStream, size: i32) {
    let fd = stream.as_raw_fd();
    unsafe {
        libc::setsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_SNDBUF,
            &size as *const i32 as *const libc::c_void,
            std::mem::size_of::<i32>() as libc::socklen_t,
        );
    }
}

#[cfg(windows)]
fn enlarge_send_buffer(_stream: &UnixStream, _size: i32) {}

#[napi]
impl NativeIpcServer {
    #[napi(constructor)]
    pub fn new(socket_path: String, delimiter: String, label: Option<String>, database_path: Option<String>) -> Self {
        Self {
            inner: Arc::new(ServerInner {
                disk_worker: Mutex::new(None),
                acceptor_handle: Mutex::new(None),
                database_path: database_path.map(|path| {
                    std::path::Path::new(&path).with_file_name("ipc-buffer.sqlite")
                        .to_string_lossy().into_owned()
                }),
                disk_bytes: AtomicU64::new(0),
                disk_failures: AtomicU64::new(0),
                disk_written: AtomicU64::new(0),
                socket_path,
                delimiter: delimiter.into_bytes(),
                label: label.unwrap_or_else(|| "ipc".into()),
                running: AtomicBool::new(false),
                client_count: AtomicU32::new(0),
                next_client_id: AtomicU32::new(1),
                queued_bytes: AtomicU64::new(0),
                bytes_written: AtomicU64::new(0),
                msgs_written: AtomicU64::new(0),
                write_tx: Mutex::new(None),
                clients: Mutex::new(Vec::new()),
                last_backpressure_log: Mutex::new(Instant::now()),
                last_stats_log: Mutex::new(Instant::now()),
                evicted_batches: AtomicU64::new(0),
                evicted_bytes: AtomicU64::new(0),
                stall_disconnects: AtomicU64::new(0),
                shed_frames: AtomicU64::new(0),
            }),
        }
    }

    #[napi]
    pub fn start(&self) -> Result<()> {
        if self.inner.running.load(Ordering::Relaxed) {
            return Ok(());
        }

        let disk_worker_guard = self.inner.disk_worker.lock()
            .map_err(|_| Error::from_reason("IPC disk_worker mutex poisoned"))?;
        if disk_worker_guard.is_some() {
            return Err(Error::from_reason("IPC disk worker stopped; call stop before restarting"));
        }
        drop(disk_worker_guard);
        // Open and validate the dedicated Rust-owned spool before accepting traffic.
        let disk = match self.inner.database_path.as_ref() {
            Some(path) => Some(open_disk(path, &self.inner.socket_path)
                .map_err(|e| Error::from_reason(format!("IPC SQLite initialization path={path}: {e:?}")))?),
            None => None,
        };
        let (write_tx, write_rx) = bounded::<WriteMsg>(SEND_CHANNEL_CAP);
        match self.inner.write_tx.lock() {
            Ok(mut guard) => *guard = Some(write_tx),
            Err(poisoned) => *poisoned.into_inner() = Some(write_tx),
        }

        self.inner.running.store(true, Ordering::Relaxed);

        // Acceptor thread
        let inner = self.inner.clone();
        let acceptor = std::thread::Builder::new()
            .name(format!("{}-accept", inner.label))
            .spawn(move || {
                let listener = match create_listener(&inner.socket_path) {
                    Ok(l) => l,
                    Err(e) => {
                        eprintln!("[ipc] Failed to bind {}: {e}", inner.socket_path);
                        return;
                    }
                };
                listener.set_nonblocking(true).ok();

                while inner.running.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((mut stream, _addr)) => {
                            let id = inner.next_client_id.fetch_add(1, Ordering::Relaxed);

                            let ack = b"{\"ok\":true}\n";
                            if let Err(e) = stream.write_all(ack) {
                                eprintln!("[ipc] Client {id} ACK write failed: {e}");
                                stream.shutdown(Shutdown::Both).ok();
                                continue;
                            }

                            stream.set_read_timeout(Some(Duration::from_millis(200))).ok();
                            let mut sub_buf = [0u8; 512];
                            let _ = stream.read(&mut sub_buf);
                            stream.set_read_timeout(None).ok();

                            if let Err(e) = stream.set_nonblocking(true) {
                                eprintln!("[ipc] Client {id} nonblocking setup failed: {e}");
                                continue;
                            }
                            enlarge_send_buffer(&stream, 4 * 1024 * 1024);
                            let mut clients = match inner.clients.lock() {
                                Ok(g) => g,
                                Err(poisoned) => poisoned.into_inner(),
                            };
                            if inner.database_path.is_some() && !clients.is_empty() {
                                stream.shutdown(Shutdown::Both).ok();
                                continue;
                            }
                            clients.push(ClientState::new(stream, id));
                            inner.client_count.store(clients.len() as u32, Ordering::Relaxed);
                            drop(clients);
                            eprintln!("[ipc] Client {id} connected (total: {})",
                                inner.client_count.load(Ordering::Relaxed));
                        }
                        Err(ref e) if e.kind() == io::ErrorKind::WouldBlock => {
                            std::thread::sleep(Duration::from_millis(50));
                        }
                        Err(e) => {
                            if inner.running.load(Ordering::Relaxed) {
                                eprintln!("[ipc] Accept error: {e}");
                            }
                            break;
                        }
                    }
                }

                drop(listener);
            })
            .map_err(|e| Error::from_reason(format!("spawn acceptor: {e}")))?;
        match self.inner.acceptor_handle.lock() {
            Ok(mut guard) => *guard = Some(acceptor),
            Err(poisoned) => *poisoned.into_inner() = Some(acceptor),
        }

        // Writer threads
        if let Some(conn) = disk {
            let inner = self.inner.clone();
            let worker = std::thread::Builder::new().name(format!("{}-disk", inner.label))
                .spawn(move || disk_loop(write_rx, inner, conn))
                .map_err(|e| Error::from_reason(format!("spawn disk worker: {e}")))?;
            match self.inner.disk_worker.lock() {
                Ok(mut guard) => *guard = Some(worker),
                Err(poisoned) => *poisoned.into_inner() = Some(worker),
            }
            return Ok(());
        }
        for t in 0..WRITER_THREADS {
            let rx = write_rx.clone();
            let inner = self.inner.clone();
            std::thread::Builder::new()
                .name(format!("{}-wr-{t}", inner.label))
                .spawn(move || {
                    writer_loop(rx, inner);
                })
                .map_err(|e| Error::from_reason(format!("spawn writer: {e}")))?;
        }
        drop(write_rx);

        Ok(())
    }

    #[napi]
    pub fn send(&self, data: String) -> bool {
        let tx_guard = match self.inner.write_tx.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let tx = match tx_guard.as_ref() {
            Some(tx) => tx,
            None => return false,
        };

        let queued = self.inner.queued_bytes.load(Ordering::Relaxed);
        if queued > MAX_QUEUED_BYTES {
            if let Ok(mut last) = self.inner.last_backpressure_log.lock() {
                if last.elapsed() >= Duration::from_secs(10) {
                    eprintln!(
                        "[ipc] Backpressure: {:.1}MB queued (cap {:.0}MB), skipping",
                        queued as f64 / 1_048_576.0,
                        MAX_QUEUED_BYTES as f64 / 1_048_576.0,
                    );
                    *last = Instant::now();
                }
            }
            return false;
        }

        let mut frame = data.into_bytes();
        frame.extend_from_slice(&self.inner.delimiter);
        let frame_len = frame.len() as u64;

        let cap = if self.inner.database_path.is_some() { 32 * 1024 * 1024 } else { MAX_QUEUED_BYTES };
        if self.inner.queued_bytes.load(Ordering::Relaxed).saturating_add(frame_len) > cap { return false; }
        self.inner.queued_bytes.fetch_add(frame_len, Ordering::Relaxed);
        match tx.try_send(WriteMsg::Data(frame, Instant::now())) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => {
                self.inner.queued_bytes.fetch_sub(frame_len, Ordering::Relaxed);
                false
            }
        }
    }

    #[napi]
    pub fn send_batch(&self, data: Buffer) -> bool {
        let tx_guard = match self.inner.write_tx.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let tx = match tx_guard.as_ref() {
            Some(tx) => tx,
            None => return false,
        };

        let queued = self.inner.queued_bytes.load(Ordering::Relaxed);
        if queued > MAX_QUEUED_BYTES {
            if let Ok(mut last) = self.inner.last_backpressure_log.lock() {
                if last.elapsed() >= Duration::from_secs(10) {
                    eprintln!(
                        "[ipc] Backpressure: {:.1}MB queued (cap {:.0}MB), skipping batch",
                        queued as f64 / 1_048_576.0,
                        MAX_QUEUED_BYTES as f64 / 1_048_576.0,
                    );
                    *last = Instant::now();
                }
            }
            return false;
        }

        let bytes = data.to_vec();
        let len = bytes.len() as u64;

        let cap = if self.inner.database_path.is_some() { 32 * 1024 * 1024 } else { MAX_QUEUED_BYTES };
        if self.inner.queued_bytes.load(Ordering::Relaxed).saturating_add(len) > cap { return false; }
        self.inner.queued_bytes.fetch_add(len, Ordering::Relaxed);
        match tx.try_send(WriteMsg::Batch(bytes, Instant::now())) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => {
                self.inner.queued_bytes.fetch_sub(len, Ordering::Relaxed);
                false
            }
        }
    }

    /// Create a BatchSender and return its heap pointer as i64.
    /// The caller MUST call release_batch_sender_ptr when done.
    #[napi]
    pub fn create_batch_sender_ptr(&self) -> Result<i64> {
        let tx_guard = self.inner.write_tx.lock()
            .map_err(|_| Error::from_reason("IPC write_tx mutex poisoned"))?;
        let tx = tx_guard.as_ref()
            .ok_or_else(|| Error::from_reason("IPC server not started"))?;
        let sender = ipc_core::BatchSender::new(tx.clone());
        Ok(Box::into_raw(Box::new(sender)) as i64)
    }

    /// Drop a BatchSender previously created by create_batch_sender_ptr.
    #[napi]
    pub fn release_batch_sender_ptr(&self, ptr: i64) {
        if ptr != 0 {
            unsafe { drop(Box::from_raw(ptr as *mut ipc_core::BatchSender)); }
        }
    }

    #[napi]
    pub fn get_client_count(&self) -> u32 {
        self.inner.client_count.load(Ordering::Relaxed)
    }

    #[napi]
    pub fn is_running(&self) -> bool {
        self.inner.running.load(Ordering::Relaxed)
    }

    #[napi]
    pub fn get_stats(&self) -> String {
        let queued = self.inner.queued_bytes.load(Ordering::Relaxed);
        let written = self.inner.bytes_written.load(Ordering::Relaxed);
        let msgs = self.inner.msgs_written.load(Ordering::Relaxed);
        let evicted = self.inner.evicted_batches.load(Ordering::Relaxed);
        let evicted_mb = self.inner.evicted_bytes.load(Ordering::Relaxed) as f64 / 1_048_576.0;
        let stalls = self.inner.stall_disconnects.load(Ordering::Relaxed);
        let shed = self.inner.shed_frames.load(Ordering::Relaxed);
        let clients = match self.inner.clients.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let buf_total: usize = clients.iter().map(|c| c.pending_bytes).sum();
        let stalled_count = clients.iter().filter(|c| c.stalled_since.is_some()).count();
        format!(
            "queued={:.1}MB written={:.1}MB msgs={} client_bufs={:.1}MB evicted={} evicted_mb={:.1} stall_disconnects={} stalled_clients={} shed_frames={} disk_bytes={} disk_failures={} disk_socket_completed={}",
            queued as f64 / 1_048_576.0,
            written as f64 / 1_048_576.0,
            msgs,
            buf_total as f64 / 1_048_576.0,
            evicted,
            evicted_mb,
            stalls,
            stalled_count,
            shed,
            self.inner.disk_bytes.load(Ordering::Relaxed),
            self.inner.disk_failures.load(Ordering::Relaxed),
            self.inner.disk_written.load(Ordering::Relaxed),
        )
    }

    #[napi]
    pub fn get_queued_bytes(&self) -> f64 {
        self.inner.queued_bytes.load(Ordering::Relaxed) as f64
    }

    #[napi]
    pub fn get_eviction_stats(&self) -> String {
        let batches = self.inner.evicted_batches.load(Ordering::Relaxed);
        let bytes = self.inner.evicted_bytes.load(Ordering::Relaxed);
        let stalls = self.inner.stall_disconnects.load(Ordering::Relaxed);
        let shed = self.inner.shed_frames.load(Ordering::Relaxed);
        format!(
            "evicted_batches={} evicted_bytes={:.1}MB stall_disconnects={} shed_frames={}",
            batches,
            bytes as f64 / 1_048_576.0,
            stalls,
            shed,
        )
    }

    #[napi]
    pub fn stop(&self) -> Result<()> {
        self.inner.running.store(false, Ordering::Relaxed);

        match self.inner.write_tx.lock() {
            Ok(mut guard) => { guard.take(); }
            Err(poisoned) => { poisoned.into_inner().take(); }
        }

        match self.inner.disk_worker.lock() {
            Ok(mut guard) => {
                if let Some(worker) = guard.take() {
                    if worker.join().is_err() { eprintln!("[ipc] disk worker panicked during shutdown"); }
                }
            }
            Err(poisoned) => {
                if let Some(worker) = poisoned.into_inner().take() {
                    worker.join().ok();
                }
            }
        }

        match self.inner.acceptor_handle.lock() {
            Ok(mut guard) => {
                if let Some(acceptor) = guard.take() {
                    if acceptor.join().is_err() { eprintln!("[ipc] acceptor thread panicked during shutdown"); }
                }
            }
            Err(poisoned) => {
                if let Some(acceptor) = poisoned.into_inner().take() {
                    acceptor.join().ok();
                }
            }
        }

        match self.inner.clients.lock() {
            Ok(mut clients) => {
                for client in clients.drain(..) {
                    client.stream.shutdown(Shutdown::Both).ok();
                }
            }
            Err(poisoned) => {
                for client in poisoned.into_inner().drain(..) {
                    client.stream.shutdown(Shutdown::Both).ok();
                }
            }
        }
        self.inner.client_count.store(0, Ordering::Relaxed);

        #[cfg(unix)]
        std::fs::remove_file(&self.inner.socket_path).ok();

        Ok(())
    }
}

fn broadcast_frame(inner: &ServerInner, data: Vec<u8>) {
    let data = Arc::new(data);
    let mut clients = match inner.clients.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    let mut disconnected = Vec::new();

    for client in clients.iter_mut() {
        if !client.queue(&data, &inner.shed_frames) {
            eprintln!(
                "[ipc] Client {} buffer full after shedding ({:.1}MB), disconnecting",
                client.id,
                client.pending_bytes as f64 / 1_048_576.0,
            );
            client.stream.shutdown(Shutdown::Both).ok();
            disconnected.push(client.id);
            continue;
        }

        match client.flush_buf() {
            Ok(n) => {
                if n > 0 {
                    inner.bytes_written.fetch_add(n as u64, Ordering::Relaxed);
                }
            }
            Err(_) => {
                eprintln!("[ipc] Client {} disconnected (write error)", client.id);
                client.stream.shutdown(Shutdown::Both).ok();
                disconnected.push(client.id);
            }
        }
    }

    if !disconnected.is_empty() {
        clients.retain(|c| !disconnected.contains(&c.id));
        inner.client_count.store(clients.len() as u32, Ordering::Relaxed);
    }

    inner.msgs_written.fetch_add(1, Ordering::Relaxed);
}

fn flush_pending_buffers(inner: &ServerInner) {
    let mut clients = match inner.clients.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    let mut disconnected = Vec::new();

    for client in clients.iter_mut() {
        if let Some(stalled_at) = client.stalled_since {
            let stall_duration = stalled_at.elapsed();
            if stall_duration > CLIENT_STALL_TIMEOUT {
                eprintln!(
                    "[ipc] Client {} stalled for {:.1}s (limit {}s, buf={:.1}MB), disconnecting",
                    client.id,
                    stall_duration.as_secs_f64(),
                    CLIENT_STALL_TIMEOUT.as_secs(),
                    client.pending_bytes as f64 / 1_048_576.0,
                );
                inner.stall_disconnects.fetch_add(1, Ordering::Relaxed);
                client.stream.shutdown(Shutdown::Both).ok();
                disconnected.push(client.id);
                continue;
            }
        }
        if client.write_buf.is_empty() {
            continue;
        }
        match client.flush_buf() {
            Ok(n) => {
                if n > 0 {
                    inner.bytes_written.fetch_add(n as u64, Ordering::Relaxed);
                }
            }
            Err(_) => {
                eprintln!("[ipc] Client {} disconnected (flush error)", client.id);
                client.stream.shutdown(Shutdown::Both).ok();
                disconnected.push(client.id);
            }
        }
    }

    if !disconnected.is_empty() {
        clients.retain(|c| !disconnected.contains(&c.id));
        inner.client_count.store(clients.len() as u32, Ordering::Relaxed);
    }
}

fn process_write_msg(msg: WriteMsg, inner: &ServerInner) -> Option<Vec<u8>> {
    match msg {
        WriteMsg::Data(data, created_at) => {
            let data_len = data.len() as u64;
            inner.queued_bytes.fetch_sub(data_len, Ordering::Relaxed);
            if created_at.elapsed() > MAX_BATCH_AGE {
                inner.evicted_batches.fetch_add(1, Ordering::Relaxed);
                inner.evicted_bytes.fetch_add(data_len, Ordering::Relaxed);
                None
            } else {
                Some(data)
            }
        }
        WriteMsg::Batch(raw, created_at) => {
            let raw_len = raw.len() as u64;
            inner.queued_bytes.fetch_sub(raw_len, Ordering::Relaxed);
            if created_at.elapsed() > MAX_BATCH_AGE {
                inner.evicted_batches.fetch_add(1, Ordering::Relaxed);
                inner.evicted_bytes.fetch_add(raw_len, Ordering::Relaxed);
                None
            } else {
                match decode_batch_to_json(&raw) {
                    Some(mut json) => {
                        json.extend_from_slice(&inner.delimiter);
                        Some(json)
                    }
                    None => {
                        eprintln!("[ipc] Failed to decode batch ({raw_len} bytes)");
                        None
                    }
                }
            }
        }
        WriteMsg::Stop => None,
    }
}

fn writer_loop(rx: crossbeam_channel::Receiver<WriteMsg>, inner: Arc<ServerInner>) {
    let mut last_maintenance = Instant::now();
    loop {
        if last_maintenance.elapsed() >= Duration::from_millis(50) {
            flush_pending_buffers(&inner);
            last_maintenance = Instant::now();
        }
        match rx.recv_timeout(Duration::from_millis(5)) {
            Ok(WriteMsg::Stop) => break,
            Ok(first_msg) => {
                let mut coalesced = match process_write_msg(first_msg, &inner) {
                    Some(bytes) => bytes,
                    None => continue,
                };
                let mut coalesced_count = 1u32;

                while coalesced.len() < COALESCE_MAX_BYTES && coalesced_count < COALESCE_MAX_MSGS {
                    match rx.try_recv() {
                        Ok(WriteMsg::Stop) => {
                            broadcast_frame(&inner, coalesced);
                            return;
                        }
                        Ok(msg) => {
                            if let Some(bytes) = process_write_msg(msg, &inner) {
                                coalesced.extend_from_slice(&bytes);
                                coalesced_count += 1;
                            }
                        }
                        Err(_) => break,
                    }
                }

                broadcast_frame(&inner, coalesced);
            }
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                flush_pending_buffers(&inner);
            }
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
        }

        let Ok(mut last) = inner.last_stats_log.lock() else { continue };
        if last.elapsed() >= Duration::from_secs(30) {
            let written = inner.bytes_written.load(Ordering::Relaxed);
            let msgs = inner.msgs_written.load(Ordering::Relaxed);
            let evicted = inner.evicted_batches.load(Ordering::Relaxed);
            let evicted_mb = inner.evicted_bytes.load(Ordering::Relaxed) as f64 / 1_048_576.0;
            let stalls = inner.stall_disconnects.load(Ordering::Relaxed);
            let shed = inner.shed_frames.load(Ordering::Relaxed);
            let clients = match inner.clients.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            let buf_total: usize = clients.iter().map(|c| c.pending_bytes).sum();
            let stalled_count = clients.iter().filter(|c| c.stalled_since.is_some()).count();
            eprintln!(
                "[ipc] stats: written={:.1}MB msgs={} clients={} pending_bufs={:.1}MB evicted={} evicted_mb={:.1} stall_disconnects={} stalled_clients={} shed_frames={}",
                written as f64 / 1_048_576.0,
                msgs,
                clients.len(),
                buf_total as f64 / 1_048_576.0,
                evicted,
                evicted_mb,
                stalls,
                stalled_count,
                shed,
            );
            *last = Instant::now();
        }
    }
}

#[cfg(unix)]
fn create_listener(path: &str) -> io::Result<UnixListener> {
    std::fs::remove_file(path).ok();
    UnixListener::bind(path)
}

#[cfg(windows)]
fn create_listener(path: &str) -> io::Result<UnixListener> {
    let addr = if path.contains(':') {
        path.to_string()
    } else {
        let hash: u16 = path.bytes().fold(0u16, |acc, b| acc.wrapping_add(b as u16));
        let port = 10000 + (hash % 50000);
        format!("127.0.0.1:{port}")
    };
    eprintln!("[ipc] Windows mode: listening on TCP {addr}");
    UnixListener::bind(&addr)
}

// ---- Binary batch decoding → JSON serialization ----
//
// Format v1 (written by RustSocketServer.encodeBatch in TypeScript):
//
//   [1 byte]  version = 1
//   [4 bytes] u32 LE point count
//   [str]     batch timestamp (ISO 8601)
//
//   Per point:
//     [4 bytes] u32 LE bitmask (which optional fields are present)
//     [str]     timestamp
//     [str]     deviceName
//     if bit 0:  [str] deviceId
//     if bit 1:  [str] endpoint_uuid
//     if bit 2:  [str] device_uuid
//     if bit 3:  [str] protocol
//     if bit 4:  [str] resolvedDisplayName
//     if bit 5:  [str] deviceDisplayName
//     [str]     metric
//     [1 byte]  value type: 0=null 1=f64 2=true 3=false 4=string
//       if 1: [8 bytes] f64 LE
//       if 4: [str]
//     if bit 14: [str] unit
//     [1 byte]  quality: 0=GOOD 1=BAD 2=UNCERTAIN
//     if bit 6:  [str] qualityCode
//     if bit 7:  [str] rawObjectName
//     if bit 8:  [str] rawPointName
//     if bit 9:  [str] normalizationName
//     if bit 10: [str] normalizationDeviceName
//     if bit 11: [str] sourceEndpointName
//     if bit 12: [str] pointUuid
//     bit 13: writable flag (no data bytes)
//
//   [str] = [2 bytes u16 LE length] [utf-8 bytes]

struct BufReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> BufReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }

    fn read_u8(&mut self) -> Option<u8> {
        if self.remaining() < 1 { return None; }
        let v = self.data[self.pos];
        self.pos += 1;
        Some(v)
    }

    fn read_u16(&mut self) -> Option<u16> {
        if self.remaining() < 2 { return None; }
        let v = u16::from_le_bytes([self.data[self.pos], self.data[self.pos + 1]]);
        self.pos += 2;
        Some(v)
    }

    fn read_u32(&mut self) -> Option<u32> {
        if self.remaining() < 4 { return None; }
        let v = u32::from_le_bytes([
            self.data[self.pos], self.data[self.pos + 1],
            self.data[self.pos + 2], self.data[self.pos + 3],
        ]);
        self.pos += 4;
        Some(v)
    }

    fn read_f64(&mut self) -> Option<f64> {
        if self.remaining() < 8 { return None; }
        let v = f64::from_le_bytes([
            self.data[self.pos], self.data[self.pos + 1],
            self.data[self.pos + 2], self.data[self.pos + 3],
            self.data[self.pos + 4], self.data[self.pos + 5],
            self.data[self.pos + 6], self.data[self.pos + 7],
        ]);
        self.pos += 8;
        Some(v)
    }

    fn read_str(&mut self) -> Option<&'a [u8]> {
        let len = self.read_u16()? as usize;
        if self.remaining() < len { return None; }
        let s = &self.data[self.pos..self.pos + len];
        self.pos += len;
        Some(s)
    }
}

const HEX: [u8; 16] = *b"0123456789abcdef";

fn write_json_escaped(out: &mut Vec<u8>, s: &[u8]) {
    for &b in s {
        match b {
            b'"' => out.extend_from_slice(b"\\\""),
            b'\\' => out.extend_from_slice(b"\\\\"),
            b'\n' => out.extend_from_slice(b"\\n"),
            b'\r' => out.extend_from_slice(b"\\r"),
            b'\t' => out.extend_from_slice(b"\\t"),
            b if b < 0x20 => {
                out.extend_from_slice(b"\\u00");
                out.push(HEX[(b >> 4) as usize]);
                out.push(HEX[(b & 0x0f) as usize]);
            }
            _ => out.push(b),
        }
    }
}

fn write_json_number(out: &mut Vec<u8>, v: f64) {
    if v.is_nan() || v.is_infinite() {
        out.extend_from_slice(b"null");
    } else {
        write!(out, "{}", v).unwrap();
    }
}

fn write_json_key_str(out: &mut Vec<u8>, key: &[u8], val: &[u8]) {
    out.extend_from_slice(b",\"");
    out.extend_from_slice(key);
    out.extend_from_slice(b"\":\"");
    write_json_escaped(out, val);
    out.push(b'"');
}

fn write_opt_field(
    reader: &mut BufReader,
    out: &mut Vec<u8>,
    mask: u32,
    bit: u32,
    name: &[u8],
) -> Option<()> {
    if mask & (1 << bit) != 0 {
        let val = reader.read_str()?;
        write_json_key_str(out, name, val);
    }
    Some(())
}

const OPT_NAMES_A: [&[u8]; 6] = [
    b"deviceId",
    b"endpoint_uuid",
    b"device_uuid",
    b"protocol",
    b"resolvedDisplayName",
    b"deviceDisplayName",
];

const OPT_NAMES_B: [&[u8]; 7] = [
    b"qualityCode",
    b"rawObjectName",
    b"rawPointName",
    b"normalizationName",
    b"normalizationDeviceName",
    b"sourceEndpointName",
    b"pointUuid",
];

fn write_reading_json(reader: &mut BufReader, out: &mut Vec<u8>) -> Option<()> {
    let mask = reader.read_u32()?;

    out.push(b'{');

    let ts = reader.read_str()?;
    out.extend_from_slice(b"\"timestamp\":\"");
    write_json_escaped(out, ts);
    out.push(b'"');

    let dn = reader.read_str()?;
    write_json_key_str(out, b"deviceName", dn);

    for (i, name) in OPT_NAMES_A.iter().enumerate() {
        write_opt_field(reader, out, mask, i as u32, name)?;
    }

    let metric = reader.read_str()?;
    write_json_key_str(out, b"metric", metric);

    out.extend_from_slice(b",\"value\":");
    let vtype = reader.read_u8()?;
    match vtype {
        0 => out.extend_from_slice(b"null"),
        1 => {
            let v = reader.read_f64()?;
            write_json_number(out, v);
        }
        2 => out.extend_from_slice(b"true"),
        3 => out.extend_from_slice(b"false"),
        4 => {
            let s = reader.read_str()?;
            out.push(b'"');
            write_json_escaped(out, s);
            out.push(b'"');
        }
        _ => out.extend_from_slice(b"null"),
    }

    if mask & (1 << 14) != 0 {
        let unit = reader.read_str()?;
        write_json_key_str(out, b"unit", unit);
    }

    let q = reader.read_u8()?;
    out.extend_from_slice(b",\"quality\":\"");
    out.extend_from_slice(match q {
        0 => b"GOOD" as &[u8],
        1 => b"BAD",
        _ => b"UNCERTAIN",
    });
    out.push(b'"');

    for (i, name) in OPT_NAMES_B.iter().enumerate() {
        write_opt_field(reader, out, mask, (i + 6) as u32, name)?;
    }

    if mask & (1 << 13) != 0 {
        out.extend_from_slice(b",\"writable\":true");
    }

    out.push(b'}');
    Some(())
}

fn decode_batch_to_json(buf: &[u8]) -> Option<Vec<u8>> {
    let mut reader = BufReader::new(buf);

    let version = reader.read_u8()?;
    if version != 1 {
        eprintln!("[ipc] Unknown batch format version: {version}");
        return None;
    }

    let count = reader.read_u32()?;
    if count as usize > reader.remaining() {
        eprintln!("[ipc] Batch count ({count}) exceeds remaining buffer ({} bytes), rejecting", reader.remaining());
        return None;
    }
    let batch_ts = reader.read_str()?;

    let mut out = Vec::with_capacity(count as usize * 400 + 128);

    if count == 1 {
        write_reading_json(&mut reader, &mut out)?;
    } else {
        out.extend_from_slice(b"{\"timestamp\":\"");
        write_json_escaped(&mut out, batch_ts);
        out.extend_from_slice(b"\",\"readings\":[");
        for i in 0..count {
            if i > 0 {
                out.push(b',');
            }
            write_reading_json(&mut reader, &mut out)?;
        }
        out.extend_from_slice(b"]}");
    }

    Some(out)
}


// SQLite POC: single consumer, write-ahead spool, socket-write completion only.
// No application ACK: reconnect may replay a partially delivered batch.
const DISK_CAP: u64 = 1024 * 1024 * 1024;
// Never open the application database from this addon. The constructor derives
// the dedicated sibling path even when the existing TS wrapper passes agent.sqlite.
fn open_disk(path: &str, source: &str) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE)?;
    conn.busy_timeout(Duration::from_millis(1000))?;
    let mode: String = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(rusqlite::Error::InvalidQuery);
    }
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS ipc_buffer_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        reading_count INTEGER NOT NULL,
        payload_size INTEGER NOT NULL,
        payload BLOB NOT NULL
    ); CREATE INDEX IF NOT EXISTS idx_ipc_buffer_queue_source_id
        ON ipc_buffer_queue(source_id,id);")?;
    let mut stmt = conn.prepare("PRAGMA quick_check")?;
    let checks = stmt.query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    if checks.len() != 1 || checks[0] != "ok" {
        eprintln!("[ipc] FATAL integrity check path={path} source={source} errors={:?}", checks);
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
            Some("IPC spool quick_check failed".into())));
    }
    let version: String = conn.query_row("SELECT sqlite_source_id()", [], |r| r.get(0))?;
    let bytes: i64 = conn.query_row("SELECT COALESCE(SUM(payload_size),0) FROM ipc_buffer_queue WHERE source_id=?1", [source], |r| r.get(0))?;
    eprintln!("[ipc] disk ready path={path} source={source} journal={mode} sqlite={version} quick_check=ok pending_bytes={bytes}");
    Ok(conn)
}

fn disk_error(inner: &ServerInner, last: &mut Option<Instant>, operation: &str,
              error: &rusqlite::Error, row: Option<i64>) -> bool {
    let retry = matches!(error, rusqlite::Error::SqliteFailure(e, _)
        if matches!(e.code, rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked));
    inner.disk_failures.fetch_add(1, Ordering::Relaxed);
    if !retry || last.map_or(true, |t| t.elapsed() >= Duration::from_secs(10)) {
        eprintln!("[ipc] disk {} operation={} path={:?} source={} row={:?} error={:?} pending_bytes={} queued_bytes={} failures={}",
            if retry { "WARN" } else { "FATAL" }, operation, inner.database_path,
            inner.socket_path, row, error, inner.disk_bytes.load(Ordering::Relaxed),
            inner.queued_bytes.load(Ordering::Relaxed), inner.disk_failures.load(Ordering::Relaxed));
        *last = Some(Instant::now());
    }
    if retry { std::thread::sleep(Duration::from_millis(100)); }
    retry
}

fn disk_loop(rx: crossbeam_channel::Receiver<WriteMsg>, inner: Arc<ServerInner>, mut conn: Connection) {
    let source = inner.socket_path.as_str();
    let mut bytes: u64 = match conn.query_row("SELECT COALESCE(SUM(payload_size),0) FROM ipc_buffer_queue WHERE source_id=?1", [source], |r| r.get(0)) {
        Ok(n) => n,
        Err(e) => {
            disk_error(&inner, &mut None, "startup", &e, None);
            inner.running.store(false, Ordering::Relaxed);
            match inner.write_tx.lock() {
                Ok(mut g) => { g.take(); }
                Err(poisoned) => { poisoned.into_inner().take(); }
            }
            return;
        }
    };
    inner.disk_bytes.store(bytes, Ordering::Relaxed);
    // (row id, payload bytes, client id); at most one expanded frame in flight.
    let mut pending: Option<(i64, u64, u32)> = None;
    let mut completed: Option<(i64, u64)> = None;
    let mut closed = false;
    let mut last_error = None;
    let mut last_summary = Instant::now();
    let mut rejected_total = 0u64;
    let mut fatal = false;
    loop {
        if last_summary.elapsed() >= Duration::from_secs(30) {
            eprintln!("[ipc] disk stats source={} pending_bytes={} queued_bytes={} socket_completed={} failures={} rejected_frames={}", source, bytes, inner.queued_bytes.load(Ordering::Relaxed), inner.disk_written.load(Ordering::Relaxed), inner.disk_failures.load(Ordering::Relaxed), rejected_total);
            last_summary = Instant::now();
        }
        let mut incoming = Vec::new();
        match rx.recv_timeout(Duration::from_millis(if bytes > 0 && inner.client_count.load(Ordering::Relaxed) > 0 { 1 } else { 5 })) {
            Ok(WriteMsg::Stop) | Err(crossbeam_channel::RecvTimeoutError::Disconnected) => closed = true,
            Ok(msg) => incoming.push(msg),
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
        }
        while incoming.len() < 20 {
            match rx.try_recv() {
                Ok(WriteMsg::Stop) => { closed = true; break; }
                Ok(msg) => incoming.push(msg),
                Err(_) => break,
            }
        }
        if !incoming.is_empty() {
            let mut added = 0u64;
            let mut rejected = 0u64;
            let result = (|| -> rusqlite::Result<()> {
                let tx = conn.transaction()?;
                for msg in &incoming {
                    let (raw, count) = match msg {
                        WriteMsg::Batch(raw, _) if raw.len() >= 5 => (raw, u32::from_le_bytes([raw[1],raw[2],raw[3],raw[4]])),
                        WriteMsg::Data(raw, _) => (raw, 0),
                        _ => { rejected += 1; continue; }
                    };
                    if matches!(msg, WriteMsg::Batch(_, _)) && count == 0 { rejected += 1; continue; }
                    let len = raw.len() as u64;
                    if bytes.saturating_add(added).saturating_add(len) > DISK_CAP { rejected += 1; continue; }
                    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as i64;
                    tx.execute("INSERT INTO ipc_buffer_queue(source_id,created_at,reading_count,payload_size,payload) VALUES (?1,?2,?3,?4,?5)", params![source,now,count,len,raw])?;
                    added += len;
                }
                tx.commit()
            })();
            if let Err(e) = result {
                fatal = !disk_error(&inner, &mut last_error, "insert_transaction", &e, None);
                rejected = incoming.len() as u64;
            } else { bytes += added; }
            for msg in incoming {
                let len = match msg { WriteMsg::Data(v, _) | WriteMsg::Batch(v, _) => v.len(), _ => 0 };
                inner.queued_bytes.fetch_sub(len as u64, Ordering::Relaxed);
            }
            if rejected > 0 {
                inner.disk_failures.fetch_add(rejected, Ordering::Relaxed);
                rejected_total += rejected;
            }
            inner.disk_bytes.store(bytes, Ordering::Relaxed);
        }
        if fatal || closed { break; }
        if !inner.running.load(Ordering::Relaxed) { continue; }
        flush_pending_buffers(&inner);
        if let Some((id, len, client_id)) = pending {
            let clients = match inner.clients.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            match clients.iter().find(|c| c.id == client_id) {
                Some(c) if c.write_buf.is_empty() => { completed = Some((id,len)); pending = None; }
                None => { pending = None; } // retain row for reconnect
                _ => {}
            }
        }
        if let Some((id,len)) = completed {
            match conn.execute("DELETE FROM ipc_buffer_queue WHERE source_id=?1 AND id=?2", params![source,id]) {
                Ok(_) => {
                    bytes = bytes.saturating_sub(len);
                    inner.disk_bytes.store(bytes, Ordering::Relaxed);
                    inner.disk_written.fetch_add(1, Ordering::Relaxed);
                    completed = None;
                }
                Err(e) => { if !disk_error(&inner, &mut last_error, "delete", &e, Some(id)) { fatal = true; break; } continue; }
            }
        }
        if pending.is_some() || inner.client_count.load(Ordering::Relaxed) == 0 { continue; }
        let row: rusqlite::Result<Option<(i64,u32,Vec<u8>)>> = conn.query_row(
            "SELECT id,reading_count,payload FROM ipc_buffer_queue WHERE source_id=?1 ORDER BY id LIMIT 1", [source],
            |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional();
        let (id,count,raw) = match row {
            Ok(Some(row)) => row,
            Ok(None) => continue,
            Err(e) => { if !disk_error(&inner, &mut last_error, "read", &e, None) { fatal = true; break; } continue; }
        };
        let len = raw.len() as u64;
        let frame = if count == 0 { Some(raw) } else { decode_batch_to_json(&raw).map(|mut v| { v.extend_from_slice(&inner.delimiter); v }) };
        let frame = match frame {
            Some(v) if v.len() <= PER_CLIENT_BUF_CAP => Arc::new(v),
            _ => {
                // Explicitly discard invalid/oversize rows rather than wedge FIFO.
                match conn.execute("DELETE FROM ipc_buffer_queue WHERE source_id=?1 AND id=?2", params![source,id]) {
                    Ok(_) => {
                    bytes = bytes.saturating_sub(len);
                    inner.disk_bytes.store(bytes, Ordering::Relaxed);
                    inner.disk_failures.fetch_add(1, Ordering::Relaxed);
                    rejected_total += 1;
                    }
                    Err(e) => { if !disk_error(&inner, &mut last_error, "discard_invalid", &e, Some(id)) { fatal = true; break; } }
                }
                continue;
            }
        };
        let mut clients = match inner.clients.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(client) = clients.first_mut() {
            if client.write_buf.is_empty() && client.queue(&frame, &inner.shed_frames) {
                pending = Some((id,len,client.id));
                inner.msgs_written.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
    if fatal {
        inner.running.store(false, Ordering::Relaxed);
        match inner.write_tx.lock() {
            Ok(mut g) => { g.take(); }
            Err(poisoned) => { poisoned.into_inner().take(); }
        }
        let mut lost = 0u64;
        for msg in rx.try_iter() {
            if let WriteMsg::Data(v, _) | WriteMsg::Batch(v, _) = msg {
                inner.queued_bytes.fetch_sub(v.len() as u64, Ordering::Relaxed);
                lost += 1;
            }
        }
        inner.disk_failures.fetch_add(lost, Ordering::Relaxed);
        let mut clients = match inner.clients.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        for client in clients.drain(..) { client.stream.shutdown(Shutdown::Both).ok(); }
        inner.client_count.store(0, Ordering::Relaxed);
        eprintln!("[ipc] disk worker halted source={source} unpersisted_frames_discarded={lost} rejected_frames={rejected_total} persisted_bytes={bytes}; restart required",);
    } else {
        eprintln!("[ipc] disk worker stopped source={source} pending_bytes={bytes} rejected_frames={rejected_total}");
    }

}
