import type {
	DriftType,
	LegacyDeviceBaselineState,
	Logger,
	PersistedBaselineState,
	PersistedDeviceDriftState,
	SchemaDriftEvent,
	SchemaDriftStore,
} from './types.js';
export interface DriftRule {
	enabled: boolean;
	priority: number;
	fieldPattern?: string;
	devicePattern?: string;
	endpointPattern?: string;
	suppressDriftTypes?: DriftType[];
	alertOnDriftTypes?: DriftType[];
	severityOverrides?: Partial<Record<DriftType, DriftSeverity>>;
	consecutiveMissingThreshold?: number;
	alertCooldownMs?: number;
	pinAsBaseline?: boolean;
	allowedTypes?: string[];
	adaptivePromotionBatches?: number;
	adaptivePromotionMinElapsedMs?: number;
	adaptiveRetireBatches?: number;
}

const _globCache = new Map<string, RegExp>();
function matchGlob(pattern: string, value: string): boolean {
	let re = _globCache.get(pattern);
	if (!re) {
		const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
		const globbed = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
		re = new RegExp(`^${globbed}$`, 'i');
		if (_globCache.size > 500) _globCache.clear();
		_globCache.set(pattern, re);
	}
	return re.test(value);
}

function resolveRules(rules: DriftRule[], fieldName: string, endpointName: string): DriftRule[] {
	const matched: DriftRule[] = [];
	for (const rule of rules) {
		if (!rule.enabled) continue;
		if (rule.fieldPattern && !matchGlob(rule.fieldPattern, fieldName)) continue;
		if (rule.endpointPattern && !matchGlob(rule.endpointPattern, endpointName)) continue;
		matched.push(rule);
	}
	matched.sort((a, b) => b.priority - a.priority);
	return matched;
}

type ValueType = "number" | "string" | "boolean" | "object" | "array" | "null";
type DriftSeverity = "warning" | "critical";

/**
 * Per-field type observation counts used to determine dominant expected types.
 * Tracks counts per ValueType plus a total, preventing unlimited type widening:
 * a type is "expected" only when its ratio to total exceeds minTypeDominanceRatio.
 */
type TypeFrequency = {
	counts: Map<ValueType, number>;
	total: number;
};

type DriftDetectorOptions = {
	enabled: boolean;
	warmupBatches: number;
	minFieldPresenceRatio: number;
	consecutiveMissingThreshold: number;
	alertCooldownMs: number;
	adaptivePromotionBatches: number;
	/**
	 * Minimum ratio of batches-present vs batches-since-first-seen before
	 * promotion. DEPRECATED — no longer consulted by the promotion check
	 * (see adaptivePromotionMinElapsedMs). Kept in the type/defaults so
	 * already-saved configs that set it don't fail validation; the admin UI
	 * no longer exposes a control for it.
	 *
	 * Why: this ratio divides by `totalBatches`, which increments once per
	 * observation *for the whole device*, not per occurrence of this one
	 * field — on a subscription-pushed source (e.g. OPC-UA, where every
	 * unrelated node's value change is its own observation) totalBatches can
	 * run into the thousands within seconds, while a field that only
	 * reports on real change (a setpoint, a COV-only point) might
	 * legitimately appear every few minutes. The ratio craters, the field
	 * never promotes, and it re-logs as "new-field" forever — confirmed
	 * 2026-10-06: an OPC-UA VAV's zone_setpoint logged ~19k times in 90s of
	 * otherwise-idle steady state. See adaptivePromotionMinElapsedMs.
	 */
	adaptivePromotionRatio: number;
	/**
	 * Minimum wall-clock time a new-field candidate must have been tracked
	 * before it can promote into the baseline, alongside
	 * adaptivePromotionBatches (minimum occurrence count) — both must hold.
	 * Replaces adaptivePromotionRatio: time-since-first-seen is independent
	 * of how many unrelated batches an endpoint happens to emit in between,
	 * so an infrequently-but-reliably-reporting field (a setpoint, a
	 * COV-only point) can still promote, while a field that appeared once in
	 * a burst and vanished still can't (it won't yet have accumulated real
	 * elapsed time).
	 */
	adaptivePromotionMinElapsedMs: number;
	adaptiveRetireBatches: number;
	/**
	 * Wall-clock equivalent of adaptiveRetireBatches, used only for evicting
	 * stale *new-field candidates* (not yet in the baseline) — see
	 * evictStaleNewFieldCandidates(). Batch-count eviction has the same
	 * subscription-source mismatch as adaptivePromotionRatio: on a bursty
	 * source, adaptiveRetireBatches can elapse in seconds, evicting (and
	 * thus resetting the promotion progress of) a candidate that's actually
	 * reporting fine every few minutes — it would be perpetually evicted
	 * between appearances and never accumulate enough occurrences to
	 * promote. Baseline-field missing-streak retirement still uses
	 * adaptiveRetireBatches unchanged (a different, narrower mechanism not
	 * affected by this issue).
	 */
	adaptiveRetireMs: number;
	maxTrackedFields: number;
	maxTraversalDepth: number;
	maxFieldsPerBatch: number;
	/** Maximum candidates per side when searching for rename pairs. */
	maxRenameCandidates: number;
	/** Skip Levenshtein for field names longer than this. */
	maxRenameFieldLength: number;
	/**
	 * A ValueType must appear in at least this fraction of observations to be
	 * considered "expected". Prevents one bad payload from permanently widening
	 * the accepted type set.
	 */
	minTypeDominanceRatio: number;
	/** Maximum array length used in log fields to prevent oversized log payloads. */
	logSampleSize: number;
	/**
	 * Run the full schema check only every Nth batch after the baseline is established.
	 * 1 = every batch (default). Higher values reduce CPU at high-frequency endpoints.
	 * The warmup phase always processes every batch regardless of this setting.
	 */
	checkIntervalBatches: number;
	/**
	 * Which drift types raise an alert through the caller's incident/alert
	 * pipeline (driftAlertHandler), in addition to always being logged and
	 * persisted regardless of this setting. Defaults to the two severities
	 * that indicate real breakage rather than growth — new-field and
	 * rename-candidate are opt-in since a device gaining fields over time is
	 * often expected, not actionable.
	 */
	alertOnDriftTypes: DriftType[];
	/**
	 * Fraction of the baseline simultaneously missing that marks an
	 * observation as a bulk schema change (an intentional mass rename/
	 * migration) rather than N individual field-level drifts — see the
	 * bulk-change guard in detectDriftForDevice().
	 */
	bulkChangeRatio: number;
	/**
	 * Absolute floor on missing field count before the bulk-change guard can
	 * trigger, so a tiny baseline (e.g. 2-3 fields) doesn't trip the ratio
	 * check on what's actually just ordinary single-field drift.
	 */
	bulkChangeMinFields: number;
};

type ExtractedSchema = {
	fields: Set<string>;
	typesByField: Map<string, Set<ValueType>>;
};

type TypeDrift = {
	field: string;
	dominantExpectedType: ValueType;
	observedTypes: ValueType[];
};

type DriftState = {
	totalBatches: number;
	warmupSeen: number;
	baseline: Set<string> | undefined;
	baselineTypeFreq: Map<string, TypeFrequency>;
	warmupFieldCounts: Map<string, number>;
	warmupTypeFreq: Map<string, TypeFrequency>;
	missingStreakByField: Map<string, number>;
	newFieldCounts: Map<string, number>;
	newFieldFirstSeen: Map<string, number>;
	newFieldTypeFreq: Map<string, TypeFrequency>;
	newFieldLastSeen: Map<string, number>;
	tombstones: Map<string, number>;
	lastAlertAtBySignature: Map<string, number>;
};

const DEFAULT_OPTIONS: DriftDetectorOptions = {
	enabled: true,
	warmupBatches: 20,
	minFieldPresenceRatio: 0.5,
	consecutiveMissingThreshold: 10,
	alertCooldownMs: 30 * 60 * 1000,
	adaptivePromotionBatches: 50,
	adaptivePromotionRatio: 0.6,
	adaptivePromotionMinElapsedMs: 10 * 60 * 1000,
	adaptiveRetireBatches: 250,
	adaptiveRetireMs: 24 * 60 * 60 * 1000,
	maxTrackedFields: 1000,
	maxTraversalDepth: 5,
	maxFieldsPerBatch: 500,
	maxRenameCandidates: 20,
	maxRenameFieldLength: 64,
	minTypeDominanceRatio: 0.15,
	logSampleSize: 10,
	checkIntervalBatches: 1,
	alertOnDriftTypes: ['missing-field', 'type-drift'],
	bulkChangeRatio: 0.5,
	bulkChangeMinFields: 5,
};

const RESERVED_GENERIC_KEYS = new Set<string>([
	"timestamp",
	"ts",
	"time",
	"devicename",
	"deviceid",
	"device_id",
	"device_uuid",
	"deviceuuid",
	"quality",
	"unit",
	"status",
	"state",
	"msgid",
	"device",
	"protocol",
]);


function toFieldName(input: unknown): string | undefined {
	if (typeof input !== "string") {
		return undefined;
	}

	const trimmed = input.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeFieldName(value: string): string {
	return value
		.trim()
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.replace(/[\s-]+/g, "_")
		.replace(/_+/g, "_")
		.replace(/[^a-zA-Z0-9_.:]/g, "")
		.toLowerCase();
}

// collapseRedundantSuffix now lives in ../device-identity (shared with the
// anomaly subsystem's device-id handling and re-exported here so existing
// imports of it from this module keep working) — defense in depth against a
// self-referential trailing suffix, e.g. "ahu_1_ahu1" -> "ahu_1". See that
// module for the full rationale.
export { collapseRedundantSuffix, normalizeDeviceId } from "./device-identity";

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return undefined;
	}

	return value as Record<string, unknown>;
}

function valueTypeOf(value: unknown): ValueType {
	if (value === null) {
		return "null";
	}

	if (Array.isArray(value)) {
		return "array";
	}

	if (typeof value === "number") {
		return "number";
	}

	if (typeof value === "string") {
		return "string";
	}

	if (typeof value === "boolean") {
		return "boolean";
	}

	return "object";
}

function isTelemetryPrimitive(value: unknown): boolean {
	return typeof value === "number" || typeof value === "boolean";
}

/**
 * Returns the Levenshtein edit distance between a and b, or undefined when the
 * length difference alone exceeds a reasonable rename threshold (fast path).
 * Uses a flat Int16Array instead of nested arrays to reduce GC pressure.
 */
function levenshteinDistance(
	a: string,
	b: string,
	maxFieldLength: number,
): number | undefined {
	if (Math.abs(a.length - b.length) > Math.ceil(maxFieldLength * 0.5)) {
		return undefined;
	}

	if (a === b) {
		return 0;
	}

	if (a.length === 0) {
		return b.length;
	}

	if (b.length === 0) {
		return a.length;
	}

	const rows = a.length + 1;
	const cols = b.length + 1;
	const dp = new Int16Array(rows * cols);

	for (let i = 0; i < rows; i++) {
		dp[i * cols] = i;
	}

	for (let j = 0; j < cols; j++) {
		dp[j] = j;
	}

	for (let i = 1; i < rows; i++) {
		for (let j = 1; j < cols; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			dp[i * cols + j] = Math.min(
				dp[(i - 1) * cols + j] + 1,
				dp[i * cols + (j - 1)] + 1,
				dp[(i - 1) * cols + (j - 1)] + cost,
			);
		}
	}

	return dp[(rows - 1) * cols + (cols - 1)];
}

function stringSimilarity(
	a: string,
	b: string,
	maxFieldLength: number,
): number | undefined {
	const maxLen = Math.max(a.length, b.length);
	if (maxLen === 0) {
		return 1;
	}

	const dist = levenshteinDistance(a, b, maxFieldLength);
	if (dist === undefined) {
		return undefined;
	}

	return 1 - dist / maxLen;
}

function sampleArray<T>(arr: T[], maxSize: number): T[] {
	return arr.length <= maxSize ? arr : arr.slice(0, maxSize);
}

/**
 * Emitted for whichever drift types are in options.alertOnDriftTypes (default:
 * missing-field and type-drift only — a device slowly growing new fields as it
 * warms up isn't actionable the way a field vanishing or changing shape is,
 * but that default is user-configurable, not fixed). Deliberately
 * protocol/anomaly-agnostic: the caller (PublishManager) maps this into
 * whatever alert-pipeline shape it needs, so this file doesn't need to know
 * about incidents, fingerprints, or the anomaly system at all.
 */
export interface DriftAlertEvent {
	endpointName: string;
	driftType: DriftType;
	severity: DriftSeverity;
	/** Present for new-field/missing-field/type-drift; absent for rename-candidate. */
	fieldName?: string;
	expectedType?: string;
	observedTypes?: string[];
	renameCandidateFrom?: string;
	renameCandidateTo?: string;
	renameSimilarity?: number;
}

export class SchemaDriftDetector {
	private readonly options: DriftDetectorOptions;
	private readonly endpointName: string;
	private readonly logger?: Logger;
	private readonly store: SchemaDriftStore;

	private totalWindows = 0;
	private state: DriftState;
	private driftAlertHandler?: (event: DriftAlertEvent) => void;
	private rules: DriftRule[] = [];

	constructor(
		endpointName: string,
		logger: Logger | undefined,
		options: Partial<DriftDetectorOptions> | undefined,
		store: SchemaDriftStore,
	) {
		this.endpointName = endpointName;
		this.logger = logger;
		this.options = { ...DEFAULT_OPTIONS, ...(options || {}) };
		this.store = store;
		this.state = this.createState();
		this.restorePersistedBaseline();
	}

	setRules(rules: DriftRule[]): void {
		this.rules = rules;
	}

	private resolveFieldRules(fieldName: string): DriftRule[] {
		return resolveRules(this.rules, fieldName, this.endpointName);
	}

	private createState(): DriftState {
		return {
			totalBatches: 0,
			warmupSeen: 0,
			baseline: undefined,
			baselineTypeFreq: new Map(),
			warmupFieldCounts: new Map(),
			warmupTypeFreq: new Map(),
			missingStreakByField: new Map(),
			newFieldCounts: new Map(),
			newFieldFirstSeen: new Map(),
			newFieldTypeFreq: new Map(),
			newFieldLastSeen: new Map(),
			tombstones: new Map(),
			lastAlertAtBySignature: new Map(),
		};
	}

	private restorePersistedBaseline(): void {
		const raw = this.store.loadBaseline(this.endpointName);
		if (!raw) {
			return;
		}

		// Three legacy shapes to handle:
		// 1. Current flat format: baselineFields directly on the object
		// 2. Device-era format: { devices: Record<string, PersistedDeviceDriftState> }
		// 3. Very old flat format: same fields as current but loaded via old code path
		const asAny = raw as unknown as Record<string, unknown>;

		if (Array.isArray(asAny.baselineFields)) {
			this.hydrateState(raw as unknown as PersistedDeviceDriftState);
			return;
		}

		const legacy = asAny as unknown as LegacyDeviceBaselineState;
		if (legacy.devices && typeof legacy.devices === 'object') {
			const deviceStates = Object.values(legacy.devices);
			if (deviceStates.length === 0) return;
			const merged = this.mergeDeviceStates(deviceStates);
			this.hydrateState(merged);
			return;
		}
	}

	private hydrateState(ds: PersistedDeviceDriftState): void {
		this.state.baseline = new Set(ds.baselineFields);
		this.state.totalBatches = ds.totalBatches;
		this.state.warmupSeen = ds.warmupSeen;

		for (const [field, freq] of Object.entries(ds.baselineTypeFreq)) {
			this.state.baselineTypeFreq.set(field, {
				counts: this.toValueTypeCountMap(freq.counts),
				total: freq.total,
			});
		}

		for (const [field, streak] of Object.entries(ds.missingStreakByField)) {
			this.state.missingStreakByField.set(field, streak);
		}

		for (const [field, batch] of Object.entries(ds.tombstones ?? {})) {
			this.state.tombstones.set(field, batch);
		}

		for (const [field, count] of Object.entries(ds.newFieldCounts ?? {})) {
			this.state.newFieldCounts.set(field, count);
		}

		for (const [field, firstSeen] of Object.entries(ds.newFieldFirstSeen ?? {})) {
			this.state.newFieldFirstSeen.set(field, firstSeen);
		}

		for (const [field, freq] of Object.entries(ds.newFieldTypeFreq ?? {})) {
			this.state.newFieldTypeFreq.set(field, {
				counts: this.toValueTypeCountMap(freq.counts),
				total: freq.total,
			});
		}

		const lastSeenPersisted = ds.newFieldLastSeen ?? {};
		for (const field of this.state.newFieldCounts.keys()) {
			this.state.newFieldLastSeen.set(field, lastSeenPersisted[field] ?? this.state.newFieldFirstSeen.get(field) ?? 0);
		}
	}

	private mergeDeviceStates(devices: PersistedDeviceDriftState[]): PersistedDeviceDriftState {
		const baselineFields = new Set<string>();
		const baselineTypeFreq: Record<string, { counts: Record<string, number>; total: number }> = {};
		const missingStreakByField: Record<string, number> = {};
		let totalBatches = 0;
		let warmupSeen = 0;
		const tombstones: Record<string, number> = {};
		const newFieldCounts: Record<string, number> = {};
		const newFieldFirstSeen: Record<string, number> = {};
		const newFieldTypeFreq: Record<string, { counts: Record<string, number>; total: number }> = {};
		const newFieldLastSeen: Record<string, number> = {};

		for (const ds of devices) {
			for (const f of ds.baselineFields) baselineFields.add(f);
			totalBatches = Math.max(totalBatches, ds.totalBatches);
			warmupSeen = Math.max(warmupSeen, ds.warmupSeen);

			for (const [field, freq] of Object.entries(ds.baselineTypeFreq)) {
				if (!baselineTypeFreq[field]) {
					baselineTypeFreq[field] = { counts: { ...freq.counts }, total: freq.total };
				} else {
					for (const [type, count] of Object.entries(freq.counts)) {
						baselineTypeFreq[field].counts[type] = (baselineTypeFreq[field].counts[type] ?? 0) + count;
					}
					baselineTypeFreq[field].total += freq.total;
				}
			}

			for (const [field, streak] of Object.entries(ds.missingStreakByField)) {
				missingStreakByField[field] = Math.min(missingStreakByField[field] ?? Infinity, streak);
			}

			for (const [field, batch] of Object.entries(ds.tombstones ?? {})) {
				tombstones[field] = Math.max(tombstones[field] ?? 0, batch);
			}

			for (const [field, count] of Object.entries(ds.newFieldCounts ?? {})) {
				newFieldCounts[field] = Math.max(newFieldCounts[field] ?? 0, count);
			}
			for (const [field, ts] of Object.entries(ds.newFieldFirstSeen ?? {})) {
				newFieldFirstSeen[field] = Math.min(newFieldFirstSeen[field] ?? Infinity, ts);
			}
			for (const [field, ts] of Object.entries(ds.newFieldLastSeen ?? {})) {
				newFieldLastSeen[field] = Math.max(newFieldLastSeen[field] ?? 0, ts);
			}
			for (const [field, freq] of Object.entries(ds.newFieldTypeFreq ?? {})) {
				if (!newFieldTypeFreq[field]) {
					newFieldTypeFreq[field] = { counts: { ...freq.counts }, total: freq.total };
				} else {
					for (const [type, count] of Object.entries(freq.counts)) {
						newFieldTypeFreq[field].counts[type] = (newFieldTypeFreq[field].counts[type] ?? 0) + count;
					}
					newFieldTypeFreq[field].total += freq.total;
				}
			}
		}

		// Clean up Infinity placeholders from Math.min
		for (const [field, streak] of Object.entries(missingStreakByField)) {
			if (streak === Infinity) missingStreakByField[field] = 0;
		}
		for (const [field, ts] of Object.entries(newFieldFirstSeen)) {
			if (ts === Infinity) newFieldFirstSeen[field] = 0;
		}

		return {
			baselineFields: Array.from(baselineFields),
			baselineTypeFreq,
			missingStreakByField,
			totalBatches,
			warmupSeen,
			tombstones,
			newFieldCounts,
			newFieldFirstSeen,
			newFieldTypeFreq,
			newFieldLastSeen,
		};
	}

	private persistBaselineState(): void {
		if (!this.state.baseline) {
			return;
		}

		const persisted: PersistedBaselineState = {
			endpointName: this.endpointName,
			baselineFields: Array.from(this.state.baseline),
			baselineTypeFreq: this.serializeTypeFrequencies(this.state.baselineTypeFreq),
			missingStreakByField: Object.fromEntries(this.state.missingStreakByField),
			totalBatches: this.state.totalBatches,
			warmupSeen: this.state.warmupSeen,
			tombstones: Object.fromEntries(this.state.tombstones),
			newFieldCounts: Object.fromEntries(this.state.newFieldCounts),
			newFieldFirstSeen: Object.fromEntries(this.state.newFieldFirstSeen),
			newFieldTypeFreq: this.serializeTypeFrequencies(this.state.newFieldTypeFreq),
			newFieldLastSeen: Object.fromEntries(this.state.newFieldLastSeen),
		};

		try {
			this.store.saveBaseline(persisted);
		} catch (error) {
			this.logger?.error(
				`Failed to persist schema baseline for endpoint '${this.endpointName}'`,
				{ endpointName: this.endpointName, error },
			);
		}
	}

	private persistDriftEvent(event: SchemaDriftEvent): void {
		try {
			this.store.saveDrift(event);
		} catch (error) {
			this.logger?.error(
				`Failed to persist schema drift event for endpoint '${this.endpointName}'`,
				{ endpointName: this.endpointName, error },
			);
		}
	}

	private serializeTypeFrequencies(
		freqMap: Map<string, TypeFrequency>,
	): PersistedDeviceDriftState['baselineTypeFreq'] {
		const result: PersistedDeviceDriftState['baselineTypeFreq'] = {};
		for (const [field, freq] of freqMap.entries()) {
			result[field] = {
				counts: Object.fromEntries(freq.counts),
				total: freq.total,
			};
		}

		return result;
	}

	/** Wire (or clear, by passing undefined) the callback invoked for critical drift only. */
	setDriftAlertHandler(handler?: (event: DriftAlertEvent) => void): void {
		this.driftAlertHandler = handler;
	}

	clearBaselines(): void {
		this.state = this.createState();
		this.logger?.info(`Cleared in-memory schema-drift state for endpoint '${this.endpointName}'`);
	}

	/**
	 * Seeds (or extends) a device's baseline directly from its configured
	 * field list — e.g. an OPC-UA device's dataPoints — instead of requiring
	 * enough observed presence to promote through warmup/adaptive promotion.
	 *
	 * This exists because presence-based promotion assumes something reports
	 * on every cycle (true for polled protocols, false for COV/subscription
	 * ones). A field that's legitimately configured but rarely changes value
	 * — an intermittent fault valve, a manual alarm bit nobody has toggled
	 * since the last restart — can accumulate little or no observed presence
	 * indefinitely under COV, even though it's a perfectly real, known field.
	 * The device's own config is ground truth for "does this field exist,"
	 * independent of how often its value happens to change.
	 *
	 * Additive and idempotent: merges into whatever baseline/warmup state
	 * already exists rather than replacing it, and re-declaring the same
	 * fields (e.g. on every reconnect) is a cheap no-op after the first call.
	 * A field observed later that ISN'T in any declared list still goes
	 * through the normal presence-based promotion path — this only
	 * pre-establishes known-legitimate fields, it doesn't disable drift
	 * detection for genuinely new ones.
	 */
	declareSchema(fields: string[]): void {
		if (!this.options.enabled || fields.length === 0) {
			return;
		}

		if (!this.state.baseline) {
			this.state.baseline = new Set<string>();
		}

		let declaredCount = 0;
		let resetAnyMissingStreak = false;
		for (const rawField of fields) {
			const normalized = normalizeFieldName(rawField);
			if (!normalized) {
				continue;
			}
			const key = `reading:${normalized}`;

			if (!this.state.baseline.has(key)) {
				this.state.baseline.add(key);
				declaredCount++;
			}

			if (this.state.missingStreakByField.delete(key)) {
				resetAnyMissingStreak = true;
			}

			this.state.newFieldCounts.delete(key);
			this.state.newFieldFirstSeen.delete(key);
			this.state.newFieldLastSeen.delete(key);
			this.state.newFieldTypeFreq.delete(key);
			this.state.tombstones.delete(key);
		}

		if (declaredCount === 0 && !resetAnyMissingStreak) {
			return;
		}

		if (declaredCount > 0) {
			this.logger?.info(`Declared ${declaredCount} configured field(s) for endpoint '${this.endpointName}'`, {
				endpointName: this.endpointName,
				declaredCount,
				totalBaselineFields: this.state.baseline.size,
			});
		}

		this.persistBaselineState();
	}

	private toValueTypeCountMap(counts: Record<string, number>): Map<ValueType, number> {
		const result = new Map<ValueType, number>();
		for (const [type, count] of Object.entries(counts)) {
			if (
				type === 'number' ||
				type === 'string' ||
				type === 'boolean' ||
				type === 'object' ||
				type === 'array' ||
				type === 'null'
			) {
				result.set(type, count);
			}
		}

		return result;
	}

	private logSubject(): string {
		return `endpoint '${this.endpointName}'`;
	}

	observe(messages: unknown[]): void {
		if (!this.options.enabled || messages.length === 0) {
			return;
		}

		const schema = this.extractSchema(messages);
		if (schema.fields.size === 0) {
			return;
		}

		this.totalWindows += 1;
		this.state.totalBatches += 1;

		if (!this.state.baseline) {
			this.learnBaseline(schema);
			return;
		}

		const interval = Math.max(1, this.options.checkIntervalBatches);
		if (interval > 1 && this.state.totalBatches % interval !== 0) {
			return;
		}

		this.detectDrift(schema);
	}

	private learnBaseline(schema: ExtractedSchema): void {
		this.state.warmupSeen += 1;

		for (const field of schema.fields) {
			this.incrementCount(this.state.warmupFieldCounts, field);
			this.recordTypeFrequency(
				this.state.warmupTypeFreq,
				field,
				schema.typesByField.get(field) ?? new Set<ValueType>(),
			);
		}

		if (this.state.warmupSeen < this.options.warmupBatches) {
			return;
		}

		const requiredPresence = Math.max(
			1,
			Math.ceil(
				this.options.warmupBatches * this.options.minFieldPresenceRatio,
			),
		);
		const baseline = new Set<string>();

		for (const [field, count] of this.state.warmupFieldCounts.entries()) {
			if (count < requiredPresence) {
				continue;
			}

			if (baseline.size >= this.options.maxTrackedFields) {
				break;
			}

			baseline.add(field);
			const freq = this.state.warmupTypeFreq.get(field);
			if (freq) {
				this.state.baselineTypeFreq.set(field, {
					counts: new Map(freq.counts),
					total: freq.total,
				});
			}
		}

		this.state.baseline = baseline;
		this.logger?.info(
			`Schema baseline learned for ${this.logSubject()}`,
			{
				endpointName: this.endpointName,
				warmupBatches: this.state.warmupSeen,
				baselineFieldCount: baseline.size,
				sampleBaselineFields: sampleArray(
					Array.from(baseline),
					this.options.logSampleSize,
				),
			},
		);

		this.persistBaselineState();
	}

	private detectDrift(schema: ExtractedSchema): void {
		const baseline = this.state.baseline;
		if (!baseline) {
			return;
		}

		this.evictStaleNewFieldCandidates();

		const newFields: string[] = [];
		const missingFields: string[] = [];
		const typeDrifts: TypeDrift[] = [];
		let typeJustLearned = false;

		for (const field of schema.fields) {
			if (!baseline.has(field)) {
				this.handleNewField(field, schema, newFields);
				continue;
			}

			this.state.missingStreakByField.set(field, 0);
			if (this.checkTypeDrift(field, schema, typeDrifts)) {
				typeJustLearned = true;
			}
		}

		for (const expected of baseline) {
			if (schema.fields.has(expected)) {
				continue;
			}

			this.handleMissingField(expected, missingFields);
		}

		if (typeJustLearned) {
			this.persistBaselineState();
		}

		if (
			newFields.length === 0 &&
			missingFields.length === 0 &&
			typeDrifts.length === 0
		) {
			return;
		}

		const missingRatio = baseline.size > 0 ? missingFields.length / baseline.size : 0;
		const isBulkChange =
			missingFields.length >= this.options.bulkChangeMinFields &&
			missingRatio >= this.options.bulkChangeRatio;

		if (isBulkChange) {
			this.logger?.warn(
				`Bulk schema change detected for ${this.logSubject()} — baseline auto-updated, no incidents raised`,
				{
					endpointName: this.endpointName,
					previousBaselineFieldCount: baseline.size,
					observedFieldCount: schema.fields.size,
					missingFieldCount: missingFields.length,
					newFieldCount: newFields.length,
				},
			);

			this.state.baseline = new Set(schema.fields);
			this.state.missingStreakByField.clear();
			this.state.newFieldCounts.clear();
			this.state.newFieldFirstSeen.clear();
			this.state.newFieldTypeFreq.clear();
			this.state.newFieldLastSeen.clear();
			this.state.tombstones.clear();
			this.persistBaselineState();
			return;
		}

		if (newFields.length > 0) {
			this.persistBaselineState();
		}

		const reportableNew = this.filterByCooldown(newFields, "new");
		const reportableMissing = this.filterByCooldown(missingFields, "missing");
		const reportableTypeDrifts = typeDrifts.filter((d) =>
			this.isPastCooldown(`type:${d.field}`),
		);
		for (const d of reportableTypeDrifts) {
			this.touchCooldown(`type:${d.field}`);
		}

		if (
			reportableNew.length === 0 &&
			reportableMissing.length === 0 &&
			reportableTypeDrifts.length === 0
		) {
			return;
		}

		const severity: DriftSeverity =
			reportableMissing.length > 0 || reportableTypeDrifts.length > 0
				? "critical"
				: "warning";

		const renameCandidate = this.detectRenameCandidate(
			reportableMissing,
			reportableNew,
		);
		const s = this.options.logSampleSize;

		this.logger?.warn(
			`Schema drift detected for ${this.logSubject()}`,
			{
				endpointName: this.endpointName,
				severity,
				baselineFieldCount: baseline.size,
				observedFieldCount: schema.fields.size,
				batchesSeen: this.state.totalBatches,
				additiveFieldCount: reportableNew.length,
				sampleAdditiveFields: sampleArray(reportableNew, s),
				breakingFieldCount: reportableMissing.length,
				sampleBreakingFields: sampleArray(reportableMissing, s),
				typeDriftCount: reportableTypeDrifts.length,
				sampleTypeDrifts: sampleArray(reportableTypeDrifts, s),
				renameCandidate,
			},
		);

		const isSuppressed = (type: DriftType, rules: DriftRule[]) =>
			rules.length > 0 && rules[0].suppressDriftTypes?.includes(type);

		const shouldAlert = (type: DriftType, rules: DriftRule[]) => {
			if (rules.length === 0) return false;
			const alertTypes = rules[0].alertOnDriftTypes;
			return alertTypes ? alertTypes.includes(type) : false;
		};

		const resolveSeverity = (type: DriftType, fallback: DriftSeverity, rules: DriftRule[]): DriftSeverity => {
			if (rules.length > 0) {
				const override = rules[0].severityOverrides?.[type];
				if (override) return override;
			}
			return fallback;
		};

		for (const field of reportableNew) {
			const rules = this.resolveFieldRules(field);
			const severity = resolveSeverity('new-field', 'warning', rules);
			this.persistDriftEvent({
				endpointName: this.endpointName,
				driftType: 'new-field',
				fieldName: field,
				severity,
			});
			if (isSuppressed('new-field', rules)) continue;
			if (shouldAlert('new-field', rules)) {
				this.driftAlertHandler?.({
					endpointName: this.endpointName,
					driftType: 'new-field',
					severity,
					fieldName: field,
				});
			}
		}

		for (const field of reportableMissing) {
			const rules = this.resolveFieldRules(field);
			const severity = resolveSeverity('missing-field', 'critical', rules);
			this.persistDriftEvent({
				endpointName: this.endpointName,
				driftType: 'missing-field',
				fieldName: field,
				severity,
			});
			if (isSuppressed('missing-field', rules)) continue;
			if (shouldAlert('missing-field', rules)) {
				this.driftAlertHandler?.({
					endpointName: this.endpointName,
					driftType: 'missing-field',
					severity,
					fieldName: field,
				});
			}
		}

		for (const drift of reportableTypeDrifts) {
			const rules = this.resolveFieldRules(drift.field);
			const severity = resolveSeverity('type-drift', 'critical', rules);
			this.persistDriftEvent({
				endpointName: this.endpointName,
				driftType: 'type-drift',
				fieldName: drift.field,
				severity,
				expectedType: drift.dominantExpectedType,
				observedTypes: drift.observedTypes,
			});
			if (isSuppressed('type-drift', rules)) continue;
			if (shouldAlert('type-drift', rules)) {
				this.driftAlertHandler?.({
					endpointName: this.endpointName,
					driftType: 'type-drift',
					severity,
					fieldName: drift.field,
					expectedType: drift.dominantExpectedType,
					observedTypes: drift.observedTypes,
				});
			}
		}

		if (renameCandidate) {
			const rules = this.resolveFieldRules(renameCandidate.from);
			const severity = resolveSeverity('rename-candidate', 'warning', rules);
			this.persistDriftEvent({
				endpointName: this.endpointName,
				driftType: 'rename-candidate',
				severity,
				renameCandidateFrom: renameCandidate.from,
				renameCandidateTo: renameCandidate.to,
				renameSimilarity: renameCandidate.similarity,
			});
			if (!isSuppressed('rename-candidate', rules) && shouldAlert('rename-candidate', rules)) {
				this.driftAlertHandler?.({
					endpointName: this.endpointName,
					driftType: 'rename-candidate',
					severity,
					renameCandidateFrom: renameCandidate.from,
					renameCandidateTo: renameCandidate.to,
					renameSimilarity: renameCandidate.similarity,
				});
			}
		}
	}

	private evictStaleNewFieldCandidates(): void {
		const now = Date.now();
		const staleFields: string[] = [];
		for (const [field, lastSeen] of this.state.newFieldLastSeen) {
			if (now - lastSeen > this.options.adaptiveRetireMs) {
				staleFields.push(field);
			}
		}

		if (staleFields.length === 0) {
			return;
		}

		for (const field of staleFields) {
			this.state.newFieldCounts.delete(field);
			this.state.newFieldFirstSeen.delete(field);
			this.state.newFieldTypeFreq.delete(field);
			this.state.newFieldLastSeen.delete(field);
		}

		this.logger?.debug(
			`Evicted ${staleFields.length} stale new-field candidate(s) for ${this.logSubject()}`,
			{
				endpointName: this.endpointName,
				evictedCount: staleFields.length,
				sampleEvicted: sampleArray(staleFields, this.options.logSampleSize),
			},
		);

		this.persistBaselineState();
	}

	private handleNewField(
		field: string,
		schema: ExtractedSchema,
		newFields: string[],
	): void {
		if (!this.canTrackInMap(this.state.newFieldCounts, field)) {
			return;
		}

		newFields.push(field);

		const retiredAt = this.state.tombstones.get(field);
		if (retiredAt !== undefined) {
			this.state.tombstones.delete(field);
			this.logger?.info(
				`Field reappeared for ${this.logSubject()}`,
				{
					endpointName: this.endpointName,
					field,
					retiredAtBatch: retiredAt,
					reappearedAtBatch: this.state.totalBatches,
				},
			);
		}

		const now = Date.now();
		if (!this.state.newFieldFirstSeen.has(field)) {
			this.state.newFieldFirstSeen.set(field, now);
		}
		if (this.canTrackInMap(this.state.newFieldLastSeen, field)) {
			this.state.newFieldLastSeen.set(field, now);
		}

		this.incrementCount(this.state.newFieldCounts, field);
		this.recordTypeFrequency(
			this.state.newFieldTypeFreq,
			field,
			schema.typesByField.get(field) ?? new Set<ValueType>(),
		);

		const stableCount = this.state.newFieldCounts.get(field) ?? 0;
		const firstSeen = this.state.newFieldFirstSeen.get(field) ?? now;
		const elapsedMs = now - firstSeen;

		const fieldRules = this.resolveFieldRules(field);
		const promoBatches = fieldRules[0]?.adaptivePromotionBatches ?? this.options.adaptivePromotionBatches;
		const promoElapsed = fieldRules[0]?.adaptivePromotionMinElapsedMs ?? this.options.adaptivePromotionMinElapsedMs;

		const effectiveLimit = Math.max(this.options.maxTrackedFields, this.state.baseline!.size + 100);
		const shouldPromote =
			stableCount >= promoBatches &&
			elapsedMs >= promoElapsed &&
			this.state.baseline!.size < effectiveLimit;

		if (!shouldPromote) {
			return;
		}

		this.state.baseline!.add(field);
		this.state.missingStreakByField.set(field, 0);
		this.state.newFieldCounts.delete(field);
		this.state.newFieldFirstSeen.delete(field);
		this.state.newFieldLastSeen.delete(field);

		const freq = this.state.newFieldTypeFreq.get(field);
		if (freq) {
			this.state.baselineTypeFreq.set(field, {
				counts: new Map(freq.counts),
				total: freq.total,
			});
			this.state.newFieldTypeFreq.delete(field);
		}

		this.persistBaselineState();
	}

	private checkTypeDrift(
		field: string,
		schema: ExtractedSchema,
		typeDrifts: TypeDrift[],
	): boolean {
		const observedTypes = schema.typesByField.get(field);
		if (!observedTypes || observedTypes.size === 0) {
			return false;
		}

		const freq = this.state.baselineTypeFreq.get(field);
		if (!freq) {
			this.recordTypeFrequency(this.state.baselineTypeFreq, field, observedTypes);
			return true;
		}

		const expectedTypes = this.getDominantExpectedTypes(freq);
		this.recordTypeFrequency(this.state.baselineTypeFreq, field, observedTypes);

		if (expectedTypes.size === 0) {
			return false;
		}

		const fieldRules = this.resolveFieldRules(field);
		const allowed = fieldRules[0]?.allowedTypes;

		const unexpectedTypes = Array.from(observedTypes).filter((t) => {
			if (expectedTypes.has(t)) return false;
			if (allowed?.includes(t)) return false;
			return true;
		});
		if (unexpectedTypes.length === 0) {
			return false;
		}

		const dominantExpectedType = this.getDominantType(freq);
		if (!dominantExpectedType || dominantExpectedType === 'null') {
			return false;
		}

		typeDrifts.push({
			field,
			dominantExpectedType,
			observedTypes: Array.from(observedTypes),
		});
		return false;
	}

	private handleMissingField(
		expected: string,
		missingFields: string[],
	): void {
		const baseline = this.state.baseline!;
		const streak = (this.state.missingStreakByField.get(expected) ?? 0) + 1;
		this.state.missingStreakByField.set(expected, streak);

		const fieldRules = this.resolveFieldRules(expected);
		const missingThreshold = fieldRules[0]?.consecutiveMissingThreshold ?? this.options.consecutiveMissingThreshold;

		if (streak >= missingThreshold) {
			missingFields.push(expected);
		}

		const pinned = fieldRules[0]?.pinAsBaseline;
		if (pinned) return;

		const retireBatches = fieldRules[0]?.adaptiveRetireBatches ?? this.options.adaptiveRetireBatches;

		if (streak >= retireBatches) {
			baseline.delete(expected);
			this.state.missingStreakByField.delete(expected);
			this.state.baselineTypeFreq.delete(expected);

			if (this.canTrackInMap(this.state.tombstones, expected)) {
				this.state.tombstones.set(expected, this.state.totalBatches);
			}

			this.logger?.info(
				`Retired stale field from schema baseline for ${this.logSubject()}`,
				{
					endpointName: this.endpointName,
					field: expected,
					missingStreak: streak,
					retiredAtBatch: this.state.totalBatches,
				},
			);

			this.persistBaselineState();
		}
	}

	private detectRenameCandidate(
		missingFields: string[],
		newFields: string[],
	): { from: string; to: string; similarity: number } | undefined {
		if (missingFields.length === 0 || newFields.length === 0) {
			return undefined;
		}

		const { maxRenameCandidates, maxRenameFieldLength } = this.options;
		const candidates = missingFields.slice(0, maxRenameCandidates);
		const added = newFields.slice(0, maxRenameCandidates);
		let best: { from: string; to: string; similarity: number } | undefined;

		for (const m of candidates) {
			const fromRaw = m.split(":").slice(1).join(":");
			if (fromRaw.length > maxRenameFieldLength) {
				continue;
			}

			for (const a of added) {
				const toRaw = a.split(":").slice(1).join(":");
				if (toRaw.length > maxRenameFieldLength) {
					continue;
				}

				const similarity = stringSimilarity(fromRaw, toRaw, maxRenameFieldLength);
				if (similarity === undefined) {
					continue;
				}

				if (!best || similarity > best.similarity) {
					best = { from: m, to: a, similarity };
				}
			}
		}

		return best && best.similarity >= 0.72 ? best : undefined;
	}

	private extractSchema(messages: unknown[]): ExtractedSchema {
		const result: ExtractedSchema = { fields: new Set(), typesByField: new Map() };
		const visited = new WeakSet<object>();

		const addField = (field: string, value: unknown): void => {
			if (result.fields.size >= this.options.maxFieldsPerBatch) {
				return;
			}

			if (!result.fields.has(field) && result.fields.size >= this.options.maxTrackedFields) {
				return;
			}

			result.fields.add(field);

			if (value === null || value === undefined) {
				return;
			}

			if (!this.canTrackInMap(result.typesByField, field)) {
				return;
			}

			let types = result.typesByField.get(field);
			if (!types) {
				types = new Set<ValueType>();
				result.typesByField.set(field, types);
			}

			types.add(valueTypeOf(value));
		};

		const traverse = (value: unknown, prefix: string, depth: number): void => {
			if (depth > this.options.maxTraversalDepth) {
				return;
			}

			if (Array.isArray(value)) {
				if (value.length === 0) {
					return;
				}

				const arrayRef = value as unknown as object;
				if (visited.has(arrayRef)) {
					return;
				}

				visited.add(arrayRef);

				for (const entry of value) {
					traverse(entry, prefix, depth + 1);
				}

				return;
			}

			const record = asRecord(value);
			if (!record) {
				return;
			}

			const objectRef = record as unknown as object;
			if (visited.has(objectRef)) {
				return;
			}

			visited.add(objectRef);

			if (result.fields.size >= this.options.maxFieldsPerBatch) {
				return;
			}

			const handledKeys = new Set<string>();

			const readings = record.readings;
			if (Array.isArray(readings)) {
				handledKeys.add("readings");
				for (const reading of readings) {
					const rr = asRecord(reading);
					if (!rr) {
						continue;
					}

					const fieldNameRaw = toFieldName(rr.metric) || toFieldName(rr.registerName) || toFieldName(rr.name);

					if (!fieldNameRaw) {
						continue;
					}

					const normalized = normalizeFieldName(fieldNameRaw);
					if (!normalized) {
						continue;
					}

					addField(`reading:${normalized}`, rr.value);
				}
			}

			const directFieldRaw = toFieldName(record.metric) || toFieldName(record.registerName) || toFieldName(record.name);

			if (directFieldRaw) {
				handledKeys.add("metric");
				handledKeys.add("register_name");
				handledKeys.add("name");
				handledKeys.add("value");
				const normalized = normalizeFieldName(directFieldRaw);
				if (normalized) {
					addField(`reading:${normalized}`, record.value);
				}
			}

			for (const [rawKey, rawValue] of Object.entries(record)) {
				const normalizedKey = normalizeFieldName(rawKey);
				if (!normalizedKey) {
					continue;
				}

				if (
					RESERVED_GENERIC_KEYS.has(normalizedKey) ||
					handledKeys.has(normalizedKey)
				) {
					continue;
				}

				if (isTelemetryPrimitive(rawValue)) {
					const scopedKey = prefix
						? `${prefix}.${normalizedKey}`
						: normalizedKey;
					addField(`key:${scopedKey}`, rawValue);
				}

				if (typeof rawValue === "object" && rawValue !== null) {
					const nextPrefix = prefix
						? `${prefix}.${normalizedKey}`
						: normalizedKey;
					traverse(rawValue, nextPrefix, depth + 1);
				}
			}
		};

		for (const message of messages) {
			traverse(message, "", 0);
		}

		return result;
	}

	private canTrackInMap<V>(map: Map<string, V>, field: string): boolean {
		return map.has(field) || map.size < this.options.maxTrackedFields;
	}

	private incrementCount(
		map: Map<string, number>,
		field: string,
		amount = 1,
	): void {
		if (!this.canTrackInMap(map, field)) {
			return;
		}

		map.set(field, (map.get(field) ?? 0) + amount);
	}

	private recordTypeFrequency(
		freqMap: Map<string, TypeFrequency>,
		field: string,
		types: Set<ValueType>,
	): void {
		if (!this.canTrackInMap(freqMap, field)) {
			return;
		}

		let freq = freqMap.get(field);
		if (!freq) {
			freq = { counts: new Map(), total: 0 };
			freqMap.set(field, freq);
		}

		for (const t of types) {
			freq.counts.set(t, (freq.counts.get(t) ?? 0) + 1);
		}

		freq.total += 1;
	}

	private getDominantExpectedTypes(freq: TypeFrequency): Set<ValueType> {
		const expected = new Set<ValueType>();
		for (const [type, count] of freq.counts) {
			if (count / freq.total >= this.options.minTypeDominanceRatio) {
				expected.add(type);
			}
		}
		return expected;
	}

	private getDominantType(freq: TypeFrequency): ValueType | undefined {
		let best: { type: ValueType; count: number } | undefined;
		for (const [type, count] of freq.counts.entries()) {
			if (!best || count > best.count) {
				best = { type, count };
			}
		}

		return best?.type;
	}

	private isPastCooldown(signature: string): boolean {
		return (
			Date.now() - (this.state.lastAlertAtBySignature.get(signature) ?? 0) >=
			this.options.alertCooldownMs
		);
	}

	private touchCooldown(signature: string): void {
		if (!this.canTrackInMap(this.state.lastAlertAtBySignature, signature)) {
			return;
		}

		this.state.lastAlertAtBySignature.set(signature, Date.now());
	}

	private filterByCooldown(fields: string[], prefix: string): string[] {
		const allowed: string[] = [];
		for (const field of fields) {
			const sig = `${prefix}:${field}`;
			if (!this.isPastCooldown(sig)) {
				continue;
			}

			this.touchCooldown(sig);
			allowed.push(field);
		}

		return allowed;
	}
}
