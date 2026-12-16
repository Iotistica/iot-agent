# Effort Estimation: Rename endpoint tables → source terminology

## Context

The agent codebase uses legacy "endpoint" naming from the initial development cycle. The admin UI already presents these as "Sources" to users. The goal is to align the DB schema and code with the semantics used across the app:

- `endpoints` → `sources`
- `endpoint_data_points` → `source_points`
- `endpoint_outputs` → `source_config`

This is an effort evaluation, not an implementation plan. The scope covers what needs to change, the risk areas, and a phased approach.

---

## Impact Summary

| Category | Files | Occurrences |
|----------|-------|-------------|
| Backend TS (`src/`) | ~126 | ~2,300 |
| Tests (`test/`) | ~54 | ~925 |
| Frontend Vue + TS (`admin/src/`) | ~29 | ~264 |
| Rust modules (`modules/`) | ~11 | ~100 |
| CLI (`cli/`) | ~5 | ~48 |
| Docs (`docs/`) | ~4 | ~14 |
| **iot-agent total** | **~230** | **~3,650** |

### Cross-system (outside iot-agent)

| System | Impact | Risk |
|--------|--------|------|
| **Cloud platform (iotistica)** | ~30 files — `config.endpoints` state sync key, `endpoints_health` report, Postgres `endpoints` table, `endpoint_uuid` in device service | **HIGH** — requires coordinated deploy |
| **MQTT topic structure** | Topic `i/{tenant}/a/{agent}/endpoints/{protocol}` in agent, cloud MQTT manager, ingestion | **HIGH** — breaking change, needs versioned migration or dual-subscription |
| **Ingestion service** | ~5 files — `endpoint_uuid` in readings normalizer/inserter | **MEDIUM** — must deploy with cloud |
| **iot-website docs** | ~20 files — `endpoints.mdx` page, references throughout | **LOW** — docs update, no runtime risk |
| **iot-models** | ~7 files — FMU endpoint routing | **LOW** — minimal references |

---

## What Changes — By Layer

### Layer 1: SQLite Schema (agent-local, migration-based)

**3 tables to rename:**

| Old | New | Columns | Indexes | FKs pointing to it |
|-----|-----|---------|---------|---------------------|
| `endpoints` | `sources` | 15 | 6 + 1 trigger | 5 tables (`devices`, `endpoint_data_points`, `subscription_source_members`, `device_resolution_keys`, `device_resolution_points`) |
| `endpoint_data_points` | `source_points` | FK to `endpoints(id)` | — | none |
| `endpoint_outputs` | `source_config` | keyed by `protocol` | — | none (standalone) |

**13 tables with `endpoint_id`, `endpoint_uuid`, or `endpoint_name` columns** that need column renames → `source_id`, `source_uuid`, `source_name`:
- `devices` (`endpoint_id`)
- `subscription_source_members` (`endpoint_id`)
- `device_resolution_keys` (`endpoint_id`)
- `device_resolution_points` (`endpoint_id`)
- `point_identity` (`endpoint_uuid`)
- `point_identity_address` (`endpoint_uuid`)
- `point_identity_alias` (`endpoint_uuid`)
- `asset_point_bindings` (`endpoint_uuid`)
- `message_buffer` (`endpoint_name`)
- `message_schema_drift_log` (`endpoint_name`)
- `point_name_mappings` (`endpoint_name`)
- `schema_drift_rules` (`endpoint_name`, `endpoint_pattern`)

**Approach**: Single migration that uses `ALTER TABLE ... RENAME TO` for the 3 table renames, then `ALTER TABLE ... RENAME COLUMN` for each column (SQLite supports both since 3.25.0, which node ships). Recreate indexes/triggers under new names. No data copy needed.

### Layer 2: Backend Models & Types

**3 model files to rename + rewrite:**
- `endpoint.model.ts` → `source.model.ts` — `EndpointModel` (23 methods) → `SourceModel`, `interface Endpoint` → `interface Source`
- `endpoint-data-points.model.ts` → `source-points.model.ts` — `EndpointDataPointModel` → `SourcePointModel`
- `endpoint-outputs.model.ts` → `source-config.model.ts` — `EndpointOutputModel` → `SourceConfigModel`

**Heaviest backend files** (by endpoint reference count):
1. `src/publish/core/manager.ts` — ~80 (`endpointName` throughout)
2. `src/core/config.ts` — ~70 (`endpoints`, `EndpointModel`, `endpointUuid`)
3. `src/plugins/index.ts` — ~65 (`endpoints`, `EndpointModel`, `endpointUuid`, `endpointName`)
4. `src/api/actions.ts` — ~50 (`endpoints`, `EndpointModel`, `endpointName`)
5. `src/points/point-identity-catalog.ts` — ~40 (`endpoint_uuid`, `endpointUuid`)
6. `src/db/sql/template.sqlite.sql` — ~40 (table definitions, indexes, triggers)
7. `src/analytics/schema-drift/detector.ts` — ~30 (`endpointName`)

**Also**: `DuplicateEndpointConnectionError` → `DuplicateSourceConnectionError` (11 refs in 6 files)

### Layer 3: API Routes

**9 routes** under `/v1/endpoints` → `/v1/sources`:

| Current | New |
|---------|-----|
| `GET /v1/endpoints` | `GET /v1/sources` |
| `POST /v1/endpoints` | `POST /v1/sources` |
| `PATCH /v1/endpoints/:uuid` | `PATCH /v1/sources/:uuid` |
| `PUT /v1/endpoints/:uuid` | `PUT /v1/sources/:uuid` |
| `DELETE /v1/endpoints/:uuid` | `DELETE /v1/sources/:uuid` |
| `DELETE /v1/endpoints` | `DELETE /v1/sources` |
| `POST /v1/endpoints/test` | `POST /v1/sources/test` |
| `GET /v1/endpoints/configured-points` | `GET /v1/sources/configured-points` |
| `GET /v1/endpoints/:uuid/points` | `GET /v1/sources/:uuid/points` |

**Response body shapes** (`r.data.endpoint`, `r.data.endpoints`) also change.

**Decision needed**: Support old routes as aliases during transition? Or hard cut?

### Layer 4: Frontend

**Type definitions** in `admin/src/types/index.ts`:
- `Endpoint` → `Source` (interface, ~82 lines)
- `EndpointProtocol` → `SourceProtocol`
- `EndpointCommunicationQuality` → `SourceCommunicationQuality`
- `EndpointHealth` → `SourceHealth`
- `EndpointCreateData` → `SourceCreateData`
- `EndpointUpdateData` → `SourceUpdateData`

**API client** `admin/src/api/sources.ts` — already named `sources.ts`, uses `sourcesApi`. Internally references `/v1/endpoints` and imports `Endpoint*` types (11 refs to update).

**9 Vue components** import `Endpoint` types. **5 views** use endpoint terminology. **~264 total occurrences** across 29 frontend files.

**Fields in API response types** (`endpointName`, `endpointUuid`, `sourceEndpointUuid`) appear in:
- `admin/src/api/pipeline.ts` — activity types
- `admin/src/api/anomaly.ts` — anomaly point types
- `admin/src/api/point-catalog.ts` — catalog entry types
- `admin/src/utils/data-explorer-point-key.ts` — point key builder

### Layer 5: Rust Modules

**~100 occurrences across ~11 files** in `modules/`:
- `modules/publish/src/activity.rs` — `source_endpoint_uuid` struct field (7 refs)
- `modules/publish/mqtt/src/lib.rs` — `endpoint_name` in IPC wire format (~25 refs)
- Other publish modules — struct fields and serialization

This crosses the **IPC FFI boundary** — the Rust cdylib and JS side must agree on field names in the wire format.

### Layer 6: MQTT Topics (HIGHEST RISK)

Topic pattern: `i/{tenantId}/a/{agentId}/endpoints/{protocol}`

Referenced in:
- `src/mqtt/topics.ts`
- `admin/src/utils/mqtt.ts`
- `iotistica/api/src/mqtt/manager.ts`
- Ingestion subscriber

**This is a breaking change** for any deployed agents communicating with the cloud. Options:
1. Version the topic (publish to both old and new during transition)
2. Keep old topic as-is (decouple topic naming from code naming)
3. Coordinate a fleet-wide cutover

### Layer 7: Cloud State Sync (HIGHEST RISK)

The agent syncs configuration via `config.endpoints` JSON key:
- `src/sync/state-poller.ts` reads `newTargetState.config.endpoints`
- `src/sync/state-reporter.ts` reports `endpoints_health`
- `iotistica/api/src/services/agent/state.ts` reads both
- `iotistica/api/src/services/agent/devices.ts` — 60+ occurrences

Cloud Postgres has its own `endpoints` table mirroring agent state.

**Both sides must handle old and new field names** during the transition window when agents of different versions are running.

---

## Effort Estimate

### Phase A: Agent-local rename (safe, no cross-system risk)

| Work item | Effort |
|-----------|--------|
| SQLite migration (table + column renames) | 1 day |
| Model files rename + rewrite (3 files) | 1 day |
| Core backend (config, plugins, state, actions — ~6 heavy files) | 2 days |
| API routes + response shapes | 0.5 day |
| Point identity + discovery + publish pipeline | 1.5 days |
| Frontend types + API client + components + views (~29 files) | 1.5 days |
| Rust modules IPC wire format | 1 day |
| Test files (~54 files, ~925 occurrences) | 2 days |
| CLI commands | 0.5 day |
| `template.sqlite.sql` schema + docker-entrypoint.sh | 0.5 day |
| **Phase A subtotal** | **~11 days** |

### Phase B: Cross-system coordination (high risk, needs planning)

| Work item | Effort |
|-----------|--------|
| Cloud state sync — dual-key support (iotistica) | 2 days |
| Cloud Postgres migration (`endpoints` → `sources`) | 1 day |
| MQTT topic migration (dual-publish or alias) | 2 days |
| Ingestion pipeline updates | 0.5 day |
| Documentation updates (iot-website) | 1 day |
| iot-models updates | 0.5 day |
| Integration testing across systems | 2 days |
| **Phase B subtotal** | **~9 days** |

### Total: ~20 days of focused work

This is a **large mechanical rename** with moderate risk from the cross-system boundaries. The agent-local portion (Phase A) is safe to do first — it's a find-and-replace across well-understood code. The cross-system portion (Phase B) requires coordinated deploys and a transition strategy for MQTT topics and state sync keys.

---

## Recommended Approach

**Phase A first, Phase B deferred.** Do the agent-local rename in one focused push. Use backward-compatible API route aliases (`/v1/endpoints` → redirect to `/v1/sources`) only if external consumers hit the agent API directly. The cloud sync and MQTT topic rename can happen later with a versioned protocol approach.

### Within Phase A, the order matters:

1. **Migration** — rename tables + columns in SQLite
2. **Models** — rename files and classes, update all SQL queries
3. **Core backend** — update config, plugins, state management
4. **API + frontend** — routes, types, components
5. **Rust + IPC** — wire format field names
6. **Tests** — update all test files last (they just follow the source)

### What NOT to rename

- `apiEndpoint` / `cloudApiEndpoint` in settings — these mean "HTTP API URL", not data sources
- `endpointPattern` in schema drift rules — debatable, could become `sourcePattern` but it's a low-value change
- Anything in `node_modules`, `package-lock.json`, `.graphify/` cache

---

## Verification

After Phase A:
1. `grep -ri "endpoint" src/ admin/src/ modules/ cli/ --include="*.ts" --include="*.vue" --include="*.rs"` should return only the intentional exceptions listed above
2. Run the full test suite — all 54 test files must pass
3. Fresh DB creation from `template.sqlite.sql` creates tables with new names
4. Existing DBs get renamed via migration (test with a populated dev DB)
5. Admin UI Sources page loads, creates, edits, deletes sources
6. TypeScript compiles cleanly (`npm run build` in both `src/` and `admin/`)
7. Rust modules build (`cargo build` in `modules/`)
