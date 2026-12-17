# Graph Report - iot-agent  (2026-12-17)

## Corpus Check
- 807 files · ~756,514 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 17 file(s) not represented in the graph (top: (none) 11, .tmp-shm 2, .tmp-wal 2)

## Summary
- 10880 nodes · 24332 edges · 393 communities (315 shown, 78 thin omitted)
- Extraction: 93% EXTRACTED · 7% INFERRED · 0% AMBIGUOUS · INFERRED: 1809 edges (avg confidence: 0.86)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `987d6893`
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
- types/index.ts
- publish/src/buffer.rs
- DeviceDrawer.vue
- ActivityMonitorBridge
- ModbusClient
- AdapterManager
- BACnetDiscovery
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
- features.ts
- mod.rs
- DestinationConfigFields.vue
- DiscoveryDrawer.vue
- detectors.ts
- StateManager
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
- fs-utils.ts
- anomaly/utils.ts
- Agent
- MaintenanceTab.vue
- AlertsView.vue
- licensing/service.ts
- lib/errors.ts
- SourcesView.vue
- package.json
- CreateViewDrawer.vue
- MqttAdapter
- AnomalyFeed
- ContainerManager
- models/index.ts
- container-manager.ts
- src/api/network.ts
- sync/index.ts
- DashboardView.vue
- DiscoveryRulesView.vue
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
- getDatabase
- EngineInner
- base-http-client.unit.spec.ts
- memory.ts
- configured-point-resolver.ts
- system/metrics.ts
- RetryManager
- index.js
- data-explorer-point-key.ts
- MarketplaceCatalog.vue
- opcua/src/lib.rs
- src/core.ts
- core/src/formatter.rs
- .collectRouteEntries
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
- commands-e2e.integration.spec.ts
- asset-identification.ts
- PointsTable.vue
- BaseOrchestratorDriver
- OpcuaNative
- cli/package.json
- Logger
- with
- CustomUnitAliasesModel
- mqtt/adapter.ts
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
- iotctl.ts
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
- infra.ts
- Inner
- docker
- steps
- CircularBuffer
- capture.ts
- jobs/monitor.ts
- MqttBrokerClient
- .loop
- load
- Iotistica Agent
- AlertManager
- express
- 🔐 MQTTS/TLS Setup
- normalization-health-tracker.ts
- DataExplorerViewModel
- graphify.yml
- points/catalog.ts
- doAction
- ModbusRegisterMapEditor.vue
- schema-drift.ts
- package
- EnergyRuleModel
- src/api/events.ts
- MaintenanceRuleModel
- version
- MessageBufferModel
- bacnet/discovery.ts
- connectLogs
- publish.ts
- build
- docker
- jobs
- asset-preview.ts
- Phase 2C-3: Trusted Protocol Evidence Integration Design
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
- DiscoveredDevice
- upload-azure
- test-provisioning-skip.sh
- opcua/package.json
- SKILL.md
- configured-points.unit.spec.ts
- .record_impl
- configured-points.ts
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
- SourcePointsPanel.vue
- external-modules.d.ts
- uninstall.sh
- cli-install.sh
- docker-entrypoint.sh
- opcua/device-identity.ts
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
- NativeBufferStore
- ewma.rs
- downloadCsv
- NativeIpcServer
- AdapterInitializer
- commands/license.ts
- PluginPublishAdapter
- GitHub Actions → Raspberry Pi deployment
- PULL_REQUEST_TEMPLATE.md
- env
- .get_latest_points_paginated_impl
- UnitConversionRulesModel
- confidence-policy.ts
- alerts/incident-correlator.ts
- docker-image-usage.ts
- .debug
- TerminalView.vue
- device_state.rs
- cgroups.sh
- services
- Security Policy
- Logger
- src/api/anomaly.ts
- device-manager.unit.spec.ts
- update-runner.sh
- core/manager.ts
- plugin-loader.ts
- .initDevicePublish
- ipc-core
- IPC Core — Shared Rust Crate
- SourceDrawer.vue
- AgentModel
- plugins/types.ts
- MetadataModel
- NativeAnomalyEngine
- CredentialManager
- TailscaleManager
- Connection
- MqttUserModel
- opcua-device-identification.test.ts
- validation.ts
- publish/index.d.ts
- DeviceModel
- publish-core
- watchdog.ts
- PrivateShadowObserver
- opcua-decoder.unit.spec.ts
- AgentInstance
- ModbusAdapter
- devDependencies
- TopicTree.vue
- jobs/types.ts
- cleanup_expired_impl
- publish-formatter.ts
- .constructor
- VolumeImpl
- anomaly/package.json
- DiscoveryBlocklistModel
- HttpClient
- BACnetObjectType
- schema-drift-rule-template.model.ts
- IProtocolAdapter
- Rust OPC UA Subscriber (`modules/opcua/src/lib.rs`)
- .reconcile
- state-introspection.ts
- seasonality.rs
- drift-presets.ts
- EquipmentTypeModel
- points/catalog.ts
- AwsIotClient
- GcpIotClient
- compilerOptions
- scripts
- insert_record
- DockerNetwork
- 🎯 Quick Start
- IProtocolClient
- install-unit-generation.unit.spec.ts
- IPC Server
- CLILogger
- 10. Independently reviewable implementation plan
- opcua-discovery-safety.test.ts
- build-payload-quality.unit.spec.ts
- @types/sinon-chai@^4.0.0
- @typescript-eslint/parser@^8.56.1
- anomaly

## God Nodes (most connected - your core abstractions)
1. `AgentLogger` - 241 edges
2. `getDatabase()` - 167 edges
3. `PublishManager` - 115 edges
4. `LogComponents` - 85 edges
5. `CLIError` - 83 edges
6. `ConfigManager` - 78 edges
7. `ContainerManager` - 78 edges
8. `AdapterManager` - 77 edges
9. `OPCUAAdapter` - 74 edges
10. `vue` - 74 edges

## Surprising Connections (you probably didn't know these)
- `Phase 2C-4: internal resolution` --references--> `PublishManager`  [INFERRED]
  docs/phase2c-point-identity-integration-design.md → src/publish/core/manager.ts
- `1. Executive summary` --references--> `PointNameCatalog`  [INFERRED]
  docs/phase2-point-identity-design.md → src/points/catalog.ts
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

## Communities (393 total, 78 thin omitted)

### Community 1 - "init.ts"
Cohesion: 0.02
Nodes (62): mqtt, BasePublishPlugin, EventSource, isEventSource(), DeviceConfig, DeviceConfigSchema, DevicePublishConfig, DevicePublishConfigSchema (+54 more)

### Community 2 - "actions.ts"
Cohesion: 0.02
Nodes (162): addAssetPointBindings(), addEndpoint(), addService(), anomalyMetricResultKey(), applyConfigUpdate(), approveImageUpdate(), browseOPCUAAddressSpace(), buildDockerOptions() (+154 more)

### Community 3 - "PublishManager"
Cohesion: 0.07
Nodes (7): Durable Buffer (Message Retry), agentTopic(), getTenantId(), PublishManager, message, message, pointIdentity

### Community 4 - "AnomalyView.vue"
Cohesion: 0.02
Nodes (116): BUILTIN_ANOMALY_TEMPLATES, BuiltinAnomalyTemplate, DetectionMethod, SeasonalityPattern, activeCategories, activeTab, advancedOpen, badActors (+108 more)

### Community 5 - "AppLayout.vue"
Cohesion: 0.02
Nodes (122): vue-router@^4.5.0, authApi, AuthUser, UserRole, agentStarting, ApiError, client, deviceApi (+114 more)

### Community 6 - "ContainersView.vue"
Cohesion: 0.02
Nodes (85): actionInFlight, addSvcDrawerOpen, addSvcForm, addSvcSaving, addSvcSelectedImage, addSvcTargetApp, appDetailsName, appDetailsOpen (+77 more)

### Community 7 - "AssetsView.vue"
Cohesion: 0.02
Nodes (99): AssetIdentificationPreview, AssetIdentificationRule, assetsApi, AssetSignalData, AssetTemplateCreateData, AssetTemplateData, AssetTemplateSignals, templatesApi (+91 more)

### Community 8 - "SettingsView.vue"
Cohesion: 0.02
Nodes (115): licenseApi, LicenseState, LicenseStatus, LicenseTier, updateApi, UpdateCheckResult, UpdateTriggerResult, activeTab (+107 more)

### Community 9 - "types/index.ts"
Cohesion: 0.03
Nodes (83): anomalyApi, BadActor, BaselineProgress, DriftAlertType, DriftOptions, driftRulesApi, ProtocolOutput, RESOLUTION_REASON_LABELS (+75 more)

### Community 10 - "publish/src/buffer.rs"
Cohesion: 0.15
Nodes (18): BufferRecord, CURRENT_SCHEMA_VERSION, delete_ids_in_tx(), DequeueScope, enforce_quotas_tx(), fetch_oldest_queued_tx(), get_metric_tx(), ID_DELETE_CHUNK_SIZE (+10 more)

### Community 11 - "DeviceDrawer.vue"
Cohesion: 0.04
Nodes (53): LogLevel, LogMessage, logsApi, LogsFilter, LogSourceType, addEntry(), assetPath, close() (+45 more)

### Community 12 - "ActivityMonitorBridge"
Cohesion: 0.05
Nodes (11): ActivityEvent, activityMonitor, ActivityMonitorBridge, CompressionSnapshot, loadNativeBinding(), NativeActivityMonitor, NativeBinding, PointHistorySample (+3 more)

### Community 13 - "ModbusClient"
Cohesion: 0.08
Nodes (8): Writable-point allowlist, ModbusClient, ByteOrder, ABCD, BADC, CDAB, DCBA, ModbusRegister

### Community 14 - "AdapterManager"
Cohesion: 0.15
Nodes (5): ISocketServer, Endpoint, AdapterFeatures, AdapterManager, OpcuaShadowOptions

### Community 16 - "NativeMqttPublishEngine"
Cohesion: 0.07
Nodes (13): 5. MQTT Engine → `mqtt-publish.node`, BatchPublishResult, ConnectionStatus, createMqttPublishEngine(), isMqttEngineAvailable(), loadNativeModule(), MqttBrokerConfig, NativeMqttModule (+5 more)

### Community 17 - "core/index.ts"
Cohesion: 0.05
Nodes (26): AgentManager, AgentInfo, ApiTlsConfig, AzurePublishingConfig, IotisticaPublishingConfig, KeyExchangeRequest, KeyExchangeResponse, MqttBrokerConfig (+18 more)

### Community 18 - "volume-manager.ts"
Cohesion: 0.09
Nodes (32): buildContainerSecurityOptions(), ResourceRecreationAttemptError, acquireNetworkLock(), checkNetworkCollisions(), create(), ensureAgentNetwork(), get(), getAll() (+24 more)

### Community 19 - "DataExplorer.vue"
Cohesion: 0.02
Nodes (99): acquisitionBufferLabel, activateTab(), activeSavedView, activeTab, applyHealth(), applyWsData(), candidateDatasetPoints, candidateViewPoints (+91 more)

### Community 20 - ".warnSync"
Cohesion: 0.08
Nodes (13): runDetectionMethods(), runFusionDetection(), runIndividualDetectors(), detectOrchestrator(), attachLogsToContainer(), startAutoReconciliation(), buildAnomalyMessage(), initAnomalyDetection() (+5 more)

### Community 21 - "opcua/adapter.ts"
Cohesion: 0.04
Nodes (31): ProtocolAlarmModel, OpcuaReadingEvidence, resolveUnitFromDescription(), createOPCUASession(), OPCUADeviceClient, OPCUADeviceClientOptions, looksLikeEngineeringUnit(), normalizeForUnitNameCompare() (+23 more)

### Community 22 - "DestinationsView.vue"
Cohesion: 0.03
Nodes (74): destinationsApi, TestResult, settingsApi, ALL_DESTINATION_TYPES, bufferConfig, canTest, close(), CONFIG_TEMPLATES (+66 more)

### Community 23 - "Publish Pipeline — Rust Migration Status"
Cohesion: 0.22
Nodes (8): 1. IPC Consumer → `ipc.node`, 3. Publish Formatter → `publish.node`, 4. Activity Monitor → `publish.node`, Current State (as of 2026-12-02), Data Flow (Current), Deleted in Phase 1, Publish Pipeline — Rust Migration Status, What's in Rust (Production)

### Community 24 - "EndpointModel"
Cohesion: 0.12
Nodes (8): Layer 2: Backend Models & Types, Discovery and source configuration, removeEndpoint(), replaceEndpoint(), DuplicateEndpointConnectionError, EndpointModel, EndpointOutputModel, DiscoveryStore

### Community 25 - "SchemaDriftDetector"
Cohesion: 0.05
Nodes (38): asRecord(), DEFAULT_OPTIONS, DriftAlertEvent, DriftDetectorOptions, DriftRule, DriftSeverity, DriftState, ExtractedSchema (+30 more)

### Community 26 - "consumer.rs"
Cohesion: 0.07
Nodes (22): backoff_ms(), Batcher, batcher_take(), BatchPayload, build_json_array(), connect_to_socket(), CONTROL_MARKER, flush_batch() (+14 more)

### Community 27 - "features.ts"
Cohesion: 0.03
Nodes (57): AgentEventInput, setAssetIdentityCache(), setDiscoveryRulesScheduler(), setLocalLogBackend(), setPointNamingConfigSetter(), DeviceAPI, DeviceAPIConstructOpts, CommandFeature (+49 more)

### Community 28 - "mod.rs"
Cohesion: 0.05
Nodes (42): binary_confidence(), exponential_confidence(), exponential_confidence_default(), sigmoid(), sigmoid_default(), test_binary_confidence(), test_exponential_clamped(), test_exponential_zero_threshold() (+34 more)

### Community 29 - "DestinationConfigFields.vue"
Cohesion: 0.27
Nodes (9): cfg, emit, getMaxPayloadSizeValue(), handleUnitChange(), maxPayloadSizeUnit, props, set(), setIn() (+1 more)

### Community 30 - "DiscoveryDrawer.vue"
Cohesion: 0.05
Nodes (42): addAll(), addDevice(), addedThisSession, adding, addingAll, awaitingBackgroundResult, backgroundRuleUuid, blockedFingerprints (+34 more)

### Community 31 - "detectors.ts"
Cohesion: 0.11
Nodes (27): sigmoid(), getMethodsToRun(), RunDetectionMethodsInput, BaseDetector, CUSUMDetector, EWMADetector, ExpectedRangeDetector, hasZScoreBaseline() (+19 more)

### Community 32 - "StateManager"
Cohesion: 0.10
Nodes (8): getManagerStatus(), normalizeValue(), stableStringify(), StateManager, ConfigReconciliationResult, DeviceConfig, initBrokerMonitor(), cloneDeep()

### Community 33 - "DriftRuleDrawer.vue"
Cohesion: 0.04
Nodes (47): adaptivePromotionBatches, adaptivePromotionMinElapsedMs, adaptiveRetireBatches, advancedActiveKey, alertCooldownMs, alertOnDriftTypes, alertSeverity, ALL_DRIFT_TYPES (+39 more)

### Community 34 - ".infoSync"
Cohesion: 0.09
Nodes (4): ContainerService, DockerManager, createOrchestratorDriver(), initBufferDatabase()

### Community 35 - "PointPickerModal.vue"
Cohesion: 0.06
Nodes (41): pointCatalogApi, PointCatalogEntry, PointCatalogSearchResult, PointCatalogSource, allVisibleChecked, catalogSources, checkedKeys, configuredPoints (+33 more)

### Community 36 - "EnergyTab.vue"
Cohesion: 0.04
Nodes (47): energyApi, assets, availableMetricOptions, buildConfig(), close(), DAYS, dutyCycle, DutyCycleForm (+39 more)

### Community 37 - "SubscriptionDrawer.vue"
Cohesion: 0.04
Nodes (48): subscriptionsApi, blankForm(), blankRoute(), buildIotisticaTopic(), close(), COMPRESSIONS, connSummary(), customIntervalUnit (+40 more)

### Community 38 - "fixtures.ts"
Cohesion: 0.06
Nodes (31): sinon, AgentState, HttpResponse, StatePoller, createCompleteConfigScenario(), createConfigUpdateScenario(), createEmptyDeviceState(), createETagCachedScenario() (+23 more)

### Community 39 - "BACnetAdapter"
Cohesion: 0.06
Nodes (21): BACnet write data types, Protocol support, bacstack@^0.0.1-beta.14, bacstack, pLimit(), BACnetAdapter, pollTick(), BACnetClient (+13 more)

### Community 40 - "CloudLogBackend"
Cohesion: 0.06
Nodes (9): CloudLogBackend, LocalLogBackend, LogSampler, SamplingRates, LogSpool, AckCursor, DroppedLogSummary, LogMessage (+1 more)

### Community 41 - "OPCUAAdapter"
Cohesion: 0.09
Nodes (12): OPCUAAdapter, flushCoalescingBuffer(), processChunk(), commitSession(), isCurrent(), read(), readNamespaceArray(), retry() (+4 more)

### Community 42 - "CloudMqttClient"
Cohesion: 0.09
Nodes (3): MqttPayload, CloudMqttClient, MqttRouter

### Community 43 - "fs-utils.ts"
Cohesion: 0.27
Nodes (5): isENOENT(), safeRename(), touch(), writeAndSyncFile(), writeFileAtomic()

### Community 45 - "Agent"
Cohesion: 0.08
Nodes (4): Agent, AgentLifecycle, setMemoryLogger(), stopMemoryLeakSimulation()

### Community 46 - "MaintenanceTab.vue"
Cohesion: 0.04
Nodes (47): maintenanceApi, assets, availableMetricOptions, buildConfig(), buildWindowGating(), close(), cumulativeRuntime, CumulativeRuntimeForm (+39 more)

### Community 47 - "AlertsView.vue"
Cohesion: 0.05
Nodes (47): eventsApi, RESOLUTION_REASON_LABELS, ResolutionReason, AgentAlert, AgentEvent, AgentIncident, SOURCE_LABELS, SOURCE_OPTIONS (+39 more)

### Community 48 - "licensing/service.ts"
Cohesion: 0.10
Nodes (21): bootstrapLicense(), attempt(), EMBEDDED_LICENSE_PUBLIC_KEY, getLicensePublicKey(), LicenseAgentContext, LicenseService, SqliteLicenseStore, b64u() (+13 more)

### Community 49 - "lib/errors.ts"
Cohesion: 0.06
Nodes (32): AppendDirectiveError, AppsJsonParseError, BackupError, BadRequestError, CodedSysError, ConfigurationValidationError, DatabaseParseError, DeltaApplyError (+24 more)

### Community 50 - "SourcesView.vue"
Cohesion: 0.03
Nodes (66): activeProtocol, activeTab, bulkDisable(), bulkDisableRules(), bulkDisabling, bulkEnable(), bulkEnableRules(), bulkEnabling (+58 more)

### Community 51 - "package.json"
Cohesion: 0.06
Nodes (48): author, description, devDependencies, eslint@^8.57.1, jest@^29.0.0, rimraf@^5.0.10, sinon@^21.0.0, ts-jest@^29.0.0 (+40 more)

### Community 52 - "CreateViewDrawer.vue"
Cohesion: 0.10
Nodes (21): CreateViewInput, SavedView, viewsApi, canSave, description, DisplayPoint, displayPoints, emit (+13 more)

### Community 53 - "MqttAdapter"
Cohesion: 0.11
Nodes (5): MqttAdapter, isCurrent(), MqttDevice, DeviceDataPoint, MqttSelector

### Community 54 - "AnomalyFeed"
Cohesion: 0.13
Nodes (15): DeviceStateHistoryModel, Protocol, CanonicalDeviceState, extractRawDeviceState(), extractStateField(), fallbackStateForProtocol(), FAULT_TOKENS, IDLE_TOKENS (+7 more)

### Community 56 - "models/index.ts"
Cohesion: 0.06
Nodes (28): clearSchemaDriftBaselines(), DataExplorerViewRecord, DatabaseModel, DeviceStateHistoryRecord, DeviceEndpointOutput, PointNameMappingRecord, DestinationType, PublishPayloadFormat (+20 more)

### Community 57 - "container-manager.ts"
Cohesion: 0.04
Nodes (67): dockerode, AppStep, ContainerManagerEvents, DeviceApp, DeviceState, ContainerSecurityPolicyError, DEFAULT_PIDS_LIMIT, hostConfigMatchesPolicy() (+59 more)

### Community 58 - "src/api/network.ts"
Cohesion: 0.13
Nodes (17): getCaptureEngine(), getFirewall(), persistFirewallMode(), attachCaptureHandler(), decodePacket(), firewallModeUpdateQueue, getDockerPorts(), getSystemPorts() (+9 more)

### Community 59 - "sync/index.ts"
Cohesion: 0.13
Nodes (16): StateReporter, AgentDeviceReport, AgentStateReport, CloudSyncConfig, CloudTransportBufferedError, CurrentStateVersionSource, NonRetryableTransportError, TargetStateResponse (+8 more)

### Community 60 - "DashboardView.vue"
Cohesion: 0.03
Nodes (67): CanonicalUnit, CustomUnitAlias, dashboardApi, DashboardStats, NetworkBandwidth, NormalizationHealth, NormalizationIssue, NormalizationIssueSummary (+59 more)

### Community 61 - "DiscoveryRulesView.vue"
Cohesion: 0.03
Nodes (66): activeProtocol, bulkDisable(), bulkDisabling, bulkEnable(), bulkEnabling, columns, deleting, Device (+58 more)

### Community 62 - "CreateDatasetDrawer.vue"
Cohesion: 0.06
Nodes (37): CreateMlDatasetInput, datasetsApi, MlDataset, bestPointName(), canSave, description, DisplayPoint, displayPoints (+29 more)

### Community 63 - "steps"
Cohesion: 0.05
Nodes (41): description, value, description, TRIVY_VERSION, default, description, required, description (+33 more)

### Community 64 - "worker.rs"
Cohesion: 0.06
Nodes (16): load_baselines(), save_baselines(), AnomalyWorker, CHANNEL_CAP, export_baselines_inner(), process_feed_batch_inner(), worker_loop(), WorkItem (+8 more)

### Community 66 - "quality/index.ts"
Cohesion: 0.15
Nodes (20): sourceCheck(), CheckDefinition, CheckFn, valueCheck(), buildCompactIssueCodes(), CHECK_DEFINITIONS, createDataQualityInterceptor(), evaluateReading() (+12 more)

### Community 67 - "health-check.ts"
Cohesion: 0.04
Nodes (33): SecurityPolicySummary, ServiceSecurityConfig, DockerDriver, HealthCheckConfig, HealthCheckExecutor, HealthCheckManager, RuntimeHealthContext, StepExecutorContext (+25 more)

### Community 68 - "PrivateEvidenceRegistry"
Cohesion: 0.12
Nodes (29): Phase 2C-3A implementation status, AddressProtocol, Binding, copyObserved(), isObject(), isRecord(), Observation, PrivateEvidenceRegistry (+21 more)

### Community 69 - "iotctl.ts"
Cohesion: 0.14
Nodes (33): checkDeviceApi(), appsInfo(), appsList(), appsPurge(), appsRestart(), appsStart(), appsStop(), configGet() (+25 more)

### Community 70 - "publish/src/formatter.rs"
Cohesion: 0.19
Nodes (12): BatchConfig, BatchResult, BatchTiming, core_err(), DatasetConfig, from_core_result(), ProcessedChunk, PublishFormatter (+4 more)

### Community 71 - "timescaledb.ts"
Cohesion: 0.14
Nodes (15): coerceValue(), CustomPayload, detectProtocolFromTopic(), KNOWN_PROTOCOLS, normalizeQuality(), pickNonEmptyString(), pickUuid(), ReadingRow (+7 more)

### Community 72 - "getDatabase"
Cohesion: 0.05
Nodes (43): __dirname, STORAGE_STATE, 2. Verified implementation and baseline, 5. SQLite lifecycle, transaction and concurrency, close(), factoryReset(), gracefulShutdown(), initialized() (+35 more)

### Community 73 - "EngineInner"
Cohesion: 0.08
Nodes (12): calculate_severity(), DEFAULT_RATE_CHANGE_THRESHOLD_PERCENT, generate_severity_reason(), AnomalyEngine, create_alert(), EngineInner, get_methods_to_run(), is_uuid_like() (+4 more)

### Community 75 - "memory.ts"
Cohesion: 0.12
Nodes (37): bytesToMB(), calculateExternalGrowthRate(), calculateHeapGrowthRate(), calculateHeapTotalGrowthRate(), calculateMallocedGrowthRate(), calculateSurvivorGrowthRate(), canAttemptRestart(), detectLeakPattern() (+29 more)

### Community 76 - "configured-point-resolver.ts"
Cohesion: 0.08
Nodes (23): OpcuaAddressInput, bacnetInput(), buildCanonicalInput(), createIdentities(), CreateIdentitiesResult, EndpointInput, EndpointResolution, findAmbiguousKeys() (+15 more)

### Community 77 - "system/metrics.ts"
Cohesion: 0.09
Nodes (35): systeminformation@^5.31.7, systeminformation, getFirewallInterfaceOptions(), getNetworkInterfaces(), NetworkInterfaceInfo, NetworkInterfaceOption, bytesToMb(), configureAnomalyFeed() (+27 more)

### Community 78 - "RetryManager"
Cohesion: 0.10
Nodes (6): RetryManager, assertRestartAllowed(), RetryStateModel, ContainerLogMonitor, ContainerLogAttachment, LogStreamOptions

### Community 79 - "index.js"
Cohesion: 0.05
Nodes (5): { existsSync, readFileSync }, isMusl(), { join }, AssetTemplateModel, rowToTemplate()

### Community 80 - "data-explorer-point-key.ts"
Cohesion: 0.08
Nodes (37): ActivityEvent, connectStatsWebSocket(), ExplorerHealth, pipelineApi, PointsPage, PointStats, SubscriptionActivity, chart (+29 more)

### Community 81 - "MarketplaceCatalog.vue"
Cohesion: 0.08
Nodes (31): addCategory(), categories, category, cleanPorts(), dbCategories, { dockerAvailable }, editingId, emit (+23 more)

### Community 82 - "opcua/src/lib.rs"
Cohesion: 0.07
Nodes (18): check_session_alive(), do_connect(), do_subscribe_arc(), do_teardown(), encode_batch(), MAX_RECONNECT_DELAY, MIN_RECONNECT_DELAY, NodeConfig (+10 more)

### Community 83 - "src/core.ts"
Cohesion: 0.08
Nodes (32): agentPullTargetState(), agentState(), agentUpdate(), bufferStatus(), describeCloudFetchError(), formatMaybeAge(), formatMaybeTime(), memoryDiagnostics() (+24 more)

### Community 84 - "core/src/formatter.rs"
Cohesion: 0.10
Nodes (36): AnomalyFields, apply_asset_identity(), apply_enrichment_fields(), attach_ml_enrichment(), build_compact_issue_codes(), build_custom_envelope(), build_ml_envelope(), build_tags_envelope() (+28 more)

### Community 85 - ".collectRouteEntries"
Cohesion: 0.11
Nodes (13): JS Code That Remains (Cannot Move Yet), Next Migration Steps, Non-goals, Phase 2: Reduce JSON round-trips on MQTT path — COMPLETE, Phase 3: Move source filtering to Rust — COMPLETE, Phase 4: Move activity recording to Rust — COMPLETE, Subscription/Binding Model, getOfflineBufferTier() (+5 more)

### Community 86 - "OfflineQueue"
Cohesion: 0.15
Nodes (3): OfflineQueueModel, OfflineQueueRecord, OfflineQueue

### Community 87 - "AnomalyDetectionService"
Cohesion: 0.04
Nodes (21): RunDetectionMethodsResult, getMetricConfig(), MetricMatchContext, parseBufferKey(), resolveSourceId(), createAnomalyWorker(), getAnomalyEngine(), isRustAnomalyAvailable() (+13 more)

### Community 88 - "anomaly/types.ts"
Cohesion: 0.07
Nodes (25): estimateStorageOverhead(), getBaselineKey(), getTimeSlot(), getTimeSlotCount(), AnomalyDefaults, AnomalySimulationConfig, AnomalySimulationService, CompositeBaseline (+17 more)

### Community 89 - "opcua/discovery.ts"
Cohesion: 0.13
Nodes (16): DiscoverySnapshot, OPCUADeviceIdentification, OPCUADeviceIdentificationSchema, cacheKey(), clearDiscoveryCache(), computeStructuralHash(), DiscoveryCache, DiscoveryCacheEntry (+8 more)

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
Cohesion: 0.14
Nodes (24): DeviceCandidateResult, DeviceCandidateStrategy, DeviceCandidateStrategySchema, DiscoveryPoint, generateDeviceCandidates(), objectPathKey(), parseTemplate(), patternDevice() (+16 more)

### Community 94 - "ShellHandler"
Cohesion: 0.17
Nodes (6): MqttPayload, ShellMqttClient, ShellCommand, ShellHandler, ShellHandlerOptions, verifyCommandSignature()

### Community 95 - "ipc/src/lib.rs"
Cohesion: 0.05
Nodes (39): BatchSender, WriteMsg, Batch, Data, Stop, broadcast_frame(), BufReader, BufReader<'a> (+31 more)

### Community 96 - "point-identity-catalog.ts"
Cohesion: 0.16
Nodes (23): Phase 2C-2 implementation and review limits, MAX_MQTT_FIELD_IDENTITIES, AliasRow, CatalogReason, identity(), IdentityRow, isBusy(), isProtocol() (+15 more)

### Community 97 - "BackupsView.vue"
Cohesion: 0.08
Nodes (21): Backup, backups, BackupSchedule, columns, confirmDelete(), confirmRestore(), createBackup(), creating (+13 more)

### Community 98 - "CloudSync"
Cohesion: 0.08
Nodes (6): ConnectionMonitor, PublishMode, CloudSync, StateReporterDeps, CloudTransport, CloudSyncMqttManager

### Community 99 - "commands-e2e.integration.spec.ts"
Cohesion: 0.09
Nodes (19): CommandDestination, PublishDestinationRecord, compactedReaders, explorerMetrics, applyTopicTemplate(), createExternalMqttClientFromDestination(), ExternalMqttClient, ExternalMqttConfig (+11 more)

### Community 100 - "asset-identification.ts"
Cohesion: 0.08
Nodes (29): AssetClassification, AssetTypeMatch, ClassifiablePoint, classifyAsset(), options(), AssetCandidate, AssetDiscoveryObject, AssetDiscoveryPoint (+21 more)

### Community 101 - "PointsTable.vue"
Cohesion: 0.10
Nodes (25): parsedPoints, columns, detailFor(), expandedKeys, filtered, loadPinned(), pinnedNames, pinnedStorageKey() (+17 more)

### Community 103 - "OpcuaNative"
Cohesion: 0.11
Nodes (7): isRustOpcuaAvailable(), loadBinding(), loadOpcuaBinding(), NodeConfig, OpcuaBinding, OpcuaNative, SubscriberConfig

### Community 104 - "cli/package.json"
Cohesion: 0.09
Nodes (23): bin, iotctl, dependencies, undici@^7.28.0, description, devDependencies, @types/node@^22.19.7, typescript@^5.9.3 (+15 more)

### Community 105 - "Logger"
Cohesion: 0.11
Nodes (6): loadNativeBinding(), NativeIpcBinding, NativeIpcInstance, RustSocketServer, writeStr(), SocketOutput

### Community 106 - "with"
Cohesion: 0.08
Nodes (26): with, build-args, cache-from, cache-to, cleanup, context, creds, driver-opts (+18 more)

### Community 107 - "CustomUnitAliasesModel"
Cohesion: 0.15
Nodes (7): CustomUnitAliasesModel, mapDefinitionRow(), UnitAliasesModel, UnitDefinitionRecord, UnitDefinitionsModel, suggestCanonicalUnits(), UnitSuggestion

### Community 108 - "mqtt/adapter.ts"
Cohesion: 0.10
Nodes (22): AUTO_METRICS_SKIP_KEYS, MQTT_UNIT_TO_CANONICAL, MqttSelectorToken, MqttShadowOptions, MqttTraversal, coerceType(), isBinaryPayload(), isUtf8() (+14 more)

### Community 109 - "BaseProtocolAdapter"
Cohesion: 0.12
Nodes (4): BaseProtocolAdapter, pollDevice(), GenericDeviceConfig, TestAdapter

### Community 110 - "JobsFeature"
Cohesion: 0.19
Nodes (3): FeatureLogger, JobsFeature, JobExecutionData

### Community 111 - "units/index.ts"
Cohesion: 0.26
Nodes (17): getUnitCatalog(), convertUnit(), ConvertUnitResult, createUnitNormalizationInterceptor(), unitNormalizationInterceptor(), NO_UNIT_PLACEHOLDERS, normalizeReadingInPlace(), ProtocolMessage (+9 more)

### Community 112 - "AnomalyStorageService"
Cohesion: 0.11
Nodes (9): ALLOWED_TABLES, AnomalyBaselineInsertRecord, AnomalyBaselineRecord, AnomalyBaselineRow, AnomalyStorageService, SQLiteResult, StorageInsertTableMap, StorageTableName (+1 more)

### Community 113 - "scripts"
Cohesion: 0.08
Nodes (25): scripts, build, build:admin, clean, copy:db-assets, copy:pipeline-assets, dev, dev:admin (+17 more)

### Community 114 - "FetchHttpClient"
Cohesion: 0.18
Nodes (3): FetchHttpClient, HttpClient, HttpError

### Community 115 - "What Changes — By Layer"
Cohesion: 0.11
Nodes (18): Context, Cross-system (outside iot-agent), Effort Estimate, Effort Estimation: Rename endpoint tables → source terminology, Impact Summary, Layer 1: SQLite Schema (agent-local, migration-based), Layer 3: API Routes, Layer 5: Rust Modules (+10 more)

### Community 116 - "docker-manager.ts"
Cohesion: 0.11
Nodes (23): DockerAuthConfig, DockerContainerInfo, DockerContainerInfo, DockerStateSyncContext, ManagedContainerSummary, mapDockerStateToServiceState(), syncStateFromDocker(), checkImageUpdate() (+15 more)

### Community 117 - "AgentLogger"
Cohesion: 0.03
Nodes (59): createCommandFeature(), readConfigFromEnv(), MqttCommandConsumer, CommandResultPublisher, DriverFactoryConfig, TargetState, bufferDbPath, bufferWalCheckpointIfDue() (+51 more)

### Community 118 - "commands/service.ts"
Cohesion: 0.11
Nodes (21): CommandDeduplicator, DedupEntry, CommandError, CommandService, tryExtractCommandId(), withTimeout(), CommandErrorCode, CommandResult (+13 more)

### Community 119 - "NetworkView.vue"
Cohesion: 0.06
Nodes (35): activeTab, applyFirewallMode(), drawerOpen, editingRule, firewallColumns, firewallData, firewallDisableConfirmationOpen, firewallIsActive (+27 more)

### Community 121 - ".executeRule"
Cohesion: 0.17
Nodes (3): DiscoveryRule, DiscoveryRuleModel, DiscoveryRunModel

### Community 122 - "BaseFeature"
Cohesion: 0.16
Nodes (4): BaseFeature, FeatureConfig, FeatureLogger, MqttConnection

### Community 123 - "OPCUABrowser.vue"
Cohesion: 0.07
Nodes (34): TopicNode, ConfiguredPoint, ConfiguredPointsPage, ConfiguredPointWithSource, DeviceCandidateStrategy, DeviceDiscoveryPreview, OPCUABrowseNode, OPCUADeviceIdentification (+26 more)

### Community 125 - "steps"
Cohesion: 0.06
Nodes (34): concurrency, cancel-in-progress, group, env, ACCT, FORCE_JAVASCRIPT_ACTIONS_TO_NODE24, GH_REPO, GH_TOKEN (+26 more)

### Community 126 - "capture.ts"
Cohesion: 0.15
Nodes (9): CapturedPacket, FlowId, FlowState, TcpAssembler, TcpAssemblerOptions, TcpStreamHandler, CloseEvent, DataEvent (+1 more)

### Community 127 - "OpcUaReader"
Cohesion: 0.13
Nodes (9): ALLOWED_CHUNKS, OpcUaReader, CONNECTION_MSG_TYPES, MESSAGE_TYPE_NAMES, MIN_MESSAGE_SIZES, OpcuaDecoder, OpcuaDecoderConfig, STATUS_CODE_NAMES (+1 more)

### Community 128 - "forecaster.ts"
Cohesion: 0.08
Nodes (24): calculatePredictionConfidence(), calculateTrendDirection(), calculateTrendStrength(), calculateTrendThreshold(), EMA_PREDICTOR_LOOKBACK, EMAPredictor, estimateLinearTimeToThreshold(), estimateLinearTimeToThresholdResult() (+16 more)

### Community 129 - "MqttUsersTab.vue"
Cohesion: 0.06
Nodes (33): columns, confirmDelete(), createForm, createOpen, creating, deleteUser(), deleting, load() (+25 more)

### Community 131 - "pipeline.service.ts"
Cohesion: 0.10
Nodes (16): pendingTransforms, pipelineEvents, PipelineService, DeviceFilterConfig, PIPELINE_ALLOWED_NODE_TYPES, PipelineFlow, PipelineFlowNode, PipelineInConfig (+8 more)

### Community 132 - "core/config.ts"
Cohesion: 0.06
Nodes (32): BACnetConfig, ConfigManagerEvents, FeatureToggles, IntervalConfig, LoggingConfig, ModbusConfig, ModbusConnectionConfig, MQTTConfig (+24 more)

### Community 133 - "iotctl.ts"
Cohesion: 0.17
Nodes (17): CommandGroup, CommandHandler, CommandMap, humanBytes(), pipelineAdd(), pipelineList(), pipelineRemove(), pipelineSet() (+9 more)

### Community 134 - "compilerOptions"
Cohesion: 0.07
Nodes (26): compilerOptions, outDir, rootDir, exclude, extends, include, compilerOptions, allowJs (+18 more)

### Community 135 - "with"
Cohesion: 0.09
Nodes (23): with, build-args, cache-from, cache-to, context, creds, fetch-depth, file (+15 more)

### Community 136 - "dependencies"
Cohesion: 0.08
Nodes (26): dependencies, bcryptjs@^3.0.3, dockerode@^4.0.2, express@^4.18.2, @influxdata/influxdb-client@~1.33.2, mqtt@^5.14.1, mqtt-pattern@^2.0.0, msgpack-lite@^0.1.26 (+18 more)

### Community 137 - "SourceConnectionFields.vue"
Cohesion: 0.13
Nodes (13): emit, get(), modelOptions, onModelChange(), props, selectedModel, selectedVendor, set() (+5 more)

### Community 138 - "jobs/types.ts"
Cohesion: 0.25
Nodes (5): JobEngine, ActionCommandInput, ActionHandlerInput, ActionResult, JobAction

### Community 139 - "AlertBus"
Cohesion: 0.12
Nodes (23): AlertBus, IncidentCorrelator, wireAdapterAlerts(), wireConnectionAlerts(), ContainerEvent, wireContainerAlerts(), ApiKeyRotatedEvent, wireCredentialAlerts() (+15 more)

### Community 140 - "ConfigManager"
Cohesion: 0.08
Nodes (5): ConfigManager, ConfigStep, ProtocolAdapterDevice, DiscoveryOptionsBuilder, configureAnomalyFeed()

### Community 141 - "BaseMqttClient"
Cohesion: 0.08
Nodes (5): Publish timeout → fast offline detection, BaseMqttClient, current(), onCloseLike(), AzureIotClient

### Community 142 - "normalizeSourceSystem"
Cohesion: 0.14
Nodes (12): CustomUnitAliasRecord, UnitAliasRecord, UnitConversionRuleRecord, seedUnitCatalog(), UnitCatalog, normalizeSourceSystem(), Logger, SeedUnitAlias (+4 more)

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
Cohesion: 0.06
Nodes (33): CreateFirewallRule, FirewallRule, FirewallRuleAction, FirewallRuleModel, FirewallRuleRow, UpdateFirewallRule, validateAction(), castArray() (+25 more)

### Community 152 - ".scheduleReload"
Cohesion: 0.22
Nodes (9): Callback Wiring, Event-Driven Reload (`src/init/adapters.ts`), Events Listened (set up in `setupEndpointAutoReloadListener()`), Fixed: IPC clients=0 on Fresh Container, Fixes Applied, Full Reload (`_fullReload()`), Root Cause — Race Between discovery-complete and reconciliation-complete, Symptom (+1 more)

### Community 153 - "admin/package.json"
Cohesion: 0.13
Nodes (18): dependencies, @ant-design/icons-vue@^7.0.1, ant-design-vue@^4.2.6, axios@^1.7.9, device-agent@file:.., vue@^3.5.13, @xterm/addon-fit@^0.11.0, @xterm/addon-web-links@^0.12.0 (+10 more)

### Community 154 - "canonical-address.ts"
Cohesion: 0.11
Nodes (31): AddressProvenance, bacnet(), BacnetAddressInput, bacnetTypeNumbers, bacnetTypes, canonicalizeAddress(), canonicalizeModbusAddresses(), integer() (+23 more)

### Community 155 - "buildCommands"
Cohesion: 0.28
Nodes (17): adaptersAdd(), adaptersDisable(), adaptersEnable(), adaptersList(), adaptersRemove(), adaptersShow(), deriveState(), formatConnection() (+9 more)

### Community 156 - "build-agent-ci.yml"
Cohesion: 0.18
Nodes (10): concurrency, cancel-in-progress, group, env, FORCE_JAVASCRIPT_ACTIONS_TO_NODE24, name, on, push (+2 more)

### Community 157 - "collection-utils.ts"
Cohesion: 0.11
Nodes (13): InvalidNetworkNameError, Network, NetworkImpl, ComposeNetworkConfig, DockerNetworkConfig, DockerNetworkInspectInfo, normalizeLabels(), getPath() (+5 more)

### Community 159 - "ref_node_sqlite"
Cohesion: 0.06
Nodes (24): columnExists(), loadSqlAsset(), loadTemplateSql(), tableExists(), NativeSqliteMigration, migration, up(), migration (+16 more)

### Community 160 - "BrokerMonitorService"
Cohesion: 0.08
Nodes (9): BrokerMetrics, BrokerMonitorService, walk(), BrokerStatus, JSONSchema, RateSample, SchemaGenerator, TopicHistoryEntry (+1 more)

### Community 161 - "Publish Pipeline Architecture"
Cohesion: 0.06
Nodes (30): Activity Monitor, Backlog Cap (Anti-OOM), Bounded Batch Size (Anti-Snowball), buildPayload() — CAUTION: Format Mismatch, Common Failure Modes, Compression Options, Destination offline detection gap, End-to-End Data Flow (+22 more)

### Community 162 - "containers.ts"
Cohesion: 0.08
Nodes (26): categoriesApi, ContainerApp, ContainerMetricsResponse, containersApi, ContainerService, DeployAppForm, DeployServiceForm, DockerConfig (+18 more)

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
Cohesion: 0.09
Nodes (6): Buffer Flush Fix (loadBindings in manager.ts), createNativeIpcConsumer(), IpcConsumerConfig, loadIpcConsumerBinding(), NativeIpcConsumerBinding, NativeIpcConsumerInstance

### Community 167 - "Phase 2 design: durable source-scoped point identity"
Cohesion: 0.07
Nodes (28): 10. Regression plan and required fixtures, 11. Risks and unresolved decisions, 1. Executive summary, 2. Current lifecycle and findings, 3. Existing identity dependency map, 4. Proposed additive SQLite schema, 5. Canonical protocol addresses, 6. Legacy reconciliation (+20 more)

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
Cohesion: 0.17
Nodes (16): dbBackup(), DbBackupListEntry, DbBackupServiceModule, dbList(), dbPrune(), dbRestore(), dbStats(), dbVerify() (+8 more)

### Community 173 - "steps"
Cohesion: 0.34
Nodes (16): steps, steps, steps, E2E_ADMIN_PASSWORD_FILE, steps, steps, continue-on-error, env (+8 more)

### Community 174 - "package-cli"
Cohesion: 0.20
Nodes (11): arch, package-cli, include, strategy, if, name, needs, runs-on (+3 more)

### Community 179 - "forecaster.rs"
Cohesion: 0.06
Nodes (39): calculate_prediction_confidence(), calculate_trend_direction(), calculate_trend_strength(), calculate_trend_threshold(), EMA_PREDICTOR_LOOKBACK, estimate_time_to_threshold(), FLOAT_EPSILON, ForecastCadenceState (+31 more)

### Community 180 - "MessageBufferSync"
Cohesion: 0.08
Nodes (28): Buffering trigger, Destination Offline Buffer (src/publish/core/buffer.ts), Drain loop (`drainBufferedMessages`), Flush concurrency, Key config (`MessageBufferSync`), Key files, Reconnect flush chain, 1. Durable MQTT message spool (+20 more)

### Community 181 - "anomaly/buffer.ts"
Cohesion: 0.08
Nodes (29): calculateSeverity(), createAnomalyAlert(), createId(), addToBuffer(), addValue(), getBufferStats(), getIQR(), getMAD() (+21 more)

### Community 182 - "decoders/index.ts"
Cohesion: 0.15
Nodes (11): DnsDecoder, RCODES, RECORD_TYPES, HttpDecoder, DecoderRegistry, getDecoderRegistry(), PacketMeta, ProtocolDecoder (+3 more)

### Community 183 - "setup_remote_access.sh"
Cohesion: 0.45
Nodes (14): check_requirements(), configure_cloud_server(), configure_cloud_sshd(), generate_ssh_key(), main(), print_banner(), print_error(), print_info() (+6 more)

### Community 185 - "AppMarketplaceModel"
Cohesion: 0.30
Nodes (3): MarketplaceImage, AppMarketplaceModel, template

### Community 186 - "init/agent.ts"
Cohesion: 0.13
Nodes (17): initAgent(), initializeAgentManager(), initializeCloudLogging(), initializeVpnReconnection(), normalizeOptionalEnvValue(), createHttpClient(), envEnabled(), initLicensing() (+9 more)

### Community 188 - "app.ts"
Cohesion: 0.13
Nodes (22): setHealthReporter(), agent, alertBus, gracefulShutdown(), hasSystemdWatchdog(), health, markFatalAndRecover(), registerRuntimeHealthSubsystems() (+14 more)

### Community 189 - "install.sh"
Cohesion: 0.18
Nodes (23): build_rust_modules(), configure_mosquitto_file_auth(), generate_password(), generate_systemd_unit(), has_interactive_tty(), install_docker_if_needed(), install_mosquitto_if_needed(), install_rust_toolchain() (+15 more)

### Community 191 - "commands-e2e.integration.spec.ts"
Cohesion: 0.12
Nodes (17): ensureSocketDestination(), removeSocketDestination(), socketDestinationName(), AgentRow, PublishDestinationRow, PublishDestinationsModel, decryptData(), decryptDeviceRecord() (+9 more)

### Community 192 - "schema-drift-rule.model.ts"
Cohesion: 0.42
Nodes (4): DriftRuleRow, parseRow(), SchemaDriftRuleModel, DriftRuleConfig

### Community 193 - "ActivityEvent"
Cohesion: 0.20
Nodes (4): ActivityEvent, EventRing, PaginatedResult, PointsCache

### Community 194 - "DetectorRegistry"
Cohesion: 0.11
Nodes (8): DetectorRegistry, ALL_METHODS, DEFAULT_FUSION_THRESHOLD, default_weights(), FusionResult, HARD_DETECTORS, run_fusion(), SOFT_DETECTORS

### Community 195 - "FeatureInitializer"
Cohesion: 0.16
Nodes (3): setCaptureEngine(), setFirewall(), FeatureInitializer

### Community 196 - "handleServiceMenu"
Cohesion: 0.13
Nodes (20): addService(), approveImageUpdate(), cloneService(), confirmRemoveService(), deployTemplate(), deployTemplateAsNewApp(), emptyService(), envToRows() (+12 more)

### Community 197 - "overrides"
Cohesion: 0.14
Nodes (14): overrides, brace-expansion, @grpc/grpc-js, handlebars, ip-address, jsrsasign, path-to-regexp, picomatch (+6 more)

### Community 198 - "infra.ts"
Cohesion: 0.15
Nodes (19): authenticate(), parseCookie(), getConfiguredPointsTotal(), attachShellHandler(), authenticate(), parseCookie(), resolveShell(), SHELL_ALLOWLIST (+11 more)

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
Cohesion: 0.19
Nodes (8): CircularBuffer, test_basic_add_and_stats(), test_circular_wrap(), test_mad(), test_median_even(), test_median_odd(), test_recent_values(), test_reset_flag()

### Community 203 - "capture.ts"
Cohesion: 0.08
Nodes (17): ArpPacketInfo, CaptureFilter, CaptureInterfaceError, CaptureStartOptions, CaptureStatus, IP_PROTOCOL_NAMES, ParsedCapturePayload, WELL_KNOWN_PORTS (+9 more)

### Community 204 - "jobs/monitor.ts"
Cohesion: 0.29
Nodes (6): CloudJob, JobsConfig, JobsOptions, JobStatusUpdate, JobDocument, JobsMqttClient

### Community 206 - ".loop"
Cohesion: 0.15
Nodes (6): AsyncLock, CircuitBreaker, isAuthError(), isRetryableHttpError(), RetryableError, RetryPolicyConfig

### Community 207 - "load"
Cohesion: 0.40
Nodes (11): buildAdvancedConfig(), cleanPorts(), confirmDeployTarget(), deploy(), load(), parseLines(), rowsToEnv(), saveAppDetails() (+3 more)

### Community 208 - "Iotistica Agent"
Cohesion: 0.09
Nodes (23): Admin UI, Admin UI, Agent, Agent Startup Phases, Architecture, CLI (`iotctl`), Cloud-connected, Data Publishing Formats (+15 more)

### Community 209 - "AlertManager"
Cohesion: 0.16
Nodes (5): AlertManager, hash16(), AlertManager, AnomalyAlert, AnomalySeverity

### Community 210 - "express"
Cohesion: 0.13
Nodes (17): express, setLogger(), isHealthCheckPath(), isSilentDebugPath(), logging(), setLogger(), getClientIP(), isLocalhost() (+9 more)

### Community 211 - "🔐 MQTTS/TLS Setup"
Cohesion: 0.09
Nodes (22): 1. Generate CA Certificate (Self-Signed), 2. Configure Mosquitto Broker, 3. Store CA Certificate in API Database, 4. Verify API Sends CA Certificate, 5. Agent Applies TLS Options, Architecture Flow, Check Agent Database, Check Agent Logs (+14 more)

### Community 212 - "normalization-health-tracker.ts"
Cohesion: 0.20
Nodes (7): getNormalizationHealthTracker(), keyFor(), NormalizationHealthSummary, NormalizationHealthTracker, NormalizationIssueSummary, resetNormalizationHealthTrackerForTests(), TrackedIssue

### Community 214 - "graphify.yml"
Cohesion: 0.09
Nodes (22): concurrency, cancel-in-progress, group, env, GRAPHIFY_OUT, jobs, update-graph, name (+14 more)

### Community 215 - "points/catalog.ts"
Cohesion: 0.08
Nodes (36): Ingestion, naming and enrichment, baseKey(), CatalogMetrics, getPointNameCatalog(), InternalMapping, PointNameCatalog, resetPointNameCatalogForTests(), computeProvisionalPointId() (+28 more)

### Community 216 - "doAction"
Cohesion: 0.67
Nodes (4): actionKey(), doAction(), isInFlight(), isServiceBusy()

### Community 217 - "ModbusRegisterMapEditor.vue"
Cohesion: 0.13
Nodes (22): addRow(), applyCsv(), columns, csvOpen, csvText, DATA_TYPE_OPTIONS, emit, emitRows() (+14 more)

### Community 218 - "schema-drift.ts"
Cohesion: 0.31
Nodes (9): formatValue(), humanMs(), KNOWN_FIELDS, OPERATOR_FIELDS, printConfig(), schemaDriftGet(), schemaDriftResetAdvanced(), schemaDriftSet() (+1 more)

### Community 219 - "package"
Cohesion: 0.20
Nodes (10): arch, deb_arch, package, include, name, needs, runs-on, strategy (+2 more)

### Community 221 - "src/api/events.ts"
Cohesion: 0.14
Nodes (12): AgentAlertRow, ANOMALY_SOURCES, eventsRouter, stripDeviceUuidSuffix(), VALID_RESOLUTION_REASONS, withPrettyDeviceName(), AgentAlertModel, cleanDriftFieldName() (+4 more)

### Community 223 - "version"
Cohesion: 0.22
Nodes (9): version, on, push, workflow_dispatch, tags, description, required, type (+1 more)

### Community 224 - "MessageBufferModel"
Cohesion: 0.09
Nodes (16): 2. Buffer Store → `publish.node`, getDbStats(), dataDir, getDatabasePath(), BufferAdmissionDecision, BufferStats, mapRow(), MessageBufferModel (+8 more)

### Community 225 - "bacnet/discovery.ts"
Cohesion: 0.07
Nodes (23): BACNET_INPUT_OBJECT_TYPES, BACNET_OBJECT_TYPES, BACNET_POSSIBLY_COMMANDABLE_OBJECT_TYPES, BACNET_UNITS_CODE_TO_NAME, BACNET_UNITS_SYMBOLS, BACnetArrayElement, BACnetDeviceInfo, BACnetDiscoveryOptions (+15 more)

### Community 226 - "connectLogs"
Cohesion: 0.25
Nodes (8): clearLogs(), connectLogs(), fullApp(), openAppLogs(), openLogs(), parseLogLine(), switchService(), toggleFollow()

### Community 227 - "publish.ts"
Cohesion: 0.25
Nodes (16): devicesList(), discover(), endpointsClean(), formatConnection(), isModbusDiscoveryTarget(), parseConnectionValue(), getFlag(), hasFlag() (+8 more)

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
Cohesion: 0.09
Nodes (27): AssetMetricModel, AssetModel, AssetSignalData, AssetTemplate, AssetTemplateRow, AssetTemplateSignals, asRule(), assetConfirmRequestSchema (+19 more)

### Community 232 - "Phase 2C-3: Trusted Protocol Evidence Integration Design"
Cohesion: 0.10
Nodes (21): 10. Legacy compatibility and preservation, 11. Catalog, SQLite, admission and contention blockers, 12. Proposed test matrix, 13. Proposed implementation slices and review gates, 14. Operational risks, diagnostics and rollback, 15. Verification performed for this design, 16. Open decisions and explicit approval gate, 1. Executive summary and scope (+13 more)

### Community 233 - "JobStatus"
Cohesion: 0.25
Nodes (8): JobStatus, CANCELED, FAILED, IN_PROGRESS, QUEUED, REJECTED, SUCCEEDED, TIMED_OUT

### Community 234 - "connectWs"
Cohesion: 0.24
Nodes (13): cancelPacketFlush(), captureWsUrl(), clearCapture(), connectWs(), disconnectWs(), formatCaptureInterface(), handleInterfaceChange(), loadInterfaces() (+5 more)

### Community 235 - "plugins/index.ts"
Cohesion: 0.07
Nodes (22): 8. Verified field flows and proposed attachment boundary, deviceNameSuffix(), deviceNameSuffixFor(), normalizeForCompare(), toDeviceUuid(), uuidv5(), AdapterConfig, groupFieldNamesByOwningDevice() (+14 more)

### Community 236 - "@playwright/test"
Cohesion: 0.10
Nodes (4): pages, mockApi(), adminPassword, @playwright/test

### Community 237 - "api/mqtt.ts"
Cohesion: 0.09
Nodes (22): BrokerMetrics, BrokerStatus, CompressionSnapshot, FlatTopic, HistoryEntry, HistoryListEntry, JSONSchema, mqttApi (+14 more)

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
Cohesion: 0.22
Nodes (11): badAnyQuality(), badDataQuality(), badSourceQuality(), debouncedPersistFavorites(), degradedDataQuality(), favKey(), isStale(), persistFavorites() (+3 more)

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
Cohesion: 0.09
Nodes (8): mergePinnedDataExplorerPoints(), builtInTabs, DataExplorerTabs, restoreDataExplorerTabs(), sampleApps, sampleConfig, sampleDisabledConfig, snapshot

### Community 247 - "cleanup.sh"
Cohesion: 0.70
Nodes (4): ok(), cleanup.sh script, skip(), warn()

### Community 248 - "smoke.sh"
Cohesion: 0.70
Nodes (4): auth(), fail(), smoke.sh script, step()

### Community 249 - "DiscoveredDevice"
Cohesion: 0.08
Nodes (10): modbus-serial@^8.0.17, modbus-serial, BaseDiscovery, ModbusDiscovery, MqttDiscovery, collectAtLevel(), DiscoveredDevice, DiscoveryDeviceList (+2 more)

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
Cohesion: 0.07
Nodes (16): ConfiguredEndpoint, configuredPointsRouter, dataExplorerViewsRouter, SavedViewResponse, parseCookie(), RANK, requireRole(), router (+8 more)

### Community 255 - ".record_impl"
Cohesion: 0.29
Nodes (3): is_leap(), ms_to_iso(), RecordParams

### Community 256 - "configured-points.ts"
Cohesion: 0.08
Nodes (31): ConfiguredPointRow, ConfiguredPointWithSource, findAssociatedDevice(), getAllConfiguredPointsCached(), getConfiguredPointRows(), getConfiguredPointsPaginated(), identityLabel(), isDeferred() (+23 more)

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
Cohesion: 0.22
Nodes (9): 11. Proposed regression matrix, 12. Unresolved decisions and risks, 13. Explicit approval gates, 1. Executive summary, 3. Phase 2B execution verification, 4. Proposed internal catalog contract, 6. Legacy reconciliation decision table, 9. Failure, compatibility and rollback (+1 more)

### Community 266 - "publish/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 267 - "SourcePointsPanel.vue"
Cohesion: 0.11
Nodes (13): columns, drawerOpen, emit, error, isTruncated, loading, PointRow, props (+5 more)

### Community 275 - "opcua/device-identity.ts"
Cohesion: 0.13
Nodes (13): 7. Protocol evidence matrix, browseHierarchicalReferences(), collectOpcuaDeviceSnapshot(), IdentifiedDevice, IDENTIFIER_PRIORITY, identifyDevices(), scanRecursive(), good (+5 more)

### Community 276 - "PointDetailsDrawer.vue"
Cohesion: 0.13
Nodes (9): close(), emit, Point, pointName(), props, resolveDisabledReason, resolveModalOpen, resolveTarget (+1 more)

### Community 278 - "analytics/anomaly/device-state.ts"
Cohesion: 0.31
Nodes (10): extractRawDeviceState(), extractStateField(), fallbackStateForProtocol(), FAULT_TOKENS, IDLE_TOKENS, normalizeDeviceState(), normalizeNumericState(), normalizeStringState() (+2 more)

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

### Community 296 - "NativeBufferStore"
Cohesion: 0.15
Nodes (6): checkpoint_if_due(), delete_ids_chunked(), delete_oldest_impl(), increment_metric(), is_critical(), NativeBufferStore

### Community 297 - "ewma.rs"
Cohesion: 0.15
Nodes (8): CACHE_MAX_SIZE, DEFAULT_EWMA_ALPHA, DEFAULT_EWMA_THRESHOLD, EVICTION_FRACTION, EVICTION_THRESHOLD, EWMADetector, EwmaState, MIN_EWMA_SAMPLES

### Community 298 - "downloadCsv"
Cohesion: 0.28
Nodes (8): deviceName(), downloadCsv(), originalName(), pointDisplayNames, pointName(), sourceName(), valueText(), Routing Rules (`route` object)

### Community 300 - "AdapterInitializer"
Cohesion: 0.29
Nodes (3): Startup Sequence (`src/init/features.ts`), AdapterInitializer, resumeLeakDetection()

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

### Community 306 - ".get_latest_points_paginated_impl"
Cohesion: 0.29
Nodes (4): filtered_metrics(), PaginationOpts, quality_filters_and_stats_include_data_quality_without_double_counting(), record()

### Community 308 - "confidence-policy.ts"
Cohesion: 0.39
Nodes (4): unitCheck(), assessUnitConfidence(), UNIT_PROVENANCE_CONFIDENCE, UnitProvenance

### Community 309 - "alerts/incident-correlator.ts"
Cohesion: 0.14
Nodes (10): ALERT_THRESHOLDS, escalateSeverity(), SEVERITY_RANK, AgentEventRow, AgentIncidentRow, EventSource, ResolutionReason, AgentEventInsert (+2 more)

### Community 310 - "docker-image-usage.ts"
Cohesion: 0.23
Nodes (6): AppWithServices, DockerImageUsage, getDockerImageUsageByApp(), normalizeImageReference(), getMarketplaceCategories(), MarketplaceCategoriesModel

### Community 311 - ".debug"
Cohesion: 0.22
Nodes (5): blankRecord(), DiagnosableSession, fmt(), OpcuaDeviceDiagnosticRecord, OpcuaStartupDiagnostics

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

### Community 317 - "Logger"
Cohesion: 0.10
Nodes (6): ConsoleLogger, batchStats(), EndpointCounters, OpcuaPerfMonitor, rate(), Logger

### Community 320 - "device-manager.unit.spec.ts"
Cohesion: 0.16
Nodes (4): DeviceRecord, Agent, MockDatabaseClient, MockUuidGenerator

### Community 322 - "core/manager.ts"
Cohesion: 0.03
Nodes (50): clearCodecCaches(), createJsonPayload(), createMsgpackPayload(), decodeCache, decodeHexId(), decodeUuid(), deserializePayload(), encodeCache (+42 more)

### Community 323 - "plugin-loader.ts"
Cohesion: 0.16
Nodes (8): BUILT_IN_PROTOCOLS, EXTERNAL_PLUGIN_API_VERSION, ExternalPluginContext, ExternalPluginDefinition, ExternalPluginModule, PluginLoader, ExternalPluginManifest, ProtocolAdapterStarter

### Community 325 - ".initDevicePublish"
Cohesion: 0.25
Nodes (5): Config Assembly (`initDevicePublish()`, line ~290), DevicePublish Initialization (`src/init/features.ts`), Diagnostic Logging (added for clients=0 investigation), Early Return Conditions, setDevicePublish()

### Community 327 - "ipc-core"
Cohesion: 0.67
Nodes (3): ipc, ipc-core, opcua-subscriber

### Community 328 - "IPC Core — Shared Rust Crate"
Cohesion: 0.20
Nodes (9): `BatchSender`, Cargo Workspace, Cross-Addon Pointer Bridge, Data Flow, IPC Core — Shared Rust Crate, Key Types (`modules/ipc-core/src/lib.rs`), Overview, Purpose (+1 more)

### Community 330 - "SourceDrawer.vue"
Cohesion: 0.14
Nodes (14): SourceTestResult, close(), connectionWithDefaults(), emit, form, formRef, onProtocolChange(), props (+6 more)

### Community 331 - "AgentModel"
Cohesion: 0.26
Nodes (3): AgentModel, isEncrypted(), migrateToEncrypted()

### Community 332 - "plugins/types.ts"
Cohesion: 0.06
Nodes (33): zod, PointNameMappingRow, bacnetObjectTypes, discoveryPointKey(), mergeDiscoveredPoints(), MetricsConfig, MetricsSummary, Endianness (+25 more)

### Community 337 - "TailscaleManager"
Cohesion: 0.30
Nodes (3): execAsync, spawnAsync(), TailscaleManager

### Community 338 - "Connection"
Cohesion: 0.17
Nodes (10): AdmissionDecision, BufferStats, can_accept_impl(), epoch_ms(), get_metric(), get_stats_impl(), has_column(), rand_hex() (+2 more)

### Community 339 - "MqttUserModel"
Cohesion: 0.27
Nodes (4): MqttUser, MqttUserModel, MqttUserRow, parseRow()

### Community 340 - "opcua-device-identification.test.ts"
Cohesion: 0.33
Nodes (5): config, good, id(), makeSession(), ref()

### Community 341 - "validation.ts"
Cohesion: 0.23
Nodes (10): isEmpty(), isObject(), checkBooleanish(), checkFalsey(), CheckIntOptions, checkTruthy(), FALSEY, TRUTHY (+2 more)

### Community 346 - "publish-core"
Cohesion: 0.67
Nodes (3): mqtt-publish, publish, publish-core

### Community 347 - "watchdog.ts"
Cohesion: 0.22
Nodes (11): execFileAsync, HealthCheckFn, HealthCheckResult, normalizeHealthResult(), notifyReady(), notifySystemd(), sendNotification(), startWatchdog() (+3 more)

### Community 349 - "opcua-decoder.unit.spec.ts"
Cohesion: 0.24
Nodes (7): buildAbort(), buildERR(), buildHEL(), buildOPN(), buildRHE(), META, writeOpcUaString()

### Community 351 - "ModbusAdapter"
Cohesion: 0.09
Nodes (5): DeviceMetrics, ModbusAdapter, pollLoop(), ModbusDevice, IDeviceStatus

### Community 352 - "devDependencies"
Cohesion: 0.20
Nodes (10): devDependencies, @playwright/test@^1.65.0, typescript@^5.7.2, vite@^6.0.11, @vitejs/plugin-vue@^5.2.1, vue-tsc@^2.2.0, typescript, vite (+2 more)

### Community 353 - "TopicTree.vue"
Cohesion: 0.20
Nodes (6): collapsedSet, emit, localCollapsed, props, sorted, toggle()

### Community 354 - "jobs/types.ts"
Cohesion: 0.11
Nodes (17): ActionCommandInputSchema, ActionHandlerInputSchema, ActionType, RUN_COMMAND, RUN_HANDLER, JobActionSchema, JobCondition, JobConditionSchema (+9 more)

### Community 355 - "cleanup_expired_impl"
Cohesion: 0.25
Nodes (10): civil_from_days(), cleanup_expired_impl(), days_from_civil(), epoch_ms_to_iso(), epoch_to_parts(), iso_minus_ms(), iso_plus_hours(), iso_plus_ms() (+2 more)

### Community 356 - "publish-formatter.ts"
Cohesion: 0.18
Nodes (7): BatchConfig, BatchResult, BatchTiming, DatasetConfig, NativePublishFormatter, ProcessedChunk, SerializeResult

### Community 357 - ".constructor"
Cohesion: 0.38
Nodes (9): getBufferStatusPayload(), getHealthPayload(), getHealthReportPayload(), getHealthReportSafe(), getLifecycleStateSafe(), getReadinessPayload(), getReadinessSafe(), initVpnActions() (+1 more)

### Community 358 - "VolumeImpl"
Cohesion: 0.27
Nodes (3): Volume, VolumeImpl, InternalInconsistencyError

### Community 361 - "anomaly/package.json"
Cohesion: 0.17
Nodes (12): devDependencies, @napi-rs/cli@^2.18.0, @napi-rs/cli, main, name, napi, name, private (+4 more)

### Community 363 - "HttpClient"
Cohesion: 0.09
Nodes (8): CompressionStats, FetchHttpClient, HttpClient, HttpClientOptions, HttpError, CompressionStats, HttpClientOptions, HttpResponse

### Community 364 - "BACnetObjectType"
Cohesion: 0.20
Nodes (10): BACnetObjectType, ANALOG_INPUT, ANALOG_OUTPUT, ANALOG_VALUE, BINARY_INPUT, BINARY_OUTPUT, BINARY_VALUE, MULTI_STATE_INPUT (+2 more)

### Community 365 - "schema-drift-rule-template.model.ts"
Cohesion: 0.35
Nodes (4): DriftRuleTemplate, parseRow(), SchemaDriftRuleTemplateModel, TemplateRow

### Community 367 - "Rust OPC UA Subscriber (`modules/opcua/src/lib.rs`)"
Cohesion: 0.33
Nodes (6): client_handle Gotcha (opcua-rs 0.12), Data Change Callback (lines 605–670), Library, MonitoredItem Struct (subscription.rs), Rust OPC UA Subscriber (`modules/opcua/src/lib.rs`), Subscription Flow (`do_subscribe_arc()`, ~line 448–845)

### Community 368 - ".reconcile"
Cohesion: 0.28
Nodes (6): buildAclContent(), contentHash(), execFileAsync, MqttFileAuthReconciler, readExistingHash(), writeAtomic()

### Community 369 - "state-introspection.ts"
Cohesion: 0.29
Nodes (7): getReconciliationStatus(), ManagerStatus, printStateDetails(), ReconciliationAppStatus, ReconciliationServiceStatus, ReconciliationStatus, uniq()

### Community 370 - "seasonality.rs"
Cohesion: 0.33
Nodes (9): get_minimum_samples(), get_time_slot(), get_time_slot_count(), test_day_night(), test_hourly(), test_minimum_samples(), test_none_returns_minus_one(), test_slot_counts() (+1 more)

### Community 371 - "drift-presets.ts"
Cohesion: 0.25
Nodes (6): ADVANCED_DRIFT_DEFAULTS, DriftOptionsInner, SENSITIVITY_LEVELS, SENSITIVITY_PRESETS, SensitivityFields, SensitivityLevel

### Community 373 - "points/catalog.ts"
Cohesion: 0.23
Nodes (6): Backend limitations and follow-up, Point picker identity limitations, PointCatalogEntry, pointCatalogRouter, mapRow(), PointNameMappingsModel

### Community 376 - "compilerOptions"
Cohesion: 0.22
Nodes (8): compilerOptions, module, moduleResolution, noEmit, strict, target, types, include

### Community 377 - "scripts"
Cohesion: 0.33
Nodes (6): scripts, build, dev, preview, test:e2e, test:e2e:ui

### Community 378 - "insert_record"
Cohesion: 0.40
Nodes (4): BufferInner, EnqueueInput, get_ttl_hours(), insert_record()

### Community 380 - "🎯 Quick Start"
Cohesion: 0.40
Nodes (5): Anomaly Detection (Edge AI), CLI Tool - iotctl, Identifying assets, 🎯 Quick Start, Simulation Mode

### Community 382 - "install-unit-generation.unit.spec.ts"
Cohesion: 0.60
Nodes (5): buildTestPreamble(), generateUnit(), INSTALL_SH, runBash(), validateOnly()

### Community 383 - "IPC Server"
Cohesion: 0.40
Nodes (5): IPC Server, IPC Server Creation (`src/plugins/index.ts:535`), Rust IPC (`src/core/napi/socket-server.ts`), Socket Address Source, socketPath()

### Community 385 - "10. Independently reviewable implementation plan"
Cohesion: 0.50
Nodes (4): 10. Independently reviewable implementation plan, Phase 2C-2: isolated catalog service, Phase 2C-3: trusted protocol evidence, Phase 2C-4: internal resolution

## Knowledge Gaps
- **94 isolated node(s):** `ABCD`, `BADC`, `CDAB`, `DCBA`, `Append` (+89 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 4213 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **78 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `vue` connect `AppLayout.vue` to `MqttUsersTab.vue`, `AnomalyView.vue`, `ContainersView.vue`, `AssetsView.vue`, `SettingsView.vue`, `types/index.ts`, `SourceConnectionFields.vue`, `DeviceDrawer.vue`, `SourcePointsPanel.vue`, `useSystemStats.ts`, `DataExplorer.vue`, `PointDetailsDrawer.vue`, `DestinationsView.vue`, `admin/package.json`, `DestinationConfigFields.vue`, `DiscoveryDrawer.vue`, `DriftRuleDrawer.vue`, `containers.ts`, `PointPickerModal.vue`, `EnergyTab.vue`, `SubscriptionDrawer.vue`, `MessageViewer.vue`, `MaintenanceTab.vue`, `AlertsView.vue`, `SourcesView.vue`, `CreateViewDrawer.vue`, `TerminalView.vue`, `DashboardView.vue`, `DiscoveryRulesView.vue`, `CreateDatasetDrawer.vue`, `SourceDrawer.vue`, `data-explorer-point-key.ts`, `MarketplaceCatalog.vue`, `ModbusRegisterMapEditor.vue`, `CaptureTab.vue`, `TopicTree.vue`, `BackupsView.vue`, `PointsTable.vue`, `api/mqtt.ts`, `NetworkView.vue`, `OPCUABrowser.vue`?**
  _High betweenness centrality (0.185) - this node is a cross-community bridge._
- **Are the 4 inferred relationships involving `getDatabase()` (e.g. with `2. Verified implementation and baseline` and `4. Proposed internal catalog contract`) actually correct?**
  _`getDatabase()` has 4 INFERRED edges - model-reasoned connections that need verification._
- **What connects `ABCD`, `BADC`, `CDAB` to the rest of the system?**
  _94 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `init.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.02287131441168366 - nodes in this community are weakly interconnected._
- **Why does `AgentLogger` connect `AgentLogger` to `QuarantineStore`, `init.ts`, `actions.ts`, `CaptureEngine`, `core/config.ts`, `jobs/types.ts`, `ConfigManager`, `BaseMqttClient`, `BACnetDiscovery`, `core/index.ts`, `.warnSync`, `AgentFirewall`, `EndpointModel`, `features.ts`, `detectors.ts`, `StateManager`, `.infoSync`, `WireGuardManager`, `CloudMqttClient`, `Agent`, `licensing/service.ts`, `MessageBufferSync`, `ContainerManager`, `HealthArbiter`, `container-manager.ts`, `init/agent.ts`, `sync/index.ts`, `app.ts`, `commands-e2e.integration.spec.ts`, `DevicePublish`, `core/manager.ts`, `health-check.ts`, `plugin-loader.ts`, `infra.ts`, `getDatabase`, `AgentModel`, `plugins/types.ts`, `jobs/monitor.ts`, `RetryManager`, `capture.ts`, `CredentialManager`, `TailscaleManager`, `express`, `.loop`, `memory.ts`, `OfflineQueue`, `anomaly/types.ts`, `opcua/discovery.ts`, `watchdog.ts`, `ShellHandler`, `GcpIotClient`, `bacnet/discovery.ts`, `CloudSync`, `commands-e2e.integration.spec.ts`, `BaseOrchestratorDriver`, `plugins/index.ts`, `AnomalyStorageService`, `.reconcile`, `FetchHttpClient`, `docker-manager.ts`, `commands/service.ts`, `AwsIotClient`, `DiscoveredDevice`, `.discover`?**
  _High betweenness centrality (0.110) - this node is a cross-community bridge._
- **Are the 4 inferred relationships involving `PublishManager` (e.g. with `Anomaly, persistence, publishing and views` and `Phase 2C-4: internal resolution`) actually correct?**
  _`PublishManager` has 4 INFERRED edges - model-reasoned connections that need verification._
- **Should `actions.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.02232019840176357 - nodes in this community are weakly interconnected._