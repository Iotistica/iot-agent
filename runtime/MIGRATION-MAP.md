# Relocation manifest

Source: supplied MODULES.zip. All original Rust implementation files are
preserved byte-for-byte except publish/src/lib.rs (two module path attributes
added). The three changed Cargo manifests only adjust relative dependencies.

| Original path | New path | Change |
|---|---|---|
| `adapters/opcua/Cargo.toml` | `crates/adapters/opcua/Cargo.toml` | Relative path update |
| `adapters/opcua/build.rs` | `crates/adapters/opcua/build.rs` | Moved unchanged |
| `adapters/opcua/package-lock.json` | `crates/adapters/opcua/package-lock.json` | Moved unchanged |
| `adapters/opcua/package.json` | `crates/adapters/opcua/package.json` | Moved unchanged |
| `adapters/opcua/src/lib.rs` | `crates/adapters/opcua/src/lib.rs` | Moved unchanged |
| `anomaly/Cargo.toml` | `crates/processing/anomaly/Cargo.toml` | Moved unchanged |
| `anomaly/build.rs` | `crates/processing/anomaly/build.rs` | Moved unchanged |
| `anomaly/package-lock.json` | `crates/processing/anomaly/package-lock.json` | Moved unchanged |
| `anomaly/package.json` | `crates/processing/anomaly/package.json` | Moved unchanged |
| `anomaly/src/alert.rs` | `crates/processing/anomaly/src/alert.rs` | Moved unchanged |
| `anomaly/src/buffer.rs` | `crates/processing/anomaly/src/buffer.rs` | Moved unchanged |
| `anomaly/src/confidence.rs` | `crates/processing/anomaly/src/confidence.rs` | Moved unchanged |
| `anomaly/src/detectors/cusum.rs` | `crates/processing/anomaly/src/detectors/cusum.rs` | Moved unchanged |
| `anomaly/src/detectors/ewma.rs` | `crates/processing/anomaly/src/detectors/ewma.rs` | Moved unchanged |
| `anomaly/src/detectors/expected_range.rs` | `crates/processing/anomaly/src/detectors/expected_range.rs` | Moved unchanged |
| `anomaly/src/detectors/iqr.rs` | `crates/processing/anomaly/src/detectors/iqr.rs` | Moved unchanged |
| `anomaly/src/detectors/mad.rs` | `crates/processing/anomaly/src/detectors/mad.rs` | Moved unchanged |
| `anomaly/src/detectors/mod.rs` | `crates/processing/anomaly/src/detectors/mod.rs` | Moved unchanged |
| `anomaly/src/detectors/rate_change.rs` | `crates/processing/anomaly/src/detectors/rate_change.rs` | Moved unchanged |
| `anomaly/src/detectors/zscore.rs` | `crates/processing/anomaly/src/detectors/zscore.rs` | Moved unchanged |
| `anomaly/src/device_state.rs` | `crates/processing/anomaly/src/device_state.rs` | Moved unchanged |
| `anomaly/src/forecaster.rs` | `crates/processing/anomaly/src/forecaster.rs` | Moved unchanged |
| `anomaly/src/fusion.rs` | `crates/processing/anomaly/src/fusion.rs` | Moved unchanged |
| `anomaly/src/lib.rs` | `crates/processing/anomaly/src/lib.rs` | Moved unchanged |
| `anomaly/src/seasonality.rs` | `crates/processing/anomaly/src/seasonality.rs` | Moved unchanged |
| `anomaly/src/storage.rs` | `crates/processing/anomaly/src/storage.rs` | Moved unchanged |
| `anomaly/src/types.rs` | `crates/processing/anomaly/src/types.rs` | Moved unchanged |
| `anomaly/src/worker.rs` | `crates/processing/anomaly/src/worker.rs` | Moved unchanged |
| `ipc/Cargo.toml` | `crates/ingestion/ipc/Cargo.toml` | Moved unchanged |
| `ipc/build.rs` | `crates/ingestion/ipc/build.rs` | Moved unchanged |
| `ipc/core/Cargo.toml` | `crates/ingestion/ipc/core/Cargo.toml` | Moved unchanged |
| `ipc/core/src/lib.rs` | `crates/ingestion/ipc/core/src/lib.rs` | Moved unchanged |
| `ipc/index.d.ts` | `crates/ingestion/ipc/index.d.ts` | Moved unchanged |
| `ipc/index.js` | `crates/ingestion/ipc/index.js` | Moved unchanged |
| `ipc/package-lock.json` | `crates/ingestion/ipc/package-lock.json` | Moved unchanged |
| `ipc/package.json` | `crates/ingestion/ipc/package.json` | Moved unchanged |
| `ipc/src/consumer.rs` | `crates/ingestion/ipc/src/consumer.rs` | Moved unchanged |
| `ipc/src/lib.rs` | `crates/ingestion/ipc/src/lib.rs` | Moved unchanged |
| `publish/Cargo.toml` | `crates/node-bridge/legacy-publish/Cargo.toml` | Relative path update |
| `publish/build.rs` | `crates/node-bridge/legacy-publish/build.rs` | Moved unchanged |
| `publish/core/Cargo.toml` | `crates/publishing/formatter/Cargo.toml` | Moved unchanged |
| `publish/core/src/formatter.rs` | `crates/publishing/formatter/src/formatter.rs` | Moved unchanged |
| `publish/core/src/lib.rs` | `crates/publishing/formatter/src/lib.rs` | Moved unchanged |
| `publish/core/src/types.rs` | `crates/publishing/formatter/src/types.rs` | Moved unchanged |
| `publish/index.d.ts` | `crates/node-bridge/legacy-publish/index.d.ts` | Moved unchanged |
| `publish/mqtt/Cargo.toml` | `crates/publishing/destinations/mqtt/Cargo.toml` | Relative path update |
| `publish/mqtt/build.rs` | `crates/publishing/destinations/mqtt/build.rs` | Moved unchanged |
| `publish/mqtt/package-lock.json` | `crates/publishing/destinations/mqtt/package-lock.json` | Moved unchanged |
| `publish/mqtt/package.json` | `crates/publishing/destinations/mqtt/package.json` | Moved unchanged |
| `publish/mqtt/src/lib.rs` | `crates/publishing/destinations/mqtt/src/lib.rs` | Moved unchanged |
| `publish/package-lock.json` | `crates/node-bridge/legacy-publish/package-lock.json` | Moved unchanged |
| `publish/package.json` | `crates/node-bridge/legacy-publish/package.json` | Moved unchanged |
| `publish/src/activity.rs` | `crates/metrics/src/activity/native.rs` | Moved unchanged |
| `publish/src/buffer.rs` | `crates/storage/src/buffer/native.rs` | Moved unchanged |
| `publish/src/formatter.rs` | `crates/node-bridge/legacy-publish/src/formatter.rs` | Moved unchanged |
| `publish/src/lib.rs` | `crates/node-bridge/legacy-publish/src/lib.rs` | Relative path update |

## Root files

- Cargo.toml: merged original seven crate members and release profile into the nine-crate scaffold.
- Cargo.lock: preserved original pinned dependency records and added nine path-only scaffold package records; validate with Cargo.

## Excluded compiled binaries

- `anomaly/anomaly.node`
- `ipc/native-ipc.node`
- `ipc/native-ipc.win32-x64-msvc.node`
- `publish/publish.node`
