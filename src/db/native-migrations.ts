import { migration as squashedInitialSchema } from './migrations/20260312020000_squashed_initial_schema.js';
import { migration as bootstrapAdminUser } from './migrations/20261122000000_bootstrap_admin_user.js';
import { migration as seedMissingData } from './migrations/20261122010000_seed_missing_data.js';
import { migration as bumpOpcuaBuffer } from './migrations/20261123010000_bump_opcua_buffer.js';
import { migration as createEndpointDataPoints } from './migrations/20261127010000_create_endpoint_data_points.js';
import type { NativeSqliteMigration } from './migration-types.js';
import { migration as createIpcBufferQueue } from './migrations/20261127020000_create_ipc_buffer_queue.js';
import { migration as stripStateDatapoints } from './migrations/20261206010000_strip_state_datapoints.js';
import { migration as trimDriftLog } from './migrations/20261206020000_trim_drift_log.js';
import { migration as resetAnomalyBaselines } from './migrations/20261207010000_reset_anomaly_baselines.js';
import { migration as assetPointBindings } from './migrations/20261211010000_asset_point_bindings.js';
import { migration as assetTemplates } from './migrations/20261213010000_asset_templates.js';
import { migration as assetTemplatePriorityEnabled } from './migrations/20261213040000_asset_template_priority_enabled.js';
import { migration as createEquipmentTypes } from './migrations/20261213050000_create_equipment_types.js';
import { migration as createUnitConversionRules } from './migrations/20261215010000_create_unit_conversion_rules.js';
import { migration as assetBindingProvisionalId } from './migrations/20261214010000_asset_binding_provisional_id.js';
import { migration as createMqttBrokers } from './migrations/20261217010000_create_mqtt_brokers.js';
import { migration as addMqttBrokerTopicFilter } from './migrations/20261217020000_add_mqtt_broker_topic_filter.js';

export const nativeMigrations: NativeSqliteMigration[] = [
	squashedInitialSchema,
	bootstrapAdminUser,
	seedMissingData,
	bumpOpcuaBuffer,
	createEndpointDataPoints,
	createIpcBufferQueue,
	stripStateDatapoints,
	trimDriftLog,
	resetAnomalyBaselines,
	assetPointBindings,
	assetTemplates,
	assetTemplatePriorityEnabled,
	createEquipmentTypes,
	createUnitConversionRules,
	assetBindingProvisionalId,
	createMqttBrokers,
	addMqttBrokerTopicFilter,
];