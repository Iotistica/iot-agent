# OPC UA Architecture — Subscriber, IPC, and Publish Pipeline Wiring

## Overview

The OPC UA stack has three layers: a Rust-native subscriber that creates OPC UA subscriptions, a Rust IPC server that brokers data between the subscriber and Node.js, and the Node.js publish pipeline (DevicePublish) that routes data to destinations. The critical wiring between these layers happens at agent startup and after discovery/reconciliation events.

## Rust OPC UA Subscriber (`modules/opcua/src/lib.rs`)

### Library
- Uses **opcua-rs 0.12** crate (`modules/opcua/Cargo.toml`)
- NAPI binding for Node.js integration

### Subscription Flow (`do_subscribe_arc()`, ~line 448–845)

1. **Pre-validation**: Batch `Read` to filter bad NodeIds before subscribing
2. **Chunked creation**: `MonitoredItemCreateRequest` in chunks of 100 items
3. **Data change callback**: `filter_map` on `id_map` to resolve `client_handle` → original config index
4. **Binary batch encoding**: `encode_batch()` (lines 114–308), wire format v2
5. **IPC send**: Encoded batch sent to Rust IPC server

### client_handle Gotcha (opcua-rs 0.12)

**Location**: `opcua-0.12.0/src/client/session/session.rs` lines 1858–1868

The library treats `client_handle == 0` as "not set" and replaces it with an internal counter:
```rust
items_to_create.iter_mut().for_each(|i| {
    if i.requested_parameters.client_handle == 0 {
        i.requested_parameters.client_handle =
            session_state.next_monitored_item_handle();
    }
});
```

**Bug fixed**: Item at index 0 had `client_handle = 0`, replaced by library with counter value (e.g. 1000 for 1000 items). The `id_map` only had entries 0–999, so handle 1000 was never found → 999 of 1000 points observed (N-1 off-by-one).

**Fix** (line 746 and 828): Use 1-based handles:
```rust
// MonitoredItemCreateRequest
client_handle: (orig_idx + 1) as u32   // was: orig_idx as u32

// id_map population
id_map.insert((orig_idx + 1) as u32, orig_idx)   // was: id_map.insert(orig_idx as u32, orig_idx)
```

This also fixed a silent data-mapping bug where every point after index 0 was using the wrong node config (shifted by 1 position).

### Data Change Callback (lines 605–670)

Diagnostic logging added for dropped items:
```
[opcua-rust] callback: items=1000 mapped=999 dropped=1 missing_handles=[1000] id_map_size=1000
```

When `items.len() != changes.len()`, logs the missing handles that weren't found in `id_map`.

### MonitoredItem Struct (subscription.rs)

Fields: `id` (server-assigned), `client_handle` (our handle), `item_to_monitor` (`ReadValueId` with NodeId), `last_value`.
Public API: `.client_handle()`, `.id()`, `.item_to_monitor()` → `&ReadValueId`, `.last_value()`.

## IPC Server

### Rust IPC (`src/core/rust-socket-server.ts`)

- Native addon loaded from `modules/ipc/ipc.node`
- Constructor: `new NativeIpcServer(socketPath, delimiter, label, databasePath?)`
- `socketPath` comes from `endpoint_outputs.socket_path` in DB
- Backpressure threshold: 32MB memory / 24MB SQLite
- Key methods: `sendBatch(Buffer)`, `getClientCount()`, `getQueuedBytes()`, `getStats()`
- Start log: `[ipc] Rust IPC server started at {socketPath}`

### IPC Server Creation (`src/plugins/index.ts:535`)

```typescript
private async createSocketServer(protocol: string): Promise<ISocketServer> {
    const dbOutput = await EndpointOutputModel.getOutput(protocol);
    // reads socket_path from endpoint_outputs table
    const outputConfig = { socketPath: dbOutput.socket_path, ... };
    const socket = process.env.IPC_ENGINE === "rust"
        ? new RustSocketServer(outputConfig, ...)
        : new SocketServer(outputConfig, ...);
    await socket.start();
    this.socketServers.set(protocol, socket);
}
```

### Socket Address Source

Both IPC server and publish client read from the **same** DB table:
- **Server side**: `EndpointOutputModel.getOutput(protocol)` → `socket_path`
- **Client side**: `initDevicePublish()` → `DeviceOutputModel.getAll()` → `output.socket_path` → `DeviceConfig.addr`

The addresses always match since they come from the same column.

## SocketConnection — Publish Client (`src/publish/core/socket.ts`)

Manages the Unix domain socket lifecycle for one endpoint. Connects to the IPC server.

### Connection Flow
1. `net.createConnection(config.addr)` → Unix socket connect
2. On connect: sends `{subscribe: [protocol]}` JSON + newline
3. Waits for ACK line (`{ok: true}`)
4. Emits `'connected'` → PublishManager starts receiving data

### Reconnect Backoff
- Fast retries: 500ms → 1s → 2s → 4s → 8s (5 attempts)
- Slow retries: `addrPollSec * 1000` (default 30s) after 5 fast attempts
- ENOENT = socket file doesn't exist yet (adapter not started) — normal transient state

### Diagnostic Logging (added for clients=0 investigation)
- `[IPC-connect] connecting to {addr} (attempt=N, endpoint=name)` — every connect attempt
- `[IPC-connect] socket connected to {addr}` — successful connection
- `[IPC-connect] sending subscription: {message}` — subscription message
- `[IPC-connect] Socket not ready (code=ENOENT)` — adapter hasn't created socket yet
- `[IPC-connect] Socket error code=X` — other errors (warn level)
- `[IPC-connect] scheduling reconnect in Xms (attempt=N)` — reconnect scheduling

## DevicePublish Initialization (`src/init/features.ts`)

### Config Assembly (`initDevicePublish()`, line ~290)

```typescript
const deviceOutputs = await DeviceOutputModel.getAll();      // endpoint_outputs table
const allDevices = await EndpointModel.getAll();              // endpoints table
const enabledDevices = new Set(
    validDevices.filter(s => s.enabled).map(s => s.protocol)
);

const devices = deviceOutputs
    .filter(output => enabledDevices.has(output.protocol))
    .map(output => ({
        name: `${output.protocol}-pipe`,
        protocol: output.protocol,
        addr: output.socket_path,          // ← IPC address from DB
        eomDelimiter: output.delimiter,
        bufferCapacity: output.buffer_capacity,
        ...
    }));

this.features.devicePublish = new DevicePublish({ endpoints: devices }, ...);
await this.features.devicePublish.start();
```

### Early Return Conditions
1. `deviceOutputs.length === 0` — no output configs in DB (missing migration)
2. `enabledDevices.size === 0` — no enabled endpoints in DB
3. `devices.length === 0` — no output configs match any enabled protocol

If any early return fires, `devicePublish` stays `undefined` → `reloadAllBindings()` becomes a no-op.

### Diagnostic Logging (added for clients=0 investigation)
- `[initDevicePublish] called` — every invocation, with caller stack trace
- `[initDevicePublish] No enabled devices found — returning early` — when no enabled endpoints
- `[initDevicePublish] No pipes to read from` — when no output/protocol match
- `[initDevicePublish] Device Publish Feature initialized successfully` — with pipe addrs

## Startup Sequence (`src/init/features.ts`)

```typescript
async initDeviceFeatures() {
    // 1. Run adapters + publish pipeline in PARALLEL
    await Promise.all([
        this.adapterInitializer.initProtocolAdapters(),   // creates IPC servers
        this.initDevicePublish(),                          // creates SocketConnections
    ]);

    // 2. Set up event listeners AFTER both complete
    this.adapterInitializer.setupEndpointAutoReloadListener();
}
```

The SocketConnection retries on ENOENT, so it connects once the adapter creates its socket file.

**Race risk**: If discovery completes during `initProtocolAdapters()` before `setupEndpointAutoReloadListener()` is called, the `discovery-complete` event is missed. The listeners are only attached in step 2.

## Event-Driven Reload (`src/init/adapters.ts`)

### Events Listened (set up in `setupEndpointAutoReloadListener()`)

| Event | Source | Action |
|-------|--------|--------|
| `pre-discovery` | discoveryService | Suppress leak detection only |
| `discovery-complete` | discoveryService | `scheduleReload()` → full reload if `savedCount > 0` |
| `batch-points-updated` | discoveryService | `scheduleReload()` → reload adapter group + DevicePublish |
| `reconciliation-complete` | stateReconciler | `scheduleReload()` → scoped or full reload if `hasEndpointChanges` |

All reload-triggering events go through `scheduleReload()` which serializes them via promise chaining (`this.reloadQueue = this.reloadQueue.then(() => fn())`). This prevents concurrent reloads.

### Full Reload (`_fullReload()`)
```
1. Stop existing AdapterManager
2. onAdaptersStopping() → stop DevicePublish
3. initProtocolAdapters() → create new AdapterManager, start adapters, create IPC sockets
4. onAdaptersReady() → initDevicePublish() → create new DevicePublish, connect SocketConnections
```

### Callback Wiring
```typescript
new AdapterInitializer(
    context,
    () => this.initDevicePublish(),          // onAdaptersReady
    async () => {                             // onAdaptersStopping
        if (this.features.devicePublish) {
            await this.features.devicePublish.stop();
            this.features.devicePublish = undefined;
        }
    },
    () => this.cloudSync
);
```

## Subscription/Destination API → Publish Pipeline

When a subscription or destination is created/updated via the admin API (`src/api/actions.ts`):

```typescript
// createPublishSubscription, createPublishDestination, etc.
devicePublish?.reloadAllBindings()
```

**Critical**: `reloadAllBindings()` only reloads bindings on **existing** device managers. It does NOT create new device managers for new endpoints. If `devicePublish` is `undefined` (never initialized because no endpoints existed at boot), the call is a silent no-op.

Diagnostic warning added:
```
[publish-subscription] devicePublish is not initialized — bindings will not reload until agent restart
```

## Fixed: IPC clients=0 on Fresh Container

### Symptom
On a fresh container setup, 1000 OPC UA points are discovered and monitored. The IPC server shows data queued but `clients=0` — the SocketConnection never connects. Data only flows after agent restart.

### Root Cause — Race Between discovery-complete and reconciliation-complete

Both events fire within ~150ms on fresh container setup. `discovery-complete` called `_fullReload()` directly (`await this._fullReload()`), while `reconciliation-complete` went through `scheduleReload()`. Since they weren't serialized, both ran concurrently — creating duplicate subscribers and oscillating DevicePublish instances that never stabilized.

### Fixes Applied

1. **Serialized all reloads** (`src/init/adapters.ts`): Changed `discovery-complete` from `await this._fullReload()` to `this.scheduleReload('discovery-complete', () => this._fullReload())`. All reload-triggering events now go through the same `scheduleReload()` queue.

2. **Made ENOENT visible** (`src/publish/core/socket.ts`): Changed socket ENOENT log from DEBUG to INFO so connection failures during the race are visible in logs.

3. **Simplified over-engineered reload machinery** (`src/init/adapters.ts`):
   - Removed `pre-discovery` DevicePublish stop (kept only `suppressLeakDetection()` — DevicePublish connects to IPC/MQTT, not OPC UA, so no connection slot competition)
   - Removed `endpoint-enabled` handler's individual stop/start cycle (redundant — `discovery-complete` fires right after and does full reload)
   - Removed `pendingDevicePublishRestart` flag and all its handoff logic

## AdapterManager — OPC UA Adapter Lifecycle (`src/plugins/index.ts`)

### Adapter Start
```
createSocketServer(protocol) → IPC server started
createSubscriber(protocol) → OPC UA subscriber created
subscriber.setIpcServer(socket) → wires subscriber to IPC server
```

The subscriber's data change callback encodes batches and sends them through the IPC server. The IPC server broadcasts to connected SocketConnections.

### Discovery Integration
The adapter starts and connects to the OPC UA server. Discovery may run:
- Automatically on first connection
- Triggered by scheduled discovery rules
- Triggered by admin UI

Discovery emits events that trigger DevicePublish reload (see Event-Driven Reload above).

## Database Tables

### `endpoint_outputs` — IPC Configuration per Protocol

| Column | Purpose |
|--------|---------|
| `protocol` | modbus, opcua, can, snmp |
| `socket_path` | Unix socket path for IPC server AND SocketConnection |
| `data_format` | json or csv |
| `delimiter` | Message delimiter (usually `\n`) |
| `buffer_capacity` | IPC buffer size (opcua: 8MB, modbus: 128KB) |
| `drift_options` | Schema drift detection config (JSON) |

Seeded by migration `20261122010000_seed_missing_data.ts`.
OPC UA buffer bumped to 8MB by migration `20261123010000_bump_opcua_buffer.ts`.

### `endpoints` — Source Configuration

| Column | Purpose |
|--------|---------|
| `uuid` | Canonical identifier |
| `name` | Display name |
| `protocol` | opcua, modbus, etc. |
| `connection` | JSON with endpoint URL, security, auth |
| `poll_interval` | Sampling interval (ms) |
| `enabled` | Whether adapter should connect |
| `data_points` | Configured monitored items |

## Wire Format v2 (Binary Batch Encoding)

Encoded by Rust subscriber (`encode_batch()`, lib.rs lines 114–308):

```
[1 byte: version = 2]
[4 bytes LE: point_count]
[2 bytes LE + N bytes: batch_timestamp (ISO 8601)]
Per point:
  [2 bytes LE + N bytes: endpoint_uuid]
  [2 bytes LE + N bytes: protocol]
  [2 bytes LE + N bytes: address_key]
  [4 bytes LE: bitmask for optional fields]
  [2 bytes LE + N bytes: timestamp]
  [2 bytes LE + N bytes: device_name]
  [conditional fields based on bitmask...]
  [1 byte: value type (0=null, 1=f64, 2=true, 3=false, 4=string)]
  [value data]
  [1 byte: quality (0=GOOD, 1=BAD, 2=UNCERTAIN)]
```

Decoded by IPC server (`modules/ipc/src/lib.rs`, `decode_batch_to_json()`) into JSON before broadcasting to Node.js clients.

## DeviceConfig Schema (`src/publish/core/types.ts`)

```typescript
DeviceConfigSchema = z.object({
    name: z.string().optional(),
    protocol: z.string().optional(),
    enabled: z.boolean().optional().default(true),
    addr: z.string(),                              // IPC socket path
    addrPollSec: z.number().optional().default(10), // slow reconnect interval
    publishInterval: z.number().optional().default(30000),
    bufferTimeMs: z.number().optional().default(0),
    bufferSize: z.number().optional().default(0),
    bufferCapacity: z.number().optional().default(1024 * 1024),
    eomDelimiter: z.string(),
    mqttTopic: z.string(),
    mqttHeartbeatTopic: z.string().optional(),
    heartbeatTimeSec: z.number().optional().default(300),
    driftOptions: DriftOptionsSchema,
});
```

## Buffer Flush Fix (loadBindings in manager.ts)

When a destination's config changes at runtime, `loadBindings()` builds a new plugin but `ensureDestinationBuffer()` early-returns because a buffer already exists. The old buffer holds a dead plugin reference → `isConnected()` permanently false → buffered messages stuck.

**Fix** (in `loadBindings()` else branch, ~line 3071):
```typescript
const oldBuf = this.bufferByDestinationId.get(subscription.publish_destination_id);
if (oldBuf) { oldBuf.stop(); this.bufferByDestinationId.delete(subscription.publish_destination_id); }
this.ensureDestinationBuffer(subscription.publish_destination_id, plugin, destination.type);
```
