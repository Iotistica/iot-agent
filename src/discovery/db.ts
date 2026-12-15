/** Discovery persistence store for endpoints and staleness checks. */
import type { AgentLogger } from '../logging/agent-logger.js';
import { LogComponents } from '../logging/types.js';
import { EndpointModel, DuplicateEndpointConnectionError, type Endpoint } from '../db/models/endpoint.model.js';
import { ProtocolDevicesModel } from '../db/models/index.js';
import type { DiscoveredDevice } from '../plugins/types.js';
import type { ConfigManager } from '../core/config.js';
import { normalizeModbusRegisters } from '../plugins/modbus/types.js';
import { BACnetObjectType, BACnetProperty } from '../plugins/bacnet/types.js';
import { coerceNodeId } from 'node-opcua-client';
import { DiscoveryBlocklistModel } from '../db/models/discovery-blocklist.model.js';

// A device must be absent from this many *consecutive* prune-eligible scans before
// its endpoint is disabled. Protects against a single corrupted/dropped discovery
// response (e.g. a misattributed BACnet I-Am under heavy broadcast load) evicting a
// still-valid endpoint out from under a device that's actually still there.
const PRUNE_MISS_THRESHOLD = 2;
const bacnetObjectTypes = new Set<string>(Object.values(BACnetObjectType));

function discoveryPointKey(protocol: string, point: Record<string, any>): string | undefined {
	if (!point || typeof point !== 'object') return undefined;
	if (protocol === 'opcua' && typeof point.nodeId === 'string') {
		const match = /^(?:ns=(\d+);)?([isgb])=([\s\S]+)$/.exec(point.nodeId);
		if (!match || (match[2] === 'i' && !/^\d+$/.test(match[3])) ||
			(match[2] === 'g' && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(match[3])) ||
			(match[2] === 'b' && (!/^[A-Za-z0-9+/]+={0,2}$/.test(match[3]) ||
				Buffer.from(match[3], 'base64').toString('base64').replace(/=+$/, '') !== match[3].replace(/=+$/, '')))) {
			return undefined;
		}
		try {
			return JSON.stringify([coerceNodeId(point.nodeId).toString()]);
		} catch {
			return undefined;
		}
	}
	if (protocol === 'mqtt' && typeof point.fullTopic === 'string' && point.fullTopic && !/[+#\0]/.test(point.fullTopic)) {
		return JSON.stringify([point.fullTopic]);
	}
	if (protocol === 'bacnet' && typeof point.objectType === 'string' && bacnetObjectTypes.has(point.objectType) &&
		Number.isInteger(point.objectInstance) && point.objectInstance >= 0 && point.objectInstance <= 4194303 &&
		(point.propertyId === undefined || (Number.isInteger(point.propertyId) && point.propertyId >= 0 && point.propertyId <= 4194303))) {
		return JSON.stringify([point.objectType, point.objectInstance, point.propertyId ?? BACnetProperty.PRESENT_VALUE]);
	}
	if (protocol === 'modbus' && Number.isInteger(point.address) && point.address >= 0 && point.address <= 65535 &&
		(typeof point.functionCode === 'number' || typeof point.type === 'string')) {
		const functionCode = normalizeModbusRegisters([point])[0].functionCode;
		if (point.type !== undefined && point.functionCode !== undefined &&
			(typeof point.type !== 'string' || normalizeModbusRegisters([{ type: point.type }])[0].functionCode !== point.functionCode)) {
			return undefined;
		}
		if (Number.isInteger(functionCode) && functionCode >= 1 && functionCode <= 4) {
			return JSON.stringify([functionCode, point.address]);
		}
	}
	return undefined;
}

function mergeDiscoveredPoints(
	protocol: string,
	existing: any[],
	discovered: any[],
	onDeviceConflict?: (address: string, existingIdentifier: string, discoveredIdentifier: string) => void
): { points: any[]; ambiguous: boolean } {
	if (protocol === 'opcua') {
		discovered = discovered.map(point => {
			if (typeof point.device_uuid === 'string' && point.device_uuid.trim()) return point;
			const cleaned = { ...point };
			delete cleaned.device_uuid;
			return cleaned;
		});
	}
	if (existing.length === 0) return { points: discovered, ambiguous: false };
	const points = existing.slice();
	const indexes = new Map<string, number>();
	for (const [index, point] of existing.entries()) {
		const key = discoveryPointKey(protocol, point);
		if (!key || indexes.has(key)) return { points: existing, ambiguous: true };
		indexes.set(key, index);
	}
	const seen = new Set<string>();
	for (const point of discovered) {
		const key = discoveryPointKey(protocol, point);
		if (!key || seen.has(key)) return { points: existing, ambiguous: true };
		seen.add(key);
		const index = indexes.get(key);
		if (index === undefined) {
			indexes.set(key, points.length);
			points.push(point);
		} else {
			const update = { ...point };
			const previousHasUuid = typeof points[index]?.device_uuid === 'string' && points[index].device_uuid.trim();
			if (protocol === 'opcua' && !(typeof update.device_uuid === 'string' && update.device_uuid.trim())) {
				delete update.device_uuid;
				// Without a device identity the name is only the nearest folder, so keep it current.
				if (previousHasUuid || !(typeof update.device_name === 'string' && update.device_name.trim())) delete update.device_name;
			}
			const previous = points[index];
			// Keep the original address and configured fields; refresh only observed metadata.
			const merged = { ...previous };
			if (protocol === 'opcua' && !previousHasUuid && typeof update.device_name === 'string' && update.device_name.trim()) {
				merged.device_name = update.device_name;
			}
			if (protocol === 'opcua' && typeof update.browseName === 'string' && update.browseName.trim()) {
				merged.browseName = update.browseName;
			}
			if (protocol === 'opcua' && typeof update.parentNodeId === 'string') {
				merged.parentNodeId = update.parentNodeId;
			}
			if (protocol === 'bacnet' && typeof update.objectName === 'string' && update.objectName.trim() &&
				update.objectName !== `${update.objectType}_${update.objectInstance}`) {
				merged.objectName = update.objectName;
			} else if (protocol === 'mqtt' && Array.isArray(update.sampleFields) && update.sampleFields.length > 0 &&
				update.sampleFields.every((field: unknown) => typeof field === 'string')) {
				merged.sampleFields = update.sampleFields;
			}
			if (protocol === 'opcua' && typeof update.device_uuid === 'string' && update.device_uuid.trim()) {
				const previousUuid = typeof previous.device_uuid === 'string' && previous.device_uuid.trim()
					? previous.device_uuid : undefined;
				if (previousUuid && previousUuid !== update.device_uuid) {
					onDeviceConflict?.(previous.nodeId, previousUuid, update.device_uuid);
				}
				if (!previousUuid) merged.device_uuid = update.device_uuid;
				if ((!previousUuid || previousUuid === update.device_uuid) && !previous.device_name &&
					typeof update.device_name === 'string' && update.device_name.trim()) {
					merged.device_name = update.device_name;
				}
			}
			points[index] = merged;
		}
	}
	return { points, ambiguous: false };
}

export class DiscoveryStore {
	constructor(
    private logger?: AgentLogger,
    private configManager?: ConfigManager,
    private emit: (event: string, ...args: any[]) => void = () => {}
	) {}

	async save(
		discovered: DiscoveredDevice[],
		traceId: string,
		updateOnly: boolean = false,
		// When set, endpoints of these protocols that existed before this run but
		// weren't matched by any discovered device get disabled (soft — mirrors the
		// cloud API's deleteEndpoint, not hardDeleteEndpoint). dryRun reports what
		// would be pruned without writing, so a caller can preview before committing.
		prune?: { protocols: string[]; dryRun?: boolean },
		// Default `enabled` state for newly-created endpoints (a discovery rule's
		// "auto-enable found endpoints" setting) — independent of updateOnly, which
		// controls whether new endpoints get created at all. A pre-existing target
		// endpoint's own explicit `enabled` value (below) still takes priority.
		autoEnableNew: boolean = false
	): Promise<{ saved: number; skipped: number; pruned: number; prunedDevices?: Array<{ name: string; protocol: string }> }> {
		if (discovered.length === 0 && !prune) {
			this.logger?.debugSync('No discovered endpoints to save', {
				component: LogComponents.discovery,
				traceId
			});
			return { saved: 0, skipped: 0, pruned: 0 };
		}

		if (updateOnly) {
			this.logger?.debugSync('Discovery running in update-only mode', {
				component: LogComponents.discovery,
				traceId,
				discoveredCount: discovered.length,
				mode: 'update-existing-only'
			});
		}

		const existingEndpoints = await EndpointModel.getAll();
		let blockedFingerprints: Set<string>;
		try {
			blockedFingerprints = DiscoveryBlocklistModel.getFingerprints();
		} catch {
			blockedFingerprints = new Set();
		}

		const targetEndpoints = this.configManager?.getTargetConfig().endpoints || [];
		const targetEndpointByName = new Map(
			targetEndpoints.map((endpoint: any) => [endpoint.name, endpoint])
		);


		let saved = 0;
		let skipped = 0;
		const savedDevices: Array<{ name: string; protocol: string; confidence: string }> = [];
		const skippedDevices: Array<{ name: string; protocol: string; reason: string }> = [];
		// Every existing endpoint matched to a discovered device this run — the
		// complement of this set (within the pruned protocols) is what gets disabled.
		const matchedEndpointIds = new Set<number>();

		for (const device of discovered) {
			try {

				const existingByFingerprint = existingEndpoints.find(s =>
					s.metadata?.fingerprint === device.fingerprint
				);
				const existingByName = existingEndpoints.find(s =>
					s.name === device.name
				);
				const existingByConnection = device.protocol === 'opcua'
					? existingEndpoints.find(s =>
						s.protocol === 'opcua' &&
						s.connection?.endpointUrl === device.connection?.endpointUrl
					)
					: device.protocol === 'mqtt'
						? existingEndpoints.find(s =>
							s.protocol === 'mqtt' &&
							s.connection?.host === device.connection?.host &&
							(s.connection?.port ?? 1883) === (device.connection?.port ?? 1883)
						)
						: device.protocol === 'modbus'
							? existingEndpoints.find(s =>
								s.protocol === 'modbus' &&
								s.connection?.type === device.connection?.type &&
								(device.connection?.type === 'serial'
									? s.connection?.port === device.connection?.port &&
									  s.connection?.slaveId === device.connection?.slaveId
									: s.connection?.host === device.connection?.host &&
									  (s.connection?.port ?? 502) === (device.connection?.port ?? 502) &&
									  s.connection?.slaveId === device.connection?.slaveId
								)
							)
							: undefined;

				const existing = existingByFingerprint || existingByName || existingByConnection;
				if (existing?.id !== undefined) {
					matchedEndpointIds.add(existing.id);
				}

				if (existing) {
				
					// Discovery connection values include probe settings and defaults, not
					// authorization to modify an existing endpoint's configuration.
				
					const fingerprintChanged = existing.metadata?.fingerprint !== device.fingerprint;
					const existingProfile = existing.metadata?.profile || 'Generic';
					const newProfile = device.metadata?.profile || 'Generic';
					const profileChanged = existingProfile !== newProfile;
					// Discovery is not authoritative for deletions: a successful scan can
					// still omit points due to timeouts or protocol-specific scan limits.
					const merged = mergeDiscoveredPoints(
						device.protocol, existing.data_points || [], device.dataPoints || [],
						(pointAddress, existingIdentifier, discoveredIdentifier) => {
							this.logger?.warnSync('OPC UA device association conflict; preserving existing association', {
								component: LogComponents.discovery, traceId,
								endpointName: existing.name, endpointUuid: existing.uuid,
								pointAddress, existingIdentifier, discoveredIdentifier,
							});
						}
					);
					const dataPoints = merged.points;
					if (merged.ambiguous) {
						this.logger?.warnSync('Discovery points could not be matched safely; preserving the configured point list', {
							component: LogComponents.discovery, traceId, deviceName: existing.name, protocol: device.protocol,
						});
					}
					// Structural identity only — excludes presentValue (BACnet) and other live
					// readings, which fluctuate on every scan and would otherwise make this
					// comparison true on every single discovery run, forcing an unnecessary
					// endpoint update + full protocol-adapter reload every time (observed:
					// recurring ~20min OPC-UA resubscription bursts caused by BACnet's own
					// present-value drift, 2026-10-05).
					const stripVolatile = (points?: any[]) =>
						(points || []).map(({ presentValue: _pv, ...rest }) => rest);
					const dataPointsChanged =
						JSON.stringify(stripVolatile(existing.data_points)) !== JSON.stringify(stripVolatile(dataPoints));
					const validationChanged = device.validated && !existing.metadata?.validated;
					// One-way ratchet: a rule with auto_enable on turns an already-known
					// device on if it wasn't already — a rule WITHOUT auto_enable never
					// forces it back off. Applies on every run this device is matched, not
					// just at first discovery — otherwise "auto-enable" only ever took
					// effect once, and a device created before this option existed (or
					// before it was turned on) would stay disabled forever regardless of
					// the rule's current setting.
					const shouldRatchetEnable = autoEnableNew && !existing.enabled;

				

					if (profileChanged || dataPointsChanged || validationChanged) {
						const reason = profileChanged ? 'Profile changed' : 'Data points changed (same profile)';

						this.logger?.infoSync('Updating device with discovered nodes', {
							component: LogComponents.discovery,
							traceId,
							deviceName: existing.name,
							protocol: device.protocol,
							reason,
							dataPointsCount: device.dataPoints?.length || 0,
							sampleNodes: device.dataPoints?.slice(0, 3).map(dp => ({
								nodeId: dp.nodeId,
								name: dp.name || dp.address
							}))
						});

						await EndpointModel.update(existing.name, {
							data_points: dataPoints,
							enabled: shouldRatchetEnable ? true : existing.enabled,
							metadata: {
								...existing.metadata,
								...device.metadata,
								confidence: device.confidence,
								validated: device.validated,
								dataPointValidation: undefined
							},
							lastSeenAt: new Date()
						});

						this.logger?.infoSync('Database update complete', {
							component: LogComponents.discovery,
							traceId,
							deviceName: existing.name,
							updatedDataPoints: device.dataPoints?.length || 0,
							operation: 'DeviceEndpointModel.update'
						});

						if (shouldRatchetEnable) {
							this.logger?.infoSync(`Device "${existing.name}" auto-enabled by discovery rule`, {
								component: LogComponents.discovery,
								traceId,
								protocol: device.protocol
							});
						}

						const updatedDevice = await EndpointModel.getByName(existing.name);
						if (updatedDevice) {
							await ProtocolDevicesModel.syncFromEndpoint(updatedDevice);
							this.logger?.infoSync('Verified data persisted to database', {
								component: LogComponents.discovery,
								traceId,
								deviceName: existing.name,
								persistedDataPoints: updatedDevice.data_points?.length || 0,
								samplePersistedNodes: updatedDevice.data_points?.slice(0, 3).map(dp => ({
									nodeId: dp.nodeId,
									name: dp.name || dp.address
								}))
							});
						} else {
							this.logger?.errorSync(
								'Failed to verify database update - device not found',
								new Error('Device not found after update'),
								{ component: LogComponents.discovery, traceId, deviceName: existing.name }
							);
						}

						// existing.enabled is the pre-update value — shouldRatchetEnable means
						// we just flipped it to true in the write above, so check the
						// resulting state, not the stale one, or a freshly auto-enabled
						// device's adapter never gets told to actually start polling it.
						if (existing.enabled || shouldRatchetEnable) {
							this.emit('endpoint-enabled', {
								protocol: device.protocol,
								endpoint: {
									...existing,
									enabled: true,
									data_points: dataPoints,
									metadata: { ...existing.metadata, profile: device.metadata?.profile }
								},
								isBatchDiscovery: !!traceId,
								profileChanged: true
							});
						}

						saved++;
						savedDevices.push({
							name: existing.name,
							protocol: device.protocol,
							confidence: device.confidence || 'updated'
						});
						continue;

					} else {
						// This branch is reached precisely when discovery sees nothing
						// different about the endpoint — which means none of the update
						// paths above ran syncFromEndpoint. If the devices table is
						// nonetheless missing rows for it (e.g. cleared by a migration,
						// or never populated due to an earlier bug), no amount of
						// rediscovery would otherwise ever fix it, since "unchanged" is
						// exactly the case a static/simulated endpoint keeps hitting.
						if (existing.id !== undefined) {
							const existingDeviceRows = await ProtocolDevicesModel.getByEndpointId(existing.id);
							if (existingDeviceRows.length === 0) {
								await ProtocolDevicesModel.syncFromEndpoint(existing);
							}
						}

						if (shouldRatchetEnable) {
							await EndpointModel.update(existing.name, {
								enabled: true,
								lastSeenAt: new Date()
							});
							this.logger?.infoSync(`Device "${device.name}" auto-enabled by discovery rule`, {
								component: LogComponents.discovery,
								traceId,
								protocol: device.protocol
							});
							this.emit('endpoint-enabled', {
								protocol: device.protocol,
								endpoint: {
									...existing,
									enabled: true,
									data_points: dataPoints
								},
								isBatchDiscovery: !!traceId
							});
						} else {
							await EndpointModel.updateLastSeen(device.fingerprint);
						}

						skipped++;
						skippedDevices.push({
							name: device.name,
							protocol: device.protocol,
							reason: fingerprintChanged ? 'fingerprint_changed' : 'already_exists'
						});
						continue;
					}
				}

				if (updateOnly) {
					this.logger?.debugSync('Skipping new device creation (update-only mode)', {
						component: LogComponents.discovery,
						traceId,
						deviceName: device.name,
						protocol: device.protocol,
						endpointUrl: device.connection?.endpointUrl,
						reason: 'reconcile-creates-records'
					});
					skipped++;
					skippedDevices.push({ name: device.name, protocol: device.protocol, reason: 'update_only_mode' });
					continue;
				}

				if (blockedFingerprints.has(device.fingerprint)) {
					this.logger?.infoSync('Skipping blocked device', {
						component: LogComponents.discovery,
						traceId,
						deviceName: device.name,
						protocol: device.protocol,
						fingerprint: device.fingerprint,
					});
					skipped++;
					skippedDevices.push({ name: device.name, protocol: device.protocol, reason: 'blocked' });
					continue;
				}

				let endpointEnabled = autoEnableNew;
				const targetEndpoint = device.metadata?.connectionName
					? targetEndpointByName.get(device.metadata.connectionName)
					: targetEndpointByName.get(device.name);

				if (targetEndpoint?.enabled !== undefined) {
					endpointEnabled = Boolean(targetEndpoint.enabled);
				} else if (device.metadata?.connectionName && this.configManager) {
					const modbusConfig = this.configManager.getModbusConfig();
					const parentConn = modbusConfig.connections?.find(
						(c: any) => c.name === device.metadata?.connectionName
					);
					endpointEnabled = parentConn?.enabled ?? false;
				}

				const endpoint: Endpoint = {
					name: device.name,
					protocol: device.protocol as 'modbus' | 'can' | 'opcua' | 'mqtt',
					// Top-level column, not just nested in metadata below — this is what
					// addEndpoint()/EndpointModel.upsert() write to and what the
					// existingByFingerprint dedup check above reads. Without this, an
					// endpoint discovery creates here is invisible to fingerprint-based
					// dedup on any later pass (and to anything created via the manual
					// Add-source path, which only ever sets the top-level column).
					fingerprint: device.fingerprint,
					enabled: endpointEnabled,
					poll_interval: 5000,
					connection: device.connection,
					data_points: mergeDiscoveredPoints(device.protocol, [], device.dataPoints || []).points,
					lastSeenAt: new Date(),
					metadata: {
						...device.metadata,
						fingerprint: device.fingerprint,
						confidence: device.confidence,
						validated: device.validated,
						discoveredAt: device.discoveredAt,
						...(targetEndpoint?.id && { discoveryParentId: targetEndpoint.id }),
						...(device.validationData && {
							manufacturer: device.validationData.manufacturer,
							modelNumber: device.validationData.modelNumber,
							firmwareVersion: device.validationData.firmwareVersion,
							capabilities: device.validationData.capabilities,
							deviceInfo: device.validationData.deviceInfo,
							dataPointValidation: device.validationData.dataPointValidation
						})
					}
				};

				if (targetEndpoint?.id) {
					this.logger?.infoSync('Discovered device linked to parent', {
						component: LogComponents.discovery,
						traceId,
						deviceName: device.name,
						parentId: targetEndpoint.id,
						parentName: targetEndpoint.name,
						connectionName: device.metadata?.connectionName
					});
				} else {
					this.logger?.warnSync('Discovered device has no parent tracking - parent endpoint not found', {
						component: LogComponents.discovery,
						traceId,
						deviceName: device.name,
						protocol: device.protocol,
						connectionName: device.metadata?.connectionName,
						availableTargetEndpoints: Array.from(targetEndpointByName.entries()).map(([name, ep]: [string, any]) => ({
							name,
							id: ep?.id,
							protocol: ep?.protocol
						}))
					});
				}

				const createdEndpoint = await EndpointModel.create(endpoint);
				await ProtocolDevicesModel.syncFromEndpoint(createdEndpoint);
				saved++;
				savedDevices.push({
					name: device.name,
					protocol: device.protocol,
					confidence: device.confidence || 'unknown'
				});

				if (endpoint.enabled) {
					this.emit('endpoint-enabled', {
						protocol: device.protocol,
						endpoint: endpoint,
						isBatchDiscovery: !!traceId
					});
				}
			} catch (error) {
				if (error instanceof DuplicateEndpointConnectionError) {
					// A different endpoint already serves this exact physical connection
					// (the existingByEndpointUrl check above should normally catch this
					// first, but this is the backstop — no endpoint was created, so
					// there's nothing to roll back, just skip).
					this.logger?.infoSync(`Skipping "${device.name}" — connection already served by "${error.existing.name}"`, {
						component: LogComponents.discovery,
						traceId,
						protocol: device.protocol,
						existingEndpointName: error.existing.name,
						existingEndpointUuid: error.existing.uuid,
					});
					skipped++;
					skippedDevices.push({ name: device.name, protocol: device.protocol, reason: 'duplicate_connection' });
					continue;
				}
				this.logger?.errorSync(
					`Failed to save device "${device.name}"`,
          error as Error,
          { component: LogComponents.discovery, traceId }
				);
			}
		}

		this.logger?.debugSync(
			`Discovery complete: ${saved} new, ${skipped} existing`,
			{
				component: LogComponents.discovery,
				traceId,
				saved: savedDevices.length > 0 ? savedDevices : undefined,
				skipped: skippedDevices.length > 0 ? skippedDevices : undefined,
			}
		);

		let pruned = 0;
		let prunedDevices: Array<{ name: string; protocol: string }> | undefined;

		if (prune && prune.protocols.length > 0) {
			const candidateEndpoints = existingEndpoints.filter((e) =>
				e.id !== undefined &&
        e.enabled &&
        prune.protocols.includes(e.protocol)
			);

			const staleEndpoints: Endpoint[] = [];

			for (const endpoint of candidateEndpoints) {
				const matched = endpoint.id !== undefined && matchedEndpointIds.has(endpoint.id);
				const missCount = endpoint.metadata?.pruneMissCount ?? 0;

				if (matched) {
					if (missCount > 0 && !prune.dryRun) {
						await EndpointModel.update(endpoint.name, {
							metadata: { ...endpoint.metadata, pruneMissCount: 0 }
						});
					}
					continue;
				}

				const nextMissCount = missCount + 1;
				if (nextMissCount < PRUNE_MISS_THRESHOLD) {
					if (!prune.dryRun) {
						await EndpointModel.update(endpoint.name, {
							metadata: { ...endpoint.metadata, pruneMissCount: nextMissCount }
						});
					}
					this.logger?.debugSync(
						`Endpoint "${endpoint.name}" not seen this scan (${nextMissCount}/${PRUNE_MISS_THRESHOLD}) - deferring prune`,
						{ component: LogComponents.discovery, traceId, protocol: endpoint.protocol }
					);
					continue;
				}

				staleEndpoints.push(endpoint);
			}

			if (staleEndpoints.length > 0) {
				prunedDevices = staleEndpoints.map((e) => ({ name: e.name, protocol: e.protocol }));

				if (prune.dryRun) {
					this.logger?.infoSync(
						`Prune dry run: ${staleEndpoints.length} endpoint(s) would be disabled (not seen in this scan)`,
						{ component: LogComponents.discovery, traceId, protocols: prune.protocols, devices: prunedDevices }
					);
				} else {
					for (const endpoint of staleEndpoints) {
						try {
							await EndpointModel.update(endpoint.name, {
								enabled: false,
								metadata: { ...endpoint.metadata, pruneMissCount: 0 }
							});
							this.emit('endpoint-disabled', { protocol: endpoint.protocol, endpoint, reason: 'prune' });
						} catch (error) {
							this.logger?.errorSync(
								`Failed to prune endpoint "${endpoint.name}"`,
								error as Error,
								{ component: LogComponents.discovery, traceId }
							);
							continue;
						}
					}
					this.logger?.warnSync(
						`Pruned ${staleEndpoints.length} endpoint(s) not seen in this scan`,
						{ component: LogComponents.discovery, traceId, protocols: prune.protocols, devices: prunedDevices }
					);
				}
			}

			pruned = staleEndpoints.length;
		}

		await this.checkStale(traceId);

		return { saved, skipped, pruned, prunedDevices };
	}

	async checkStale(traceId: string, daysThreshold = 7): Promise<void> {
		try {
			const staleDevices = await EndpointModel.getStaleDevices(daysThreshold);
			if (staleDevices.length > 0) {
				this.logger?.warnSync(
					`Found ${staleDevices.length} stale devices (not seen in ${daysThreshold}+ days)`,
					{
						component: LogComponents.discovery,
						traceId,
						staleCount: staleDevices.length,
						devices: staleDevices.map(d => ({
							name: d.name,
							protocol: d.protocol,
							lastSeenAt: d.lastSeenAt,
							fingerprint: d.metadata?.fingerprint
						}))
					}
				);
			}
		} catch (error) {
			this.logger?.debugSync('Failed to check stale devices', {
				component: LogComponents.discovery,
				traceId,
				error: (error as Error).message
			});
		}
	}

	async appendDataPoints(
		device: DiscoveredDevice,
		traceId: string,
		cachedUuid?: string,
		autoEnable?: boolean,
	): Promise<{ uuid: string; existingPointCount: number } | undefined> {
		if (cachedUuid) {
			await EndpointModel.updateByUuid(cachedUuid, { data_points: device.dataPoints });
			return { uuid: cachedUuid, existingPointCount: 0 };
		}

		const existingEndpoints = await EndpointModel.getAll();
		const existingByFingerprint = existingEndpoints.find(s =>
			s.metadata?.fingerprint === device.fingerprint
		);
		const existingByConnection = device.protocol === 'opcua'
			? existingEndpoints.find(s =>
				s.protocol === 'opcua' &&
				s.connection?.endpointUrl === device.connection?.endpointUrl
			)
			: device.protocol === 'mqtt'
				? existingEndpoints.find(s =>
					s.protocol === 'mqtt' &&
					s.connection?.host === device.connection?.host &&
					(s.connection?.port ?? 1883) === (device.connection?.port ?? 1883)
				)
				: device.protocol === 'modbus'
					? existingEndpoints.find(s =>
						s.protocol === 'modbus' &&
						s.connection?.type === device.connection?.type &&
						(device.connection?.type === 'serial'
							? s.connection?.port === device.connection?.port &&
							  s.connection?.slaveId === device.connection?.slaveId
							: s.connection?.host === device.connection?.host &&
							  (s.connection?.port ?? 502) === (device.connection?.port ?? 502) &&
							  s.connection?.slaveId === device.connection?.slaveId
						)
					)
					: undefined;
		const existing = existingByFingerprint || existingByConnection;

		if (existing) {
			return { uuid: existing.uuid!, existingPointCount: existing.data_points?.length ?? 0 };
		}

		const ep = await EndpointModel.create({
			name: device.name,
			protocol: device.protocol,
			fingerprint: device.fingerprint,
			connection: device.connection,
			data_points: device.dataPoints,
			enabled: autoEnable ?? false,
			poll_interval: 5000,
			metadata: { ...device.metadata, fingerprint: device.fingerprint },
		} as Endpoint);

		this.logger?.infoSync('Incremental batch save: created endpoint', {
			component: LogComponents.discovery,
			traceId,
			deviceName: device.name,
			dataPointCount: device.dataPoints?.length,
			enabled: autoEnable ?? false,
		});

		return { uuid: ep.uuid!, existingPointCount: 0 };
	}
}
