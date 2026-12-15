import { classifyAsset, type AssetClassification } from './asset-classification.js';
import type { AssetTemplate } from './asset-templates.js';

export type AttributeValue = string | number | boolean | null;

/** Structural superset of the discovery contract in device-candidates.ts.
 * Adapters canonicalize addresses and explicitly declare semantic properties.
 * Parent/path are optional; flat sources are valid.
 */
export interface AssetDiscoveryObject {
	address: string;
	parentAddress?: string | null;
	name: string;
	browsePath?: readonly string[];
	isDeviceModel?: boolean;
	/** Only set when the adapter knows the resource is equipment. */
	assetType?: string;
	identifiers?: Readonly<Record<string, string>>;
}

export interface AssetDiscoveryPoint {
	address: string;
	parentAddress?: string | null;
	name: string;
	path?: readonly string[];
	signalName?: string;
	attributes?: Readonly<Record<string, AttributeValue>>;
	/** Slug-normalized point name (source.device.metric or source.metric). */
	normalizedName?: string;
	/** Catalog point key — the `point_uuid` from point identity, when resolved. */
	pointKey?: string;
	/** Optional existing persisted device/metric binding; never inferred. */
	binding?: { deviceUuid: string | null; metric: string; pointUuid?: string };
}

export interface AssetDiscoverySnapshot {
	objects: readonly AssetDiscoveryObject[];
	points: readonly AssetDiscoveryPoint[];
}

export interface AssetIdentificationContext {
	sourceUuid: string;
	/** Stable server-side scan identifier, not an asset identifier. */
	snapshotId: string;
	complete: boolean;
}

type RuleBase = { id: string; scopeAddress?: string };
export type AssetIdentificationRule = RuleBase & (
	| { type: 'identifier'; identifierPath: string }
	| { type: 'device-model' }
	| { type: 'hierarchy'; deviceDepth: number; scopeAddress: string }
	| { type: 'tag-pattern'; template: string }
	| { type: 'path-pattern'; /** Zero-based segment in adapter-provided path; preceding segments scope the group. */ assetSegment: number }
	| { type: 'attribute'; attribute: string }
	| { type: 'address-range'; attribute: string; ranges: readonly { id: string; name: string; start: number; end: number }[] }
	| { type: 'manual'; mappings: readonly { id: string; name: string; pointAddresses: readonly string[]; assetType?: string }[] }
);

export interface AssetCandidate {
	/** Deterministic within a source and rule, not a confirmed asset UUID. */
	candidateId: string;
	sourceUuid: string;
	ruleId: string;
	name: string;
	keys: { kind: string; value: string }[];
	pointAddresses: string[];
	reasons: string[];
	classification: AssetClassification;
	/** Explicit bindings only; caller must validate current configured points before saving. */
	bindings: { address: string; deviceUuid: string | null; metric: string; pointUuid?: string }[];
}

export interface AssetIdentificationResult {
	sourceUuid: string;
	snapshotId: string;
	complete: boolean;
	candidates: AssetCandidate[];
	unproposedPointAddresses: string[];
	conflicts: { candidateIds: string[]; reason: string }[];
	/** Includes proposed points even when candidates conflict. */
	coverage: { total: number; proposed: number; unproposed: number; percent: number };
}

export interface DiscoveryIndex {
	objects: Map<string, AssetDiscoveryObject>;
	points: Map<string, AssetDiscoveryPoint>;
	ancestors(address?: string | null): readonly string[];
}

export function indexAssetDiscovery(snapshot: AssetDiscoverySnapshot): DiscoveryIndex {
	const objects = new Map<string, AssetDiscoveryObject>();
	const points = new Map<string, AssetDiscoveryPoint>();
	for (const object of snapshot.objects) {
		if (!object.address.trim() || !object.name.trim() || objects.has(object.address)) throw new Error('Invalid or duplicate resource');
		objects.set(object.address, object);
	}
	for (const point of snapshot.points) {
		if (!point.address.trim() || !point.name.trim() || points.has(point.address) || objects.has(point.address)) throw new Error('Invalid or duplicate point');
		points.set(point.address, point);
	}
	const cache = new Map<string, readonly string[]>();
	function ancestors(address?: string | null): readonly string[] {
		if (address == null) return [];
		const cached = cache.get(address);
		if (cached) return cached;
		const path: string[] = [];
		const seen = new Set<string>();
		let cursor: string | null | undefined = address;
		while (cursor != null) {
			if (seen.has(cursor)) throw new Error('Resource hierarchy contains a cycle');
			seen.add(cursor);
			const object = objects.get(cursor);
			if (!object) throw new Error('Discovery snapshot contains a missing parent: ' + cursor);
			path.push(cursor);
			cursor = object.parentAddress;
		}
		cache.set(address, path);
		return path;
	}
	for (const object of objects.values()) ancestors(object.address);
	for (const point of points.values()) ancestors(point.parentAddress);
	return { objects, points, ancestors };
}

interface Group {
	key: string;
	name: string;
	points: { point: AssetDiscoveryPoint; signalName?: string }[];
	keys: { kind: string; value: string }[];
	reason: string;
	assetType?: string;
}

function parseTagTemplate(template: string): { prefix: string; separator: string; suffix: string } {
	// Accept both the old {device} placeholder and the asset-specific spelling.
	const match = /^(.*?)\{(?:asset|device)\}(.+?)\{point\}(.*?)$/.exec(template);
	if (!match || /[{}]/.test(match[1] + match[2] + match[3])) throw new Error('Tag template needs one asset, delimiter and point placeholder');
	return { prefix: match[1], separator: match[2], suffix: match[3] };
}

function ownAttribute(record: Readonly<Record<string, AttributeValue>> | undefined, key: string): AttributeValue | undefined {
	return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * Read-only grouping and classification. No UUID creation, database writes,
 * implicit merging across sources or assumptions about physical device identity.
 * The caller supplies a fresh adapter-normalized snapshot and validated rule.
 */
export function identifyAssets(
	context: AssetIdentificationContext,
	snapshot: AssetDiscoverySnapshot,
	rule: AssetIdentificationRule,
	templates?: readonly AssetTemplate[],
): AssetIdentificationResult {
	if (!context.sourceUuid.trim() || !context.snapshotId.trim() || !rule.id.trim()) throw new Error('Source, snapshot and stable rule IDs are required');
	const index = indexAssetDiscovery(snapshot);
	const scope = rule.scopeAddress;
	if (scope !== undefined && !index.objects.has(scope)) throw new Error('Unknown scope resource');
	const inScope = (point: AssetDiscoveryPoint) => scope === undefined || index.ancestors(point.parentAddress).includes(scope);
	const eligible = snapshot.points.filter(inScope);
	const groups = new Map<string, Group>();
	function group(parts: readonly unknown[], name: string, reason: string, extraKeys: Group['keys'] = [], assetType?: string): Group {
		const key = JSON.stringify(parts);
		let result = groups.get(key);
		if (!result) {
			result = { key, name, reason, points: [], keys: [{ kind: 'asset-group', value: JSON.stringify([rule.id, scope ?? null, key]) }, ...extraKeys], assetType };
			groups.set(key, result);
		}
		return result;
	}

	if (rule.type === 'identifier' || rule.type === 'device-model' || rule.type === 'hierarchy') {
		if (rule.type === 'identifier' && !rule.identifierPath.trim()) throw new Error('Identifier path is required');
		if (rule.type === 'hierarchy' && (!Number.isInteger(rule.deviceDepth) || rule.deviceDepth < 1)) throw new Error('Positive hierarchy depth required');
		const selected = new Map<string, Group>();
		for (const object of snapshot.objects) {
			const path = index.ancestors(object.address);
			if (scope !== undefined && !path.includes(scope)) continue;
			let identifier: string | undefined;
			if (rule.type === 'identifier') {
				identifier = object.identifiers && Object.hasOwn(object.identifiers, rule.identifierPath)
					? object.identifiers[rule.identifierPath]?.trim() : undefined;
				if (!identifier) continue;
			} else if (rule.type === 'device-model') {
				if (!object.isDeviceModel && !object.assetType?.trim()) continue;
			} else if (path[rule.deviceDepth] !== scope) continue;
			const keys: Group['keys'] = [{ kind: 'object-address', value: object.address }];
			if (identifier && rule.type === 'identifier') keys.push({ kind: 'external-identifier:' + rule.identifierPath, value: identifier });
			// Do not group duplicate external IDs together. Report them as conflicts.
			selected.set(object.address, group(['object', object.address], object.name, 'Matched ' + rule.type + ' rule', keys, object.assetType));
		}
		// Exclusive owner is the closest selected ancestor, including nested equipment.
		for (const point of eligible) {
			const owner = index.ancestors(point.parentAddress).find(address => selected.has(address));
			if (owner !== undefined) selected.get(owner)!.points.push({ point });
		}
	} else if (rule.type === 'manual') {
		const ids = new Set<string>();
		for (const mapping of rule.mappings) {
			if (!mapping.id.trim() || ids.has(mapping.id) || !mapping.name.trim() || !mapping.pointAddresses.length) throw new Error('Invalid or duplicate manual mapping');
			ids.add(mapping.id);
			const target = group(['manual', mapping.id], mapping.name, 'Explicit operator mapping', [], mapping.assetType);
			const seen = new Set<string>();
			for (const address of mapping.pointAddresses) {
				const point = index.points.get(address);
				if (!point || !inScope(point) || seen.has(address)) throw new Error('Manual mapping contains unknown, out-of-scope or duplicate point');
				seen.add(address);
				target.points.push({ point });
			}
		}
	} else if (rule.type === 'tag-pattern') {
		const { prefix, separator, suffix } = parseTagTemplate(rule.template);
		for (const point of eligible) {
			if (!point.name.startsWith(prefix) || !point.name.endsWith(suffix)) continue;
			const value = point.name.slice(prefix.length, suffix ? -suffix.length : undefined);
			const split = value.indexOf(separator);
			if (split <= 0 || split + separator.length >= value.length) continue;
			const name = value.slice(0, split).trim();
			const signalName = value.slice(split + separator.length).trim();
			if (!name || !signalName) continue;
			// Same tag prefix under different parents is not the same asset.
			group(['tag', point.parentAddress ?? null, name], name, 'Matched tag template').points.push({ point, signalName });
		}
	} else if (rule.type === 'path-pattern') {
		if (!Number.isInteger(rule.assetSegment) || rule.assetSegment < 0) throw new Error('Invalid asset path segment');
		for (const point of eligible) {
			const path = point.path;
			if (!path || path.length <= rule.assetSegment + 1 || path.some(segment => !segment.trim())) continue;
			const name = path[rule.assetSegment];
			group(['path', ...path.slice(0, rule.assetSegment + 1)], name, 'Matched path segment')
				.points.push({ point, signalName: path[path.length - 1] });
		}
	} else if (rule.type === 'attribute') {
		if (!rule.attribute.trim()) throw new Error('Attribute name required');
		for (const point of eligible) {
			const value = ownAttribute(point.attributes, rule.attribute);
			if ((typeof value !== 'string' || !value.trim()) && (typeof value !== 'number' || !Number.isFinite(value))) continue;
			group(['attribute', rule.attribute, point.parentAddress ?? null, value], String(value), 'Matched configured attribute').points.push({ point });
		}
	} else if (rule.type === 'address-range') {
		if (!rule.attribute.trim()) throw new Error('Numeric attribute name required');
		const ranges = [...rule.ranges].sort((a, b) => a.start - b.start);
		const ids = new Set<string>();
		for (let i = 0; i < ranges.length; i++) {
			const r = ranges[i];
			if (!r.id.trim() || ids.has(r.id) || !r.name.trim() || !Number.isSafeInteger(r.start) ||
				!Number.isSafeInteger(r.end) || r.start > r.end || (i > 0 && ranges[i - 1].end >= r.start)) throw new Error('Invalid or overlapping ranges');
			ids.add(r.id);
		}
		for (const point of eligible) {
			const value = ownAttribute(point.attributes, rule.attribute);
			if (typeof value !== 'number' || !Number.isSafeInteger(value)) continue;
			let lo = 0, hi = ranges.length - 1;
			while (lo <= hi) {
				const mid = (lo + hi) >>> 1;
				const range = ranges[mid];
				if (value < range.start) hi = mid - 1;
				else if (value > range.end) lo = mid + 1;
				else {
					// Adapter parent/scope must distinguish address spaces that reuse offsets.
					group(['range', point.parentAddress ?? null, range.id], range.name, 'Matched configured address range').points.push({ point });
					break;
				}
			}
		}
	} else {
		throw new Error('Unknown asset identification strategy');
	}
	const candidates: AssetCandidate[] = [];
	for (const g of groups.values()) {
		// Ignore empty containers, but retain them for duplicate identifier detection below.
		if (!g.points.length) continue;
		const pointList = [...g.points].sort((a, b) => a.point.address.localeCompare(b.point.address));
		candidates.push({
			candidateId: JSON.stringify([context.sourceUuid, rule.id, scope ?? null, g.key]),
			sourceUuid: context.sourceUuid, ruleId: rule.id, name: g.name,
			keys: g.keys, pointAddresses: pointList.map(item => item.point.address),
			reasons: [g.reason],
			classification: classifyAsset(pointList.map(({ point, signalName }) => ({ ...point, signalName: point.signalName ?? signalName })), g.assetType, templates),
			bindings: pointList.flatMap(({ point }) => point.binding ? [{ address: point.address, ...point.binding }] : []),
		});
	}
	candidates.sort((a, b) => a.candidateId.localeCompare(b.candidateId));
	const owners = new Map<string, Set<string>>();
	function addOwner(key: string, id: string) {
		const set = owners.get(key) ?? new Set<string>();
		set.add(id);
		owners.set(key, set);
	}
	const proposed = new Set<string>();
	for (const c of candidates) {
		for (const address of c.pointAddresses) {
			proposed.add(address);
			addOwner(JSON.stringify(['point', address]), c.candidateId);
		}
	}
	// Detect duplicate explicit IDs even on resources with zero discovered points.
	for (const g of groups.values()) {
		for (const key of g.keys.filter(k => k.kind.startsWith('external-identifier:'))) {
			addOwner(JSON.stringify(['identity', key.kind, key.value]), JSON.stringify([context.sourceUuid, rule.id, scope ?? null, g.key]));
		}
	}
	const conflicts = [...owners.entries()].filter(([, set]) => set.size > 1).map(([key, set]) => ({
		candidateIds: [...set].sort(),
		reason: JSON.parse(key)[0] === 'point' ? 'Point belongs to multiple candidates' : 'External identifier is shared by multiple resources',
	}));
	const unproposedPointAddresses = snapshot.points.filter(point => !proposed.has(point.address)).map(point => point.address);
	return {
		sourceUuid: context.sourceUuid, snapshotId: context.snapshotId, complete: context.complete,
		candidates, conflicts, unproposedPointAddresses,
		coverage: { total: snapshot.points.length, proposed: proposed.size, unproposed: unproposedPointAddresses.length,
			percent: snapshot.points.length ? 100 * proposed.size / snapshot.points.length : 0 },
	};
}
