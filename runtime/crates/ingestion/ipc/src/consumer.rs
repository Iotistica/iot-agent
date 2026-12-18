use napi::bindgen_prelude::*;
use napi::threadsafe_function::{
    ErrorStrategy, ThreadSafeCallContext, ThreadsafeFunction, ThreadsafeFunctionCallMode,
};
use napi::JsFunction;
use napi_derive::napi;

use iotistica_runtime_core::telemetry::{
    BatchSink, IngestionBatch, QueueDepth, SinkError, SinkStats,
};
use iotistica_runtime_ingestion::ipc::consumer::{
    ConsumerConfig, ConsumerState, run_consumer,
};

use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

// ── Connection state constants (for AtomicU8 getter) ───────────────────────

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

// ── N-API config object ────────────────────────────────────────────────────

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

impl From<IpcConsumerConfig> for ConsumerConfig {
    fn from(c: IpcConsumerConfig) -> Self {
        ConsumerConfig {
            endpoint_name: c.endpoint_name,
            socket_addr: c.socket_addr,
            delimiter: c.delimiter,
            protocol: c.protocol,
            buffer_time_ms: c.buffer_time_ms,
            buffer_size: c.buffer_size,
            max_messages_per_flush: c.max_messages_per_flush,
            max_batch_bytes: c.max_batch_bytes,
            max_backlog: c.max_backlog,
            buffer_capacity: c.buffer_capacity,
        }
    }
}

// ── Batch payload passed to JS ─────────────────────────────────────────────

struct BatchPayload {
    data: Vec<u8>,
    count: u32,
    bytes: u32,
}

// ── JsBatchSink: forwards IngestionBatch to JS via ThreadsafeFunction ──────

struct JsBatchSink {
    tsfn: ThreadsafeFunction<BatchPayload, ErrorStrategy::Fatal>,
    closed: AtomicBool,
}

impl JsBatchSink {
    fn new(tsfn: ThreadsafeFunction<BatchPayload, ErrorStrategy::Fatal>) -> Self {
        Self {
            tsfn,
            closed: AtomicBool::new(false),
        }
    }
}

impl BatchSink for JsBatchSink {
    fn accept(&self, batch: IngestionBatch) -> std::result::Result<(), SinkError> {
        if self.closed.load(Ordering::Acquire) {
            return Err(SinkError::Closed);
        }
        self.tsfn.call(
            BatchPayload {
                data: batch.payload,
                count: batch.message_count,
                bytes: batch.byte_count,
            },
            ThreadsafeFunctionCallMode::NonBlocking,
        );
        Ok(())
    }

    fn try_accept_timeout(
        &self,
        batch: IngestionBatch,
        _timeout: Duration,
    ) -> std::result::Result<(), SinkError> {
        self.accept(batch)
    }

    fn queue_depth(&self) -> QueueDepth {
        QueueDepth {
            batch_count: 0,
            byte_count: 0,
            batch_capacity: 0,
            byte_capacity: 0,
        }
    }

    fn stats(&self) -> SinkStats {
        SinkStats::default()
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
}

// ── NativeIpcConsumer N-API class ──────────────────────────────────────────

#[napi]
pub struct NativeIpcConsumer {
    shutdown: Arc<AtomicBool>,
    state: Arc<AtomicU8>,
    shed_readings: Arc<AtomicU64>,
    thread: std::sync::Mutex<Option<std::thread::JoinHandle<()>>>,
}

#[napi]
impl NativeIpcConsumer {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            shutdown: Arc::new(AtomicBool::new(false)),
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
        let mut guard = self
            .thread
            .lock()
            .map_err(|_| Error::from_reason("lock poisoned"))?;
        if guard.is_some() {
            return Err(Error::from_reason("consumer already started"));
        }

        self.shutdown.store(false, Ordering::Relaxed);
        self.state.store(STATE_DISCONNECTED, Ordering::Relaxed);

        // onBatch: (Buffer, number, number) => void
        let tsfn_batch: ThreadsafeFunction<BatchPayload, ErrorStrategy::Fatal> = on_batch
            .create_threadsafe_function(
                0,
                |ctx: ThreadSafeCallContext<BatchPayload>| unsafe {
                    let env = ctx.env.raw();
                    Ok(vec![
                        ToNapiValue::to_napi_value(env, Buffer::from(ctx.value.data))?,
                        ToNapiValue::to_napi_value(env, ctx.value.count)?,
                        ToNapiValue::to_napi_value(env, ctx.value.bytes)?,
                    ])
                },
            )?;

        // onControl: (Buffer) => void
        let tsfn_control: ThreadsafeFunction<Vec<u8>, ErrorStrategy::Fatal> = on_control
            .create_threadsafe_function(
                0,
                |ctx: ThreadSafeCallContext<Vec<u8>>| unsafe {
                    let env = ctx.env.raw();
                    Ok(vec![ToNapiValue::to_napi_value(
                        env,
                        Buffer::from(ctx.value),
                    )?])
                },
            )?;

        // onStateChange: (string) => void
        let tsfn_state: ThreadsafeFunction<String, ErrorStrategy::Fatal> = on_state_change
            .create_threadsafe_function(
                0,
                |ctx: ThreadSafeCallContext<String>| unsafe {
                    let env = ctx.env.raw();
                    Ok(vec![ToNapiValue::to_napi_value(env, ctx.value)?])
                },
            )?;

        let sink = Arc::new(JsBatchSink::new(tsfn_batch));
        let shutdown = Arc::clone(&self.shutdown);
        let state_atomic = Arc::clone(&self.state);
        let shed_readings = Arc::clone(&self.shed_readings);
        let core_config: ConsumerConfig = config.into();

        let (control_tx, control_rx) = crossbeam_channel::bounded::<Vec<u8>>(64);
        let (state_tx, state_rx) = crossbeam_channel::bounded::<ConsumerState>(16);

        // Bridge: control channel → JS callback
        let shutdown_ctrl = Arc::clone(&shutdown);
        std::thread::Builder::new()
            .name("iot-ipc-ctrl-bridge".into())
            .spawn(move || {
                loop {
                    match control_rx.recv_timeout(Duration::from_millis(100)) {
                        Ok(frame) => {
                            tsfn_control.call(frame, ThreadsafeFunctionCallMode::NonBlocking);
                        }
                        Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                            if shutdown_ctrl.load(Ordering::Relaxed) {
                                break;
                            }
                        }
                        Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                    }
                }
            })
            .map_err(|e| Error::from_reason(format!("spawn ctrl bridge failed: {e}")))?;

        // Bridge: state channel → AtomicU8 + JS callback
        let shutdown_state = Arc::clone(&shutdown);
        std::thread::Builder::new()
            .name("iot-ipc-state-bridge".into())
            .spawn(move || {
                loop {
                    match state_rx.recv_timeout(Duration::from_millis(100)) {
                        Ok(cs) => {
                            let (u8_val, str_val) = match cs {
                                ConsumerState::Connecting => (STATE_CONNECTING, "connecting"),
                                ConsumerState::Connected => (STATE_CONNECTED, "connected"),
                                ConsumerState::Disconnected => {
                                    (STATE_DISCONNECTED, "disconnected")
                                }
                                ConsumerState::Reconnecting => {
                                    (STATE_DISCONNECTED, "reconnecting")
                                }
                            };
                            state_atomic.store(u8_val, Ordering::Relaxed);
                            tsfn_state.call(
                                str_val.to_string(),
                                ThreadsafeFunctionCallMode::NonBlocking,
                            );
                        }
                        Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                            if shutdown_state.load(Ordering::Relaxed) {
                                break;
                            }
                        }
                        Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                    }
                }
            })
            .map_err(|e| Error::from_reason(format!("spawn state bridge failed: {e}")))?;

        // Main consumer thread: delegates to the extracted core
        let handle = std::thread::Builder::new()
            .name(format!("iot-ipc-{}", core_config.endpoint_name))
            .spawn(move || {
                run_consumer(
                    &core_config,
                    sink.as_ref(),
                    &control_tx,
                    &state_tx,
                    &shutdown,
                    shed_readings,
                );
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
            let mut guard = self
                .thread
                .lock()
                .map_err(|_| Error::from_reason("lock poisoned"))?;
            guard.take()
        };
        if let Some(h) = handle {
            let _ = h.join();
        }
        Ok(())
    }
}
