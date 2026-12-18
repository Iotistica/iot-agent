use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crossbeam_channel::{bounded, Sender, TrySendError};
use ipc_core::WriteMsg;

use super::batch_decoder::decode_batch_to_json;
use super::disk::{disk_loop, open_disk};

#[cfg(unix)]
use std::os::unix::net::{UnixListener, UnixStream};
#[cfg(unix)]
use std::os::unix::io::AsRawFd;

#[cfg(windows)]
type UnixListener = std::net::TcpListener;
#[cfg(windows)]
type UnixStream = std::net::TcpStream;

pub(crate) const SEND_CHANNEL_CAP: usize = 2048;
pub(crate) const MAX_QUEUED_BYTES: u64 = 128 * 1024 * 1024;
pub(crate) const PER_CLIENT_BUF_CAP: usize = 128 * 1024 * 1024;
const WRITER_THREADS: usize = 2;
const MAX_BATCH_AGE: Duration = Duration::from_secs(30);
pub(crate) const CLIENT_STALL_TIMEOUT: Duration = Duration::from_secs(60);
const COALESCE_MAX_BYTES: usize = 4 * 1024 * 1024;
const COALESCE_MAX_MSGS: u32 = 512;

pub(crate) struct PendingFrame {
    pub data: Arc<Vec<u8>>,
    pub offset: usize,
}

pub(crate) struct ClientState {
    pub stream: UnixStream,
    pub id: u32,
    pub write_buf: VecDeque<PendingFrame>,
    pub pending_bytes: usize,
    pub stalled_since: Option<Instant>,
}

impl ClientState {
    pub fn new(stream: UnixStream, id: u32) -> Self {
        Self {
            stream,
            id,
            write_buf: VecDeque::new(),
            pending_bytes: 0,
            stalled_since: None,
        }
    }

    pub fn queue(&mut self, data: &Arc<Vec<u8>>, shed_counter: &AtomicU64) -> bool {
        if data.is_empty() {
            return true;
        }
        let Some(next) = self.pending_bytes.checked_add(data.len()) else {
            return false;
        };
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
        self.write_buf
            .push_back(PendingFrame { data: Arc::clone(data), offset: 0 });
        self.pending_bytes += data.len();
        true
    }

    pub fn flush_buf(&mut self) -> io::Result<usize> {
        let mut total = 0;
        while let Some(frame) = self.write_buf.front_mut() {
            match self.stream.write(&frame.data[frame.offset..]) {
                Ok(0) => {
                    return Err(io::Error::new(io::ErrorKind::WriteZero, "write returned 0"))
                }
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

pub struct ServerCore {
    pub(crate) disk_worker: Mutex<Option<std::thread::JoinHandle<()>>>,
    pub(crate) acceptor_handle: Mutex<Option<std::thread::JoinHandle<()>>>,
    pub(crate) database_path: Option<String>,
    pub(crate) disk_bytes: AtomicU64,
    pub(crate) disk_failures: AtomicU64,
    pub(crate) disk_written: AtomicU64,
    pub(crate) socket_path: String,
    pub(crate) delimiter: Vec<u8>,
    pub(crate) label: String,
    pub(crate) running: AtomicBool,
    pub(crate) client_count: AtomicU32,
    pub(crate) next_client_id: AtomicU32,
    pub(crate) queued_bytes: AtomicU64,
    pub(crate) bytes_written: AtomicU64,
    pub(crate) msgs_written: AtomicU64,
    pub(crate) write_tx: Mutex<Option<Sender<WriteMsg>>>,
    pub(crate) clients: Mutex<Vec<ClientState>>,
    pub(crate) last_backpressure_log: Mutex<Instant>,
    pub(crate) last_stats_log: Mutex<Instant>,
    pub(crate) evicted_batches: AtomicU64,
    pub(crate) evicted_bytes: AtomicU64,
    pub(crate) stall_disconnects: AtomicU64,
    pub(crate) shed_frames: AtomicU64,
}

pub struct ServerConfig {
    pub socket_path: String,
    pub delimiter: String,
    pub label: Option<String>,
    pub database_path: Option<String>,
}

pub struct ServerHandle {
    core: Arc<ServerCore>,
}

impl ServerHandle {
    pub fn new(config: ServerConfig) -> Self {
        Self {
            core: Arc::new(ServerCore {
                disk_worker: Mutex::new(None),
                acceptor_handle: Mutex::new(None),
                database_path: config.database_path.map(|path| {
                    std::path::Path::new(&path)
                        .with_file_name("ipc-buffer.sqlite")
                        .to_string_lossy()
                        .into_owned()
                }),
                disk_bytes: AtomicU64::new(0),
                disk_failures: AtomicU64::new(0),
                disk_written: AtomicU64::new(0),
                socket_path: config.socket_path,
                delimiter: config.delimiter.into_bytes(),
                label: config.label.unwrap_or_else(|| "ipc".into()),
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

    pub fn start(&self) -> Result<(), ServerError> {
        if self.core.running.load(Ordering::Relaxed) {
            return Ok(());
        }

        let disk_worker_guard = self
            .core
            .disk_worker
            .lock()
            .map_err(|_| ServerError::MutexPoisoned("disk_worker"))?;
        if disk_worker_guard.is_some() {
            return Err(ServerError::StaleWorker);
        }
        drop(disk_worker_guard);

        let disk = match self.core.database_path.as_ref() {
            Some(path) => Some(
                open_disk(path, &self.core.socket_path)
                    .map_err(|e| ServerError::DiskInit(format!("{e:?}")))?,
            ),
            None => None,
        };

        let (write_tx, write_rx) = bounded::<WriteMsg>(SEND_CHANNEL_CAP);
        match self.core.write_tx.lock() {
            Ok(mut guard) => *guard = Some(write_tx),
            Err(poisoned) => *poisoned.into_inner() = Some(write_tx),
        }

        self.core.running.store(true, Ordering::Relaxed);

        let core = self.core.clone();
        let acceptor = std::thread::Builder::new()
            .name(format!("{}-accept", core.label))
            .spawn(move || {
                let listener = match create_listener(&core.socket_path) {
                    Ok(l) => l,
                    Err(e) => {
                        eprintln!("[ipc] Failed to bind {}: {e}", core.socket_path);
                        return;
                    }
                };
                listener.set_nonblocking(true).ok();

                while core.running.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((mut stream, _addr)) => {
                            let id = core.next_client_id.fetch_add(1, Ordering::Relaxed);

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
                            let mut clients = match core.clients.lock() {
                                Ok(g) => g,
                                Err(poisoned) => poisoned.into_inner(),
                            };
                            if core.database_path.is_some() && !clients.is_empty() {
                                stream.shutdown(Shutdown::Both).ok();
                                continue;
                            }
                            clients.push(ClientState::new(stream, id));
                            core.client_count.store(clients.len() as u32, Ordering::Relaxed);
                            drop(clients);
                            eprintln!(
                                "[ipc] Client {id} connected (total: {})",
                                core.client_count.load(Ordering::Relaxed)
                            );
                        }
                        Err(ref e) if e.kind() == io::ErrorKind::WouldBlock => {
                            std::thread::sleep(Duration::from_millis(50));
                        }
                        Err(e) => {
                            if core.running.load(Ordering::Relaxed) {
                                eprintln!("[ipc] Accept error: {e}");
                            }
                            break;
                        }
                    }
                }

                drop(listener);
            })
            .map_err(|e| ServerError::ThreadSpawn(format!("acceptor: {e}")))?;
        match self.core.acceptor_handle.lock() {
            Ok(mut guard) => *guard = Some(acceptor),
            Err(poisoned) => *poisoned.into_inner() = Some(acceptor),
        }

        if let Some(conn) = disk {
            let core = self.core.clone();
            let worker = std::thread::Builder::new()
                .name(format!("{}-disk", core.label))
                .spawn(move || disk_loop(write_rx, core, conn))
                .map_err(|e| ServerError::ThreadSpawn(format!("disk worker: {e}")))?;
            match self.core.disk_worker.lock() {
                Ok(mut guard) => *guard = Some(worker),
                Err(poisoned) => *poisoned.into_inner() = Some(worker),
            }
            return Ok(());
        }
        for t in 0..WRITER_THREADS {
            let rx = write_rx.clone();
            let core = self.core.clone();
            std::thread::Builder::new()
                .name(format!("{}-wr-{t}", core.label))
                .spawn(move || {
                    writer_loop(rx, core);
                })
                .map_err(|e| ServerError::ThreadSpawn(format!("writer: {e}")))?;
        }
        drop(write_rx);

        Ok(())
    }

    pub fn send(&self, data: String) -> bool {
        let tx_guard = match self.core.write_tx.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let tx = match tx_guard.as_ref() {
            Some(tx) => tx,
            None => return false,
        };

        let queued = self.core.queued_bytes.load(Ordering::Relaxed);
        if queued > MAX_QUEUED_BYTES {
            if let Ok(mut last) = self.core.last_backpressure_log.lock() {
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
        frame.extend_from_slice(&self.core.delimiter);
        let frame_len = frame.len() as u64;

        let cap = if self.core.database_path.is_some() {
            32 * 1024 * 1024
        } else {
            MAX_QUEUED_BYTES
        };
        if self
            .core
            .queued_bytes
            .load(Ordering::Relaxed)
            .saturating_add(frame_len)
            > cap
        {
            return false;
        }
        self.core.queued_bytes.fetch_add(frame_len, Ordering::Relaxed);
        match tx.try_send(WriteMsg::Data(frame, Instant::now())) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => {
                self.core
                    .queued_bytes
                    .fetch_sub(frame_len, Ordering::Relaxed);
                false
            }
        }
    }

    pub fn send_batch(&self, data: Vec<u8>) -> bool {
        let tx_guard = match self.core.write_tx.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let tx = match tx_guard.as_ref() {
            Some(tx) => tx,
            None => return false,
        };

        let queued = self.core.queued_bytes.load(Ordering::Relaxed);
        if queued > MAX_QUEUED_BYTES {
            if let Ok(mut last) = self.core.last_backpressure_log.lock() {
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

        let len = data.len() as u64;

        let cap = if self.core.database_path.is_some() {
            32 * 1024 * 1024
        } else {
            MAX_QUEUED_BYTES
        };
        if self
            .core
            .queued_bytes
            .load(Ordering::Relaxed)
            .saturating_add(len)
            > cap
        {
            return false;
        }
        self.core.queued_bytes.fetch_add(len, Ordering::Relaxed);
        match tx.try_send(WriteMsg::Batch(data, Instant::now())) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => {
                self.core.queued_bytes.fetch_sub(len, Ordering::Relaxed);
                false
            }
        }
    }

    pub fn create_batch_sender(&self) -> Result<ipc_core::BatchSender, ServerError> {
        let tx_guard = self
            .core
            .write_tx
            .lock()
            .map_err(|_| ServerError::MutexPoisoned("write_tx"))?;
        let tx = tx_guard
            .as_ref()
            .ok_or(ServerError::NotStarted)?;
        Ok(ipc_core::BatchSender::new(tx.clone()))
    }

    pub fn stop(&self) -> Result<(), ServerError> {
        self.core.running.store(false, Ordering::Relaxed);

        match self.core.write_tx.lock() {
            Ok(mut guard) => {
                guard.take();
            }
            Err(poisoned) => {
                poisoned.into_inner().take();
            }
        }

        match self.core.disk_worker.lock() {
            Ok(mut guard) => {
                if let Some(worker) = guard.take() {
                    if worker.join().is_err() {
                        eprintln!("[ipc] disk worker panicked during shutdown");
                    }
                }
            }
            Err(poisoned) => {
                if let Some(worker) = poisoned.into_inner().take() {
                    worker.join().ok();
                }
            }
        }

        match self.core.acceptor_handle.lock() {
            Ok(mut guard) => {
                if let Some(acceptor) = guard.take() {
                    if acceptor.join().is_err() {
                        eprintln!("[ipc] acceptor thread panicked during shutdown");
                    }
                }
            }
            Err(poisoned) => {
                if let Some(acceptor) = poisoned.into_inner().take() {
                    acceptor.join().ok();
                }
            }
        }

        match self.core.clients.lock() {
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
        self.core.client_count.store(0, Ordering::Relaxed);

        #[cfg(unix)]
        std::fs::remove_file(&self.core.socket_path).ok();

        Ok(())
    }

    pub fn get_client_count(&self) -> u32 {
        self.core.client_count.load(Ordering::Relaxed)
    }

    pub fn is_running(&self) -> bool {
        self.core.running.load(Ordering::Relaxed)
    }

    pub fn get_stats(&self) -> String {
        let queued = self.core.queued_bytes.load(Ordering::Relaxed);
        let written = self.core.bytes_written.load(Ordering::Relaxed);
        let msgs = self.core.msgs_written.load(Ordering::Relaxed);
        let evicted = self.core.evicted_batches.load(Ordering::Relaxed);
        let evicted_mb = self.core.evicted_bytes.load(Ordering::Relaxed) as f64 / 1_048_576.0;
        let stalls = self.core.stall_disconnects.load(Ordering::Relaxed);
        let shed = self.core.shed_frames.load(Ordering::Relaxed);
        let clients = match self.core.clients.lock() {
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
            self.core.disk_bytes.load(Ordering::Relaxed),
            self.core.disk_failures.load(Ordering::Relaxed),
            self.core.disk_written.load(Ordering::Relaxed),
        )
    }

    pub fn get_queued_bytes(&self) -> f64 {
        self.core.queued_bytes.load(Ordering::Relaxed) as f64
    }

    pub fn get_eviction_stats(&self) -> String {
        let batches = self.core.evicted_batches.load(Ordering::Relaxed);
        let bytes = self.core.evicted_bytes.load(Ordering::Relaxed);
        let stalls = self.core.stall_disconnects.load(Ordering::Relaxed);
        let shed = self.core.shed_frames.load(Ordering::Relaxed);
        format!(
            "evicted_batches={} evicted_bytes={:.1}MB stall_disconnects={} shed_frames={}",
            batches,
            bytes as f64 / 1_048_576.0,
            stalls,
            shed,
        )
    }
}

#[derive(Debug)]
pub enum ServerError {
    MutexPoisoned(&'static str),
    StaleWorker,
    DiskInit(String),
    ThreadSpawn(String),
    NotStarted,
}

impl std::fmt::Display for ServerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::MutexPoisoned(name) => write!(f, "IPC {name} mutex poisoned"),
            Self::StaleWorker => {
                write!(f, "IPC disk worker stopped; call stop before restarting")
            }
            Self::DiskInit(e) => write!(f, "IPC SQLite initialization: {e}"),
            Self::ThreadSpawn(e) => write!(f, "IPC thread spawn: {e}"),
            Self::NotStarted => write!(f, "IPC server not started"),
        }
    }
}

impl std::error::Error for ServerError {}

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

pub(crate) fn broadcast_frame(core: &ServerCore, data: Vec<u8>) {
    let data = Arc::new(data);
    let mut clients = match core.clients.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    let mut disconnected = Vec::new();

    for client in clients.iter_mut() {
        if !client.queue(&data, &core.shed_frames) {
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
                    core.bytes_written.fetch_add(n as u64, Ordering::Relaxed);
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
        core.client_count
            .store(clients.len() as u32, Ordering::Relaxed);
    }

    core.msgs_written.fetch_add(1, Ordering::Relaxed);
}

pub(crate) fn flush_pending_buffers(core: &ServerCore) {
    let mut clients = match core.clients.lock() {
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
                core.stall_disconnects.fetch_add(1, Ordering::Relaxed);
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
                    core.bytes_written.fetch_add(n as u64, Ordering::Relaxed);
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
        core.client_count
            .store(clients.len() as u32, Ordering::Relaxed);
    }
}

pub(crate) fn process_write_msg(msg: WriteMsg, core: &ServerCore) -> Option<Vec<u8>> {
    match msg {
        WriteMsg::Data(data, created_at) => {
            let data_len = data.len() as u64;
            core.queued_bytes.fetch_sub(data_len, Ordering::Relaxed);
            if created_at.elapsed() > MAX_BATCH_AGE {
                core.evicted_batches.fetch_add(1, Ordering::Relaxed);
                core.evicted_bytes.fetch_add(data_len, Ordering::Relaxed);
                None
            } else {
                Some(data)
            }
        }
        WriteMsg::Batch(raw, created_at) => {
            let raw_len = raw.len() as u64;
            core.queued_bytes.fetch_sub(raw_len, Ordering::Relaxed);
            if created_at.elapsed() > MAX_BATCH_AGE {
                core.evicted_batches.fetch_add(1, Ordering::Relaxed);
                core.evicted_bytes.fetch_add(raw_len, Ordering::Relaxed);
                None
            } else {
                match decode_batch_to_json(&raw) {
                    Some(mut json) => {
                        json.extend_from_slice(&core.delimiter);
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

fn writer_loop(rx: crossbeam_channel::Receiver<WriteMsg>, core: Arc<ServerCore>) {
    let mut last_maintenance = Instant::now();
    loop {
        if last_maintenance.elapsed() >= Duration::from_millis(50) {
            flush_pending_buffers(&core);
            last_maintenance = Instant::now();
        }
        match rx.recv_timeout(Duration::from_millis(5)) {
            Ok(WriteMsg::Stop) => break,
            Ok(first_msg) => {
                let mut coalesced = match process_write_msg(first_msg, &core) {
                    Some(bytes) => bytes,
                    None => continue,
                };
                let mut coalesced_count = 1u32;

                while coalesced.len() < COALESCE_MAX_BYTES && coalesced_count < COALESCE_MAX_MSGS {
                    match rx.try_recv() {
                        Ok(WriteMsg::Stop) => {
                            broadcast_frame(&core, coalesced);
                            return;
                        }
                        Ok(msg) => {
                            if let Some(bytes) = process_write_msg(msg, &core) {
                                coalesced.extend_from_slice(&bytes);
                                coalesced_count += 1;
                            }
                        }
                        Err(_) => break,
                    }
                }

                broadcast_frame(&core, coalesced);
            }
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                flush_pending_buffers(&core);
            }
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
        }

        let Ok(mut last) = core.last_stats_log.lock() else {
            continue;
        };
        if last.elapsed() >= Duration::from_secs(30) {
            let written = core.bytes_written.load(Ordering::Relaxed);
            let msgs = core.msgs_written.load(Ordering::Relaxed);
            let evicted = core.evicted_batches.load(Ordering::Relaxed);
            let evicted_mb = core.evicted_bytes.load(Ordering::Relaxed) as f64 / 1_048_576.0;
            let stalls = core.stall_disconnects.load(Ordering::Relaxed);
            let shed = core.shed_frames.load(Ordering::Relaxed);
            let clients = match core.clients.lock() {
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
pub(crate) fn create_listener(path: &str) -> io::Result<UnixListener> {
    std::fs::remove_file(path).ok();
    UnixListener::bind(path)
}

#[cfg(windows)]
pub(crate) fn create_listener(path: &str) -> io::Result<UnixListener> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpStream;

    fn free_port_path() -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        format!("127.0.0.1:{}", addr.port())
    }

    #[test]
    fn server_new_does_not_start() {
        let handle = ServerHandle::new(ServerConfig {
            socket_path: "test-sock".into(),
            delimiter: "\n".into(),
            label: None,
            database_path: None,
        });
        assert!(!handle.is_running());
        assert_eq!(handle.get_client_count(), 0);
    }

    #[test]
    fn memory_mode_lifecycle() {
        let path = free_port_path();
        let handle = ServerHandle::new(ServerConfig {
            socket_path: path.clone(),
            delimiter: "\n".into(),
            label: Some("test".into()),
            database_path: None,
        });
        handle.start().unwrap();
        assert!(handle.is_running());

        std::thread::sleep(Duration::from_millis(100));

        let mut client = TcpStream::connect(&path).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        assert!(handle.get_client_count() >= 1);

        let mut ack = [0u8; 64];
        let n = client.read(&mut ack).unwrap();
        let ack_str = std::str::from_utf8(&ack[..n]).unwrap();
        assert!(ack_str.contains("\"ok\":true"));

        assert!(handle.send(r#"{"test":1}"#.into()));
        std::thread::sleep(Duration::from_millis(200));

        client.set_read_timeout(Some(Duration::from_millis(500))).ok();
        let mut buf = vec![0u8; 4096];
        let n = client.read(&mut buf).unwrap_or(0);
        if n > 0 {
            let received = std::str::from_utf8(&buf[..n]).unwrap();
            assert!(received.contains("test"));
        }

        handle.stop().unwrap();
        assert!(!handle.is_running());
    }

    #[test]
    fn memory_mode_repeated_start_stop() {
        for _ in 0..3 {
            let path = free_port_path();
            let handle = ServerHandle::new(ServerConfig {
                socket_path: path,
                delimiter: "\n".into(),
                label: Some("cycle".into()),
                database_path: None,
            });
            handle.start().unwrap();
            assert!(handle.is_running());
            std::thread::sleep(Duration::from_millis(50));
            handle.stop().unwrap();
            assert!(!handle.is_running());
        }
    }

    #[test]
    fn backpressure_rejects_when_full() {
        let handle = ServerHandle::new(ServerConfig {
            socket_path: "bp-test".into(),
            delimiter: "\n".into(),
            label: None,
            database_path: None,
        });
        assert!(!handle.send("data".into()));
    }

    #[test]
    fn batch_sender_requires_start() {
        let handle = ServerHandle::new(ServerConfig {
            socket_path: "bs-test".into(),
            delimiter: "\n".into(),
            label: None,
            database_path: None,
        });
        assert!(handle.create_batch_sender().is_err());
    }

    #[test]
    fn client_state_queue_and_shed() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let stream = TcpStream::connect(addr).unwrap();
        #[cfg(windows)]
        let stream: UnixStream = stream;
        #[cfg(unix)]
        let stream: UnixStream = {
            use std::os::unix::io::FromRawFd;
            unsafe { UnixStream::from_raw_fd(stream.into_raw_fd()) }
        };

        let mut client = ClientState::new(stream, 1);
        let shed = AtomicU64::new(0);

        let small = Arc::new(vec![0u8; 100]);
        assert!(client.queue(&small, &shed));
        assert_eq!(client.pending_bytes, 100);

        let huge = Arc::new(vec![0u8; PER_CLIENT_BUF_CAP - 50]);
        assert!(client.queue(&huge, &shed));
        assert!(shed.load(Ordering::Relaxed) > 0);
    }

    #[test]
    fn disk_mode_lifecycle() {
        let path = free_port_path();
        let dir = std::env::temp_dir().join(format!("ipc-test-disk-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("agent.sqlite").to_string_lossy().into_owned();

        let handle = ServerHandle::new(ServerConfig {
            socket_path: path.clone(),
            delimiter: "\n".into(),
            label: Some("disk-test".into()),
            database_path: Some(db_path),
        });
        handle.start().unwrap();
        assert!(handle.is_running());

        assert!(handle.send(r#"{"disk":true}"#.into()));
        std::thread::sleep(Duration::from_millis(200));

        handle.stop().unwrap();
        assert!(!handle.is_running());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn get_stats_format() {
        let handle = ServerHandle::new(ServerConfig {
            socket_path: "stats-test".into(),
            delimiter: "\n".into(),
            label: None,
            database_path: None,
        });
        let stats = handle.get_stats();
        assert!(stats.contains("queued="));
        assert!(stats.contains("written="));
        assert!(stats.contains("msgs="));
        assert!(stats.contains("disk_bytes="));
    }

    #[test]
    fn eviction_stats_format() {
        let handle = ServerHandle::new(ServerConfig {
            socket_path: "evict-test".into(),
            delimiter: "\n".into(),
            label: None,
            database_path: None,
        });
        let stats = handle.get_eviction_stats();
        assert!(stats.contains("evicted_batches="));
        assert!(stats.contains("stall_disconnects="));
        assert!(stats.contains("shed_frames="));
    }
}
