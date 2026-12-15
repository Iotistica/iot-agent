/**
 * Protocol adapter manager.
 */

import { EventEmitter } from "events";
import * as mqttPattern from "mqtt-pattern";
import { type AgentLogger } from "../logging/agent-logger.js";
import { ModbusAdapter } from "./modbus/adapter.js";
import { type ModbusAdapterConfig, normalizeModbusRegisters } from "./modbus/types.js";
import { MqttAdapter, type MqttReadingEvidence, type MqttShadowOptions } from "./mqtt/adapter.js";
import { type MqttAdapterConfig } from "./mqtt/types.js";
import { type ISocketServer, RustSocketServer } from "../core/napi/socket-server.js";
import {
	type DeviceDataPoint,
	type ExternalPluginConfig,
	type IProtocolAdapter,
	type ProtocolAdapterStarter,
	type SocketOutput,
} from "./types.js";
import { PluginLoader } from "./plugin-loader.js";
import { EndpointOutputModel } from "../db/models/endpoint-outputs.model.js";
import { deviceNameSuffixFor, toDeviceUuid } from "../db/models/device.model.js";
import { EndpointModel, type Endpoint } from "../db/models/endpoint.model.js";
import { DeviceModel } from "../db/models/device.model.js";
import { getDatabase } from "../db/sqlite.js";
import { createIdentities, resolveEndpoints } from "../points/configured-point-resolver.js";
import { canonicalizeAddress } from "../points/canonical-address.js";
import { resolveMqttConfiguredFields } from "../points/mqtt-configured-fields.js";
import { isEventLoopHealthy, getEventLoopDelayMs } from "../system/memory.js";
import { loadOpcuaBinding, isRustOpcuaAvailable, type OpcuaNative } from "../core/napi/opcua-native.js";
import { explorerMetrics, monitoredReaders, ipcReaders } from "../publish/core/explorer-metrics.js";

// Type-only import.
import type { OPCUAAdapterConfig, OPCUADeviceConfig, OPCUADataPoint } from "./opcua/types.js";
import type { OPCUAAdapter, OpcuaNamespaceEvidence, OpcuaShadowOptions } from "./opcua/adapter.js";
import { OPCUAConnectionSchema } from "./opcua/types.js";
import { BACnetAdapter } from "./bacnet/adapter.js";
import { type BACnetAdapterConfig } from "./bacnet/types.js";
import type { OpcuaAddressInput } from "../points/canonical-address.js";

interface OpcuaIdentityState {
	evidence: OpcuaNamespaceEvidence;
	isCurrent(): boolean;
	lookup: ReadonlyMap<string, string>;
	addressKeys: ReadonlyMap<string, string>;
	retry?: ReturnType<typeof setTimeout>;
}

interface MqttIdentityState {
	snapshot: string;
	lookup: ReadonlyMap<string, string>;
	filters: readonly string[];
	ambiguityReported: boolean;
	retryAfter: number;
}

type MqttSourceRows = ReturnType<ReturnType<ReturnType<typeof getDatabase>['prepare']>['all']>;

function hasOpcuaReadingEvidence(adapter: IProtocolAdapter): adapter is IProtocolAdapter & Pick<OPCUAAdapter, "getReadingEvidence"> {
	return "getReadingEvidence" in adapter && typeof adapter.getReadingEvidence === "function";
}

function matchesOpcuaConfiguration(endpoint: Endpoint, evidence: OpcuaNamespaceEvidence): boolean {
	if (!endpoint.enabled || endpoint.protocol !== "opcua" || endpoint.name !== evidence.deviceName) return false;
	const expected = OPCUAConnectionSchema.safeParse(endpoint.connection);
	const actual = OPCUAConnectionSchema.safeParse(evidence.device.connection);
	if (!expected.success || !actual.success || JSON.stringify(expected.data) !== JSON.stringify(actual.data)) return false;
	const transport = OPCUAConnectionSchema.safeParse(evidence.transportConnection);
	if (!transport.success ||
		new URL(expected.data.endpointUrl).href !== new URL(transport.data.endpointUrl).href ||
		expected.data.username !== transport.data.username ||
		expected.data.password !== transport.data.password ||
		expected.data.securityMode !== transport.data.securityMode ||
		expected.data.securityPolicy !== transport.data.securityPolicy ||
		expected.data.certificateTrustMode !== transport.data.certificateTrustMode ||
		expected.data.expectedServerThumbprint !== transport.data.expectedServerThumbprint) return false;
	const bindings = (points: readonly unknown[]): Array<[unknown, unknown]> | undefined => {
		const result: Array<[unknown, unknown]> = [];
		for (const point of points) {
			if (typeof point !== "object" || point === null || Array.isArray(point)) return undefined;
			const record = point as Record<string, unknown>;
			result.push([record.name, record.nodeId]);
		}
		return result;
	};
	const expectedPoints = bindings(Array.isArray(endpoint.data_points) ? endpoint.data_points : []);
	const actualPoints = bindings(evidence.device.dataPoints);
	return expectedPoints !== undefined && actualPoints !== undefined &&
		JSON.stringify(expectedPoints) === JSON.stringify(actualPoints);
}

export interface AdapterConfig {
	modbus?: { enabled: boolean; config?: ModbusAdapterConfig };
	can?: { enabled: boolean };
	opcua?: { enabled: boolean; config?: OPCUAAdapterConfig };
	snmp?: { enabled: boolean };
	mqtt?: { enabled: boolean; config?: MqttAdapterConfig };
	bacnet?: { enabled: boolean; config?: BACnetAdapterConfig };
	plugins?: ExternalPluginConfig[];
}

/**
 * Groups a connection's configured data points by which logical device each
 * one actually belongs to, for declaring device schemas to schema drift.
 *
 * One "device" in adapter/config terms can be a single connection spanning
 * many logical devices — e.g. OPC-UA: one server connection whose
 * dataPoints cover every AHU/BMS/Boiler/etc., each data point carrying its
 * own `device_name` for the folder it actually belongs to (see
 * OPCUADataPointSchema.device_name). Declaring the whole flat list under the
 * connection's own name (`fallbackDeviceName`) would land every logical
 * device's fields in one bucket that doesn't correspond to anything schema
 * drift actually tracks — each data point's own device_name must be used
 * when present. Falls back to `fallbackDeviceName` for data points with no
 * device_name of their own — true single-device sources (most Modbus,
 * per-device BACnet), where the connection name already is the device.
 */
export function groupFieldNamesByOwningDevice(
	fallbackDeviceName: string,
	dataPoints: unknown[],
	onConflict?: (owner: string, keptUuid: string, ignoredUuid: string) => void,
): Map<string, { fields: string[]; deviceUuid?: string }> {
	const fieldsByDevice = new Map<string, { fields: string[]; deviceUuid?: string }>();

	for (const dp of dataPoints) {
		if (!dp || typeof dp !== "object") continue;
		const fieldName = (dp as { name?: unknown }).name;
		if (typeof fieldName !== "string" || fieldName.length === 0) continue;

		const ownerRaw = (dp as { device_name?: unknown }).device_name;
		const owner = typeof ownerRaw === "string" && ownerRaw.length > 0 ? ownerRaw : fallbackDeviceName;
		const deviceUuidRaw = (dp as { device_uuid?: unknown }).device_uuid;
		const deviceUuid = typeof deviceUuidRaw === "string" && deviceUuidRaw.length > 0 ? deviceUuidRaw : undefined;

		const existing = fieldsByDevice.get(owner);
		if (existing) {
			existing.fields.push(fieldName);
			if (!existing.deviceUuid && deviceUuid) {
				existing.deviceUuid = deviceUuid;
			} else if (existing.deviceUuid && deviceUuid && existing.deviceUuid !== deviceUuid) {
				// Contradictory source data: two data points claim the same
				// owning device name but report different device_uuid tags —
				// should be impossible for well-formed discovery output (one
				// DeviceUUID marker per device folder), so this is reported
				// rather than silently resolved either way. First-seen wins
				// deterministically; the conflict itself is never swallowed.
				onConflict?.(owner, existing.deviceUuid, deviceUuid);
			}
		} else {
			fieldsByDevice.set(owner, { fields: [fieldName], deviceUuid });
		}
	}

	return fieldsByDevice;
}

/**
 * Resolves the same enriched display deviceName a reading would get, given
 * only the raw identity fields (no full DeviceDataPoint needed) — shared by
 * AdapterManager's live-telemetry enrichment (enrichWithEndpointUuid) and its
 * schema-declaration path (the device-connected handler), so both land in
 * the same downstream device bucket for the same physical device. A
 * standalone, exported function (not a class method) for the same reason
 * groupFieldNamesByOwningDevice is above it: this is the core identity logic
 * and needs to be directly unit-testable.
 *
 * Returns undefined only when there's neither a source-provided device
 * identity (sourceDeviceUuid) nor an endpoint UUID on file for this device
 * name — matching enrichWithEndpointUuid's "leave unchanged" behavior for
 * that case.
 */
export function resolveEnrichedDeviceName(
	deviceName: string,
	resolvedDisplayName: string | undefined,
	sourceDeviceUuid: string | undefined,
	endpointUuidByName: Map<string, string>,
): { deviceName: string; displayBase: string; endpoint_uuid?: string; device_uuid: string } | undefined {
	const endpointUuid = endpointUuidByName.get(deviceName);

	// endpointUuidByName is keyed by the shared connection's own name (e.g.
	// "opcua"), never by an individual logical device's name (e.g.
	// "Meter-1") — so for a protocol where many physical devices share one
	// connection/endpoint row, this lookup always misses even when the
	// reading itself carries a perfectly good source-provided device
	// identity (sourceDeviceUuid). Only bail out when NEITHER is available
	// — endpoint-map availability must not gate source-provided identity.
	if (!endpointUuid && !sourceDeviceUuid) {
		return undefined;
	}

	// Prefer source-provided device_uuid, canonicalized through the same
	// conversion DeviceModel.syncFromEndpoint() uses for the `devices`
	// table's own uuid column (toDeviceUuid: passes real UUIDs through
	// unchanged, derives a stable uuidv5 hash from a non-UUID vendor tag) —
	// so a reading's device_uuid always agrees with that table's uuid for
	// the same physical device. Falls back to the endpoint's own UUID only
	// when the reading has no device-level identity of its own.
	//
	// endpoint_uuid stays best-effort here (present only when
	// endpointUuidByName has an entry for this deviceName — always true for
	// BACnet/Modbus, never true for a multi-device OPC-UA connection).
	// That's a known, documented gap, not correct final semantics:
	// device_uuid (the specific device) and endpoint_uuid (the connection it
	// is reachable through) are two different identities, and for OPC-UA
	// both are knowable in principle — the connection's own UUID already
	// exists in EndpointModel, it's just not resolvable from this
	// function's current inputs (only the logical device's name, not the
	// connection's). Properly resolving endpoint_uuid independently of this
	// device-name-keyed map is a follow-up, not something to treat as
	// already solved here.
	const device_uuid = sourceDeviceUuid ? toDeviceUuid(sourceDeviceUuid) : endpointUuid!;

	// Build a stable display name suffix with device UUID. deviceNameSuffixFor()
	// (src/db/models/device.model.ts) truncates real UUIDs to 8 hex chars for
	// readability but keeps non-UUID human-readable identifiers (e.g. the
	// OPC UA simulator's "lighting-f10") in full, since truncating those
	// collides whenever multiple devices share a common prefix — except when
	// that non-UUID identifier is itself just the display name restated
	// (e.g. device_uuid "vav-f9c" against display name "VAV-F9-C"), in which
	// case it adds no disambiguating information and is dropped instead of
	// producing "VAV-F9-C-vavf9c". Must use the same helper as device.model.ts's
	// device Name — a mismatch would make it impossible to correlate UI device
	// rows with their own telemetry.
	const displayBase = (resolvedDisplayName || deviceName).replace(/^(?:iotistica_){2,}/i, "iotistica_");
	const uuidSuffix = deviceNameSuffixFor(displayBase, device_uuid);
	const finalDeviceName =
		uuidSuffix.length > 0 ? `${displayBase}-${uuidSuffix}` : displayBase;

	return { deviceName: finalDeviceName, displayBase, endpoint_uuid: endpointUuid, device_uuid };
}

export class AdapterManager extends EventEmitter {
	private adapters: Map<string, IProtocolAdapter> = new Map();
	private socketServers: Map<string, ISocketServer> = new Map();
	private adapterStarters: Map<string, ProtocolAdapterStarter> = new Map();
	// groupName -> protocol, so reloadAdapterGroup() can find every running group
	// (single-instance and multi-instance) that belongs to one protocol without
	// touching adapters for other protocols.
	private groupProtocol: Map<string, string> = new Map();
	private protocolEnabledOverrides: Map<string, boolean> = new Map();
	// Shared endpoint UUID lookup for MQTT hot-reloads.
	private mqttEndpointUuidByName: Map<string, string> = new Map();
	// Point identity lookup: "endpointUuid\0pointName" → pointUuid.
	// Populated by AdaptersInitializer after configured-point identity creation
	// and updated when OPC UA sessions provide namespace arrays.
	private pointIdentityLookup: Map<string, string> = new Map();
	private readonly opcuaIdentityStates = new Map<string, OpcuaIdentityState>();
	// Throttles lastSeenAt DB writes per device name — see wireAdapterEvents's
	// "data" handler. A protocol that emits one 'data' event per changed value
	// (OPC-UA subscriptions) rather than one batched event per poll (BACnet,
	// Modbus) can fire hundreds of these in the same second; each write is a
	// synchronous SQLite call (EndpointModel/DeviceModel's updateLastSeenBy*
	// are `async` in name only — no real async I/O underneath), so without
	// this throttle a busy subscription can spend most of a second doing
	// redundant writes of the same timestamp to the same row.
	private lastSeenAtUpdated: Map<string, number> = new Map();
	private readonly mqttIdentityStates = new WeakMap<MqttAdapter, Map<string, MqttIdentityState>>();
	private readonly mqttIdentityPending = new WeakMap<MqttAdapter, Set<string>>();
	private readonly LAST_SEEN_THROTTLE_MS = 5000;
	private rustOpcuaSubscribers: Map<string, OpcuaNative> = new Map();
	private opcuaMetricsTimer: ReturnType<typeof setInterval> | null = null;
	private opcuaLastReconnectCounts: Map<string, number> = new Map();
	private circuitBreakerOpen = false;
	private circuitBreakerDropped = 0;
	private lastCircuitBreakerLogAt = 0;
	private normNameLoggedSources = new Set<string>();
	private deviceIdMap: Map<string, string> = new Map();
	private config: AdapterConfig;
	private deviceUuid: string;
	private running = false;
	private pluginsLoaded = false;
	private readonly pluginLoader: PluginLoader;
	private readonly opcuaShadow?: Omit<OpcuaShadowOptions, "sources">;
	private readonly mqttShadow?: Omit<MqttShadowOptions, "sources">;
	private readonly logger: {
		info(m: string): void;
		warn(m: string): void;
		error(m: string, ...a: any[]): void;
		debug(m: string, ...a: any[]): void;
	};

	private enrichWithEndpointUuid(
		dataPoints: DeviceDataPoint[],
		endpointUuidByName: Map<string, string>,
		shadow?: Omit<OpcuaShadowOptions, "sources">,
		adapter?: IProtocolAdapter,
	): DeviceDataPoint[] {
		// Deliberately NOT also gated on endpointUuidByName.size === 0: a
		// reading can carry its own source-provided device identity
		// (point.device_uuid) even when the connection-level map is empty —
		// resolveEnrichedDeviceName() is the single authority on whether
		// there's enough identity to enrich a reading. Gating here too would
		// silently disable that source-provided identity, which is exactly
		// the bug this file was just fixed to stop doing.
		if (dataPoints.length === 0) {
			return dataPoints;
		}

		const opcuaStates = new Map<string, OpcuaIdentityState | undefined>();
		const mqttSnapshot: { sources?: MqttSourceRows; value?: string } = {};
		return dataPoints.map((point) => {
			// Device identity for normalization: adapter-resolved per-point
			// identity first, then source-level metadata.deviceId config,
			// then fall back to endpoint name.
			const configuredDeviceId = this.deviceIdMap.get(point.deviceName);
			const sourceName = point.normalizationDeviceName || configuredDeviceId || point.deviceName;

			const normLogKey = `${point.protocol}:${sourceName}`;
			if (!this.normNameLoggedSources.has(normLogKey)) {
				this.normNameLoggedSources.add(normLogKey);
				this.logger.debug(`[norm-source] protocol=${point.protocol} source=${sourceName} metric=${point.metric} fromAdapter=${!!point.normalizationDeviceName} fromDeviceName=${!point.normalizationDeviceName}`);
			}

			const resolved = resolveEnrichedDeviceName(
				point.deviceName,
				point.resolvedDisplayName,
				point.device_uuid,
				endpointUuidByName,
			);
			if (!resolved) {
				if ((point.protocol === "opcua" || point.protocol === "mqtt") && point.pointUuid) {
					const unverified = { ...point, normalizationDeviceName: sourceName };
					delete unverified.pointUuid;
					return unverified;
				}
				return sourceName !== point.normalizationDeviceName
					? { ...point, normalizationDeviceName: sourceName }
					: point;
			}

			let pointUuid: string | undefined;
			if (point.protocol === "opcua") {
				const reading = adapter && hasOpcuaReadingEvidence(adapter) ? adapter.getReadingEvidence(point) : undefined;
				const endpointUuid = reading && endpointUuidByName.get(reading.deviceName);
				if (endpointUuid && !opcuaStates.has(endpointUuid)) {
					opcuaStates.set(endpointUuid, this.getCurrentOpcuaIdentityState(endpointUuid));
				}
				const state = endpointUuid && opcuaStates.get(endpointUuid);
				if (reading && endpointUuid && state && state.evidence.deviceName === reading.deviceName &&
					state.evidence.validatedNodeIds.has(reading.nodeId)) {
					const addressKey = state.addressKeys.get(reading.nodeId);
					if (addressKey) pointUuid = state.lookup.get(addressKey);
				}
			} else if (point.protocol === "mqtt" && adapter instanceof MqttAdapter) {
				const reading = adapter.getReadingEvidence(point);
				const endpointUuid = reading && endpointUuidByName.get(reading.deviceName);
				if (reading && endpointUuid) pointUuid = this.mqttPointUuid(adapter, endpointUuid, reading, mqttSnapshot);
			} else if (point.protocol !== "mqtt" && resolved.endpoint_uuid) {
				pointUuid = this.lookupPointUuid(resolved.endpoint_uuid, point.metric);
			}
			const clone = {
				...point,
				deviceName: resolved.deviceName,
				normalizationDeviceName: sourceName || resolved.displayBase,
				sourceEndpointName: point.deviceName,
				endpoint_uuid: resolved.endpoint_uuid,
				device_uuid: resolved.device_uuid,
				...(pointUuid && { pointUuid }),
			};
			if ((point.protocol === "opcua" || point.protocol === "mqtt") && !pointUuid) delete clone.pointUuid;
			if (shadow) {
				const shadowProtocol = point.protocol === "mqtt" ? "MQTT" : "OPC UA";
				let ref: object | undefined;
				try {
					const correlation = shadow.registry.correlation(point);
					if (correlation.status === "ok") {
						ref = correlation.value;
						const transferred = shadow.registry.transfer(point, clone);
						if (transferred.status !== "ok") shadow.registry.drop(ref);
					}
				} catch {
					if (ref) {
						try {
							shadow.registry.drop(ref);
						} catch {
							this.logger.warn(`${shadowProtocol} shadow evidence cleanup failed`);
						}
					}
					this.logger.warn(`${shadowProtocol} shadow correlation transfer failed`);
				}
			}
			return clone;
		});
	}

	private readMqttSources(): MqttSourceRows {
		return getDatabase().prepare(`
			SELECT uuid, name, connection, data_points FROM endpoints
			WHERE protocol = 'mqtt' AND enabled = 1 ORDER BY uuid
		`).all();
	}

	private mqttPointUuid(
		adapter: MqttAdapter, endpointUuid: string, reading: MqttReadingEvidence,
		batch: { sources?: MqttSourceRows; value?: string },
	): string | undefined {
		try {
			const sources = batch.sources ??= this.readMqttSources();
			const snapshot = batch.value ??= JSON.stringify(sources);
			const states = this.mqttIdentityStates.get(adapter) ?? new Map<string, MqttIdentityState>();
			this.mqttIdentityStates.set(adapter, states);
			const state = states.get(endpointUuid);
			if (state?.snapshot !== snapshot || state.retryAfter <= Date.now()) {
				let pending = this.mqttIdentityPending.get(adapter);
				if (!pending) {
					pending = new Set();
					this.mqttIdentityPending.set(adapter, pending);
				}
				if (!pending.has(endpointUuid)) {
					pending.add(endpointUuid);
					void this.resolveMqttPointIdentities(adapter, endpointUuid, reading, sources, snapshot)
						.finally(() => pending.delete(endpointUuid));
				}
			}
			if (state?.snapshot !== snapshot || !reading.isCurrent()) return undefined;
			const matchingFilters = state.filters.filter(filter => mqttPattern.matches(filter, reading.topic));
			if (matchingFilters.length !== 1) {
				if (matchingFilters.length === 0) return undefined;
				const specificity = (f: string) => f.split('/').filter(s => s !== '#' && s !== '+').length;
				const targetSpec = specificity(reading.subscriptionTopic);
				const bestSpec = Math.max(...matchingFilters.map(f => specificity(f)));
				if (targetSpec < bestSpec) {
					if (!state.ambiguityReported) {
						state.ambiguityReported = true;
						this.logger.warn(`MQTT identity correlation deferred to more specific source: ${reading.deviceName}`);
					}
					return undefined;
				}
			}
			const result = canonicalizeAddress({
				protocol: 'mqtt', topic: reading.topic, selector: reading.selector, selectorSource: 'observed',
			});
			return result.status === 'resolved' ? state.lookup.get(result.addressKey) : undefined;
		} catch (error) {
			this.logger.warn(`MQTT identity lookup failed for ${reading.deviceName}: ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		}
	}

	private async resolveMqttPointIdentities(
		adapter: MqttAdapter, endpointUuid: string, reading: MqttReadingEvidence,
		sources: MqttSourceRows, snapshot: string,
	): Promise<void> {
		const states = this.mqttIdentityStates.get(adapter);
		if (!states) return;
		const failed = () => states.set(endpointUuid, {
			snapshot, lookup: new Map(), filters: [], ambiguityReported: false, retryAfter: Date.now() + 5000,
		});
		try {
			const source = sources.filter(row => row.uuid === endpointUuid && row.name === reading.deviceName);
			if (source.length !== 1 || typeof source[0].connection !== 'string') {
				throw new Error('source is missing or ambiguous');
			}
			const connections = sources.map(row => {
				if (typeof row.connection !== 'string') throw new Error('invalid source connection');
				const connection: unknown = JSON.parse(row.connection);
				if (typeof connection !== 'object' || connection === null || Array.isArray(connection)) {
					throw new Error('invalid source connection');
				}
				const value = connection as Record<string, unknown>;
				const base = value.baseTopic || value.topic;
				if (typeof base !== 'string' || !base) throw new Error('source subscription cannot be verified');
				return { row, connection: value, filter: `${base}/#` };
			});
			const target = connections.find(item => item.row === source[0]);
			if (target?.filter !== reading.subscriptionTopic) {
				throw new Error(`source subscription is stale: expected ${target?.filter}, got ${reading.subscriptionTopic}`);
			}
			const matchingFilters = connections.filter(item => mqttPattern.matches(item.filter, reading.topic));
			if (matchingFilters.length === 0) {
				throw new Error('source subscription does not match topic');
			}
			if (matchingFilters.length > 1) {
				const specificity = (filter: string) => filter.split('/').filter(s => s !== '#' && s !== '+').length;
				const targetSpec = specificity(target.filter);
				const bestSpec = Math.max(...matchingFilters.map(f => specificity(f.filter)));
				if (targetSpec < bestSpec) {
					throw new Error(`source subscription overlap: topic ${reading.topic} is better matched by a more specific source (${matchingFilters.filter(f => specificity(f.filter) === bestSpec).map(f => f.row.name).join(', ')})`);
				}
			}
			const fields = resolveMqttConfiguredFields(target.connection);
			if (fields.status === 'invalid') throw new Error(fields.reason);
			if (fields.fields.some(field => field.provenance.protocol !== 'mqtt' ||
				!mqttPattern.matches(target.filter, field.provenance.topic))) {
				throw new Error('admitted field is outside the source subscription');
			}
			const endpoint = await EndpointModel.getByUuid(endpointUuid);
			if (endpoint?.name !== reading.deviceName || endpoint.protocol !== 'mqtt') {
				throw new Error('source configuration changed');
			}
			const isCurrent = () => reading.isCurrent() && JSON.stringify(this.readMqttSources()) === snapshot;
			if (!isCurrent()) return;
			const result = resolveEndpoints([endpoint]);
			result.endpoints[0].points.push(...fields.fields.map(field => ({ pointName: field.addressKey, result: field })));
			const identities = await createIdentities(getDatabase(), result, undefined, isCurrent);
			if (!isCurrent()) return;
			const lookup = new Map<string, string>();
			const failures = new Map<string, number>();
			let retryable = false;
			for (const identity of identities.identities) {
				if (identity.catalogResult.status === 'resolved') lookup.set(identity.addressKey, identity.catalogResult.value.pointUuid);
				else {
					const { reason } = identity.catalogResult;
					failures.set(reason, (failures.get(reason) ?? 0) + 1);
					if (identity.catalogResult.retryable || reason === 'foreign-keys-disabled' || reason === 'read-only') retryable = true;
				}
			}
			for (const [reason, count] of failures) {
				this.logger.warn(`MQTT identity resolution failed for ${reading.deviceName}: ${reason} (${count} points)`);
			}
			states.set(endpointUuid, {
				snapshot, lookup, filters: connections.map(item => item.filter), ambiguityReported: false,
				retryAfter: retryable ? Date.now() + 5000 : Infinity,
			});
		} catch (error) {
			failed();
			this.logger.warn(`MQTT identity resolution failed for ${reading.deviceName}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Build a device-name to endpoint-UUID map. */
	private buildUuidMap(devices: any[]): Map<string, string> {
		const map = new Map<string, string>();
		for (const device of devices) {
			const endpointUuid =
				(typeof device.uuid === "string" && device.uuid.trim()) ||
				(typeof device.metadata?.uuid === "string" &&
					device.metadata.uuid.trim()) ||
				(typeof device.metadata?.device_uuid === "string" &&
					device.metadata.device_uuid.trim());
			if (endpointUuid && typeof device.name === "string") {
				map.set(device.name, endpointUuid);
			}
			const deviceId =
				(typeof device.metadata?.deviceId === "string" && device.metadata.deviceId.trim()) ||
				(typeof device.connection?.displayName === "string" && device.connection.displayName.trim());
			if (deviceId && typeof device.name === "string") {
				this.deviceIdMap.set(device.name, deviceId);
			}
		}
		return map;
	}

	/** Load output config and start a protocol socket server. */
	private async createSocketServer(protocol: string): Promise<ISocketServer> {
		const dbOutput = await EndpointOutputModel.getOutput(protocol);
		if (!dbOutput)
			throw new Error(`${protocol} output configuration not found in database`);
		const outputConfig: SocketOutput = {
			socketPath: dbOutput.socket_path,
			dataFormat: dbOutput.data_format as "json" | "csv",
			delimiter: dbOutput.delimiter,
			includeTimestamp: dbOutput.include_timestamp,
			includeDeviceName: dbOutput.include_device_name,
		};
		const socket: ISocketServer = new RustSocketServer(outputConfig, this.logger, `iot-${protocol}`);
		await socket.start();
		this.socketServers.set(protocol, socket);
		return socket;
	}

	/** Wire standard adapter events. */
	private wireAdapterEvents(
		protocol: string,
		adapter: IProtocolAdapter,
		socket: ISocketServer,
		uuidMap: Map<string, string>,
		shadow?: Omit<OpcuaShadowOptions, "sources">,
	): void {
		const label = protocol.toUpperCase();
		adapter.on("started", () => this.logger.info(`${label} adapter started`));
		adapter.on("data", (dps: DeviceDataPoint[]) => {
			const loopHealthy = isEventLoopHealthy();
			const ipcPressured = socket.isBackpressured?.() ?? false;

			if (!loopHealthy || ipcPressured) {
				this.circuitBreakerDropped += dps.length;
				const now = Date.now();
				if (!this.circuitBreakerOpen) {
					this.circuitBreakerOpen = true;
					const delay = getEventLoopDelayMs();
					this.logger.warn(
						`[CircuitBreaker] OPEN for ${label} — dropping data (loop_healthy=${loopHealthy}, ipc_pressured=${ipcPressured}, el_p99=${delay.p99.toFixed(0)}ms, points=${dps.length})`,
					);
				} else if (now - this.lastCircuitBreakerLogAt >= 10000) {
					const delay = getEventLoopDelayMs();
					this.logger.debug(
						`[CircuitBreaker] Still open for ${label} — ${this.circuitBreakerDropped} pts dropped total (el_p99=${delay.p99.toFixed(0)}ms, ipc_pressured=${ipcPressured})`,
					);
				}
				this.lastCircuitBreakerLogAt = now;
				return;
			}

			if (this.circuitBreakerOpen) {
				this.logger.info(
					`[CircuitBreaker] CLOSED for ${label} — resuming data flow (${this.circuitBreakerDropped} pts were dropped)`,
				);
				this.circuitBreakerOpen = false;
				this.circuitBreakerDropped = 0;
			}

			socket.sendData(this.enrichWithEndpointUuid(dps, uuidMap, shadow, adapter), protocol);
			const names = [...new Set(dps.map((dp) => dp.deviceName).filter(Boolean))];
			const now = Date.now();
			for (const name of names) {
				const lastUpdated = this.lastSeenAtUpdated.get(name) ?? 0;
				if (now - lastUpdated < this.LAST_SEEN_THROTTLE_MS) {
					continue;
				}
				this.lastSeenAtUpdated.set(name, now);
				EndpointModel.updateLastSeenByName(name).catch(() => {});
				DeviceModel.updateLastSeenByEndpointName(name).catch(() => {});
			}
		});
		adapter.on("device-connected", (name: string, dataPoints?: unknown[]) => {
			this.logger.info(`${label} device connected: ${name}`);

			// TEMPORARY diagnostic — see issue #17 follow-up investigation.
			this.logger.debug(`[SCHEMA_DECLARE_DIAG] name=${name} isArray=${Array.isArray(dataPoints)} length=${Array.isArray(dataPoints) ? dataPoints.length : 'n/a'} sample=${Array.isArray(dataPoints) ? JSON.stringify(dataPoints.slice(0, 2)) : 'n/a'}`);

			// Declare each configured field's owning device's full field list to
			// schema drift — ground truth for "does this field exist," independent
			// of how often its value happens to change (fixes fields that report
			// rarely or never under COV/subscription protocols: intermittent fault
			// points, manual alarm bits nobody has toggled since the last restart —
			// see SchemaDriftDetector.declareDeviceSchema in the Pro package).
			//
			// One connection ("device" in adapter/config terms) can span many
			// logical devices — e.g. OPC-UA: a single server connection whose
			// dataPoints cover every AHU/BMS/Boiler/etc., each data point carrying
			// its own device_name for the folder it actually belongs to. Group by
			// that (falling back to the connection's own name when a data point
			// doesn't specify one — true single-device sources) instead of
			// declaring the whole flat list under the connection's name, which
			// would land every logical device's fields in one wrong bucket.
			if (Array.isArray(dataPoints) && dataPoints.length > 0) {
				const fields = dataPoints
					.map((dp: any) => dp.name ?? dp.metric ?? dp.registerName)
					.filter((f: unknown): f is string => typeof f === 'string' && f.length > 0);

				if (fields.length > 0) {
					socket.sendControl(
						{ __control: "device-schema", protocol, fields },
						protocol,
					);
				}
			}
		});
		adapter.on("device-disconnected", (name: string) =>
			this.logger.warn(`${label} device disconnected: ${name}`),
		);
		adapter.on("device-error", (name: string, err: Error | string) => {
			this.logger.error(
				`${label} device error [${name}]: ${err instanceof Error ? err.message : err}`,
			);
			this.emit("device-error", name, err, protocol);
		});
		// Generic for every protocol built on BaseProtocolAdapter — each adapter's own
		// emit always carries its own canonical `protocol` field (never the group-name
		// `protocol` param this function was called with, which can differ from the real
		// protocol string when grouped), so this needs no per-protocol special-casing.
		adapter.on(
			"rediscovery-needed",
			(data: { deviceName: string; protocol?: string; endpointUrl?: string }) => {
				this.logger.warn(
					`${label} adapter requesting rediscovery for ${data.deviceName}` +
						(data.endpointUrl ? ` (endpointUrl: ${data.endpointUrl})` : ""),
				);
				this.emit("rediscovery-needed", data);
			},
		);
		adapter.on(
			"namespace-ready",
			(data: OpcuaNamespaceEvidence) => {
				void this.resolveOpcuaPointIdentities(data, uuidMap);
			},
		);
	}

	constructor(
		config: AdapterConfig,
		agentLogger: AgentLogger,
		deviceUuid: string,
		opcuaShadow?: Omit<OpcuaShadowOptions, "sources">,
		mqttShadow?: Omit<MqttShadowOptions, "sources">,
	) {
		super();
		this.config = config;
		this.deviceUuid = deviceUuid;
		this.opcuaShadow = opcuaShadow;
		this.mqttShadow = mqttShadow;
		this.logger = {
			info: (m) => agentLogger.infoSync(m, { component: "Adapters" }),
			warn: (m) => agentLogger.warnSync(m, { component: "Adapters" }),
			error: (m, ...a) =>
				agentLogger.errorSync(m, a[0] instanceof Error ? a[0] : undefined, {
					component: "Adapters",
				}),
			debug: (m, ...a) => {
				if (process.env.PROTOCOL_ADAPTERS_DEBUG === "true")
					agentLogger.debugSync(m, { component: "Adapters", args: a });
			},
		};
		this.pluginLoader = new PluginLoader(agentLogger);
		this.registerBuiltInProtocolStarters();
	}

	private registerBuiltInProtocolStarters(): void {
		this.registerProtocolStarter("modbus", () => this.startModbusAdapter());
		this.registerProtocolStarter("opcua", () => this.startOPCUAAdapter());
		this.registerProtocolStarter("mqtt", () => this.startMQTTAdapter());
		this.registerProtocolStarter("bacnet", () => this.startBACnetAdapter());
	}

	private isProtocolEnabled(protocol: string): boolean {
		switch (protocol) {
			case "modbus":
				return Boolean(this.config.modbus?.enabled);
			case "opcua":
				return Boolean(this.config.opcua?.enabled);
			case "mqtt":
				return Boolean(this.config.mqtt?.enabled);
			case "bacnet":
				return Boolean(this.config.bacnet?.enabled);
			case "can":
				return Boolean(this.config.can?.enabled);
			case "snmp":
				return Boolean(this.config.snmp?.enabled);
			default:
				if (this.protocolEnabledOverrides.has(protocol)) {
					return Boolean(this.protocolEnabledOverrides.get(protocol));
				}
				return this.adapterStarters.has(protocol);
		}
	}

	public registerProtocolStarter(
		protocol: string,
		starter: ProtocolAdapterStarter,
		enabled: boolean = true,
	): void {
		const normalizedProtocol = protocol.toLowerCase();
		this.adapterStarters.set(normalizedProtocol, starter);
		this.protocolEnabledOverrides.set(normalizedProtocol, enabled);
	}

	public async attachAdapter(
		groupName: string,
		adapter: IProtocolAdapter,
		uuidMap: Map<string, string> = new Map(),
	): Promise<void> {
		const normalizedGroup = groupName.toLowerCase();
		// Extract protocol from groupName if it contains a dash (e.g., "warehouse-modbus" -> "modbus")
		const protocol = normalizedGroup.includes('-') 
			? normalizedGroup.split('-').pop()?.toLowerCase() || normalizedGroup
			: normalizedGroup;
		
		const socket = await this.createSocketServer(protocol);
		this.adapters.set(normalizedGroup, adapter);
		this.groupProtocol.set(normalizedGroup, protocol);
		this.wireAdapterEvents(normalizedGroup, adapter, socket, uuidMap);
		await adapter.start();
	}

	public buildEndpointUuidMap(devices: any[]): Map<string, string> {
		return this.buildUuidMap(devices);
	}

	mergePointIdentities(identities: ReadonlyMap<string, string>): void {
		for (const [key, uuid] of identities) {
			this.pointIdentityLookup.set(key, uuid);
		}
	}

	lookupPointUuid(endpointUuid: string, pointName: string): string | undefined {
		return this.pointIdentityLookup.get(`${endpointUuid}\0${pointName}`);
	}

	private getCurrentOpcuaIdentityState(endpointUuid: string): OpcuaIdentityState | undefined {
		const state = this.opcuaIdentityStates.get(endpointUuid);
		if (!state) return undefined;
		if (state.isCurrent()) return state;
		if (!state.evidence.isCurrent()) {
			if (state.retry) clearTimeout(state.retry);
			this.opcuaIdentityStates.delete(endpointUuid);
		}
		return undefined;
	}

	getOpcuaNamespaceEvidence(endpoint: Endpoint): Pick<OpcuaNamespaceEvidence, "namespaceArray" | "validatedNodeIds"> | undefined {
		if (!endpoint.uuid) return undefined;
		const state = this.getCurrentOpcuaIdentityState(endpoint.uuid);
		return state && matchesOpcuaConfiguration(endpoint, state.evidence) ? {
			namespaceArray: state.evidence.namespaceArray,
			validatedNodeIds: state.evidence.validatedNodeIds,
		} : undefined;
	}

	private async resolveOpcuaPointIdentities(
		evidence: OpcuaNamespaceEvidence,
		uuidMap: Map<string, string>,
	): Promise<void> {
		const endpointUuid = uuidMap.get(evidence.deviceName);
		if (!endpointUuid) {
			this.logger.warn(`OPC UA identity source has no persistent endpoint UUID: ${evidence.deviceName}`);
			return;
		}
		if (!evidence.isCurrent()) return;
		let state: OpcuaIdentityState | undefined;
		const retry = () => {
			if (!evidence.isCurrent() || state?.retry) return;
			const timer = setTimeout(() => {
				if (state) state.retry = undefined;
				void this.resolveOpcuaPointIdentities(evidence, uuidMap);
			}, 5000);
			timer.unref();
			if (state) state.retry = timer;
		};
		try {
			if (!evidence.isCurrent()) return;
			const db = getDatabase();
			const stmtSource = db.prepare(`
				SELECT id, uuid, name, protocol, enabled, connection, data_points, revision,
					(SELECT count(*) FROM endpoints other WHERE other.name = ? AND other.protocol = 'opcua' AND other.enabled = 1) AS name_count
				FROM endpoints WHERE uuid = ? LIMIT 2
			`);
			const stmtRevisionCheck = db.prepare(`
				SELECT revision,
					(SELECT count(*) FROM endpoints WHERE name = ? AND protocol = 'opcua' AND enabled = 1) AS name_count
				FROM endpoints WHERE uuid = ? LIMIT 1
			`);
			const rows = stmtSource.all(evidence.deviceName, endpointUuid) as Array<Record<string, unknown>>;
			if (rows.length !== 1 || rows[0].name !== evidence.deviceName ||
				rows[0].protocol !== 'opcua' || rows[0].enabled !== 1 || rows[0].name_count !== 1) {
				this.logger.warn(`OPC UA identity source is missing or ambiguous: ${evidence.deviceName}`);
				return;
			}
			const snapshotRevision = rows[0].revision as number;
			const snapshotNameCount = rows[0].name_count as number;
			const endpoint = await EndpointModel.getByUuid(endpointUuid);
			if (!evidence.isCurrent() || endpoint?.protocol !== 'opcua') return;
			const configuredPoints = Array.isArray(endpoint.data_points) ? endpoint.data_points : [];
			if (!matchesOpcuaConfiguration(endpoint, evidence)) {
				this.logger.warn(`OPC UA identity configuration changed for ${evidence.deviceName}; waiting for adapter reload`);
				return;
			}
			let snapshotErrorReported = false;
			let staleConfigurationReported = false;
			let revCacheResult = false;
			let revCacheAt = 0;
			state = {
				evidence,
				lookup: new Map(),
				addressKeys: new Map(),
				isCurrent: () => {
					if (!evidence.isCurrent() || this.opcuaIdentityStates.get(endpointUuid) !== state) return false;
					const now = Date.now();
					if (now - revCacheAt < 5000) return revCacheResult;
					try {
						const check = stmtRevisionCheck.get(evidence.deviceName, endpointUuid) as { revision: number; name_count: number } | undefined;
						const current = !!check && check.revision === snapshotRevision && check.name_count === snapshotNameCount;
						revCacheResult = current;
						revCacheAt = now;
						snapshotErrorReported = false;
						if (!current && !staleConfigurationReported) {
							this.logger.warn(`OPC UA identity source changed for ${evidence.deviceName}; waiting for adapter reload`);
							staleConfigurationReported = true;
						}
						return current;
					} catch (error) {
						if (!snapshotErrorReported) {
							this.logger.warn(`Cannot verify OPC UA identity source ${evidence.deviceName}: ${error instanceof Error ? error.message : String(error)}`);
							snapshotErrorReported = true;
						}
						retry();
						return false;
					}
				},
			};
			const previous = this.opcuaIdentityStates.get(endpointUuid);
			if (previous?.retry) clearTimeout(previous.retry);
			this.opcuaIdentityStates.set(endpointUuid, state);
			if (!state.isCurrent()) return;

			const nsMap = new Map<string, OpcuaAddressInput['namespaceArray']>([
				[endpointUuid, { verified: true, uris: evidence.namespaceArray }],
			]);
			const resolved = resolveEndpoints([endpoint], nsMap);
			const addressKeys = new Map<string, string>();
			for (let index = 0; index < resolved.endpoints[0].points.length; index++) {
				const nodeId = configuredPoints[index]?.nodeId;
				if (typeof nodeId !== 'string' || !evidence.validatedNodeIds.has(nodeId)) {
					resolved.endpoints[0].points[index].result = {
						status: 'unresolved', protocol: 'opcua', reason: 'namespace-evidence-required',
					};
				} else {
					const result = resolved.endpoints[0].points[index].result;
					if (result.status === 'resolved') addressKeys.set(nodeId, `${endpointUuid}:opcua:${result.addressKey}`);
				}
			}
			state.addressKeys = addressKeys;
			const result = await createIdentities(db, resolved, nsMap, state.isCurrent);
			if (!state.isCurrent()) return;
			state.lookup = result.lookup;
			this.logger.info(
				`OPC UA point identity resolution for ${evidence.deviceName}: ` +
				`${result.summary.created} resolved, ${result.summary.failed} failed`,
			);
			if (result.identities.some(identity => identity.catalogResult.status === 'unresolved' && identity.catalogResult.retryable)) retry();
			else if (result.summary.failed) this.logger.warn(`Some OPC UA point identities could not be resolved for ${evidence.deviceName}`);
		} catch (error) {
			if (!evidence.isCurrent()) return;
			this.logger.warn(`OPC UA point identity resolution failed for ${evidence.deviceName}: ${error instanceof Error ? error.message : String(error)}`);
			retry();
		}
	}

	/** Determine effective group name: use explicit groupName or default to protocol. */
	private getEffectiveGroupName(protocol: string, groupName?: string): string {
		if (groupName?.trim()) {
			return groupName.toLowerCase();
		}
		return protocol.toLowerCase();
	}

	private async ensureExternalPluginStartersRegistered(): Promise<void> {
		if (this.pluginsLoaded) {
			return;
		}

		await this.pluginLoader.registerFromConfig(this, this.config.plugins);
		this.pluginsLoaded = true;
	}

	/** Start all enabled protocol adapters, supporting multi-instance groups. */
	async start(): Promise<void> {
		if (this.running) return;

		await this.ensureExternalPluginStartersRegistered();

		// Load endpoints from DB and group by (protocol, groupName)
		const allEndpoints = await EndpointModel.getAll();
		const groupsByProtocol = new Map<string, Map<string, any[]>>();
		
		for (const endpoint of allEndpoints) {
			if (!groupsByProtocol.has(endpoint.protocol)) {
				groupsByProtocol.set(endpoint.protocol, new Map());
			}
			const groupName = this.getEffectiveGroupName(endpoint.protocol, endpoint.groupName);
			const protocolGroups = groupsByProtocol.get(endpoint.protocol)!;
			if (!protocolGroups.has(groupName)) {
				protocolGroups.set(groupName, []);
			}
			protocolGroups.get(groupName)!.push(endpoint);
		}

		// Start adapters for each (protocol, groupName) combination
		const builtInOrder = ["modbus", "opcua", "mqtt", "bacnet", "can", "snmp"];
		const customOrder = [...this.adapterStarters.keys()].filter(
			(protocol) => !builtInOrder.includes(protocol),
		);
		const startOrder = [...builtInOrder, ...customOrder];
		
		for (const protocol of startOrder) {
			if (!this.isProtocolEnabled(protocol)) {
				continue;
			}

			const starter = this.adapterStarters.get(protocol);
			if (!starter) {
				this.logger.warn(`${protocol.toUpperCase()} adapter not yet implemented`);
				continue;
			}

			// If endpoints exist for this protocol, start them per group
			const protocolGroups = groupsByProtocol.get(protocol);
			if (protocolGroups && protocolGroups.size > 0) {
				for (const [groupName, endpoints] of protocolGroups) {
					if (endpoints.length > 0) {
						await this.startAdapterGroup(protocol, groupName, endpoints, allEndpoints);
					}
				}
			} else if (this.config[protocol as keyof AdapterConfig] && 
						(this.config[protocol as keyof AdapterConfig] as any)?.config) {
				// Fall back to config-based startup if no DB endpoints
				await starter();
			}
		}

		this.running = true;
		this.emit("started");
	}

	/** Start adapter for a specific (protocol, groupName) combination. */
	private async startAdapterGroup(
		protocol: string,
		groupName: string,
		endpoints: any[],
		allEndpoints?: Endpoint[],
	): Promise<void> {
		try {
			this.logger.info(`Starting ${protocol.toUpperCase()} adapter group: ${groupName}`);
			
			switch (protocol.toLowerCase()) {
				case 'modbus':
					await this.startModbusAdapterGroup(groupName, endpoints);
					break;
				case 'opcua':
					await this.startOPCUAAdapterGroup(groupName, endpoints, allEndpoints);
					break;
				case 'bacnet':
					await this.startBACnetAdapterGroup(groupName, endpoints);
					break;
				case 'mqtt':
					await this.startMQTTAdapterGroup(groupName, endpoints, allEndpoints);
					break;
				default:
					this.logger.warn(`No group handler for protocol: ${protocol}`);
			}
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);
			this.logger.error(`Failed to start ${protocol.toUpperCase()} adapter group ${groupName}: ${errorMessage}`);
			// Non-fatal: one broken adapter group must not prevent other adapters or health reporting from working.
		}
	}

	/** Stop all running adapters and socket servers. */
	async stop(): Promise<void> {
		if (!this.running) return;
		this.stopOpcuaMetrics();
		for (const [name, subscriber] of this.rustOpcuaSubscribers) {
			try {
				monitoredReaders.delete(subscriber);
				ipcReaders.delete(subscriber);
				await subscriber.disconnect();
				this.logger.debug(`[opcua-rust] Subscriber ${name} stopped`);
			} catch (e) {
				this.logger.warn(`[opcua-rust] Error stopping subscriber ${name}: ${e}`);
			}
		}
		this.rustOpcuaSubscribers.clear();
		for (const [, adapter] of this.adapters) {
			if (adapter && typeof adapter.stop === "function") await adapter.stop();
		}
		this.adapters.clear();
		this.groupProtocol.clear();
		for (const state of this.opcuaIdentityStates.values()) {
			if (state.retry) clearTimeout(state.retry);
		}
		this.opcuaIdentityStates.clear();
		for (const [, server] of this.socketServers) await server.stop();
		this.socketServers.clear();
		this.running = false;
		this.emit("stopped");
	}

	isRunning(): boolean {
		return this.running;
	}

	/** Start Modbus adapter. */
	private async startModbusAdapter(): Promise<void> {
		try {
			let modbusConfig: ModbusAdapterConfig;

			if (this.config.modbus?.config) {
				modbusConfig = this.config.modbus.config;
			} else {
				const dbDevices = await EndpointModel.getEnabled("modbus");
				modbusConfig = {
					devices: dbDevices.map(
						(d) =>
							({
								uuid: d.uuid,
								name: d.name,
								enabled: d.enabled,
								slaveId: d.connection.slaveId || 1,
								connection: d.connection as any,
								pollInterval: d.poll_interval,
								registers: normalizeModbusRegisters(d.data_points || []),
							}) as any,
					),
					logging: { level: "info", enableConsole: false, enableFile: false },
				};
			}

			const uuidMap = this.buildUuidMap(modbusConfig.devices);
			const socket = await this.createSocketServer("modbus");
			const adapter = new ModbusAdapter(modbusConfig, this.logger);
			this.adapters.set("modbus", adapter);
			this.groupProtocol.set("modbus", "modbus");
			(adapter as any)._socketServer = socket;
			this.wireAdapterEvents("modbus", adapter, socket, uuidMap);
			await adapter.start();
		} catch (error) {
			const errorMessage =
				error instanceof Error ? error.message : String(error);
			this.logger.error(`Failed to start Modbus adapter: ${errorMessage}`);
			throw error;
		}
	}

	/** Start Modbus adapter group for a specific groupName. */
	private async startModbusAdapterGroup(groupName: string, endpoints: any[]): Promise<void> {
		try {
			const modbusConfig: ModbusAdapterConfig = {
				devices: endpoints.map(
					(d) =>
						({
							uuid: d.uuid,
							name: d.name,
							enabled: d.enabled,
							slaveId: d.connection.slaveId || 1,
							connection: d.connection,
							pollInterval: d.poll_interval,
							registers: normalizeModbusRegisters(d.data_points || []),
						}) as any,
				),
				logging: { level: "info", enableConsole: false, enableFile: false },
			};

			const uuidMap = this.buildUuidMap(modbusConfig.devices);
			const socket = await this.createSocketServer("modbus");
			const adapter = new ModbusAdapter(modbusConfig, this.logger);
			this.adapters.set(groupName, adapter);
			this.groupProtocol.set(groupName, "modbus");
			(adapter as any)._socketServer = socket;
			this.wireAdapterEvents(groupName, adapter, socket, uuidMap);
			await adapter.start();
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);
			this.logger.error(`Failed to start Modbus adapter group ${groupName}: ${errorMessage}`);
			throw error;
		}
	}
	/**
	 * Applies OPCUAConnectionSchema (with its Zod defaults — useSubscription,
	 * samplingInterval, publishingInterval, maxMonitoredItemsPerSubscription,
	 * queueSize, etc.) to a raw connection object loaded from the DB.
	 *
	 * Without this, `connection: d.connection` was used completely as-is: any
	 * field missing from the stored JSON (e.g. an endpoint saved before
	 * useSubscription existed) came through as `undefined`, not even the
	 * schema's own documented default — `if (device.connection.useSubscription
	 * && ...)` treats undefined exactly like false, so subscriptions were
	 * silently never attempted for such devices, no error or warning anywhere.
	 *
	 * Uses safeParse + a raw fallback rather than parse(), so one endpoint
	 * with a genuinely malformed connection (e.g. an unparseable endpointUrl)
	 * degrades to today's behavior for that device instead of throwing and
	 * aborting the whole adapter's device list.
	 */
	private normalizeOpcuaConnection(deviceName: string, rawConnection: unknown): any {
		const result = OPCUAConnectionSchema.safeParse(rawConnection);
		if (result.success) {
			return result.data;
		}
		this.logger.warn(
			`OPC-UA device ${deviceName}: connection config failed schema validation, using raw config as-is (${result.error.message})`,
		);
		return rawConnection;
	}

	private async startOPCUARustSubscriber(): Promise<void> {
		if (!isRustOpcuaAvailable()) {
			throw new Error("[opcua-rust] Native addon not found — OPCUA_ENGINE=rust but addon is missing");
		}

		this.stopOpcuaMetrics();

		if (this.rustOpcuaSubscribers.size > 0) {
			this.logger.info(`[opcua-rust] Cleaning up ${this.rustOpcuaSubscribers.size} existing subscriber(s) before restart`);
			for (const [name, subscriber] of this.rustOpcuaSubscribers) {
				try {
					monitoredReaders.delete(subscriber);
					ipcReaders.delete(subscriber);
					await subscriber.disconnect();
				} catch (e) {
					this.logger.warn(`[opcua-rust] Error stopping stale subscriber ${name}: ${e}`);
				}
			}
			this.rustOpcuaSubscribers.clear();
		}

		const dbDevices = await EndpointModel.getEnabled("opcua");
		if (dbDevices.length === 0) {
			this.logger.info("[opcua-rust] No enabled OPC UA endpoints, skipping");
			return;
		}

		const socket = await this.createSocketServer("opcua");
		const binding = loadOpcuaBinding();

		// Create a batch sender pointer for Rust-to-Rust IPC
		const nativeIpc = (socket as any).native;
		const senderPtr: number = nativeIpc.createBatchSenderPtr();

		try {
			for (const device of dbDevices) {
				const connection = this.normalizeOpcuaConnection(device.name, device.connection) as Record<string, any>;
				const dataPoints = (device.data_points || []) as Array<Record<string, any>>;

				if (dataPoints.length === 0) {
					this.logger.info(`[opcua-rust] ${device.name}: no data points, skipping`);
					continue;
				}

				const subscriber = new binding.OpcuaSubscriber({
					endpointUrl: connection.endpointUrl,
					securityMode: connection.securityMode,
					securityPolicy: connection.securityPolicy,
					username: connection.username,
					password: connection.password,
					sessionTimeoutMs: connection.sessionTimeout,
					sessionRetryLimit: connection.sessionRetryLimit,
					sessionRetryIntervalMs: connection.sessionRetryInterval,
					keepAliveIntervalMs: connection.keepAliveInterval,
					certificateTrustMode: connection.certificateTrustMode,
				});

				// Wire IPC sender (Rust-to-Rust — data bypasses JS entirely)
				subscriber.setIpcSender(senderPtr);

				await subscriber.connect();

				const nodeConfigs = dataPoints.map((dp) => ({
					nodeId: dp.nodeId as string,
					deviceName: device.name,
					metric: dp.name as string || dp.nodeId as string,
					deviceId: undefined,
					endpointUuid: device.uuid,
					deviceUuid: undefined,
					protocol: "opcua",
					resolvedDisplayName: undefined,
					deviceDisplayName: (typeof dp.device_name === 'string' && dp.device_name.trim()) || undefined,
					sourceEndpointName: device.name,
					pointUuid: undefined,
					unit: dp.unit as string | undefined,
					writable: dp.writable as boolean | undefined,
					rawObjectName: undefined,
					rawPointName: dp.name as string | undefined,
					normalizationName: undefined,
					normalizationDeviceName: (typeof dp.device_name === 'string' && dp.device_name.trim()) || this.deviceIdMap.get(device.name) || device.name,
				}));

				const publishInterval = (device.connection as any)?.publishingInterval ?? (device as any).pollInterval ?? 1000;
				const samplingInterval = (device.connection as any)?.samplingInterval ?? 500;
				const deadbandTypeStr = (device.connection as any)?.deadbandType as string | undefined;
				const deadbandType = deadbandTypeStr === 'absolute' ? 1 : deadbandTypeStr === 'percent' ? 2 : 0;
				const deadbandValue = (device.connection as any)?.deadbandValue as number | undefined;
				await subscriber.subscribe(nodeConfigs, publishInterval, samplingInterval, deadbandType, deadbandValue ?? 0);

				// Register explorer metrics readers
				monitoredReaders.set(subscriber, () => subscriber.isConnected() ? subscriber.getSubscribedCount() : 0);
				ipcReaders.set(subscriber, () => ({ server: socket, stats: nativeIpc?.getStats?.() ?? "" }));

				this.rustOpcuaSubscribers.set(device.name, subscriber);
				this.logger.info(
					`[opcua-rust] ${device.name}: Rust subscriber active (${dataPoints.length} nodes, direct IPC)`,
				);
			}
		} finally {
			// Release the sender pointer — each subscriber cloned it internally
			nativeIpc.releaseBatchSenderPtr(senderPtr);
		}

		this.logger.info(
			`[opcua-rust] Started ${this.rustOpcuaSubscribers.size} Rust OPC UA subscriber(s)`,
		);

		// Metrics sync + reconnect detection (5s interval)
		const uuidMap = this.buildUuidMap(dbDevices);
		const devicesByName = new Map(dbDevices.map(d => [d.name, d]));
		this.opcuaLastReconnectCounts.clear();

		this.opcuaMetricsTimer = setInterval(() => {
			let totalIncoming = 0;
			let totalRejected = 0;
			const now = Date.now();

			for (const [name, sub] of this.rustOpcuaSubscribers) {
				totalIncoming += sub.getIncomingReadings();
				totalRejected += sub.getIpcRejectedReadings();

				// Keep lastSeen fresh for connected Rust subscribers
				if (sub.isConnected()) {
					const lastUpdated = this.lastSeenAtUpdated.get(name) ?? 0;
					if (now - lastUpdated >= this.LAST_SEEN_THROTTLE_MS) {
						this.lastSeenAtUpdated.set(name, now);
						EndpointModel.updateLastSeenByName(name).catch(() => {});
						DeviceModel.updateLastSeenByEndpointName(name).catch(() => {});
					}
				}

				// Reconnect detection
				const rc = sub.getReconnectCount();
				const prev = this.opcuaLastReconnectCounts.get(name) ?? 0;
				if (rc !== prev) {
					this.opcuaLastReconnectCounts.set(name, rc);
					const device = devicesByName.get(name);
					if (device) {
						this.logger.info(`[opcua-rust] ${name}: reconnect detected, refreshing namespace evidence`);
						void this.collectRustOpcuaEvidence(device, sub, uuidMap);
					}
				}
			}

			explorerMetrics.incomingReadings = totalIncoming;
			explorerMetrics.ipcRejectedReadings = totalRejected;
			if (totalIncoming > 0) explorerMetrics.acquisitionSeen = true;
		}, 5_000);

		// Initial evidence collection
		for (const device of dbDevices) {
			const subscriber = this.rustOpcuaSubscribers.get(device.name);
			if (!subscriber?.isConnected()) continue;
			void this.collectRustOpcuaEvidence(device, subscriber, uuidMap);
		}
	}

	private stopOpcuaMetrics(): void {
		if (this.opcuaMetricsTimer) {
			clearInterval(this.opcuaMetricsTimer);
			this.opcuaMetricsTimer = null;
		}
	}

	private async collectRustOpcuaEvidence(
		dbDevice: Endpoint,
		subscriber: OpcuaNative,
		uuidMap: Map<string, string>,
	): Promise<void> {
		try {
			if (!dbDevice.uuid || !subscriber.isConnected()) return;
			const connection = this.normalizeOpcuaConnection(dbDevice.name, dbDevice.connection);
			const namespaceArray = Object.freeze(await subscriber.getNamespaceArray());
			if (!subscriber.isConnected()) return;

			const subscribedNodeIds = new Set(subscriber.getSubscribedNodeIds());
			const dataPoints = (dbDevice.data_points || []) as Array<Record<string, any>>;
			const validatedNodeIds = new Set(
				dataPoints
					.map(dp => dp.nodeId as string)
					.filter(nodeId => subscribedNodeIds.has(nodeId)),
			);

			const parsedConnection = OPCUAConnectionSchema.parse(connection);
			const parsedDataPoints = dataPoints as OPCUADataPoint[];
			const deviceConfig: OPCUADeviceConfig = {
				name: dbDevice.name,
				protocol: "opcua" as const,
				enabled: true,
				pollInterval: dbDevice.poll_interval ?? 5000,
				connection: parsedConnection,
				dataPoints: parsedDataPoints,
				metadata: dbDevice.metadata as any,
			};

			const baseReconnectCount = subscriber.getReconnectCount();
			const evidence: OpcuaNamespaceEvidence = {
				deviceName: dbDevice.name,
				device: deviceConfig,
				transportConnection: parsedConnection,
				namespaceArray,
				validatedNodeIds,
				isCurrent: () => subscriber.isConnected() &&
					subscriber.getReconnectCount() === baseReconnectCount,
			};

			await this.resolveOpcuaPointIdentities(evidence, uuidMap);
			this.logger.info(`[opcua-rust] ${dbDevice.name}: namespace evidence collected, identity resolution complete`);
		} catch (error) {
			this.logger.warn(
				`[opcua-rust] Failed to collect namespace evidence for ${dbDevice.name}: ${error instanceof Error ? error.message : String(error)}`,
			);
			const timer = setTimeout(() => {
				if (subscriber.isConnected()) {
					void this.collectRustOpcuaEvidence(dbDevice, subscriber, uuidMap);
				}
			}, 5000);
			timer.unref();
		}
	}

	private async startOPCUAAdapter(): Promise<void> {
		if (process.env.OPCUA_ENGINE === "rust") {
			return this.startOPCUARustSubscriber();
		}
		return this.startOPCUAAdapterNodeJs();
	}

	private async startOPCUAAdapterNodeJs(): Promise<void> {
		try {
			let opcuaDevices: any[];

			if (this.config.opcua?.config) {
				opcuaDevices = this.config.opcua.config.devices;
			} else {
				const dbDevices = await EndpointModel.getEnabled("opcua");
				opcuaDevices = dbDevices.map((d) => ({
					uuid: d.uuid,
					name: d.name,
					protocol: "opcua",
					enabled: d.enabled,
					connection: this.normalizeOpcuaConnection(d.name, d.connection),
					pollInterval: d.poll_interval,
					dataPoints: (d.data_points || []).map((dp: any) => ({
						...dp,
						dataType: dp.dataType || "number",
						scalingFactor: dp.scalingFactor || dp.scale || 1,
						offset: dp.offset || 0,
					})),
					metadata: d.metadata || {},
				}));
			}

			const uuidMap = this.buildUuidMap(opcuaDevices);
			const socket = await this.createSocketServer("opcua");
			const { OPCUAAdapter } = await import("./opcua/adapter.js");
			const adapter = new OPCUAAdapter(opcuaDevices, this.logger,
				this.opcuaShadow && { ...this.opcuaShadow, sources: [] });
			this.adapters.set("opcua", adapter);
			this.groupProtocol.set("opcua", "opcua");
			this.wireAdapterEvents("opcua", adapter, socket, uuidMap, this.opcuaShadow);
			await adapter.start();
		} catch (error) {
			const errorMessage =
				error instanceof Error ? error.message : String(error);
			this.logger.error(`Failed to start OPC-UA adapter: ${errorMessage}`);
			throw error;
		}
	}

	private opcuaSourceBindings(
		devices: OPCUAAdapterConfig['devices'], endpoints: Endpoint[], allEndpoints?: Endpoint[],
	): OpcuaShadowOptions['sources'] {
		if (!allEndpoints) return [];
		return endpoints.flatMap((endpoint, index) => {
			if (!allEndpoints.includes(endpoint) || endpoint.protocol !== "opcua" ||
				typeof endpoint.id !== "number" || !Number.isSafeInteger(endpoint.id) ||
				typeof endpoint.uuid !== "string" || !endpoint.uuid.trim() || endpoint.uuid !== endpoint.uuid.trim() ||
				allEndpoints.filter(row => row.uuid === endpoint.uuid).length !== 1 ||
				allEndpoints.filter(row => row.id === endpoint.id).length !== 1 ||
				endpoints.filter(row => row.name === endpoint.name).length !== 1 || !devices[index]) return [];
			return [{ configuration: devices[index], endpointUuid: endpoint.uuid }];
		});
	}

	/** Start OPC UA adapter group for a specific groupName. */
	private async startOPCUAAdapterGroup(groupName: string, endpoints: Endpoint[], allEndpoints?: Endpoint[]): Promise<void> {
		if (process.env.OPCUA_ENGINE === "rust") {
			this.logger.info(`[opcua-rust] Group "${groupName}" — Rust engine uses single-subscriber path, delegating to startOPCUARustSubscriber`);
			return this.startOPCUARustSubscriber();
		}
		try {
			const opcuaDevices = endpoints.map((d) => ({
				uuid: d.uuid,
				name: d.name,
				enabled: d.enabled,
				connection: this.normalizeOpcuaConnection(d.name, d.connection),
				pollInterval: d.poll_interval,
				dataPoints: (d.data_points || []).map((dp: any) => ({
					...dp,
					dataType: dp.dataType || "number",
					scalingFactor: dp.scalingFactor || dp.scale || 1,
					offset: dp.offset || 0,
				})),
				metadata: d.metadata || {},
			})) as any as OPCUAAdapterConfig['devices'];

			const uuidMap = this.buildUuidMap(endpoints);
			const socket = await this.createSocketServer("opcua");
			const { OPCUAAdapter } = await import("./opcua/adapter.js");
			const sources = this.opcuaShadow ? this.opcuaSourceBindings(opcuaDevices, endpoints, allEndpoints) : [];
			const adapter = new OPCUAAdapter(opcuaDevices, this.logger,
				this.opcuaShadow && { ...this.opcuaShadow, sources });
			this.adapters.set(groupName, adapter);
			this.groupProtocol.set(groupName, "opcua");
			this.wireAdapterEvents(groupName, adapter, socket, uuidMap, this.opcuaShadow);
			await adapter.start();
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);
			this.logger.error(`Failed to start OPC-UA adapter group ${groupName}: ${errorMessage}`);
			throw error;
		}
	}

	/** Start MQTT adapter, or hot-reload devices if already running. */
	private async startMQTTAdapter(): Promise<void> {
		try {
			if (this.mqttShadow) {
				for (const [group, protocol] of this.groupProtocol) {
					const adapter = this.adapters.get(group);
					if (protocol === "mqtt" && adapter instanceof MqttAdapter) adapter.invalidateShadowConfiguration();
				}
			}
			let mqttConfig: MqttAdapterConfig;

			if (this.config.mqtt?.config) {
				mqttConfig = this.config.mqtt.config;
			} else {
				const dbDevices = await EndpointModel.getEnabled("mqtt");
				const defaultBrokerUrl = process.env.MQTT_BROKER_URL;

				// Group endpoints by resolved broker URL (per-endpoint brokerUrl takes precedence).
				const brokerGroups = new Map<string, typeof dbDevices>();
				for (const d of dbDevices) {
					const conn = d.connection as any;
					let resolved = conn?.brokerUrl || '';
					if (!resolved && typeof conn?.host === 'string' && conn.host) {
						const port = typeof conn.port === 'number' ? conn.port : 1883;
						resolved = `mqtt://${conn.host}:${port}`;
					}
					resolved = resolved || defaultBrokerUrl;
					if (!resolved) {
						this.logger.warn(`MQTT endpoint '${d.name}' has no brokerUrl and MQTT_BROKER_URL is not set — skipping`);
						continue;
					}
					const existing = brokerGroups.get(resolved);
					if (existing) existing.push(d);
					else brokerGroups.set(resolved, [d]);
				}

				if (brokerGroups.size === 0 && dbDevices.length > 0) {
					throw new Error('No MQTT endpoints have a brokerUrl and MQTT_BROKER_URL is not set');
				}

				// Stop adapters for brokers that no longer have endpoints.
				for (const [group, protocol] of this.groupProtocol) {
					if (protocol !== "mqtt") continue;
					const adapterBrokerUrl = (this.adapters.get(group) as any)?._brokerUrl as string | undefined;
					if (adapterBrokerUrl && !brokerGroups.has(adapterBrokerUrl)) {
						const old = this.adapters.get(group);
						if (old && typeof old.stop === "function") await old.stop();
						this.adapters.delete(group);
						this.groupProtocol.delete(group);
					}
				}

				for (const [resolvedBrokerUrl, groupEndpoints] of brokerGroups) {
					let brokerHost: string;
					let brokerPort: number;
					let brokerUsername: string | undefined;
					let brokerPassword: string | undefined;
					try {
						const url = new URL(resolvedBrokerUrl);
						brokerHost = url.hostname;
						brokerPort = parseInt(url.port) || 1883;
						brokerUsername = url.username || undefined;
						brokerPassword = url.password || undefined;
					} catch (error) {
						throw new Error(
							`Failed to parse MQTT broker URL '${resolvedBrokerUrl}': ${error}`,
						);
					}

					// Use env-var credentials as fallback when URL doesn't carry them.
					if (!brokerUsername) brokerUsername = process.env.MQTT_USERNAME;
					if (!brokerPassword) brokerPassword = process.env.MQTT_PASSWORD;

					const groupKey = brokerGroups.size === 1 ? 'mqtt' : `mqtt:${brokerHost}:${brokerPort}`;

					mqttConfig = {
						broker: {
							host: brokerHost,
							port: brokerPort,
							username: brokerUsername,
							password: brokerPassword,
						},
						qos: 1,
						reconnect: {
							period: 1000,
							maxAttempts: 10,
							strategy: "fixed",
							maxPeriod: 1000,
							jitterRatio: 0,
						},
						devices: groupEndpoints.map((d) => {
							const conn = d.connection as any;
							const base: string = conn.baseTopic || conn.topic || '';
							const subTopic = base
								? `${base}/#`
								: '#';
							return {
								uuid: d.uuid,
								name: d.name,
								enabled: d.enabled,
								baseTopic: base,
								subscriptionTopic: subTopic,
								qos: conn.qos || 1,
								dataType: conn.dataType || "float32",
								unit: conn.unit,
								precision: Number.isFinite(conn.precision)
									? Number(conn.precision)
									: undefined,
								metric: conn.metric,
								deviceId: conn.deviceId,
								deviceIdentityField: (typeof d.metadata?.deviceIdentityField === 'string' && d.metadata.deviceIdentityField.trim()) || undefined,
								timestampField: conn.timestampField,
								metrics: Array.isArray(conn.metrics)
									? conn.metrics.map((metric: any) => ({
										field: metric.field,
										metric: metric.metric,
										unit: metric.unit,
										type: metric.type,
										precision: Number.isFinite(metric.precision)
											? Number(metric.precision)
											: undefined,
									}))
									: undefined,
								autoMetrics: Boolean(conn.autoMetrics ?? true),
								defaultUnits:
									conn.defaultUnits &&
									typeof conn.defaultUnits === "object"
										? Object.entries(conn.defaultUnits).reduce<
												Record<string, string>
											>((acc, [key, value]) => {
												if (
													typeof key === "string" &&
													key.trim() &&
													typeof value === "string" &&
													value.trim()
												)
													acc[key] = value;
												return acc;
											}, {})
										: undefined,
								defaultPrecisions:
									conn.defaultPrecisions &&
									typeof conn.defaultPrecisions === "object"
										? Object.entries(
											conn.defaultPrecisions,
										).reduce<Record<string, number>>((acc, [key, value]) => {
											if (
												typeof key === "string" &&
													key.trim() &&
													Number.isFinite(value)
											)
												acc[key] = Number(value);
											return acc;
										}, {})
										: undefined,
								allowArrayMetrics: Boolean(conn.allowArrayMetrics),
								subTopicDataTypes: Array.isArray(d.data_points)
									? (d.data_points as unknown as any[]).reduce((acc: Record<string, string>, dp: any) => {
										if (dp.subTopic && dp.dataType) acc[dp.subTopic] = dp.dataType;
										return acc;
									}, {})
									: undefined,
							};
						}),
						logging: { level: "info", enableConsole: false, enableFile: false },
					};

					// Rebuild class-level UUID map for this group's endpoints.
					const newMap = this.buildUuidMap(mqttConfig.devices);
					for (const [k, v] of newMap) this.mqttEndpointUuidByName.set(k, v);

					// Hot-update subscriptions without reconnecting if adapter for this broker exists.
					const existingAdapter = this.adapters.get(groupKey) as
						| MqttAdapter
						| undefined;
					if (existingAdapter) {
						this.logger.info(
							`MQTT adapter for ${brokerHost}:${brokerPort} already running — applying hot device update`,
						);
						await existingAdapter.updateDevices(mqttConfig.devices);
						continue;
					}

					const socket = await this.createSocketServer("mqtt");
					const adapter = new MqttAdapter(
						mqttConfig,
						this.logger,
						this.deviceUuid,
						this.mqttShadow && { ...this.mqttShadow, sources: [] },
					);
					(adapter as any)._brokerUrl = resolvedBrokerUrl;
					this.adapters.set(groupKey, adapter);
					this.groupProtocol.set(groupKey, "mqtt");
					this.wireAdapterEvents(
						groupKey,
						adapter,
						socket,
						this.mqttEndpointUuidByName,
						this.mqttShadow,
					);
					await adapter.start();
				}

				return;
			}

			// Rebuild class-level UUID map in place for hot-reload event handlers.
			const newMap = this.buildUuidMap(mqttConfig.devices);
			this.mqttEndpointUuidByName.clear();
			newMap.forEach((v, k) => this.mqttEndpointUuidByName.set(k, v));

			// Hot-update subscriptions without reconnecting.
			const existingAdapter = this.adapters.get("mqtt") as
				| MqttAdapter
				| undefined;
			if (existingAdapter) {
				this.logger.info(
					"MQTT adapter already running — applying hot device update",
				);
				await existingAdapter.updateDevices(mqttConfig.devices);
				return;
			}

			const socket = await this.createSocketServer("mqtt");
			const adapter = new MqttAdapter(
				mqttConfig,
				this.logger,
				this.deviceUuid,
				this.mqttShadow && { ...this.mqttShadow, sources: [] },
			);
			this.adapters.set("mqtt", adapter);
			this.groupProtocol.set("mqtt", "mqtt");
			// Use class map so handlers always see latest UUID mappings.
			this.wireAdapterEvents(
				"mqtt",
				adapter,
				socket,
				this.mqttEndpointUuidByName,
				this.mqttShadow,
			);
			await adapter.start();
		} catch (error) {
			const errorMessage =
				error instanceof Error ? error.message : String(error);
			this.logger.error(`Failed to start MQTT adapter: ${errorMessage}`);
			throw error;
		}
	}

	/** Start MQTT adapter group for a specific groupName. */
	private async startMQTTAdapterGroup(groupName: string, endpoints: Endpoint[], allEndpoints?: Endpoint[]): Promise<void> {
		try {
			// Resolve broker from endpoint connection (first endpoint wins), fall back to env var.
			const firstConn = endpoints[0]?.connection as any;
			let resolvedBrokerUrl = firstConn?.brokerUrl || '';
			if (!resolvedBrokerUrl && typeof firstConn?.host === 'string' && firstConn.host) {
				const port = typeof firstConn.port === 'number' ? firstConn.port : 1883;
				resolvedBrokerUrl = `mqtt://${firstConn.host}:${port}`;
			}
			resolvedBrokerUrl = resolvedBrokerUrl || process.env.MQTT_BROKER_URL;
			if (!resolvedBrokerUrl)
				throw new Error("No brokerUrl on endpoints and MQTT_BROKER_URL is not set");

			let brokerHost: string;
			let brokerPort: number;
			let brokerUsername: string | undefined;
			let brokerPassword: string | undefined;
			try {
				const url = new URL(resolvedBrokerUrl);
				brokerHost = url.hostname;
				brokerPort = parseInt(url.port) || 1883;
				brokerUsername = url.username || undefined;
				brokerPassword = url.password || undefined;
			} catch (error) {
				throw new Error(`Failed to parse MQTT broker URL '${resolvedBrokerUrl}': ${error}`);
			}

			if (!brokerUsername) brokerUsername = process.env.MQTT_USERNAME;
			if (!brokerPassword) brokerPassword = process.env.MQTT_PASSWORD;

			const mqttConfig: MqttAdapterConfig = {
				broker: {
					host: brokerHost,
					port: brokerPort,
					username: brokerUsername,
					password: brokerPassword,
				},
				qos: 1,
				reconnect: {
					period: 1000,
					maxAttempts: 10,
					strategy: "fixed",
					maxPeriod: 1000,
					jitterRatio: 0,
				},
				devices: endpoints.map((d) => {
					const conn = d.connection;
					const base: string = conn.baseTopic || conn.topic || '';
					return {
						name: d.name,
						enabled: d.enabled,
						baseTopic: base,
						subscriptionTopic: base ? `${base}/#` : '#',
						qos: conn.qos || 1,
						dataType: conn.dataType || "json",
						metric: conn.metric || d.name,
						autoMetrics: Boolean(conn.autoMetrics ?? true),
					};
				}),
			};

			const uuidMap = this.buildUuidMap(endpoints);
			const socket = await this.createSocketServer("mqtt");
			const sources: MqttShadowOptions["sources"] = this.mqttShadow && allEndpoints
				? endpoints.flatMap((endpoint, index) => {
					if (!allEndpoints.includes(endpoint) || endpoint.protocol !== "mqtt" ||
						typeof endpoint.id !== "number" || !Number.isSafeInteger(endpoint.id) ||
						typeof endpoint.uuid !== "string" || !endpoint.uuid.trim() || endpoint.uuid !== endpoint.uuid.trim() ||
						allEndpoints.filter(row => row.uuid === endpoint.uuid).length !== 1 ||
						allEndpoints.filter(row => row.id === endpoint.id).length !== 1 ||
						endpoints.filter(row => row.name === endpoint.name).length !== 1 || !mqttConfig.devices[index]) return [];
					return [{ configuration: mqttConfig.devices[index], endpointUuid: endpoint.uuid }];
				}) : [];
			const activeFilters = this.mqttShadow && allEndpoints
				? allEndpoints.filter(endpoint => endpoint.protocol === "mqtt" && endpoint.enabled).map(endpoint => {
					const connection = endpoint.connection as Record<string, unknown> | undefined;
					const base = connection?.baseTopic || connection?.topic;
					return base ? `${base}/#` : "#";
				}) : undefined;
			const adapter = new MqttAdapter(mqttConfig, this.logger, this.deviceUuid,
				this.mqttShadow && { ...this.mqttShadow, sources, activeFilters });
			(adapter as any)._brokerUrl = resolvedBrokerUrl;
			this.adapters.set(groupName, adapter);
			this.groupProtocol.set(groupName, "mqtt");
			(adapter as any)._socketServer = socket;
			this.wireAdapterEvents(groupName, adapter, socket, uuidMap, this.mqttShadow);
			await adapter.start();
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);
			this.logger.error(`Failed to start MQTT adapter group ${groupName}: ${errorMessage}`);
			throw error;
		}
	}

	/** Hot-reload MQTT adapter devices without disconnecting. */
	async reloadMQTTAdapter(): Promise<void> {
		if (this.config.mqtt?.enabled) {
			await this.startMQTTAdapter();
		}
	}

	/**
	 * Stop and restart only the adapter group(s) for one protocol, leaving every
	 * other protocol's adapters running untouched. Used when reconciliation only
	 * changed endpoints of a single protocol (e.g. a poll_interval edit), so a
	 * config edit on one OPC-UA device doesn't disconnect/reconnect BACnet, Modbus,
	 * etc. Falls back to doing nothing if the protocol has no starter registered —
	 * callers should use _fullReload() instead when that's a possibility.
	 */
	async restartMqttAdapter(): Promise<void> {
		const existing = this.adapters.get("mqtt");
		if (existing && typeof existing.stop === "function") {
			await existing.stop();
		}
		this.adapters.delete("mqtt");
		this.groupProtocol.delete("mqtt");
		const oldSocket = this.socketServers.get("mqtt");
		if (oldSocket) {
			await oldSocket.stop();
			this.socketServers.delete("mqtt");
		}
		(this.config as any).mqtt = { enabled: true };
		await this.startMQTTAdapter();
	}

	async addEndpointLive(protocol: string, endpointName: string): Promise<boolean> {
		const normalizedProtocol = protocol.toLowerCase();
		this.logger.info(`[addEndpointLive] Adding ${endpointName} to ${normalizedProtocol}`);

		const endpoint = await EndpointModel.getByName(endpointName);
		if (!endpoint?.enabled) {
			this.logger.warn(`[addEndpointLive] ${endpointName} not found or not enabled`);
			return false;
		}

		if (normalizedProtocol === "opcua" && process.env.OPCUA_ENGINE === "rust") {
			if (this.rustOpcuaSubscribers.has(endpointName)) {
				this.logger.info(`[addEndpointLive] ${endpointName} already has a Rust subscriber`);
				return true;
			}

			const socket = this.socketServers.get("opcua") ?? await this.createSocketServer("opcua");
			const binding = loadOpcuaBinding();
			const nativeIpc = (socket as any).native;
			const senderPtr: number = nativeIpc.createBatchSenderPtr();

			try {
				const connection = this.normalizeOpcuaConnection(endpoint.name, endpoint.connection) as Record<string, any>;
				const dataPoints = (endpoint.data_points || []) as Array<Record<string, any>>;
				if (dataPoints.length === 0) {
					this.logger.info(`[addEndpointLive] ${endpointName}: no data points, skipping`);
					return false;
				}

				const subscriber = new binding.OpcuaSubscriber({
					endpointUrl: connection.endpointUrl,
					securityMode: connection.securityMode,
					securityPolicy: connection.securityPolicy,
					username: connection.username,
					password: connection.password,
					sessionTimeoutMs: connection.sessionTimeout,
					sessionRetryLimit: connection.sessionRetryLimit,
					sessionRetryIntervalMs: connection.sessionRetryInterval,
					keepAliveIntervalMs: connection.keepAliveInterval,
					certificateTrustMode: connection.certificateTrustMode,
				});
				subscriber.setIpcSender(senderPtr);
				await subscriber.connect();

				const nodeConfigs = dataPoints.map((dp) => ({
					nodeId: dp.nodeId as string,
					deviceName: endpoint.name,
					metric: dp.name as string || dp.nodeId as string,
					deviceId: undefined,
					endpointUuid: endpoint.uuid,
					deviceUuid: undefined,
					protocol: "opcua",
					resolvedDisplayName: undefined,
					deviceDisplayName: (typeof dp.device_name === 'string' && dp.device_name.trim()) || undefined,
					sourceEndpointName: endpoint.name,
					pointUuid: undefined,
					unit: dp.unit as string | undefined,
					writable: dp.writable as boolean | undefined,
					rawObjectName: undefined,
					rawPointName: dp.name as string | undefined,
					normalizationName: undefined,
					normalizationDeviceName: (typeof dp.device_name === 'string' && dp.device_name.trim()) || this.deviceIdMap.get(endpoint.name) || endpoint.name,
				}));

				const publishInterval = (endpoint.connection as any)?.publishingInterval ?? 1000;
				const samplingInterval = (endpoint.connection as any)?.samplingInterval ?? 500;
				const deadbandTypeStr = (endpoint.connection as any)?.deadbandType as string | undefined;
				const deadbandType = deadbandTypeStr === 'absolute' ? 1 : deadbandTypeStr === 'percent' ? 2 : 0;
				const deadbandValue = (endpoint.connection as any)?.deadbandValue as number | undefined;
				await subscriber.subscribe(nodeConfigs, publishInterval, samplingInterval, deadbandType, deadbandValue ?? 0);

				monitoredReaders.set(subscriber, () => subscriber.isConnected() ? subscriber.getSubscribedCount() : 0);
				ipcReaders.set(subscriber, () => ({ server: socket, stats: nativeIpc?.getStats?.() ?? "" }));
				this.rustOpcuaSubscribers.set(endpointName, subscriber);
				this.logger.info(`[addEndpointLive] ${endpointName}: Rust subscriber started (${dataPoints.length} nodes)`);
				return true;
			} finally {
				nativeIpc.releaseBatchSenderPtr(senderPtr);
			}
		}

		if (normalizedProtocol === "mqtt") {
			(this.config as any).mqtt = { enabled: true };
			await this.startMQTTAdapter();
			return true;
		}

		this.logger.info(`[addEndpointLive] ${normalizedProtocol} has no targeted add — falling back to full reload`);
		await this.reloadAdapterGroup(normalizedProtocol);
		return true;
	}

	async removeEndpointLive(protocol: string, endpointName: string): Promise<boolean> {
		const normalizedProtocol = protocol.toLowerCase();
		this.logger.info(`[removeEndpointLive] Looking for ${endpointName} in ${normalizedProtocol} adapters`);

		if (normalizedProtocol === "opcua" && process.env.OPCUA_ENGINE === "rust") {
			const knownKeys = [...this.rustOpcuaSubscribers.keys()];
			this.logger.debug(`[removeEndpointLive] Rust OPC UA subscribers: [${knownKeys.join(', ')}]`);
			const subscriber = this.rustOpcuaSubscribers.get(endpointName);
			if (subscriber) {
				try {
					monitoredReaders.delete(subscriber);
					ipcReaders.delete(subscriber);
					await subscriber.disconnect();
					this.logger.info(`[removeEndpointLive] Disconnected Rust subscriber for ${endpointName}`);
				} catch (err) {
					this.logger.warn(`[removeEndpointLive] Error disconnecting ${endpointName}: ${err}`);
				}
				this.rustOpcuaSubscribers.delete(endpointName);
				return true;
			}
			this.logger.info(`[removeEndpointLive] ${endpointName} not found in Rust subscriber map — returning false`);
			return false;
		}

		for (const [groupName, groupProtocol] of this.groupProtocol) {
			if (groupProtocol !== normalizedProtocol) continue;
			const adapter = this.adapters.get(groupName) as any;
			if (adapter && typeof adapter.disconnectDevice === "function" && adapter.devices?.has(endpointName)) {
				await adapter.disconnectDevice(endpointName);
				adapter.devices.delete(endpointName);
				this.logger.info(`[removeEndpointLive] Removed ${endpointName} from adapter group ${groupName}`);
				return true;
			}
		}

		this.logger.info(`[removeEndpointLive] ${endpointName} not found in any ${normalizedProtocol} adapter — returning false`);
		return false;
	}

	async reloadAdapterGroup(protocol: string): Promise<void> {
		const normalizedProtocol = protocol.toLowerCase();

		// MQTT already supports in-place hot device updates without reconnecting
		// (startMQTTAdapter()'s existingAdapter.updateDevices() path, for the
		// default single-instance groupName) — reuse it instead of tearing the
		// client down like every other protocol below.
		if (normalizedProtocol === "mqtt") {
			(this.config as any).mqtt = { enabled: true };
			await this.startMQTTAdapter();
			return;
		}

		// Stop and remove every currently-running group belonging to this protocol
		// (covers both the single-instance default groupName===protocol case and
		// custom multi-instance group names).
		for (const [groupName, groupProtocol] of [...this.groupProtocol]) {
			if (groupProtocol !== normalizedProtocol) continue;
			const adapter = this.adapters.get(groupName);
			if (adapter && typeof adapter.stop === "function") {
				await adapter.stop();
			}
			this.adapters.delete(groupName);
			this.groupProtocol.delete(groupName);
		}

		if (normalizedProtocol === "opcua" && this.rustOpcuaSubscribers.size > 0) {
			this.stopOpcuaMetrics();
			for (const [name, subscriber] of this.rustOpcuaSubscribers) {
				try {
					monitoredReaders.delete(subscriber);
					ipcReaders.delete(subscriber);
					await subscriber.disconnect();
					this.logger.debug(`[opcua-rust] Subscriber ${name} stopped for reload`);
				} catch (e) {
					this.logger.warn(`[opcua-rust] Error stopping subscriber ${name} during reload: ${e}`);
				}
			}
			this.rustOpcuaSubscribers.clear();
		}

		const oldSocket = this.socketServers.get(normalizedProtocol);
		if (oldSocket) {
			await oldSocket.stop();
			this.socketServers.delete(normalizedProtocol);
		}

		const starter = this.adapterStarters.get(normalizedProtocol);
		if (!starter) return;

		// Determine live enabled-ness from the DB rather than the AdapterManager's
		// static `this.config[protocol].enabled` flag, which was only computed once
		// at construction time (initProtocolAdapters()) and goes stale — a protocol
		// with zero enabled endpoints at boot but some enabled later would otherwise
		// never start here.
		const allEndpoints = await EndpointModel.getAll();
		const groups = new Map<string, any[]>();
		for (const endpoint of allEndpoints) {
			if (endpoint.protocol !== normalizedProtocol) continue;
			const groupName = this.getEffectiveGroupName(endpoint.protocol, endpoint.groupName);
			if (!groups.has(groupName)) groups.set(groupName, []);
			groups.get(groupName)!.push(endpoint);
		}

		if (groups.size > 0) {
			(this.config as any)[normalizedProtocol] = { enabled: true };
			for (const [groupName, endpoints] of groups) {
				if (endpoints.length > 0) {
					await this.startAdapterGroup(normalizedProtocol, groupName, endpoints, allEndpoints);
				}
			}
		} else if (
			this.config[normalizedProtocol as keyof AdapterConfig] &&
			(this.config[normalizedProtocol as keyof AdapterConfig] as any)?.config
		) {
			await starter();
		} else {
			(this.config as any)[normalizedProtocol] = { enabled: false };
		}
	}

	/** Get endpoint health across configured devices and running adapters.
	 *  When prefetchedEndpoints is provided, skip the DB query. */
	async getAllDeviceStatuses(prefetchedEndpoints?: any[]): Promise<Record<string, any>> {
		const health: Record<string, any> = {};

		this.logger.debug(
			`getAllDeviceStatuses called - adapters.size: ${this.adapters.size}, keys: [${Array.from(this.adapters.keys()).join(", ")}]`,
		);

		try {
			const allDevices = prefetchedEndpoints ?? await EndpointModel.getAll(undefined, false);
			const stalenessThresholdMs = 24 * 60 * 60 * 1000; // 24 hours

			this.logger.debug(`Found ${allDevices.length} devices in database`);

			// Build baseline health from database state.
			for (const device of allDevices) {
				// Determine online/offline from lastSeenAt.
				const lastSeen = device.lastSeenAt ? new Date(device.lastSeenAt) : null;
				const now = Date.now();
				const isOnline =
					lastSeen && now - lastSeen.getTime() < stalenessThresholdMs;

				// SQLite stores booleans as 0/1.
				const isEnabled = Boolean(device.enabled);

				health[device.name] = {
					protocol: device.protocol,
					status: !isEnabled ? "disabled" : isOnline ? "online" : "offline",
					connected: isEnabled && isOnline,
					lastPoll: null,
					lastSeen: lastSeen?.toISOString() || null,
					errorCount: 0,
					lastError: null,
					responseTimeMs: null,
					pollSuccessRate: isEnabled && isOnline ? 1.0 : 0,
					registersUpdated: 0,
					communicationQuality: !isEnabled
						? ("disabled" as const)
						: isOnline
							? ("good" as const)
							: ("offline" as const),
				};
			}

			// Overlay runtime adapter status when available.
			for (const [protocol, adapter] of this.adapters) {
				if (adapter && typeof adapter.getDeviceStatuses === "function") {
					try {
						const statuses = adapter.getDeviceStatuses();

						this.logger.debug(
							`Adapter ${protocol} returned ${statuses?.length || 0} device statuses`,
						);

						// Update health with runtime data from adapter
						if (Array.isArray(statuses)) {
							for (const device of statuses) {
								if (health[device.deviceName]) {
									// Derive effective runtime status from fresh timestamps.
									const now = Date.now();
									const runtimeLastSeenMs = device.lastSeen
										? new Date(device.lastSeen).getTime()
										: null;
									const runtimeLastPollMs = device.lastPoll
										? new Date(device.lastPoll).getTime()
										: null;
									const hasFreshRuntimeSignal = Boolean(
										(runtimeLastSeenMs &&
											now - runtimeLastSeenMs < stalenessThresholdMs) ||
											(runtimeLastPollMs &&
												now - runtimeLastPollMs < stalenessThresholdMs),
									);

									const isEnabled =
										health[device.deviceName].status !== "disabled";
									const explicitlyOffline =
										device.communicationQuality === "offline";
									// Derive connectivity from activity, not adapter connected flag.
									const runtimeOnline = Boolean(
										hasFreshRuntimeSignal && !explicitlyOffline,
									);
									const effectiveStatus = !isEnabled
										? "disabled"
										: runtimeOnline
											? "online"
											: health[device.deviceName].status;

									health[device.deviceName] = {
										protocol,
										status: effectiveStatus,
										connected: isEnabled && runtimeOnline,
										lastPoll: device.lastPoll?.toISOString() || null,
										lastSeen: device.lastSeen?.toISOString() || null,
										errorCount: device.errorCount,
										lastError: device.lastError,
										responseTimeMs: device.responseTimeMs,
										pollSuccessRate: device.pollSuccessRate,
										registersUpdated: device.registersUpdated,
										communicationQuality: device.communicationQuality,
									};
								}
							}
						}
					} catch (error) {
						this.logger.warn(
							`Failed to get device statuses from ${protocol} adapter: ${error}`,
						);
					}
				}
			}
		} catch (error) {
			this.logger.error(`Failed to get devices from database: ${error}`);
		}

		return health;
	}

	/** Start BACnet adapter. */
	private async startBACnetAdapter(): Promise<void> {
		try {
			let bacnetConfig: BACnetAdapterConfig;

			if (this.config.bacnet?.config) {
				bacnetConfig = this.config.bacnet.config;
			} else {
				const dbDevices = await EndpointModel.getEnabled("bacnet");
				if (dbDevices.length === 0) {
					this.logger.info(
						"BACnet ADAPTER: No BACnet devices in database - skipping adapter start",
					);
					return;
				}
				this.logger.info(
					`BACnet ADAPTER: Found ${dbDevices.length} BACnet devices in database`,
				);
				bacnetConfig = {
					enabled: true,
					port: (this.config.bacnet as any)?.port || 47809,
					devices: dbDevices.map((d) => ({
						uuid: d.uuid,
						name: d.name,
						enabled: d.enabled,
						ipAddress: d.connection.ipAddress || d.connection.host,
						port: d.connection.port || 47808,
						deviceInstance: d.connection.deviceInstance || 0,
						pollIntervalMs: d.poll_interval || 5000,
						maxConcurrentReads: d.connection.maxConcurrentReads || 5,
						connectionTimeoutMs: d.connection.connectionTimeoutMs || 5000,
						retryAttempts: d.connection.retryAttempts || 3,
						retryDelayMs: d.connection.retryDelayMs || 1000,
						objects: (d.data_points || [])
							.filter((obj: any) => [
								'analog-input', 'analog-output', 'analog-value',
								'binary-input', 'binary-output', 'binary-value',
								'multi-state-input', 'multi-state-output', 'multi-state-value',
							].includes(obj.objectType))
							.map((obj: any) => ({
								name: obj.name,
								objectType: obj.objectType,
								objectInstance: obj.objectInstance,
								propertyId: obj.propertyId || 85,
								unit: obj.unit || obj.units || "",
								pollIntervalMs: obj.pollIntervalMs || 5000,
								enabled: obj.enabled !== false,
								writable: obj.writable === true,
								writeDataType: obj.writeDataType,
								writePriority: obj.writePriority || 8,
							})),
					})),
					globalPollIntervalMs:
						(this.config.bacnet as any)?.globalPollIntervalMs || 5000,
					maxConcurrentDevices:
						(this.config.bacnet as any)?.maxConcurrentDevices || 10,
				};
			}

			const uuidMap = this.buildUuidMap(bacnetConfig.devices);
			const socket = await this.createSocketServer("bacnet");
			const adapter = new BACnetAdapter(bacnetConfig, this.logger);
			this.adapters.set("bacnet", adapter);
			this.groupProtocol.set("bacnet", "bacnet");
			this.wireAdapterEvents("bacnet", adapter, socket, uuidMap);
			await adapter.start();
			this.logger.info(
				`BACnet adapter started with ${bacnetConfig.devices.length} device(s)`,
			);
		} catch (error) {
			const errorMessage =
				error instanceof Error ? error.message : String(error);
			this.logger.error(`Failed to start BACnet adapter: ${errorMessage}`);
			throw error;
		}
	}

	/** Start BACnet adapter group for a specific groupName. */
	private async startBACnetAdapterGroup(groupName: string, endpoints: any[]): Promise<void> {
		try {
			const bacnetConfig = {
				enabled: true,
				port: (this.config.bacnet as any)?.port || 47809,
				globalPollIntervalMs: (this.config.bacnet as any)?.globalPollIntervalMs || 5000,
				devices: endpoints.map((d) => ({
					name: d.name,
					ipAddress: d.connection.ipAddress || d.connection.host,
					port: d.connection.port || 47808,
					deviceInstance: d.connection.deviceId || d.connection.deviceInstance || 0,
					enabled: d.enabled,
					objects: (d.data_points || [])
						.filter((dp: any) => [
							'analog-input', 'analog-output', 'analog-value',
							'binary-input', 'binary-output', 'binary-value',
							'multi-state-input', 'multi-state-output', 'multi-state-value',
						].includes(dp.objectType))
						.map((dp: any) => ({
							name: dp.name || dp.objectName,
							// Carried through separately from `name` above so
							// BACnetDeviceClient.write() can match a command's pointName
							// against the device's own raw, human-visible object name too
							// (e.g. "AHU-1.SF-Run") — without this, dp.name's fallback into
							// this same field meant the raw name was never actually
							// reachable at runtime, only the sanitized identifier.
							objectName: dp.objectName,
							objectType: dp.objectType,
							objectInstance: dp.objectInstance,
							propertyId: dp.propertyId || 85,
							unit: dp.unit || dp.units || '',
							pollIntervalMs: dp.pollIntervalMs || 5000,
							enabled: dp.enabled !== false,
							writable: dp.writable === true,
							writeDataType: dp.writeDataType,
							writePriority: dp.writePriority || 8,
						})),
					pollIntervalMs: d.poll_interval || 5000,
					maxConcurrentReads: d.connection.maxConcurrentReads || 5,
					connectionTimeoutMs: d.connection.timeout || 5000,
					retryAttempts: d.connection.retryCount || 3,
					retryDelayMs: d.connection.retryDelayMs || 1000,
				})),
				maxConcurrentDevices: (this.config.bacnet as any)?.maxConcurrentDevices || 10,
			};

			const uuidMap = this.buildUuidMap(endpoints);
			const socket = await this.createSocketServer("bacnet");
			const adapter = new BACnetAdapter(bacnetConfig, this.logger);
			this.adapters.set(groupName, adapter);
			this.groupProtocol.set(groupName, "bacnet");
			this.wireAdapterEvents(groupName, adapter, socket, uuidMap);
			await adapter.start();
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);
			this.logger.error(`Failed to start BACnet adapter group ${groupName}: ${errorMessage}`);
			throw error;
		}
	}

	/** Get adapter by groupName (group-based lookup). */
	getAdapterGroup(groupName: string): IProtocolAdapter | undefined {
		return this.adapters.get(groupName.toLowerCase());
	}

	/** Get adapter by protocol (backward compatible - returns first adapter for protocol). */
	getAdapter(protocol: string): IProtocolAdapter | undefined {
		const normalized = protocol.toLowerCase();
		// First, try direct protocol name (backward compatibility)
		if (this.adapters.has(normalized)) {
			return this.adapters.get(normalized);
		}
		// If not found, search for any adapter whose groupName ends with the protocol
		for (const [groupName, adapter] of this.adapters) {
			if (groupName.endsWith(`-${normalized}`) || groupName === normalized) {
				return adapter;
			}
		}
		return undefined;
	}

	/** Get all running adapters. */
	getAllAdapters(): Map<string, IProtocolAdapter> {
		return new Map(this.adapters);
	}
}
