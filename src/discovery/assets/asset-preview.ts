import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { EndpointModel } from '../../db/models/endpoint.model.js';
import { toDeviceUuid } from '../../db/models/device.model.js';
import { AssetModel } from '../../db/models/asset.model.js';
import { AssetMetricModel } from '../../db/models/asset-metric.model.js';
import { getDatabase, transact } from '../../db/sqlite.js';
import { getConfiguredPointRows } from '../../api/configured-points.js';
import { getAdapterManager } from '../../api/actions.js';
import { identifyAssets, type AssetDiscoverySnapshot, type AssetIdentificationRule } from './asset-identification.js';
import { suggestIdentificationStrategies } from './asset-strategy-suggestions.js';
import type { AssetTemplate } from './asset-templates.js';
import { buildNormalizedPointName } from '../../points/normalize-name.js';

const ruleSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('identifier'),
		identifierPath: z.string().trim().min(1).max(200),
	}).strict(),
	z.object({
		type: z.literal('device-model'),
	}).strict(),
	z.object({
		type: z.literal('hierarchy'),
		deviceDepth: z.number().int().min(1).max(100),
		scopeAddress: z.string().trim().min(1).max(2000),
	}).strict(),
	z.object({
		type: z.literal('tag-pattern'),
		template: z.string().trim().min(1).max(200).refine(value => {
			const match = /^(.*?)\{(?:asset|device)\}(.+?)\{point\}(.*?)$/.exec(value);
			return !!match && !/[{}]/.test(match[1] + match[2] + match[3]);
		}),
	}).strict(),
	z.object({
		type: z.literal('path-pattern'),
		assetSegment: z.number().int().min(0).max(100),
	}).strict(),
	z.object({
		type: z.literal('attribute'),
		attribute: z.string().trim().min(1).max(200),
	}).strict(),
	z.object({
		type: z.literal('address-range'),
		attribute: z.string().trim().min(1).max(200),
		ranges: z.array(z.object({
			id: z.string().trim().min(1).max(200),
			name: z.string().trim().min(1).max(200),
			start: z.number().int().safe(),
			end: z.number().int().safe(),
		}).strict()).min(1).max(100).refine(ranges =>
			new Set(ranges.map(r => r.id)).size === ranges.length &&
			ranges.every(r => r.start <= r.end)),
	}).strict(),
	z.object({
		type: z.literal('manual'),
		mappings: z.array(z.object({
			id: z.string().trim().min(1).max(200),
			name: z.string().trim().min(1).max(200),
			pointAddresses: z.array(z.string().min(1).max(20000)).min(1).max(10000),
		}).strict()).min(1).max(100).refine(mappings =>
			new Set(mappings.map(mapping => mapping.id)).size === mappings.length &&
			mappings.every(mapping => new Set(mapping.pointAddresses).size === mapping.pointAddresses.length)),
	}).strict(),
]);

export const assetPreviewRequestSchema = z.object({
	sourceUuid: z.string().trim().min(1).max(255),
	rule: ruleSchema.optional(),
	classify: z.boolean().default(true),
	pointNameFilter: z.string().trim().max(200).optional(),
}).strict();

export const assetConfirmRequestSchema = assetPreviewRequestSchema.extend({
	rule: ruleSchema,
	snapshotId: z.string().regex(/^[a-f0-9]{64}$/),
	candidateIds: z.array(z.string().min(1).max(40000)).min(1).max(100),
}).strict();

type PreviewRequest = z.infer<typeof assetPreviewRequestSchema>;
type ConfirmRequest = z.infer<typeof assetConfirmRequestSchema>;
const snapshotSecret = randomBytes(32);

function extractOpcuaPath(nodeId: string): string[] | undefined {
	const match = /;s=(.+)$/.exec(nodeId);
	if (!match) return undefined;
	const identifier = match[1];
	for (const sep of ['/', '.']) {
		const segments = identifier.split(sep);
		if (segments.length >= 2 && segments.every(s => s.length > 0)) return segments;
	}
	return undefined;
}

function snapshotHash(value: unknown): string {
	return createHmac('sha256', snapshotSecret).update(JSON.stringify(value)).digest('hex');
}

function conflict(message: string): Error {
	return Object.assign(new Error(message), { statusCode: 409 });
}

function sourceVersion(db: DatabaseSync, sourceUuid: string): string {
	const sources = db.prepare('SELECT id, uuid, name, protocol, connection, revision FROM endpoints WHERE uuid = ? LIMIT 2').all(sourceUuid);
	if (sources.length !== 1) throw conflict('Source is no longer available or its UUID is ambiguous');
	const source = sources[0];
	const endpointId = source?.id;
	if (typeof endpointId !== 'number') throw conflict('Source is no longer available');
	const data = {
		source,
		points: db.prepare('SELECT point_key, name, position, configuration FROM endpoint_data_points WHERE endpoint_id = ? ORDER BY position, id').all(endpointId),
		devices: db.prepare('SELECT uuid, identifier, protocol FROM devices WHERE endpoint_id = ? ORDER BY uuid').all(endpointId),
		assignments: db.prepare('SELECT address, device_uuid FROM device_resolution_points WHERE endpoint_id = ? ORDER BY address').all(endpointId),
		identities: db.prepare(`SELECT a.address_key, a.address_version, a.protocol, p.point_uuid, p.device_uuid
			FROM point_identity_address a LEFT JOIN point_identity p ON p.point_uuid = a.point_uuid
			WHERE a.endpoint_uuid = ? ORDER BY a.protocol, a.address_version, a.address_key`).all(sourceUuid),
	};
	return snapshotHash(data);
}

async function loadSnapshot(request: PreviewRequest) {
	const db = getDatabase();
	const matches = db.prepare('SELECT id FROM endpoints WHERE uuid = ? LIMIT 2').all(request.sourceUuid);
	if (!matches.length) throw Object.assign(new Error('Source not found'), { statusCode: 404 });
	if (matches.length !== 1) throw conflict('Source UUID is ambiguous');
	const endpoint = await EndpointModel.getByUuid(request.sourceUuid);
	if (!endpoint) throw Object.assign(new Error('Source not found'), { statusCode: 404 });
	const filter = request.pointNameFilter?.trim().toLowerCase() ?? '';
	if (filter && endpoint.protocol !== 'opcua') {
		throw Object.assign(new Error('Point-name filtering is currently available for OPC UA sources only'), { statusCode: 400 });
	}
	const selectedPoints = filter
		? (endpoint.data_points ?? []).filter(point =>
			point && typeof point === 'object' && typeof point.name === 'string' && point.name.toLowerCase().includes(filter))
		: endpoint.data_points;
	if ((selectedPoints?.length ?? 0) > 10000) {
		throw Object.assign(new Error('More than 10,000 points match; enter a more specific point-name filter'), { statusCode: 400 });
	}
	const selectedEndpoint = filter ? { ...endpoint, data_points: selectedPoints } : endpoint;
	const evidence = endpoint.protocol === 'opcua' ? getAdapterManager()?.getOpcuaNamespaceEvidence(endpoint) : undefined;
	const rows = getConfiguredPointRows(selectedEndpoint, db, evidence);
	if (rows.length > 10000) throw Object.assign(new Error('More than 10,000 points match; enter a more specific point-name filter'), { statusCode: 400 });
	const devices = db.prepare('SELECT uuid, identifier FROM devices WHERE endpoint_id = ? AND protocol = ?')
		.all(endpoint.id!, endpoint.protocol) as Array<{ uuid: string; identifier: string | null }>;
	const deviceIds = new Set(devices.map(device => device.uuid));
	const resolvedOwners = endpoint.protocol === 'opcua'
		? db.prepare('SELECT address, device_uuid FROM device_resolution_points WHERE endpoint_id = ?').all(endpoint.id!) as Array<{ address: string; device_uuid: string }>
		: [];
	const ownerByAddress = new Map(resolvedOwners.map(owner => [owner.address, owner.device_uuid]));
	const configuredByAddress = new Map<string, Array<{ name?: unknown; device_uuid?: unknown }>>();
	if (endpoint.protocol === 'opcua') {
		for (const point of endpoint.data_points ?? []) {
			if (!point || typeof point !== 'object' || typeof point.nodeId !== 'string') continue;
			const values = configuredByAddress.get(point.nodeId) ?? [];
			values.push(point);
			configuredByAddress.set(point.nodeId, values);
		}
	}
	const hasConfiguredDevice = (endpoint.data_points ?? []).some(point =>
		point && typeof point === 'object' && typeof point.device_uuid === 'string' && point.device_uuid.trim());
	// Pre-fetch normalized name mappings for this endpoint
	const nameMappingRows = db.prepare(
		'SELECT raw_name, device_key, normalized_name FROM point_name_mappings WHERE endpoint_name = ?',
	).all(endpoint.name) as Array<{ raw_name: string; device_key: string; normalized_name: string }>;
	const normalizedNameMap = new Map<string, string>();
	for (const mapping of nameMappingRows) {
		normalizedNameMap.set(`${mapping.device_key}\0${mapping.raw_name}`, mapping.normalized_name);
	}
	const deviceNameByUuid = new Map(devices.map(d => [d.uuid, d.identifier]));
	const bindingCounts = new Map<string, number>();
	const nameCounts = new Map<string, number>();
	const unknownOwnerNames = new Set<string>();
	const points: Array<{ address: string; name: string; normalizedName?: string; pointKey?: string; binding?: Binding; unresolvedReason?: string | null }> = rows.map((row, index) => {
		const address = JSON.stringify([index, row.protocolAddress]);
		const owners = new Set<string>();
		let metricVerified = false;
		if (row.deviceUuid && deviceIds.has(row.deviceUuid)) owners.add(row.deviceUuid);
		if (endpoint.protocol === 'opcua' && typeof row.protocolAddress === 'string') {
			const configured = configuredByAddress.get(row.protocolAddress);
			metricVerified = configured?.length === 1 && (configured[0].name || row.protocolAddress) === row.name;
			const owner = ownerByAddress.get(row.protocolAddress);
			if (owner && deviceIds.has(owner)) owners.add(owner);
			if (configured?.length === 1 && configured[0].name === row.name &&
				typeof configured[0].device_uuid === 'string' && configured[0].device_uuid.trim()) {
				const uuid = toDeviceUuid(configured[0].device_uuid);
				if (deviceIds.has(uuid)) owners.add(uuid);
			}
			if (configured?.length === 1 && !hasConfiguredDevice) {
				const defaults = devices.filter(device => device.identifier === null && device.uuid === endpoint.uuid);
				if (defaults.length === 1) owners.add(defaults[0].uuid);
			}
		}
		if (endpoint.protocol === 'modbus') {
			const configured = selectedEndpoint.data_points?.[index];
			metricVerified = !!configured && typeof configured.name === 'string' && configured.name === row.name;
			const slaveId = String(endpoint.connection.slaveId ?? 1);
			const matched = devices.filter(device => device.identifier === slaveId);
			if (matched.length === 1) owners.add(matched[0].uuid);
		}
		const deviceUuid = owners.size === 1 ? [...owners][0] : undefined;
		if (metricVerified && row.name.trim()) {
			nameCounts.set(row.name, (nameCounts.get(row.name) ?? 0) + 1);
			if (owners.size !== 1) unknownOwnerNames.add(row.name);
			for (const owner of owners) {
				const key = JSON.stringify([owner, row.name]);
				bindingCounts.set(key, (bindingCounts.get(key) ?? 0) + 1);
			}
		}
		const verifiedMetric = row.canonicalStatus === 'resolved' && metricVerified && row.name.trim() &&
			(endpoint.protocol === 'opcua' || endpoint.protocol === 'modbus');
		const binding: Binding | undefined = verifiedMetric && deviceUuid
			? { deviceUuid, metric: row.name }
			: verifiedMetric && owners.size === 0 && row.identityStatus === 'resolved' && row.pointUuid
				? { deviceUuid: null, metric: row.name, pointUuid: row.pointUuid } : undefined;
		const unresolvedReason = binding ? undefined
			: row.canonicalReason ?? (owners.size > 1 ? 'Conflicting device associations' : undefined)
				?? (row.deviceUuid && !deviceIds.has(row.deviceUuid) ? 'Device does not belong to this source' : undefined)
				?? row.identityReason
				?? (!metricVerified && (endpoint.protocol === 'opcua' || endpoint.protocol === 'modbus')
					? 'Configured metric name is unavailable or ambiguous'
					: deviceUuid ? 'Metric binding requires verification for this protocol' : 'Device association unavailable');
		// Resolve normalized name: prefer persisted mapping, fall back to algorithmic normalization
		const deviceKey = deviceUuid ?? endpoint.uuid;
		const lookupKey = `${deviceKey}\0${row.name}`;
		const normalizedName = normalizedNameMap.get(lookupKey)
			?? (buildNormalizedPointName(endpoint.name, deviceUuid ? (deviceNameByUuid.get(deviceUuid) ?? undefined) : undefined, row.name) || undefined);
		const pointKey = row.pointUuid || undefined;
		const path = endpoint.protocol === 'opcua' && typeof row.protocolAddress === 'string'
			? extractOpcuaPath(row.protocolAddress) : undefined;
		return { address, name: row.name, path, normalizedName, pointKey, binding, unresolvedReason };
	});
	const pointUuidCounts = new Map<string, number>();
	for (const row of rows) if (row.pointUuid) {
		pointUuidCounts.set(row.pointUuid, (pointUuidCounts.get(row.pointUuid) ?? 0) + 1);
	}
	for (const [index, point] of points.entries()) {
		if (point.binding && !point.binding.pointUuid &&
			((bindingCounts.get(JSON.stringify([point.binding.deviceUuid, point.binding.metric])) ?? 0) > 1 ||
				((nameCounts.get(point.name) ?? 0) > 1 && unknownOwnerNames.has(point.name)))) {
			const row = rows[index];
			if (row.identityStatus === 'resolved' && row.pointUuid && pointUuidCounts.get(row.pointUuid) === 1) {
				point.binding.pointUuid = row.pointUuid;
			} else {
				point.binding = undefined;
				point.unresolvedReason = 'Multiple configured points share the same device and metric; a unique point identity is required';
			}
		}
		if (point.binding?.pointUuid && pointUuidCounts.get(point.binding.pointUuid) !== 1) {
			point.binding = undefined;
			point.unresolvedReason = 'Multiple configured points share the same point identity';
		}
	}
	const objects: AssetDiscoverySnapshot['objects'][number][] = devices.map(device => ({
		address: device.uuid,
		parentAddress: null,
		name: device.identifier ?? device.uuid,
		identifiers: device.identifier ? { identifier: device.identifier } : undefined,
	}));
	for (const point of points) {
		if (point.binding?.deviceUuid) {
			(point as { parentAddress?: string | null }).parentAddress = point.binding.deviceUuid;
		}
	}
	const snapshot: AssetDiscoverySnapshot = { objects, points };
	const version = sourceVersion(db, request.sourceUuid);
	const snapshotId = snapshotHash({
		source: { uuid: endpoint.uuid, name: endpoint.name, protocol: endpoint.protocol, connection: endpoint.connection, points: endpoint.data_points },
		rows, version, classify: request.classify, pointNameFilter: filter,
	});
	const details = rows.map((row, index) => ({
		address: points[index].address,
		name: row.name,
		normalizedName: points[index].normalizedName,
		pointKey: points[index].pointKey,
		protocolAddress: row.protocolAddress,
		binding: points[index].binding,
		unresolvedReason: points[index].unresolvedReason,
	}));
	return { snapshot, snapshotId, details, version };
}

function asRule(rule: NonNullable<PreviewRequest['rule']>): AssetIdentificationRule {
	return { ...rule, id: createHash('sha256').update(JSON.stringify(rule)).digest('hex') };
}

type Binding = { deviceUuid: string | null; metric: string; pointUuid?: string };

function bindingPair(binding: Binding): string {
	return JSON.stringify([binding.deviceUuid, binding.metric]);
}

function existingBindingOwners(db: DatabaseSync) {
	const points = new Map<string, string>();
	const pointPairs = new Map<string, string>();
	const pointRows = db.prepare('SELECT p.point_uuid, p.device_uuid, p.metric, a.name FROM asset_point_bindings p LEFT JOIN assets a ON a.id = p.asset_id')
		.all() as Array<{ point_uuid: string; device_uuid: string | null; metric: string; name: string | null }>;
	for (const row of pointRows) {
		const owner = row.name ?? 'an unavailable asset';
		points.set(row.point_uuid, owner);
		pointPairs.set(bindingPair({ deviceUuid: row.device_uuid, metric: row.metric }), owner);
	}
	return { points, pointPairs };
}

function bindingOwner(binding: Binding, owners: ReturnType<typeof existingBindingOwners>): string | undefined {
	if (binding.pointUuid) return owners.points.get(binding.pointUuid);
	const pair = bindingPair(binding);
	return owners.pointPairs.get(pair);
}

export async function previewAssets(request: PreviewRequest) {
	const { snapshot, snapshotId, details, version } = await loadSnapshot(request);
	if (request.rule?.type === 'manual') {
		const addresses = new Set(snapshot.points.map(point => point.address));
		if (request.rule.mappings.some(mapping => mapping.pointAddresses.some(address => !addresses.has(address)))) {
			throw conflict('Configured points changed; load points again');
		}
	}
	const context = { sourceUuid: request.sourceUuid, snapshotId, complete: false };
	const suggestions = suggestIdentificationStrategies(context, snapshot, { maxRules: 8 });
	let templates: AssetTemplate[] | undefined;
	if (!request.classify) {
		templates = [];
	} else {
		try {
			const { AssetTemplateModel } = await import('../../db/models/asset-template.model.js');
			templates = AssetTemplateModel.getAll().filter(t => t.enabled).map(t => ({
				id: t.template_id,
				assetType: t.asset_type,
				required: t.signals.required,
				optional: t.signals.optional,
			}));
		} catch {
			templates = undefined;
		}
	}
	const rawAutoRule = !request.rule && suggestions.length ? suggestions[0].rule : undefined;
	const autoRule = rawAutoRule ? (() => {
		const { id: _, scopeAddress: _s, ...rest } = rawAutoRule;
		return rest as NonNullable<PreviewRequest['rule']>;
	})() : undefined;
	const effectiveRule = request.rule ? asRule(request.rule) : autoRule ? asRule(autoRule) : undefined;
	const result = effectiveRule
		? identifyAssets(context, snapshot, effectiveRule, templates)
		: undefined;
	const db = getDatabase();
	const existingNames = new Set(AssetModel.getAll().map(asset => asset.name.trim().toLowerCase()));
	const owners = existingBindingOwners(db);
	const candidates = (result?.candidates ?? []).map(candidate => {
		const conflicts = result?.conflicts.filter(item => item.candidateIds.includes(candidate.candidateId)).map(item => item.reason) ?? [];
		if (existingNames.has(candidate.name.trim().toLowerCase())) conflicts.push('An asset with this name already exists');
		if (!candidate.bindings.length) conflicts.push('No verified point or metric bindings');
		for (const binding of candidate.bindings) {
			const match = bindingOwner(binding, owners);
			if (match) conflicts.push(`Metric is already bound to asset "${match}"`);
		}
		return { ...candidate, conflicts: [...new Set(conflicts)] };
	});
	const bindingOwnerCounts = new Map<string, number>();
	const nameOwners = new Map<string, number>();
	for (const candidate of candidates) {
		const name = candidate.name.trim().toLowerCase();
		nameOwners.set(name, (nameOwners.get(name) ?? 0) + 1);
		for (const binding of candidate.bindings) {
			const key = binding.pointUuid
				? JSON.stringify(['point', binding.pointUuid])
				: JSON.stringify(['pair', bindingPair(binding)]);
			bindingOwnerCounts.set(key, (bindingOwnerCounts.get(key) ?? 0) + 1);
		}
	}
	for (const candidate of candidates) {
		if ((nameOwners.get(candidate.name.trim().toLowerCase()) ?? 0) > 1) {
			candidate.conflicts.push('Multiple candidates have the same asset name');
		}
		if (candidate.bindings.some(binding => {
			const key = binding.pointUuid
				? JSON.stringify(['point', binding.pointUuid])
				: JSON.stringify(['pair', bindingPair(binding)]);
			return (bindingOwnerCounts.get(key) ?? 0) > 1;
		})) {
			candidate.conflicts.push('A device and metric binding occurs more than once in this preview');
		}
	}
	return {
		snapshotId, sourceVersion: version, points: details,
		autoRule: autoRule as Record<string, unknown> | undefined,
		suggestions: suggestions.map(item => ({
			type: item.rule.type,
			template: item.rule.type === 'tag-pattern' ? (item.rule as Extract<typeof item.rule, { type: 'tag-pattern' }>).template : undefined,
			assetSegment: item.rule.type === 'path-pattern' ? (item.rule as Extract<typeof item.rule, { type: 'path-pattern' }>).assetSegment : undefined,
			candidateCount: item.candidateCount, coveragePercent: item.coveragePercent,
			examples: item.examples.slice(0, 4).map(e => e.name),
		})),
		candidates,
		unproposedPointAddresses: result?.unproposedPointAddresses ?? details.map(point => point.address),
	};
}

export async function confirmAssets(request: ConfirmRequest) {
	const preview = await previewAssets(request);
	if (preview.snapshotId !== request.snapshotId) throw conflict('Source or point configuration changed; preview again');
	const selected = new Set(request.candidateIds);
	if (selected.size !== request.candidateIds.length) throw conflict('Duplicate candidate selection');
	const candidates = preview.candidates.filter(candidate => selected.has(candidate.candidateId));
	if (candidates.length !== selected.size) throw conflict('Selected candidates are no longer available');
	if (candidates.some(candidate => candidate.conflicts.length)) throw conflict('Resolve candidate conflicts before confirming');
	return transact(getDatabase(), () => {
		const db = getDatabase();
		if (sourceVersion(db, request.sourceUuid) !== preview.sourceVersion) throw conflict('Source or point configuration changed; preview again');
		const names = new Set<string>();
		const used = new Set<string>();
		const existingNames = new Set(AssetModel.getAll().map(asset => asset.name.trim().toLowerCase()));
		const owners = existingBindingOwners(db);
		for (const candidate of candidates) {
			const name = candidate.name.trim().toLowerCase();
			if (names.has(name) || existingNames.has(name)) throw conflict('An asset with this name already exists');
			names.add(name);
			for (const binding of candidate.bindings) {
				if (!binding.pointUuid) continue;
				const key = JSON.stringify(['point', binding.pointUuid]);
				if (used.has(key) || bindingOwner(binding, owners)) {
					throw conflict('A metric is already bound to an asset');
				}
				used.add(key);
			}
		}
		const endpointRow = db.prepare('SELECT name FROM endpoints WHERE uuid = ?').get(request.sourceUuid) as { name: string } | undefined;
		const findProvisionalId = db.prepare(
			`SELECT provisional_point_id FROM point_name_mappings WHERE endpoint_name = ? AND device_key = ? AND normalized_name = ? LIMIT 1`,
		);
		return candidates.map(candidate => {
			const asset = AssetModel.create({
				name: candidate.name, asset_type: candidate.classification.assetType ?? null,
				criticality: 'medium', manufacturer: null, model: null, rated_life_hours: null,
				rated_cycles: null, install_date: null, last_service_date: null, location: null,
			});
			for (const binding of candidate.bindings) {
				if (!binding.pointUuid) continue;
				let provisionalPointId: string | null = null;
				if (endpointRow) {
					const pRow = findProvisionalId.get(endpointRow.name, binding.deviceUuid ?? '', binding.metric) as { provisional_point_id: string } | undefined;
					provisionalPointId = pRow?.provisional_point_id ?? null;
				}
				AssetMetricModel.createPoint({
					asset_id: asset.id!, point_uuid: binding.pointUuid, device_uuid: binding.deviceUuid,
					endpoint_uuid: request.sourceUuid, metric: binding.metric,
					provisional_point_id: provisionalPointId,
				});
			}
			return asset;
		});
	}, 'IMMEDIATE');
}
