# IoTistica runtime — populated workspace (structural migration)

Extract this `runtime/` directory at the root of the agent repository. It is a
replacement for the **empty scaffold**, not for the existing production
application. Keep the original `modules/` and `src/` until parity is verified.
The supplied archive contained native Rust source, not the full build/deployment
repository. No changes were made to the original archive, Node.js code, Docker
builds, database schemas, or publishing behavior.

## Layout

The nine planned architecture crates remain, with the seven original Rust
packages relocated as nested workspace members:

| Area | Existing implementation / location |
|---|---|
| core | Shared contracts scaffold (not yet implemented) |
| adapters | `crates/adapters/opcua` (opcua-subscriber); other protocols pending |
| ingestion | `crates/ingestion/ipc` (ipc), `ipc/core` (ipc-core) |
| processing | `crates/processing/anomaly` (anomaly); other processing pending |
| publishing | `crates/publishing/formatter` (publish-core), `destinations/mqtt` (mqtt-publish) |
| storage | `crates/storage/src/buffer/native.rs` (original SQLite buffer) |
| metrics | `crates/metrics/src/activity/native.rs` (original activity monitor) |
| engine | Runtime composition-root scaffold |
| node-bridge | Unified bridge scaffold; `legacy-publish` (original publish addon) |

The original package names, manifests, N-API build files, npm metadata,
JavaScript bindings, and existing Rust code have been carried over. Existing
crate versions and lockfile registry versions are preserved. The native
`publish` addon temporarily includes the relocated storage and metrics source
through explicit Rust module paths. This is intentional: changing their crate
ownership or N-API exports now would be a functional refactor, not a safe move.

The new engine does not yet call these native packages; existing addons remain
separate cdylib targets. Group-level scaffold modules are documented seams, not
production implementations. Remaining protocol adapters and publishers are
still placeholders. No .node binaries are included; rebuild for the target OS.

## Verify on the development machine

From the repository root:

```sh
cd runtime
cargo metadata --locked --no-deps
cargo check --workspace --locked
cargo test -p ipc-core -p publish-core --locked
cargo test -p iotistica-runtime-engine --locked
```

The merged lockfile includes the original package entries and pins, plus entries
for the nine scaffold packages. Cargo must validate it; if it reports a lockfile
update is necessary, run `cargo metadata --format-version 1` and review the diff
before proceeding. Rust/Cargo was not available in the migration environment, so
no actual compilation or addon load testing was performed.

## Build the existing native addons

```sh
node scripts/build-legacy-addons.cjs
```

This compiles the five existing addons (IPC, OPC UA, publish, MQTT, anomaly)
and stages their .node files in the relocated package directories. The script
uses native-host Cargo and the original release profile; target-specific Docker
or cross builds must retain their existing toolchain settings.

After backing up your existing addon binaries, optionally stage into the
original `modules/` binary paths for the current Node.js application:

```sh
node scripts/build-legacy-addons.cjs --legacy-layout
```

This opt-in command replaces the existing addon binaries with the newly built
ones. It does not delete original sources. Review all loader paths and Docker
COPY/build commands before switching your production build to runtime/.
The generated IPC package loader in the source archive has platform-specific
filename expectations; the staging script uses the direct addon filenames used
by the previously reviewed TypeScript wrappers, not a new npm distribution.

## Build the future single bridge (status scaffold only)

```sh
cargo build -p iotistica-runtime-node-bridge --locked
node scripts/stage-addon.cjs
node -e "console.log(require('./crates/node-bridge/index.cjs').getStatus())"
```

Expected status: `scaffold`. This is not yet an integrated runtime.

## Next milestone

1. Compile and run the existing addon tests from the new paths; compare
   functional output with the original modules.
2. Extract N-API-independent native IPC consumer and MQTT interfaces without
   changing the existing exports.
3. Connect one test source to the native pipeline via a bounded Rust channel.
4. Move routing, buffering and activity tracking into runtime ownership, with
   destination-specific acknowledgements and parity tests.
5. Migrate remaining publishers and acquisition adapters incrementally, then
   consolidate legacy addon exports and remove modules/ only after validation.

See MIGRATION-MAP.md for each original source file and its new location.
