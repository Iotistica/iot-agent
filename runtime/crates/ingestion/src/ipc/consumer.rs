use crate::ipc::framing::{is_control_frame, FrameReader};
use iotistica_runtime_core::telemetry::{BatchSink, IngestionBatch, SinkError};
use std::io::{self, Read as IoRead, Write as IoWrite};
use std::net::Shutdown;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[cfg(unix)]
use std::os::unix::net::UnixStream;
#[cfg(windows)]
type UnixStream = std::net::TcpStream;

// ── Consumer config ────────────────────────────────────────────────────────

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsumerConfig {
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

// ── Consumer state ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsumerState {
    Disconnected,
    Connecting,
    Connected,
    Reconnecting,
}

impl ConsumerState {
    pub fn as_str(&self) -> &'static str {
        match self {
            ConsumerState::Disconnected => "disconnected",
            ConsumerState::Connecting => "connecting",
            ConsumerState::Connected => "connected",
            ConsumerState::Reconnecting => "reconnecting",
        }
    }
}

// ── Batcher ────────────────────────────────────────────────────────────────

pub struct Batcher {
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
    pub fn new(config: &ConsumerConfig, shed_counter: Arc<AtomicU64>) -> Self {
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

    pub fn add(&mut self, frame: Vec<u8>) {
        let len = frame.len();
        if self.frames.is_empty() {
            self.first_frame_time = Some(Instant::now());
        }
        self.frames.push(frame);
        self.total_bytes += len;

        if self.max_backlog > 0 && self.frames.len() > self.max_backlog as usize {
            let target = (self.max_backlog as usize) * 80 / 100;
            let drop_count = self.frames.len() - target;
            let dropped: Vec<Vec<u8>> = self.frames.drain(..drop_count).collect();
            let dropped_bytes: usize = dropped.iter().map(|f| f.len()).sum();
            self.total_bytes = self.total_bytes.saturating_sub(dropped_bytes);
            self.lifetime_shed += drop_count as u64;
            self.shed_counter
                .fetch_add(drop_count as u64, Ordering::Relaxed);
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

    pub fn has_data(&self) -> bool {
        !self.frames.is_empty()
    }

    pub fn should_flush(&self) -> bool {
        if self.frames.is_empty() {
            return false;
        }
        if self.frames.len() >= 10000 || self.total_bytes >= 10 * 1024 * 1024 {
            return true;
        }
        if self.buffer_size == 0 && self.buffer_time_ms == 0 {
            return true;
        }
        if self.buffer_size > 0 && self.frames.len() >= self.buffer_size as usize {
            return true;
        }
        if self.max_batch_bytes > 0 && self.total_bytes >= self.max_batch_bytes as usize {
            return true;
        }
        false
    }

    pub fn take_up_to(&mut self, limit: u32) -> (Vec<Vec<u8>>, usize) {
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

    pub fn flush_all(&mut self) -> (Vec<Vec<u8>>, usize) {
        self.take_up_to(0)
    }
}

// ── JSON array builder ─────────────────────────────────────────────────────

pub fn build_json_array(frames: &[Vec<u8>]) -> Vec<u8> {
    if frames.is_empty() {
        return b"[]".to_vec();
    }
    let total: usize =
        frames.iter().map(|f| f.len()).sum::<usize>() + 2 + frames.len().saturating_sub(1);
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

// ── Platform-aware connect ─────────────────────────────────────────────────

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

// ── Handshake ──────────────────────────────────────────────────────────────

fn handshake(stream: &mut UnixStream, protocol: &str) -> io::Result<()> {
    let sub = format!("{{\"subscribe\":[\"{protocol}\"]}}\n");
    stream.write_all(sub.as_bytes())?;

    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut ack_buf = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    loop {
        match stream.read(&mut byte) {
            Ok(0) => {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "EOF during handshake",
                ))
            }
            Ok(_) => {
                ack_buf.push(byte[0]);
                if byte[0] == b'\n' {
                    break;
                }
                if ack_buf.len() > 4096 {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "ACK line too long",
                    ));
                }
            }
            Err(e) => return Err(e),
        }
    }

    let ack_str =
        std::str::from_utf8(&ack_buf).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    if !ack_str.contains("\"ok\"") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("unexpected ACK: {ack_str}"),
        ));
    }

    Ok(())
}

// ── Reconnection backoff ───────────────────────────────────────────────────

fn backoff_ms(attempt: u32) -> u64 {
    if attempt < 5 {
        500 * (1u64 << attempt)
    } else {
        30_000
    }
}

fn sleep_interruptible(shutdown: &AtomicBool, ms: u64) {
    let end = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < end {
        if shutdown.load(Ordering::Relaxed) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

// ── Consumer core ──────────────────────────────────────────────────────────

/// Run the IPC consumer reader loop. This is a blocking function that owns
/// the connect/read/batch/deliver/reconnect lifecycle.
///
/// - `sink`: receives assembled batches (JSON array bytes in `IngestionBatch`)
/// - `control_tx`: receives control frames (raw JSON bytes)
/// - `state_tx`: receives state transition notifications
/// - `shutdown`: checked between reads and during backoff sleep
/// - `shed_counter`: shared atomic for total shed frame count
pub fn run_consumer(
    config: &ConsumerConfig,
    sink: &dyn BatchSink,
    control_tx: &crossbeam_channel::Sender<Vec<u8>>,
    state_tx: &crossbeam_channel::Sender<ConsumerState>,
    shutdown: &AtomicBool,
    shed_counter: Arc<AtomicU64>,
) {
    let delimiter = config.delimiter.as_bytes().to_vec();
    let buffer_capacity = config.buffer_capacity.unwrap_or(1_048_576) as usize;
    let mut attempt = 0u32;

    while !shutdown.load(Ordering::Relaxed) {
        let _ = state_tx.try_send(ConsumerState::Connecting);

        let mut stream = match connect_to_socket(&config.socket_addr) {
            Ok(s) => s,
            Err(e) => {
                if attempt == 0 {
                    eprintln!(
                        "[ipc-consumer] '{}' connect failed: {e}",
                        config.endpoint_name
                    );
                }
                let _ = state_tx.try_send(ConsumerState::Reconnecting);
                sleep_interruptible(shutdown, backoff_ms(attempt));
                attempt += 1;
                continue;
            }
        };

        match handshake(&mut stream, &config.protocol) {
            Ok(()) => {}
            Err(e) => {
                eprintln!(
                    "[ipc-consumer] '{}' handshake failed: {e}",
                    config.endpoint_name
                );
                stream.shutdown(Shutdown::Both).ok();
                let _ = state_tx.try_send(ConsumerState::Reconnecting);
                sleep_interruptible(shutdown, backoff_ms(attempt));
                attempt += 1;
                continue;
            }
        }

        attempt = 0;
        let _ = state_tx.try_send(ConsumerState::Connected);
        eprintln!(
            "[ipc-consumer] '{}' connected to {}",
            config.endpoint_name, config.socket_addr
        );

        stream
            .set_read_timeout(Some(Duration::from_millis(50)))
            .ok();

        let mut reader = FrameReader::new(&delimiter, buffer_capacity);
        let mut batcher = Batcher::new(config, Arc::clone(&shed_counter));
        let mut last_timer_flush = Instant::now();
        let mut read_buf = [0u8; 64 * 1024];

        loop {
            if shutdown.load(Ordering::Relaxed) {
                break;
            }

            match (&stream).read(&mut read_buf) {
                Ok(0) => {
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
                            let _ = control_tx.try_send(frame);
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

            let timer_due = config.buffer_time_ms > 0
                && last_timer_flush.elapsed()
                    >= Duration::from_millis(config.buffer_time_ms as u64);

            if batcher.should_flush() || (timer_due && batcher.has_data()) {
                let (frames, bytes) = batcher.take_up_to(config.max_messages_per_flush);
                deliver_batch(&frames, bytes, config, sink);
                last_timer_flush = Instant::now();
            }
        }

        stream.shutdown(Shutdown::Both).ok();
        reader.reset();

        if batcher.has_data() {
            let (frames, bytes) = batcher.flush_all();
            deliver_batch(&frames, bytes, config, sink);
        }

        let _ = state_tx.try_send(ConsumerState::Disconnected);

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

fn deliver_batch(
    frames: &[Vec<u8>],
    bytes: usize,
    config: &ConsumerConfig,
    sink: &dyn BatchSink,
) {
    if frames.is_empty() {
        return;
    }
    let json_buf = build_json_array(frames);
    let count = frames.len() as u32;
    let batch = IngestionBatch::new(
        json_buf,
        config.endpoint_name.clone(),
        config.protocol.clone(),
        count,
        bytes as u32,
    );
    match sink.accept(batch) {
        Ok(()) => {}
        Err(SinkError::Full(_)) => {
            eprintln!(
                "[ipc-consumer] '{}' sink full, dropping batch ({} frames, {} bytes)",
                config.endpoint_name, count, bytes
            );
        }
        Err(SinkError::Closed) | Err(SinkError::Cancelled) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_config() -> ConsumerConfig {
        ConsumerConfig {
            endpoint_name: "test".into(),
            socket_addr: "127.0.0.1:0".into(),
            delimiter: "\n".into(),
            protocol: "opcua".into(),
            buffer_time_ms: 0,
            buffer_size: 3,
            max_messages_per_flush: 100,
            max_batch_bytes: 0,
            max_backlog: 10,
            buffer_capacity: Some(1_048_576),
        }
    }

    #[test]
    fn batcher_count_threshold() {
        let shed = Arc::new(AtomicU64::new(0));
        let config = test_config();
        let mut batcher = Batcher::new(&config, shed);
        batcher.add(b"a".to_vec());
        assert!(!batcher.should_flush());
        batcher.add(b"b".to_vec());
        assert!(!batcher.should_flush());
        batcher.add(b"c".to_vec());
        assert!(batcher.should_flush());
    }

    #[test]
    fn batcher_no_buffering_flushes_every_frame() {
        let shed = Arc::new(AtomicU64::new(0));
        let mut config = test_config();
        config.buffer_size = 0;
        config.buffer_time_ms = 0;
        let mut batcher = Batcher::new(&config, shed);
        batcher.add(b"x".to_vec());
        assert!(batcher.should_flush());
    }

    #[test]
    fn batcher_backlog_shedding() {
        let shed = Arc::new(AtomicU64::new(0));
        let mut config = test_config();
        config.max_backlog = 10;
        config.buffer_size = 100; // won't trigger count flush
        let mut batcher = Batcher::new(&config, Arc::clone(&shed));
        for i in 0..11 {
            batcher.add(format!("frame-{i}").into_bytes());
        }
        // After adding 11 frames with max_backlog=10, should shed to 80% = 8
        assert_eq!(batcher.frames.len(), 8);
        assert_eq!(shed.load(Ordering::Relaxed), 3);
    }

    #[test]
    fn batcher_take_up_to_partial() {
        let shed = Arc::new(AtomicU64::new(0));
        let mut config = test_config();
        config.buffer_size = 100;
        let mut batcher = Batcher::new(&config, shed);
        for i in 0..5 {
            batcher.add(format!("{i}").into_bytes());
        }
        let (taken, _bytes) = batcher.take_up_to(3);
        assert_eq!(taken.len(), 3);
        assert_eq!(batcher.frames.len(), 2);
    }

    #[test]
    fn batcher_flush_all() {
        let shed = Arc::new(AtomicU64::new(0));
        let mut config = test_config();
        config.buffer_size = 100;
        let mut batcher = Batcher::new(&config, shed);
        batcher.add(b"a".to_vec());
        batcher.add(b"b".to_vec());
        let (taken, _bytes) = batcher.flush_all();
        assert_eq!(taken.len(), 2);
        assert!(!batcher.has_data());
    }

    #[test]
    fn build_json_array_empty() {
        assert_eq!(build_json_array(&[]), b"[]");
    }

    #[test]
    fn build_json_array_single() {
        let frames = vec![b"{\"a\":1}".to_vec()];
        assert_eq!(build_json_array(&frames), b"[{\"a\":1}]");
    }

    #[test]
    fn build_json_array_multiple() {
        let frames = vec![b"1".to_vec(), b"2".to_vec(), b"3".to_vec()];
        assert_eq!(build_json_array(&frames), b"[1,2,3]");
    }

    #[test]
    fn backoff_progression() {
        assert_eq!(backoff_ms(0), 500);
        assert_eq!(backoff_ms(1), 1000);
        assert_eq!(backoff_ms(2), 2000);
        assert_eq!(backoff_ms(3), 4000);
        assert_eq!(backoff_ms(4), 8000);
        assert_eq!(backoff_ms(5), 30000);
        assert_eq!(backoff_ms(100), 30000);
    }

    // ── Integration tests: TCP listener → run_consumer → ChannelBatchSink ──

    use crate::ipc::channel_sink::ChannelBatchSink;
    use std::net::TcpListener;

    fn start_mock_server(
        ack_msg: &str,
        frames: Vec<String>,
    ) -> (std::net::SocketAddr, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let ack = ack_msg.to_string();

        let handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut sub_buf = Vec::new();
                let mut byte = [0u8; 1];
                loop {
                    use std::io::Read;
                    stream.read(&mut byte).unwrap();
                    sub_buf.push(byte[0]);
                    if byte[0] == b'\n' {
                        break;
                    }
                }

                use std::io::Write;
                stream.write_all(ack.as_bytes()).unwrap();

                for frame in &frames {
                    stream.write_all(frame.as_bytes()).unwrap();
                    stream.write_all(b"\n").unwrap();
                }

                std::thread::sleep(Duration::from_millis(200));
                stream.shutdown(Shutdown::Both).ok();
            }
        });

        (addr, handle)
    }

    #[test]
    fn integration_tcp_round_trip() {
        let frames: Vec<String> = (0..5)
            .map(|i| format!("{{\"id\":{i}}}"))
            .collect();

        let (addr, server_handle) = start_mock_server("{\"ok\":true}\n", frames);

        let sink = Arc::new(ChannelBatchSink::new(100, 0));
        let (control_tx, _control_rx) = crossbeam_channel::bounded(10);
        let (state_tx, state_rx) = crossbeam_channel::bounded(10);
        let shutdown = Arc::new(AtomicBool::new(false));
        let shed = Arc::new(AtomicU64::new(0));

        let config = ConsumerConfig {
            endpoint_name: "integration-test".into(),
            socket_addr: addr.to_string(),
            delimiter: "\n".into(),
            protocol: "test".into(),
            buffer_time_ms: 0,
            buffer_size: 0,
            max_messages_per_flush: 100,
            max_batch_bytes: 0,
            max_backlog: 0,
            buffer_capacity: Some(1_048_576),
        };

        let sink_clone = Arc::clone(&sink);
        let shutdown_clone = Arc::clone(&shutdown);
        let consumer_handle = std::thread::spawn(move || {
            run_consumer(
                &config,
                sink_clone.as_ref(),
                &control_tx,
                &state_tx,
                &shutdown_clone,
                shed,
            );
        });

        let mut total_messages = 0u32;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            match sink.receiver().recv_timeout(Duration::from_millis(100)) {
                Ok(batch) => {
                    total_messages += batch.message_count;
                    assert_eq!(batch.protocol, "test");
                    assert_eq!(batch.source_endpoint, "integration-test");
                }
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                    if total_messages >= 5 {
                        break;
                    }
                }
                Err(_) => break,
            }
        }

        shutdown.store(true, Ordering::Release);
        consumer_handle.join().unwrap();
        server_handle.join().unwrap();

        assert_eq!(total_messages, 5);

        let mut saw_connected = false;
        while let Ok(state) = state_rx.try_recv() {
            if state == ConsumerState::Connected {
                saw_connected = true;
            }
        }
        assert!(saw_connected, "should have seen Connected state");
    }

    #[test]
    fn integration_control_frames_routed_separately() {
        let frames = vec![
            "{\"data\":1}".to_string(),
            "{\"__control\":true,\"cmd\":\"flush\"}".to_string(),
            "{\"data\":2}".to_string(),
        ];

        let (addr, server_handle) = start_mock_server("{\"ok\":true}\n", frames);

        let sink = Arc::new(ChannelBatchSink::new(100, 0));
        let (control_tx, control_rx) = crossbeam_channel::bounded(10);
        let (state_tx, _state_rx) = crossbeam_channel::bounded(10);
        let shutdown = Arc::new(AtomicBool::new(false));
        let shed = Arc::new(AtomicU64::new(0));

        let config = ConsumerConfig {
            endpoint_name: "ctrl-test".into(),
            socket_addr: addr.to_string(),
            delimiter: "\n".into(),
            protocol: "test".into(),
            buffer_time_ms: 0,
            buffer_size: 0,
            max_messages_per_flush: 100,
            max_batch_bytes: 0,
            max_backlog: 0,
            buffer_capacity: Some(1_048_576),
        };

        let sink_clone = Arc::clone(&sink);
        let shutdown_clone = Arc::clone(&shutdown);
        let consumer_handle = std::thread::spawn(move || {
            run_consumer(
                &config,
                sink_clone.as_ref(),
                &control_tx,
                &state_tx,
                &shutdown_clone,
                shed,
            );
        });

        let mut data_messages = 0u32;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            match sink.receiver().recv_timeout(Duration::from_millis(100)) {
                Ok(batch) => data_messages += batch.message_count,
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                    if data_messages >= 2 {
                        break;
                    }
                }
                Err(_) => break,
            }
        }

        shutdown.store(true, Ordering::Release);
        consumer_handle.join().unwrap();
        server_handle.join().unwrap();

        assert_eq!(data_messages, 2);

        let ctrl = control_rx.try_recv().unwrap();
        let ctrl_str = std::str::from_utf8(&ctrl).unwrap();
        assert!(ctrl_str.contains("__control"));
    }

    #[test]
    fn integration_graceful_shutdown_flushes_remaining() {
        let frames: Vec<String> = (0..3)
            .map(|i| format!("{{\"val\":{i}}}"))
            .collect();

        let (addr, server_handle) = start_mock_server("{\"ok\":true}\n", frames);

        let sink = Arc::new(ChannelBatchSink::new(100, 0));
        let (control_tx, _control_rx) = crossbeam_channel::bounded(10);
        let (state_tx, _state_rx) = crossbeam_channel::bounded(10);
        let shutdown = Arc::new(AtomicBool::new(false));
        let shed = Arc::new(AtomicU64::new(0));

        let config = ConsumerConfig {
            endpoint_name: "shutdown-test".into(),
            socket_addr: addr.to_string(),
            delimiter: "\n".into(),
            protocol: "test".into(),
            buffer_time_ms: 500,
            buffer_size: 100,
            max_messages_per_flush: 100,
            max_batch_bytes: 0,
            max_backlog: 0,
            buffer_capacity: Some(1_048_576),
        };

        let sink_clone = Arc::clone(&sink);
        let shutdown_clone = Arc::clone(&shutdown);
        let consumer_handle = std::thread::spawn(move || {
            run_consumer(
                &config,
                sink_clone.as_ref(),
                &control_tx,
                &state_tx,
                &shutdown_clone,
                shed,
            );
        });

        std::thread::sleep(Duration::from_millis(500));
        shutdown.store(true, Ordering::Release);
        consumer_handle.join().unwrap();
        server_handle.join().unwrap();

        let mut total = 0u32;
        while let Ok(batch) = sink.receiver().try_recv() {
            total += batch.message_count;
        }
        assert_eq!(total, 3, "all 3 frames should be flushed on shutdown");
    }

    fn start_mock_server_multi(
        ack_msg: &str,
        frames: Vec<String>,
        accept_count: usize,
    ) -> (std::net::SocketAddr, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let ack = ack_msg.to_string();

        let handle = std::thread::spawn(move || {
            for _ in 0..accept_count {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut sub_buf = Vec::new();
                    let mut byte = [0u8; 1];
                    loop {
                        use std::io::Read;
                        match stream.read(&mut byte) {
                            Ok(0) | Err(_) => return,
                            Ok(_) => {
                                sub_buf.push(byte[0]);
                                if byte[0] == b'\n' { break; }
                            }
                        }
                    }

                    use std::io::Write;
                    stream.write_all(ack.as_bytes()).ok();

                    for frame in &frames {
                        stream.write_all(frame.as_bytes()).ok();
                        stream.write_all(b"\n").ok();
                    }

                    std::thread::sleep(Duration::from_millis(200));
                    stream.shutdown(Shutdown::Both).ok();
                }
            }
        });

        (addr, handle)
    }

    fn drain_batches(sink: &ChannelBatchSink, timeout_ms: u64, expected: u32) -> u32 {
        let mut total = 0u32;
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        while Instant::now() < deadline {
            match sink.receiver().recv_timeout(Duration::from_millis(50)) {
                Ok(batch) => {
                    total += batch.message_count;
                    if total >= expected { break; }
                }
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
                Err(_) => break,
            }
        }
        total
    }

    fn drain_states(state_rx: &crossbeam_channel::Receiver<ConsumerState>) -> Vec<ConsumerState> {
        let mut states = Vec::new();
        while let Ok(s) = state_rx.try_recv() {
            states.push(s);
        }
        states
    }

    #[test]
    fn lifecycle_repeated_start_stop() {
        let frames: Vec<String> = (0..2)
            .map(|i| format!("{{\"cycle\":{i}}}"))
            .collect();

        let (addr, server_handle) = start_mock_server_multi("{\"ok\":true}\n", frames, 3);

        for cycle in 0..3 {
            let sink = Arc::new(ChannelBatchSink::new(100, 0));
            let (control_tx, _control_rx) = crossbeam_channel::bounded(10);
            let (state_tx, state_rx) = crossbeam_channel::bounded(32);
            let shutdown = Arc::new(AtomicBool::new(false));
            let shed = Arc::new(AtomicU64::new(0));

            let config = ConsumerConfig {
                endpoint_name: format!("cycle-{cycle}"),
                socket_addr: addr.to_string(),
                delimiter: "\n".into(),
                protocol: "test".into(),
                buffer_time_ms: 0,
                buffer_size: 0,
                max_messages_per_flush: 100,
                max_batch_bytes: 0,
                max_backlog: 0,
                buffer_capacity: Some(1_048_576),
            };

            let sink_clone = Arc::clone(&sink);
            let shutdown_clone = Arc::clone(&shutdown);
            let consumer_handle = std::thread::spawn(move || {
                run_consumer(
                    &config,
                    sink_clone.as_ref(),
                    &control_tx,
                    &state_tx,
                    &shutdown_clone,
                    shed,
                );
            });

            let total = drain_batches(&sink, 5000, 2);
            shutdown.store(true, Ordering::Release);
            consumer_handle.join().unwrap();

            assert_eq!(total, 2, "cycle {cycle}: expected 2 messages");

            let states = drain_states(&state_rx);
            assert!(
                states.contains(&ConsumerState::Connected),
                "cycle {cycle}: should have seen Connected"
            );
        }

        server_handle.join().unwrap();
    }

    #[test]
    fn lifecycle_state_transition_ordering() {
        let frames = vec!["{\"x\":1}".to_string()];
        let (addr, server_handle) = start_mock_server("{\"ok\":true}\n", frames);

        let sink = Arc::new(ChannelBatchSink::new(100, 0));
        let (control_tx, _control_rx) = crossbeam_channel::bounded(10);
        let (state_tx, state_rx) = crossbeam_channel::bounded(32);
        let shutdown = Arc::new(AtomicBool::new(false));
        let shed = Arc::new(AtomicU64::new(0));

        let config = ConsumerConfig {
            endpoint_name: "order-test".into(),
            socket_addr: addr.to_string(),
            delimiter: "\n".into(),
            protocol: "test".into(),
            buffer_time_ms: 0,
            buffer_size: 0,
            max_messages_per_flush: 100,
            max_batch_bytes: 0,
            max_backlog: 0,
            buffer_capacity: Some(1_048_576),
        };

        let sink_clone = Arc::clone(&sink);
        let shutdown_clone = Arc::clone(&shutdown);
        let consumer_handle = std::thread::spawn(move || {
            run_consumer(
                &config,
                sink_clone.as_ref(),
                &control_tx,
                &state_tx,
                &shutdown_clone,
                shed,
            );
        });

        drain_batches(&sink, 5000, 1);
        std::thread::sleep(Duration::from_millis(500));
        shutdown.store(true, Ordering::Release);
        consumer_handle.join().unwrap();
        server_handle.join().unwrap();

        let states = drain_states(&state_rx);
        assert!(!states.is_empty(), "should have state transitions");

        let first = states[0];
        assert_eq!(first, ConsumerState::Connecting, "first state should be Connecting");

        let connected_idx = states.iter().position(|s| *s == ConsumerState::Connected);
        assert!(connected_idx.is_some(), "should see Connected");

        let disconnected_idx = states.iter().rposition(|s| *s == ConsumerState::Disconnected);
        assert!(disconnected_idx.is_some(), "should end with Disconnected");

        assert!(
            connected_idx.unwrap() < disconnected_idx.unwrap(),
            "Connected should come before final Disconnected"
        );
    }

    #[test]
    fn lifecycle_channel_closure_after_shutdown() {
        let frames = vec!["{\"z\":1}".to_string()];
        let (addr, server_handle) = start_mock_server("{\"ok\":true}\n", frames);

        let sink = Arc::new(ChannelBatchSink::new(100, 0));
        let (control_tx, control_rx) = crossbeam_channel::bounded(10);
        let (state_tx, state_rx) = crossbeam_channel::bounded(32);
        let shutdown = Arc::new(AtomicBool::new(false));
        let shed = Arc::new(AtomicU64::new(0));

        let config = ConsumerConfig {
            endpoint_name: "closure-test".into(),
            socket_addr: addr.to_string(),
            delimiter: "\n".into(),
            protocol: "test".into(),
            buffer_time_ms: 0,
            buffer_size: 0,
            max_messages_per_flush: 100,
            max_batch_bytes: 0,
            max_backlog: 0,
            buffer_capacity: Some(1_048_576),
        };

        let sink_clone = Arc::clone(&sink);
        let shutdown_clone = Arc::clone(&shutdown);
        let consumer_handle = std::thread::spawn(move || {
            run_consumer(
                &config,
                sink_clone.as_ref(),
                &control_tx,
                &state_tx,
                &shutdown_clone,
                shed,
            );
        });

        drain_batches(&sink, 5000, 1);
        shutdown.store(true, Ordering::Release);
        consumer_handle.join().unwrap();
        server_handle.join().unwrap();

        // After join, the senders are dropped — receivers should eventually get Disconnected
        // Drain any remaining items first
        while control_rx.try_recv().is_ok() {}
        while state_rx.try_recv().is_ok() {}

        // The channels should now be disconnected since the senders were dropped
        // with the consumer thread
        assert!(
            control_rx.recv_timeout(Duration::from_millis(100)).is_err(),
            "control channel should be empty/disconnected after shutdown"
        );
        assert!(
            state_rx.recv_timeout(Duration::from_millis(100)).is_err(),
            "state channel should be empty/disconnected after shutdown"
        );
    }

    #[test]
    fn lifecycle_sink_queue_bounds_enforced() {
        let frames: Vec<String> = (0..20)
            .map(|i| format!("{{\"q\":{i}}}"))
            .collect();

        let (addr, server_handle) = start_mock_server("{\"ok\":true}\n", frames);

        // Tiny sink: capacity 2 batches
        let sink = Arc::new(ChannelBatchSink::new(2, 0));
        let (control_tx, _control_rx) = crossbeam_channel::bounded(10);
        let (state_tx, _state_rx) = crossbeam_channel::bounded(32);
        let shutdown = Arc::new(AtomicBool::new(false));
        let shed = Arc::new(AtomicU64::new(0));

        let config = ConsumerConfig {
            endpoint_name: "bounds-test".into(),
            socket_addr: addr.to_string(),
            delimiter: "\n".into(),
            protocol: "test".into(),
            buffer_time_ms: 0,
            buffer_size: 0,
            max_messages_per_flush: 100,
            max_batch_bytes: 0,
            max_backlog: 0,
            buffer_capacity: Some(1_048_576),
        };

        let sink_clone = Arc::clone(&sink);
        let shutdown_clone = Arc::clone(&shutdown);
        let consumer_handle = std::thread::spawn(move || {
            run_consumer(
                &config,
                sink_clone.as_ref(),
                &control_tx,
                &state_tx,
                &shutdown_clone,
                shed,
            );
        });

        std::thread::sleep(Duration::from_millis(1000));
        shutdown.store(true, Ordering::Release);
        consumer_handle.join().unwrap();
        server_handle.join().unwrap();

        // Queue was bounded to 2 — should never exceed capacity
        let depth = sink.queue_depth();
        assert!(
            depth.batch_count <= 2,
            "queue should respect bound: got {} batches",
            depth.batch_count
        );

        let stats = sink.stats();
        // We delivered 20 frames with buffer_size=0 (flush every frame),
        // so many accept() calls would have hit Full
        assert!(
            stats.accepted > 0,
            "should have accepted at least some batches"
        );
    }

    #[test]
    fn batch_payload_field_mapping() {
        let batch = IngestionBatch::new(
            b"[{\"a\":1},{\"b\":2}]".to_vec(),
            "ep1".into(),
            "opcua".into(),
            2,
            42,
        );
        assert_eq!(batch.payload, b"[{\"a\":1},{\"b\":2}]");
        assert_eq!(batch.message_count, 2);
        assert_eq!(batch.byte_count, 42);
        assert_eq!(batch.source_endpoint, "ep1");
        assert_eq!(batch.protocol, "opcua");
    }

    #[test]
    fn consumer_state_string_mapping() {
        assert_eq!(ConsumerState::Disconnected.as_str(), "disconnected");
        assert_eq!(ConsumerState::Connecting.as_str(), "connecting");
        assert_eq!(ConsumerState::Connected.as_str(), "connected");
        assert_eq!(ConsumerState::Reconnecting.as_str(), "reconnecting");
    }

    // ── Unix socket integration test ───────────────────────────────────────

    #[cfg(unix)]
    mod unix_tests {
        use super::*;
        use std::os::unix::net::UnixListener;

        #[test]
        fn integration_unix_socket_round_trip() {
            let dir = std::env::temp_dir();
            let sock_path = dir.join(format!("ipc-test-{}.sock", std::process::id()));
            let _ = std::fs::remove_file(&sock_path);

            let listener = UnixListener::bind(&sock_path).unwrap();
            let addr = sock_path.to_str().unwrap().to_string();

            let frames: Vec<String> = (0..3)
                .map(|i| format!("{{\"unix\":{i}}}"))
                .collect();

            let handle = {
                let frames = frames.clone();
                std::thread::spawn(move || {
                    if let Ok((mut stream, _)) = listener.accept() {
                        use std::io::{Read, Write};
                        let mut sub_buf = Vec::new();
                        let mut byte = [0u8; 1];
                        loop {
                            stream.read(&mut byte).unwrap();
                            sub_buf.push(byte[0]);
                            if byte[0] == b'\n' { break; }
                        }
                        stream.write_all(b"{\"ok\":true}\n").unwrap();
                        for frame in &frames {
                            stream.write_all(frame.as_bytes()).unwrap();
                            stream.write_all(b"\n").unwrap();
                        }
                        std::thread::sleep(Duration::from_millis(200));
                        stream.shutdown(Shutdown::Both).ok();
                    }
                })
            };

            let sink = Arc::new(ChannelBatchSink::new(100, 0));
            let (control_tx, _control_rx) = crossbeam_channel::bounded(10);
            let (state_tx, _state_rx) = crossbeam_channel::bounded(10);
            let shutdown = Arc::new(AtomicBool::new(false));
            let shed = Arc::new(AtomicU64::new(0));

            let config = ConsumerConfig {
                endpoint_name: "unix-test".into(),
                socket_addr: addr,
                delimiter: "\n".into(),
                protocol: "test".into(),
                buffer_time_ms: 0,
                buffer_size: 0,
                max_messages_per_flush: 100,
                max_batch_bytes: 0,
                max_backlog: 0,
                buffer_capacity: Some(1_048_576),
            };

            let sink_clone = Arc::clone(&sink);
            let shutdown_clone = Arc::clone(&shutdown);
            let consumer_handle = std::thread::spawn(move || {
                run_consumer(
                    &config,
                    sink_clone.as_ref(),
                    &control_tx,
                    &state_tx,
                    &shutdown_clone,
                    shed,
                );
            });

            let mut total = 0u32;
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline {
                match sink.receiver().recv_timeout(Duration::from_millis(100)) {
                    Ok(batch) => {
                        total += batch.message_count;
                        if total >= 3 { break; }
                    }
                    Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
                    Err(_) => break,
                }
            }

            shutdown.store(true, Ordering::Release);
            consumer_handle.join().unwrap();
            handle.join().unwrap();
            let _ = std::fs::remove_file(&sock_path);

            assert_eq!(total, 3);
        }
    }
}
