# IPC Core — Shared Rust Crate

## Overview

`modules/ipc-core` is a shared Rust rlib crate that provides the cross-addon communication types. It lives in the Cargo workspace at `modules/Cargo.toml` and is depended on by both the `ipc` and `opcua` cdylib addons.

## Purpose

Enables the Rust-to-Rust data path: OPC UA subscriber sends encoded batches directly into the IPC server's crossbeam channel, bypassing the JS event loop entirely.

## Key Types (`modules/ipc-core/src/lib.rs`)

### `WriteMsg` enum
The channel message type shared between IPC server writers and data producers:
- `Data(Vec<u8>, Instant)` — single JSON frame with timestamp
- `Batch(Vec<u8>, Instant)` — binary-encoded batch with timestamp
- `Stop` — shutdown signal

### `BatchSender`
Cloneable handle wrapping a `crossbeam_channel::Sender<WriteMsg>`. Provides `send_batch(data: Vec<u8>) -> bool` which uses `try_send` (non-blocking).

## Cross-Addon Pointer Bridge

napi-rs `External<T>` can't pass types between separate cdylibs because each cdylib compiles its own copy of the rlib, producing different `TypeId` values. Instead, raw i64 pointers are used:

1. `ipc` addon: `create_batch_sender_ptr()` → boxes a `BatchSender`, returns heap pointer as i64
2. JS passes the i64 to the `opcua` addon
3. `opcua` addon: `set_ipc_sender(ptr)` → dereferences, clones the `BatchSender`
4. `ipc` addon: `release_batch_sender_ptr(ptr)` → drops the boxed sender

## Data Flow

```
opcua encode_batch() → BatchSender.send_batch(bytes)
  → crossbeam channel → ipc writer threads → decode_batch_to_json → broadcast_frame → client sockets
```

## Cargo Workspace

```toml
# modules/Cargo.toml
[workspace]
members = ["ipc-core", "ipc", "adapters/opcua", "publish"]
resolver = "2"
```

All members share `[profile.release]` (lto + strip) from the workspace root.
