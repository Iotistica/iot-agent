/**
 * In-memory observer for the Sources → Subscriptions → Destinations pipeline.
 *
 * Same shape as BrokerMonitorService (src/mqtt/broker-monitor.ts): a
 * singleton fed by the publish path, polled via REST — no WebSocket, no
 * persistence. Keeps the latest value per subscription and point, plus a
 * bounded recent-event sample, since endpoints can poll as fast as every second
 * with many points each.
 */

const displayNameCache = new Map<string, string>();
function displayEndpointName(endpointName: string): string {
	let cached = displayNameCache.get(endpointName);
	if (cached === undefined) {
		cached = endpointName.replace(/(?:^|[-_\s])pipe$/i, '').replace(/[-_\s]+$/g, '') || endpointName;
		displayNameCache.set(endpointName, cached);
	}
	return cached;
}

export interface SubscriptionActivity {
	key: string;
	subscriptionId: number | null;
	destinationId: number;
	destinationName: string;
	destinationType: string;
	protocol: string;
	endpointName: string;
	sourceEndpointUuid?: string;
	deviceUuid?: string;
	deviceDisplayName?: string;
	lastMetric: string;
	lastValue: unknown;
	lastUnit?: string;
	lastQuality?: string;
	pointCount: number;
	totalBatches: number;
	lastPublishTime: string;
	/** From Point Name Normalization (src/points/) — see PublishManager.readPointIdentity(). Additive/optional: absent for readings the interceptor skipped or predating this feature. */
	normalizedName?: string;
	pointIdentityEndpointName?: string;
	provisionalPointId?: string;
	pointUuid?: string;
	rulesVersion?: string;
	/** True protocol-reported name, when the adapter captured one separately from the sanitized metric identifier (currently BACnet only — see plugins/types.ts's DeviceDataPoint.rawObjectName). Display-only. */
	rawObjectName?: string;
	rawPointName?: string;
}

export interface CompressionSnapshot {
	topic: string;
	method: string;
	originalSize: number;
	compressedSize: number;
	savedBytes: number;
	savedPercent: number; // 0-100, one decimal place — frontend formats for display
	compressionMs: number;
	recordedAt: string;
}

export interface ActivityEvent {
	id: number;
	timestamp: string;
	endpointName: string;
	protocol: string;
	sourceEndpointUuid?: string;
	deviceUuid?: string;
	deviceDisplayName?: string;
	metric: string;
	value: unknown;
	unit?: string;
	quality?: string;
	subscriptionId: number | null;
	destinationId: number;
	destinationName: string;
	pointCount: number;
	/** From Point Name Normalization (src/points/) — see PublishManager.readPointIdentity(). Additive/optional: absent for readings the interceptor skipped or predating this feature. */
	normalizedName?: string;
	pointIdentityEndpointName?: string;
	provisionalPointId?: string;
	pointUuid?: string;
	rulesVersion?: string;
	/** True protocol-reported name, when the adapter captured one separately from the sanitized metric identifier (currently BACnet only — see plugins/types.ts's DeviceDataPoint.rawObjectName). Display-only. */
	rawObjectName?: string;
	rawPointName?: string;
}

// One event per distinct (source, metric) per publish tick — deduplicated across
// destination bindings in collectRouteEntries(). Capped per protocol (see
// eventsByProtocol below), not globally — a single shared buffer let a
// high-volume protocol evict a quieter one's entire history within seconds.
const MAX_EVENTS_PER_PROTOCOL = 2000;

// Per-point value history (bounded ring per point, trailing window) backing the
// Data Explorer history chart. Separate from the per-protocol event feed so a
// busy protocol can't crowd a point's samples out.
const MAX_HISTORY_SAMPLES_PER_POINT = 500;
const HISTORY_WINDOW_MS = 60 * 60 * 1000;
const MAX_HISTORY_POINTS = 5000;
const EVICTION_HEADROOM = 500;
// Short-lived UI snapshots; never delay or throttle the publishing path.
const POINT_SNAPSHOT_TTL_MS = 500;
const OVERVIEW_SNAPSHOT_TTL_MS = 1000;
const POINT_STALE_MS = 60 * 60 * 1000;
const STATS_SNAPSHOT_TTL_MS = 2000;
const RECENT_THRESHOLD_MS = 5 * 60 * 1000;

export interface PointStats {
	total: number;
	bad: number;
	stale: number;
	recentIn5m: number;
	subscriptions: number;
	revision: number;
}

class EventRing {
	private buf: (ActivityEvent | undefined)[];
	private head = 0;
	private count = 0;
	constructor(private capacity: number) {
		this.buf = new Array(capacity);
	}
	push(event: ActivityEvent): void {
		this.buf[this.head] = event;
		this.head = (this.head + 1) % this.capacity;
		if (this.count < this.capacity) this.count++;
	}
	toArray(): ActivityEvent[] {
		if (this.count === 0) return [];
		const result = new Array<ActivityEvent>(this.count);
		const start = (this.head - this.count + this.capacity) % this.capacity;
		for (let i = 0; i < this.count; i++) {
			result[i] = this.buf[(start + i) % this.capacity]!;
		}
		return result;
	}
	tail(n: number): ActivityEvent[] {
		const len = Math.min(n, this.count);
		if (len === 0) return [];
		const result = new Array<ActivityEvent>(len);
		for (let i = 0; i < len; i++) {
			result[i] = this.buf[(this.head - len + i + this.capacity) % this.capacity]!;
		}
		return result;
	}
	get length(): number { return this.count; }
}

export interface PointHistorySample { ts: number; value: unknown }

// Grow lazily up to capacity, then overwrite the oldest sample in O(1).
class HistoryRing {
	private samples: PointHistorySample[] = [];
	private head = 0;
	private count = 0;

	last(): PointHistorySample | undefined {
		return this.count ? this.samples[(this.head + this.count - 1) % MAX_HISTORY_SAMPLES_PER_POINT] : undefined;
	}

	push(sample: PointHistorySample): void {
		const capacity = MAX_HISTORY_SAMPLES_PER_POINT;
		if (this.count === capacity) {
			this.samples[this.head] = sample;
			this.head = (this.head + 1) % capacity;
		} else {
			this.samples[(this.head + this.count) % capacity] = sample;
			this.count++;
		}
	}

	prune(cutoff: number): void {
		while (this.count && this.samples[this.head].ts < cutoff) {
			// Release references to expired values without shifting the array.
			delete this.samples[this.head];
			this.head = (this.head + 1) % MAX_HISTORY_SAMPLES_PER_POINT;
			this.count--;
		}
	}

	read(cutoff: number): PointHistorySample[] {
		const result: PointHistorySample[] = [];
		for (let i = 0; i < this.count; i++) {
			const sample = this.samples[(this.head + i) % MAX_HISTORY_SAMPLES_PER_POINT];
			if (sample.ts >= cutoff) result.push(sample);
		}
		return result;
	}
}

type OverviewStats = { activePoints: number; activeDevices: number; goodQualityPct: number | null };


export function pointHistoryKey(p: { protocol: string; endpointName: string; pointIdentityEndpointName?: string; metric: string; normalizedName?: string }): string {
	return JSON.stringify([p.protocol, p.pointIdentityEndpointName || p.endpointName, p.normalizedName || p.metric]);
}

interface RecordParams {
	subscriptionId: number | null;
	destinationId: number;
	destinationName: string;
	destinationType: string;
	protocol: string;
	endpointName: string;
	sourceEndpointUuid?: string;
	deviceUuid?: string;
	deviceDisplayName?: string;
	metric: string;
	value: unknown;
	unit?: string;
	quality?: string;
	pointCount: number;
	normalizedName?: string;
	pointIdentityEndpointName?: string;
	provisionalPointId?: string;
	pointUuid?: string;
	rulesVersion?: string;
	rawObjectName?: string;
	rawPointName?: string;
}


class ActivityMonitor {
	private processingSamples = 0;
	private shedFrames = 0;
	private shedReadings = 0;
	public recordShedFrames(count: number): void { this.shedFrames += count; }
	public recordShedReadings(count: number): void { this.shedReadings += count; }
	public getExplorerHealth() {
		return { timestamp: Date.now(), processingSamples: this.processingSamples, shedFrames: this.shedFrames, shedReadings: this.shedReadings, uptimeSeconds: process.uptime() };
	}
	private bySubscription = new Map<string, SubscriptionActivity>();
	// Separate from the bounded event history so each point remains visible while
	// it is active, even when other points generate more recent events.
	private latestByPoint = new Map<string, { event: ActivityEvent; ts: number }>();
	private pointsRevision = 0;
	private pointsSnapshot?: { expiresAt: number; points: ActivityEvent[]; revision: number };
	private statsSnapshot?: { expiresAt: number; stats: PointStats };
	private overviewSnapshot?: { expiresAt: number; stats: OverviewStats };
	// Keyed by lowercased protocol — each protocol gets its own ring buffer so a
	// high-volume one (e.g. many BACnet points polling every few seconds) can
	// never evict a quieter protocol's history. `id` stays a single monotonic
	// counter across all buckets so the no-filter view can still merge them back
	// into one correctly-ordered feed.
	private eventsByProtocol = new Map<string, EventRing>();
	private nextEventId = 1;
	private historyByPoint = new Map<string, HistoryRing>();
	private _flushNow: string | undefined;
	private _flushNowMs: number | undefined;
	// Monotonic, never-evicted point counter per protocol (unlike eventsByProtocol,
	// which is capped and rolls off old entries) — lets a poller compute a
	// points/sec rate by diffing two snapshots, the same way the dashboard derives
	// CPU/network history from repeated stat snapshots rather than server-tracked
	// time series.
	private totalPointsByProtocol = new Map<string, number>();

	/**
	 * Per-point last-seen tracking for the Dashboard's "Data Overview" tiles
	 * (Active Points / Active Devices). Keyed by protocol+device+metric so the
	 * same metric name reported by two different devices — or the same device
	 * name reused across two different protocols — is never conflated into one
	 * point. Updated once per record() call; repeat calls for the same point
	 * from multiple destination bindings just refresh the same entry (no
	 * fan-out over-count, unlike totalPointsByProtocol above — presence doesn't
	 * care how many times it was refreshed). Self-bounding in practice: grows to
	 * the number of distinct points ever seen, not unboundedly over time —
	 * getOverviewStats() below opportunistically evicts anything stale for over
	 * an hour.
	 */
	private lastSeenByPoint = new Map<string, { protocol: string; deviceName: string; lastSeen: number }>();

	/**
	 * Latest compression result per destination topic, for the MQTT Explorer's
	 * per-topic compression stats display. Keyed directly by the outbound MQTT
	 * topic string (not subscriptionId/destinationId) since that's the only
	 * identity the Explorer — which only sniffs raw wire traffic — actually
	 * has. One entry per topic, overwritten on every publish; never evicted
	 * (same self-bounding reasoning as lastSeenByPoint — bounded by the number
	 * of distinct destination topics actually configured, not by time).
	 */
	private compressionByTopic = new Map<string, CompressionSnapshot>();

	// Fixed-size ring for the rolling "Good Quality %" tile — 20 buckets of 15s
	// = 5 minutes of trailing history, bounded memory instead of retaining every
	// individual reading. Fed from PublishManager.publishBatch() (see
	// recordQualitySample() below), NOT from record() above — record() fires
	// once per (destination × deduped metric), which would both over-count
	// (multiplied by however many destinations an endpoint has) and under-count
	// (collapsed to one per metric per batch) relative to true individual
	// readings, biasing a cross-protocol percentage toward whichever
	// protocols/endpoints happen to have more destinations or denser batches.
	private static readonly QUALITY_BUCKET_MS = 15_000;
	private static readonly QUALITY_BUCKET_COUNT = 20; // 20 * 15s = 5 minutes
	private qualityBuckets: Array<{ bucketStart: number; good: number; total: number }> =
		Array.from({ length: ActivityMonitor.QUALITY_BUCKET_COUNT }, () => ({ bucketStart: 0, good: 0, total: 0 }));

	private _updateSnapshot(params: RecordParams, now: string, nowMs: number): void {
		const key = `${params.subscriptionId ?? 'default'}:${params.destinationId}`;
		const existing = this.bySubscription.get(key);
		if (existing) {
			existing.subscriptionId = params.subscriptionId;
			existing.destinationId = params.destinationId;
			existing.destinationName = params.destinationName;
			existing.destinationType = params.destinationType;
			existing.protocol = params.protocol;
			existing.endpointName = params.endpointName;
			existing.sourceEndpointUuid = params.sourceEndpointUuid;
			existing.deviceUuid = params.deviceUuid;
			existing.deviceDisplayName = params.deviceDisplayName;
			existing.lastMetric = params.metric;
			existing.lastValue = params.value;
			existing.lastUnit = params.unit;
			existing.lastQuality = params.quality;
			existing.pointCount = params.pointCount;
			existing.totalBatches++;
			existing.lastPublishTime = now;
			existing.normalizedName = params.normalizedName;
			existing.pointIdentityEndpointName = params.pointIdentityEndpointName;
			existing.provisionalPointId = params.provisionalPointId;
			existing.pointUuid = params.pointUuid;
			existing.rulesVersion = params.rulesVersion;
			existing.rawObjectName = params.rawObjectName;
			existing.rawPointName = params.rawPointName;
		} else {
			this.bySubscription.set(key, {
				key,
				subscriptionId: params.subscriptionId,
				destinationId: params.destinationId,
				destinationName: params.destinationName,
				destinationType: params.destinationType,
				protocol: params.protocol,
				endpointName: params.endpointName,
				sourceEndpointUuid: params.sourceEndpointUuid,
				deviceUuid: params.deviceUuid,
				deviceDisplayName: params.deviceDisplayName,
				lastMetric: params.metric,
				lastValue: params.value,
				lastUnit: params.unit,
				lastQuality: params.quality,
				pointCount: params.pointCount,
				totalBatches: 1,
				lastPublishTime: now,
				normalizedName: params.normalizedName,
				pointIdentityEndpointName: params.pointIdentityEndpointName,
				provisionalPointId: params.provisionalPointId,
				pointUuid: params.pointUuid,
				rulesVersion: params.rulesVersion,
				rawObjectName: params.rawObjectName,
				rawPointName: params.rawPointName,
			});
		}

		const protocolKey = params.protocol.toLowerCase();
		const lsKey = `${protocolKey}:${params.endpointName}:${params.metric}`;
		const lsExisting = this.lastSeenByPoint.get(lsKey);
		if (lsExisting) {
			lsExisting.lastSeen = nowMs;
		} else {
			this.lastSeenByPoint.set(lsKey, {
				protocol: protocolKey,
				deviceName: params.endpointName,
				lastSeen: nowMs,
			});
		}
	}

	setFlushTimestamp(now: string, nowMs: number): void {
		this._flushNow = now;
		this._flushNowMs = nowMs;
	}

	clearFlushTimestamp(): void {
		this._flushNow = undefined;
		this._flushNowMs = undefined;
	}

	record(params: RecordParams): void {
		let now: string;
		let nowMs: number;
		if (this._flushNow !== undefined && this._flushNowMs !== undefined) {
			now = this._flushNow;
			nowMs = this._flushNowMs;
		} else {
			const d = new Date();
			now = d.toISOString();
			nowMs = d.getTime();
		}

		this._updateSnapshot(params, now, nowMs);

		const event: ActivityEvent = {
			id: this.nextEventId++,
			timestamp: now,
			endpointName: params.endpointName,
			protocol: params.protocol,
			sourceEndpointUuid: params.sourceEndpointUuid,
			deviceUuid: params.deviceUuid,
			deviceDisplayName: params.deviceDisplayName,
			metric: params.metric,
			value: params.value,
			unit: params.unit,
			quality: params.quality,
			subscriptionId: params.subscriptionId,
			destinationId: params.destinationId,
			destinationName: params.destinationName,
			pointCount: params.pointCount,
			normalizedName: params.normalizedName,
			pointIdentityEndpointName: params.pointIdentityEndpointName,
			provisionalPointId: params.provisionalPointId,
			pointUuid: params.pointUuid,
			rulesVersion: params.rulesVersion,
			rawObjectName: params.rawObjectName,
			rawPointName: params.rawPointName,
		};

		const protocolKey = params.protocol.toLowerCase();
		this.latestByPoint.set(`${protocolKey}\0${params.endpointName}\0${params.metric}`, { event, ts: nowMs });
		this.pointsRevision++;
		this._recordHistory(event, nowMs);
		let ring = this.eventsByProtocol.get(protocolKey);
		if (!ring) {
			ring = new EventRing(MAX_EVENTS_PER_PROTOCOL);
			this.eventsByProtocol.set(protocolKey, ring);
		}
		ring.push(event);

		this.totalPointsByProtocol.set(protocolKey, (this.totalPointsByProtocol.get(protocolKey) ?? 0) + 1);
	}

	recordSubscriptionOnly(params: RecordParams): void {
		let now: string;
		let nowMs: number;
		if (this._flushNow !== undefined && this._flushNowMs !== undefined) {
			now = this._flushNow;
			nowMs = this._flushNowMs;
		} else {
			const d = new Date();
			now = d.toISOString();
			nowMs = d.getTime();
		}
		this._updateSnapshot(params, now, nowMs);
	}

	getSubscriptions(): SubscriptionActivity[] {
		return Array.from(this.bySubscription.values())
			.sort((a, b) => b.lastPublishTime.localeCompare(a.lastPublishTime))
			.map((s) => ({ ...s, endpointName: displayEndpointName(s.endpointName) }));
	}

	getRecentEvents(limit = 100, protocol?: string): ActivityEvent[] {
		let merged: ActivityEvent[];
		if (protocol) {
			const ring = this.eventsByProtocol.get(protocol.toLowerCase());
			merged = ring ? ring.tail(limit) : [];
		} else {
			merged = Array.from(this.eventsByProtocol.values()).flatMap((ring) => ring.toArray());
			merged.sort((a, b) => a.id - b.id);
		}
		return merged.slice(-limit).reverse()
			.map((e) => ({ ...e, endpointName: displayEndpointName(e.endpointName) }));
	}

	private _recordHistory(event: ActivityEvent, nowMs: number): void {
		const ep = displayEndpointName(event.endpointName);
		const resolvedEp = event.pointIdentityEndpointName || ep;
		const resolvedMetric = event.normalizedName || event.metric;
		const key = JSON.stringify([event.protocol, resolvedEp, resolvedMetric]);
		const samples = this.historyByPoint.get(key);
		if (!samples) {
			if (this.historyByPoint.size >= MAX_HISTORY_POINTS) {
				let toEvict = EVICTION_HEADROOM;
				for (const k of this.historyByPoint.keys()) {
					if (toEvict-- <= 0) break;
					this.historyByPoint.delete(k);
				}
			}
			const history = new HistoryRing();
			history.push({ ts: nowMs, value: event.value });
			this.historyByPoint.set(key, history);
			return;
		}
		const last = samples.last();
		if (last && nowMs - last.ts < 1000 && last.value === event.value) return;
		samples.push({ ts: nowMs, value: event.value });
		samples.prune(nowMs - HISTORY_WINDOW_MS);
		this.historyByPoint.delete(key);
		this.historyByPoint.set(key, samples);
	}

	getPointHistory(key: string): PointHistorySample[] {
		const cutoff = Date.now() - HISTORY_WINDOW_MS;
		return this.historyByPoint.get(key)?.read(cutoff) ?? [];
	}

	getLatestPoints(): ActivityEvent[] {
		const now = Date.now();
		if (this.pointsSnapshot && now < this.pointsSnapshot.expiresAt) {
			return this.pointsSnapshot.points;
		}
		const staleBefore = now - POINT_STALE_MS;
		const entries: { event: ActivityEvent; ts: number }[] = [];
		for (const [key, entry] of this.latestByPoint) {
			if (entry.ts < staleBefore) {
				this.latestByPoint.delete(key);
				continue;
			}
			entries.push(entry);
		}
		entries.sort((a, b) => b.ts - a.ts);
		const points = entries.map(({ event }) => ({ ...event, endpointName: displayEndpointName(event.endpointName) }));
		// Snapshot is read-only by convention (REST serialization does not mutate it).
		this.pointsSnapshot = { expiresAt: now + POINT_SNAPSHOT_TTL_MS, points, revision: this.pointsRevision };
		return points;
	}

	getPointsRevision(): number {
		return this.pointsRevision;
	}

	getPointStats(): PointStats {
		const now = Date.now();
		if (this.statsSnapshot && now < this.statsSnapshot.expiresAt) {
			return this.statsSnapshot.stats;
		}
		const staleBefore = now - POINT_STALE_MS;
		const recentBefore = now - RECENT_THRESHOLD_MS;
		let total = 0;
		let bad = 0;
		let stale = 0;
		let recentIn5m = 0;
		for (const [key, entry] of this.latestByPoint) {
			if (entry.ts < staleBefore) {
				this.latestByPoint.delete(key);
				continue;
			}
			total++;
			if (entry.event.quality === 'BAD') bad++;
			if (entry.ts < recentBefore) stale++;
			else recentIn5m++;
		}
		const stats: PointStats = { total, bad, stale, recentIn5m, subscriptions: this.bySubscription.size, revision: this.pointsRevision };
		this.statsSnapshot = { expiresAt: now + STATS_SNAPSHOT_TTL_MS, stats };
		return stats;
	}

	getLatestPointsPaginated(opts: {
		limit?: number;
		offset?: number;
		search?: string;
		protocol?: string;
		sourceUuid?: string;
		quality?: string;
		sort?: string;
		order?: 'asc' | 'desc';
	} = {}): { points: ActivityEvent[]; total: number; revision: number } {
		const all = this.getLatestPoints();
		const revision = this.pointsSnapshot?.revision ?? this.pointsRevision;
		let filtered = all;
		const now = Date.now();

		if (opts.protocol) {
			const proto = opts.protocol.toLowerCase();
			filtered = filtered.filter(p => p.protocol.toLowerCase() === proto);
		}
		if (opts.sourceUuid) {
			const uuid = opts.sourceUuid;
			filtered = filtered.filter(p => p.sourceEndpointUuid === uuid || p.deviceUuid === uuid);
		}
		if (opts.quality) {
			const q = opts.quality.toUpperCase();
			if (q === 'BAD') {
				filtered = filtered.filter(p => p.quality === 'BAD');
			} else if (q === 'STALE') {
				const threshold = now - RECENT_THRESHOLD_MS;
				filtered = filtered.filter(p => {
					const ts = new Date(p.timestamp).getTime();
					return Number.isFinite(ts) && ts < threshold;
				});
			} else if (q === 'GOOD') {
				const threshold = now - RECENT_THRESHOLD_MS;
				filtered = filtered.filter(p => {
					if (p.quality === 'BAD') return false;
					const ts = new Date(p.timestamp).getTime();
					return !Number.isFinite(ts) || ts >= threshold;
				});
			}
		}
		if (opts.search) {
			const q = opts.search.toLowerCase();
			filtered = filtered.filter(p =>
				p.endpointName.toLowerCase().includes(q) ||
				p.metric.toLowerCase().includes(q) ||
				(p.normalizedName?.toLowerCase().includes(q) ?? false) ||
				(p.rawPointName?.toLowerCase().includes(q) ?? false) ||
				(p.rawObjectName?.toLowerCase().includes(q) ?? false) ||
				(p.deviceDisplayName?.toLowerCase().includes(q) ?? false) ||
				(p.destinationName?.toLowerCase().includes(q) ?? false) ||
				(p.pointUuid?.toLowerCase().includes(q) ?? false)
			);
		}

		if (opts.sort) {
			const desc = opts.order === 'desc' ? -1 : 1;
			const sortKey = opts.sort;
			filtered = [...filtered].sort((a, b) => {
				if (sortKey === 'point') return desc * a.metric.localeCompare(b.metric);
				if (sortKey === 'source') return desc * a.endpointName.localeCompare(b.endpointName);
				if (sortKey === 'value') {
					const na = typeof a.value === 'number' ? a.value : parseFloat(String(a.value ?? ''));
					const nb = typeof b.value === 'number' ? b.value : parseFloat(String(b.value ?? ''));
					if (isNaN(na) && isNaN(nb)) return 0;
					if (isNaN(na)) return 1;
					if (isNaN(nb)) return -1;
					return desc * (na - nb);
				}
				return desc * (new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
			});
		}

		const total = filtered.length;
		const offset = opts.offset ?? 0;
		const limit = opts.limit ?? total;
		const page = filtered.slice(offset, offset + limit);
		return { points: page, total, revision };
	}

	/** Cumulative points recorded per protocol since agent start — never resets or evicts. */
	getThroughputCounters(): Record<string, number> {
		return Object.fromEntries(this.totalPointsByProtocol);
	}

	/**
	 * Records one destination binding's compression result for this publish
	 * tick. Call once per binding (not per metric/reading) — same formulas
	 * PublishStats.logPublishSuccess() already logs (savedBytes = originalSize
	 * - compressedSize, savedPercent = ratio), reused here instead of
	 * reimplemented so the two stay in lockstep.
	 *
	 * Skips the periodic no-op calibration pass (CompressionInfo.isBaseline,
	 * ~1 in 1000 publishes — see compress.ts's shouldMeasureBaseline()):
	 * recording it would overwrite a topic's real compression snapshot with a
	 * misleading "0% saved" blip once every ~1000 ticks.
	 */
	recordCompression(topic: string, info: { method: string; originalSize: number; compressedSize: number; ratio: number; compressionMs: number; isBaseline?: boolean }): void {
		if (info.isBaseline) return;
		this.compressionByTopic.set(topic, {
			topic,
			method: info.method,
			originalSize: info.originalSize,
			compressedSize: info.compressedSize,
			savedBytes: info.originalSize - info.compressedSize,
			savedPercent: Math.round(info.ratio * 10) / 10,
			compressionMs: info.compressionMs,
			recordedAt: new Date().toISOString(),
		});
	}

	getCompression(topic: string): CompressionSnapshot | undefined {
		return this.compressionByTopic.get(topic);
	}

	/**
	 * Records one individual reading's quality for the rolling "Good Quality %"
	 * window. Call once per physical reading — see PublishManager.publishBatch(),
	 * which taps in via the existing collectTagRecords() helper before any
	 * per-destination fan-out or per-metric dedup.
	 */
	recordQualitySample(quality: string | undefined): void {
		this.processingSamples++;
		const now = Date.now();
		const bucketStart = Math.floor(now / ActivityMonitor.QUALITY_BUCKET_MS) * ActivityMonitor.QUALITY_BUCKET_MS;
		const idx = Math.floor(now / ActivityMonitor.QUALITY_BUCKET_MS) % ActivityMonitor.QUALITY_BUCKET_COUNT;
		const bucket = this.qualityBuckets[idx];
		if (bucket.bucketStart !== bucketStart) {
			// First use of this slot, or it's wrapped around from >1 lap ago — reset.
			bucket.bucketStart = bucketStart;
			bucket.good = 0;
			bucket.total = 0;
		}
		bucket.total++;
		if (quality === 'GOOD') bucket.good++;
	}

	private getRollingQualityPct(windowMs: number): number | null {
		const now = Date.now();
		let good = 0;
		let total = 0;
		for (const bucket of this.qualityBuckets) {
			if (bucket.bucketStart === 0 || now - bucket.bucketStart > windowMs) continue;
			good += bucket.good;
			total += bucket.total;
		}
		return total > 0 ? (good / total) * 100 : null;
	}

	/**
	 * Snapshot for the Dashboard's compact "Data Overview" row. Pure read aside from
	 * opportunistic eviction of points that haven't reported in over an hour, so a
	 * decommissioned device/point doesn't linger in lastSeenByPoint forever. Cheap to
	 * scan at the cardinalities this agent sees (low thousands of distinct points).
	 */
	getOverviewStats(windowMs = 5 * 60 * 1000): OverviewStats {
		const now = Date.now();
		const cacheable = windowMs === 5 * 60 * 1000;
		if (cacheable && this.overviewSnapshot && now < this.overviewSnapshot.expiresAt) {
			return { ...this.overviewSnapshot.stats };
		}
		const STALE_MS = 60 * 60 * 1000; // 1 hour — bounds memory for decommissioned points
		let activePoints = 0;
		const activeDeviceKeys = new Set<string>();

		for (const [key, point] of this.lastSeenByPoint) {
			const age = now - point.lastSeen;
			if (age > STALE_MS) {
				this.lastSeenByPoint.delete(key);
				continue;
			}
			if (age <= windowMs) {
				activePoints++;
				activeDeviceKeys.add(`${point.protocol}:${point.deviceName}`);
			}
		}

		const stats = {
			activePoints,
			activeDevices: activeDeviceKeys.size,
			goodQualityPct: this.getRollingQualityPct(windowMs),
		};
		if (cacheable) this.overviewSnapshot = { expiresAt: now + OVERVIEW_SNAPSHOT_TTL_MS, stats };
		return { ...stats };
	}
}

export const activityMonitor = new ActivityMonitor();
