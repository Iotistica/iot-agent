import * as path from 'path';
import { PublishSubscriptionsModel } from '../../db/models/index.js';

// ── Types (re-exported for callers) ──────────────────────────────────────────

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
	lastQualityCode?: string;
	lastRawValue?: unknown;
	lastRawUnit?: string;
	lastSourceTimestamp?: string;
	lastDqStatus?: string;
	lastDqUnitConfidence?: number;
	lastDqIssueCodes?: string[];
	pointCount: number;
	totalBatches: number;
	lastPublishTime: string;
	normalizedName?: string;
	pointIdentityEndpointName?: string;
	provisionalPointId?: string;
	pointUuid?: string;
	rulesVersion?: string;
	rawObjectName?: string;
	rawPointName?: string;
}

export interface CompressionSnapshot {
	topic: string;
	method: string;
	originalSize: number;
	compressedSize: number;
	savedBytes: number;
	savedPercent: number;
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
	qualityCode?: string;
	rawValue?: unknown;
	rawUnit?: string;
	sourceTimestamp?: string;
	dqStatus?: string;
	dqUnitConfidence?: number;
	dqIssueCodes?: string[];
	subscriptionId: number | null;
	destinationId: number;
	destinationName: string;
	pointCount: number;
	normalizedName?: string;
	pointIdentityEndpointName?: string;
	provisionalPointId?: string;
	pointUuid?: string;
	rulesVersion?: string;
	rawObjectName?: string;
	rawPointName?: string;
}

export interface PointHistorySample { ts: number; value: unknown }

export interface PointStats {
	total: number;
	bad: number;
	badAny: number;
	stale: number;
	recentIn5m: number;
	subscriptions: number;
	revision: number;
}

export interface RecordParams {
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
	qualityCode?: string;
	rawValue?: unknown;
	rawUnit?: string;
	sourceTimestamp?: string;
	dqStatus?: string;
	dqUnitConfidence?: number;
	dqIssueCodes?: string[];
	pointCount: number;
	normalizedName?: string;
	pointIdentityEndpointName?: string;
	provisionalPointId?: string;
	pointUuid?: string;
	rulesVersion?: string;
	rawObjectName?: string;
	rawPointName?: string;
}

// ── Native binding interface ─────────────────────────────────────────────────

interface NativeActivityMonitor {
	record(paramsJson: string): void;
	recordSubscriptionOnly(paramsJson: string): void;
	recordBatch(entriesJson: string): void;
	recordQualitySample(quality: string | null): void;
	recordQualityBatch(total: number, good: number): void;
	recordCompression(topic: string, infoJson: string): void;
	setFlushTimestamp(iso: string, ms: number): void;
	clearFlushTimestamp(): void;
	getSubscriptions(): string;
	getRecentEvents(limit: number, protocol: string | null): string;
	getLatestPoints(): string;
	getLatestPointsPaginated(optsJson: string): string;
	getPointsRevision(): number;
	getPointStats(): string;
	getPointHistory(key: string): string;
	getThroughputCounters(): string;
	getOverviewStats(windowMs: number | null): string;
	getCompression(topic: string): string | null;
	getExplorerHealth(): string;
	recordShedFrames(count: number): void;
	recordShedReadings(count: number): void;
}

interface NativeBinding {
	ActivityMonitor: new () => NativeActivityMonitor;
}

function loadNativeBinding(): NativeBinding {
	const bindingPath = path.join(__dirname, '..', '..', '..', 'modules', 'publish', 'publish.node');
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const binding = require(bindingPath) as Record<string, unknown>;
	if (!binding.ActivityMonitor) {
		throw new Error(`publish.node loaded but ActivityMonitor not found (exports: ${Object.keys(binding).join(', ')})`);
	}
	return binding as unknown as NativeBinding;
}

// ── Public API ───────────────────────────────────────────────────────────────

export function pointHistoryKey(p: { protocol: string; endpointName: string; pointIdentityEndpointName?: string; metric: string; normalizedName?: string }): string {
	return JSON.stringify([p.protocol, p.pointIdentityEndpointName || p.endpointName, p.normalizedName || p.metric]);
}

class ActivityMonitorBridge {
	private native: NativeActivityMonitor;

	constructor() {
		const binding = loadNativeBinding();
		this.native = new binding.ActivityMonitor();
	}

	record(params: RecordParams): void {
		this.native.record(JSON.stringify(params));
	}

	recordSubscriptionOnly(params: RecordParams): void {
		this.native.recordSubscriptionOnly(JSON.stringify(params));
	}

	recordBatch(entriesJson: string): void {
		this.native.recordBatch(entriesJson);
	}

	recordQualitySample(quality: string | undefined): void {
		this.native.recordQualitySample(quality ?? null);
	}

	recordQualityBatch(total: number, good: number): void {
		this.native.recordQualityBatch(total, good);
	}

	recordCompression(topic: string, info: { method: string; originalSize: number; compressedSize: number; ratio: number; compressionMs: number; isBaseline?: boolean }): void {
		if (info.isBaseline) return;
		this.native.recordCompression(topic, JSON.stringify(info));
	}

	setFlushTimestamp(now: string, nowMs: number): void {
		this.native.setFlushTimestamp(now, nowMs);
	}

	clearFlushTimestamp(): void {
		this.native.clearFlushTimestamp();
	}

	getSubscriptions(): SubscriptionActivity[] {
		return JSON.parse(this.native.getSubscriptions());
	}

	getRecentEvents(limit = 100, protocol?: string): ActivityEvent[] {
		return JSON.parse(this.native.getRecentEvents(limit, protocol ?? null));
	}

	getLatestPoints(): ActivityEvent[] {
		return JSON.parse(this.native.getLatestPoints());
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
		return JSON.parse(this.native.getLatestPointsPaginated(JSON.stringify(opts)));
	}

	getPointsRevision(): number {
		return this.native.getPointsRevision();
	}

	getPointStats(): PointStats {
		const stats: PointStats = JSON.parse(this.native.getPointStats());
		try { stats.subscriptions = PublishSubscriptionsModel.countEnabled(); } catch { /* non-critical */ }
		return stats;
	}

	getPointHistory(key: string): PointHistorySample[] {
		return JSON.parse(this.native.getPointHistory(key));
	}

	getThroughputCounters(): Record<string, number> {
		return JSON.parse(this.native.getThroughputCounters());
	}

	getOverviewStats(windowMs = 5 * 60 * 1000): { activePoints: number; activeDevices: number; goodQualityPct: number | null } {
		return JSON.parse(this.native.getOverviewStats(windowMs));
	}

	getCompression(topic: string): CompressionSnapshot | undefined {
		const json = this.native.getCompression(topic);
		return json ? JSON.parse(json) : undefined;
	}

	getExplorerHealth() {
		return JSON.parse(this.native.getExplorerHealth());
	}

	recordShedFrames(count: number): void {
		this.native.recordShedFrames(count);
	}

	recordShedReadings(count: number): void {
		this.native.recordShedReadings(count);
	}
}

export const activityMonitor = new ActivityMonitorBridge();
