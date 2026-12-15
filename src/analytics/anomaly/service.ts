/**
 * ANOMALY DETECTION SERVICE - MAIN ORCHESTRATOR
 * ===============================================
 *
 * Edge-appropriate anomaly detection for device data and system metrics
 */

import type { DatabaseSync as Database } from 'node:sqlite';
import type { AgentLogger, MqttPayload } from '../../shared/types.js';
import type {
	DataPoint,
	AnomalyConfig,
	MetricConfig,
	DetectionMethod,
	AnomalySeverity,
	Protocol,
	CanonicalDeviceState,
	AnomalyEvent,
} from './types.js';
import { AgentEventModel } from '../../db/models/event.model.js';
import { AnomalyStorageService } from './storage.js';
import { isRustAnomalyAvailable, createAnomalyWorker } from './napi/engine.js';
import { getDatabase } from '../../db/sqlite.js';
import type { NativeAnomalyWorker } from './napi/engine.js';
import {
	getMetricConfig as selectMetricConfig,
	type MetricMatchContext,
	resolveSourceId as resolveDataPointSourceId,
	parseBufferKey as decodeBufferKey,
} from './metric-router.js';

const LOG_COMPONENT = 'Anomaly';

interface AnomalyMqttClient {
	isConnected(): boolean;
	getMessageIdGenerator(): { generate(): string } | undefined;
	publish(topic: string, payload: MqttPayload, options?: { qos?: 0 | 1 | 2; retain?: boolean }): Promise<void>;
}

interface AlertMqttClient {
	isConnected(): boolean;
	publish(topic: string, payload: Buffer, options?: { qos?: 0 | 1 | 2; destinationTopic?: string }): Promise<void>;
	connect(): Promise<void>;
	disconnect(): Promise<void>;
}

interface AlertDestination {
	id: number;
	name: string;
	type: string;
	config_json: Record<string, unknown> | null;
}

export interface AnomalyOptions {
	buildTopic?: (deviceUuid: string, ...segments: string[]) => string;
	getAlertDestination?: (id: number) => AlertDestination | null;
	createAlertMqttClient?: (
		config: Record<string, unknown> | null | undefined,
		deviceId?: string,
		name?: string,
		logger?: AgentLogger,
	) => AlertMqttClient | null;
	onAnomalyDetected?: (event: AnomalyEvent) => void;
}

export class AnomalyDetectionService {
	private config: AnomalyConfig;
	private logger?: AgentLogger;
	private mqttManager?: AnomalyMqttClient;
	private alertMqttClient?: AlertMqttClient;
	private alertDestinationId?: number;
	private deviceUuid?: string;
	private deviceName?: string;     // Monitored device name (e.g., 'COMAP-Main-Controller')
	private deviceType?: Protocol; // Default protocol (overridden by dataPoint.protocol per metric)
	private enabled: boolean = false;
	private storage?: AnomalyStorageService;
	private baselineSaveTimer?: NodeJS.Timeout;
	private baselineSaveIntervalMs: number = 300000; // 5 minutes
	// Cache of latest anomaly scores for each metric (0.0-1.0 range)
	private anomalyScores = new Map<string, number>();
	// Secondary index: metricName → max score (avoids O(n) scan of anomalyScores)
	private scoreByMetric = new Map<string, number>();
	// Cache of anomaly metadata for ML training and debugging
	private anomalyMetadata = new Map<string, {
		threshold: number;
		methods: string[];
		samples: number;
	}>();
	// Secondary index: metricName → latest metadata (avoids O(n) scan of anomalyMetadata)
	private metadataByMetric = new Map<string, { threshold: number; methods: string[]; samples: number }>();
	// Profile tracking: Map metric prefix to profile (e.g., 'modbus_slave_1' → 'Generic')
	private metricProfiles = new Map<string, string>();
	// Throttle repetitive logs for metrics that are fed but not configured.
	private unconfiguredMetricLogCounts = new Map<string, number>();
	// Maps bufferKey → config rule name so getBaselineProgress() can trace
	// buffers back to their matched rule (needed for source/protocol-scoped rules).
	private bufferRuleMap = new Map<string, string>();
	private observedSourceNames = new Map<string, string>();
	// Per-rule warm-up: tracks when each metric config was first activated.
	// Alerts are suppressed for a metric until warmupPeriodMs after its activation.
	private ruleActivatedAt = new Map<string, number>();
	private warmupPeriodMs: number;
	// Rust anomaly worker thread — offloads detection to "IoT-anomaly" native thread
	private anomalyWorker: NativeAnomalyWorker | null = null;
	// Raw db reference used for the metric catalog (independent of anomaly storage)
	private db?: Database;
	// Catalog of every (metric, device) pair ever observed by this agent, keyed
	// by "{metric}::{deviceId}". Metric name alone isn't unique across devices
	// — some sources (e.g. OPC-UA's bare field names, "hc_valve" reported
	// identically by every AHU) reuse the same name across many physically
	// different devices — so device must be part of the key or every device's
	// occurrence collapses into one entry, discarding which devices actually
	// report it. Persisted to observed_metrics table; survives restarts.
	private observedMetrics = new Map<string, {
		name: string;
		sourceId: string;
		source: string;
		protocol?: string;
		unit?: string;
		lastSeenAt: number;
		pendingCount: number; // in-memory tally since last DB flush
	}>();

	private static observedMetricsKey(name: string, sourceId: string): string {
		return `${name}::${sourceId}`;
	}

	constructor(config: AnomalyConfig, db?: Database, logger?: AgentLogger, mqttManager?: AnomalyMqttClient, deviceUuid?: string, deviceName?: string, deviceType?: Protocol, private options: AnomalyOptions = {}) {
		this.config = config;
		this.logger = logger;
		this.mqttManager = mqttManager;
		this.deviceUuid = deviceUuid;
		this.deviceName = deviceName || 'Agent System'; // Default to 'Agent System' for system metrics
		this.deviceType = deviceType || 'system';  // Default device type
		this.enabled = true; // Controlled by features.enableAnomalyDetection

		// Set warm-up period from config (default: 15 minutes if not specified)
		this.warmupPeriodMs = config.warmupPeriodMs ?? 15 * 60 * 1000;

		// Record activation time for initially configured metrics
		const now = Date.now();
		for (const m of config.metrics) {
			if (m.enabled) this.ruleActivatedAt.set(m.name, now);
		}

		// Initialize storage if database provided (use default 30 days if not configured)
		if (db) {
			this.db = db;

			const retention = config.storage?.retention || 30;
			this.storage = new AnomalyStorageService(
				db,
				retention,
				logger,
				{
					eventRetentionDays: config.storage?.eventRetentionDays,
					incidentRetentionDays: config.storage?.incidentRetentionDays,
					alertRetentionDays: config.storage?.alertRetentionDays,
				}
			);

			// Initialize storage and check for existing baselines
			this.storage.initialize()
				.then(() => this.checkAndSkipWarmupIfBaselinesExist())
				.catch(error => {
					this.logger?.errorSync('Failed to initialize anomaly storage', error as Error, {
						component: LOG_COMPONENT,
					});
					this.storage = undefined; // Disable storage on error
				});

			// Load metric catalog independently — the table may exist even if anomaly
			// storage init fails, and we want the catalog regardless.
			this.loadObservedMetricsFromDb().catch(() => { /* non-fatal — first run */ });

			// Start periodic baseline saving (also flushes the metric catalog)
			this.startPeriodicBaselineSave();
		}

		// Connect alert MQTT destination if configured
		if (config.alerts.alertDestinationId) {
			this.initAlertMqttClient(config.alerts.alertDestinationId).catch((err: unknown) => {
				this.logger?.errorSync('Failed to init alert MQTT client', err as Error, {
					component: LOG_COMPONENT,
				});
			});
		}

		// Buffers are created lazily when data is first received (more efficient)
		// This ensures metricsTracked reflects only actively monitored metrics

		// Initialize Rust anomaly worker thread (mandatory — offloads detection to native "IoT-anomaly" thread)
		if (isRustAnomalyAvailable()) {
			try {
				this.anomalyWorker = createAnomalyWorker();
				this.anomalyWorker.start(
					(resultJson: string) => this.handleWorkerResult(resultJson),
					(exportJson: string) => this.handleWorkerExport(exportJson),
				);
				this.pushConfigToWorker();
				if (db) {
					this.loadBaselinesForWorker();
				}
				this.logger?.infoSync('Rust anomaly worker thread started (IoT-anomaly)', { component: LOG_COMPONENT });
			} catch (err) {
				this.logger?.errorSync('Failed to start Rust anomaly worker — anomaly detection disabled', err instanceof Error ? err : new Error(String(err)), {
					component: LOG_COMPONENT,
				});
				this.anomalyWorker = null;
			}
		} else {
			this.logger?.warnSync('Rust anomaly engine not available — anomaly detection disabled', { component: LOG_COMPONENT });
		}

		this.logger?.debugSync('Anomaly detection service initialized', {
			component: LOG_COMPONENT,
			metricsConfigured: config.metrics.filter(m => m.enabled).length,
			methods: this.getUniqueDetectionMethods(),
			storageEnabled: !!this.storage,
			configuredMetrics: config.metrics.filter(m => m.enabled).map(m => m.name),
		});
	}

	/**
	* Process a new data point
	*/
	processDataPoint(dataPoint: DataPoint): void {
		this.recordMetricObservation(dataPoint);

		const sourceName = dataPoint.tags?.deviceName;
		if (sourceName && !this.observedSourceNames.has(sourceName)) {
			this.observedSourceNames.set(sourceName, dataPoint.protocol ?? '');
		}

		if (!this.enabled) return;
		const matchCtx: MetricMatchContext = {
			protocol: dataPoint.protocol,
			sourceName,
		};
		if (!this.isMetricConfigured(dataPoint.metric, matchCtx)) return;

		// Skip BAD quality data
		if (dataPoint.quality === 'BAD') {
			this.logger?.debugSync('Skipping BAD quality data point', {
				component: LOG_COMPONENT,
				metric: dataPoint.metric,
			});
			return;
		}

		if (dataPoint.simulationMeta?.simulatedAnomaly) {
			this.logger?.infoSync('Simulation data point received', {
				component: LOG_COMPONENT,
				metric: dataPoint.metric,
				value: dataPoint.value,
				pattern: dataPoint.simulationMeta.pattern,
			});
		}

		const metricConfig = this.getMetricConfig(dataPoint.metric, matchCtx);
		if (!metricConfig?.enabled) {
			const missingCount = (this.unconfiguredMetricLogCounts.get(dataPoint.metric) || 0) + 1;
			this.unconfiguredMetricLogCounts.set(dataPoint.metric, missingCount);

			if (missingCount <= 3 || missingCount % 50 === 0) {
				const sampleConfiguredMetrics = this.config.metrics
					.filter(m => m.enabled)
					.slice(0, 12)
					.map(m => m.name);

				this.logger?.debugSync('Ignoring datapoint - metric not configured', {
					component: LOG_COMPONENT,
					metric: dataPoint.metric,
					source: dataPoint.source,
					quality: dataPoint.quality,
					seenCount: missingCount,
					totalConfiguredMetrics: this.config.metrics.filter(m => m.enabled).length,
					sampleConfiguredMetrics,
				});
			}

			return; // Metric not configured for anomaly detection
		}

		if (!this.anomalyWorker) {
			this.logger?.warnSync('No anomaly worker available — dropping data point', {
				component: LOG_COMPONENT, metric: dataPoint.metric,
			});
			return;
		}

		try {
			this.anomalyWorker.sendBatch(JSON.stringify([{
				m: dataPoint.metric,
				v: dataPoint.value,
				ts: dataPoint.timestamp,
				did: dataPoint.deviceId || dataPoint.tags?.deviceId || '',
				ds: String(dataPoint.deviceState ?? dataPoint.rawDeviceState ?? dataPoint.tags?.deviceState ?? ''),
				q: dataPoint.quality,
				unit: dataPoint.unit,
				dn: dataPoint.tags?.deviceName,
			}]), dataPoint.tags?.deviceName || '', dataPoint.protocol || '');
		} catch (err) {
			this.logger?.errorSync('Worker sendBatch (processDataPoint) failed', err instanceof Error ? err : new Error(String(err)), {
				component: LOG_COMPONENT,
			});
		}
	}

	/**
	* Get the latest anomaly score for a metric
	* Returns undefined if metric has never been scored
	* Returns 0.0 if metric is normal or buffer is still building
	* Returns 0.0-1.0 based on maximum confidence from all detectors
	*/
	getAnomalyScore(metricName: string): number | undefined {
		if (this.anomalyScores.has(metricName)) {
			return this.anomalyScores.get(metricName);
		}
		return this.scoreByMetric.get(metricName);
	}

	/**
	* Get anomaly metadata for a metric (threshold, methods, sample count)
	* Used for ML training and debugging
	*/
	getAnomalyMetadata(metricName: string): { threshold: number; methods: string[]; samples: number } | undefined {
		if (this.anomalyMetadata.has(metricName)) {
			return this.anomalyMetadata.get(metricName);
		}
		return this.metadataByMetric.get(metricName);
	}

	/**
	* Get predictions for all tracked metrics
	* Returns forecast data including trend, predictedNext, confidence, and timeToThreshold
	*/
	getPredictions(): Record<string, unknown> | undefined {
		return undefined;
	}

	/**
	* Get metric configuration by name.
	*
	* Matching priority:
	*  1. Exact match on `m.name` (handles system metrics like "cpu_usage" and
	*     legacy pre-qualified names like "endpointUuid_level").
	*  2. Device-scoped match: a config entry with both `name` and `deviceName` set
	*     matches an incoming metric whose name is `"${deviceName}_${name}"`.
	*     e.g., { name: "level", deviceName: "Zone A-abc12345" } matches "Zone A-abc12345_level".
	*  3. Canonical metric fallback: strip the runtime prefixes from endpoint/system
	*     metric keys and retry with the bare metric name so env/default configs like
	*     "temperature" still apply to canonical keys.
	*/
	private getMetricConfig(metricName: string, context?: MetricMatchContext): MetricConfig | undefined {
		return selectMetricConfig(this.config.metrics, metricName, context);
	}

	/**
	* Get effective config for a metric by merging defaults with overrides
	* Used for per-datapoint anomaly detection with inheritance
	*
	* @param metricName - Metric identifier (e.g., "device_uuid_endpoint_datapoint")
	* @param override - Per-datapoint anomaly config (optional, can be partial)
	* @returns Effective MetricConfig with all fields populated
	*/
	public getEffectiveConfig(
		metricName: string,
		override?: Partial<{
			enabled: boolean;
			methods: DetectionMethod[];
			threshold: number;
			expectedRange: [number, number];
			windowSize: number;
			minConfidence: number;
		}>
	): MetricConfig {
		const defaults = this.config.defaults || {
			methods: ['mad'] as DetectionMethod[],
			threshold: 3.0,
			windowSize: 120,
			minSamples: 5
		};

		// Build effective config by merging defaults with overrides
		const effectiveConfig: MetricConfig = {
			name: metricName,
			enabled: override?.enabled !== undefined ? override.enabled : true,
			methods: override?.methods || defaults.methods,
			threshold: override?.threshold ?? defaults.threshold,
			windowSize: override?.windowSize ?? defaults.windowSize,
			expectedRange: override?.expectedRange,
			minConfidence: override?.minConfidence ?? 0.7,
		};

		return effectiveConfig;
	}

	/** Returns true when at least one metric is enabled for anomaly detection. */
	hasConfiguredMetrics(): boolean {
		return this.enabled && this.config.metrics.some(m => m.enabled);
	}

	/** Returns the current agent/device UUID used for canonical metric keys. */
	getDeviceUuid(): string | undefined {
		return this.deviceUuid;
	}

	getPreferredBufferContext(metricName: string): { sourceId: string; deviceState: CanonicalDeviceState } | undefined {
		let preferred:
			| { sourceId: string; deviceState: CanonicalDeviceState; sampleCount: number }
			| undefined;

		for (const [bufferKey, meta] of this.anomalyMetadata.entries()) {
			const parsed = this.parseBufferKey(bufferKey);
			if (parsed.metricName !== metricName) {
				continue;
			}

			if (!preferred || meta.samples > preferred.sampleCount) {
				preferred = {
					sourceId: parsed.sourceId,
					deviceState: parsed.deviceState,
					sampleCount: meta.samples,
				};
			}
		}

		if (!preferred) {
			return undefined;
		}

		return {
			sourceId: preferred.sourceId,
			deviceState: preferred.deviceState,
		};
	}

	isWarmingUp(): boolean {
		if (this.ruleActivatedAt.size === 0) return false;
		const now = Date.now();
		for (const activatedAt of this.ruleActivatedAt.values()) {
			if (now - activatedAt < this.warmupPeriodMs) return true;
		}
		return false;
	}

	hasEnabledRules(): boolean {
		return this.config.metrics.some(m => m.enabled);
	}

	private isMetricWarmingUp(metricName: string): boolean {
		const activatedAt = this.ruleActivatedAt.get(metricName);
		if (activatedAt === undefined) return false;
		return (Date.now() - activatedAt) < this.warmupPeriodMs;
	}

	hasRustEngine(): boolean {
		return !!this.anomalyWorker;
	}

	hasNativeFeedBatch(): boolean {
		return !!this.anomalyWorker;
	}

	/** Returns true when the given canonical metric key is configured and enabled. */
	isMetricConfigured(metricName: string, context?: MetricMatchContext): boolean {
		const cfg = this.getMetricConfig(metricName, context);
		return !!(cfg?.enabled);
	}

	/**
	* Get all unique detection methods across metrics
	*/
	private getUniqueDetectionMethods(): DetectionMethod[] {
		const methods = new Set<DetectionMethod>();
		for (const metric of this.config.metrics) {
			if (metric.enabled) {
				metric.methods.forEach(m => methods.add(m));
			}
		}
		return Array.from(methods);
	}


	/**
	* Get all currently tracked metrics with their live anomaly scores.
	* Uses the internal parseBufferKey so callers don't need to know the key format.
	*/
	getTrackedMetrics(): Array<{ metricName: string; deviceState: CanonicalDeviceState; sourceId: string; score: number }> {
		const results: Array<{ metricName: string; deviceState: CanonicalDeviceState; sourceId: string; score: number }> = [];
		for (const [bufferKey, score] of this.anomalyScores.entries()) {
			const parsed = this.parseBufferKey(bufferKey);
			results.push({ ...parsed, score });
		}
		return results;
	}

	/**
	* Baseline collection progress per metric — samples buffered so far vs. the
	* metric's own configured windowSize (buffers are only created for metrics
	* that are configured+enabled, so getMetricConfig() is always the metric's
	* real windowSize here, not a fallback). Lets the admin UI show "N of M
	* samples collected" for a newly-added rule instead of the metric simply
	* not appearing anywhere until saveBaselines() first persists it.
	*/
	getBaselineProgress(): Array<{
		metricName: string;
		deviceState: CanonicalDeviceState;
		deviceId: string;
		bufferSize: number;
		windowSize: number;
		configName?: string;
	}> {
		const results: Array<{
			metricName: string; deviceState: CanonicalDeviceState; deviceId: string;
			bufferSize: number; windowSize: number; configName?: string;
		}> = [];

		for (const [bufferKey, meta] of this.anomalyMetadata.entries()) {
			const parsed = this.parseBufferKey(bufferKey);
			const ruleName = this.bufferRuleMap.get(bufferKey);
			const metricConfig = ruleName
				? this.config.metrics.find(m => m.name === ruleName)
				: this.getMetricConfig(parsed.metricName);
			if (metricConfig && !metricConfig.enabled) continue;
			const windowSize = metricConfig?.windowSize ?? this.config.defaults?.windowSize ?? 120;
			results.push({ metricName: parsed.metricName, deviceState: parsed.deviceState, deviceId: parsed.sourceId, bufferSize: meta.samples, windowSize, configName: ruleName || metricConfig?.name });
		}

		return results;
	}

	/**
	* Record a data point in the local metric catalog.
	* Called for EVERY data point — before any anomaly filtering — so the catalog
	* reflects all metrics flowing through the agent, not just configured ones.
	*/
	private recordMetricObservation(dataPoint: DataPoint): void {
		if (!dataPoint.metric?.trim()) return;
		const sourceId = resolveDataPointSourceId(dataPoint);
		const key = AnomalyDetectionService.observedMetricsKey(dataPoint.metric, sourceId);
		const existing = this.observedMetrics.get(key);
		if (existing) {
			existing.lastSeenAt = dataPoint.timestamp;
			existing.pendingCount++;
			if (!existing.protocol && dataPoint.protocol) existing.protocol = dataPoint.protocol;
			if (!existing.unit && dataPoint.unit) existing.unit = dataPoint.unit;
		} else {
			this.observedMetrics.set(key, {
				name: dataPoint.metric,
				sourceId,
				source: dataPoint.tags?.deviceName || dataPoint.source,
				protocol: dataPoint.protocol,
				unit: dataPoint.unit || undefined,
				lastSeenAt: dataPoint.timestamp,
				pendingCount: 1,
			});
		}
	}

	/**
	* Load the metric catalog from SQLite on startup.
	*/
	private async loadObservedMetricsFromDb(): Promise<void> {
		if (!this.db) return;
		try {
			const rows = this.db.prepare(
				`SELECT name, device_id, source, protocol, unit, last_seen_at
				   FROM observed_metrics
				  ORDER BY last_seen_at DESC
				  LIMIT 5000`,
			).all() as Array<{ name: string; device_id: string; source: string; protocol: string | null; unit: string | null; last_seen_at: number }>;

			for (const row of rows) {
				// Only seed if not already observed since startup
				const key = AnomalyDetectionService.observedMetricsKey(row.name, row.device_id);
				if (!this.observedMetrics.has(key)) {
					this.observedMetrics.set(key, {
						name: row.name,
						sourceId: row.device_id,
						source: row.source,
						protocol: row.protocol ?? undefined,
						unit: row.unit ?? undefined,
						lastSeenAt: row.last_seen_at,
						pendingCount: 0,
					});
				}
			}
			this.logger?.debugSync('Loaded metric catalog from DB', {
				component: LOG_COMPONENT,
				count: rows.length,
			});
		} catch {
			// Table may not exist yet on first run before migration
		}
	}

	/**
	* Flush in-memory metric catalog observations to SQLite.
	* Runs on the same 5-minute cycle as baseline saves.
	*/
	private async saveObservedMetrics(): Promise<void> {
		if (!this.db || this.observedMetrics.size === 0) return;
		try {
			const upsert = this.db.prepare(`
				INSERT INTO observed_metrics (name, device_id, source, protocol, unit, last_seen_at, observation_count, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(name, device_id) DO UPDATE SET
					last_seen_at      = MAX(last_seen_at, excluded.last_seen_at),
					observation_count = observation_count + excluded.observation_count,
					protocol          = COALESCE(protocol, excluded.protocol),
					unit              = COALESCE(unit, excluded.unit)
			`);
			this.db.exec('BEGIN');
			try {
				for (const entry of this.observedMetrics.values()) {
					if (entry.pendingCount === 0) continue;
					upsert.run(
						entry.name,
						entry.sourceId,
						entry.source,
						entry.protocol ?? null,
						entry.unit ?? null,
						entry.lastSeenAt,
						entry.pendingCount,
						entry.lastSeenAt,
					);
					entry.pendingCount = 0;
				}
				this.db.exec('COMMIT');
			} catch (txErr) {
				this.db.exec('ROLLBACK');
				throw txErr;
			}
		} catch (err) {
			this.logger?.debugSync('Failed to flush metric catalog', {
				component: LOG_COMPONENT,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	/**
	* Return all metrics ever observed by this agent (loaded from SQLite on startup,
	* updated in-memory as data flows through).
	* Used by the admin UI metric picker and GET /v1/anomaly/points.
	*/
	getObservedMetrics(): Array<{
		name: string;
		sourceId: string;
		source: string;
		protocol?: string;
		unit?: string;
		lastSeenAt: number;
	}> {
		return Array.from(this.observedMetrics.values()).map(({ pendingCount: _, ...rest }) => rest);
	}

	getObservedSourceNames(): Array<{ name: string; protocol: string }> {
		return Array.from(this.observedSourceNames.entries())
			.map(([name, protocol]) => ({ name, protocol }))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	/**
	* Get current configuration
	*/
	getConfig(): AnomalyConfig {
		return this.config;
	}

	/**
	* Get all tracked anomaly scores keyed by buffer key (metric::state::deviceId)
	*/
	getAllAnomalyScores(): Record<string, number> {
		const result: Record<string, number> = {};
		for (const [key, score] of this.anomalyScores.entries()) {
			result[key] = score;
		}
		return result;
	}

	/**
	* Get service statistics
	*/
	getStats() {
		const uniqueMetrics = new Set(
			Array.from(this.anomalyScores.keys()).map(k => this.parseBufferKey(k).metricName)
		);
		// Per-rule warm-up: find the latest activation across all rules
		const now = Date.now();
		let maxWarmupRemaining = 0;
		for (const activatedAt of this.ruleActivatedAt.values()) {
			const remaining = Math.max(0, this.warmupPeriodMs - (now - activatedAt));
			if (remaining > maxWarmupRemaining) maxWarmupRemaining = remaining;
		}
		const eventCounts = AgentEventModel.countBySeverity('anomaly');
		return {
			enabled: this.enabled,
			metricsTracked: uniqueMetrics.size,
			stateBucketsTracked: this.anomalyScores.size,
			alertQueueSize: eventCounts.total,
			criticalAlerts: eventCounts.critical,
			warningAlerts: eventCounts.warning,
			infoAlerts: eventCounts.info,
			inWarmup: maxWarmupRemaining > 0,
			warmupRemainingMs: maxWarmupRemaining,
		};
	}


	private pushConfigToWorker(): void {
		if (!this.anomalyWorker) return;
		try {
			const configs = this.config.metrics.map(m => ({
				name: m.name,
				deviceName: m.deviceName ?? null,
				scope: m.scope ?? null,
				sourcePattern: m.sourcePattern ?? null,
				protocolPattern: m.protocolPattern ?? null,
				enabled: m.enabled,
				methods: m.methods,
				threshold: m.threshold,
				windowSize: m.windowSize,
				expectedRange: m.expectedRange ?? null,
				minConfidence: m.minConfidence ?? null,
				cooldownMs: m.cooldownMs ?? null,
				madEpsilon: m.madEpsilon ?? null,
				madRelativeEpsilon: m.madRelativeEpsilon ?? null,
				stdDevEpsilon: m.stdDevEpsilon ?? null,
				stdDevRelativeEpsilon: m.stdDevRelativeEpsilon ?? null,
				seasonality: m.seasonality ?? null,
				fusion: m.fusion ?? null,
				temporal: m.temporal ?? null,
			}));
			this.anomalyWorker.updateConfig(JSON.stringify(configs));
		} catch (err) {
			this.logger?.warnSync('Failed to push config to anomaly worker', {
				component: LOG_COMPONENT,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	private handleWorkerResult(resultJson: string): void {
		try {
			const result = JSON.parse(resultJson) as {
				scores: Record<string, number>;
				metadata: Record<string, { threshold: number; methods: string[]; samples: number; configName?: string }>;
				alerts: Array<{
					method: string;
					metric: string;
					value: number;
					deviceState: string;
					deviceId: string;
					severity: string;
					severityReason: string;
					confidence: number;
					deviation: number;
					expectedRange: [number, number];
					message: string;
					baselineSource?: string;
					effectiveThreshold?: number;
					recentValues: number[];
					baselineMean: number;
					baselineStdDev: number;
					trend: string;
					windowSize: number;
				}>;
				predictions: Record<string, {
					current: number;
					predictedNext: number;
					trend: string;
					trendStrength: number;
					confidence: number;
					timeToThreshold?: {
						threshold: number;
						estimatedSeconds: number;
						direction: string;
					};
				}>;
			};

			for (const [key, score] of Object.entries(result.scores)) {
				this.updateScoreIndex(key, score);
			}
			for (const [key, meta] of Object.entries(result.metadata)) {
				this.updateMetadataIndex(key, meta);
				if (meta.configName) {
					this.bufferRuleMap.set(key, meta.configName);
				}
			}

			for (const alert of result.alerts) {
				// Resolve rule name from metadata — buffer keys are metric::timeSlot
				let ruleName = alert.metric;
				for (const [key, meta] of Object.entries(result.metadata)) {
					if (meta.configName && key.startsWith(alert.metric + '::')) {
						ruleName = meta.configName;
						break;
					}
				}
				if (this.isMetricWarmingUp(ruleName)) {
					this.logger?.debugSync('Suppressing alert during warm-up', {
						component: LOG_COMPONENT,
						metric: alert.metric,
						rule: ruleName,
					});
					continue;
				}

				this.logger?.warnSync('Anomaly detected (worker thread)', {
					component: LOG_COMPONENT,
					metric: alert.metric,
					deviceState: alert.deviceState,
					value: alert.value,
					method: alert.method,
					severity: alert.severity,
					confidence: alert.confidence,
					deviation: alert.deviation,
				});

				const event: AnomalyEvent = {
					agentUuid: this.deviceUuid || 'unknown',
					deviceName: this.deviceName || 'Agent System',
					deviceType: this.deviceType || 'system',
					deviceState: alert.deviceState as CanonicalDeviceState,
					metric: alert.metric,
					timestampMs: Date.now(),
					windowStartMs: Date.now() - (alert.windowSize * 20000),
					windowEndMs: Date.now(),
					observedValue: alert.value,
					baseline: {
						median: 0,
						mean: alert.baselineMean,
						stdDev: alert.baselineStdDev,
						sampleCount: alert.windowSize,
						method: alert.method as DetectionMethod,
						source: (alert.baselineSource as 'buffer' | 'database') || 'buffer',
					},
					anomalyScore: alert.confidence,
					confidence: alert.confidence,
					severity: alert.severity as AnomalySeverity,
					severityReason: alert.severityReason,
					triggeredBy: [alert.method as DetectionMethod],
					suppressed: false,
					expectedRange: alert.expectedRange,
					deviation: alert.deviation,
					fingerprint: '',
					cooldownSec: 30,
					firstSeen: Date.now(),
					consecutiveCount: 1,
					eventCount: 1,
				};

				this.options.onAnomalyDetected?.(event);

				if (this.config.alerts.mqtt && this.alertMqttClient?.isConnected()) {
					const alertTopic = this.config.alerts.alertTopic || 'iotistica/alerts/anomaly';
					const alertPayload = Buffer.from(JSON.stringify(event));
					this.alertMqttClient.publish(alertTopic, alertPayload, { qos: 1, destinationTopic: alertTopic }).catch((error: unknown) => {
						this.logger?.errorSync('Failed to publish anomaly event to MQTT destination', error as Error, {
							component: LOG_COMPONENT, metric: event.metric, topic: alertTopic,
						});
					});
				}

				if (this.config.alerts.cloud && this.mqttManager?.isConnected() && this.deviceUuid) {
					const topic = this.options.buildTopic?.(this.deviceUuid, 'events', 'anomaly');
					if (topic) {
						const msgIdGen = this.mqttManager.getMessageIdGenerator?.();
						const msgId = msgIdGen?.generate();
						const enrichedEvent = msgId ? { ...event, msgId } : event;
						const payload: MqttPayload = { format: 'json', data: enrichedEvent };
						this.mqttManager.publish(topic, payload, { qos: 1, retain: false }).catch((error: unknown) => {
							this.logger?.errorSync('Failed to publish anomaly event to cloud MQTT', error as Error, {
								component: LOG_COMPONENT, metric: event.metric, topic,
							});
						});
					}
				}
			}
		} catch (err) {
			this.logger?.errorSync('Failed to handle worker result', err instanceof Error ? err : new Error(String(err)), {
				component: LOG_COMPONENT,
			});
		}
	}

	private handleWorkerExport(exportJson: string): void {
		try {
			const exports = JSON.parse(exportJson) as Record<string, {
				mean: number;
				stdDev: number;
				median: number;
				mad: number;
				sampleCount: number;
			}>;

			const now = Date.now();
			for (const [key, stats] of Object.entries(exports)) {
				const { metricName, deviceState, sourceId, timeSlot } = this.parseBufferKey(key);
				this.storage?.storeBaselineFromStats(
					metricName, stats, now, timeSlot, null, deviceState, sourceId,
				).catch((err) => {
					this.logger?.errorSync('[Anomaly] storeBaselineFromStats failed', err instanceof Error ? err : new Error(String(err)), {
						component: LOG_COMPONENT,
						metricName,
						bufferKey: key,
					});
				});
			}

			this.logger?.infoSync('[Anomaly] Worker baseline export saved', {
				component: LOG_COMPONENT,
				count: Object.keys(exports).length,
			});
		} catch (err) {
			this.logger?.errorSync('Failed to handle worker export', err instanceof Error ? err : new Error(String(err)), {
				component: LOG_COMPONENT,
			});
		}
	}

	private loadBaselinesForWorker(): void {
		if (!this.anomalyWorker) return;
		try {
			const db = getDatabase();
			const rows = db.prepare(
				`SELECT metric, device_state, device_id, time_slot, mean, std_dev, median, mad, sample_count
				 FROM anomaly_baselines
				 WHERE sample_count >= 5
				 ORDER BY calculated_at DESC`,
			).all() as Array<{
				metric: string; device_state: string; device_id: string; time_slot: number;
				mean: number | null; std_dev: number | null; median: number | null; mad: number | null;
				sample_count: number;
			}>;

			const baselines: Record<string, { mean: number; stdDev: number; median: number; mad: number; sampleCount: number }> = {};
			for (const row of rows) {
				const key = `${row.metric}::${row.time_slot}`;
				if (baselines[key]) continue;
				baselines[key] = {
					mean: row.mean ?? 0,
					stdDev: row.std_dev ?? 0,
					median: row.median ?? 0,
					mad: row.mad ?? 0,
					sampleCount: row.sample_count,
				};
			}

			this.anomalyWorker.loadBaselines(JSON.stringify(baselines));
			this.logger?.infoSync('[Anomaly] Loaded baselines from DB via JS bridge', {
				component: LOG_COMPONENT,
				count: Object.keys(baselines).length,
			});
		} catch (err) {
			this.logger?.errorSync('[Anomaly] Failed to load baselines for worker', err instanceof Error ? err : new Error(String(err)), {
				component: LOG_COMPONENT,
			});
		}
	}

	/**
	 * Process a batch of lightweight feed readings through the Rust engine.
	 * Replaces the old per-point processDataPoint + flushBatch path.
	 */
	processFeedBatchNative(
		readings: Array<{m: string; v: number; ts: number; did: string; ds: string; q?: string; w?: boolean; src?: string; unit?: string; dn?: string}>,
		sourceName: string,
		protocol: string,
	): void {
		if (readings.length === 0) return;

		// Record observed metrics on the JS side (lightweight — avoids round-tripping
		// 2000 ObservedMetric structs through Rust JSON serialization every batch)
		const ts = Date.now();
		for (const r of readings) {
			const key = AnomalyDetectionService.observedMetricsKey(r.m, r.did);
			const existing = this.observedMetrics.get(key);
			if (existing) {
				existing.lastSeenAt = ts;
				existing.pendingCount++;
			} else {
				this.observedMetrics.set(key, {
					name: r.m,
					sourceId: r.did,
					source: r.dn || sourceName,
					protocol: protocol || undefined,
					unit: r.unit,
					lastSeenAt: ts,
					pendingCount: 1,
				});
			}
			const srcName = r.dn || sourceName;
			if (srcName && protocol && !this.observedSourceNames.has(srcName)) {
				this.observedSourceNames.set(srcName, protocol);
			}
		}

		if (!this.anomalyWorker) {
			this.logger?.warnSync('No anomaly worker available — dropping feed batch', {
				component: LOG_COMPONENT, readingCount: readings.length,
			});
			return;
		}

		try {
			this.anomalyWorker.sendBatch(JSON.stringify(readings), sourceName, protocol);
		} catch (err) {
			this.logger?.errorSync('[Anomaly] sendBatch FAILED', err instanceof Error ? err : new Error(String(err)), {
				component: LOG_COMPONENT,
				readingCount: readings.length,
				sourceName,
			});
		}
	}

	/**
	* Enable/disable detection
	*/
	setEnabled(enabled: boolean): void {
		this.enabled = enabled;
		this.logger?.infoSync(`Anomaly detection ${enabled ? 'enabled' : 'disabled'}`, {
			component: LOG_COMPONENT,
		});
	}

	/**
	 * Initialize (or reinitialize) the alert MQTT client from a destination record.
	 */
	private async initAlertMqttClient(destinationId: number): Promise<void> {
		if (this.alertMqttClient) {
			await this.alertMqttClient.disconnect().catch(() => undefined);
			this.alertMqttClient = undefined;
		}

		const record = this.options.getAlertDestination?.(destinationId);
		if (record?.type !== 'mqtt') {
			this.logger?.warnSync('Alert destination not found or not MQTT type', {
				component: LOG_COMPONENT,
				destinationId,
			});
			return;
		}

		const client = this.options.createAlertMqttClient?.(
			record.config_json,
			this.deviceUuid,
			'anomaly-alerts',
			this.logger,
		) ?? null;
		if (!client) {
			this.logger?.warnSync('Failed to create alert MQTT client — invalid destination config', {
				component: LOG_COMPONENT,
				destinationId,
			});
			return;
		}

		this.alertMqttClient = client;
		this.alertDestinationId = destinationId;

		await client.connect();
		this.logger?.infoSync('Alert MQTT client connected', {
			component: LOG_COMPONENT,
			destinationId,
			destination: record.name,
		});
	}

	/**
	* Stop and cleanup anomaly detection service
	*/
	stop(): void {
		this.enabled = false;

		// Stop baseline save timer
		if (this.baselineSaveTimer) {
			(globalThis as any).clearInterval(this.baselineSaveTimer);
			this.baselineSaveTimer = undefined;
		}

		// Stop storage service
		if (this.storage) {
			this.storage.stop();
			this.storage = undefined;
		}

		// Stop anomaly worker thread
		if (this.anomalyWorker) {
			try {
				this.anomalyWorker.stop();
				this.logger?.infoSync('Anomaly worker thread stopped', { component: LOG_COMPONENT });
			} catch (err) {
				this.logger?.warnSync('Error stopping anomaly worker', {
					component: LOG_COMPONENT,
					error: err instanceof Error ? err.message : String(err),
				});
			}
			this.anomalyWorker = null;
		}

		// Disconnect alert MQTT client if active
		if (this.alertMqttClient) {
			this.alertMqttClient.disconnect().catch(() => undefined);
			this.alertMqttClient = undefined;
		}

		this.logger?.infoSync('Anomaly detection service stopped and cleaned up', {
			component: LOG_COMPONENT,
		});
	}

	/**
	* Update configuration
	*/
	updateConfig(config: Partial<AnomalyConfig>): void {
		this.config = { ...this.config, ...config };

		// Reconnect alert MQTT client if the destination changed
		const newDestId = config.alerts?.alertDestinationId;
		if (newDestId !== undefined && newDestId !== this.alertDestinationId) {
			if (newDestId) {
				this.initAlertMqttClient(newDestId).catch((err: unknown) => {
					this.logger?.errorSync('Failed to reinit alert MQTT client', err as Error, {
						component: LOG_COMPONENT,
					});
				});
			} else {
				this.alertMqttClient?.disconnect().catch(() => undefined);
				this.alertMqttClient = undefined;
				this.alertDestinationId = undefined;
			}
		}

		// Sync runtime detection flag so the UI "Enabled" toggle takes effect immediately.
		// Without this, processDataPoint() always checks this.enabled (not this.config.enabled)
		// and the toggle would save to DB but never change runtime behaviour.
		if (config.enabled !== undefined) {
			this.enabled = config.enabled;
			this.logger?.infoSync(`Anomaly detection ${config.enabled ? 'enabled' : 'disabled'} via config update`, {
				component: LOG_COMPONENT,
			});
		}

		// Track activation time for newly added metric rules
		if (config.metrics) {
			const now = Date.now();
			for (const m of config.metrics) {
				if (m.enabled && !this.ruleActivatedAt.has(m.name)) {
					this.ruleActivatedAt.set(m.name, now);
					this.logger?.infoSync('Warm-up started for new metric rule', {
						component: LOG_COMPONENT,
						metric: m.name,
						warmupMs: this.warmupPeriodMs,
					});
				}
			}
			// Clean up activation records for removed rules
			for (const name of this.ruleActivatedAt.keys()) {
				if (!config.metrics.some(m => m.name === name)) {
					this.ruleActivatedAt.delete(name);
				}
			}
		}

		// Remove in-memory state for metrics no longer present in configuration.
		// This avoids stale buffers/scores after dashboard metric deletions.
		// IMPORTANT: use getMetricConfig() (same fuzzy matching as processDataPoint) rather
		// than a plain Set lookup. Buffer keys always carry the canonical incoming name
		// (e.g. "{agentUuid}_{endpointUuid}_temperature") while config entries may store
		// bare names ("temperature"). A Set check would falsely prune those buffers every
		// time the config is saved, wiping accumulated samples needlessly.
		const hasBroadRules = this.config.metrics.some(
			(m) => m.enabled && (m.scope === 'source' || m.scope === 'protocol'),
		);
		let prunedMetrics = 0;
		if (!hasBroadRules) {
			for (const bufferKey of Array.from(this.anomalyScores.keys())) {
				const { metricName } = this.parseBufferKey(bufferKey);
				if (!this.getMetricConfig(metricName)) {
					this.bufferRuleMap.delete(bufferKey);
					this.anomalyScores.delete(bufferKey);
					this.anomalyMetadata.delete(bufferKey);
					this.scoreByMetric.delete(metricName);
					this.metadataByMetric.delete(metricName);
					this.unconfiguredMetricLogCounts.delete(metricName);
					prunedMetrics++;
				}
			}
		}

		// Update storage retention if changed (default to 30 if not specified)
		if (this.storage && config.storage?.retention !== undefined) {
			this.storage.updateRetention(config.storage.retention);
		}

		if (this.storage && (
			config.storage?.eventRetentionDays !== undefined ||
			config.storage?.incidentRetentionDays !== undefined ||
			config.storage?.alertRetentionDays !== undefined
		)) {
			this.storage.updateRecordRetention({
				eventRetentionDays: config.storage?.eventRetentionDays,
				incidentRetentionDays: config.storage?.incidentRetentionDays,
				alertRetentionDays: config.storage?.alertRetentionDays,
			});
		}

		this.pushConfigToWorker();

		this.logger?.infoSync('Anomaly detection configuration updated', {
			component: LOG_COMPONENT,
			prunedMetrics,
		});
	}

	/**
	* Start periodic baseline saving
	*/
	private startPeriodicBaselineSave(): void {
		if (!this.storage) return;

		this.baselineSaveTimer = (globalThis as any).setInterval(() => {
			this.saveBaselines();
		}, this.baselineSaveIntervalMs);

		this.logger?.infoSync('Started periodic baseline saving', {
			component: LOG_COMPONENT,
			interval_hours: this.baselineSaveIntervalMs / (60 * 60 * 1000),
		});
	}

	/**
	* Check if sufficient baselines exist and skip warm-up if so
	* This prevents repeated 15-minute alert blackouts after agent restarts
	*/
	private async checkAndSkipWarmupIfBaselinesExist(): Promise<void> {
		if (!this.storage) return;

		// Get list of enabled metrics from config
		const enabledMetrics = this.config.metrics
			.filter(m => m.enabled)
			.map(m => m.name);

		if (enabledMetrics.length === 0) return;

		// Check if baselines exist for most metrics (80% coverage with 30+ samples each)
		// Coverage calculation automatically excludes never-collected metrics (e.g., cpu_temp on Windows)
		const { hasCoverage, coveragePercent, metricsWithBaselines } = await this.storage.checkBaselineCoverage(
			enabledMetrics,
			30, // minSamples (30 samples = ~2.5 min at 5sec intervals)
			0.8  // minCoveragePercent (80% of collectible metrics must have baselines)
		);

		if (hasCoverage) {
			// Sufficient baselines exist — skip warm-up for metrics that have coverage
			const expired = Date.now() - this.warmupPeriodMs;
			for (const name of enabledMetrics) {
				this.ruleActivatedAt.set(name, expired);
			}
			this.logger?.infoSync('Skipping warm-up period - sufficient baselines exist', {
				component: LOG_COMPONENT,
				coveragePercent: (coveragePercent * 100).toFixed(1) + '%',
				metricsWithBaselines,
				totalMetrics: enabledMetrics.length,
				warmupPeriodMs: this.warmupPeriodMs,
			});
		} else {
			this.logger?.infoSync('Warm-up period active - insufficient baseline coverage', {
				component: LOG_COMPONENT,
				coveragePercent: (coveragePercent * 100).toFixed(1) + '%',
				metricsWithBaselines,
				totalMetrics: enabledMetrics.length,
				warmupPeriodMs: this.warmupPeriodMs,
				remainingMinutes: Math.ceil(this.warmupPeriodMs / 60000),
			});
		}
	}

	/**
	* Save current statistical baselines to database
	* Public for manual triggering and testing
	*/
	async saveBaselines(): Promise<void> {
		await this.saveObservedMetrics();

		if (!this.storage) {
			this.logger?.warnSync('Cannot save baselines - storage not initialized', {
				component: LOG_COMPONENT,
			});
			return;
		}

		if (this.anomalyWorker) {
			try {
				this.anomalyWorker.requestExport();
			} catch (err) {
				this.logger?.errorSync('[Anomaly] Failed to request baseline export from worker', err instanceof Error ? err : new Error(String(err)), {
					component: LOG_COMPONENT,
				});
			}
		}
	}

	/**
	* Reset every in-memory buffer, plus their cached scores/metadata, so live
	* detection relearns from scratch. This is the in-memory counterpart to
	* deleting the persisted baselines table — without it, clearing the DB rows
	* only wiped the displayed snapshot while the live buffer (what detection
	* actually scores against, per DetectionResult.baselineSource) kept
	* accumulating unchanged, silently undoing the "reset" within one periodic
	* save cycle. Public for the admin UI's "Clear all" action on the Baselines tab.
	*/
	clearBaselines(): void {
		if (this.anomalyWorker) {
			try { this.anomalyWorker.clear(); } catch { /* intentional */ }
		}

		const count = this.anomalyScores.size;
		this.anomalyScores.clear();
		this.anomalyMetadata.clear();
		this.bufferRuleMap.clear();
		this.scoreByMetric.clear();
		this.metadataByMetric.clear();

		this.logger?.infoSync('Cleared all anomaly state', {
			component: LOG_COMPONENT,
			count,
		});
	}

	/**
	* Get storage service (for external queries)
	*/
	getStorage(): AnomalyStorageService | undefined {
		return this.storage;
	}

	/**
	* Set profile for a metric pattern (e.g., set 'Generic' for 'modbus_slave_%' metrics)
	* @param metricPattern - Metric pattern (e.g., 'modbus_slave_1', 'modbus_slave_%')
	* @param profile - Profile identifier (e.g., 'Generic', 'COMAP')
	*/
	setProfileForMetrics(metricPattern: string, profile: string): void {
		this.metricProfiles.set(metricPattern, profile);

		this.logger?.infoSync('Profile set for metric pattern', {
			component: LOG_COMPONENT,
			metricPattern,
			profile,
		});
	}

	/**
	* Handle profile change - reset in-memory buffers for fresh baseline learning
	*
	* NOTE: Database baselines are NOT filtered by profile (profile is metadata only)
	* If you change simulator scenarios, manually clear anomaly_baselines table to avoid
	* mixing baselines from different data distributions:
	*   DELETE FROM anomaly_baselines WHERE metric LIKE 'modbus_%';
	*
	* @param newProfile - New profile identifier (metadata only)
	* @param metricPattern - Pattern to match metrics (e.g., 'modbus_slave_%')
	*/
	handleProfileChange(newProfile: string, metricPattern: string = 'modbus_%'): void {
		this.logger?.infoSync('Handling profile change', {
			component: LOG_COMPONENT,
			newProfile,
			metricPattern,
		});

		// Clear in-memory state for matching metrics so the worker relearns from scratch.
		// Database baselines are preserved — filtered by profile when queried.
		const clearedKeys: string[] = [];
		const regex = new RegExp(metricPattern.replace(/%/g, '.*'));

		for (const bufferKey of Array.from(this.anomalyScores.keys())) {
			const { metricName } = this.parseBufferKey(bufferKey);
			if (regex.test(metricName)) {
				this.anomalyScores.delete(bufferKey);
				this.anomalyMetadata.delete(bufferKey);
				this.scoreByMetric.delete(metricName);
				this.metadataByMetric.delete(metricName);
				clearedKeys.push(bufferKey);
			}
		}

		if (this.anomalyWorker) {
			try { this.anomalyWorker.clear(); } catch { /* intentional */ }
		}

		this.logger?.infoSync('Reset anomaly state for new profile', {
			component: LOG_COMPONENT,
			newProfile,
			clearedKeys,
			count: clearedKeys.length,
			note: 'Historical baselines preserved in database',
		});

		// Update profile mapping
		this.metricProfiles.set(metricPattern, newProfile);
	}

	private parseBufferKey(bufferKey: string): { metricName: string; deviceState: CanonicalDeviceState; sourceId: string; timeSlot: number } {
		return decodeBufferKey(bufferKey);
	}

	private updateScoreIndex(bufferKey: string, score: number): void {
		this.anomalyScores.set(bufferKey, score);
		const { metricName } = this.parseBufferKey(bufferKey);
		const existing = this.scoreByMetric.get(metricName);
		if (existing === undefined || score > existing) {
			this.scoreByMetric.set(metricName, score);
		}
	}

	private updateMetadataIndex(bufferKey: string, meta: { threshold: number; methods: string[]; samples: number }): void {
		this.anomalyMetadata.set(bufferKey, meta);
		const { metricName } = this.parseBufferKey(bufferKey);
		this.metadataByMetric.set(metricName, meta);
	}

}
