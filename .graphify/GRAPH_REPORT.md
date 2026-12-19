# Graph Report - iot-agent  (2026-12-19)

## Corpus Check
- 950 files · ~832,810 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 18 file(s) not represented in the graph (top: (none) 12, .tmp-shm 2, .tmp-wal 2)

## Summary
- 12915 nodes · 28796 edges · 495 communities (360 shown, 135 thin omitted)
- Extraction: 93% EXTRACTED · 7% INFERRED · 0% AMBIGUOUS · INFERRED: 2071 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `64e5ace6`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- QuarantineStore
- IPublishClient
- actions.ts
- PublishManager
- AnomalyView.vue
- AppLayout.vue
- ContainersView.vue
- AssetsView.vue
- SettingsView.vue
- types/index.ts
- publish/src/buffer.rs
- DeviceDrawer.vue
- ActivityMonitorBridge
- ModbusClient
- plugins/index.ts
- BACnetDiscovery
- NativeMqttPublishEngine
- core/index.ts
- volume-manager.ts
- DataExplorer.vue
- .warnSync
- opcua/adapter.ts
- DestinationsView.vue
- .collectRouteEntries
- EndpointModel
- SchemaDriftDetector
- consumer.rs
- features.ts
- modules/anomaly/src/detectors/cusum.rs
- plugins/index.ts
- DiscoveryDrawer.vue
- detectors.ts
- publishing/src/tests.rs
- DriftRuleDrawer.vue
- .infoSync
- PointPickerModal.vue
- EnergyTab.vue
- SubscriptionDrawer.vue
- fixtures.ts
- BACnetAdapter
- CloudLogBackend
- OPCUAAdapter
- CloudMqttClient
- UsersView.vue
- anomaly/service.ts
- Agent
- MaintenanceTab.vue
- AlertsView.vue
- licensing/service.ts
- lib/errors.ts
- SourcesView.vue
- package.json
- CreateViewDrawer.vue
- MqttAdapter
- SubscriptionsView.vue
- ContainerManager
- models/index.ts
- container-manager.ts
- capture.unit.spec.ts
- registry.rs
- DashboardView.vue
- MqttBrokerView.vue
- DockerDriver
- steps
- worker.rs
- DevicePublish
- quality/index.ts
- containers/types.ts
- PrivateEvidenceRegistry
- iotctl.ts
- publish/src/formatter.rs
- timescaledb.ts
- getDatabase
- AnomalyEngine
- base-http-client.unit.spec.ts
- memory.ts
- configured-point-resolver.ts
- system/metrics.ts
- DestinationError
- index.js
- data-explorer-point-key.ts
- MarketplaceCatalog.vue
- opcua/src/lib.rs
- src/core.ts
- core/src/formatter.rs
- batch_router.rs
- OfflineQueue
- AnomalyDetectionService
- anomaly/types.ts
- AgentLogger
- CaptureTab.vue
- mqtt/src/lib.rs
- backup.ts
- device-candidates.ts
- shared/types.ts
- ipc/src/lib.rs
- point-identity-catalog.ts
- BackupsView.vue
- CloudSync
- lifecycle/mod.rs
- asset-identification.ts
- PointsTable.vue
- BaseOrchestratorDriver
- engine/src/tests.rs
- cli/package.json
- RustSocketServer
- with
- CustomUnitAliasesModel
- node-bridge/src/lib.rs
- BaseProtocolAdapter
- JobsFeature
- units/index.ts
- ipc/consumer.rs
- scripts
- FetchHttpClient
- What Changes — By Layer
- StateManager
- formatter/src/formatter.rs
- commands/service.ts
- NetworkView.vue
- IOrchestratorDriver
- .executeRule
- BaseFeature
- OPCUABrowser.vue
- .discover
- steps
- capture.ts
- OpcUaReader
- forecaster.ts
- MqttUsersTab.vue
- CaptureEngine
- pipeline.service.ts
- core/config.ts
- help.ts
- compilerOptions
- with
- dependencies
- SourceConnectionFields.vue
- jobs/types.ts
- AlertBus
- ConfigManager
- BaseMqttClient
- normalization-health-tracker.ts
- compilerOptions
- useSystemStats.ts
- compilerOptions
- agent
- steps
- ActivityMonitor
- OPC UA Architecture — Subscriber, IPC, and Publish Pipeline Wiring
- DecodedPacket
- AgentFirewall
- destinations/mqtt/src/lib.rs
- admin/package.json
- canonical-address.ts
- buildCommands
- build-agent-ci.yml
- collection-utils.ts
- AnomalyFeed
- ref_node_sqlite
- BrokerMonitorService
- Publish Pipeline Architecture
- containers.ts
- activity.rs
- downloadCsv
- recommendation-publish-settings.model.ts
- destinations/mqtt/mod.rs
- Phase 2 design: durable source-scoped point identity
- MessageViewer.vue
- WireGuardManager
- Iotistic Agent
- admin/src/api/network.ts
- commands/db.ts
- steps
- package-cli
- NativeBufferStoreInstance
- AnomalyRuleTemplateModel
- energy-recommendation.model.ts
- MaintenanceRecommendationModel
- forecaster.rs
- MessageBufferSync
- anomaly/buffer.ts
- decoders/index.ts
- setup_remote_access.sh
- batch_decoder.rs
- AppMarketplaceModel
- processing/anomaly/src/worker.rs
- app.ts
- install.sh
- DeviceDrawer.vue
- schema-drift-rule.model.ts
- ActivityEvent
- modules/anomaly/src/fusion.rs
- pipeline/mod.rs
- handleServiceMenu
- overrides
- src/api/network.ts
- server.rs
- docker
- steps
- CircularBuffer
- capture.ts
- jobs/monitor.ts
- bindgen_prelude
- noop/mod.rs
- load
- Iotistica Agent
- AlertManager
- crates/adapters/opcua/src/lib.rs
- 🔐 MQTTS/TLS Setup
- buffer/mod.rs
- MqttBrokerClient
- graphify.yml
- PointNameCatalog
- doAction
- activity/mod.rs
- schema-drift.ts
- package
- EnergyRuleModel
- drift-labels.ts
- MaintenanceRuleModel
- version
- socket.ts
- BacnetPropertyId
- connectLogs
- publish.ts
- build
- docker
- jobs
- asset-preview.ts
- IngestionBatch
- JobStatus
- connectWs
- modules/anomaly/src/detectors/mod.rs
- @playwright/test
- api/mqtt.ts
- resolveState
- 🔍 Protocol Discovery
- version
- EngineInner
- NativeIpcServer
- OPC-UA Adapter
- Modbus TCP/RTU Adapter
- Iotistic Agent: Feature Overview
- ref_node_assert
- cleanup.sh
- smoke.sh
- DiscoveredDevice
- upload-azure
- test-provisioning-skip.sh
- opcua/package.json
- SKILL.md
- bacnet/discovery.ts
- .record_impl
- point-identity-catalog.ts
- src/api/ml-datasets.ts
- processing/anomaly/src/detectors/mod.rs
- 🔀 IPC Pub/Sub Routing
- jobs
- ipc/package.json
- Iotistica Agent — Troubleshooting
- update.sh
- .record_history
- processing/anomaly/src/forecaster.rs
- publish/package.json
- ActivityMonitor
- external-modules.d.ts
- uninstall.sh
- cli-install.sh
- docker-entrypoint.sh
- DevicesPanel.vue
- no_detection
- enable_ssl.sh
- analytics/anomaly/device-state.ts
- ingestion/ipc/src/consumer.rs
- test-install-with-vpn.sh
- test-wireguard-client.sh
- Main Functions
- 🔄 Cloud Sync Reliability
- MessageBufferModel
- Unified Event System
- verify_ci
- mqtt/package.json
- IoTistic CPU profiling — Raspberry Pi to Windows
- NativeBufferStore
- ewma.rs
- state-snapshot-unification.test.ts
- NativeIpcServer
- AdapterInitializer
- commands/license.ts
- PluginPublishAdapter
- GitHub Actions → Raspberry Pi deployment
- PULL_REQUEST_TEMPLATE.md
- env
- arc
- UnitConversionRulesModel
- confidence-policy.ts
- src/api/events.ts
- marketplace-categories.model.ts
- MetadataModel
- TerminalView.vue
- device_state.rs
- cgroups.sh
- services
- Security Policy
- PointDetailsDrawer.vue
- src/api/anomaly.ts
- ActivityMonitorCore
- update-runner.sh
- core/manager.ts
- modules/anomaly/src/detectors/mad.rs
- points/catalog.ts
- OpcuaPerfMonitor
- IPC Core — Shared Rust Crate
- DecodedPacket
- publish-destinations.model.ts
- opcua/adapter.ts
- normalizeSourceSystem
- NativeAnomalyEngine
- CredentialManager
- write_reading_json
- Connection
- MqttUserModel
- CircularBuffer
- validation.ts
- publish/index.d.ts
- device.model.ts
- modules/anomaly/src/detectors/expected_range.rs
- processing/anomaly/src/detectors/cusum.rs
- PrivateShadowObserver
- opcua-decoder.unit.spec.ts
- EngineInner
- DeviceMetrics
- devDependencies
- Transport Switch Buffering Review
- jobs/types.ts
- configured-points.ts
- instant
- watchdog.ts
- VolumeImpl
- anomaly/package.json
- disk.rs
- credentials.ts
- processing/anomaly/src/types.rs
- schema-drift-rule-template.model.ts
- modules/anomaly/src/types.rs
- framing.rs
- processing/anomaly/src/detectors/ewma.rs
- points/index.ts
- seasonality.rs
- apiRequest
- Inner
- points/catalog.ts
- AnomalyEngine
- TopicTree.vue
- compilerOptions
- scripts
- insert_record
- shared/http-client.ts
- test-napi-consumer.cjs
- processing/anomaly/src/device_state.rs
- write_reading_json
- modules/anomaly/src/detectors/zscore.rs
- build-legacy-addons.cjs
- SourceIndex
- middleware/network.ts
- test-napi-server.cjs
- asset-classification.ts
- processing/anomaly/src/fusion.rs
- asset-template.model.ts
- BACnetObjectType
- hashmap
- processing/anomaly/src/detectors/iqr.rs
- OpcuaSubscriber
- runtime-bridge/package.json
- crates/adapters/opcua/package.json
- OpcuaSubscriber
- ingestion/ipc/package.json
- NativeIpcServer
- legacy-publish/package.json
- processing/anomaly/package.json
- destinations/mqtt/package.json
- fusion.ts
- ConsoleLogger
- AzureIotClient
- modules/anomaly/src/confidence.rs
- NativeIpcServer
- .get_latest_points_paginated_impl
- interfaces.ts
- modules/anomaly/src/detectors/iqr.rs
- iotistica-runtime-engine
- ActivityEvent
- processing/anomaly/src/confidence.rs
- SchemaViewer.vue
- infra.ts
- processing/anomaly/src/seasonality.rs
- AgentState
- ModbusDataType
- now_ms
- .record_history
- container-security.ts
- .resolveMqttPointIdentities
- modules/anomaly/src/lib.rs
- GcpIotClient
- Destination Offline Buffer (src/publish/core/buffer.ts)
- DbBackupServiceModule
- What's in Rust (Production)
- 🎯 Quick Start
- processing/anomaly/src/alert.rs
- IoTistica runtime — populated workspace (structural migration)
- .setLogLevel
- AgentInstance
- ActivityError
- docker-image-usage.ts
- HealthArbiter
- legacy-publish/index.d.ts
- Relocation manifest
- init.ts
- legacy-publish/README.md
- opcua-subscriber
- anomaly
- ipc
- ipc-core
- publish
- publish-core
- mqtt-publish
- opcua-subscriber
- ipc-core
- anomaly
- mqtt-publish
- publish-core

## God Nodes (most connected - your core abstractions)
1. `AgentLogger` - 245 edges
2. `getDatabase()` - 170 edges
3. `PublishManager` - 115 edges
4. `LogComponents` - 85 edges
5. `CLIError` - 83 edges
6. `ConfigManager` - 78 edges
7. `ContainerManager` - 78 edges
8. `AdapterManager` - 77 edges
9. `OPCUAAdapter` - 74 edges
10. `vue` - 74 edges

## Surprising Connections (you probably didn't know these)
- `1. Executive summary` --references--> `PointNameCatalog`  [INFERRED]
  docs/phase2-point-identity-design.md → src/points/catalog.ts
- `Key config (`MessageBufferSync`)` --references--> `MessageBufferSync`  [INFERRED]
  .claude/knowledge/publish.md → src/publish/core/buffer.ts
- `Gap During Transport Switching` --references--> `MessageBufferSync`  [INFERRED]
  docs/transport-switch-buffering-review.md → src/publish/core/buffer.ts
- `10. Legacy compatibility and preservation` --references--> `DeviceDataPoint`  [INFERRED]
  docs/phase2c3-trusted-protocol-evidence-design.md → src/plugins/types.ts
- `2. Current lifecycle and trust boundaries` --references--> `DeviceDataPoint`  [INFERRED]
  docs/phase2c3-trusted-protocol-evidence-design.md → src/plugins/types.ts

## Import Cycles
- 1-file cycle: `runtime/crates/publishing/src/destinations/mqtt/mod.rs -> runtime/crates/publishing/src/destinations/mqtt/mod.rs`
- 2-file cycle: `runtime/crates/ingestion/src/ipc/disk.rs -> runtime/crates/ingestion/src/ipc/server.rs -> runtime/crates/ingestion/src/ipc/disk.rs`
- 2-file cycle: `runtime/crates/core/src/telemetry/batch_sink.rs -> runtime/crates/core/src/telemetry/mod.rs -> runtime/crates/core/src/telemetry/batch_sink.rs`
- 2-file cycle: `src/containers/container-manager.ts -> src/containers/docker-manager.ts -> src/containers/container-manager.ts`

## Communities (495 total, 135 thin omitted)

### Community 1 - "IPublishClient"
Cohesion: 0.08
Nodes (11): BasePublishPlugin, isEventSource(), IPublishClient, applyTopicTemplate(), AwsIotClient, AwsIotConfig, AwsPublishPlugin, loadAwsConfigFromEnv() (+3 more)

### Community 2 - "actions.ts"
Cohesion: 0.02
Nodes (160): addAssetPointBindings(), addEndpoint(), addService(), anomalyMetricResultKey(), applyConfigUpdate(), approveImageUpdate(), browseOPCUAAddressSpace(), buildDockerOptions() (+152 more)

### Community 3 - "PublishManager"
Cohesion: 0.05
Nodes (11): Buffer Flush Fix (loadBindings in manager.ts), Durable Buffer (Message Retry), 10. Independently reviewable implementation plan, Phase 2C-2: isolated catalog service, Phase 2C-3: trusted protocol evidence, Phase 2C-4: internal resolution, Endpoint telemetry, PublishManager (+3 more)

### Community 4 - "AnomalyView.vue"
Cohesion: 0.02
Nodes (121): protocolOptions, BUILTIN_ANOMALY_TEMPLATES, BuiltinAnomalyTemplate, DetectionMethod, SeasonalityPattern, protocolLabel(), activeCategories, activeTab (+113 more)

### Community 5 - "AppLayout.vue"
Cohesion: 0.02
Nodes (95): vue-router@^4.5.0, authApi, AuthUser, agentStarting, deviceApi, DeviceInfo, WritablePoint, WriteResult (+87 more)

### Community 6 - "ContainersView.vue"
Cohesion: 0.02
Nodes (85): actionInFlight, addSvcDrawerOpen, addSvcForm, addSvcSaving, addSvcSelectedImage, addSvcTargetApp, appDetailsName, appDetailsOpen (+77 more)

### Community 7 - "AssetsView.vue"
Cohesion: 0.02
Nodes (98): AssetIdentificationPreview, AssetIdentificationRule, assetsApi, AssetSignalData, AssetTemplateCreateData, AssetTemplateData, AssetTemplateSignals, templatesApi (+90 more)

### Community 8 - "SettingsView.vue"
Cohesion: 0.02
Nodes (117): licenseApi, LicenseState, LicenseStatus, LicenseTier, settingsApi, updateApi, UpdateCheckResult, UpdateTriggerResult (+109 more)

### Community 9 - "types/index.ts"
Cohesion: 0.05
Nodes (54): anomalyApi, BadActor, BaselineProgress, DriftAlertType, DriftOptions, driftRulesApi, ProtocolOutput, RESOLUTION_REASON_LABELS (+46 more)

### Community 10 - "publish/src/buffer.rs"
Cohesion: 0.11
Nodes (28): BufferRecord, civil_from_days(), cleanup_expired_impl(), CURRENT_SCHEMA_VERSION, days_from_civil(), delete_ids_in_tx(), DequeueScope, enforce_quotas_tx() (+20 more)

### Community 11 - "DeviceDrawer.vue"
Cohesion: 0.08
Nodes (31): LogLevel, LogMessage, logsApi, LogsFilter, LogSourceType, copyUuid(), copy(), copyText() (+23 more)

### Community 12 - "ActivityMonitorBridge"
Cohesion: 0.06
Nodes (3): ActivityMonitorBridge, loadNativeBinding(), NativeActivityMonitor

### Community 13 - "ModbusClient"
Cohesion: 0.06
Nodes (11): MetricsSummary, ModbusAdapter, pollLoop(), ModbusClient, ByteOrder, ABCD, BADC, CDAB (+3 more)

### Community 14 - "plugins/index.ts"
Cohesion: 0.04
Nodes (25): Phase 2B standalone version 1 contract, isRustOpcuaAvailable(), loadBinding(), loadOpcuaBinding(), NodeConfig, OpcuaBinding, OpcuaNative, SubscriberConfig (+17 more)

### Community 16 - "NativeMqttPublishEngine"
Cohesion: 0.11
Nodes (4): 5. MQTT Engine → `mqtt-publish.node`, NativeMqttPublishEngine, RustMqttClient, RustMqttPublishPlugin

### Community 17 - "core/index.ts"
Cohesion: 0.04
Nodes (39): AgentManager, AgentInfo, ApiTlsConfig, AzurePublishingConfig, IotisticaPublishingConfig, KeyExchangeRequest, KeyExchangeResponse, MqttBrokerConfig (+31 more)

### Community 18 - "volume-manager.ts"
Cohesion: 0.09
Nodes (35): buildContainerSecurityOptions(), ResourceRecreationAttemptError, acquireNetworkLock(), checkNetworkCollisions(), create(), ensureAgentNetwork(), get(), getAll() (+27 more)

### Community 19 - "DataExplorer.vue"
Cohesion: 0.02
Nodes (110): acquisitionBufferLabel, activateTab(), activeSavedView, activeTab, applyHealth(), applyWsData(), badAnyQuality(), badDataQuality() (+102 more)

### Community 20 - ".warnSync"
Cohesion: 0.07
Nodes (20): runIndividualDetectors(), detectOrchestrator(), attachLogsToContainer(), startAutoReconciliation(), initBufferDatabase(), buildAnomalyMessage(), initAnomalyDetection(), initAgentSync() (+12 more)

### Community 21 - "opcua/adapter.ts"
Cohesion: 0.05
Nodes (21): ProtocolAlarmModel, createOPCUASession(), OPCUADeviceClient, OPCUAAdapterConfigSchema, OPCUACertificateTrustMode, OPCUACertificateTrustModeSchema, OPCUAConnection, OPCUADataPointSchema (+13 more)

### Community 22 - "DestinationsView.vue"
Cohesion: 0.04
Nodes (54): destinationsApi, TestResult, cfg, emit, getMaxPayloadSizeValue(), handleUnitChange(), maxPayloadSizeUnit, props (+46 more)

### Community 23 - ".collectRouteEntries"
Cohesion: 0.09
Nodes (18): Current State (as of 2026-12-02), Data Flow (Current), Deleted in Phase 1, JS Code That Remains (Cannot Move Yet), Next Migration Steps, Non-goals, Phase 2: Reduce JSON round-trips on MQTT path — COMPLETE, Phase 3: Move source filtering to Rust — COMPLETE (+10 more)

### Community 24 - "EndpointModel"
Cohesion: 0.14
Nodes (6): Layer 2: Backend Models & Types, removeEndpoint(), replaceEndpoint(), DuplicateEndpointConnectionError, EndpointModel, EndpointOutputModel

### Community 25 - "SchemaDriftDetector"
Cohesion: 0.05
Nodes (38): asRecord(), DEFAULT_OPTIONS, DriftAlertEvent, DriftDetectorOptions, DriftRule, DriftSeverity, DriftState, ExtractedSchema (+30 more)

### Community 26 - "consumer.rs"
Cohesion: 0.08
Nodes (22): backoff_ms(), Batcher, batcher_take(), BatchPayload, build_json_array(), connect_to_socket(), CONTROL_MARKER, flush_batch() (+14 more)

### Community 27 - "features.ts"
Cohesion: 0.06
Nodes (23): setAssetIdentityCache(), setCaptureEngine(), setDevicePublish(), setDiscoveryRulesScheduler(), setFirewall(), setPointNamingConfigSetter(), BackupScheduler, AssetIdentity (+15 more)

### Community 28 - "modules/anomaly/src/detectors/cusum.rs"
Cohesion: 0.14
Nodes (8): CACHE_MAX_SIZE, CUSUMDetector, CusumState, DEFAULT_CUSUM_SLACK_FACTOR, DEFAULT_CUSUM_THRESHOLD, EVICTION_FRACTION, EVICTION_THRESHOLD, scale_aware_epsilon()

### Community 29 - "plugins/index.ts"
Cohesion: 0.06
Nodes (32): 8. Verified field flows and proposed attachment boundary, mqtt-pattern, deviceNameSuffix(), deviceNameSuffixFor(), normalizeForCompare(), toDeviceUuid(), uuidv5(), BACnetAdapterConfig (+24 more)

### Community 30 - "DiscoveryDrawer.vue"
Cohesion: 0.02
Nodes (107): discoveryApi, discoveryBlocklistApi, DiscoveryOptions, discoveryRulesApi, addAll(), addDevice(), addedThisSession, adding (+99 more)

### Community 31 - "detectors.ts"
Cohesion: 0.12
Nodes (27): binaryConfidence(), CONFIDENCE_STRATEGY, exponentialConfidence(), getConfidence(), sigmoid(), RunDetectionMethodsInput, BaseDetector, CompositeWithMAD (+19 more)

### Community 32 - "publishing/src/tests.rs"
Cohesion: 0.05
Nodes (70): PublishCycleStats, apply_source_filter(), reconstruct_messages(), benchmark_120k_routing(), benchmark_registry_throughput(), cardinality_fewer_outcomes_than_items(), cardinality_more_outcomes_than_items(), concurrent_enqueue_respects_budget() (+62 more)

### Community 33 - "DriftRuleDrawer.vue"
Cohesion: 0.04
Nodes (47): adaptivePromotionBatches, adaptivePromotionMinElapsedMs, adaptiveRetireBatches, advancedActiveKey, alertCooldownMs, alertOnDriftTypes, alertSeverity, ALL_DRIFT_TYPES (+39 more)

### Community 34 - ".infoSync"
Cohesion: 0.05
Nodes (27): ContainerService, resolveContainerSecurityPolicy(), DockerAuthConfig, DockerContainerInfo, DockerManager, DockerContainerInfo, DockerStateSyncContext, ManagedContainerSummary (+19 more)

### Community 35 - "PointPickerModal.vue"
Cohesion: 0.06
Nodes (41): pointCatalogApi, PointCatalogEntry, PointCatalogSearchResult, PointCatalogSource, allVisibleChecked, catalogSources, checkedKeys, configuredPoints (+33 more)

### Community 36 - "EnergyTab.vue"
Cohesion: 0.04
Nodes (47): energyApi, assets, availableMetricOptions, buildConfig(), close(), DAYS, dutyCycle, DutyCycleForm (+39 more)

### Community 37 - "SubscriptionDrawer.vue"
Cohesion: 0.02
Nodes (87): ApiError, client, CreateMlDatasetInput, datasetsApi, MlDataset, subscriptionsApi, bestPointName(), canSave (+79 more)

### Community 38 - "fixtures.ts"
Cohesion: 0.05
Nodes (32): sinon, reconcileVolumesForApp(), AgentState, HttpResponse, StatePoller, createCompleteConfigScenario(), createConfigUpdateScenario(), createEmptyDeviceState() (+24 more)

### Community 39 - "BACnetAdapter"
Cohesion: 0.05
Nodes (29): Architecture, BACnet write data types, Command schema, Enabling it, MQTT Device-Write Commands, MQTT topics, Point name rules, Protocol support (+21 more)

### Community 40 - "CloudLogBackend"
Cohesion: 0.05
Nodes (23): CloudLogBackend, LocalLogBackend, LogSampler, SamplingRates, LogSpool, SpoolConfig, AckCursor, CloudLogBackendConfig (+15 more)

### Community 41 - "OPCUAAdapter"
Cohesion: 0.07
Nodes (17): OPCUAAdapter, flushCoalescingBuffer(), processChunk(), commitSession(), isCurrent(), read(), readNamespaceArray(), retry() (+9 more)

### Community 42 - "CloudMqttClient"
Cohesion: 0.07
Nodes (6): MqttPayload, CloudMqttClient, MqttRouter, SubscriptionHandler, initMessageIdGenerator(), MessageIdGenerator

### Community 43 - "UsersView.vue"
Cohesion: 0.06
Nodes (36): UserRole, Session, sessionsApi, User, usersApi, activeTab, bulkActivate(), bulkActivating (+28 more)

### Community 44 - "anomaly/service.ts"
Cohesion: 0.12
Nodes (14): getMetricConfig(), parseBufferKey(), resolveSourceId(), createAnomalyWorker(), getAnomalyEngine(), isRustAnomalyAvailable(), loadNativeBinding(), NativeBinding (+6 more)

### Community 45 - "Agent"
Cohesion: 0.08
Nodes (3): Agent, AgentLifecycle, stopMemoryLeakSimulation()

### Community 46 - "MaintenanceTab.vue"
Cohesion: 0.04
Nodes (47): maintenanceApi, assets, availableMetricOptions, buildConfig(), buildWindowGating(), close(), cumulativeRuntime, CumulativeRuntimeForm (+39 more)

### Community 47 - "AlertsView.vue"
Cohesion: 0.05
Nodes (50): eventsApi, RESOLUTION_REASON_LABELS, ResolutionReason, AgentAlert, AgentEvent, AgentIncident, SOURCE_LABELS, SOURCE_OPTIONS (+42 more)

### Community 48 - "licensing/service.ts"
Cohesion: 0.07
Nodes (37): licenseService(), initAgent(), initializeAgentManager(), initializeCloudLogging(), initializeVpnReconnection(), normalizeOptionalEnvValue(), CompressionStats, createHttpClient() (+29 more)

### Community 49 - "lib/errors.ts"
Cohesion: 0.05
Nodes (39): AppendDirectiveError, AppsJsonParseError, BackupError, BadRequestError, CodedSysError, ConfigurationValidationError, DatabaseParseError, DeltaApplyError (+31 more)

### Community 50 - "SourcesView.vue"
Cohesion: 0.03
Nodes (66): activeProtocol, activeTab, bulkDisable(), bulkDisableRules(), bulkDisabling, bulkEnable(), bulkEnableRules(), bulkEnabling (+58 more)

### Community 51 - "package.json"
Cohesion: 0.05
Nodes (52): author, description, devDependencies, eslint@^8.57.1, jest@^29.0.0, rimraf@^5.0.10, sinon@^21.0.0, ts-jest@^29.0.0 (+44 more)

### Community 52 - "CreateViewDrawer.vue"
Cohesion: 0.10
Nodes (21): CreateViewInput, SavedView, viewsApi, canSave, description, DisplayPoint, displayPoints, emit (+13 more)

### Community 53 - "MqttAdapter"
Cohesion: 0.11
Nodes (3): MqttAdapter, isCurrent(), MqttDevice

### Community 54 - "SubscriptionsView.vue"
Cohesion: 0.06
Nodes (32): b64url(), buildIotisticaTopicBase(), encodeIfUuid(), DESTINATION_COLORS, destinationColor(), METHOD_COLORS, PROTOCOL_COLORS, PROTOCOL_LABELS (+24 more)

### Community 56 - "models/index.ts"
Cohesion: 0.04
Nodes (38): clearSchemaDriftBaselines(), BufferAdmissionDecision, BufferStats, MessageBufferRecord, MessageBufferRow, CustomUnitAliasRecord, DataExplorerViewModel, DataExplorerViewRecord (+30 more)

### Community 57 - "container-manager.ts"
Cohesion: 0.04
Nodes (61): AppStep, ContainerManagerEvents, DeviceApp, DeviceState, permissionFailureHint(), createNetwork(), createVolume(), DockerOpsContext (+53 more)

### Community 58 - "capture.unit.spec.ts"
Cohesion: 0.16
Nodes (7): CaptureInterfaceError, CaptureStartOptions, createLogger(), createPcapHeader(), createPcapRecord(), decodeFrame(), packet29

### Community 59 - "registry.rs"
Cohesion: 0.05
Nodes (28): RegistryError, AlreadyRegistered, NotFound, ShuttingDown, RejectReason, NotFound, QueueFull, ShuttingDown (+20 more)

### Community 60 - "DashboardView.vue"
Cohesion: 0.03
Nodes (65): CanonicalUnit, CustomUnitAlias, dashboardApi, DashboardStats, NetworkBandwidth, NormalizationHealth, NormalizationIssue, NormalizationIssueSummary (+57 more)

### Community 61 - "MqttBrokerView.vue"
Cohesion: 0.06
Nodes (37): activeBroker, activeBrokerId, activeTab, brokers, connected, connectingGrace, countTopics(), drawerMode (+29 more)

### Community 62 - "DockerDriver"
Cohesion: 0.08
Nodes (13): ServiceSecurityConfig, DockerDriver, createOrchestratorDriver(), DriverFactoryConfig, ContainerMetrics, CurrentState, LogStreamOptions, NetworkConfig (+5 more)

### Community 63 - "steps"
Cohesion: 0.05
Nodes (41): description, value, description, TRIVY_VERSION, default, description, required, description (+33 more)

### Community 64 - "worker.rs"
Cohesion: 0.07
Nodes (14): AnomalyWorker, CHANNEL_CAP, export_baselines_inner(), process_feed_batch_inner(), worker_loop(), WorkItem, Clear, ExportBaselines (+6 more)

### Community 65 - "DevicePublish"
Cohesion: 0.04
Nodes (11): DeviceContext, DeviceConfig, DevicePublishConfig, MqttConnection, DevicePublish, createRuntimeBridge(), getRuntimeEngineStatus(), isRuntimeBridgeAvailable() (+3 more)

### Community 66 - "quality/index.ts"
Cohesion: 0.15
Nodes (20): sourceCheck(), CheckDefinition, CheckFn, valueCheck(), buildCompactIssueCodes(), CHECK_DEFINITIONS, createDataQualityInterceptor(), evaluateReading() (+12 more)

### Community 67 - "containers/types.ts"
Cohesion: 0.09
Nodes (19): SecurityPolicySummary, HealthCheckConfig, HealthCheckExecutor, HealthCheckManager, StepExecutorContext, AppConfig, ContainerHealth, ContainerHealthProbe (+11 more)

### Community 68 - "PrivateEvidenceRegistry"
Cohesion: 0.12
Nodes (30): Phase 2C-3A implementation status, AddressProtocol, CanonicalAddressInput, CanonicalAddressResult, PointResolution, Binding, copyObserved(), isObject() (+22 more)

### Community 69 - "iotctl.ts"
Cohesion: 0.17
Nodes (31): appsInfo(), appsList(), appsPurge(), appsRestart(), appsStart(), appsStop(), configGet(), configGetApi() (+23 more)

### Community 70 - "publish/src/formatter.rs"
Cohesion: 0.18
Nodes (12): BatchConfig, BatchResult, BatchTiming, core_err(), DatasetConfig, from_core_result(), ProcessedChunk, PublishFormatter (+4 more)

### Community 71 - "timescaledb.ts"
Cohesion: 0.04
Nodes (38): pg@^8.22.0, pg, Logger, buildAuthorizationDetails(), DatabricksConfig, DatabricksPublishPlugin, isTagsPayload(), loadConfig() (+30 more)

### Community 72 - "getDatabase"
Cohesion: 0.04
Nodes (61): __dirname, STORAGE_STATE, 11. Proposed regression matrix, 12. Unresolved decisions and risks, 13. Explicit approval gates, 1. Executive summary, 2. Verified implementation and baseline, 3. Phase 2B execution verification (+53 more)

### Community 75 - "memory.ts"
Cohesion: 0.11
Nodes (39): bytesToMB(), calculateExternalGrowthRate(), calculateHeapGrowthRate(), calculateHeapTotalGrowthRate(), calculateMallocedGrowthRate(), calculateSurvivorGrowthRate(), canAttemptRestart(), detectLeakPattern() (+31 more)

### Community 76 - "configured-point-resolver.ts"
Cohesion: 0.09
Nodes (21): OpcuaAddressInput, bacnetInput(), buildCanonicalInput(), createIdentities(), CreateIdentitiesResult, EndpointInput, EndpointResolution, findAmbiguousKeys() (+13 more)

### Community 77 - "system/metrics.ts"
Cohesion: 0.12
Nodes (28): bytesToMb(), configureAnomalyFeed(), exec, ExtendedMetrics, getContainerMemory(), getCpuCores(), getCpuTemp(), getCpuUsage() (+20 more)

### Community 78 - "DestinationError"
Cohesion: 0.05
Nodes (27): DeliveryOutcome, Accepted, Confirmed, PermanentFailure, RetryableFailure, Uncertain, DestinationError, Configuration (+19 more)

### Community 79 - "index.js"
Cohesion: 0.08
Nodes (6): { existsSync, readFileSync }, isMusl(), { join }, { existsSync, readFileSync }, isMusl(), { join }

### Community 80 - "data-explorer-point-key.ts"
Cohesion: 0.08
Nodes (37): ActivityEvent, connectStatsWebSocket(), ExplorerHealth, pipelineApi, PointsPage, PointStats, SubscriptionActivity, chart (+29 more)

### Community 81 - "MarketplaceCatalog.vue"
Cohesion: 0.08
Nodes (31): addCategory(), categories, category, cleanPorts(), dbCategories, { dockerAvailable }, editingId, emit (+23 more)

### Community 82 - "opcua/src/lib.rs"
Cohesion: 0.11
Nodes (17): check_session_alive(), do_connect(), do_subscribe_arc(), do_teardown(), encode_batch(), MAX_RECONNECT_DELAY, MIN_RECONNECT_DELAY, NodeConfig (+9 more)

### Community 83 - "src/core.ts"
Cohesion: 0.07
Nodes (35): agentPullTargetState(), agentState(), agentUpdate(), bufferStatus(), describeCloudFetchError(), formatMaybeAge(), formatMaybeTime(), memoryDiagnostics() (+27 more)

### Community 84 - "core/src/formatter.rs"
Cohesion: 0.10
Nodes (36): AnomalyFields, apply_asset_identity(), apply_enrichment_fields(), attach_ml_enrichment(), build_compact_issue_codes(), build_custom_envelope(), build_ml_envelope(), build_tags_envelope() (+28 more)

### Community 85 - "batch_router.rs"
Cohesion: 0.05
Nodes (23): BatchRouter, CompiledBinding, RoutedBatch, RoutedSubscription, RouteTiming, CompiledFilter, FilteredReading, BatchContext (+15 more)

### Community 87 - "AnomalyDetectionService"
Cohesion: 0.04
Nodes (8): MetricMatchContext, NativeAnomalyWorker, AlertMqttClient, AnomalyDetectionService, AnomalyMqttClient, AnomalyStorageService, AnomalyConfig, CanonicalDeviceState

### Community 88 - "anomaly/types.ts"
Cohesion: 0.06
Nodes (26): estimateStorageOverhead(), getBaselineKey(), getTimeSlot(), getTimeSlotCount(), AnomalyDefaults, AnomalySimulationConfig, AnomalySimulationService, BaselineInfo (+18 more)

### Community 89 - "AgentLogger"
Cohesion: 0.03
Nodes (84): mqtt, AgentEventInput, setLocalLogBackend(), DeviceAPI, DeviceAPIConstructOpts, isHealthCheckPath(), isSilentDebugPath(), logging() (+76 more)

### Community 90 - "CaptureTab.vue"
Cohesion: 0.05
Nodes (38): autoScroll, available, bpfFilter, columns, drawerOpen, fetchRetainedPackets(), filterDirection, filteredPackets (+30 more)

### Community 91 - "mqtt/src/lib.rs"
Cohesion: 0.09
Nodes (20): ActivityEntry, apply_topic_template(), BatchPublishResult, ConnectionStatus, DatasetJson, EngineInner, filter_indexed(), filter_messages() (+12 more)

### Community 92 - "backup.ts"
Cohesion: 0.17
Nodes (20): createDbBackup(), DbBackupInfo, DbBackupMetadata, DbVerificationResult, ensureDir(), formatTimestampForFile(), getDefaultBackupDir(), getIntegrityCheck() (+12 more)

### Community 93 - "device-candidates.ts"
Cohesion: 0.14
Nodes (26): previewOPCUADevices(), DeviceCandidateResult, DeviceCandidateStrategy, DeviceCandidateStrategySchema, DiscoveryPoint, generateDeviceCandidates(), objectPathKey(), parseTemplate() (+18 more)

### Community 94 - "shared/types.ts"
Cohesion: 0.16
Nodes (6): JobsMqttClient, MqttPayload, ShellMqttClient, ShellCommand, ShellHandlerOptions, verifyCommandSignature()

### Community 95 - "ipc/src/lib.rs"
Cohesion: 0.08
Nodes (26): broadcast_frame(), CLIENT_STALL_TIMEOUT, ClientState, COALESCE_MAX_BYTES, COALESCE_MAX_MSGS, create_listener(), DISK_CAP, disk_error() (+18 more)

### Community 96 - "point-identity-catalog.ts"
Cohesion: 0.27
Nodes (11): Phase 2C-2 implementation and review limits, identity(), isProtocol(), nonempty(), PointIdentityCatalog, resolved(), sameScope(), unresolved() (+3 more)

### Community 97 - "BackupsView.vue"
Cohesion: 0.08
Nodes (21): Backup, backups, BackupSchedule, columns, confirmDelete(), confirmRestore(), createBackup(), creating (+13 more)

### Community 98 - "CloudSync"
Cohesion: 0.04
Nodes (35): ConnectionHealth, ConnectionMonitor, ConnectionMonitorEvents, ConnectionState, HttpClient, createJsonPayload(), createMsgpackPayload(), serializePayload() (+27 more)

### Community 99 - "lifecycle/mod.rs"
Cohesion: 0.04
Nodes (33): BufferedItem, BufferHandle, days_to_ymd(), epoch_ms_to_iso(), is_leap(), record_to_buffered(), RetryConfig, RetryScheduler (+25 more)

### Community 100 - "asset-identification.ts"
Cohesion: 0.09
Nodes (21): AssetClassification, AssetCandidate, AssetDiscoveryObject, AssetDiscoveryPoint, AssetDiscoverySnapshot, AssetIdentificationContext, AssetIdentificationResult, AssetIdentificationRule (+13 more)

### Community 101 - "PointsTable.vue"
Cohesion: 0.10
Nodes (25): parsedPoints, columns, detailFor(), expandedKeys, filtered, loadPinned(), pinnedNames, pinnedStorageKey() (+17 more)

### Community 103 - "engine/src/tests.rs"
Cohesion: 0.09
Nodes (39): buffer_accounting_in_health(), config_hot_swap(), delivery_ids_assigned_to_items(), delivery_item_preserves_options(), dispatch_budget_bounds_memory(), emqx_available(), FailingDestination, FailMode (+31 more)

### Community 104 - "cli/package.json"
Cohesion: 0.09
Nodes (23): bin, iotctl, dependencies, undici@^7.28.0, description, devDependencies, @types/node@^22.19.7, typescript@^5.9.3 (+15 more)

### Community 105 - "RustSocketServer"
Cohesion: 0.09
Nodes (6): loadNativeBinding(), NativeIpcBinding, NativeIpcInstance, RustSocketServer, writeStr(), SocketOutput

### Community 106 - "with"
Cohesion: 0.08
Nodes (26): with, build-args, cache-from, cache-to, cleanup, context, creds, driver-opts (+18 more)

### Community 107 - "CustomUnitAliasesModel"
Cohesion: 0.12
Nodes (13): CustomUnitAliasesModel, mapDefinitionRow(), UnitAliasesModel, UnitDefinitionRecord, UnitDefinitionsModel, seedUnitCatalog(), suggestCanonicalUnits(), UnitSuggestion (+5 more)

### Community 108 - "node-bridge/src/lib.rs"
Cohesion: 0.10
Nodes (9): ConfigSnapshot, ConfigStore, EndpointBindings, EndpointConfig, BridgeConfig, ConfigUpdatePayload, EndpointBindingsPayload, MqttDestinationConfig (+1 more)

### Community 109 - "BaseProtocolAdapter"
Cohesion: 0.05
Nodes (24): 10. Legacy compatibility and preservation, 11. Catalog, SQLite, admission and contention blockers, 12. Proposed test matrix, 13. Proposed implementation slices and review gates, 14. Operational risks, diagnostics and rollback, 15. Verification performed for this design, 16. Open decisions and explicit approval gate, 1. Executive summary and scope (+16 more)

### Community 110 - "JobsFeature"
Cohesion: 0.22
Nodes (3): FeatureLogger, JobsFeature, JobExecutionData

### Community 111 - "units/index.ts"
Cohesion: 0.26
Nodes (17): getUnitCatalog(), convertUnit(), ConvertUnitResult, createUnitNormalizationInterceptor(), unitNormalizationInterceptor(), NO_UNIT_PLACEHOLDERS, normalizeReadingInPlace(), ProtocolMessage (+9 more)

### Community 112 - "ipc/consumer.rs"
Cohesion: 0.09
Nodes (32): backoff_ms(), backoff_progression(), Batcher, batcher_backlog_shedding(), batcher_count_threshold(), batcher_flush_all(), batcher_no_buffering_flushes_every_frame(), batcher_take_up_to_partial() (+24 more)

### Community 113 - "scripts"
Cohesion: 0.08
Nodes (25): scripts, build, build:admin, clean, copy:db-assets, copy:pipeline-assets, dev, dev:admin (+17 more)

### Community 115 - "What Changes — By Layer"
Cohesion: 0.11
Nodes (18): Context, Cross-system (outside iot-agent), Effort Estimate, Effort Estimation: Rename endpoint tables → source terminology, Impact Summary, Layer 1: SQLite Schema (agent-local, migration-based), Layer 3: API Routes, Layer 5: Rust Modules (+10 more)

### Community 116 - "StateManager"
Cohesion: 0.11
Nodes (5): getManagerStatus(), normalizeValue(), stableStringify(), StateManager, StateSnapshotModel

### Community 117 - "formatter/src/formatter.rs"
Cohesion: 0.10
Nodes (36): AnomalyFields, apply_asset_identity(), apply_enrichment_fields(), attach_ml_enrichment(), build_compact_issue_codes(), build_custom_envelope(), build_ml_envelope(), build_tags_envelope() (+28 more)

### Community 118 - "commands/service.ts"
Cohesion: 0.05
Nodes (43): CommandDeduplicator, DedupEntry, CommandDestination, CommandError, createCommandFeature(), readConfigFromEnv(), MqttCommandConsumer, CommandResultPublisher (+35 more)

### Community 119 - "NetworkView.vue"
Cohesion: 0.06
Nodes (35): activeTab, applyFirewallMode(), drawerOpen, editingRule, firewallColumns, firewallData, firewallDisableConfirmationOpen, firewallIsActive (+27 more)

### Community 121 - ".executeRule"
Cohesion: 0.18
Nodes (3): DiscoveryRule, DiscoveryRuleModel, DiscoveryRunModel

### Community 122 - "BaseFeature"
Cohesion: 0.11
Nodes (4): BaseFeature, FeatureConfig, FeatureLogger, MqttConnection

### Community 123 - "OPCUABrowser.vue"
Cohesion: 0.03
Nodes (83): TopicNode, ConfiguredPoint, ConfiguredPointsPage, ConfiguredPointWithSource, DeviceCandidateStrategy, DeviceDiscoveryPreview, OPCUABrowseNode, OPCUADeviceIdentification (+75 more)

### Community 124 - ".discover"
Cohesion: 0.08
Nodes (20): 7. Protocol evidence matrix, node-opcua-client, DiscoverySnapshot, browseHierarchicalReferences(), collectOpcuaDeviceSnapshot(), IdentifiedDevice, IDENTIFIER_PRIORITY, identifyDevices() (+12 more)

### Community 125 - "steps"
Cohesion: 0.06
Nodes (34): concurrency, cancel-in-progress, group, env, ACCT, FORCE_JAVASCRIPT_ACTIONS_TO_NODE24, GH_REPO, GH_TOKEN (+26 more)

### Community 126 - "capture.ts"
Cohesion: 0.15
Nodes (9): CapturedPacket, FlowId, FlowState, TcpAssembler, TcpAssemblerOptions, TcpStreamHandler, CloseEvent, DataEvent (+1 more)

### Community 127 - "OpcUaReader"
Cohesion: 0.20
Nodes (3): OpcUaReader, OpcuaDecoder, statusCodeName()

### Community 128 - "forecaster.ts"
Cohesion: 0.08
Nodes (24): calculatePredictionConfidence(), calculateTrendDirection(), calculateTrendStrength(), calculateTrendThreshold(), EMA_PREDICTOR_LOOKBACK, EMAPredictor, estimateLinearTimeToThreshold(), estimateLinearTimeToThresholdResult() (+16 more)

### Community 129 - "MqttUsersTab.vue"
Cohesion: 0.10
Nodes (17): columns, confirmDelete(), createForm, createOpen, creating, deleteUser(), deleting, load() (+9 more)

### Community 131 - "pipeline.service.ts"
Cohesion: 0.06
Nodes (37): pendingTransforms, pipelineEvents, PipelineService, DeviceFilterConfig, PIPELINE_ALLOWED_NODE_TYPES, PipelineFlow, PipelineFlowNode, PipelineInConfig (+29 more)

### Community 132 - "core/config.ts"
Cohesion: 0.08
Nodes (25): BACnetConfig, FeatureToggles, IntervalConfig, LoggingConfig, ModbusConfig, ModbusConnectionConfig, MQTTConfig, OPCUAConfig (+17 more)

### Community 133 - "help.ts"
Cohesion: 0.25
Nodes (9): CommandGroup, CommandHandler, CommandMap, collectCommands(), formatSubcommands(), isAliasCommand(), showHelp(), executeCommand() (+1 more)

### Community 134 - "compilerOptions"
Cohesion: 0.07
Nodes (26): compilerOptions, outDir, rootDir, exclude, extends, include, compilerOptions, allowJs (+18 more)

### Community 135 - "with"
Cohesion: 0.09
Nodes (23): with, build-args, cache-from, cache-to, context, creds, fetch-depth, file (+15 more)

### Community 136 - "dependencies"
Cohesion: 0.09
Nodes (23): dependencies, bcryptjs@^3.0.3, dockerode@^4.0.2, express@^4.18.2, @influxdata/influxdb-client@~1.33.2, mqtt@^5.14.1, mqtt-pattern@^2.0.0, msgpack-lite@^0.1.26 (+15 more)

### Community 137 - "SourceConnectionFields.vue"
Cohesion: 0.13
Nodes (13): emit, get(), modelOptions, onModelChange(), props, selectedModel, selectedVendor, set() (+5 more)

### Community 138 - "jobs/types.ts"
Cohesion: 0.23
Nodes (5): JobEngine, ActionCommandInput, ActionHandlerInput, ActionResult, JobAction

### Community 139 - "AlertBus"
Cohesion: 0.16
Nodes (22): AlertBus, wireAdapterAlerts(), wireConnectionAlerts(), ContainerEvent, wireContainerAlerts(), ApiKeyRotatedEvent, wireCredentialAlerts(), mapOpcUaSeverity() (+14 more)

### Community 140 - "ConfigManager"
Cohesion: 0.06
Nodes (11): ConfigManager, ConfigManagerEvents, ConfigReconciliationResult, ConfigStep, DeviceConfig, ProtocolAdapterDevice, DiscoveryOptionsBuilder, configureAnomalyFeed() (+3 more)

### Community 141 - "BaseMqttClient"
Cohesion: 0.13
Nodes (4): Publish timeout → fast offline detection, BaseMqttClient, current(), onCloseLike()

### Community 142 - "normalization-health-tracker.ts"
Cohesion: 0.18
Nodes (7): getNormalizationHealthTracker(), keyFor(), NormalizationHealthSummary, NormalizationHealthTracker, NormalizationIssueSummary, resetNormalizationHealthTrackerForTests(), TrackedIssue

### Community 143 - "compilerOptions"
Cohesion: 0.05
Nodes (37): compilerOptions, isolatedModules, module, moduleResolution, noEmit, rootDir, types, exclude (+29 more)

### Community 144 - "useSystemStats.ts"
Cohesion: 0.15
Nodes (19): AppSystemStats, ContainerMetricsApp, appCpuHistories, appMetrics, cpuColor(), cpuHistory, cpuSamples, fmtMb() (+11 more)

### Community 145 - "compilerOptions"
Cohesion: 0.10
Nodes (19): compilerOptions, allowImportingTsExtensions, isolatedModules, jsx, lib, module, moduleDetection, moduleResolution (+11 more)

### Community 146 - "agent"
Cohesion: 0.06
Nodes (34): build, command, container_name, cpus, environment, logging, mem_limit, networks (+26 more)

### Community 147 - "steps"
Cohesion: 0.10
Nodes (20): if, name, runs-on, steps, env, PLINK, PLINK_ARGS, jobs (+12 more)

### Community 148 - "ActivityMonitor"
Cohesion: 0.11
Nodes (3): ActivityMonitor, CompressionInput, now_ms()

### Community 149 - "OPC UA Architecture — Subscriber, IPC, and Publish Pipeline Wiring"
Cohesion: 0.06
Nodes (30): Adapter Start, AdapterManager — OPC UA Adapter Lifecycle (`src/plugins/index.ts`), client_handle Gotcha (opcua-rs 0.12), Config Assembly (`initDevicePublish()`, line ~290), Connection Flow, Data Change Callback (lines 605–670), Database Tables, DeviceConfig Schema (`src/publish/core/types.ts`) (+22 more)

### Community 150 - "DecodedPacket"
Cohesion: 0.14
Nodes (13): ABORT_REASONS, BacnetDecoder, BVLC_FUNCTIONS, CONFIRMED_SERVICES, decodeObjectIdentifier(), ERROR_CLASSES, ERROR_CODES, OBJECT_TYPES (+5 more)

### Community 151 - "AgentFirewall"
Cohesion: 0.05
Nodes (37): getSystemPorts(), CommandFeature, CreateFirewallRule, FirewallRule, FirewallRuleAction, FirewallRuleModel, FirewallRuleRow, UpdateFirewallRule (+29 more)

### Community 152 - "destinations/mqtt/src/lib.rs"
Cohesion: 0.08
Nodes (20): ActivityEntry, apply_topic_template(), BatchPublishResult, ConnectionStatus, DatasetJson, EngineInner, filter_indexed(), filter_messages() (+12 more)

### Community 153 - "admin/package.json"
Cohesion: 0.13
Nodes (18): dependencies, @ant-design/icons-vue@^7.0.1, ant-design-vue@^4.2.6, axios@^1.7.9, device-agent@file:.., vue@^3.5.13, @xterm/addon-fit@^0.11.0, @xterm/addon-web-links@^0.12.0 (+10 more)

### Community 154 - "canonical-address.ts"
Cohesion: 0.10
Nodes (35): AddressProvenance, bacnet(), BacnetAddressInput, bacnetTypeNumbers, bacnetTypes, canonicalizeAddress(), canonicalizeModbusAddresses(), integer() (+27 more)

### Community 155 - "buildCommands"
Cohesion: 0.30
Nodes (17): adaptersAdd(), adaptersDisable(), adaptersEnable(), adaptersList(), adaptersRemove(), adaptersShow(), deriveState(), formatConnection() (+9 more)

### Community 156 - "build-agent-ci.yml"
Cohesion: 0.18
Nodes (10): concurrency, cancel-in-progress, group, env, FORCE_JAVASCRIPT_ACTIONS_TO_NODE24, name, on, push (+2 more)

### Community 157 - "collection-utils.ts"
Cohesion: 0.06
Nodes (20): dockerode, InvalidNetworkNameError, Network, NetworkImpl, ComposeNetworkConfig, DockerNetwork, DockerNetworkConfig, DockerNetworkInspectInfo (+12 more)

### Community 158 - "AnomalyFeed"
Cohesion: 0.10
Nodes (16): DeviceStateHistoryModel, Protocol, CanonicalDeviceState, extractRawDeviceState(), extractStateField(), fallbackStateForProtocol(), FAULT_TOKENS, IDLE_TOKENS (+8 more)

### Community 159 - "ref_node_sqlite"
Cohesion: 0.06
Nodes (26): columnExists(), loadSqlAsset(), loadTemplateSql(), tableExists(), NativeSqliteMigration, migration, up(), migration (+18 more)

### Community 160 - "BrokerMonitorService"
Cohesion: 0.07
Nodes (15): MqttBroker, MqttBrokerModel, parseRow(), initBrokerMonitor(), BrokerMetrics, BrokerMonitorConfig, BrokerMonitorRegistry, BrokerMonitorService (+7 more)

### Community 161 - "Publish Pipeline Architecture"
Cohesion: 0.06
Nodes (30): Activity Monitor, Backlog Cap (Anti-OOM), Bounded Batch Size (Anti-Snowball), buildPayload() — CAUTION: Format Mismatch, Common Failure Modes, Compression Options, Destination offline detection gap, End-to-End Data Flow (+22 more)

### Community 162 - "containers.ts"
Cohesion: 0.08
Nodes (26): categoriesApi, ContainerApp, ContainerMetricsResponse, containersApi, ContainerService, DeployAppForm, DeployServiceForm, DockerConfig (+18 more)

### Community 163 - "activity.rs"
Cohesion: 0.09
Nodes (24): EVICTION_HEADROOM, ExplorerHealth, fast_parse2(), fast_parse3(), fast_parse4(), HISTORY_WINDOW_MS, MAX_EVENTS_PER_PROTOCOL, MAX_HISTORY_POINTS (+16 more)

### Community 164 - "downloadCsv"
Cohesion: 0.11
Nodes (19): browsePath(), deviceName(), downloadCsv(), originalName(), pointDisplayNames, pointName(), sourceName(), valueText() (+11 more)

### Community 165 - "recommendation-publish-settings.model.ts"
Cohesion: 0.23
Nodes (7): getRecommendationPublishSettings(), updateRecommendationPublishSettings(), DEFAULTS, RecommendationPublishModule, RecommendationPublishSettings, RecommendationPublishSettingsModel, RecommendationPublishSettingsRow

### Community 166 - "destinations/mqtt/mod.rs"
Cohesion: 0.16
Nodes (9): block_on(), config_defaults_are_sensible(), deliver_to_offline_broker_returns_retryable(), mqtt_destination_type_and_name(), MqttConfig, MqttDestination, per_item_qos_override(), PUBLISH_TIMEOUT (+1 more)

### Community 167 - "Phase 2 design: durable source-scoped point identity"
Cohesion: 0.10
Nodes (21): 10. Regression plan and required fixtures, 11. Risks and unresolved decisions, 1. Executive summary, 2. Current lifecycle and findings, 3. Existing identity dependency map, 4. Proposed additive SQLite schema, 5. Canonical protocol addresses, 6. Legacy reconciliation (+13 more)

### Community 168 - "MessageViewer.vue"
Cohesion: 0.09
Nodes (23): activeTab, compression, compressionApplied, copied, displayMessage, effectiveSchema, effectiveText, effectiveTruncated (+15 more)

### Community 169 - "WireGuardManager"
Cohesion: 0.24
Nodes (3): NetworkRouteManager, execAsync, WireGuardManager

### Community 170 - "Iotistic Agent"
Cohesion: 0.07
Nodes (28): Applications, Architecture, Basic Example, Building, Composition Steps, Contributing, Development, 🐳 Docker Integration (+20 more)

### Community 171 - "admin/src/api/network.ts"
Cohesion: 0.09
Nodes (22): ArpPacketInfo, CaptureCounters, CapturePacket, CapturePacketDetail, CapturePacketsResponse, CaptureStartResponse, CaptureStatusData, CaptureStatusResponse (+14 more)

### Community 172 - "commands/db.ts"
Cohesion: 0.29
Nodes (15): dbBackup(), DbBackupListEntry, dbList(), dbPrune(), dbRestore(), dbStats(), dbVerify(), getFallbackBackupDir() (+7 more)

### Community 173 - "steps"
Cohesion: 0.34
Nodes (16): steps, steps, steps, E2E_ADMIN_PASSWORD_FILE, steps, steps, continue-on-error, env (+8 more)

### Community 174 - "package-cli"
Cohesion: 0.20
Nodes (11): arch, package-cli, include, strategy, if, name, needs, runs-on (+3 more)

### Community 179 - "forecaster.rs"
Cohesion: 0.13
Nodes (23): calculate_prediction_confidence(), calculate_trend_direction(), calculate_trend_strength(), calculate_trend_threshold(), EMA_PREDICTOR_LOOKBACK, estimate_time_to_threshold(), FLOAT_EPSILON, ForecastCadenceState (+15 more)

### Community 180 - "MessageBufferSync"
Cohesion: 0.15
Nodes (9): Drain loop (`drainBufferedMessages`), 1. Durable MQTT message spool, Design summary, Minimal implementation approach, Proposed control states, Proposed Solution, Why this fits existing code patterns, getBufferStatusPayload() (+1 more)

### Community 181 - "anomaly/buffer.ts"
Cohesion: 0.12
Nodes (21): calculateSeverity(), createAnomalyAlert(), createId(), addToBuffer(), addValue(), getBufferStats(), getIQR(), getMAD() (+13 more)

### Community 182 - "decoders/index.ts"
Cohesion: 0.15
Nodes (11): DnsDecoder, RCODES, RECORD_TYPES, HttpDecoder, DecoderRegistry, getDecoderRegistry(), PacketMeta, ProtocolDecoder (+3 more)

### Community 183 - "setup_remote_access.sh"
Cohesion: 0.45
Nodes (14): check_requirements(), configure_cloud_server(), configure_cloud_sshd(), generate_ssh_key(), main(), print_banner(), print_error(), print_info() (+6 more)

### Community 184 - "batch_decoder.rs"
Cohesion: 0.22
Nodes (30): all_bits_set(), build_minimal_reading(), build_multi_batch(), build_single_batch(), decode_batch_to_json(), HEX, multi_reading_envelope(), nan_and_infinity_serialize_as_null() (+22 more)

### Community 185 - "AppMarketplaceModel"
Cohesion: 0.26
Nodes (4): MarketplaceImage, AppMarketplaceModel, TemplateRow, template

### Community 186 - "processing/anomaly/src/worker.rs"
Cohesion: 0.08
Nodes (14): AnomalyWorker, CHANNEL_CAP, export_baselines_inner(), process_feed_batch_inner(), worker_loop(), WorkItem, Clear, ExportBaselines (+6 more)

### Community 188 - "app.ts"
Cohesion: 0.15
Nodes (21): setHealthReporter(), agent, alertBus, gracefulShutdown(), hasSystemdWatchdog(), health, markFatalAndRecover(), stopWatchdog (+13 more)

### Community 189 - "install.sh"
Cohesion: 0.18
Nodes (23): build_rust_modules(), configure_mosquitto_file_auth(), generate_password(), generate_systemd_unit(), has_interactive_tty(), install_docker_if_needed(), install_mosquitto_if_needed(), install_rust_toolchain() (+15 more)

### Community 191 - "DeviceDrawer.vue"
Cohesion: 0.09
Nodes (22): addEntry(), assetPath, close(), copiedUuid, Device, emit, loadingPoints, metadataEntries (+14 more)

### Community 192 - "schema-drift-rule.model.ts"
Cohesion: 0.12
Nodes (11): DriftRuleRow, parseRow(), SchemaDriftRuleModel, ADVANCED_DRIFT_DEFAULTS, DriftOptionsInner, SENSITIVITY_LEVELS, SENSITIVITY_PRESETS, SensitivityFields (+3 more)

### Community 193 - "ActivityEvent"
Cohesion: 0.20
Nodes (4): ActivityEvent, EventRing, PaginatedResult, PointsCache

### Community 194 - "modules/anomaly/src/fusion.rs"
Cohesion: 0.23
Nodes (7): ALL_METHODS, DEFAULT_FUSION_THRESHOLD, default_weights(), FusionResult, HARD_DETECTORS, run_fusion(), SOFT_DETECTORS

### Community 195 - "pipeline/mod.rs"
Cohesion: 0.12
Nodes (10): check_unsupported_features(), chunks_to_items(), DispatchBudget, epoch_ms(), PipelineStats, PipelineStatsSnapshot, run_pipeline(), unsupported_feature_detection_clean_binding() (+2 more)

### Community 196 - "handleServiceMenu"
Cohesion: 0.13
Nodes (20): addService(), approveImageUpdate(), cloneService(), confirmRemoveService(), deployTemplate(), deployTemplateAsNewApp(), emptyService(), envToRows() (+12 more)

### Community 197 - "overrides"
Cohesion: 0.14
Nodes (14): overrides, brace-expansion, @grpc/grpc-js, handlebars, ip-address, jsrsasign, path-to-regexp, picomatch (+6 more)

### Community 198 - "src/api/network.ts"
Cohesion: 0.03
Nodes (64): express, getCaptureEngine(), getDockerPortBindings(), getFirewall(), getHealthPayload(), getHealthReportPayload(), getHealthReportSafe(), getLifecycleStateSafe() (+56 more)

### Community 199 - "server.rs"
Cohesion: 0.11
Nodes (21): disk_error(), disk_loop(), broadcast_frame(), CLIENT_STALL_TIMEOUT, client_state_queue_and_shed(), ClientState, COALESCE_MAX_BYTES, COALESCE_MAX_MSGS (+13 more)

### Community 200 - "docker"
Cohesion: 0.17
Nodes (12): name, needs, permissions, runs-on, docker, publish, permissions, contents (+4 more)

### Community 201 - "steps"
Cohesion: 0.30
Nodes (12): steps, steps, steps, id, if, name, run, shell (+4 more)

### Community 202 - "CircularBuffer"
Cohesion: 0.19
Nodes (8): CircularBuffer, test_basic_add_and_stats(), test_circular_wrap(), test_mad(), test_median_even(), test_median_odd(), test_recent_values(), test_reset_flag()

### Community 203 - "capture.ts"
Cohesion: 0.15
Nodes (10): ArpPacketInfo, CaptureFilter, CaptureStatus, IP_PROTOCOL_NAMES, ParsedCapturePayload, WELL_KNOWN_PORTS, FramedMessage, ProtocolFramer (+2 more)

### Community 204 - "jobs/monitor.ts"
Cohesion: 0.43
Nodes (5): CloudJob, JobsConfig, JobsOptions, JobStatusUpdate, JobDocument

### Community 205 - "bindgen_prelude"
Cohesion: 0.08
Nodes (19): server_err(), backpressure_rejects_when_full(), batch_sender_requires_start(), disk_mode_lifecycle(), eviction_stats_format(), free_port_path(), get_stats_format(), memory_mode_lifecycle() (+11 more)

### Community 206 - "noop/mod.rs"
Cohesion: 0.07
Nodes (19): item_to_input(), always_connected(), block_on(), connect_disconnect_are_noop(), deliver_confirms_each_item(), deliver_empty_batch(), deliver_reports_correct_byte_count(), name_and_type() (+11 more)

### Community 207 - "load"
Cohesion: 0.40
Nodes (11): buildAdvancedConfig(), cleanPorts(), confirmDeployTarget(), deploy(), load(), parseLines(), rowsToEnv(), saveAppDetails() (+3 more)

### Community 208 - "Iotistica Agent"
Cohesion: 0.09
Nodes (23): Admin UI, Admin UI, Agent, Agent Startup Phases, Architecture, CLI (`iotctl`), Cloud-connected, Data Publishing Formats (+15 more)

### Community 209 - "AlertManager"
Cohesion: 0.16
Nodes (5): AlertManager, hash16(), AlertManager, AnomalyAlert, AnomalySeverity

### Community 210 - "crates/adapters/opcua/src/lib.rs"
Cohesion: 0.11
Nodes (17): check_session_alive(), do_connect(), do_subscribe_arc(), do_teardown(), encode_batch(), MAX_RECONNECT_DELAY, MIN_RECONNECT_DELAY, NodeConfig (+9 more)

### Community 211 - "🔐 MQTTS/TLS Setup"
Cohesion: 0.09
Nodes (22): 1. Generate CA Certificate (Self-Signed), 2. Configure Mosquitto Broker, 3. Store CA Certificate in API Database, 4. Verify API Sends CA Certificate, 5. Agent Applies TLS Options, Architecture Flow, Check Agent Database, Check Agent Logs (+14 more)

### Community 212 - "buffer/mod.rs"
Cohesion: 0.05
Nodes (80): AdmissionDecision, BufferError, Corruption, Json, Migration, Sqlite, BufferRecord, BufferStats (+72 more)

### Community 214 - "graphify.yml"
Cohesion: 0.09
Nodes (22): concurrency, cancel-in-progress, group, env, GRAPHIFY_OUT, jobs, update-graph, name (+14 more)

### Community 215 - "PointNameCatalog"
Cohesion: 0.18
Nodes (6): baseKey(), PointNameCatalog, scopeRawName(), attachIdentity(), createPointNameNormalizationInterceptor(), pointNameNormalizationInterceptor()

### Community 216 - "doAction"
Cohesion: 0.67
Nodes (4): actionKey(), doAction(), isInFlight(), isServiceBusy()

### Community 217 - "activity/mod.rs"
Cohesion: 0.10
Nodes (26): compression_baseline_ignored(), CompressionInput, EVICTION_HEADROOM, fast_parse2(), fast_parse3(), fast_parse4(), HISTORY_WINDOW_MS, is_leap() (+18 more)

### Community 218 - "schema-drift.ts"
Cohesion: 0.31
Nodes (9): formatValue(), humanMs(), KNOWN_FIELDS, OPERATOR_FIELDS, printConfig(), schemaDriftGet(), schemaDriftResetAdvanced(), schemaDriftSet() (+1 more)

### Community 219 - "package"
Cohesion: 0.20
Nodes (10): arch, deb_arch, package, include, name, needs, runs-on, strategy (+2 more)

### Community 221 - "drift-labels.ts"
Cohesion: 0.36
Nodes (5): cleanDriftFieldName(), cleanProtocolPipeName(), KNOWN_DEVICE_ACRONYMS, prettifyDriftDeviceId(), stripFieldDevicePrefix()

### Community 223 - "version"
Cohesion: 0.22
Nodes (9): version, on, push, workflow_dispatch, tags, description, required, type (+1 more)

### Community 224 - "socket.ts"
Cohesion: 0.14
Nodes (6): PublishMode, isRecord(), loadSocketConfig(), SocketDestinationConfig, SocketPublishClient, SocketPublishPlugin

### Community 225 - "BacnetPropertyId"
Cohesion: 0.22
Nodes (9): BacnetPropertyId, DESCRIPTION, MODEL_NAME, OBJECT_LIST, OBJECT_NAME, PRESENT_VALUE, PRIORITY_ARRAY, UNITS (+1 more)

### Community 226 - "connectLogs"
Cohesion: 0.25
Nodes (8): clearLogs(), connectLogs(), fullApp(), openAppLogs(), openLogs(), parseLogLine(), switchService(), toggleFollow()

### Community 227 - "publish.ts"
Cohesion: 0.42
Nodes (9): getFlag(), hasFlag(), normalizeTopicsForDisplay(), parseCsv(), publishDestinationsList(), publishMqttAdd(), publishSubscriptionsAdd(), publishSubscriptionsList() (+1 more)

### Community 228 - "build"
Cohesion: 0.25
Nodes (8): name, needs, outputs, runs-on, build, agent_version, cli_version, sha_short

### Community 229 - "docker"
Cohesion: 0.25
Nodes (8): name, needs, permissions, runs-on, docker, actions, contents, security-events

### Community 230 - "jobs"
Cohesion: 0.20
Nodes (8): concurrency, cancel-in-progress, group, env, FORCE_JAVASCRIPT_ACTIONS_TO_NODE24, jobs, name, build-deb.sh script

### Community 231 - "asset-preview.ts"
Cohesion: 0.10
Nodes (24): getAdapterManager(), AssetMetricModel, AssetModel, asRule(), assetConfirmRequestSchema, assetPreviewRequestSchema, Binding, bindingOwner() (+16 more)

### Community 232 - "IngestionBatch"
Cohesion: 0.09
Nodes (20): BatchSink, QueueDepth, sink_error_display(), SinkError, Cancelled, Closed, Full, SinkStats (+12 more)

### Community 233 - "JobStatus"
Cohesion: 0.25
Nodes (8): JobStatus, CANCELED, FAILED, IN_PROGRESS, QUEUED, REJECTED, SUCCEEDED, TIMED_OUT

### Community 234 - "connectWs"
Cohesion: 0.24
Nodes (13): cancelPacketFlush(), captureWsUrl(), clearCapture(), connectWs(), disconnectWs(), formatCaptureInterface(), handleInterfaceChange(), loadInterfaces() (+5 more)

### Community 235 - "modules/anomaly/src/detectors/mod.rs"
Cohesion: 0.08
Nodes (13): DEFAULT_MAD_EPSILON, DEFAULT_MAD_RELATIVE_EPSILON, DEFAULT_STDDEV_EPSILON, DEFAULT_STDDEV_RELATIVE_EPSILON, Detector, DetectorRegistry, expected_range_override(), MIN_DB_BASELINE_SAMPLES (+5 more)

### Community 236 - "@playwright/test"
Cohesion: 0.10
Nodes (4): pages, mockApi(), adminPassword, @playwright/test

### Community 237 - "api/mqtt.ts"
Cohesion: 0.13
Nodes (16): BrokerMetrics, BrokerStatus, CompressionSnapshot, FlatTopic, HistoryEntry, HistoryListEntry, mqttApi, MqttBroker (+8 more)

### Community 238 - "resolveState"
Cohesion: 0.33
Nodes (6): resolveState(), stateColor(), stateLabel(), summaryForApp(), totalRunning, totalStopped

### Community 239 - "🔍 Protocol Discovery"
Cohesion: 0.29
Nodes (7): Best Practices, Configuration, Discovered Device Storage, Discovery Features, Discovery Schedule, 🔍 Protocol Discovery, Two-Phase Discovery Architecture

### Community 240 - "version"
Cohesion: 0.33
Nodes (6): version, tag, version, name, outputs, runs-on

### Community 241 - "EngineInner"
Cohesion: 0.17
Nodes (6): create_alert(), EngineInner, get_methods_to_run(), is_uuid_like(), strip_endpoint_prefix(), strip_system_prefix()

### Community 243 - "OPC-UA Adapter"
Cohesion: 0.11
Nodes (18): CAN Bus Adapter (Planned), Configuration, Data Scaling, Database Configuration, Error Handling, File Locations, Key Features, Named Pipe Integration (+10 more)

### Community 244 - "Modbus TCP/RTU Adapter"
Cohesion: 0.12
Nodes (17): Batch Read Optimization, Concurrency Protection, Configuration, Data Quality Indicators, Data Types & Byte Ordering, Error Handling Examples, External Timeout Wrapper, File Locations (+9 more)

### Community 245 - "Iotistic Agent: Feature Overview"
Cohesion: 0.12
Nodes (17): 10) Update And Maintenance Workflows, 11) Observability And Diagnostics, 12) Simulation And Testing Support, 13) Extensibility, 1) Device Onboarding And Lifecycle, 2) Application And Service Management, 3) Industrial And IoT Protocol Coverage, 4) Data Collection And Telemetry (+9 more)

### Community 246 - "ref_node_assert"
Cohesion: 0.08
Nodes (16): mergePinnedDataExplorerPoints(), builtInTabs, DataExplorerTabs, restoreDataExplorerTabs(), snapshot, config, good, id() (+8 more)

### Community 247 - "cleanup.sh"
Cohesion: 0.70
Nodes (4): ok(), cleanup.sh script, skip(), warn()

### Community 248 - "smoke.sh"
Cohesion: 0.70
Nodes (4): auth(), fail(), smoke.sh script, step()

### Community 249 - "DiscoveredDevice"
Cohesion: 0.05
Nodes (12): modbus-serial@^8.0.17, modbus-serial, DiscoveryBlocklistModel, DiscoveryStore, BaseDiscovery, ModbusDiscovery, MqttDiscovery, collectAtLevel() (+4 more)

### Community 250 - "upload-azure"
Cohesion: 0.40
Nodes (5): upload-azure, if, name, needs, runs-on

### Community 251 - "test-provisioning-skip.sh"
Cohesion: 0.90
Nodes (4): check_provisioning_status(), reset_provisioning(), test-provisioning-skip.sh script, simulate_provisioning()

### Community 252 - "opcua/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 253 - "SKILL.md"
Cohesion: 0.13
Nodes (14): Admin UI, Authenticate and call API, Build, CLI via docker exec, Deploy, Full smoke test, Gotchas, Key API endpoints (+6 more)

### Community 254 - "bacnet/discovery.ts"
Cohesion: 0.10
Nodes (16): bacstack@^0.0.1-beta.14, bacstack, BACNET_INPUT_OBJECT_TYPES, BACNET_OBJECT_TYPES, BACNET_POSSIBLY_COMMANDABLE_OBJECT_TYPES, BACNET_UNITS_CODE_TO_NAME, BACNET_UNITS_SYMBOLS, BACnetArrayElement (+8 more)

### Community 255 - ".record_impl"
Cohesion: 0.29
Nodes (3): is_leap(), ms_to_iso(), RecordParams

### Community 256 - "point-identity-catalog.ts"
Cohesion: 0.08
Nodes (28): CANONICAL_ADDRESS_VERSION, ConfiguredPointVerifier, EndpointRow, isVerifierEvidence(), VerifierEvidence, MAX_MQTT_FIELD_IDENTITIES, resolveMqttConfiguredFields(), AliasRow (+20 more)

### Community 257 - "src/api/ml-datasets.ts"
Cohesion: 0.12
Nodes (15): DatasetResponse, isValidPointKey(), mlDatasetsRouter, normalizeAndDedupKeys(), normalizePointKey(), VALID_MISSING_VALUES, VALID_NORMALIZATIONS, VALID_OUTLIER_METHODS (+7 more)

### Community 258 - "processing/anomaly/src/detectors/mod.rs"
Cohesion: 0.09
Nodes (12): DEFAULT_MAD_EPSILON, DEFAULT_MAD_RELATIVE_EPSILON, DEFAULT_STDDEV_EPSILON, DEFAULT_STDDEV_RELATIVE_EPSILON, Detector, DetectorRegistry, expected_range_override(), MIN_DB_BASELINE_SAMPLES (+4 more)

### Community 259 - "🔀 IPC Pub/Sub Routing"
Cohesion: 0.15
Nodes (13): Alarm forwarder — BAD quality only across all protocols, Analytics sink — all protocols, light 500 ms throttle, Architecture, AWS sink — OPC-UA, exclude noisy test device, cap at 200 points/message, Azure sink — Modbus temperature/humidity, GOOD quality, 5 s throttle, Connection Lifecycle, Dashboard — GOOD quality only, named devices, multi-protocol, Examples (+5 more)

### Community 260 - "jobs"
Cohesion: 0.14
Nodes (14): if, name, needs, runs-on, jobs, e2e, package-agent, test (+6 more)

### Community 261 - "ipc/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 262 - "Iotistica Agent — Troubleshooting"
Cohesion: 0.15
Nodes (8): Admin UI not reachable, Agent fails to start — module not found, Check agent status, Check first-run setup status, Iotistica Agent — Troubleshooting, Port 1883 conflict (Mosquitto), Reinstall / upgrade, Useful log commands

### Community 265 - "processing/anomaly/src/forecaster.rs"
Cohesion: 0.13
Nodes (23): calculate_prediction_confidence(), calculate_trend_direction(), calculate_trend_strength(), calculate_trend_threshold(), EMA_PREDICTOR_LOOKBACK, estimate_time_to_threshold(), FLOAT_EPSILON, ForecastCadenceState (+15 more)

### Community 266 - "publish/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 275 - "DevicesPanel.vue"
Cohesion: 0.09
Nodes (20): activeProtocol, bulkDisable(), bulkDisabling, bulkEnable(), bulkEnabling, columns, deleting, Device (+12 more)

### Community 276 - "no_detection"
Cohesion: 0.10
Nodes (9): DEFAULT_RATE_CHANGE_THRESHOLD_PERCENT, PERCENT_SCALE, RATE_CHANGE_EPSILON, RateChangeDetector, no_detection(), DEFAULT_RATE_CHANGE_THRESHOLD_PERCENT, PERCENT_SCALE, RATE_CHANGE_EPSILON (+1 more)

### Community 278 - "analytics/anomaly/device-state.ts"
Cohesion: 0.27
Nodes (11): extractRawDeviceState(), extractStateField(), fallbackStateForProtocol(), FAULT_TOKENS, IDLE_TOKENS, normalizeDeviceState(), normalizeNumericState(), normalizeStringState() (+3 more)

### Community 279 - "ingestion/ipc/src/consumer.rs"
Cohesion: 0.09
Nodes (9): BatchPayload, ConsumerConfig, IpcConsumerConfig, JsBatchSink, NativeIpcConsumer, STATE_CONNECTED, STATE_CONNECTING, STATE_DISCONNECTED (+1 more)

### Community 288 - "Main Functions"
Cohesion: 0.20
Nodes (10): API Reference, Events, `executeStep(step, options?): Promise<void>`, `getCurrentApps(): Promise<InstancedAppState>`, `getRequiredSteps(currentApps, targetApps, keepImages?, keepVolumes?, force?): Promise<CompositionStep[]>`, `getState(): Promise<AppState>`, `getTargetApps(): Promise<TargetApps>`, `initialized(): Promise<void>` (+2 more)

### Community 290 - "🔄 Cloud Sync Reliability"
Cohesion: 0.25
Nodes (8): Circuit Breaker Protection, 🔄 Cloud Sync Reliability, Combined Protection, Configuration, Error Counter Capping, Monitoring, Request Deduplication, Utilities

### Community 291 - "MessageBufferModel"
Cohesion: 0.20
Nodes (3): mapRow(), MessageBufferModel, native()

### Community 292 - "Unified Event System"
Cohesion: 0.13
Nodes (14): API endpoints (`src/api/events.ts`), Codebase Intelligence and Token Optimization, Convenience helper, Database / migrations, End-of-task maintenance, Event sources, Frontend, graphify (+6 more)

### Community 293 - "verify_ci"
Cohesion: 0.22
Nodes (9): verify_ci, promote_latest, sha, actions, name, needs, outputs, permissions (+1 more)

### Community 294 - "mqtt/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 295 - "IoTistic CPU profiling — Raspberry Pi to Windows"
Cohesion: 0.25
Nodes (7): 1. On Raspberry Pi: verify watchdog is off, 2. On Raspberry Pi: create profiler script (once), 3. On Raspberry Pi: enable Inspector and capture, 4. On Windows PowerShell: copy to Downloads, 5. On Windows: verify and upload, 6. Restore watchdog after testing, IoTistic CPU profiling — Raspberry Pi to Windows

### Community 296 - "NativeBufferStore"
Cohesion: 0.15
Nodes (6): checkpoint_if_due(), delete_ids_chunked(), delete_oldest_impl(), increment_metric(), is_critical(), NativeBufferStore

### Community 297 - "ewma.rs"
Cohesion: 0.15
Nodes (7): CACHE_MAX_SIZE, DEFAULT_EWMA_ALPHA, DEFAULT_EWMA_THRESHOLD, EVICTION_FRACTION, EVICTION_THRESHOLD, EWMADetector, EwmaState

### Community 298 - "state-snapshot-unification.test.ts"
Cohesion: 0.11
Nodes (9): dest, fs, names, path, root, source, sampleApps, sampleConfig (+1 more)

### Community 300 - "AdapterInitializer"
Cohesion: 0.16
Nodes (12): Callback Wiring, Event-Driven Reload (`src/init/adapters.ts`), Events Listened (set up in `setupEndpointAutoReloadListener()`), Fixed: IPC clients=0 on Fresh Container, Fixes Applied, Full Reload (`_fullReload()`), Root Cause — Race Between discovery-complete and reconciliation-complete, Startup Sequence (`src/init/features.ts`) (+4 more)

### Community 301 - "commands/license.ts"
Cohesion: 0.52
Nodes (6): licenseActivate(), licenseApplyToken(), licenseStatus(), licenseTrial(), post(), printStatus()

### Community 303 - "GitHub Actions → Raspberry Pi deployment"
Cohesion: 0.29
Nodes (6): 1. Prepare the Raspberry Pi, 2. Get the Pi's SSH host key fingerprint, 3. Configure GitHub Actions secrets, 4. Deploy with the Windows self-hosted runner, 5. Verify and troubleshoot, GitHub Actions → Raspberry Pi deployment

### Community 304 - "PULL_REQUEST_TEMPLATE.md"
Cohesion: 0.29
Nodes (6): Notes, Screenshots, Summary, Testing, Type of change, What to review

### Community 305 - "env"
Cohesion: 0.29
Nodes (7): CI_WORKFLOW, GH_REPO, GH_TOKEN, RELEASE_BRANCH, RELEASE_TAG, env, env

### Community 306 - "arc"
Cohesion: 0.06
Nodes (14): map_err(), NativeBufferStore, BatchConfig, BatchResult, BatchTiming, core_err(), DatasetConfig, from_core_result() (+6 more)

### Community 308 - "confidence-policy.ts"
Cohesion: 0.39
Nodes (4): unitCheck(), assessUnitConfidence(), UNIT_PROVENANCE_CONFIDENCE, UnitProvenance

### Community 309 - "src/api/events.ts"
Cohesion: 0.08
Nodes (18): ALERT_THRESHOLDS, escalateSeverity(), IncidentCorrelator, SEVERITY_RANK, AgentAlertRow, AgentEventRow, AgentIncidentRow, EventSource (+10 more)

### Community 310 - "marketplace-categories.model.ts"
Cohesion: 0.31
Nodes (4): getMarketplaceCategories(), CategoryRow, MarketplaceCategoriesModel, MarketplaceCategory

### Community 311 - "MetadataModel"
Cohesion: 0.18
Nodes (9): MetadataModel, cacheKey(), clearDiscoveryCache(), computeStructuralHash(), DiscoveryCache, DiscoveryCacheEntry, FolderCacheEntry, getDiscoveryCache() (+1 more)

### Community 312 - "TerminalView.vue"
Cohesion: 0.14
Nodes (15): CLI_COMMANDS, Cmd, CmdGroup, cmdSearch, connect(), ConnState, connState, containerEl (+7 more)

### Community 313 - "device_state.rs"
Cohesion: 0.23
Nodes (15): fallback_for_protocol(), FAULT_TOKENS, IDLE_TOKENS, normalize_device_state(), normalize_numeric(), normalize_string(), RUNNING_TOKENS, test_bacnet_specific() (+7 more)

### Community 314 - "cgroups.sh"
Cohesion: 0.83
Nodes (3): die(), say(), cgroups.sh script

### Community 315 - "services"
Cohesion: 0.50
Nodes (3): command, services, agent

### Community 316 - "Security Policy"
Cohesion: 0.50
Nodes (3): Reporting a Vulnerability, Security Policy, Supported Versions

### Community 317 - "PointDetailsDrawer.vue"
Cohesion: 0.13
Nodes (9): close(), emit, Point, pointName(), props, resolveDisabledReason, resolveModalOpen, resolveTarget (+1 more)

### Community 320 - "ActivityMonitorCore"
Cohesion: 0.13
Nodes (14): ActivityMonitorCore, CompressionSnapshot, filtered_metrics(), flush_timestamp_override(), LastSeenEntry, make_record_params(), PaginationOpts, quality_filters_and_stats_include_data_quality_without_double_counting() (+6 more)

### Community 322 - "core/manager.ts"
Cohesion: 0.03
Nodes (33): AccumulatedFeature, MAX_BATCH_BYTES, MlDtype, MlFeaturePayload, OFFLINE_BUFFER_TIERS, PayloadFormat, ProtocolMessage, PublishPayload (+25 more)

### Community 323 - "modules/anomaly/src/detectors/mad.rs"
Cohesion: 0.08
Nodes (9): DEFAULT_MAD_THRESHOLD, MAD_SCALE_FACTOR, MADDetector, DEFAULT_MAD_THRESHOLD, MAD_SCALE_FACTOR, MADDetector, scale_aware_epsilon(), DEFAULT_ZSCORE_THRESHOLD (+1 more)

### Community 325 - "points/catalog.ts"
Cohesion: 0.18
Nodes (12): Backend limitations and follow-up, Point picker identity limitations, PointCatalogEntry, pointCatalogRouter, computeProvisionalPointId(), computeShortHash(), naturalKey(), RFC-4122 (+4 more)

### Community 327 - "OpcuaPerfMonitor"
Cohesion: 0.20
Nodes (4): batchStats(), EndpointCounters, OpcuaPerfMonitor, rate()

### Community 328 - "IPC Core — Shared Rust Crate"
Cohesion: 0.20
Nodes (9): `BatchSender`, Cargo Workspace, Cross-Addon Pointer Bridge, Data Flow, IPC Core — Shared Rust Crate, Key Types (`modules/ipc-core/src/lib.rs`), Overview, Purpose (+1 more)

### Community 330 - "DecodedPacket"
Cohesion: 0.32
Nodes (6): DecodedPacket, CONNACK_CODES, MqttDecoder, PACKET_TYPES, readMqttString(), readRemainingLength()

### Community 331 - "publish-destinations.model.ts"
Cohesion: 0.13
Nodes (14): getSettings(), AgentModel, AgentRow, DestinationType, PublishDestinationRecord, PublishDestinationRow, decryptData(), decryptDeviceRecord() (+6 more)

### Community 332 - "opcua/adapter.ts"
Cohesion: 0.03
Nodes (62): zod, EndpointRow, bacnetObjectTypes, discoveryPointKey(), mergeDiscoveredPoints(), pLimit(), BACnetReadResult, OBJECT_TYPE_MAP (+54 more)

### Community 333 - "normalizeSourceSystem"
Cohesion: 0.25
Nodes (3): UnitCatalog, normalizeSourceSystem(), Logger

### Community 337 - "write_reading_json"
Cohesion: 0.29
Nodes (7): BufReader, BufReader<'a>, write_json_escaped(), write_json_key_str(), write_json_number(), write_opt_field(), write_reading_json()

### Community 338 - "Connection"
Cohesion: 0.17
Nodes (10): AdmissionDecision, BufferStats, can_accept_impl(), epoch_ms(), get_metric(), get_stats_impl(), has_column(), rand_hex() (+2 more)

### Community 339 - "MqttUserModel"
Cohesion: 0.27
Nodes (4): MqttUser, MqttUserModel, MqttUserRow, parseRow()

### Community 340 - "CircularBuffer"
Cohesion: 0.19
Nodes (8): CircularBuffer, test_basic_add_and_stats(), test_circular_wrap(), test_mad(), test_median_even(), test_median_odd(), test_recent_values(), test_reset_flag()

### Community 341 - "validation.ts"
Cohesion: 0.23
Nodes (10): isEmpty(), isObject(), checkBooleanish(), checkFalsey(), CheckIntOptions, checkTruthy(), FALSEY, TRUTHY (+2 more)

### Community 344 - "device.model.ts"
Cohesion: 0.14
Nodes (6): DeviceModel, good, MockClient, start(), tick(), waitForCount()

### Community 347 - "processing/anomaly/src/detectors/cusum.rs"
Cohesion: 0.15
Nodes (7): CACHE_MAX_SIZE, CUSUMDetector, CusumState, DEFAULT_CUSUM_SLACK_FACTOR, DEFAULT_CUSUM_THRESHOLD, EVICTION_FRACTION, EVICTION_THRESHOLD

### Community 349 - "opcua-decoder.unit.spec.ts"
Cohesion: 0.13
Nodes (13): ALLOWED_CHUNKS, CONNECTION_MSG_TYPES, MESSAGE_TYPE_NAMES, MIN_MESSAGE_SIZES, OpcuaDecoderConfig, STATUS_CODE_NAMES, buildAbort(), buildERR() (+5 more)

### Community 350 - "EngineInner"
Cohesion: 0.18
Nodes (6): calculate_severity(), DEFAULT_RATE_CHANGE_THRESHOLD_PERCENT, generate_severity_reason(), create_alert(), EngineInner, get_methods_to_run()

### Community 352 - "devDependencies"
Cohesion: 0.20
Nodes (10): devDependencies, @playwright/test@^1.65.0, typescript@^5.7.2, vite@^6.0.11, @vitejs/plugin-vue@^5.2.1, vue-tsc@^2.2.0, typescript, vite (+2 more)

### Community 353 - "Transport Switch Buffering Review"
Cohesion: 0.15
Nodes (13): 2. Durable endpoint telemetry spool with claim-before-publish semantics, 3. Durable CloudSync report queue, 4. In-memory MQTT pending publish queue, 5. Cloud log buffering and disk spool, Bottom Line, CloudSync state reports, Current State Transport Flow, Gap During Transport Switching (+5 more)

### Community 354 - "jobs/types.ts"
Cohesion: 0.11
Nodes (17): ActionCommandInputSchema, ActionHandlerInputSchema, ActionType, RUN_COMMAND, RUN_HANDLER, JobActionSchema, JobCondition, JobConditionSchema (+9 more)

### Community 355 - "configured-points.ts"
Cohesion: 0.28
Nodes (12): ConfiguredPointRow, ConfiguredPointWithSource, findAssociatedDevice(), getAllConfiguredPointsCached(), getConfiguredPointRows(), getConfiguredPointsPaginated(), identityLabel(), isDeferred() (+4 more)

### Community 356 - "instant"
Cohesion: 0.16
Nodes (10): BatchSender, WriteMsg, Batch, Data, Stop, BatchSender, WriteMsg, Batch (+2 more)

### Community 357 - "watchdog.ts"
Cohesion: 0.22
Nodes (10): execFileAsync, HealthCheckFn, HealthCheckResult, normalizeHealthResult(), notifyReady(), notifySystemd(), sendNotification(), WatchdogCallbacks (+2 more)

### Community 358 - "VolumeImpl"
Cohesion: 0.19
Nodes (4): ComposeVolumeConfig, DockerVolumeConfig, Volume, VolumeImpl

### Community 361 - "anomaly/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 362 - "disk.rs"
Cohesion: 0.22
Nodes (9): DISK_CAP, insert_and_replay_cycle(), open_disk(), open_disk_creates_table_and_wal(), quota_enforcement(), reopen_preserves_data(), source_partitioning(), temp_db_path() (+1 more)

### Community 364 - "processing/anomaly/src/types.rs"
Cohesion: 0.12
Nodes (18): AlertOutput, BaselineExport, BatchResult, CompositeBaseline, DataPointInput, DetectionResult, DetectorBaseline, EngineOptions (+10 more)

### Community 365 - "schema-drift-rule-template.model.ts"
Cohesion: 0.35
Nodes (4): DriftRuleTemplate, parseRow(), SchemaDriftRuleTemplateModel, TemplateRow

### Community 366 - "modules/anomaly/src/types.rs"
Cohesion: 0.11
Nodes (18): AlertOutput, BaselineExport, BatchResult, CompositeBaseline, DataPointInput, DetectionResult, DetectorBaseline, EngineOptions (+10 more)

### Community 367 - "framing.rs"
Cohesion: 0.25
Nodes (14): control_frame_detection(), CONTROL_MARKER, empty_frames_between_delimiters_skipped(), empty_input(), FrameReader, is_control_frame(), memchr_find(), memchr_single() (+6 more)

### Community 368 - "processing/anomaly/src/detectors/ewma.rs"
Cohesion: 0.15
Nodes (7): CACHE_MAX_SIZE, DEFAULT_EWMA_ALPHA, DEFAULT_EWMA_THRESHOLD, EVICTION_FRACTION, EVICTION_THRESHOLD, EWMADetector, EwmaState

### Community 369 - "points/index.ts"
Cohesion: 0.15
Nodes (21): CatalogMetrics, getPointNameCatalog(), InternalMapping, resetPointNameCatalogForTests(), ProtocolMessage, buildNameFromTemplate(), buildNormalizedPointName(), COMBINING_MARKS (+13 more)

### Community 370 - "seasonality.rs"
Cohesion: 0.33
Nodes (9): get_minimum_samples(), get_time_slot(), get_time_slot_count(), test_day_night(), test_hourly(), test_minimum_samples(), test_none_returns_minus_one(), test_slot_counts() (+1 more)

### Community 371 - "apiRequest"
Cohesion: 0.24
Nodes (15): devicesList(), discover(), endpointsClean(), formatConnection(), isModbusDiscoveryTarget(), parseConnectionValue(), humanBytes(), pipelineAdd() (+7 more)

### Community 372 - "Inner"
Cohesion: 0.21
Nodes (5): CompressionSnapshot, Inner, LastSeenEntry, QualityBucket, strip_pipe_suffix()

### Community 375 - "TopicTree.vue"
Cohesion: 0.20
Nodes (6): collapsedSet, emit, localCollapsed, props, sorted, toggle()

### Community 376 - "compilerOptions"
Cohesion: 0.22
Nodes (8): compilerOptions, module, moduleResolution, noEmit, strict, target, types, include

### Community 377 - "scripts"
Cohesion: 0.33
Nodes (6): scripts, build, dev, preview, test:e2e, test:e2e:ui

### Community 378 - "insert_record"
Cohesion: 0.40
Nodes (4): BufferInner, EnqueueInput, get_ttl_hours(), insert_record()

### Community 379 - "shared/http-client.ts"
Cohesion: 0.18
Nodes (4): CompressionStats, HttpClientOptions, HttpError, HttpResponse

### Community 380 - "test-napi-consumer.cjs"
Cohesion: 0.28
Nodes (15): addon, check(), createMockServer(), main(), net, path, testBatchDelivery(), finish() (+7 more)

### Community 381 - "processing/anomaly/src/device_state.rs"
Cohesion: 0.23
Nodes (15): fallback_for_protocol(), FAULT_TOKENS, IDLE_TOKENS, normalize_device_state(), normalize_numeric(), normalize_string(), RUNNING_TOKENS, test_bacnet_specific() (+7 more)

### Community 382 - "write_reading_json"
Cohesion: 0.31
Nodes (8): BufReader, BufReader<'a>, decode_batch_to_json(), write_json_escaped(), write_json_key_str(), write_json_number(), write_opt_field(), write_reading_json()

### Community 384 - "build-legacy-addons.cjs"
Cohesion: 0.14
Nodes (13): allowed, args, cargo, cargoArgs, copies, debug, fs, legacy (+5 more)

### Community 386 - "middleware/network.ts"
Cohesion: 0.31
Nodes (9): getClientIP(), isLocalhost(), isPrivateNetwork(), LOCALHOST_IPS, networkSecurity(), normalizeIP(), PRIVATE_RANGES, SecurityMode (+1 more)

### Community 387 - "test-napi-server.cjs"
Cohesion: 0.30
Nodes (12): freePort(), fs, net, ok(), os, path, sleep(), testBatchSenderPtr() (+4 more)

### Community 388 - "asset-classification.ts"
Cohesion: 0.33
Nodes (8): AssetTypeMatch, ClassifiablePoint, classifyAsset(), options(), AssetSignal, AssetTemplate, DEFAULT_ASSET_TEMPLATES, normalizeSignal()

### Community 389 - "processing/anomaly/src/fusion.rs"
Cohesion: 0.23
Nodes (7): ALL_METHODS, DEFAULT_FUSION_THRESHOLD, default_weights(), FusionResult, HARD_DETECTORS, run_fusion(), SOFT_DETECTORS

### Community 390 - "asset-template.model.ts"
Cohesion: 0.26
Nodes (6): AssetSignalData, AssetTemplate, AssetTemplateModel, AssetTemplateRow, AssetTemplateSignals, rowToTemplate()

### Community 391 - "BACnetObjectType"
Cohesion: 0.20
Nodes (10): BACnetObjectType, ANALOG_INPUT, ANALOG_OUTPUT, ANALOG_VALUE, BINARY_INPUT, BINARY_OUTPUT, BINARY_VALUE, MULTI_STATE_INPUT (+2 more)

### Community 393 - "hashmap"
Cohesion: 0.23
Nodes (4): load_baselines(), save_baselines(), load_baselines(), save_baselines()

### Community 394 - "processing/anomaly/src/detectors/iqr.rs"
Cohesion: 0.27
Nodes (3): DEFAULT_IQR_MULTIPLIER, IQRDetector, SIGMOID_NORMALIZED_THRESHOLD

### Community 396 - "runtime-bridge/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 397 - "crates/adapters/opcua/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 399 - "ingestion/ipc/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 401 - "legacy-publish/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 402 - "processing/anomaly/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 403 - "destinations/mqtt/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 404 - "fusion.ts"
Cohesion: 0.12
Nodes (18): getMethodsToRun(), runDetectionMethods(), RunDetectionMethodsResult, runFusionDetection(), clearDetectorsState(), getAllDetectors(), getDetector(), DEFAULT_DETECTOR_WEIGHTS (+10 more)

### Community 407 - "modules/anomaly/src/confidence.rs"
Cohesion: 0.27
Nodes (10): binary_confidence(), exponential_confidence(), exponential_confidence_default(), sigmoid(), sigmoid_default(), test_binary_confidence(), test_exponential_clamped(), test_exponential_zero_threshold() (+2 more)

### Community 409 - ".get_latest_points_paginated_impl"
Cohesion: 0.29
Nodes (4): filtered_metrics(), PaginationOpts, quality_filters_and_stats_include_data_quality_without_double_counting(), record()

### Community 410 - "interfaces.ts"
Cohesion: 0.29
Nodes (7): systeminformation@^5.31.7, systeminformation, getFirewallInterfaceOptions(), getNetworkInterfaces(), NetworkInterfaceInfo, NetworkInterfaceOption, SystemMetrics

### Community 411 - "modules/anomaly/src/detectors/iqr.rs"
Cohesion: 0.27
Nodes (3): DEFAULT_IQR_MULTIPLIER, IQRDetector, SIGMOID_NORMALIZED_THRESHOLD

### Community 412 - "iotistica-runtime-engine"
Cohesion: 0.35
Nodes (11): iotistica-runtime-adapters, iotistica-runtime-core, iotistica-runtime-engine, iotistica-runtime-ingestion, iotistica-runtime-metrics, iotistica-runtime-node-bridge, iotistica-runtime-processing, iotistica-runtime-publishing (+3 more)

### Community 413 - "ActivityEvent"
Cohesion: 0.21
Nodes (5): ActivityEvent, event_ring_overflow(), EventRing, PaginatedResult, PointsCache

### Community 414 - "processing/anomaly/src/confidence.rs"
Cohesion: 0.31
Nodes (10): binary_confidence(), exponential_confidence(), exponential_confidence_default(), sigmoid(), sigmoid_default(), test_binary_confidence(), test_exponential_clamped(), test_exponential_zero_threshold() (+2 more)

### Community 415 - "SchemaViewer.vue"
Cohesion: 0.24
Nodes (7): JSONSchema, fieldCount, fields, flattenSchema(), props, SchemaField, TYPE_COLORS

### Community 416 - "infra.ts"
Cohesion: 0.43
Nodes (6): initContainerManager(), initDeviceAPI(), initializeConnections(), initializeMqttManager(), initializePublishTarget(), initInfrastructure()

### Community 417 - "processing/anomaly/src/seasonality.rs"
Cohesion: 0.33
Nodes (9): get_minimum_samples(), get_time_slot(), get_time_slot_count(), test_day_night(), test_hourly(), test_minimum_samples(), test_none_returns_minus_one(), test_slot_counts() (+1 more)

### Community 418 - "AgentState"
Cohesion: 0.25
Nodes (8): AgentState, BOOT, ERROR, INIT, READY, RUNNING, STOPPED, STOPPING

### Community 419 - "ModbusDataType"
Cohesion: 0.25
Nodes (8): ModbusDataType, BOOLEAN, FLOAT32, INT16, INT32, STRING, UINT16, UINT32

### Community 420 - "now_ms"
Cohesion: 0.22
Nodes (5): ExplorerHealth, now_ms(), OverviewCache, OverviewStats, quality_batch_recording()

### Community 422 - "container-security.ts"
Cohesion: 0.29
Nodes (5): ContainerSecurityPolicyError, DEFAULT_PIDS_LIMIT, hostConfigMatchesPolicy(), MAX_PIDS_LIMIT, ResolvedSecurityPolicy

### Community 424 - "modules/anomaly/src/lib.rs"
Cohesion: 0.31
Nodes (3): is_uuid_like(), strip_endpoint_prefix(), strip_system_prefix()

### Community 426 - "Destination Offline Buffer (src/publish/core/buffer.ts)"
Cohesion: 0.33
Nodes (6): Buffering trigger, Destination Offline Buffer (src/publish/core/buffer.ts), Flush concurrency, Key config (`MessageBufferSync`), Key files, Reconnect flush chain

### Community 428 - "What's in Rust (Production)"
Cohesion: 0.33
Nodes (6): 1. IPC Consumer → `ipc.node`, 2. Buffer Store → `publish.node`, 3. Publish Formatter → `publish.node`, 4. Activity Monitor → `publish.node`, What's in Rust (Production), getRustBufferStore()

### Community 429 - "🎯 Quick Start"
Cohesion: 0.40
Nodes (5): Anomaly Detection (Edge AI), CLI Tool - iotctl, Identifying assets, 🎯 Quick Start, Simulation Mode

### Community 430 - "processing/anomaly/src/alert.rs"
Cohesion: 0.40
Nodes (3): calculate_severity(), DEFAULT_RATE_CHANGE_THRESHOLD_PERCENT, generate_severity_reason()

### Community 431 - "IoTistica runtime — populated workspace (structural migration)"
Cohesion: 0.29
Nodes (6): Build the existing native addons, Build the future single bridge (status scaffold only), IoTistica runtime — populated workspace (structural migration), Layout, Next milestone, Verify on the development machine

### Community 432 - ".setLogLevel"
Cohesion: 0.50
Nodes (3): Dynamic Configuration Updates, How It Works, Supported Dynamic Updates

### Community 435 - "docker-image-usage.ts"
Cohesion: 0.47
Nodes (4): AppWithServices, DockerImageUsage, getDockerImageUsageByApp(), normalizeImageReference()

### Community 442 - "Relocation manifest"
Cohesion: 0.50
Nodes (3): Excluded compiled binaries, Relocation manifest, Root files

### Community 444 - "init.ts"
Cohesion: 0.05
Nodes (34): EventSource, compactedReaders, explorerMetrics, ipcReaders, monitoredReaders, DatasetAccumulatorEntry, DeviceIdentity, HostBinding (+26 more)

## Knowledge Gaps
- **148 isolated node(s):** `Permanent`, `Retryable`, `Uncertain`, `Serialization`, `UnknownFormat` (+143 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 4787 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **135 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `vue` connect `AppLayout.vue` to `AnomalyView.vue`, `ContainersView.vue`, `AssetsView.vue`, `SettingsView.vue`, `DeviceDrawer.vue`, `DataExplorer.vue`, `DestinationsView.vue`, `DiscoveryDrawer.vue`, `DriftRuleDrawer.vue`, `PointPickerModal.vue`, `EnergyTab.vue`, `SubscriptionDrawer.vue`, `UsersView.vue`, `MaintenanceTab.vue`, `AlertsView.vue`, `SourcesView.vue`, `CreateViewDrawer.vue`, `SubscriptionsView.vue`, `DashboardView.vue`, `MqttBrokerView.vue`, `data-explorer-point-key.ts`, `MarketplaceCatalog.vue`, `CaptureTab.vue`, `BackupsView.vue`, `PointsTable.vue`, `NetworkView.vue`, `OPCUABrowser.vue`, `MqttUsersTab.vue`, `SourceConnectionFields.vue`, `useSystemStats.ts`, `admin/package.json`, `containers.ts`, `MessageViewer.vue`, `DeviceDrawer.vue`, `api/mqtt.ts`, `DevicesPanel.vue`, `TerminalView.vue`, `PointDetailsDrawer.vue`, `TopicTree.vue`, `SchemaViewer.vue`?**
  _High betweenness centrality (0.124) - this node is a cross-community bridge._
- **Are the 4 inferred relationships involving `getDatabase()` (e.g. with `2. Verified implementation and baseline` and `4. Proposed internal catalog contract`) actually correct?**
  _`getDatabase()` has 4 INFERRED edges - model-reasoned connections that need verification._
- **What connects `Permanent`, `Retryable`, `Uncertain` to the rest of the system?**
  _148 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `IPublishClient` be split into smaller, more focused modules?**
  _Cohesion score 0.07557354925775979 - nodes in this community are weakly interconnected._
- **Why does `AgentLogger` connect `AgentLogger` to `QuarantineStore`, `IPublishClient`, `actions.ts`, `plugins/index.ts`, `BACnetDiscovery`, `core/index.ts`, `.warnSync`, `features.ts`, `plugins/index.ts`, `detectors.ts`, `.infoSync`, `CloudLogBackend`, `CloudMqttClient`, `anomaly/service.ts`, `Agent`, `licensing/service.ts`, `ContainerManager`, `container-manager.ts`, `capture.unit.spec.ts`, `DockerDriver`, `DevicePublish`, `containers/types.ts`, `getDatabase`, `memory.ts`, `OfflineQueue`, `AnomalyDetectionService`, `anomaly/types.ts`, `shared/types.ts`, `CloudSync`, `BaseOrchestratorDriver`, `FetchHttpClient`, `StateManager`, `commands/service.ts`, `BaseFeature`, `.discover`, `CaptureEngine`, `pipeline.service.ts`, `core/config.ts`, `jobs/types.ts`, `ConfigManager`, `BaseMqttClient`, `AgentFirewall`, `WireGuardManager`, `MessageBufferSync`, `anomaly/buffer.ts`, `app.ts`, `src/api/network.ts`, `capture.ts`, `jobs/monitor.ts`, `DiscoveredDevice`, `bacnet/discovery.ts`, `core/manager.ts`, `publish-destinations.model.ts`, `opcua/adapter.ts`, `CredentialManager`, `watchdog.ts`, `middleware/network.ts`, `fusion.ts`, `AzureIotClient`, `GcpIotClient`, `.setLogLevel`, `HealthArbiter`, `init.ts`?**
  _High betweenness centrality (0.079) - this node is a cross-community bridge._
- **Are the 4 inferred relationships involving `PublishManager` (e.g. with `Anomaly, persistence, publishing and views` and `Phase 2C-4: internal resolution`) actually correct?**
  _`PublishManager` has 4 INFERRED edges - model-reasoned connections that need verification._
- **Should `actions.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.022142233856893543 - nodes in this community are weakly interconnected._