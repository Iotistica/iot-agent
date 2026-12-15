import { DEFAULT_ASSET_TEMPLATES, normalizeSignal, type AssetTemplate, type AssetSignal } from './asset-templates.js';

export interface ClassifiablePoint {
	/** Canonical source-scoped address, not a display name. */
	address: string;
	name: string;
	/** Optional adapter/rule-provided measurement name, e.g. Pressure. */
	signalName?: string;
}

export interface AssetTypeMatch {
	templateId: string;
	assetType: string;
	matchedRequired: string[];
	matchedOptional: string[];
}

export interface AssetClassification {
	status: 'unknown' | 'suggested' | 'ambiguous' | 'declared';
	assetType?: string;
	matches: AssetTypeMatch[];
	reasons: string[];
}

/**
 * Classify an already grouped candidate. Never creates a group or a UUID.
 * An adapter/operator-declared asset type takes precedence over templates.
 * A point can satisfy at most one required signal (bipartite matching).
 */
export function classifyAsset(
	points: readonly ClassifiablePoint[],
	declaredType?: string,
	templates: readonly AssetTemplate[] = DEFAULT_ASSET_TEMPLATES,
): AssetClassification {
	if (declaredType?.trim()) {
		return { status: 'declared', assetType: declaredType.trim(), matches: [], reasons: ['Explicit type supplied by adapter or operator'] };
	}
	const byAlias = new Map<string, Set<string>>();
	for (const point of points) {
		for (const alias of new Set([normalizeSignal(point.name), normalizeSignal(point.signalName ?? '')].filter(Boolean))) {
			const addresses = byAlias.get(alias) ?? new Set<string>();
			addresses.add(point.address);
			byAlias.set(alias, addresses);
		}
	}
	function options(signal: AssetSignal): string[] {
		return [...new Set(signal.aliases.flatMap(alias => [...(byAlias.get(normalizeSignal(alias)) ?? [])]))].sort();
	}
	const matches: AssetTypeMatch[] = [];
	const ids = new Set<string>();
	for (const template of templates) {
		if (!template.id.trim() || ids.has(template.id) || !template.assetType.trim() || !template.required.length) {
			throw new Error('Invalid or duplicate asset template');
		}
		ids.add(template.id);
		const signals = [...template.required, ...(template.optional ?? [])];
		if (new Set(signals.map(signal => signal.name)).size !== signals.length ||
			signals.some(signal => !signal.name.trim() || !signal.aliases.length || signal.aliases.some(alias => !normalizeSignal(alias)))) {
			throw new Error('Invalid or duplicate template signal');
		}
		const choices = template.required.map(options);
		const owners = new Map<string, number>();
		const assign = (index: number, visited: Set<string>): boolean => {
			for (const address of choices[index]) {
				if (visited.has(address)) continue;
				visited.add(address);
				const owner = owners.get(address);
				if (owner === undefined || assign(owner, visited)) {
					owners.set(address, index);
					return true;
				}
			}
			return false;
		};
		const matched = choices.every((_, i) => assign(i, new Set()));
		if (!matched) continue;
		matches.push({
			templateId: template.id,
			assetType: template.assetType,
			matchedRequired: template.required.map(signal => signal.name),
			matchedOptional: (template.optional ?? []).filter(signal =>
				options(signal).some(address => !owners.has(address))).map(signal => signal.name),
		});
	}
	const types = [...new Set(matches.map(match => match.assetType))];
	if (!types.length) return { status: 'unknown', matches, reasons: ['No complete equipment signature matched'] };
	if (types.length > 1) return { status: 'ambiguous', matches, reasons: ['Multiple equipment types match; operator review required'] };
	return { status: 'suggested', assetType: types[0], matches, reasons: ['Required template signals matched; type is not proof of identity'] };
}
