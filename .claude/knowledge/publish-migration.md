# Publish Pipeline — Rust Migration Status

## Current State (as of 2026-12-02)

Four Rust modules handle the compute-heavy portions. JS orchestration remains for routing, analytics, and non-MQTT destinations.

**Phase 1 (remove deprecated fallbacks) is COMPLETE.** All JS fallback code, POC plumbing, and deprecated files have been removed.

## What's in Rust (Production)

### 1. IPC Consumer → `ipc.node`
- **Crate**: `modules/ipc/`
- **Class**: `NativeIpcConsumer`
- **Does**: reads Unix domain socket, frame reassembly, batching, delivers to JS callback
- **Bridge**: `src/publish/napi/ipc-consumer.ts` (loader + TS types)
- **Status**: sole IPC path (JS batch.ts + socket.ts were deleted)

### 2. Buffer Store → `publish.node`
- **Crate**: `modules/publish/src/buffer.rs`
- **Class**: `NativeBufferStore`
- **Does**: SQLite-backed offline queue — enqueue, dequeue, retry, cleanup, stats, WAL checkpoint
- **Bridge**: `src/publish/napi/buffer-store.ts` — singleton, init'd during database phase
- **Consumer**: `src/db/models/buffer.model.ts` — all buffer ops go through `getRustBufferStore()`
- **JS buffer.ts is NOT replaced**: `MessageBufferSync` still owns flush scheduling, retry policy, reconnect drain loop. It calls `NativeBufferStore` for storage only.

### 3. Publish Formatter → `publish.node`
- **Crates**: `modules/publish/src/formatter.rs` + `modules/publish/core/` (shared lib)
- **Class**: `PublishFormatter` (static methods)
- **NAPI surface**:
  - `processBatchFromJson(jsonBuf, config)` — sole path: flatten → chunk → enrich → serialize → compress, all off-thread
  - `processBatch(messages, config)` — legacy, 30x slower (NAPI object marshalling)
  - `serializePayload(payload, compress, level)` — standalone JSON + deflate
- **Bridge**: `src/publish/napi/publish-formatter.ts` — static class
- **Used in**: `manager.ts:getCompressedPayloadForFormat()` — Rust only, no JS fallback
- **Status**: sole formatting path (JS compress.ts, payload-chunker.ts, chunk-calculator.ts were deleted)

### 4. Activity Monitor → `publish.node`
- **Crate**: `modules/publish/src/activity.rs`
- **Class**: `ActivityMonitor`
- **Does**: in-memory observer for Sources → Subscriptions → Destinations pipeline — per-point stats, event rings, history rings, quality buckets, compression snapshots, overview stats
- **Bridge**: `src/publish/napi/activity-monitor.ts` — singleton, same API as the old JS class
- **Used in**: `manager.ts` (write: record, recordQualitySample, recordCompression), `v1.ts` + `stats-ws.ts` (read: REST/WebSocket queries)
- **Status**: sole path (JS activity-monitor.ts deleted, 735 lines)

### 5. MQTT Engine → `mqtt-publish.node`
- **Crate**: `modules/publish/mqtt/src/lib.rs`
- **Class**: `MqttPublishEngine`
- **NAPI surface**:
  - `addConnection(config)` / `removeConnection(id)` — broker lifecycle
  - `loadSubscriptions(configs)` — bulk subscription config
  - `processAndPublish(messagesJson, endpoint, subscriptions)` — format → chunk → compress → MQTT publish in ONE Rust call
  - `publishRaw(destId, topic, payload, qos)` — raw message publish
  - `getConnectionStatuses()` / `getStats()` / `shutdown()`
- **Bridge**: `src/publish/napi/mqtt-engine.ts` — loader + factory
- **Plugin**: `src/publish/plugins/rust-mqtt.ts` — `RustMqttPublishPlugin` wraps engine
- **Status**: sole MQTT publish path (JS MqttPublishPlugin class removed from mqtt.ts; ExternalMqttClient helper remains)

## Data Flow (Current)

```
Adapter (OPC UA / BACnet / Modbus)
  → binary batch → Unix socket
  → [RUST] NativeIpcConsumer (ipc.node) — frame reassembly + batching
  → [JS] publishConsumerBatch() — JSON.parse, interceptor, drift, quality
  → [JS] routePublishBatch()
    → [JS] collectRouteEntries() per binding:
       IF RustMqttPublishPlugin + no dataset keys:
         → collect SubscriptionConfig → pendingRustSubscriptions[]
       ELSE (non-MQTT OR dataset):
         → [RUST] PublishFormatter.processBatchFromJson() — sole path
         → batchesByPlugin map
    → [RUST] rustMqttEngine.processAndPublish(jsonBuf, endpoint, subs) [single call, all MQTT]
    → [JS] plugin.publishBatch(items) [non-MQTT destinations]
    → [JS] buffer failed items for retry
```

## Deleted in Phase 1

| File | Lines | What it was |
|------|-------|-------------|
| `src/publish/core/compress.ts` | 253 | PayloadCompressor (json, json+deflate, msgpack, dictionary) |
| `src/publish/core/payload-chunker.ts` | 281 | PayloadChunker (JS chunking logic) |
| `src/publish/core/chunk-calculator.ts` | 132 | Chunk size calculator |
| `src/publish/core/batch.ts` | 434 | MessageBatcher (JS IPC fallback) |
| `src/publish/core/socket.ts` | ~200 | SocketConnection (JS IPC fallback) |
| `src/mqtt/dictionary.ts` | 1,760 | DictionaryManager (key compaction POC) |
| `src/db/models/dictionary.model.ts` | ~280 | Dictionary persistence model |
| JS fallback paths in manager.ts | ~160 | getCompressedPayloadForFormat JS fallback, compressor.compress() calls |
| POC plumbing in init.ts, features.ts, context.ts | ~50 | USE_MSGPACK_POC, USE_KEY_COMPACTION_POC, dictionaryManager wiring |

| `src/publish/core/activity-monitor.ts` | 735 | ActivityMonitor (JS in-memory observer) — moved to Rust `publish.node` |

**Total removed**: ~4,285 lines of deprecated JS

## JS Code That Remains (Cannot Move Yet)

These remain because they interact with the admin UI, database models, or multiple destination types:

| Responsibility | Location | Why JS |
|---------------|----------|--------|
| Multi-destination routing | `collectRouteEntries()` | Routes to N heterogeneous plugins |
| Source/device filtering | `filterMessagesForSourceRoute()` | Per-subscription, reads route_json |
| Publish interval throttle | `filterMessagesForPublishInterval()` | Per-point state tracking |
| Activity monitor | `activityMonitor` (Rust via publish.node) | Data structures in Rust, JS bridge calls |
| Schema drift detection | `schemaDriftDetector.observe()` | Accumulate + window |
| Dataset windowed aggregation | `flushDatasetAccumulatorEntry()` | Cross-tick accumulation |
| Offline progressive backpressure | 5-tier system in `collectRouteEntries()` | Per-destination state |
| Live data interceptor | `liveDataInterceptor()` | Real-time admin UI hook |
| Non-MQTT plugins | influxdb, timescaledb, databricks, aws, gcp, azure, socket | HTTP/WS clients |

## Next Migration Steps

### Phase 2: Reduce JSON round-trips on MQTT path — COMPLETE
Rust `processAndPublish` now returns per-subscription activity records (deduplicated per-point, serialized as JSON matching RecordParams schema) and batch quality counts (good/total). JS per-binding per-point activity recording loop eliminated — replaced by single `activityMonitor.recordBatch()` call per subscription from Rust results. Quality sampling loop replaced by `activityMonitor.recordQualityBatch()`. SubscriptionConfig extended with `destinationName`/`destinationType`; `processAndPublish` takes `endpointProtocol` for cross-subscription dedup. `pointIdentity` fields (normalizedName, provisionalPointId, rulesVersion) are not in raw IPC data — Rust activity records omit them (all Optional in RecordParams).

### Phase 3: Move source filtering to Rust — COMPLETE
`filterMessagesForSourceRoute()` skipped entirely for Rust MQTT bindings — Rust `filter_messages()` handles all source/device/metric filtering via SubscriptionConfig fields. `filterMessagesForPublishInterval()` was already bypassed (Rust `apply_throttle` handles it). JS filtering kept only for non-Rust paths (JS plugins, datasets).

### Phase 4: Move activity recording to Rust — COMPLETE
ActivityMonitor data structures (HashMaps, ring buffers, snapshot caches, pagination) moved to Rust `publish.node`. JS bridge in `src/publish/napi/activity-monitor.ts`. Rust `processAndPublish` now builds and returns per-point activity records directly, eliminating JS per-point iteration for MQTT bindings.

### Non-goals
- Non-MQTT plugins stay JS (they're HTTP/WS clients, Rust adds no value)
- `buffer.ts` flush orchestration stays JS (it's scheduling logic, not compute)
- Admin UI features (live interceptor, explorer metrics) stay JS
