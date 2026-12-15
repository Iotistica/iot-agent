/**
 * Data Models
 * ===========
 * 
 * Database models for endpoints and outputs
 */

// Device model (provisioning and registration)
export { AgentModel as DeviceModel } from './agent.model';
export type { Agent as Device } from './agent.model';

// Endpoint device models (CRUD operations for protocol endpoints)
export { EndpointModel } from './endpoint.model';
export type { Endpoint } from './endpoint.model';

// device output configuration (protocol adapter outputs)
export { EndpointOutputModel } from './endpoint-outputs.model';
export type { DeviceEndpointOutput } from './endpoint-outputs.model';

// Agent metadata (discovery, etc.)
export { MetadataModel } from './metadata.model';
export { StateSnapshotModel } from './state-snapshot.model';
export type { StateSnapshotRecord, StateSnapshotType } from './state-snapshot.model';
export { RetryStateModel } from './retry-state.model';
export type { RetryStateRecord } from './retry-state.model';
export { DatabaseModel } from './database.model';
export { OfflineQueueModel } from './offline-queue.model';
export type { OfflineQueueRecord } from './offline-queue.model';

// Message buffer (offline queue for MQTT)
export { MessageBufferModel } from './buffer.model';
export type { MessageBufferRecord, BufferStats, BufferAdmissionDecision } from './buffer.model';

// Schema drift persistence
export { SchemaDriftModel } from './schema-drift.model';
export type {
	DriftSeverity,
	DriftType,
	PersistedBaselineState,
	PersistedTypeFrequency,
	SchemaDriftEvent,
	SchemaDriftStore,
} from './schema-drift.model';

// Publish control persistence
export { PublishDestinationsModel} from './publish-destinations.model';
export type { PublishDestinationRecord as PublisherRecord, DestinationType as PublisherType } from './publish-destinations.model';
export { PublishSubscriptionsModel } from './publish-subscriptions.model';
export type {
	PublishPayloadFormat,
	PublishSubscriptionRecord,
	PublishSubscriptionRoute,
	SubscriptionCompression,
} from './publish-subscriptions.model';

// Protocol devices (physical/logical devices behind protocol endpoints)
export { DeviceModel as ProtocolDevicesModel } from './device.model';
export type { Device as ProtocolDevice } from './device.model';

// Device operational-state transition history (predictive-maintenance enrichment)
export { DeviceStateHistoryModel } from './device-state-history.model';
export type { DeviceStateHistoryRecord } from './device-state-history.model';

// Unit Normalization Service catalog (canonical units + protocol aliases)
export { UnitDefinitionsModel, UnitAliasesModel } from './unit-catalog.model';
export type { UnitDefinitionRecord, UnitAliasRecord } from './unit-catalog.model';

// Admin-created unit aliases (the dashboard "Resolve unit" action) — separate
// from the built-in, reseeded-on-startup unit_aliases table above.
export { CustomUnitAliasesModel } from './custom-unit-aliases.model';
export type { CustomUnitAliasRecord } from './custom-unit-aliases.model';

// Global unit conversion rules (Settings > Units tab) — convert numeric values
// between canonical units at the interceptor level, before any subscription.
export { UnitConversionRulesModel } from './unit-conversion-rules.model';
export type { UnitConversionRuleRecord } from './unit-conversion-rules.model';

// Point Name Normalization identity cache (operational, runtime-written — not reference data)
export { PointNameMappingsModel } from './point-name.model';
export type { PointNameMappingRecord } from './point-name.model';

// Data Explorer saved views (per-user named point collections)
export { DataExplorerViewModel } from './data-explorer-view.model';
export type { DataExplorerViewRecord } from './data-explorer-view.model';

// ML Dataset definitions (per-user dataset configurations for the ML Dataset Builder)
export { MlDatasetModel } from './ml-dataset.model';
export type { MlDatasetRecord } from './ml-dataset.model';

// Database-backed application marketplace catalog
export { AppMarketplaceModel } from './app-marketplace.model';
