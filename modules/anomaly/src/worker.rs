use crossbeam_channel::{bounded, Sender, Receiver};
use napi::bindgen_prelude::*;
use napi::threadsafe_function::{
    ErrorStrategy, ThreadSafeCallContext, ThreadsafeFunction, ThreadsafeFunctionCallMode,
};
use napi::JsFunction;
use napi_derive::napi;
use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::types::*;
use crate::{EngineInner, device_state};

const CHANNEL_CAP: usize = 64;

enum WorkItem {
    FeedBatch {
        readings_json: String,
        source_name: String,
        protocol: String,
    },
    UpdateConfig(String),
    LoadBaselines(String),
    LoadBaselinesFromDb { min_samples: usize },
    ExportBaselines,
    SaveBaselinesToDb { min_samples: usize },
    SetOptions(String),
    Clear,
}

fn worker_loop(
    rx: Receiver<WorkItem>,
    shutdown: Arc<AtomicBool>,
    db_path: Option<String>,
    tsfn_result: ThreadsafeFunction<String, ErrorStrategy::Fatal>,
    tsfn_export: ThreadsafeFunction<String, ErrorStrategy::Fatal>,
) {
    let mut engine = EngineInner::new();

    while !shutdown.load(Ordering::Relaxed) {
        let item = match rx.recv_timeout(std::time::Duration::from_millis(100)) {
            Ok(item) => item,
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => continue,
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
        };

        match item {
            WorkItem::FeedBatch { readings_json, source_name, protocol } => {
                match catch_unwind(AssertUnwindSafe(|| {
                    process_feed_batch_inner(
                        &mut engine, &readings_json, &source_name, &protocol,
                    )
                })) {
                    Ok(result_json) => {
                        tsfn_result.call(result_json, ThreadsafeFunctionCallMode::NonBlocking);
                    }
                    Err(panic_info) => {
                        let msg = panic_info
                            .downcast_ref::<&str>().map(|s| s.to_string())
                            .or_else(|| panic_info.downcast_ref::<String>().cloned())
                            .unwrap_or_else(|| "unknown panic".into());
                        eprintln!("[iot-anomaly] PANIC in process_feed_batch: {msg}");
                        let empty = serde_json::to_string(&FeedBatchResult {
                            scores: Default::default(),
                            metadata: Default::default(),
                            alerts: Vec::new(),
                            predictions: Default::default(),
                            observed: Vec::new(),
                        }).unwrap_or_else(|_| "{}".into());
                        tsfn_result.call(empty, ThreadsafeFunctionCallMode::NonBlocking);
                    }
                }
            }
            WorkItem::UpdateConfig(json) => {
                match serde_json::from_str::<Vec<MetricConfig>>(&json) {
                    Ok(configs) => {
                        engine.config_map.clear();
                        for (i, c) in configs.iter().enumerate() {
                            engine.config_map.insert(c.name.clone(), i);
                        }
                        engine.configs = configs;
                    }
                    Err(e) => {
                        eprintln!("[iot-anomaly] config parse error: {e}");
                    }
                }
            }
            WorkItem::LoadBaselines(json) => {
                if let Ok(baselines) = serde_json::from_str(&json) {
                    engine.baselines = baselines;
                }
            }
            WorkItem::LoadBaselinesFromDb { min_samples } => {
                if let Some(ref path) = db_path {
                    match crate::storage::load_baselines(path, min_samples) {
                        Ok(baselines) => {
                            let count = baselines.len();
                            engine.baselines = baselines;
                            eprintln!("[iot-anomaly] loaded {count} baselines from db");
                        }
                        Err(e) => {
                            eprintln!("[iot-anomaly] load baselines from db failed: {e}");
                        }
                    }
                }
            }
            WorkItem::ExportBaselines => {
                match catch_unwind(AssertUnwindSafe(|| export_baselines_inner(&mut engine))) {
                    Ok(result) => {
                        tsfn_export.call(result, ThreadsafeFunctionCallMode::NonBlocking);
                    }
                    Err(panic_info) => {
                        let msg = panic_info
                            .downcast_ref::<&str>().map(|s| s.to_string())
                            .or_else(|| panic_info.downcast_ref::<String>().cloned())
                            .unwrap_or_else(|| "unknown panic".into());
                        eprintln!("[iot-anomaly] PANIC in export_baselines: {msg}");
                        tsfn_export.call("{}".into(), ThreadsafeFunctionCallMode::NonBlocking);
                    }
                }
            }
            WorkItem::SaveBaselinesToDb { min_samples } => {
                if let Some(ref path) = db_path {
                    eprintln!("[iot-anomaly] SaveBaselinesToDb requested: min_samples={}, buffers={}, db={}",
                        min_samples, engine.buffers.len(), path);
                    match crate::storage::save_baselines(path, &mut engine.buffers, min_samples) {
                        Ok(count) => {
                            eprintln!("[iot-anomaly] saved {count} baselines to db (out of {} buffers)", engine.buffers.len());
                        }
                        Err(e) => {
                            eprintln!("[iot-anomaly] save baselines to db FAILED: {e}");
                        }
                    }
                } else {
                    eprintln!("[iot-anomaly] SaveBaselinesToDb: no db_path set, falling back to JSON export");
                    match catch_unwind(AssertUnwindSafe(|| export_baselines_inner(&mut engine))) {
                        Ok(result) => {
                            tsfn_export.call(result, ThreadsafeFunctionCallMode::NonBlocking);
                        }
                        Err(_) => {
                            eprintln!("[iot-anomaly] PANIC in export_baselines (SaveBaselinesToDb fallback)");
                            tsfn_export.call("{}".into(), ThreadsafeFunctionCallMode::NonBlocking);
                        }
                    }
                }
            }
            WorkItem::SetOptions(json) => {
                if let Ok(opts) = serde_json::from_str::<EngineOptions>(&json) {
                    if let Some(mc) = opts.min_confidence {
                        engine.min_confidence = mc;
                    }
                    if let Some(pc) = opts.prediction_cadence {
                        engine.prediction_cadence = pc;
                    }
                }
            }
            WorkItem::Clear => {
                engine.buffers.clear();
                engine.anomaly_scores.clear();
                engine.anomaly_metadata.clear();
                engine.predictions.clear();
                engine.baselines.clear();
                engine.buffer_rule_map.clear();
                engine.prediction_state.clear();
            }
        }
    }
}

fn process_feed_batch_inner(
    engine: &mut EngineInner,
    readings_json: &str,
    source_name: &str,
    protocol: &str,
) -> String {
    let readings: Vec<FeedReading> = match serde_json::from_str(readings_json) {
        Ok(r) => r,
        Err(_) => {
            return serde_json::to_string(&FeedBatchResult {
                scores: Default::default(),
                metadata: Default::default(),
                alerts: Vec::new(),
                predictions: Default::default(),
                observed: Vec::new(),
            }).unwrap_or_else(|_| "{}".into());
        }
    };

    let mut alerts: Vec<AlertOutput> = Vec::new();
    let mut processed_points: Vec<DataPointInput> = Vec::new();

    engine.dirty_keys.clear();

    for reading in &readings {
        if reading.w == Some(true) { continue; }
        if reading.q.as_deref() == Some("BAD") { continue; }

        let proto = reading.proto.as_deref().unwrap_or(protocol);
        let effective_source = reading.dn.as_deref().unwrap_or(source_name);
        let config = match engine.match_config(&reading.m, effective_source, proto) {
            Some(c) if c.enabled => c.clone(),
            _ => continue,
        };

        let device_state = device_state::normalize_device_state(proto, &reading.ds);

        let point = DataPointInput {
            metric: reading.m.clone(),
            value: reading.v,
            timestamp: reading.ts,
            device_state,
            device_id: reading.did.clone(),
            config_name: config.name.clone(),
            quality: reading.q.clone(),
        };

        if let Some(alert) = engine.process_point(&point) {
            alerts.push(alert);
        }

        processed_points.push(point);
    }

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;

    engine.run_forecasts(&processed_points, now);

    // Delta: only serialize scores/metadata for buffer keys touched in this batch
    let mut delta_scores: HashMap<String, f64> = HashMap::with_capacity(engine.dirty_keys.len());
    let mut delta_metadata: HashMap<String, MetadataEntry> = HashMap::with_capacity(engine.dirty_keys.len());
    let mut delta_predictions: HashMap<String, PredictionOutput> = HashMap::new();

    for key in &engine.dirty_keys {
        if let Some(&score) = engine.anomaly_scores.get(key) {
            delta_scores.insert(key.clone(), score);
        }
        if let Some(meta) = engine.anomaly_metadata.get(key) {
            delta_metadata.insert(key.clone(), meta.clone());
        }
        if let Some(pred) = engine.predictions.get(key) {
            delta_predictions.insert(key.clone(), pred.clone());
        }
    }

    let result = FeedBatchResult {
        scores: delta_scores,
        metadata: delta_metadata,
        alerts,
        predictions: delta_predictions,
        observed: Vec::new(),
    };

    serde_json::to_string(&result).unwrap_or_else(|_| "{}".into())
}

fn export_baselines_inner(engine: &mut EngineInner) -> String {
    let mut exports: std::collections::HashMap<String, BaselineExport> = std::collections::HashMap::new();

    for (key, buffer) in &mut engine.buffers {
        if buffer.size == 0 { continue; }
        exports.insert(key.clone(), BaselineExport {
            mean: buffer.mean,
            std_dev: buffer.std_dev,
            median: buffer.get_median(),
            mad: buffer.get_mad(),
            sample_count: buffer.size,
        });
    }

    serde_json::to_string(&exports).unwrap_or_else(|_| "{}".into())
}

#[napi]
pub struct AnomalyWorker {
    sender: Mutex<Option<Sender<WorkItem>>>,
    shutdown: Arc<AtomicBool>,
    thread: Mutex<Option<std::thread::JoinHandle<()>>>,
    db_path: Mutex<Option<String>>,
}

#[napi]
impl AnomalyWorker {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self {
            sender: Mutex::new(None),
            shutdown: Arc::new(AtomicBool::new(false)),
            thread: Mutex::new(None),
            db_path: Mutex::new(None),
        }
    }

    #[napi]
    pub fn set_db_path(&self, path: String) -> Result<()> {
        *self.db_path.lock().map_err(|_| Error::from_reason("lock poisoned"))? = Some(path);
        Ok(())
    }

    #[napi(ts_args_type = "onResult: (resultJson: string) => void, onExport: (exportJson: string) => void")]
    pub fn start(
        &self,
        on_result: JsFunction,
        on_export: JsFunction,
    ) -> Result<()> {
        let mut thread_guard = self.thread.lock().map_err(|_| {
            Error::from_reason("lock poisoned")
        })?;
        if thread_guard.is_some() {
            return Err(Error::from_reason("worker already started"));
        }

        self.shutdown.store(false, Ordering::Relaxed);

        let tsfn_result: ThreadsafeFunction<String, ErrorStrategy::Fatal> =
            on_result.create_threadsafe_function(0, |ctx: ThreadSafeCallContext<String>| unsafe {
                let env = ctx.env.raw();
                Ok(vec![
                    ToNapiValue::to_napi_value(env, ctx.value)?,
                ])
            })?;

        let tsfn_export: ThreadsafeFunction<String, ErrorStrategy::Fatal> =
            on_export.create_threadsafe_function(0, |ctx: ThreadSafeCallContext<String>| unsafe {
                let env = ctx.env.raw();
                Ok(vec![
                    ToNapiValue::to_napi_value(env, ctx.value)?,
                ])
            })?;

        let (tx, rx) = bounded::<WorkItem>(CHANNEL_CAP);
        let shutdown = Arc::clone(&self.shutdown);
        let db_path = self.db_path.lock()
            .map_err(|_| Error::from_reason("lock poisoned"))?
            .clone();

        let handle = std::thread::Builder::new()
            .name("iot-anomaly".to_string())
            .spawn(move || {
                worker_loop(rx, shutdown, db_path, tsfn_result, tsfn_export);
            })
            .map_err(|e| Error::from_reason(format!("spawn failed: {e}")))?;

        *self.sender.lock().map_err(|_| Error::from_reason("lock poisoned"))? = Some(tx);
        *thread_guard = Some(handle);
        Ok(())
    }

    #[napi]
    pub fn send_batch(
        &self,
        readings_json: String,
        source_name: String,
        protocol: String,
    ) -> Result<()> {
        let guard = self.sender.lock().map_err(|_| Error::from_reason("lock poisoned"))?;
        let tx = guard.as_ref().ok_or_else(|| Error::from_reason("worker not started"))?;
        tx.try_send(WorkItem::FeedBatch { readings_json, source_name, protocol })
            .map_err(|_| Error::from_reason("anomaly worker channel full or disconnected"))
    }

    #[napi]
    pub fn update_config(&self, configs_json: String) -> Result<()> {
        let guard = self.sender.lock().map_err(|_| Error::from_reason("lock poisoned"))?;
        let tx = guard.as_ref().ok_or_else(|| Error::from_reason("worker not started"))?;
        let _ = tx.try_send(WorkItem::UpdateConfig(configs_json));
        Ok(())
    }

    #[napi]
    pub fn load_baselines(&self, baselines_json: String) -> Result<()> {
        let guard = self.sender.lock().map_err(|_| Error::from_reason("lock poisoned"))?;
        let tx = guard.as_ref().ok_or_else(|| Error::from_reason("worker not started"))?;
        let _ = tx.try_send(WorkItem::LoadBaselines(baselines_json));
        Ok(())
    }

    #[napi]
    pub fn request_export(&self) -> Result<()> {
        let guard = self.sender.lock().map_err(|_| Error::from_reason("lock poisoned"))?;
        let tx = guard.as_ref().ok_or_else(|| Error::from_reason("worker not started"))?;
        let _ = tx.try_send(WorkItem::ExportBaselines);
        Ok(())
    }

    #[napi]
    pub fn save_baselines_to_db(&self, min_samples: Option<u32>) -> Result<()> {
        let guard = self.sender.lock().map_err(|_| Error::from_reason("lock poisoned"))?;
        let tx = guard.as_ref().ok_or_else(|| Error::from_reason("worker not started"))?;
        let _ = tx.try_send(WorkItem::SaveBaselinesToDb {
            min_samples: min_samples.unwrap_or(30) as usize,
        });
        Ok(())
    }

    #[napi]
    pub fn load_baselines_from_db(&self, min_samples: Option<u32>) -> Result<()> {
        let guard = self.sender.lock().map_err(|_| Error::from_reason("lock poisoned"))?;
        let tx = guard.as_ref().ok_or_else(|| Error::from_reason("worker not started"))?;
        let _ = tx.try_send(WorkItem::LoadBaselinesFromDb {
            min_samples: min_samples.unwrap_or(10) as usize,
        });
        Ok(())
    }

    #[napi]
    pub fn set_options(&self, options_json: String) -> Result<()> {
        let guard = self.sender.lock().map_err(|_| Error::from_reason("lock poisoned"))?;
        let tx = guard.as_ref().ok_or_else(|| Error::from_reason("worker not started"))?;
        let _ = tx.try_send(WorkItem::SetOptions(options_json));
        Ok(())
    }

    #[napi]
    pub fn clear(&self) -> Result<()> {
        let guard = self.sender.lock().map_err(|_| Error::from_reason("lock poisoned"))?;
        let tx = guard.as_ref().ok_or_else(|| Error::from_reason("worker not started"))?;
        let _ = tx.try_send(WorkItem::Clear);
        Ok(())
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
        *self.sender.lock().map_err(|_| Error::from_reason("lock poisoned"))? = None;
        Ok(())
    }

    #[napi(getter)]
    pub fn running(&self) -> bool {
        let guard = self.thread.lock().ok();
        guard.map(|g| g.is_some()).unwrap_or(false)
    }
}
