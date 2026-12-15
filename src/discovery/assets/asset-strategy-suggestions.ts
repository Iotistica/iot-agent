import {
	identifyAssets, indexAssetDiscovery,
	type AssetDiscoverySnapshot, type AssetIdentificationContext,
	type AssetIdentificationRule, type AssetIdentificationResult,
} from './asset-identification.js';

export interface AssetStrategySuggestion {
	rule: AssetIdentificationRule;
	evidence: 'declared' | 'structural' | 'heuristic';
	candidateCount: number;
	proposedPointCount: number;
	unproposedPointCount: number;
	coveragePercent: number;
	conflictCount: number;
	multiPointCandidateCount: number;
	examples: { name: string; pointCount: number; suggestedType?: string }[];
	reasons: string[];
}

export interface AssetSuggestionOptions {
	/** Explicitly configured semantic point attributes; do not guess from arbitrary metadata. */
	attributeNames?: readonly string[];
	/** Optional scope for all suggestions. */
	scopeAddress?: string;
	/** Bounds computation across large discovery snapshots. */
	maxRules?: number;
	maxHierarchyScopes?: number;
	maxPathSegments?: number;
	exampleLimit?: number;
}

type Proposal = { rule: AssetIdentificationRule; evidence: AssetStrategySuggestion['evidence']; reason: string };

function integerOption(value: number | undefined, fallback: number, max: number): number {
	if (value === undefined) return fallback;
	if (!Number.isInteger(value) || value < 1 || value > max) throw new Error('Invalid suggestion limit');
	return value;
}

/**
 * Offers alternative identification rules, not cumulative assignments.
 * Even declared evidence requires confirmation. Coverage is not confidence.
 * No manual or address-range rules are invented; those need domain knowledge.
 */
export function suggestIdentificationStrategies(
	context: AssetIdentificationContext,
	snapshot: AssetDiscoverySnapshot,
	options: AssetSuggestionOptions = {},
): AssetStrategySuggestion[] {
	if (!context.sourceUuid.trim() || !context.snapshotId.trim()) throw new Error('Source and snapshot IDs are required');
	const limit = integerOption(options.maxRules, 24, 100);
	const scopeLimit = integerOption(options.maxHierarchyScopes, 6, 50);
	const pathLimit = integerOption(options.maxPathSegments, 4, 12);
	const exampleLimit = integerOption(options.exampleLimit, 3, 20);
	const index = indexAssetDiscovery(snapshot);
	const scope = options.scopeAddress;
	if (scope !== undefined && !index.objects.has(scope)) throw new Error('Unknown suggestion scope');
	const within = (address?: string | null) => scope === undefined || index.ancestors(address).includes(scope);
	const objects = snapshot.objects.filter(o => within(o.address));
	const points = snapshot.points.filter(p => within(p.parentAddress));
	const proposals: Proposal[] = [];
	const ids = new Set<string>();
	function add(rule: AssetIdentificationRule, evidence: Proposal['evidence'], reason: string): void {
		if (proposals.length >= limit || ids.has(rule.id)) return;
		ids.add(rule.id);
		proposals.push({ rule, evidence, reason });
	}
	function id(type: string, ...parts: unknown[]): string {
		return JSON.stringify(['suggested', type, scope ?? null, ...parts]);
	}
	if (objects.some(o => o.isDeviceModel || o.assetType?.trim())) {
		add({ id: id('device-model'), type: 'device-model', scopeAddress: scope }, 'declared', 'Adapter recognized equipment resources');
	}
	const identifierCounts = new Map<string, number>();
	for (const object of objects) {
		for (const [property, value] of Object.entries(object.identifiers ?? {})) {
			if (property.trim() && value.trim()) identifierCounts.set(property, (identifierCounts.get(property) ?? 0) + 1);
		}
	}
	for (const [property] of [...identifierCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
		add({ id: id('identifier', property), type: 'identifier', identifierPath: property, scopeAddress: scope }, 'declared', 'Adapter supplied identifier property: ' + property);
	}
	for (const attribute of [...new Set(options.attributeNames ?? [])].sort()) {
		if (!attribute.trim() || !points.some(p => p.attributes && Object.hasOwn(p.attributes, attribute))) continue;
		add({ id: id('attribute', attribute), type: 'attribute', attribute, scopeAddress: scope }, 'structural', 'Configured grouping attribute: ' + attribute);
	}
	// Count child branches carrying points without rescanning every subtree.
	const branches = new Map<string, Set<string>>();
	for (const point of points) {
		const path = index.ancestors(point.parentAddress);
		for (let i = 1; i < path.length; i++) {
			const parent = path[i];
			if (!within(parent)) continue;
			const children = branches.get(parent) ?? new Set<string>();
			children.add(path[i - 1]);
			branches.set(parent, children);
		}
	}
	const scopes = [...branches].filter(([, children]) => children.size >= 2)
		.sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0])).slice(0, scopeLimit);
	for (const [address] of scopes) {
		add({ id: id('hierarchy', address), type: 'hierarchy', scopeAddress: address, deviceDepth: 1 }, 'structural', 'Resource has multiple populated child branches');
	}
	// Evaluate simple separator patterns; only propose recurring multi-point groups.
	for (const separator of ['_', '.', '-', '/', ':']) {
		if (points.some(p => p.name.indexOf(separator) > 0)) {
			add({ id: id('tag-pattern', separator), type: 'tag-pattern', template: '{asset}' + separator + '{point}', scopeAddress: scope }, 'heuristic', 'Repeated tag prefixes may represent equipment');
		}
	}
	for (let segment = 0; segment < pathLimit; segment++) {
		if (!points.some(p => (p.path?.length ?? 0) > segment + 1)) continue;
		add({ id: id('path-pattern', segment), type: 'path-pattern', assetSegment: segment, scopeAddress: scope }, 'heuristic', 'A path segment may represent an equipment boundary');
	}
	function summarize(proposal: Proposal, result: AssetIdentificationResult): AssetStrategySuggestion | undefined {
		const multi = result.candidates.filter(c => c.pointAddresses.length > 1).length;
		if (!result.candidates.length) return undefined;
		// Suppress trivial guesses; declared identifiers can identify even one-point assets.
		if (proposal.evidence === 'heuristic' && multi < 2) return undefined;
		return {
			rule: proposal.rule, evidence: proposal.evidence,
			candidateCount: result.candidates.length,
			proposedPointCount: result.coverage.proposed,
			unproposedPointCount: result.coverage.unproposed,
			coveragePercent: result.coverage.percent,
			conflictCount: result.conflicts.length,
			multiPointCandidateCount: multi,
			examples: result.candidates.slice(0, exampleLimit).map(c => ({
				name: c.name, pointCount: c.pointAddresses.length, suggestedType: c.classification.assetType,
			})),
			reasons: [proposal.reason, 'Grouping suggestion only; review asset boundaries before confirmation',
				...(!context.complete ? ['Discovery is incomplete; results may omit assets or points'] : [])],
		};
	}
	const suggestions: AssetStrategySuggestion[] = [];
	for (const proposal of proposals) {
		// Templates are not needed during strategy search. Classify only on explicit preview.
		const result = identifyAssets(context, snapshot, proposal.rule, []);
		const suggestion = summarize(proposal, result);
		if (suggestion) suggestions.push(suggestion);
	}
	const rank = { declared: 0, structural: 1, heuristic: 2 };
	return suggestions.sort((a, b) =>
		Number(a.conflictCount > 0) - Number(b.conflictCount > 0) ||
		rank[a.evidence] - rank[b.evidence] ||
		b.multiPointCandidateCount - a.multiPointCandidateCount ||
		b.coveragePercent - a.coveragePercent ||
		a.rule.id.localeCompare(b.rule.id));
}
