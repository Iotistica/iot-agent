# Publish Pipeline Architecture

## Overview

The publish pipeline moves OPC UA readings from a Rust IPC server to MQTT destinations. It handles 100K+ points at ~7.6K readings/sec production rate across multiple subscription/destination bindings.

## End-to-End Data Flow

```
Rust OPC UA plugin → binary frames → Rust IPC server (modules/ipc/src/lib.rs)
  → decode_batch_to_json() converts binary wire format v1 to JSON
  → broadcast_frame() sends JSON over Unix socket
  → Node.js SocketConnection (src/publish/core/socket.ts) receives data
  → MessageBatcher (src/publish/core/batch.ts) reassembles frames, JSON.parse each
  → 'flush' event triggers PublishManager.publishBatch()
  → Per-subscription routing → Rust batch (modules/publish/) or JS fallback
  → MQTT publish via R3 concurrent publisher
```

## Key Files

| File | Role |
|------|------|
| `src/publish/core/manager.ts` | **PublishManager** — orchestrates the entire publish cycle |
| `src/publish/core/batch.ts` | **MessageBatcher** — frame reassembly + message accumulation |
| `src/publish/core/socket.ts` | **SocketConnection** — Unix socket lifecycle, reconnect, pause/resume |
| `src/publish/init.ts` | **DevicePublish** — multi-endpoint manager, plugin instantiation |
| `src/publish/core/types.ts` | Config schemas (Zod), DeviceState enum, interfaces |
| `src/publish/plugins/mqtt.ts` | **MqttPublishPlugin** — R3 concurrent MQTT publisher |
| `src/publish/core/compress.ts` | PayloadCompressor — JSON/deflate/zstd/msgpack |
| `src/publish/core/payload-chunker.ts` | PayloadChunker — splits readings into size-bounded chunks |
| `src/publish/core/activity-monitor.ts` | ActivityMonitor — dashboard tile data, quality sampling |
| `src/publish/anomaly/feed.ts` | AnomalyFeed — feeds readings to anomaly detection |
| `src/publish/anomaly/enrich.ts` | AnomalyEnricher — attaches anomaly scores to readings |
| `src/core/rust-publish-formatter.ts` | **PublishFormatter** — TypeScript wrapper for Rust NAPI module |
| `modules/publish/src/lib.rs` | **Rust NAPI module** — off-thread flatten/chunk/enrich/serialize |
| `modules/publish/Cargo.toml` | Rust deps: napi 2, serde_json, tokio, zstd, libc |
| `modules/ipc/src/lib.rs` | **Rust IPC server** — binary→JSON decode, Unix socket broadcast |

## PublishManager.publishBatch() — The Hot Path

This is the main publish cycle. It runs when the batcher emits 'flush'.

### Phase Sequence

```
1. takeUpTo(MAX_MESSAGES_PER_CYCLE)   — bounded drain from batcher (socket paused only here)
2. liveDataInterceptor                — enriches messages (pointIdentity, unitValue, etc.)
3. collectTagRecords + qualitySample  — feeds dashboard quality tile
4. schemaDriftDetector                — schema drift observation window
5. processAnomaly()                   — anomaly feed + enrichment
6. buildPayload()                     — builds global-format payload (see CAUTION below)
7. publishOnline()                    — durable buffer + compression + route + MQTT
   7a. persistClaimedBatch()          — SQLite durable buffer write
   7b. compressedPayloadCache         — global payload cache
   7c. routePublishBatch()            — iterates bindings → collectRouteEntries()
       → getCompressedPayloadForFormat() per subscription (Rust batch or JS fallback)
       → MqttPublishPlugin.publishBatch() (R3 concurrent publisher)
8. finally: self-retrigger            — if batcher still has messages, setImmediate → publishBatch()
```

### Timing Logs

- `[Metrics] Socket paused for batcher drain` — messageCount, remainingInBatcher, cappedAt
- `[Metrics] Publish cycle phase breakdown` — interceptorMs, qualitySampleMs, driftMs, anomalyMs, buildPayloadMs, publishOnlineMs, totalMs
- `[Metrics] publishOnline phase breakdown` — persistMs, compressCacheMs, routeMs, totalOnlineMs
- `[Publish:Rust] batch completed` — metaMs, stringifyMs, jsonParseMs, jsonBytes, wallMs, flattenMs, chunkMs, enrichMs, serializeMs, compressMs, totalOffThreadMs, mainThreadMs
- `[R3] Batch processing started/completed` — batchSize, totalDurationMs, avgMsPerItem, concurrency
- `[Metrics] Publish cycle completed` — publishCycleDurationMs

## Bounded Batch Size (Anti-Snowball)

**Problem**: unbounded `take()` drains ALL accumulated messages. If a cycle takes longer than the production interval, the next cycle gets even more messages → snowball → IPC buffer-full disconnects.

**Solution**: `MAX_MESSAGES_PER_CYCLE = 50` constant in manager.ts. `batcher.takeUpTo(50)` takes at most 50 messages per cycle, leaving the rest. The `finally` block self-retriggers with `setImmediate` if messages remain.

**Math**: 50 messages × ~500 readings/msg = ~25K readings per cycle. At ~4.5s per bounded cycle, throughput is ~11 msgs/sec.

## Backlog Cap (Anti-OOM)

**Problem**: When production rate exceeds consumption rate (e.g. 100K points, no deadband), the batcher accumulates unboundedly. At 5,892 messages the parsed JS objects consume ~1.4GB of heap → OOM crash.

**Solution**: `MAX_BACKLOG_MESSAGES = 500` in manager.ts, passed to `MessageBatcher` as `maxBacklog`. When `_messages.length > maxBacklog`, the batcher sheds the oldest messages down to 80% of the limit (400). This keeps heap usage bounded at ~125MB for the batcher.

**Log**: `[Backlog] Shed N oldest messages for 'endpoint'` with `backlog was X, capped to Y, lifetime shed: Z`. The drain metrics log includes `totalShed` for ongoing visibility.

**Trade-off**: At 100K points with no deadband, the system publishes at its max sustainable rate and drops the oldest messages it can't keep up with. Once users enable OPC UA deadband (reducing effective rate by 60-80%), shedding stops and everything gets published.

## buildPayload() — CAUTION: Format Mismatch

`buildPayload()` creates a payload using `this.payloadFormat` (the **global** format, typically `'custom'`). But per-subscription routing uses each subscription's own `payload_format` (typically `'tags'`).

**Key issue**: The global cache key is `custom::global::fq=false` but per-subscription lookups use `tags::global::fq=false` — they never match. So:
- buildPayload's JSON.stringify is **completely wasted** (nobody reads it)
- persistClaimedBatch stores the wrong format for retry
- The Rust batch runs independently for each subscription

**Current optimization**: buildPayload **defers** its JSON.stringify (returns `jsonString: ''`). publishOnline skips `persistClaimedBatch` and global cache when `stringifyDeferred === true`. The error path in `handlePublishFailure` lazy-computes jsonString only when needed.

**If you change buildPayload**: Check whether the global format matches any subscription format. If they match, the cache hit path returns a single unchunked payload. If they don't match, the stringify is wasted.

## Payload Formats

| Format | Description | Used by |
|--------|-------------|---------|
| `custom` | Raw messages wrapped in `{timestamp, protocol, messages, msgId}` | Global `this.payloadFormat` default |
| `tags` | Flattened tag records: `{timestamp, node, group, tags[]}` | Most MQTT subscriptions |
| `ecp` | Like tags but deduped by name (snapshot semantics) | ECP destinations |
| `ml` | ML features: `{timestamp, node, group, schema, features[]}` | Dataset-linked subscriptions |

Format resolution: `resolvePayloadFormatForBinding()` reads `subscription.payload_format` and falls back to `this.payloadFormat`.

## Rust Publish Module (modules/publish/)

### Three NAPI entry points

1. **`process_batch_from_json(jsonBuf: Buffer, config: BatchConfig)`** — preferred path. Node.js does `JSON.stringify(messages)` → Buffer (V8 native C++, ~20-100ms) → NAPI Buffer passthrough (zero-copy pointer) → Rust `serde_json::from_slice` + `process_batch_impl` off-thread via `tokio::spawn_blocking`.

2. **`process_batch(messages: Value, config: BatchConfig)`** — legacy path. NAPI marshals JS objects to `serde_json::Value` property-by-property (~3μs/property × 20 props × 12K objects = ~720ms). **Do not use** — the JSON pre-serialization path is 30x faster on the main thread.

3. **`serialize_payload(payload, compress, level)`** — standalone JSON+zstd serialization. Used by the JS fallback path.

### Rust batch phases (process_batch_from_json path)

```
0. serde_json::from_slice()  — parse JSON buffer into Value (timed as json_parse_ms, included in totalMs)
1. flatten_messages()        — unwrap .readings[] arrays into flat Vec<&Value>
2. chunk_readings()          — size-estimate + split into bounded chunks
3. per-chunk:
   a. enrich (tags/ml/custom envelope)
   b. serde_json::to_string (serialize)
   c. zstd::encode_all (compress, if enabled)
4. Return BatchResult { chunks[], timing, quarantined_count }
```

**mainThreadMs** = wallMs - timing.totalMs = pure event-loop contention (promise resolution delay). All Rust work including JSON parse is in totalOffThreadMs.

Thread naming: Rust threads show as `publish-batch` in `top` (via `prctl(PR_SET_NAME)`).

### When Rust path is used vs JS fallback

```typescript
const canUseRust = !overrideOpts?.useMsgpack && !overrideOpts?.useKeyCompaction;
```

Rust handles: tags, ecp, ml, custom formats with JSON or JSON+zstd compression.
JS fallback: msgpack encoding, dictionary key compaction.

## IPC Server (modules/ipc/)

- `PER_CLIENT_BUF_CAP = 64MB` — per-client write buffer limit. When exceeded: `[ipc] Client N buffer full (63.8MB), disconnecting`.
- `decode_batch_to_json()` — converts binary wire format v1 (bitmask with 15 bits for optional fields) to JSON before broadcasting.
- `broadcast_frame()` — sends to all connected Node.js clients.

**Buffer-full disconnects** happen when Node.js can't drain the socket fast enough. Root causes:
1. Socket paused too long during publish cycle (fixed: pause only during `takeUpTo`)
2. Publish cycle too slow → event loop can't read socket (fixed: deferred stringify, bounded batches)
3. Production rate exceeds consumption rate (fix: raise `MAX_MESSAGES_PER_CYCLE` or optimize per-cycle cost)

## Socket Backpressure

`SocketConnection.pause()` / `.resume()` controls whether Node.js reads from the IPC Unix socket. While paused, the IPC server's per-client buffer fills. If it exceeds 64MB → disconnect.

**Current strategy**: Socket is paused ONLY for the atomic `takeUpTo()` drain (~0ms). It stays unpaused during the entire publish cycle so the event loop can keep reading IPC data into the batcher.

## R3 MQTT Publisher (src/publish/plugins/mqtt.ts)

`MqttPublishPlugin.publishBatch()` publishes pre-chunked payloads concurrently:

- `MQTT_PUBLISH_CONCURRENCY = 8` — max in-flight publishes
- Uses `Promise.race()` to wait for a slot
- Yields to event loop every 50 items via `setImmediate`
- Logs: `[R3] Batch processing started/completed` with avgMsPerItem, successCount, failureCount
- **Offline buffering**: When `isConnected()` is false at batch entry, entire batch is buffered non-blocking via `bufferBatch()`. Failed items during the batch loop are also buffered after the loop.

Typical: 44 chunks at 24ms avg = ~1s for the MQTT phase.

## Subscription/Binding Model

```
DevicePublish (src/publish/init.ts)
  └── PublishManager[] (one per endpoint config)
        ├── SocketConnection → MessageBatcher
        └── HostBinding[] (subscription × destination pairs)
              ├── subscription: PublishSubscriptionRecord (source filter, payload format, compression)
              ├── publisher: PublisherRecord (destination type, name, config)
              └── plugin: IPublishPlugin (MqttPublishPlugin, NoopPublishPlugin, etc.)
```

Each publish cycle iterates all bindings in `collectRouteEntries()`:
1. Resolve destination topic
2. Filter messages by source route (`filterMessagesForSourceRoute`)
3. Apply publish interval throttle (`filterMessagesForPublishInterval`)
4. Call `getCompressedPayloadForFormat()` for each non-noop binding
5. Collect `[plugin, batchItems[]]` entries
6. `Promise.allSettled()` to publish all entries

## Durable Buffer (Message Retry)

SQLite-based message buffer for reliability:
1. `persistClaimedBatch()` — stores payload before MQTT publish
2. On success: `MessageBufferModel.deleteByIds()` — removes buffer entry
3. On failure: `markRetryFailed()` — keeps entry for retry
4. On shutdown: marks in-flight as failed

**Current state**: When stringify is deferred (`jsonString === ''`), the durable buffer is SKIPPED. This is acceptable because:
- The buffer stored the wrong format (global vs per-subscription mismatch)
- IoT streaming data tolerates a lost batch on crash
- The error path (`handlePublishFailure`) lazy-computes jsonString if needed

## Destination Offline Buffer (src/publish/core/buffer.ts)

`MessageBufferSync` manages per-destination SQLite-backed offline buffering. When a destination's MQTT broker goes offline, messages are stored in the `message_buffer` table and replayed on reconnect.

### Buffering trigger
- `MqttPublishPlugin.publishBatch()` checks `isConnected()` at batch entry and before each item
- When offline: calls `bufferBatch()` (non-blocking) to enqueue into SQLite
- Failed direct publishes also go to `failedChunks` → buffered after the loop

### Reconnect flush chain
```
MQTT.js 'connect' → BaseMqttClient.attachLifecycle (sets connected=true, emits 'connect')
  → ExternalMqttFlushProxy relays event → MessageBufferSync.connectListener
  → flushNow() → drainBufferedMessages() loop
```

### Drain loop (`drainBufferedMessages`)
On reconnect, the buffer drains continuously — not gated by the 30-second periodic timer:
- Calls `periodicFlush()` → `flushBuffer()` in a tight loop
- 1-second pause between cycles for event loop breathing
- Stops when `isFlushRequested` is false (buffer empty) or connection drops
- The 30-second `setInterval` timer still runs as a fallback for missed events

### Flush concurrency
`flushBuffer()` publishes records 8 at a time using `Promise.allSettled` (matching `publishBatch()`'s concurrency). Each cycle processes up to `maxFlushPerCycle: 1000` records.

### Publish timeout → fast offline detection
`BaseMqttClient.publish()` has a 30-second per-attempt timeout. When a publish times out, it immediately sets `connected = false` — no retries on a dead connection. This reduces the detection window from ~90 seconds (MQTT keepalive) to ~30 seconds. After the first timeout:
- Remaining items in the batch go to `failedChunks` → buffered
- Next publish cycle sees `isConnected() = false` → buffers immediately

### Key config (`MessageBufferSync`)
| Config | Default | Purpose |
|--------|---------|---------|
| `flushBatchSize` | 100 | Records dequeued from SQLite per batch |
| `flushIntervalMs` | 30000 | Periodic flush timer (fallback) |
| `maxFlushPerCycle` | 1000 | Records handled before yielding to next drain cycle |
| `maxRetries` | 3 | Per-record retry limit before dropping |
| `maxBufferRecords` | 10000 | Hard cap on SQLite buffer size |
| `scopeEndpointName` | `ext-dest-{id}` | Partitions buffer per destination |

### Key files
| File | Role |
|------|------|
| `src/publish/core/buffer.ts` | `MessageBufferSync` — drain loop, flush logic, enqueue |
| `src/publish/core/base-client.ts` | `BaseMqttClient` — publish timeout, `connected` flag, lifecycle events |
| `src/publish/plugins/mqtt.ts` | `ExternalMqttFlushProxy` — relays connect/isConnected to buffer |
| `src/db/models/buffer.model.ts` | `MessageBufferModel` — SQLite CRUD, `getExplorerDestinationQueue()` |

## Compression Options

Set per-subscription via `subscription.compression`:
- `null` / not set → no compression (JSON string directly)
- `'deflate'` → zlib deflate
- `'zstd'` → zstd (Rust-side when using Rust batch)
- `'msgpack'` → MessagePack (forces JS fallback path)

Global compression check: `needsGlobalCompress = bindings.some(b => b.subscription.compression !== null)`.

## Schema Drift Detection

Runs inside `publishBatch()` between anomaly and buildPayload. Accumulates messages in `driftAccumulator`, observes every `DRIFT_OBSERVE_WINDOW_MS`. After first cycle where all metrics are skipped, the anomaly feed is bypassed (`anomalyFeedSkipped = true`).

## Activity Monitor

`activityMonitor.record()` / `.recordQualitySample()` / `.recordSubscriptionOnly()` — feeds the dashboard's real-time tiles. Called per-reading in `publishBatch()` (quality) and per-binding in `collectRouteEntries()` (subscription activity).

## Performance Reference (100K+ points)

| Metric | Typical Value | Notes |
|--------|--------------|-------|
| IPC production rate | ~15 msgs/sec (~7.6K readings/sec) | From OPC UA subscriber |
| Messages per IPC frame | ~500-850 readings | Each message wraps a `.readings[]` array |
| Bounded cycle size | 20 messages (~10K readings) | `MAX_MESSAGES_PER_CYCLE` |
| JSON.stringify (messages) | 20-110ms for 10-20K readings | V8 native C++, varies with payload size |
| Rust off-thread batch | 100-260ms for 10-17K readings | flatten + chunk + enrich + serialize |
| R3 MQTT publish | ~1s for 44 chunks at 4 concurrency | 24ms avg per chunk |
| Target cycle time | <2s for 20 messages | Enough to keep up with production rate |
| IPC buffer limit | 64MB per client | Disconnect if exceeded |

## Common Failure Modes

### IPC buffer-full disconnects
**Log**: `[ipc] Client N buffer full (63.8MB), disconnecting`
**Cause**: Node.js event loop blocked → can't read socket → IPC server buffer fills to 64MB
**Check**: Phase breakdown logs for which phase is slow. Usually buildPayload or R3 MQTT.

### Snowball effect
**Log**: `remainingInBatcher` growing each cycle, cycle times increasing
**Cause**: `take()` drains all messages → cycle takes longer → more accumulate → bigger next cycle
**Fix**: Ensure `takeUpTo(MAX_MESSAGES_PER_CYCLE)` is used, not `take()`

### Wasted buildPayload stringify
**Log**: `stringifyDeferred: false` with `globalPayloadFormat: 'custom'` but subscriptions use `'tags'`
**Cause**: buildPayload stringifies in the global format, but no subscription reads it
**Fix**: buildPayload should return `jsonString: ''` when the global format differs from subscription formats

### Rust mainThreadMs much larger than stringify + offThread
**Cause**: Event loop congestion delaying promise resolution. The wall time includes waiting for the `spawn_blocking` promise to resolve, which depends on event loop availability.
**Fix**: Reduce synchronous work earlier in the cycle to free the event loop.

### Heap exhaustion from batcher backlog
**Log**: `[Backlog] Shed N oldest messages` or no log at all (OOM crash before shedding was added)
**Cause**: Production rate exceeds consumption rate → batcher accumulates indefinitely → 1.4GB+ heap at 5K+ messages
**Fix**: `MAX_BACKLOG_MESSAGES = 500` sheds oldest messages. If shedding is frequent, users should enable OPC UA deadband to reduce production rate.

### Destination offline detection gap
**Symptom**: Published points/s = 0, Buffered messages = 0 for ~30 seconds after broker dies
**Cause**: When a broker container is killed (no graceful disconnect), TCP stays open until MQTT keepalive detects the dead connection (~90s with keepalive=60). During this window, `isConnected()` returns true but publishes hang.
**Mitigation**: Publish timeout (30s) immediately marks `connected = false`, cutting the detection window from ~90s to ~30s. At typical 100K-point rates (~12 msgs/s), the batcher accumulates ~360 messages in 30s — well under the 500 backlog cap, so no data is shed.

### "Publish batch skipped: previous cycle still running"
**Log**: Appears with increasing `pendingMessages` count
**Cause**: Normal when socket is unpaused — new messages trigger flush events while a cycle is in progress. The `publishing` guard prevents overlap. Self-retrigger in `finally` picks up the backlog.
