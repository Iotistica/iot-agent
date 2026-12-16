# Graph Report - iot-agent  (2026-12-16)

## Corpus Check
- 810 files · ~756,316 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 17 file(s) not represented in the graph (top: (none) 11, .tmp-shm 2, .tmp-wal 2)

## Summary
- 10881 nodes · 24403 edges · 377 communities (305 shown, 72 thin omitted)
- Extraction: 92% EXTRACTED · 8% INFERRED · 0% AMBIGUOUS · INFERRED: 1848 edges (avg confidence: 0.86)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `833974ed`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- QuarantineStore
- init.ts
- actions.ts
- PublishManager
- AnomalyView.vue
- AppLayout.vue
- ContainersView.vue
- AssetsView.vue
- SettingsView.vue
- OPCUADeviceClient
- buffer.rs
- DeviceDrawer.vue
- ActivityMonitorBridge
- ModbusClient
- plugins/index.ts
- bacnet/discovery.ts
- NativeMqttPublishEngine
- core/index.ts
- volume-manager.ts
- DataExplorer.vue
- .warnSync
- opcua/adapter.ts
- DestinationsView.vue
- Publish Pipeline — Rust Migration Status
- EndpointModel
- SchemaDriftDetector
- consumer.rs
- logging/types.ts
- mod.rs
- DestinationConfigFields.vue
- LogsView.vue
- detectors.ts
- PointNameCatalog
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
- iptables.ts
- anomaly/service.ts
- Agent
- MaintenanceTab.vue
- AlertsView.vue
- license.unit.spec.ts
- lib/errors.ts
- SourcesView.vue
- package.json
- CreateViewDrawer.vue
- MqttAdapter
- AnomalyFeed
- ContainerManager
- getDatabase
- container-manager.ts
- src/api/network.ts
- mqtt/manager.ts
- DashboardView.vue
- DiscoveryDrawer.vue
- CreateDatasetDrawer.vue
- steps
- worker.rs
- DevicePublish
- quality/index.ts
- health-check.ts
- PrivateEvidenceRegistry
- iotctl.ts
- publish/src/formatter.rs
- timescaledb.ts
- sqlite.ts
- EngineInner
- base-http-client.unit.spec.ts
- memory.ts
- configured-point-resolver.ts
- system/metrics.ts
- influxdb.ts
- index.js
- data-explorer-point-key.ts
- MarketplaceCatalog.vue
- opcua/src/lib.rs
- src/core.ts
- core/src/formatter.rs
- anomaly/src/types.rs
- OfflineQueue
- AnomalyDetectionService
- anomaly/types.ts
- opcua/discovery.ts
- CaptureTab.vue
- mqtt/src/lib.rs
- backup.ts
- device-candidates.ts
- ShellHandler
- ipc/src/lib.rs
- point-identity-catalog.ts
- BackupsView.vue
- CloudSync
- DockerDriver
- asset-identification.ts
- PointsTable.vue
- BaseOrchestratorDriver
- publish-subscriptions.model.ts
- cli/package.json
- Logger
- with
- CustomUnitAliasesModel
- MockHttpClient
- BaseProtocolAdapter
- JobsFeature
- units/index.ts
- AnomalyStorageService
- scripts
- FetchHttpClient
- What Changes — By Layer
- docker-manager.ts
- AgentLogger
- commands/service.ts
- NetworkView.vue
- IOrchestratorDriver
- DiscoveryService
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
- mqtt/auth.ts
- help.ts
- compilerOptions
- with
- dependencies
- SourceConnectionFields.vue
- jobs/types.ts
- AlertBus
- ConfigManager
- BaseMqttClient
- normalizeSourceSystem
- compilerOptions
- useSystemStats.ts
- compilerOptions
- agent
- steps
- ActivityMonitor
- OPC UA Architecture — Subscriber, IPC, and Publish Pipeline Wiring
- DecodedPacket
- AgentFirewall
- .scheduleReload
- TerminalView.vue
- canonical-address.ts
- buildCommands
- build-agent-ci.yml
- runtime.ts
- AnomalyFeed
- ref_node_sqlite
- BrokerMonitorService
- Publish Pipeline Architecture
- detection-runner.ts
- activity.rs
- downloadCsv
- recommendation-publish-settings.model.ts
- .start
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
- HealthArbiter
- AppMarketplaceModel
- init/agent.ts
- app.ts
- install.sh
- commands-e2e.integration.spec.ts
- schema-drift-rule.model.ts
- ActivityEvent
- DetectorRegistry
- FeatureInitializer
- handleServiceMenu
- overrides
- apiRequest
- Inner
- docker
- steps
- CircularBuffer
- capture.ts
- jobs/monitor.ts
- TimescaleDbPublishPlugin
- DatabricksPublishPlugin
- load
- Iotistica Agent
- AlertManager
- points/catalog.ts
- 🔐 MQTTS/TLS Setup
- units/catalog.ts
- data-explorer-views.ts
- graphify.yml
- points/catalog.ts
- doAction
- write_reading_json
- schema-drift.ts
- package
- EnergyRuleModel
- LicenseService
- MaintenanceRuleModel
- version
- MessageBufferModel
- BacnetPropertyId
- connectLogs
- publish.ts
- build
- docker
- jobs
- asset-preview.ts
- mqtt-points.ts
- JobStatus
- connectWs
- plugins/index.ts
- @playwright/test
- api/mqtt.ts
- resolveState
- 🔍 Protocol Discovery
- version
- pointsMatchingFilters
- NativeIpcServer
- OPC-UA Adapter
- Modbus TCP/RTU Adapter
- Iotistic Agent: Feature Overview
- ref_node_assert
- cleanup.sh
- smoke.sh
- MqttDiscovery
- upload-azure
- test-provisioning-skip.sh
- opcua/package.json
- SKILL.md
- configured-points.unit.spec.ts
- .record_impl
- point-identity-catalog.ts
- src/api/ml-datasets.ts
- MQTT Device-Write Commands
- 🔀 IPC Pub/Sub Routing
- jobs
- ipc/package.json
- Iotistica Agent — Troubleshooting
- update.sh
- .record_history
- Phase 2C-1: durable point identity integration design
- publish/package.json
- unit-catalog.model.ts
- external-modules.d.ts
- uninstall.sh
- cli-install.sh
- docker-entrypoint.sh
- sigmoid_default
- PointDetailsDrawer.vue
- enable_ssl.sh
- analytics/anomaly/device-state.ts
- ModbusFunctionCode
- test-install-with-vpn.sh
- test-wireguard-client.sh
- Main Functions
- 🔄 Cloud Sync Reliability
- utils/network.ts
- Unified Event System
- verify_ci
- mqtt/package.json
- IoTistic CPU profiling — Raspberry Pi to Windows
- codec.ts
- ewma.rs
- downloadCsv
- NativeIpcServer
- AdapterInitializer
- commands/license.ts
- IPublishPlugin
- GitHub Actions → Raspberry Pi deployment
- PULL_REQUEST_TEMPLATE.md
- env
- .get_latest_points_paginated_impl
- UnitConversionRulesModel
- confidence-policy.ts
- alerts/incident-correlator.ts
- docker-image-usage.ts
- AgentState
- WriteMsg
- device_state.rs
- cgroups.sh
- services
- Security Policy
- ConsoleLogger
- src/api/anomaly.ts
- admin/src/api/point-catalog.ts
- update-runner.sh
- core/manager.ts
- SchemaDriftModel
- .initDevicePublish
- ipc-core
- IPC Core — Shared Rust Crate
- interfaces.ts
- DiscoveryRunModel
- ModbusDataType
- MetadataModel
- NativeAnomalyEngine
- CredentialManager
- StatusError
- asset-template.model.ts
- MqttUserModel
- opcua-device-identification.test.ts
- validation.ts
- publish/index.d.ts
- SchemaViewer.vue
- publish-core
- DbBackupServiceModule
- .getDocker
- AgentInstance
- DeviceMetrics
- isCodedSysError
- AlertBus
- jobs/types.ts
- marketplace-categories.model.ts
- scrollToLogMatch
- ConfigurationValidationError
- DeltaApplyError
- anomaly/package.json
- DiscoveryBlocklistModel
- shared/http-client.ts
- FailedToProvisionDeviceError
- schema-drift-rule-template.model.ts
- Rust OPC UA Subscriber (`modules/opcua/src/lib.rs`)
- timescaledb.integration.spec.ts
- seasonality.rs
- EquipmentTypeModel
- points/catalog.ts
- timescaledb.unit.spec.ts
- compilerOptions
- schema.ts
- 🎯 Quick Start
- anomaly

## God Nodes (most connected - your core abstractions)
1. `AgentLogger` - 245 edges
2. `getDatabase()` - 167 edges
3. `PublishManager` - 114 edges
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
- `Phase 2C-4: internal resolution` --references--> `PublishManager`  [INFERRED]
  docs/phase2c-point-identity-integration-design.md → src/publish/core/manager.ts
- `10. Legacy compatibility and preservation` --references--> `DeviceDataPoint`  [INFERRED]
  docs/phase2c3-trusted-protocol-evidence-design.md → src/plugins/types.ts
- `2. Current lifecycle and trust boundaries` --references--> `DeviceDataPoint`  [INFERRED]
  docs/phase2c3-trusted-protocol-evidence-design.md → src/plugins/types.ts
- `Transactions and concurrency` --references--> `transact()`  [INFERRED]
  docs/phase2-point-identity-design.md → src/db/sqlite.ts

## Import Cycles
- 2-file cycle: `modules/anomaly/src/buffer.rs -> modules/anomaly/src/lib.rs -> modules/anomaly/src/buffer.rs`
- 2-file cycle: `src/containers/container-manager.ts -> src/containers/docker-manager.ts -> src/containers/container-manager.ts`
- 2-file cycle: `modules/publish/src/activity.rs -> modules/publish/src/lib.rs -> modules/publish/src/activity.rs`
- 2-file cycle: `modules/publish/src/formatter.rs -> modules/publish/src/lib.rs -> modules/publish/src/formatter.rs`
- 3-file cycle: `modules/anomaly/src/buffer.rs -> modules/anomaly/src/lib.rs -> modules/anomaly/src/detectors/mod.rs -> modules/anomaly/src/buffer.rs`

## Communities (377 total, 72 thin omitted)

### Community 1 - "init.ts"
Cohesion: 0.03
Nodes (54): mqtt, BasePublishPlugin, EventSource, isEventSource(), ADVANCED_DRIFT_DEFAULTS, DriftOptionsInner, SENSITIVITY_LEVELS, SENSITIVITY_PRESETS (+46 more)

### Community 2 - "actions.ts"
Cohesion: 0.02
Nodes (162): addEndpoint(), addService(), anomalyMetricResultKey(), applyConfigUpdate(), approveImageUpdate(), browseOPCUAAddressSpace(), buildDockerOptions(), checkForUpdate() (+154 more)

### Community 3 - "PublishManager"
Cohesion: 0.08
Nodes (11): Durable Buffer (Message Retry), JS Code That Remains (Cannot Move Yet), Payload Formats, Subscription/Binding Model, getOfflineBufferTier(), PublishManager, matches(), matchesMetric() (+3 more)

### Community 4 - "AnomalyView.vue"
Cohesion: 0.01
Nodes (170): anomalyApi, BadActor, BaselineProgress, DriftAlertType, DriftOptions, driftRulesApi, ProtocolOutput, RESOLUTION_REASON_LABELS (+162 more)

### Community 5 - "AppLayout.vue"
Cohesion: 0.02
Nodes (128): @ant-design/icons-vue@^7.0.1, vue-router@^4.5.0, authApi, AuthUser, UserRole, agentStarting, ApiError, client (+120 more)

### Community 6 - "ContainersView.vue"
Cohesion: 0.02
Nodes (82): actionInFlight, addSvcDrawerOpen, addSvcForm, addSvcSaving, addSvcSelectedImage, addSvcTargetApp, appDetailsName, appDetailsOpen (+74 more)

### Community 7 - "AssetsView.vue"
Cohesion: 0.02
Nodes (98): AssetIdentificationPreview, AssetIdentificationRule, assetsApi, AssetSignalData, AssetTemplateCreateData, AssetTemplateData, AssetTemplateSignals, templatesApi (+90 more)

### Community 8 - "SettingsView.vue"
Cohesion: 0.02
Nodes (117): licenseApi, LicenseState, LicenseStatus, LicenseTier, settingsApi, updateApi, UpdateCheckResult, UpdateTriggerResult (+109 more)

### Community 9 - "OPCUADeviceClient"
Cohesion: 0.09
Nodes (7): Writable-point allowlist, createOPCUASession(), OPCUADeviceClient, OPCUAConnection, createdClientInstances, createdWrappers, MockedOPCUADeviceClient

### Community 10 - "buffer.rs"
Cohesion: 0.06
Nodes (48): AdmissionDecision, BufferInner, BufferRecord, BufferStats, can_accept_impl(), checkpoint_if_due(), civil_from_days(), cleanup_expired_impl() (+40 more)

### Community 11 - "DeviceDrawer.vue"
Cohesion: 0.03
Nodes (57): addEntry(), assetPath, close(), copiedUuid, copyUuid(), Device, emit, loadingPoints (+49 more)

### Community 12 - "ActivityMonitorBridge"
Cohesion: 0.05
Nodes (11): ActivityEvent, activityMonitor, ActivityMonitorBridge, CompressionSnapshot, loadNativeBinding(), NativeActivityMonitor, NativeBinding, PointHistorySample (+3 more)

### Community 13 - "ModbusClient"
Cohesion: 0.07
Nodes (10): ModbusAdapter, pollLoop(), ModbusClient, ByteOrder, ABCD, BADC, CDAB, DCBA (+2 more)

### Community 14 - "plugins/index.ts"
Cohesion: 0.05
Nodes (20): Phase 2B standalone version 1 contract, 7. Protocol evidence matrix, resolveWriteTarget(), OpcuaNative, ISocketServer, Endpoint, AdapterFeatures, AdapterManager (+12 more)

### Community 15 - "bacnet/discovery.ts"
Cohesion: 0.05
Nodes (24): bacstack@^0.0.1-beta.14, modbus-serial@^8.0.17, bacstack, modbus-serial, BACNET_INPUT_OBJECT_TYPES, BACNET_OBJECT_TYPES, BACNET_POSSIBLY_COMMANDABLE_OBJECT_TYPES, BACNET_UNITS_CODE_TO_NAME (+16 more)

### Community 16 - "NativeMqttPublishEngine"
Cohesion: 0.07
Nodes (12): 5. MQTT Engine → `mqtt-publish.node`, BatchPublishResult, ConnectionStatus, isMqttEngineAvailable(), loadNativeModule(), MqttBrokerConfig, NativeMqttModule, NativeMqttPublishEngine (+4 more)

### Community 17 - "core/index.ts"
Cohesion: 0.04
Nodes (39): AgentManager, AgentInfo, ApiTlsConfig, AzurePublishingConfig, IotisticaPublishingConfig, KeyExchangeRequest, KeyExchangeResponse, MqttBrokerConfig (+31 more)

### Community 18 - "volume-manager.ts"
Cohesion: 0.04
Nodes (52): dockerode, InvalidNetworkNameError, ResourceRecreationAttemptError, acquireNetworkLock(), checkNetworkCollisions(), create(), ensureAgentNetwork(), get() (+44 more)

### Community 19 - "DataExplorer.vue"
Cohesion: 0.02
Nodes (99): acquisitionBufferLabel, activateTab(), activeSavedView, activeTab, applyHealth(), applyWsData(), candidateDatasetPoints, candidateViewPoints (+91 more)

### Community 20 - ".warnSync"
Cohesion: 0.05
Nodes (32): runDetectionMethods(), runFusionDetection(), runIndividualDetectors(), attachShellHandler(), authenticate(), parseCookie(), resolveShell(), registerRuntimeHealthSubsystems() (+24 more)

### Community 21 - "opcua/adapter.ts"
Cohesion: 0.03
Nodes (60): node-opcua-client, zod, WriteTarget, EndpointRow, bacnetObjectTypes, discoveryPointKey(), mergeDiscoveredPoints(), GenericDeviceConfig (+52 more)

### Community 22 - "DestinationsView.vue"
Cohesion: 0.04
Nodes (45): destinationsApi, TestResult, ALL_DESTINATION_TYPES, bufferConfig, canTest, close(), CONFIG_TEMPLATES, defaultType (+37 more)

### Community 23 - "Publish Pipeline — Rust Migration Status"
Cohesion: 0.14
Nodes (13): 1. IPC Consumer → `ipc.node`, 3. Publish Formatter → `publish.node`, 4. Activity Monitor → `publish.node`, Current State (as of 2026-12-02), Data Flow (Current), Deleted in Phase 1, Next Migration Steps, Non-goals (+5 more)

### Community 24 - "EndpointModel"
Cohesion: 0.14
Nodes (6): Layer 2: Backend Models & Types, removeEndpoint(), replaceEndpoint(), DuplicateEndpointConnectionError, EndpointModel, EndpointOutputModel

### Community 25 - "SchemaDriftDetector"
Cohesion: 0.05
Nodes (38): asRecord(), DEFAULT_OPTIONS, DriftAlertEvent, DriftDetectorOptions, DriftRule, DriftSeverity, DriftState, ExtractedSchema (+30 more)

### Community 26 - "consumer.rs"
Cohesion: 0.08
Nodes (22): backoff_ms(), Batcher, batcher_take(), BatchPayload, build_json_array(), connect_to_socket(), CONTROL_MARKER, flush_batch() (+14 more)

### Community 27 - "logging/types.ts"
Cohesion: 0.02
Nodes (98): setAssetIdentityCache(), setPointNamingConfigSetter(), DeviceAPI, DeviceAPIConstructOpts, SHELL_ALLOWLIST, BACnetConfig, ConfigManagerEvents, FeatureToggles (+90 more)

### Community 28 - "mod.rs"
Cohesion: 0.07
Nodes (25): CACHE_MAX_SIZE, CUSUMDetector, CusumState, DEFAULT_CUSUM_SLACK_FACTOR, DEFAULT_CUSUM_THRESHOLD, EVICTION_FRACTION, EVICTION_THRESHOLD, DEFAULT_IQR_MULTIPLIER (+17 more)

### Community 29 - "DestinationConfigFields.vue"
Cohesion: 0.27
Nodes (9): cfg, emit, getMaxPayloadSizeValue(), handleUnitChange(), maxPayloadSizeUnit, props, set(), setIn() (+1 more)

### Community 30 - "LogsView.vue"
Cohesion: 0.09
Nodes (27): LogLevel, LogMessage, logsApi, LogsFilter, LogSourceType, autoRefresh, clearFilters(), componentOptions (+19 more)

### Community 31 - "detectors.ts"
Cohesion: 0.12
Nodes (27): binaryConfidence(), CONFIDENCE_STRATEGY, exponentialConfidence(), getConfidence(), sigmoid(), RunDetectionMethodsInput, BaseDetector, CompositeWithMAD (+19 more)

### Community 32 - "PointNameCatalog"
Cohesion: 0.16
Nodes (7): baseKey(), PointNameCatalog, scopeRawName(), attachIdentity(), createPointNameNormalizationInterceptor(), pointNameNormalizationInterceptor(), Logger

### Community 33 - "DriftRuleDrawer.vue"
Cohesion: 0.04
Nodes (47): adaptivePromotionBatches, adaptivePromotionMinElapsedMs, adaptiveRetireBatches, advancedActiveKey, alertCooldownMs, alertOnDriftTypes, alertSeverity, ALL_DRIFT_TYPES (+39 more)

### Community 35 - "PointPickerModal.vue"
Cohesion: 0.07
Nodes (40): PointCatalogSource, allVisibleChecked, catalogSources, checkedKeys, configuredPoints, deselectAllVisible(), devices, emit (+32 more)

### Community 36 - "EnergyTab.vue"
Cohesion: 0.04
Nodes (47): energyApi, assets, availableMetricOptions, buildConfig(), close(), DAYS, dutyCycle, DutyCycleForm (+39 more)

### Community 37 - "SubscriptionDrawer.vue"
Cohesion: 0.03
Nodes (74): subscriptionsApi, blankForm(), blankRoute(), buildIotisticaTopic(), close(), COMPRESSIONS, connSummary(), customIntervalUnit (+66 more)

### Community 38 - "fixtures.ts"
Cohesion: 0.10
Nodes (24): createCompleteConfigScenario(), createConfigUpdateScenario(), createEmptyDeviceState(), createETagCachedScenario(), createFirstBootScenario(), createMockAgentInfo(), createMockDeviceState(), createMockFetchResponse() (+16 more)

### Community 39 - "BACnetAdapter"
Cohesion: 0.04
Nodes (38): BACnet write data types, Protocol support, pLimit(), BACnetAdapter, pollTick(), BACnetClient, BACnetReadResult, OBJECT_TYPE_MAP (+30 more)

### Community 40 - "CloudLogBackend"
Cohesion: 0.06
Nodes (10): CloudLogBackend, LocalLogBackend, LogSampler, LogSpool, SpoolConfig, AckCursor, DroppedLogSummary, LogBatch (+2 more)

### Community 41 - "OPCUAAdapter"
Cohesion: 0.06
Nodes (18): OPCUAAdapter, flushCoalescingBuffer(), processChunk(), commitSession(), isCurrent(), read(), readNamespaceArray(), retry() (+10 more)

### Community 42 - "CloudMqttClient"
Cohesion: 0.07
Nodes (6): MqttPayload, CloudMqttClient, MqttRouter, SubscriptionHandler, initMessageIdGenerator(), MessageIdGenerator

### Community 43 - "iptables.ts"
Cohesion: 0.10
Nodes (20): getSystemPorts(), castArray(), isENOENT(), exec, safeRename(), touch(), writeAndSyncFile(), writeFileAtomic() (+12 more)

### Community 44 - "anomaly/service.ts"
Cohesion: 0.12
Nodes (14): getMetricConfig(), parseBufferKey(), resolveSourceId(), createAnomalyWorker(), getAnomalyEngine(), isRustAnomalyAvailable(), loadNativeBinding(), NativeBinding (+6 more)

### Community 45 - "Agent"
Cohesion: 0.07
Nodes (5): Agent, configureAnomalyFeed(), initAgentSync(), AgentLifecycle, stopMemoryLeakSimulation()

### Community 46 - "MaintenanceTab.vue"
Cohesion: 0.04
Nodes (47): maintenanceApi, assets, availableMetricOptions, buildConfig(), buildWindowGating(), close(), cumulativeRuntime, CumulativeRuntimeForm (+39 more)

### Community 47 - "AlertsView.vue"
Cohesion: 0.05
Nodes (47): eventsApi, RESOLUTION_REASON_LABELS, ResolutionReason, AgentAlert, AgentEvent, AgentIncident, SOURCE_LABELS, SOURCE_OPTIONS (+39 more)

### Community 48 - "license.unit.spec.ts"
Cohesion: 0.14
Nodes (11): b64u(), signLicensePayload(), LicensePayload, LicenseServerResponse, LicenseState, LicenseStore, LicenseTier, SignedLicense (+3 more)

### Community 49 - "lib/errors.ts"
Cohesion: 0.09
Nodes (21): AppendDirectiveError, AppsJsonParseError, BackupError, CodedSysError, DatabaseParseError, DeltaStillProcessingError, DeviceNotFoundError, ExchangeKeyError (+13 more)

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
Cohesion: 0.03
Nodes (36): mqtt-pattern, AUTO_METRICS_SKIP_KEYS, MQTT_UNIT_TO_CANONICAL, MqttAdapter, isCurrent(), MqttReadingEvidence, MqttSelectorToken, MqttShadowOptions (+28 more)

### Community 54 - "AnomalyFeed"
Cohesion: 0.13
Nodes (15): DeviceStateHistoryModel, Protocol, CanonicalDeviceState, extractRawDeviceState(), extractStateField(), fallbackStateForProtocol(), FAULT_TOKENS, IDLE_TOKENS (+7 more)

### Community 55 - "ContainerManager"
Cohesion: 0.08
Nodes (3): ContainerManager, ImageUpdateStatus, initContainerManager()

### Community 56 - "getDatabase"
Cohesion: 0.04
Nodes (36): clearAnomalyBaselines(), clearSchemaDriftBaselines(), getAnomalyBaselines(), factoryReset(), gracefulShutdown(), AdminSessionModel, DatabaseModel, Device (+28 more)

### Community 57 - "container-manager.ts"
Cohesion: 0.04
Nodes (78): AppStep, ContainerManagerEvents, ContainerService, DeviceApp, DeviceState, buildContainerSecurityOptions(), ContainerSecurityPolicyError, DEFAULT_PIDS_LIMIT (+70 more)

### Community 58 - "src/api/network.ts"
Cohesion: 0.12
Nodes (17): getCaptureEngine(), getFirewall(), persistFirewallMode(), attachCaptureHandler(), authenticate(), parseCookie(), decodePacket(), firewallModeUpdateQueue (+9 more)

### Community 59 - "mqtt/manager.ts"
Cohesion: 0.07
Nodes (28): ConnectionHealth, ConnectionMonitorEvents, ConnectionState, MqttConnectOptions, PublishMode, BufferSyncConfig, MessageBufferSyncOptions, normalizeTarget() (+20 more)

### Community 60 - "DashboardView.vue"
Cohesion: 0.03
Nodes (65): CanonicalUnit, CustomUnitAlias, dashboardApi, DashboardStats, NetworkBandwidth, NormalizationHealth, NormalizationIssue, NormalizationIssueSummary (+57 more)

### Community 61 - "DiscoveryDrawer.vue"
Cohesion: 0.02
Nodes (107): discoveryApi, discoveryBlocklistApi, DiscoveryOptions, discoveryRulesApi, addAll(), addDevice(), addedThisSession, adding (+99 more)

### Community 62 - "CreateDatasetDrawer.vue"
Cohesion: 0.06
Nodes (37): CreateMlDatasetInput, datasetsApi, MlDataset, bestPointName(), canSave, description, DisplayPoint, displayPoints (+29 more)

### Community 63 - "steps"
Cohesion: 0.05
Nodes (41): description, value, description, TRIVY_VERSION, default, description, required, description (+33 more)

### Community 64 - "worker.rs"
Cohesion: 0.07
Nodes (14): AnomalyWorker, CHANNEL_CAP, export_baselines_inner(), process_feed_batch_inner(), worker_loop(), WorkItem, Clear, ExportBaselines (+6 more)

### Community 66 - "quality/index.ts"
Cohesion: 0.15
Nodes (20): sourceCheck(), CheckDefinition, CheckFn, valueCheck(), buildCompactIssueCodes(), CHECK_DEFINITIONS, createDataQualityInterceptor(), evaluateReading() (+12 more)

### Community 67 - "health-check.ts"
Cohesion: 0.08
Nodes (25): SecurityPolicySummary, ServiceSecurityConfig, DriverFactoryConfig, HealthCheckConfig, HealthCheckExecutor, HealthCheckManager, AppConfig, ContainerHealth (+17 more)

### Community 68 - "PrivateEvidenceRegistry"
Cohesion: 0.11
Nodes (27): Phase 2C-3A implementation status, AddressProtocol, Binding, copyObserved(), isObject(), isRecord(), Observation, PrivateEvidenceRegistry (+19 more)

### Community 69 - "iotctl.ts"
Cohesion: 0.17
Nodes (31): appsInfo(), appsList(), appsPurge(), appsRestart(), appsStart(), appsStop(), configGet(), configGetApi() (+23 more)

### Community 70 - "publish/src/formatter.rs"
Cohesion: 0.16
Nodes (12): BatchConfig, BatchResult, BatchTiming, core_err(), DatasetConfig, from_core_result(), ProcessedChunk, PublishFormatter (+4 more)

### Community 71 - "timescaledb.ts"
Cohesion: 0.13
Nodes (16): coerceValue(), CustomPayload, detectProtocolFromTopic(), KNOWN_PROTOCOLS, loadConfig(), normalizeQuality(), pickNonEmptyString(), pickUuid() (+8 more)

### Community 72 - "sqlite.ts"
Cohesion: 0.07
Nodes (34): __dirname, STORAGE_STATE, getDbStats(), bufferDbPath, bufferWalCheckpointIfDue(), closeBufferDatabase(), closeCallbacks, getBufferDatabase() (+26 more)

### Community 73 - "EngineInner"
Cohesion: 0.08
Nodes (12): calculate_severity(), DEFAULT_RATE_CHANGE_THRESHOLD_PERCENT, generate_severity_reason(), AnomalyEngine, create_alert(), EngineInner, get_methods_to_run(), is_uuid_like() (+4 more)

### Community 75 - "memory.ts"
Cohesion: 0.11
Nodes (39): bytesToMB(), calculateExternalGrowthRate(), calculateHeapGrowthRate(), calculateHeapTotalGrowthRate(), calculateMallocedGrowthRate(), calculateSurvivorGrowthRate(), canAttemptRestart(), detectLeakPattern() (+31 more)

### Community 76 - "configured-point-resolver.ts"
Cohesion: 0.09
Nodes (19): OpcuaAddressInput, bacnetInput(), buildCanonicalInput(), createIdentities(), CreateIdentitiesResult, EndpointInput, EndpointResolution, findAmbiguousKeys() (+11 more)

### Community 77 - "system/metrics.ts"
Cohesion: 0.12
Nodes (28): bytesToMb(), configureAnomalyFeed(), exec, ExtendedMetrics, getContainerMemory(), getCpuCores(), getCpuTemp(), getCpuUsage() (+20 more)

### Community 78 - "influxdb.ts"
Cohesion: 0.12
Nodes (8): applyNumericField(), CustomPayload, InfluxDbConfig, InfluxDbNoopClient, InfluxDbPublishPlugin, isTagsPayload(), loadConfig(), TagsPayload

### Community 79 - "index.js"
Cohesion: 0.05
Nodes (3): { existsSync, readFileSync }, isMusl(), { join }

### Community 80 - "data-explorer-point-key.ts"
Cohesion: 0.10
Nodes (30): ActivityEvent, connectStatsWebSocket(), ExplorerHealth, pipelineApi, PointsPage, PointStats, SubscriptionActivity, chart (+22 more)

### Community 81 - "MarketplaceCatalog.vue"
Cohesion: 0.04
Nodes (57): categoriesApi, ContainerApp, ContainerMetricsResponse, containersApi, ContainerService, DeployAppForm, DeployServiceForm, DockerConfig (+49 more)

### Community 82 - "opcua/src/lib.rs"
Cohesion: 0.07
Nodes (18): check_session_alive(), do_connect(), do_subscribe_arc(), do_teardown(), encode_batch(), MAX_RECONNECT_DELAY, MIN_RECONNECT_DELAY, NodeConfig (+10 more)

### Community 83 - "src/core.ts"
Cohesion: 0.07
Nodes (35): agentPullTargetState(), agentState(), agentUpdate(), bufferStatus(), describeCloudFetchError(), formatMaybeAge(), formatMaybeTime(), memoryDiagnostics() (+27 more)

### Community 84 - "core/src/formatter.rs"
Cohesion: 0.10
Nodes (36): AnomalyFields, apply_asset_identity(), apply_enrichment_fields(), attach_ml_enrichment(), build_compact_issue_codes(), build_custom_envelope(), build_ml_envelope(), build_tags_envelope() (+28 more)

### Community 85 - "anomaly/src/types.rs"
Cohesion: 0.11
Nodes (14): BaselineExport, BatchResult, CompositeBaseline, DetectionResult, DetectorBaseline, EngineOptions, FeedBatchResult, FeedReading (+6 more)

### Community 86 - "OfflineQueue"
Cohesion: 0.15
Nodes (3): OfflineQueueModel, OfflineQueueRecord, OfflineQueue

### Community 87 - "AnomalyDetectionService"
Cohesion: 0.05
Nodes (6): MetricMatchContext, NativeAnomalyWorker, AlertMqttClient, AnomalyDetectionService, AnomalyMqttClient, AnomalyConfig

### Community 88 - "anomaly/types.ts"
Cohesion: 0.07
Nodes (25): estimateStorageOverhead(), getBaselineKey(), getTimeSlot(), getTimeSlotCount(), AnomalyDefaults, AnomalySimulationConfig, AnomalySimulationService, CompositeBaseline (+17 more)

### Community 89 - "opcua/discovery.ts"
Cohesion: 0.14
Nodes (14): OPCUADeviceIdentification, cacheKey(), clearDiscoveryCache(), computeStructuralHash(), DiscoveryCache, DiscoveryCacheEntry, FolderCacheEntry, getDiscoveryCache() (+6 more)

### Community 90 - "CaptureTab.vue"
Cohesion: 0.05
Nodes (38): autoScroll, available, bpfFilter, columns, drawerOpen, fetchRetainedPackets(), filterDirection, filteredPackets (+30 more)

### Community 91 - "mqtt/src/lib.rs"
Cohesion: 0.08
Nodes (20): ActivityEntry, apply_topic_template(), BatchPublishResult, ConnectionStatus, DatasetJson, EngineInner, filter_indexed(), filter_messages() (+12 more)

### Community 92 - "backup.ts"
Cohesion: 0.17
Nodes (20): createDbBackup(), DbBackupInfo, DbBackupMetadata, DbVerificationResult, ensureDir(), formatTimestampForFile(), getDefaultBackupDir(), getIntegrityCheck() (+12 more)

### Community 93 - "device-candidates.ts"
Cohesion: 0.13
Nodes (25): DeviceCandidateResult, DeviceCandidateStrategy, DeviceCandidateStrategySchema, DiscoveryPoint, DiscoverySnapshot, generateDeviceCandidates(), objectPathKey(), parseTemplate() (+17 more)

### Community 94 - "ShellHandler"
Cohesion: 0.17
Nodes (6): MqttPayload, ShellMqttClient, ShellCommand, ShellHandler, ShellHandlerOptions, verifyCommandSignature()

### Community 95 - "ipc/src/lib.rs"
Cohesion: 0.07
Nodes (26): broadcast_frame(), CLIENT_STALL_TIMEOUT, ClientState, COALESCE_MAX_BYTES, COALESCE_MAX_MSGS, create_listener(), DISK_CAP, disk_error() (+18 more)

### Community 96 - "point-identity-catalog.ts"
Cohesion: 0.27
Nodes (11): Phase 2C-2 implementation and review limits, identity(), isProtocol(), nonempty(), PointIdentityCatalog, resolved(), sameScope(), unresolved() (+3 more)

### Community 97 - "BackupsView.vue"
Cohesion: 0.08
Nodes (21): Backup, backups, BackupSchedule, columns, confirmDelete(), confirmRestore(), createBackup(), creating (+13 more)

### Community 98 - "CloudSync"
Cohesion: 0.06
Nodes (7): ConnectionMonitor, CloudSync, StatePoller, AsyncLock, CircuitBreaker, poller(), makePoller()

### Community 99 - "DockerDriver"
Cohesion: 0.10
Nodes (3): DockerDriver, NetworkConfig, VolumeConfig

### Community 100 - "asset-identification.ts"
Cohesion: 0.08
Nodes (29): AssetClassification, AssetTypeMatch, ClassifiablePoint, classifyAsset(), options(), AssetCandidate, AssetDiscoveryObject, AssetDiscoveryPoint (+21 more)

### Community 101 - "PointsTable.vue"
Cohesion: 0.15
Nodes (13): columns, expandedKeys, filtered, loadPinned(), pinnedNames, pinnedStorageKey(), props, qualityFilter (+5 more)

### Community 103 - "publish-subscriptions.model.ts"
Cohesion: 0.18
Nodes (8): PublishPayloadFormat, PublishSubscriptionRecord, PublishSubscriptionRoute, PublishSubscriptionRow, PublishSubscriptionsModel, SubscriptionCompression, readSubscriptionSources(), writeSubscriptionSources()

### Community 104 - "cli/package.json"
Cohesion: 0.09
Nodes (23): bin, iotctl, dependencies, undici@^7.28.0, description, devDependencies, @types/node@^22.19.7, typescript@^5.9.3 (+15 more)

### Community 105 - "Logger"
Cohesion: 0.07
Nodes (11): loadNativeBinding(), NativeIpcBinding, NativeIpcInstance, RustSocketServer, writeStr(), batchStats(), EndpointCounters, OpcuaPerfMonitor (+3 more)

### Community 106 - "with"
Cohesion: 0.08
Nodes (26): with, build-args, cache-from, cache-to, cleanup, context, creds, driver-opts (+18 more)

### Community 107 - "CustomUnitAliasesModel"
Cohesion: 0.21
Nodes (4): CustomUnitAliasesModel, UnitAliasesModel, suggestCanonicalUnits(), UnitSuggestion

### Community 108 - "MockHttpClient"
Cohesion: 0.13
Nodes (3): sinon, HttpResponse, MockHttpClient

### Community 109 - "BaseProtocolAdapter"
Cohesion: 0.07
Nodes (23): 10. Legacy compatibility and preservation, 11. Catalog, SQLite, admission and contention blockers, 12. Proposed test matrix, 13. Proposed implementation slices and review gates, 14. Operational risks, diagnostics and rollback, 15. Verification performed for this design, 16. Open decisions and explicit approval gate, 1. Executive summary and scope (+15 more)

### Community 110 - "JobsFeature"
Cohesion: 0.22
Nodes (3): FeatureLogger, JobsFeature, JobExecutionData

### Community 111 - "units/index.ts"
Cohesion: 0.25
Nodes (18): getUnitCatalog(), convertUnit(), ConvertUnitResult, createUnitNormalizationInterceptor(), unitNormalizationInterceptor(), NO_UNIT_PLACEHOLDERS, normalizeReadingInPlace(), ProtocolMessage (+10 more)

### Community 113 - "scripts"
Cohesion: 0.08
Nodes (25): scripts, build, build:admin, clean, copy:db-assets, copy:pipeline-assets, dev, dev:admin (+17 more)

### Community 115 - "What Changes — By Layer"
Cohesion: 0.11
Nodes (18): Context, Cross-system (outside iot-agent), Effort Estimate, Effort Estimation: Rename endpoint tables → source terminology, Impact Summary, Layer 1: SQLite Schema (agent-local, migration-based), Layer 3: API Routes, Layer 5: Rust Modules (+10 more)

### Community 116 - "docker-manager.ts"
Cohesion: 0.11
Nodes (24): DockerAuthConfig, DockerContainerInfo, DockerContainerInfo, DockerStateSyncContext, ManagedContainerSummary, mapDockerStateToServiceState(), syncStateFromDocker(), checkImageUpdate() (+16 more)

### Community 117 - "AgentLogger"
Cohesion: 0.05
Nodes (28): setLocalLogBackend(), CommandDestination, CommandFeature, createCommandFeature(), readConfigFromEnv(), MqttCommandConsumer, CommandResultPublisher, PublishDestinationRecord (+20 more)

### Community 118 - "commands/service.ts"
Cohesion: 0.13
Nodes (17): CommandDeduplicator, DedupEntry, CommandError, CommandService, tryExtractCommandId(), withTimeout(), CommandErrorCode, CommandResult (+9 more)

### Community 119 - "NetworkView.vue"
Cohesion: 0.06
Nodes (35): activeTab, applyFirewallMode(), drawerOpen, editingRule, firewallColumns, firewallData, firewallDisableConfirmationOpen, firewallIsActive (+27 more)

### Community 121 - "DiscoveryService"
Cohesion: 0.05
Nodes (13): 2. Verified implementation and baseline, AgentEventInput, initialized(), DiscoveryRule, DiscoveryRuleModel, DiscoveryStore, DiscoveryOptionsBuilder, DiscoveryRulesScheduler (+5 more)

### Community 122 - "BaseFeature"
Cohesion: 0.16
Nodes (4): BaseFeature, FeatureConfig, FeatureLogger, MqttConnection

### Community 123 - "OPCUABrowser.vue"
Cohesion: 0.02
Nodes (89): TopicNode, ConfiguredPoint, ConfiguredPointsPage, ConfiguredPointWithSource, DeviceCandidateStrategy, DeviceDiscoveryPreview, OPCUABrowseNode, OPCUADeviceIdentification (+81 more)

### Community 124 - ".discover"
Cohesion: 0.16
Nodes (4): browseHierarchicalReferences(), identifyDevices(), OPCUADiscovery, scanRecursive()

### Community 125 - "steps"
Cohesion: 0.06
Nodes (34): concurrency, cancel-in-progress, group, env, ACCT, FORCE_JAVASCRIPT_ACTIONS_TO_NODE24, GH_REPO, GH_TOKEN (+26 more)

### Community 126 - "capture.ts"
Cohesion: 0.15
Nodes (9): CapturedPacket, FlowId, FlowState, TcpAssembler, TcpAssemblerOptions, TcpStreamHandler, CloseEvent, DataEvent (+1 more)

### Community 127 - "OpcUaReader"
Cohesion: 0.09
Nodes (16): ALLOWED_CHUNKS, OpcUaReader, CONNECTION_MSG_TYPES, MESSAGE_TYPE_NAMES, MIN_MESSAGE_SIZES, OpcuaDecoder, OpcuaDecoderConfig, STATUS_CODE_NAMES (+8 more)

### Community 128 - "forecaster.ts"
Cohesion: 0.08
Nodes (24): calculatePredictionConfidence(), calculateTrendDirection(), calculateTrendStrength(), calculateTrendThreshold(), EMA_PREDICTOR_LOOKBACK, EMAPredictor, estimateLinearTimeToThreshold(), estimateLinearTimeToThresholdResult() (+16 more)

### Community 129 - "MqttUsersTab.vue"
Cohesion: 0.06
Nodes (33): columns, confirmDelete(), createForm, createOpen, creating, deleteUser(), deleting, load() (+25 more)

### Community 131 - "pipeline.service.ts"
Cohesion: 0.10
Nodes (16): pendingTransforms, pipelineEvents, PipelineService, DeviceFilterConfig, PIPELINE_ALLOWED_NODE_TYPES, PipelineFlow, PipelineFlowNode, PipelineInConfig (+8 more)

### Community 132 - "mqtt/auth.ts"
Cohesion: 0.12
Nodes (15): AclEntry, buildAclContent(), buildPasswdContent(), ContainerManager, contentHash(), EndpointMqttAuth, execFileAsync, FileAuthOptions (+7 more)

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
Cohesion: 0.22
Nodes (6): JobEngine, ActionCommandInput, ActionHandlerInput, ActionResult, JobAction, JobResult

### Community 139 - "AlertBus"
Cohesion: 0.17
Nodes (21): wireAdapterAlerts(), wireConnectionAlerts(), wireContainerAlerts(), wireCredentialAlerts(), mapOpcUaSeverity(), ProtocolAlarmEvent, registerProtocolAlarmBus(), submitProtocolAlarm() (+13 more)

### Community 140 - "ConfigManager"
Cohesion: 0.06
Nodes (10): getManagerStatus(), ConfigManager, normalizeValue(), stableStringify(), StateManager, ConfigReconciliationResult, ConfigStep, DeviceConfig (+2 more)

### Community 141 - "BaseMqttClient"
Cohesion: 0.08
Nodes (5): Publish timeout → fast offline detection, BaseMqttClient, current(), onCloseLike(), AzureIotClient

### Community 142 - "normalizeSourceSystem"
Cohesion: 0.15
Nodes (5): UnitCatalog, keyFor(), NormalizationHealthTracker, normalizeSourceSystem(), Logger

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
Nodes (33): build, command, container_name, cpus, environment, logging, mem_limit, networks (+25 more)

### Community 147 - "steps"
Cohesion: 0.10
Nodes (20): if, name, runs-on, steps, env, PLINK, PLINK_ARGS, jobs (+12 more)

### Community 148 - "ActivityMonitor"
Cohesion: 0.12
Nodes (3): ActivityMonitor, CompressionInput, now_ms()

### Community 149 - "OPC UA Architecture — Subscriber, IPC, and Publish Pipeline Wiring"
Cohesion: 0.12
Nodes (15): Adapter Start, AdapterManager — OPC UA Adapter Lifecycle (`src/plugins/index.ts`), Connection Flow, Database Tables, DeviceConfig Schema (`src/publish/core/types.ts`), Diagnostic Logging (added for clients=0 investigation), Discovery Integration, `endpoint_outputs` — IPC Configuration per Protocol (+7 more)

### Community 150 - "DecodedPacket"
Cohesion: 0.11
Nodes (19): ABORT_REASONS, BacnetDecoder, BVLC_FUNCTIONS, CONFIRMED_SERVICES, decodeObjectIdentifier(), ERROR_CLASSES, ERROR_CODES, OBJECT_TYPES (+11 more)

### Community 151 - "AgentFirewall"
Cohesion: 0.07
Nodes (25): CreateFirewallRule, FirewallRule, FirewallRuleAction, FirewallRuleModel, FirewallRuleRow, UpdateFirewallRule, validateAction(), getDefaultRuleAdaptor() (+17 more)

### Community 152 - ".scheduleReload"
Cohesion: 0.22
Nodes (9): Callback Wiring, Event-Driven Reload (`src/init/adapters.ts`), Events Listened (set up in `setupEndpointAutoReloadListener()`), Fixed: IPC clients=0 on Fresh Container, Fixes Applied, Full Reload (`_fullReload()`), Root Cause — Race Between discovery-complete and reconciliation-complete, Symptom (+1 more)

### Community 153 - "TerminalView.vue"
Cohesion: 0.05
Nodes (49): dependencies, ant-design-vue@^4.2.6, axios@^1.7.9, device-agent@file:.., vue@^3.5.13, @xterm/addon-fit@^0.11.0, @xterm/addon-web-links@^0.12.0, @xterm/xterm@^6.0.0 (+41 more)

### Community 154 - "canonical-address.ts"
Cohesion: 0.10
Nodes (34): AddressProvenance, bacnet(), BacnetAddressInput, bacnetTypeNumbers, bacnetTypes, canonicalizeAddress(), canonicalizeModbusAddresses(), integer() (+26 more)

### Community 155 - "buildCommands"
Cohesion: 0.30
Nodes (17): adaptersAdd(), adaptersDisable(), adaptersEnable(), adaptersList(), adaptersRemove(), adaptersShow(), deriveState(), formatConnection() (+9 more)

### Community 156 - "build-agent-ci.yml"
Cohesion: 0.18
Nodes (10): concurrency, cancel-in-progress, group, env, FORCE_JAVASCRIPT_ACTIONS_TO_NODE24, name, on, push (+2 more)

### Community 157 - "runtime.ts"
Cohesion: 0.23
Nodes (12): licenseService(), bootstrapLicense(), attempt(), EMBEDDED_LICENSE_PUBLIC_KEY, getLicensePublicKey(), envEnabled(), getLicenseService(), initLicensing() (+4 more)

### Community 159 - "ref_node_sqlite"
Cohesion: 0.07
Nodes (24): columnExists(), loadSqlAsset(), loadTemplateSql(), tableExists(), NativeSqliteMigration, migration, up(), migration (+16 more)

### Community 160 - "BrokerMonitorService"
Cohesion: 0.08
Nodes (10): initBrokerMonitor(), BrokerMetrics, BrokerMonitorService, walk(), BrokerStatus, JSONSchema, RateSample, SchemaGenerator (+2 more)

### Community 161 - "Publish Pipeline Architecture"
Cohesion: 0.07
Nodes (29): Activity Monitor, Backlog Cap (Anti-OOM), Bounded Batch Size (Anti-Snowball), buildPayload() — CAUTION: Format Mismatch, Common Failure Modes, Compression Options, Destination offline detection gap, End-to-End Data Flow (+21 more)

### Community 162 - "detection-runner.ts"
Cohesion: 0.13
Nodes (16): getMethodsToRun(), RunDetectionMethodsResult, clearDetectorsState(), getAllDetectors(), getDetector(), DEFAULT_DETECTOR_WEIGHTS, detectWithFusion(), FusionConfig (+8 more)

### Community 163 - "activity.rs"
Cohesion: 0.09
Nodes (22): EVICTION_HEADROOM, ExplorerHealth, fast_parse2(), fast_parse3(), fast_parse4(), HISTORY_WINDOW_MS, MAX_EVENTS_PER_PROTOCOL, MAX_HISTORY_POINTS (+14 more)

### Community 164 - "downloadCsv"
Cohesion: 0.18
Nodes (11): browsePath(), Compatibility Notes, Current State, Level 1 — Per-Point Publish Mode, Level 2 — Browse Path as Topic Placeholder, Level 3 — Topic Rules, Level 4 — Sparkplug B (Optional, Customer-Driven), Proposed Levels (+3 more)

### Community 165 - "recommendation-publish-settings.model.ts"
Cohesion: 0.23
Nodes (7): getRecommendationPublishSettings(), updateRecommendationPublishSettings(), DEFAULTS, RecommendationPublishModule, RecommendationPublishSettings, RecommendationPublishSettingsModel, RecommendationPublishSettingsRow

### Community 166 - ".start"
Cohesion: 0.10
Nodes (6): Buffer Flush Fix (loadBindings in manager.ts), createNativeIpcConsumer(), IpcConsumerConfig, loadIpcConsumerBinding(), NativeIpcConsumerBinding, NativeIpcConsumerInstance

### Community 167 - "Phase 2 design: durable source-scoped point identity"
Cohesion: 0.10
Nodes (20): 10. Regression plan and required fixtures, 11. Risks and unresolved decisions, 1. Executive summary, 2. Current lifecycle and findings, 3. Existing identity dependency map, 4. Proposed additive SQLite schema, 5. Canonical protocol addresses, 6. Legacy reconciliation (+12 more)

### Community 168 - "MessageViewer.vue"
Cohesion: 0.09
Nodes (19): activeTab, compression, compressionApplied, copied, displayMessage, effectiveText, effectiveTruncated, effectiveType (+11 more)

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
Cohesion: 0.12
Nodes (25): calculate_prediction_confidence(), calculate_trend_direction(), calculate_trend_strength(), calculate_trend_threshold(), EMA_PREDICTOR_LOOKBACK, estimate_time_to_threshold(), FLOAT_EPSILON, ForecastCadenceState (+17 more)

### Community 180 - "MessageBufferSync"
Cohesion: 0.08
Nodes (28): Buffering trigger, Destination Offline Buffer (src/publish/core/buffer.ts), Drain loop (`drainBufferedMessages`), Flush concurrency, Key config (`MessageBufferSync`), Key files, Reconnect flush chain, 1. Durable MQTT message spool (+20 more)

### Community 181 - "anomaly/buffer.ts"
Cohesion: 0.11
Nodes (22): calculateSeverity(), createAnomalyAlert(), createId(), addToBuffer(), addValue(), getBufferStats(), getIQR(), getMAD() (+14 more)

### Community 182 - "decoders/index.ts"
Cohesion: 0.15
Nodes (11): DnsDecoder, RCODES, RECORD_TYPES, HttpDecoder, DecoderRegistry, getDecoderRegistry(), PacketMeta, ProtocolDecoder (+3 more)

### Community 183 - "setup_remote_access.sh"
Cohesion: 0.45
Nodes (14): check_requirements(), configure_cloud_server(), configure_cloud_sshd(), generate_ssh_key(), main(), print_banner(), print_error(), print_info() (+6 more)

### Community 185 - "AppMarketplaceModel"
Cohesion: 0.26
Nodes (4): MarketplaceImage, AppMarketplaceModel, TemplateRow, template

### Community 186 - "init/agent.ts"
Cohesion: 0.10
Nodes (16): initAgent(), initializeAgentManager(), initializeCloudLogging(), initializeVpnReconnection(), normalizeOptionalEnvValue(), CompressionStats, createHttpClient(), FetchHttpClient (+8 more)

### Community 188 - "app.ts"
Cohesion: 0.15
Nodes (21): setHealthReporter(), agent, alertBus, gracefulShutdown(), hasSystemdWatchdog(), health, markFatalAndRecover(), stopWatchdog (+13 more)

### Community 189 - "install.sh"
Cohesion: 0.18
Nodes (23): build_rust_modules(), configure_mosquitto_file_auth(), generate_password(), generate_systemd_unit(), has_interactive_tty(), install_docker_if_needed(), install_mosquitto_if_needed(), install_rust_toolchain() (+15 more)

### Community 191 - "commands-e2e.integration.spec.ts"
Cohesion: 0.08
Nodes (25): IPC Server, IPC Server Creation (`src/plugins/index.ts:535`), Rust IPC (`src/core/napi/socket-server.ts`), Socket Address Source, ensureSocketDestination(), removeSocketDestination(), socketDestinationName(), socketPath() (+17 more)

### Community 192 - "schema-drift-rule.model.ts"
Cohesion: 0.15
Nodes (9): cleanDriftFieldName(), cleanProtocolPipeName(), KNOWN_DEVICE_ACRONYMS, prettifyDriftDeviceId(), stripFieldDevicePrefix(), DriftRuleRow, parseRow(), SchemaDriftRuleModel (+1 more)

### Community 193 - "ActivityEvent"
Cohesion: 0.20
Nodes (4): ActivityEvent, EventRing, PaginatedResult, PointsCache

### Community 194 - "DetectorRegistry"
Cohesion: 0.11
Nodes (8): DetectorRegistry, ALL_METHODS, DEFAULT_FUSION_THRESHOLD, default_weights(), FusionResult, HARD_DETECTORS, run_fusion(), SOFT_DETECTORS

### Community 195 - "FeatureInitializer"
Cohesion: 0.14
Nodes (3): setCaptureEngine(), setFirewall(), FeatureInitializer

### Community 196 - "handleServiceMenu"
Cohesion: 0.13
Nodes (20): addService(), approveImageUpdate(), cloneService(), confirmRemoveService(), deployTemplate(), deployTemplateAsNewApp(), emptyService(), envToRows() (+12 more)

### Community 197 - "overrides"
Cohesion: 0.14
Nodes (14): overrides, brace-expansion, @grpc/grpc-js, handlebars, ip-address, jsrsasign, path-to-regexp, picomatch (+6 more)

### Community 198 - "apiRequest"
Cohesion: 0.24
Nodes (15): devicesList(), discover(), endpointsClean(), formatConnection(), isModbusDiscoveryTarget(), parseConnectionValue(), humanBytes(), pipelineAdd() (+7 more)

### Community 199 - "Inner"
Cohesion: 0.17
Nodes (7): CompressionSnapshot, Inner, LastSeenEntry, OverviewCache, OverviewStats, QualityBucket, strip_pipe_suffix()

### Community 200 - "docker"
Cohesion: 0.17
Nodes (12): name, needs, permissions, runs-on, docker, publish, permissions, contents (+4 more)

### Community 201 - "steps"
Cohesion: 0.30
Nodes (12): steps, steps, steps, id, if, name, run, shell (+4 more)

### Community 202 - "CircularBuffer"
Cohesion: 0.13
Nodes (10): CircularBuffer, test_basic_add_and_stats(), test_circular_wrap(), test_mad(), test_median_even(), test_median_odd(), test_recent_values(), test_reset_flag() (+2 more)

### Community 203 - "capture.ts"
Cohesion: 0.08
Nodes (17): ArpPacketInfo, CaptureFilter, CaptureInterfaceError, CaptureStartOptions, CaptureStatus, IP_PROTOCOL_NAMES, ParsedCapturePayload, WELL_KNOWN_PORTS (+9 more)

### Community 204 - "jobs/monitor.ts"
Cohesion: 0.25
Nodes (6): CloudJob, JobsConfig, JobsOptions, JobStatusUpdate, JobDocument, JobsMqttClient

### Community 205 - "TimescaleDbPublishPlugin"
Cohesion: 0.19
Nodes (4): isTagsPayload(), isTransientError(), queryWithRetry(), TimescaleDbPublishPlugin

### Community 206 - "DatabricksPublishPlugin"
Cohesion: 0.21
Nodes (3): buildAuthorizationDetails(), DatabricksPublishPlugin, isTagsPayload()

### Community 207 - "load"
Cohesion: 0.40
Nodes (11): buildAdvancedConfig(), cleanPorts(), confirmDeployTarget(), deploy(), load(), parseLines(), rowsToEnv(), saveAppDetails() (+3 more)

### Community 208 - "Iotistica Agent"
Cohesion: 0.09
Nodes (23): Admin UI, Admin UI, Agent, Agent Startup Phases, Architecture, CLI (`iotctl`), Cloud-connected, Data Publishing Formats (+15 more)

### Community 209 - "AlertManager"
Cohesion: 0.16
Nodes (5): AlertManager, hash16(), AlertManager, AnomalyAlert, AnomalySeverity

### Community 210 - "points/catalog.ts"
Cohesion: 0.25
Nodes (13): ProtocolMessage, buildNameFromTemplate(), buildNormalizedPointName(), COMBINING_MARKS, normalizePointName(), resolveTemplate(), CURRENT_POINT_NAME_RULES_VERSION, DEFAULT_POINT_NAMING_CONFIG (+5 more)

### Community 211 - "🔐 MQTTS/TLS Setup"
Cohesion: 0.09
Nodes (22): 1. Generate CA Certificate (Self-Signed), 2. Configure Mosquitto Broker, 3. Store CA Certificate in API Database, 4. Verify API Sends CA Certificate, 5. Agent Applies TLS Options, Architecture Flow, Check Agent Database, Check Agent Logs (+14 more)

### Community 212 - "units/catalog.ts"
Cohesion: 0.18
Nodes (12): CustomUnitAliasRecord, seedUnitCatalog(), getNormalizationHealthTracker(), NormalizationHealthSummary, NormalizationIssueSummary, resetNormalizationHealthTrackerForTests(), TrackedIssue, SeedUnitAlias (+4 more)

### Community 213 - "data-explorer-views.ts"
Cohesion: 0.23
Nodes (4): dataExplorerViewsRouter, SavedViewResponse, DataExplorerViewModel, DataExplorerViewRecord

### Community 214 - "graphify.yml"
Cohesion: 0.09
Nodes (22): concurrency, cancel-in-progress, group, env, GRAPHIFY_OUT, jobs, update-graph, name (+14 more)

### Community 215 - "points/catalog.ts"
Cohesion: 0.17
Nodes (14): CatalogMetrics, getPointNameCatalog(), InternalMapping, resetPointNameCatalogForTests(), computeProvisionalPointId(), computeShortHash(), naturalKey(), RFC-4122 (+6 more)

### Community 216 - "doAction"
Cohesion: 0.67
Nodes (4): actionKey(), doAction(), isInFlight(), isServiceBusy()

### Community 217 - "write_reading_json"
Cohesion: 0.31
Nodes (8): BufReader, BufReader<'a>, decode_batch_to_json(), write_json_escaped(), write_json_key_str(), write_json_number(), write_opt_field(), write_reading_json()

### Community 218 - "schema-drift.ts"
Cohesion: 0.31
Nodes (9): formatValue(), humanMs(), KNOWN_FIELDS, OPERATOR_FIELDS, printConfig(), schemaDriftGet(), schemaDriftResetAdvanced(), schemaDriftSet() (+1 more)

### Community 219 - "package"
Cohesion: 0.20
Nodes (10): arch, deb_arch, package, include, name, needs, runs-on, strategy (+2 more)

### Community 221 - "LicenseService"
Cohesion: 0.34
Nodes (4): LicenseService, LicenseTokenError, verifyLicenseToken(), LicenseStatus

### Community 223 - "version"
Cohesion: 0.22
Nodes (9): version, on, push, workflow_dispatch, tags, description, required, type (+1 more)

### Community 224 - "MessageBufferModel"
Cohesion: 0.13
Nodes (9): 2. Buffer Store → `publish.node`, BufferAdmissionDecision, BufferStats, mapRow(), MessageBufferModel, MessageBufferRecord, MessageBufferRow, native() (+1 more)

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
Cohesion: 0.08
Nodes (38): addAssetPointBindings(), getAdapterManager(), ConfiguredPointRow, ConfiguredPointWithSource, findAssociatedDevice(), getAllConfiguredPointsCached(), getConfiguredPointRows(), getConfiguredPointsPaginated() (+30 more)

### Community 232 - "mqtt-points.ts"
Cohesion: 0.19
Nodes (12): parsedPoints, detailFor(), detectPointsFormat(), formatDetailValue(), ParsedPointsPayload, parsePointsPayload(), PointDetail, pointDetailFields() (+4 more)

### Community 233 - "JobStatus"
Cohesion: 0.25
Nodes (8): JobStatus, CANCELED, FAILED, IN_PROGRESS, QUEUED, REJECTED, SUCCEEDED, TIMED_OUT

### Community 234 - "connectWs"
Cohesion: 0.24
Nodes (13): cancelPacketFlush(), captureWsUrl(), clearCapture(), connectWs(), disconnectWs(), formatCaptureInterface(), handleInterfaceChange(), loadInterfaces() (+5 more)

### Community 235 - "plugins/index.ts"
Cohesion: 0.05
Nodes (34): Ingestion, naming and enrichment, 8. Verified field flows and proposed attachment boundary, isRustOpcuaAvailable(), loadBinding(), loadOpcuaBinding(), NodeConfig, OpcuaBinding, SubscriberConfig (+26 more)

### Community 236 - "@playwright/test"
Cohesion: 0.10
Nodes (4): pages, mockApi(), adminPassword, @playwright/test

### Community 237 - "api/mqtt.ts"
Cohesion: 0.13
Nodes (15): BrokerMetrics, BrokerStatus, CompressionSnapshot, FlatTopic, HistoryEntry, HistoryListEntry, mqttApi, emit (+7 more)

### Community 238 - "resolveState"
Cohesion: 0.33
Nodes (6): resolveState(), stateColor(), stateLabel(), summaryForApp(), totalRunning, totalStopped

### Community 239 - "🔍 Protocol Discovery"
Cohesion: 0.29
Nodes (7): Best Practices, Configuration, Discovered Device Storage, Discovery Features, Discovery Schedule, 🔍 Protocol Discovery, Two-Phase Discovery Architecture

### Community 240 - "version"
Cohesion: 0.33
Nodes (6): version, tag, version, name, outputs, runs-on

### Community 241 - "pointsMatchingFilters"
Cohesion: 0.18
Nodes (13): allFilteredPoints, badAnyQuality(), badDataQuality(), badSourceQuality(), columnSort(), debouncedPersistFavorites(), degradedDataQuality(), favKey() (+5 more)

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
Cohesion: 0.07
Nodes (14): mergePinnedDataExplorerPoints(), builtInTabs, DataExplorerTabs, restoreDataExplorerTabs(), sampleApps, sampleConfig, sampleDisabledConfig, snapshot (+6 more)

### Community 247 - "cleanup.sh"
Cohesion: 0.70
Nodes (4): ok(), cleanup.sh script, skip(), warn()

### Community 248 - "smoke.sh"
Cohesion: 0.70
Nodes (4): auth(), fail(), smoke.sh script, step()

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

### Community 254 - "configured-points.unit.spec.ts"
Cohesion: 0.05
Nodes (44): express, getBufferStatusPayload(), getHealthPayload(), getHealthReportPayload(), getHealthReportSafe(), getLifecycleStateSafe(), getReadinessPayload(), getReadinessSafe() (+36 more)

### Community 255 - ".record_impl"
Cohesion: 0.29
Nodes (3): is_leap(), ms_to_iso(), RecordParams

### Community 256 - "point-identity-catalog.ts"
Cohesion: 0.09
Nodes (29): CANONICAL_ADDRESS_VERSION, CanonicalAddressInput, CanonicalAddressResult, IdentityResult, PointResolution, ConfiguredPointVerifier, EndpointRow, isVerifierEvidence() (+21 more)

### Community 257 - "src/api/ml-datasets.ts"
Cohesion: 0.12
Nodes (15): DatasetResponse, isValidPointKey(), mlDatasetsRouter, normalizeAndDedupKeys(), normalizePointKey(), VALID_MISSING_VALUES, VALID_NORMALIZATIONS, VALID_OUTLIER_METHODS (+7 more)

### Community 258 - "MQTT Device-Write Commands"
Cohesion: 0.18
Nodes (10): Architecture, Command schema, Enabling it, MQTT Device-Write Commands, MQTT topics, Point name rules, Result schema, Security note (+2 more)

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

### Community 265 - "Phase 2C-1: durable point identity integration design"
Cohesion: 0.14
Nodes (14): 10. Independently reviewable implementation plan, 11. Proposed regression matrix, 12. Unresolved decisions and risks, 13. Explicit approval gates, 1. Executive summary, 3. Phase 2B execution verification, 4. Proposed internal catalog contract, 5. SQLite lifecycle, transaction and concurrency (+6 more)

### Community 266 - "publish/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 267 - "unit-catalog.model.ts"
Cohesion: 0.31
Nodes (5): mapDefinitionRow(), UnitAliasRecord, UnitDefinitionRecord, UnitDefinitionRow, UnitDefinitionsModel

### Community 275 - "sigmoid_default"
Cohesion: 0.10
Nodes (17): binary_confidence(), exponential_confidence(), exponential_confidence_default(), sigmoid(), sigmoid_default(), test_binary_confidence(), test_exponential_clamped(), test_exponential_zero_threshold() (+9 more)

### Community 276 - "PointDetailsDrawer.vue"
Cohesion: 0.13
Nodes (9): close(), emit, Point, pointName(), props, resolveDisabledReason, resolveModalOpen, resolveTarget (+1 more)

### Community 278 - "analytics/anomaly/device-state.ts"
Cohesion: 0.27
Nodes (11): extractRawDeviceState(), extractStateField(), fallbackStateForProtocol(), FAULT_TOKENS, IDLE_TOKENS, normalizeDeviceState(), normalizeNumericState(), normalizeStringState() (+3 more)

### Community 279 - "ModbusFunctionCode"
Cohesion: 0.22
Nodes (9): ModbusFunctionCode, READ_COILS, READ_DISCRETE_INPUTS, READ_HOLDING_REGISTERS, READ_INPUT_REGISTERS, WRITE_MULTIPLE_COILS, WRITE_MULTIPLE_REGISTERS, WRITE_SINGLE_COIL (+1 more)

### Community 288 - "Main Functions"
Cohesion: 0.20
Nodes (10): API Reference, Events, `executeStep(step, options?): Promise<void>`, `getCurrentApps(): Promise<InstancedAppState>`, `getRequiredSteps(currentApps, targetApps, keepImages?, keepVolumes?, force?): Promise<CompositionStep[]>`, `getState(): Promise<AppState>`, `getTargetApps(): Promise<TargetApps>`, `initialized(): Promise<void>` (+2 more)

### Community 290 - "🔄 Cloud Sync Reliability"
Cohesion: 0.18
Nodes (11): Circuit Breaker Protection, 🔄 Cloud Sync Reliability, Combined Protection, Configuration, Dynamic Configuration Updates, Error Counter Capping, How It Works, Monitoring (+3 more)

### Community 291 - "utils/network.ts"
Cohesion: 0.38
Nodes (10): autoDetectLocalSubnets(), getNetworkErrorType(), intToIpv4(), ipv4ToInt(), isConnectionRefused(), isDnsError(), isNetworkUnreachable(), isRetryableNetworkError() (+2 more)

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

### Community 296 - "codec.ts"
Cohesion: 0.12
Nodes (23): clearCodecCaches(), createJsonPayload(), createMsgpackPayload(), decodeCache, decodeHexId(), decodeUuid(), deserializePayload(), encodeCache (+15 more)

### Community 297 - "ewma.rs"
Cohesion: 0.15
Nodes (8): CACHE_MAX_SIZE, DEFAULT_EWMA_ALPHA, DEFAULT_EWMA_THRESHOLD, EVICTION_FRACTION, EVICTION_THRESHOLD, EWMADetector, EwmaState, MIN_EWMA_SAMPLES

### Community 298 - "downloadCsv"
Cohesion: 0.24
Nodes (9): deviceName(), downloadCsv(), exportViewCsv(), originalName(), pointDisplayNames, pointName(), sourceName(), valueText() (+1 more)

### Community 300 - "AdapterInitializer"
Cohesion: 0.36
Nodes (3): Startup Sequence (`src/init/features.ts`), AdapterInitializer, resumeLeakDetection()

### Community 301 - "commands/license.ts"
Cohesion: 0.52
Nodes (6): licenseActivate(), licenseApplyToken(), licenseStatus(), licenseTrial(), post(), printStatus()

### Community 302 - "IPublishPlugin"
Cohesion: 0.09
Nodes (4): IPublishClient, HostBinding, PluginPublishAdapter, IPublishPlugin

### Community 303 - "GitHub Actions → Raspberry Pi deployment"
Cohesion: 0.29
Nodes (6): 1. Prepare the Raspberry Pi, 2. Get the Pi's SSH host key fingerprint, 3. Configure GitHub Actions secrets, 4. Deploy with the Windows self-hosted runner, 5. Verify and troubleshoot, GitHub Actions → Raspberry Pi deployment

### Community 304 - "PULL_REQUEST_TEMPLATE.md"
Cohesion: 0.29
Nodes (6): Notes, Screenshots, Summary, Testing, Type of change, What to review

### Community 305 - "env"
Cohesion: 0.29
Nodes (7): CI_WORKFLOW, GH_REPO, GH_TOKEN, RELEASE_BRANCH, RELEASE_TAG, env, env

### Community 306 - ".get_latest_points_paginated_impl"
Cohesion: 0.29
Nodes (4): filtered_metrics(), PaginationOpts, quality_filters_and_stats_include_data_quality_without_double_counting(), record()

### Community 308 - "confidence-policy.ts"
Cohesion: 0.43
Nodes (3): unitCheck(), assessUnitConfidence(), UNIT_PROVENANCE_CONFIDENCE

### Community 309 - "alerts/incident-correlator.ts"
Cohesion: 0.09
Nodes (15): ALERT_THRESHOLDS, escalateSeverity(), SEVERITY_RANK, AgentAlertRow, AgentIncidentRow, EventSource, ANOMALY_SOURCES, eventsRouter (+7 more)

### Community 310 - "docker-image-usage.ts"
Cohesion: 0.47
Nodes (4): AppWithServices, DockerImageUsage, getDockerImageUsageByApp(), normalizeImageReference()

### Community 311 - "AgentState"
Cohesion: 0.25
Nodes (8): AgentState, BOOT, ERROR, INIT, READY, RUNNING, STOPPED, STOPPING

### Community 312 - "WriteMsg"
Cohesion: 0.31
Nodes (5): BatchSender, WriteMsg, Batch, Data, Stop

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

### Community 320 - "admin/src/api/point-catalog.ts"
Cohesion: 0.36
Nodes (5): pointCatalogApi, PointCatalogEntry, PointCatalogSearchResult, DevicePoint, getDevicePoints()

### Community 322 - "core/manager.ts"
Cohesion: 0.03
Nodes (31): AccumulatedFeature, DatasetAccumulatorEntry, DeviceIdentity, MAX_BATCH_BYTES, MlDtype, MlFeaturePayload, OFFLINE_BUFFER_TIERS, PayloadFormat (+23 more)

### Community 325 - ".initDevicePublish"
Cohesion: 0.25
Nodes (4): Config Assembly (`initDevicePublish()`, line ~290), DevicePublish Initialization (`src/init/features.ts`), Diagnostic Logging (added for clients=0 investigation), Early Return Conditions

### Community 327 - "ipc-core"
Cohesion: 0.67
Nodes (3): ipc, ipc-core, opcua-subscriber

### Community 328 - "IPC Core — Shared Rust Crate"
Cohesion: 0.20
Nodes (9): `BatchSender`, Cargo Workspace, Cross-Addon Pointer Bridge, Data Flow, IPC Core — Shared Rust Crate, Key Types (`modules/ipc-core/src/lib.rs`), Overview, Purpose (+1 more)

### Community 330 - "interfaces.ts"
Cohesion: 0.29
Nodes (7): systeminformation@^5.31.7, systeminformation, getFirewallInterfaceOptions(), getNetworkInterfaces(), NetworkInterfaceInfo, NetworkInterfaceOption, SystemMetrics

### Community 332 - "ModbusDataType"
Cohesion: 0.25
Nodes (8): ModbusDataType, BOOLEAN, FLOAT32, INT16, INT32, STRING, UINT16, UINT32

### Community 337 - "StatusError"
Cohesion: 0.29
Nodes (4): BadRequestError, DeltaServerError, NotFoundError, StatusError

### Community 338 - "asset-template.model.ts"
Cohesion: 0.26
Nodes (6): AssetSignalData, AssetTemplate, AssetTemplateModel, AssetTemplateRow, AssetTemplateSignals, rowToTemplate()

### Community 339 - "MqttUserModel"
Cohesion: 0.27
Nodes (4): MqttUser, MqttUserModel, MqttUserRow, parseRow()

### Community 340 - "opcua-device-identification.test.ts"
Cohesion: 0.33
Nodes (5): config, good, id(), makeSession(), ref()

### Community 341 - "validation.ts"
Cohesion: 0.19
Nodes (12): isEmpty(), isObject(), isHttpConflictError(), checkBooleanish(), checkFalsey(), checkInt(), CheckIntOptions, checkTruthy() (+4 more)

### Community 344 - "SchemaViewer.vue"
Cohesion: 0.24
Nodes (7): JSONSchema, fieldCount, fields, flattenSchema(), props, SchemaField, TYPE_COLORS

### Community 346 - "publish-core"
Cohesion: 0.67
Nodes (3): mqtt-publish, publish, publish-core

### Community 352 - "isCodedSysError"
Cohesion: 0.50
Nodes (4): isCodedSysError(), isEEXIST(), isEISDIR(), isEPERM()

### Community 353 - "AlertBus"
Cohesion: 0.20
Nodes (4): AlertBus, IncidentCorrelator, ContainerEvent, ApiKeyRotatedEvent

### Community 354 - "jobs/types.ts"
Cohesion: 0.12
Nodes (16): ActionCommandInputSchema, ActionHandlerInputSchema, ActionType, RUN_COMMAND, RUN_HANDLER, JobActionSchema, JobCondition, JobConditionSchema (+8 more)

### Community 355 - "marketplace-categories.model.ts"
Cohesion: 0.31
Nodes (4): getMarketplaceCategories(), CategoryRow, MarketplaceCategoriesModel, MarketplaceCategory

### Community 356 - "scrollToLogMatch"
Cohesion: 0.67
Nodes (3): logSearchNext(), logSearchPrev(), scrollToLogMatch()

### Community 361 - "anomaly/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 363 - "shared/http-client.ts"
Cohesion: 0.18
Nodes (4): CompressionStats, HttpClientOptions, HttpError, HttpResponse

### Community 365 - "schema-drift-rule-template.model.ts"
Cohesion: 0.35
Nodes (4): DriftRuleTemplate, parseRow(), SchemaDriftRuleTemplateModel, TemplateRow

### Community 367 - "Rust OPC UA Subscriber (`modules/opcua/src/lib.rs`)"
Cohesion: 0.33
Nodes (6): client_handle Gotcha (opcua-rs 0.12), Data Change Callback (lines 605–670), Library, MonitoredItem Struct (subscription.rs), Rust OPC UA Subscriber (`modules/opcua/src/lib.rs`), Subscription Flow (`do_subscribe_arc()`, ~line 448–845)

### Community 368 - "timescaledb.integration.spec.ts"
Cohesion: 0.33
Nodes (3): pg@^8.22.0, pg, DB_CONFIG

### Community 370 - "seasonality.rs"
Cohesion: 0.33
Nodes (9): get_minimum_samples(), get_time_slot(), get_time_slot_count(), test_day_night(), test_hourly(), test_minimum_samples(), test_none_returns_minus_one(), test_slot_counts() (+1 more)

### Community 373 - "points/catalog.ts"
Cohesion: 0.19
Nodes (7): Backend limitations and follow-up, Point picker identity limitations, PointCatalogEntry, pointCatalogRouter, mapRow(), PointNameMappingsModel, mockedModel

### Community 374 - "timescaledb.unit.spec.ts"
Cohesion: 0.33
Nodes (3): mockEnd, mockPoolOn, mockQuery

### Community 376 - "compilerOptions"
Cohesion: 0.22
Nodes (8): compilerOptions, module, moduleResolution, noEmit, strict, target, types, include

### Community 378 - "schema.ts"
Cohesion: 0.60
Nodes (4): effectiveSchema, generateArraySchema(), generateObjectSchema(), generateSchema()

### Community 380 - "🎯 Quick Start"
Cohesion: 0.40
Nodes (5): Anomaly Detection (Edge AI), CLI Tool - iotctl, Identifying assets, 🎯 Quick Start, Simulation Mode

## Knowledge Gaps
- **94 isolated node(s):** `CONNECTED`, `CONNECTING`, `DISCONNECTED`, `ERROR`, `Append` (+89 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 4209 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **72 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `vue` connect `AppLayout.vue` to `MqttUsersTab.vue`, `AnomalyView.vue`, `ContainersView.vue`, `AssetsView.vue`, `SettingsView.vue`, `SourceConnectionFields.vue`, `DeviceDrawer.vue`, `useSystemStats.ts`, `DataExplorer.vue`, `PointDetailsDrawer.vue`, `DestinationsView.vue`, `TerminalView.vue`, `DestinationConfigFields.vue`, `LogsView.vue`, `DriftRuleDrawer.vue`, `PointPickerModal.vue`, `EnergyTab.vue`, `SubscriptionDrawer.vue`, `MessageViewer.vue`, `MaintenanceTab.vue`, `AlertsView.vue`, `SourcesView.vue`, `CreateViewDrawer.vue`, `DashboardView.vue`, `DiscoveryDrawer.vue`, `CreateDatasetDrawer.vue`, `data-explorer-point-key.ts`, `MarketplaceCatalog.vue`, `SchemaViewer.vue`, `CaptureTab.vue`, `BackupsView.vue`, `PointsTable.vue`, `api/mqtt.ts`, `NetworkView.vue`, `OPCUABrowser.vue`?**
  _High betweenness centrality (0.181) - this node is a cross-community bridge._
- **Are the 4 inferred relationships involving `getDatabase()` (e.g. with `2. Verified implementation and baseline` and `4. Proposed internal catalog contract`) actually correct?**
  _`getDatabase()` has 4 INFERRED edges - model-reasoned connections that need verification._
- **What connects `CONNECTED`, `CONNECTING`, `DISCONNECTED` to the rest of the system?**
  _94 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `QuarantineStore` be split into smaller, more focused modules?**
  _Cohesion score 0.08333333333333333 - nodes in this community are weakly interconnected._
- **Why does `AgentLogger` connect `AgentLogger` to `QuarantineStore`, `init.ts`, `actions.ts`, `CaptureEngine`, `mqtt/auth.ts`, `jobs/types.ts`, `ConfigManager`, `BaseMqttClient`, `plugins/index.ts`, `bacnet/discovery.ts`, `core/index.ts`, `.warnSync`, `opcua/adapter.ts`, `AgentFirewall`, `logging/types.ts`, `detectors.ts`, `detection-runner.ts`, `.infoSync`, `codec.ts`, `WireGuardManager`, `CloudMqttClient`, `anomaly/service.ts`, `Agent`, `MessageBufferSync`, `anomaly/buffer.ts`, `ContainerManager`, `HealthArbiter`, `container-manager.ts`, `init/agent.ts`, `mqtt/manager.ts`, `app.ts`, `commands-e2e.integration.spec.ts`, `DevicePublish`, `core/manager.ts`, `health-check.ts`, `sqlite.ts`, `capture.ts`, `jobs/monitor.ts`, `memory.ts`, `CredentialManager`, `OfflineQueue`, `AnomalyDetectionService`, `anomaly/types.ts`, `opcua/discovery.ts`, `ShellHandler`, `CloudSync`, `DockerDriver`, `MqttDiscovery`, `BaseOrchestratorDriver`, `plugins/index.ts`, `AnomalyStorageService`, `FetchHttpClient`, `docker-manager.ts`, `commands/service.ts`, `DiscoveryService`, `.discover`, `configured-points.unit.spec.ts`?**
  _High betweenness centrality (0.096) - this node is a cross-community bridge._
- **Are the 4 inferred relationships involving `PublishManager` (e.g. with `Anomaly, persistence, publishing and views` and `Phase 2C-4: internal resolution`) actually correct?**
  _`PublishManager` has 4 INFERRED edges - model-reasoned connections that need verification._
- **Should `init.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.028368794326241134 - nodes in this community are weakly interconnected._