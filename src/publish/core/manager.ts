import { EventEmitter } from 'events';
import { getHeapStatistics } from 'v8';
import { agentTopic } from '../../mqtt/topics.js';
import type { Protocol } from '../../plugins/protocol.js';
import type { DeviceConfig, DriftOptions, MqttConnection, Logger, DeviceStats, IPublishClient, IPublishPlugin } from './types.js';
import { DeviceState, normalizeTarget } from './types.js';
import { AnomalyFeed } from '../anomaly/feed.js';
import { AnomalyEnricher } from '../anomaly/enrich.js';
import { PayloadCompressor } from './compress.js';
import type { CompressorOptions, CompressionInfo } from './compress.js';
import { compressionToOpts } from './compress.js';
import { MessageBatcher } from './batch.js';
import { SocketConnection } from './socket.js';
import { PublishStats } from './stats.js';
import { HeartbeatManager } from './heartbeat.js';
import { PayloadChunker } from './payload-chunker.js';
import { QuarantineStore } from './quarantine-store.js';
import { PublishFormatter } from '../../core/rust-publish-formatter.js';
import type { BatchConfig } from '../../core/rust-publish-formatter.js';
import { createHash } from 'crypto';
import { isProLicensed } from '../../licensing/runtime.js';
import { SchemaDriftDetector } from '../../analytics/schema-drift/index.js';
import type { DriftAlertEvent } from '../../analytics/schema-drift/index.js';
import { SchemaDriftModel } from '../../db/models/schema-drift.model.js';
import { SchemaDriftRuleModel } from '../../db/models/schema-drift-rule.model.js';
import type { AgentEventInput } from '../../events/types.js';
import type { DictionaryManager } from '../../mqtt/dictionary.js';
import type { PublishDestinationInfo, PublishBatchItem } from './types.js';
import { MlDatasetModel, PublishDestinationsModel, PublishSubscriptionsModel } from '../../db/models/index.js';
import type { MlDatasetRecord, PublisherRecord, PublishSubscriptionRecord, PublishSubscriptionRoute } from '../../db/models/index.js';
import { activityMonitor } from './activity-monitor.js';
import { LogComponents } from '../../logging/types.js';
import { cleanDriftFieldName, prettifyDriftDeviceId, cleanProtocolPipeName, stripFieldDevicePrefix } from '../../db/models/drift-labels.js';
import { buildCompactIssueCodes } from '../../quality/index.js';
import type { DataQuality } from '../../quality/index.js';
import type { PointIdentity } from '../../points/index.js';

const DESTINATION_HEALTH_INTERVAL_MS = 60_000;
const RECONNECT_FORCE_AFTER_MS = 10 * 60_000;

// Adaptive batch safety limits (calculated once at module load)
const MAX_BATCH_MESSAGES = 10000;
const MAX_BATCH_BYTES = (() => {
	const heapLimit = getHeapStatistics().heap_size_limit;
	return Math.min(10 * 1024 * 1024, Math.floor(heapLimit * 0.05));
})();

// Phase 6-R2: Queue monitoring and hard limits for backpressure
const QUEUE_HARD_LIMIT_BYTES = 100 * 1024 * 1024;      // 100 MB absolute maximum
const QUEUE_PAUSE_THRESHOLD_BYTES = 50 * 1024 * 1024;  // 50 MB warning threshold

// Max IPC messages per publish cycle — prevents the snowball effect where
// unbounded take() drains ALL accumulated messages, causing each cycle to
// take longer and accumulate even more for the next one.
const MAX_MESSAGES_PER_CYCLE = 50;
// Hard ceiling on batcher backlog — sheds oldest messages beyond this to
// prevent heap exhaustion when publish can't keep up with production rate.
// 500 msgs × ~250KB ≈ 125MB — well within Node.js heap limits.
const MAX_BACKLOG_MESSAGES = 500;
const QUEUE_RESUME_THRESHOLD_BYTES = 10 * 1024 * 1024; // 10 MB resume threshold
const QUEUE_CHECK_INTERVAL_MS = 1000;                   // Check every 1 second

// A single publish batch (one MessageBatcher flush) only carries whichever
// readings happened to arrive before the flush fired — for a multi-device
// pipe (e.g. one BACnet endpoint fanning in dozens of devices) that's a
// rotating slice of the fleet, not a full schema snapshot. Accumulate across
// this window before feeding SchemaDriftDetector so each check sees close to
// the full field set instead of flagging most of every batch as "new".
const DRIFT_OBSERVE_WINDOW_MS = 15000;
const DRIFT_ACCUMULATOR_MAX_MESSAGES = 5000;

type PayloadFormat = 'custom' | 'tags' | 'ecp' | 'ml';

type PublishPayload = Record<string, unknown>;

export interface DeviceContext {
	deviceUuid: string;
	metadata?: Record<string, any>;
	assetPath?: string | null;
}

interface ProtocolMessage extends Record<string, unknown> {
	readings?: ProtocolMessage[];
}

interface TagPayload {
	// Standardized (see timescaledb.ts): `name` is the normalized point name when
	// available, falling back to the raw protocol identifier when normalization
	// hasn't resolved one. The raw identifier is never lost — always also carried
	// as `rawName`.
	name: string;
	rawName?: string;
	value?: unknown;
	error?: unknown;
	type?: 1 | 2 | 3 | 4;
	unit?: string;
	rawUnit?: string;
	dqStatus?: string;
	dqUnitConfidence?: number;
	dqIssueCodes?: string[];
	// Never named `pointId` — provisionalPointId is rename-sensitive, not durable
	// identity (see src/points/types.ts's PointIdentity doc comment).
	provisionalPointId?: string;
	// Anomaly enrichment — same fields as MlFeaturePayload below, previously
	// 'ml'-format-only. Included here too so a 'tags'/'ecp' subscription (the
	// common case) doesn't have to switch to 'ml' format just to see anomaly
	// scores. Only present when anomaly detection is bound and this specific
	// reading was actually scored — see readAnomalyFields().
	anomaly_score?: number;
	anomaly_threshold?: number;
	baseline_samples?: number;
	detection_methods?: string[];
	trend?: string;
	trend_strength?: number;
	predicted_next?: number;
	forecast_confidence?: number;
	device_state?: unknown;
	state_duration_seconds?: number;
}

type MlDtype = 'bool' | 'int' | 'float' | 'string' | 'error';

interface MlFeaturePayload {
	name: string;
	rawName?: string;
	value: unknown;
	dtype: MlDtype;
	quality: 'GOOD' | 'BAD';
	error?: unknown;
	anomaly_score?: number;
	anomaly_threshold?: number;
	baseline_samples?: number;
	detection_methods?: string[];
	trend?: string;
	trend_strength?: number;
	predicted_next?: number;
	forecast_confidence?: number;
	device_state?: unknown;
	state_duration_seconds?: number;
	unit?: string;
	rawUnit?: string;
	dqStatus?: string;
	dqUnitConfidence?: number;
	dqIssueCodes?: string[];
	provisionalPointId?: string;
}

interface RuntimeSnapshot {
	state: DeviceState;
	addr: string;
	enabled: boolean;
	healthy: boolean;
	lastError: string | null;
	lastErrorTime: Date | null;
	messagesReceived: number;
	messagesPublished: number;
	bytesReceived: number;
	bytesPublished: number;
	reconnectAttempts: number;
	lastPublishTime?: Date;
	lastHeartbeatTime?: Date;
	lastConnectedTime?: Date;
}

interface HostBinding {
	subscription: PublishSubscriptionRecord;
	publisher: PublisherRecord;
	plugin: IPublishPlugin;
	datasetPointKeys?: Set<string>;
	datasetSamplingIntervalMs?: number;
	datasetConfig?: MlDatasetRecord;
}

interface AccumulatedFeature {
	feature: MlFeaturePayload;
	sourceName: string;
	observedAt: number;
}

export interface DatasetAccumulatorEntry {
	features: Map<string, AccumulatedFeature>;
	lastKnownValues: Map<string, AccumulatedFeature>;
	lastFlushedAt: number;
	binding: HostBinding;
	destinationTopic: string;
	flushing: boolean;
	perProtocolKeys: Map<string, Set<string>>;
	allExpectedPointKeys: Set<string>;
	samplingIntervalMs: number;
	datasetConfig: MlDatasetRecord;
	endpointName: string;
}

export class PublishManager extends EventEmitter {
	// eslint-disable-next-line @typescript-eslint/consistent-type-imports
	private messageBufferModel?: typeof import('../../db/models/buffer.model.js').MessageBufferModel;
	// eslint-disable-next-line @typescript-eslint/consistent-type-imports
	private messageBufferModelPromise?: Promise<typeof import('../../db/models/buffer.model.js').MessageBufferModel>;
	private readonly batcher: MessageBatcher;
	private readonly connection: SocketConnection;
	private readonly compressor: PayloadCompressor;
	private readonly stats: PublishStats;
	private readonly feed: AnomalyFeed;
	private readonly enricher: AnomalyEnricher;
	private readonly quarantineStore: QuarantineStore;
	// Schema drift is a Pro feature — loaded asynchronously post-construction
	// (see initSchemaDrift()) since the dynamic import can't complete inside a
	// synchronous constructor. Undefined until it resolves, and stays undefined
	// forever in a Community build where the Pro package isn't installed.
	private schemaDriftDetector?: any;
	private driftAccumulator: ProtocolMessage[] = [];
	private driftWindowStartedAt = Date.now();
	private heartbeat?: HeartbeatManager;
	private bufferTimer: NodeJS.Timeout | null = null;
	private needStop = false;
	private publishing = false;
	private publishingStartedAt = 0;
	private connectionHandlersAttached = false;
	private liveDataInterceptor?: (messages: ProtocolMessage[], endpointName: string) => Promise<ProtocolMessage[]> | ProtocolMessage[];
	private bindings: HostBinding[] = [];
	// Keyed by destination id; each entry also carries a snapshot of the destination
	// fields the plugin was built from, so loadBindings() (called on every reload,
	// including ones triggered by unrelated endpoint churn) can tell "this destination
	// is unchanged, reuse its plugin" apart from "this destination's config actually
	// changed, rebuild it" — see loadBindings() for why this distinction matters.
	private pluginByDestinationId: Map<number, { plugin: IPublishPlugin; snapshot: string; name: string; type: string }> = new Map();
	// Serializes concurrent reloadBindings() calls so only one runs at a time.
	// Without this, two rapid admin-UI actions can create zombie plugins that escape
	// the stop-before-start guard and produce a duplicate-clientId kick cycle.
	private reloadQueue: Promise<void> = Promise.resolve();
	// Per-(subscription, point) timestamp of the last ADMISSION decision for the optional
	// "Publish interval" throttle (route_json.minIntervalMs) — reactive, drop-only semantics.
	// Deliberately named/documented around "admission", not "delivery": this records when a
	// point was last let through into a binding's outgoing payload, not confirmed successful
	// delivery to the destination. There is no clean, granular-enough success signal to tie this
	// to instead — collectRouteEntries()'s caller settles success/failure per PLUGIN CALL (which
	// can bundle several bindings/subscriptions together), tolerates partial failure as an
	// overall "Published" outcome, and is bypassed entirely on the offline-queue path — so the
	// interval this throttle enforces is "time between admission attempts", not a delivery SLA.
	// Mirrors SocketServer's ClientSubscription.lastSentAt/applyRoutingRules()
	// (src/core/socket-server.ts) but scoped per point instead of per whole client, and wired
	// into the real PublishManager delivery path — SocketServer's own minIntervalMs enforcement
	// is for its unrelated local-IPC tee and never reflects what's stored in
	// publish_subscriptions.route_json. Keyed by `${subscriptionId}:${sourceName}:${metric}` so
	// (a) two bindings with different/no throttle settings never collide and (b) two devices
	// reporting a same-named metric don't collide.
	private lastAllowedAtByPoint = new Map<string, number>();
	private sharedDatasetAccumulators: Map<number, DatasetAccumulatorEntry> | null = null;
	private destinationHealthTimer: NodeJS.Timeout | null = null;
	private disconnectedSince = new Map<IPublishPlugin, number>();

	// Phase 6-R1: Metrics baseline for queue health and backpressure analysis
	private metricsReportingInterval: NodeJS.Timeout | null = null;
	private socketPausedAt = 0;
	private socketPauseDurationMs = 0;
	private socketPauseCount = 0;
	private publishCycleStartMs = 0;
	private messageCountAtPause = 0;
	private queueBytesAtPause = 0;

	// Phase 6-R2: Queue monitoring and hard limits enforcement
	private queueHealthCheckInterval: NodeJS.Timeout | null = null;
	private queueHealthWarningLogged = false;
	private queueHealthCriticalLogged = false;
	private lastQueueCheckMs = Date.now();

	private readonly onConnected = (): void => {
		this.batcher.resetReadBuffer(); // NEW

		if (this.needStop) return;
		this.stats.recordConnected();
		if (this.config.bufferTimeMs > 0) this.startBufferTimer();
		this.emit('connected');
	};

	private readonly onData = (buf: Buffer): void => {
		if (this.needStop) return;
		this.stats.data.bytesReceived += buf.length;
		this.batcher.appendData(buf);
	};

	private readonly onConnectionError = (err: Error): void => {
		if (this.needStop) return;
		this.stats.recordError(err.message);
		this.emit('error', err);
	};

	private readonly onDisconnected = (): void => {
		this.batcher.resetReadBuffer(); // NEW

		if (this.needStop) return;
		if (this.batcher.messageCount > 0) {
			this.publishBatch().catch((err) => {
				this.logger?.error(
					'Failed to publish batch on disconnect',
					err
				);
			});
		}
		this.emit('disconnected');
	};

	private readonly onReconnecting = (): void => {
		if (this.needStop) return;
		this.stats.data.reconnectAttempts++;
	};

	constructor(
    private readonly config: DeviceConfig,
    private readonly mqttConnection: MqttConnection,
    private readonly protocol: Protocol,
    private readonly endpointName: string,
    private readonly defaultClient: IPublishClient,
		private readonly buildPlugin: (publisher: PublisherRecord, client: IPublishClient, logger?: Logger, endpointName?: string) => IPublishPlugin,
    private readonly logger: Logger | undefined,
    private readonly deviceUuid: string,
	private dictionaryManager?: DictionaryManager,
    private useMsgpackPoc = false,
    private useKeyCompactionPoc = false,
    private useDeflatePoc = false,
    private anomalyService?: any,
	private readonly payloadFormat: PayloadFormat = 'custom',
    private maintenanceEnergyService?: any,
	private readonly deviceContext?: DeviceContext,
	) {
		super();

		this.batcher = new MessageBatcher(config, MAX_BATCH_MESSAGES, MAX_BATCH_BYTES, logger, MAX_BACKLOG_MESSAGES);
		this.connection = new SocketConnection(config, logger);
		this.compressor = new PayloadCompressor(
			{ useMsgpack: useMsgpackPoc, useKeyCompaction: useKeyCompactionPoc, useDeflate: useDeflatePoc },
			mqttConnection, dictionaryManager,  protocol,
		);
		this.stats = new PublishStats();
		this.feed = new AnomalyFeed(() => this.anomalyService, deviceUuid, protocol, logger, () => this.maintenanceEnergyService);
		this.enricher = new AnomalyEnricher(() => this.anomalyService, deviceUuid, protocol, logger);
		this.quarantineStore = new QuarantineStore(10000, this.logger as any);
		this.initSchemaDrift().catch((error) => {
			this.logger?.warn('Schema drift init failed', error, { source: this.endpointName });
		});

		this.batcher.on('flush', () => { this.publishBatch(); });
		this.batcher.on('message-added', () => { this.stats.data.messagesReceived++; });
		this.batcher.on('device-schema', (payload: any) => {
			// TEMPORARY diagnostic — see issue #17 follow-up investigation.
			this.logger?.debug(`[SCHEMA_DECLARE_DIAG] manager received device-schema for endpoint '${this.endpointName}': deviceName=${payload?.deviceName} fieldCount=${Array.isArray(payload?.fields) ? payload.fields.length : 'n/a'} detectorReady=${!!this.schemaDriftDetector}`);
			// If schemaDriftDetector hasn't resolved yet (initSchemaDrift() is
			// async), this declaration is silently dropped — same cold-start
			// tolerance as any other message that arrives before it's ready.
			// The adapter re-declares on every reconnect, so it isn't lost for
			// good, just until the next one.
			if (typeof payload?.deviceName !== 'string' || !Array.isArray(payload?.fields)) {
				this.logger?.debug(`[SCHEMA_DECLARE_DIAG] manager dropped malformed device-schema payload for endpoint '${this.endpointName}'`);
				return;
			}
			try {
				this.schemaDriftDetector?.declareDeviceSchema(payload.deviceName, payload.fields);
			} catch (err) {
				this.logger?.warn('Schema declaration failed', err, { source: this.endpointName });
			}
		});

		// Phase 6-R1: Start metrics reporting for queue health analysis
		this.startMetricsReporting();

		// Phase 6-R2: Start queue health monitoring for hard limits
		this.startQueueHealthMonitoring();
	}

	private async initSchemaDrift(): Promise<void> {
		if (!isProLicensed()) {
			this.logger?.debug(`Schema drift detection skipped for endpoint '${this.endpointName}' — requires active license`);
			return;
		}

		this.schemaDriftDetector = new SchemaDriftDetector(
			this.config.name || 'unknown',
			this.logger,
			this.config.driftOptions ?? undefined,
			SchemaDriftModel,
		);

		this.schemaDriftDetector.setRules?.(SchemaDriftRuleModel.getAll());

		if (this.eventBus) {
			this.schemaDriftDetector.setDriftAlertHandler((event: DriftAlertEvent) => this.handleDriftAlert(event));
		}
	}

	/**
	 * Applies a new drift_options config to the already-running detector,
	 * without requiring an agent restart. Safe to call at any time: the Pro
	 * package's SchemaDriftDetector has no dispose/cleanup method and no
	 * timers/open handles (verified against its source) — discarding the old
	 * instance and constructing a fresh one via initSchemaDrift() just works,
	 * and its constructor synchronously reloads any already-learned baseline
	 * from SchemaDriftModel, so a live reconfigure doesn't reset warmup.
	 */
	public async reconfigureSchemaDrift(driftOptions: DriftOptions | undefined): Promise<void> {
		this.config.driftOptions = driftOptions;
		await this.initSchemaDrift();
	}

	public reloadDriftRules(): void {
		this.schemaDriftDetector?.setRules?.(SchemaDriftRuleModel.getAll());
	}

	public setAnomalyService(service?: any): void {
		this.anomalyService = service;
		this.anomalyFeedSkipped = false;
	}

	public setMaintenanceEnergyService(service?: any): void {
		this.maintenanceEnergyService = service;
	}

	private eventBus?: { submit: (event: AgentEventInput) => void };

	public setEventBus(eventBus?: { submit: (event: AgentEventInput) => void }): void {
		this.eventBus = eventBus;
		this.schemaDriftDetector?.setDriftAlertHandler(
			eventBus ? (event: DriftAlertEvent) => this.handleDriftAlert(event) : undefined,
		);
	}

	/** No-op if schema drift isn't loaded (Community build, or Pro not yet initialized). */
	public clearSchemaDriftBaseline(): void {
		this.schemaDriftDetector?.clearBaselines();
	}

	private handleDriftAlert(event: DriftAlertEvent): void {
		if (!this.eventBus) return;

		const deviceLabel = event.device ?? this.config.name ?? this.protocol;
		const rawField = event.fieldName ?? event.renameCandidateTo ?? 'unknown';
		const severity = event.severity;

		const fingerprint = createHash('sha256')
			.update(`schema-drift:${event.endpointName}:${deviceLabel}:${event.driftType}:${rawField}`)
			.digest('hex')
			.slice(0, 32);

		const metric = stripFieldDevicePrefix(cleanDriftFieldName(rawField), deviceLabel);
		const endpoint = cleanProtocolPipeName(event.endpointName);

		let message = `${severity.toUpperCase()}: Schema drift on ${prettifyDriftDeviceId(deviceLabel)}`;
		if (endpoint) message += ` ('${endpoint}')`;
		message += '.';

		if (event.driftType === 'missing-field') {
			message += ` Field "${metric}" stopped appearing in published readings.`;
		} else if (event.driftType === 'type-drift') {
			message += ` Field "${metric}" is returning an unexpected value type.`;
		} else if (event.driftType === 'new-field') {
			message += ` New field "${metric}" appeared that wasn't in the learned baseline.`;
		} else if (event.driftType === 'rename-candidate') {
			message += ` Possible field rename detected — "${metric}" may be a renamed field.`;
		}

		this.eventBus.submit({
			source:      'schema-drift',
			category:    'alert',
			severity,
			message,
			fingerprint,
			device_name: prettifyDriftDeviceId(deviceLabel),
			metadata: {
				drift_type:     event.driftType,
				drift_field:    metric,
				drift_endpoint: endpoint,
				device_type:    this.protocol,
				device_uuid:    this.deviceUuid,
			},
		});
	}

	public setLiveDataInterceptor(interceptor?: (messages: ProtocolMessage[], endpointName: string) => Promise<ProtocolMessage[]> | ProtocolMessage[]): void {
		this.liveDataInterceptor = interceptor;
	}

	public setSharedDatasetAccumulators(map: Map<number, DatasetAccumulatorEntry>): void {
		this.sharedDatasetAccumulators = map;
	}

	async start(): Promise<void> {
		const name = this.config.name || 'unknown';
		if (!this.config.enabled) {
			this.logger?.info('Source disabled', { source: name });
			return;
		}
		this.logger?.info('Starting source', { source: name });
		this.needStop = false;

		this.bindings = this.loadBindings();
		if (this.bindings.length === 0) {
			if (this.defaultClient.isConnected()) {
				this.logger?.warn('No publish bindings found, using default', { source: name });
				this.bindings = this.createDefaultIotisticaBinding();
			} else {
				this.logger?.info('No publish bindings found, waiting for configuration', { source: name });
			}
		}

		this.initializeDatasetAccumulators();

		// Try to start plugins and fall back to default if all fail
		const startedPlugins = new Set<IPublishPlugin>();
		const failures: Array<{ plugin: IPublishPlugin; error: Error }> = [];

		for (const binding of this.bindings) {
			if (startedPlugins.has(binding.plugin)) {
				continue; // Already started this plugin instance
			}

			this.logger?.info('Starting publish plugin', {
				destination: binding.publisher.name,
				destinationType: binding.publisher.type,
			});

			try {
				await binding.plugin.start();
				startedPlugins.add(binding.plugin);
			} catch (err) {
				const error = err instanceof Error ? err : new Error(String(err));
				this.logger?.error('Publish plugin start failed', error, {
					destination: binding.publisher.name,
					destinationType: binding.publisher.type,
				});
				failures.push({ plugin: binding.plugin, error });
				startedPlugins.add(binding.plugin); // Track as attempted
			}
		}

		if (failures.length > 0) {
			this.logger?.warn('Publish plugins failed to start', {
				failedCount: failures.length,
				errors: failures.map((f) => f.error.message),
			});
		}

		this.attachConnectionHandlers();

		if (this.config.mqttHeartbeatTopic) {
			this.heartbeat = new HeartbeatManager(this.config, this.mqttConnection, this.deviceUuid, this.logger);
			this.heartbeat.start(
				() => this.connection.state,
				() => this.getStats(),
			);
		}

		this.clearBufferTimer();
		if (this.config.bufferTimeMs > 0) this.startBufferTimer();
		this.startDestinationHealthMonitor();
		this.connection.connect();
	}

	async stop(): Promise<void> {
		const name = this.config.name || 'unknown';
		this.logger?.info('Stopping source', { source: name });
		this.needStop = true;

		this.heartbeat?.stop();
		this.clearBufferTimer();
		this.stopDestinationHealthMonitor();
		this.stopMetricsReporting();
		this.stopQueueHealthMonitoring();
		this.detachConnectionHandlers();
		this.connection.disconnect();

		if (this.batcher.messageCount > 0) await this.publishBatch();

		for (const plugin of this.getUniquePlugins()) {
			await plugin.stop();
		}

		this.bindings = [];
		this.pluginByDestinationId.clear();
		if (this.sharedDatasetAccumulators) {
			for (const entry of this.sharedDatasetAccumulators.values()) {
				entry.perProtocolKeys.delete(this.protocol);
				entry.allExpectedPointKeys.clear();
				for (const keys of entry.perProtocolKeys.values()) {
					for (const key of keys) entry.allExpectedPointKeys.add(key);
				}
			}
			for (const [id, entry] of this.sharedDatasetAccumulators) {
				if (entry.perProtocolKeys.size === 0) this.sharedDatasetAccumulators.delete(id);
			}
		}
	}

	async reloadBindings(): Promise<void> {
		// Chain onto the existing reload so concurrent calls (e.g. two rapid admin-UI
		// subscription creates) execute sequentially and never interleave plugin
		// stop/start operations — the root cause of the duplicate-clientId kick cycle.
		this.reloadQueue = this.reloadQueue.then(() => this._doReloadBindings());
		return this.reloadQueue;
	}

	private async _doReloadBindings(): Promise<void> {
		if (this.needStop) return;

		const oldPlugins = this.getUniquePlugins();
		const newBindings = this.loadBindings();

		if (newBindings.length === 0 && this.defaultClient.isConnected()) {
			newBindings.push(...this.createDefaultIotisticaBinding());
		}

		this.bindings = newBindings;
		// Drop lastAllowedAtByPoint entries for subscriptions that no longer exist, so a
		// deleted/edited subscription's throttle state doesn't linger forever. Runs only on
		// reload (admin-UI config changes), already infrequent.
		const liveSubscriptionIds = new Set(newBindings.map((b) => String(b.subscription.id ?? 'none')));
		for (const key of this.lastAllowedAtByPoint.keys()) {
			const subscriptionId = key.slice(0, key.indexOf(':'));
			if (!liveSubscriptionIds.has(subscriptionId)) this.lastAllowedAtByPoint.delete(key);
		}
		const newPlugins = this.getUniquePlugins();

		// Stop removed plugins BEFORE starting new ones so that external MQTT clients
		// sharing the same clientId do not briefly coexist — the broker would kick the
		// old client when the new one connects, and the old client's 5-second reconnect
		// timer would then kick the new client back in an infinite cycle.
		for (const plugin of oldPlugins) {
			if (!newPlugins.includes(plugin)) {
				await plugin.stop().catch((err) => {
					this.logger?.error('Failed to stop old plugin during binding reload', err);
				});
			}
		}

		for (const plugin of newPlugins) {
			if (!oldPlugins.includes(plugin)) {
				try {
					await plugin.start();
				} catch (err) {
					this.logger?.error('Failed to start plugin during binding reload', err);
				}
			}
		}

		this.initializeDatasetAccumulators();
		this.logger?.info('Reloaded publish bindings', { bindingCount: this.bindings.length });
	}

	private initializeDatasetAccumulators(): void {
		const accumulators = this.sharedDatasetAccumulators;
		if (!accumulators) return;

		for (const entry of accumulators.values()) {
			entry.perProtocolKeys.delete(this.protocol);
			entry.allExpectedPointKeys.clear();
			for (const keys of entry.perProtocolKeys.values()) {
				for (const key of keys) entry.allExpectedPointKeys.add(key);
			}
		}
		for (const [id, entry] of accumulators) {
			if (entry.perProtocolKeys.size === 0) accumulators.delete(id);
		}

		for (const binding of this.bindings) {
			if (!binding.datasetPointKeys || binding.subscription.id === undefined) continue;
			if (!binding.datasetConfig) continue;
			const subId = binding.subscription.id;

			const entry = accumulators.get(subId);
			if (entry) {
				entry.perProtocolKeys.set(this.protocol, binding.datasetPointKeys);
				entry.allExpectedPointKeys.clear();
				for (const keys of entry.perProtocolKeys.values()) {
					for (const key of keys) entry.allExpectedPointKeys.add(key);
				}
				entry.binding = binding;
				entry.datasetConfig = binding.datasetConfig;
				entry.samplingIntervalMs = binding.datasetSamplingIntervalMs ?? 60_000;
			} else {
				const allKeys = new Set(binding.datasetPointKeys);
				accumulators.set(subId, {
					features: new Map(),
					lastKnownValues: new Map(),
					lastFlushedAt: Date.now(),
					binding,
					destinationTopic: '',
					flushing: false,
					perProtocolKeys: new Map([[this.protocol, binding.datasetPointKeys]]),
					allExpectedPointKeys: allKeys,
					samplingIntervalMs: binding.datasetSamplingIntervalMs ?? 60_000,
					datasetConfig: binding.datasetConfig,
					endpointName: this.endpointName,
				});
			}
		}
	}

	getStats(): DeviceStats {
		return { ...this.stats.data };
	}

	getState(): DeviceState {
		return this.connection.state;
	}

	/**
   * Inject a simulated protocol message directly into the same publish pipeline.
   * This reuses batching, anomaly enrichment, compression, and MQTT publish paths.
   */
	public injectSimulationMessage(message: ProtocolMessage): void {
		if (this.needStop) {
			return;
		}

		try {
			const raw = JSON.stringify(message) + this.config.eomDelimiter;
			this.batcher.appendData(Buffer.from(raw, 'utf8'));
		} catch (error) {
			this.logger?.error('Simulation message inject failed', error, { source: this.config.name || 'unknown' });
		}
	}

	getRuntimeSnapshot(staleThresholdMs = 60000): RuntimeSnapshot {
		const stats = this.getStats();
		const state = this.getState();
		const hasRecentData = stats.lastPublishTime &&
      (Date.now() - stats.lastPublishTime.getTime()) < staleThresholdMs;
		const healthy = state === DeviceState.CONNECTED && (hasRecentData || stats.messagesReceived === 0);

		return {
			state,
			addr: this.config.addr,
			enabled: this.config.enabled !== false,
			healthy,
			lastError: stats.lastError || null,
			lastErrorTime: stats.lastErrorTime || null,
			...stats,
		};
	}

	updateInterval(intervalMs: number): void {
		if (intervalMs < 1000) throw new Error(`Invalid interval: minimum 1000ms`);
		this.config.publishInterval = intervalMs;
		this.logger?.info(`Updated interval for '${this.config.name || 'unknown'}': ${intervalMs}ms`);
	}

	// --------------------------------------------------------------------------

	private async publishBatch(): Promise<void> {
		if (this.needStop) return;
		if (this.batcher.messageCount === 0) return;
		if (this.publishing) {
			this.logger?.debug('Publish batch skipped: previous cycle still running', {
				pendingMessages: this.batcher.messageCount,
				elapsedMs: this.publishingStartedAt > 0 ? Date.now() - this.publishingStartedAt : 0,
			});
			if (this.publishingStartedAt > 0 && Date.now() - this.publishingStartedAt > 60_000) {
				this.logger?.warn(`Publish cycle exceeded 60s (${Math.round((Date.now() - this.publishingStartedAt) / 1000)}s elapsed), waiting for completion`);
			}
			return;
		}

		if (this.bindings.length === 0) {
			this.batcher.reset();
			return;
		}

		this.publishing = true;
		this.publishingStartedAt = Date.now();
		this.publishCycleStartMs = Date.now();
		this.messageCountAtPause = this.batcher.messageCount;
		this.queueBytesAtPause = this.batcher.totalBytes;
		
		this.socketPausedAt = Date.now();
		this.socketPauseCount++;

		// Pause only for the atomic batcher drain, not the entire publish cycle.
		// Keeping the socket paused during MQTT publishes starves the IPC consumer
		// and causes buffer-full disconnections at the IPC server.
		this.connection.pause();
		let batch: ReturnType<typeof this.batcher.take>;
		try {
			batch = this.batcher.takeUpTo(MAX_MESSAGES_PER_CYCLE);
		} finally {
			this.connection.resume();
		}
		const socketPauseMs = Date.now() - this.socketPausedAt;

		try {

			const name = this.config.name || 'unknown';
			let topic: string;
			try {
				topic = agentTopic(this.deviceUuid, 'endpoints', this.config.mqttTopic);
			} catch {
				topic = `local/${this.deviceUuid}/${this.config.mqttTopic || 'data'}`;
			}
			const remainingAfterTake = this.batcher.messageCount;
			this.logger?.debug('[Metrics] Socket paused for batcher drain', {
				component: LogComponents.devicePublish,
				endpoint: name,
				pauseMs: socketPauseMs,
				messageCount: batch.messageCount,
				remainingInBatcher: remainingAfterTake,
				cappedAt: MAX_MESSAGES_PER_CYCLE,
				totalShed: this.batcher.totalShed,
				queueBytes: batch.totalBytes,
				queueMB: (batch.totalBytes / (1024 * 1024)).toFixed(2),
			});
			const messageCount = batch.messageCount;
			const batchBytes = batch.totalBytes;
			let messages = batch.messages as ProtocolMessage[];
			const phaseStart = performance.now();
			const phaseMs: Record<string, number> = {};

			if (this.liveDataInterceptor) {
				try {
					const intercepted = await this.liveDataInterceptor(messages, name);
					if (Array.isArray(intercepted)) {
						messages = intercepted;
					}
				} catch (err) {
					this.logger?.warn('Live data interceptor failed', err, { source: name });
				}
			}
			phaseMs.interceptorMs = performance.now() - phaseStart;

			// Feed the Dashboard's rolling "Good Quality %" tile — once per individual
			// reading in this batch, before any per-destination fan-out or per-metric
			// dedup happen further down in collectRouteEntries(). See ActivityMonitor.
			// recordQualitySample()'s doc comment for why this can't reuse record().
			const qualityStart = performance.now();
			for (const reading of this.collectTagRecords(messages)) {
				activityMonitor.recordQualitySample(typeof reading?.quality === 'string' ? reading.quality : undefined);
			}
			phaseMs.qualitySampleMs = performance.now() - qualityStart;

			const driftStart = performance.now();
			if (this.schemaDriftDetector) {
				const driftMessages =this.projectMessagesForSchemaDrift(messages);

				for (const msg of driftMessages) this.driftAccumulator.push(msg);

				if (this.driftAccumulator.length > DRIFT_ACCUMULATOR_MAX_MESSAGES) {
					this.driftAccumulator = this.driftAccumulator.slice(-DRIFT_ACCUMULATOR_MAX_MESSAGES);
				}
				const nowMs = Date.now();
				if (nowMs - this.driftWindowStartedAt >= DRIFT_OBSERVE_WINDOW_MS) {
					try {
						this.schemaDriftDetector.observe(this.driftAccumulator);
					} catch (err) {
						this.logger?.warn('Schema drift detector failed', err, { source: name });
					}
					this.driftAccumulator = [];
					this.driftWindowStartedAt = nowMs;
				}
			}
			phaseMs.driftMs = performance.now() - driftStart;

			const anomalyStart = performance.now();
			const enriched = this.processAnomaly(messages, name);
			phaseMs.anomalyMs = performance.now() - anomalyStart;
			if (this.needStop) return;

			const buildStart = performance.now();
			const { data, baselineSize, msgId, jsonString, jsonBytes } = this.buildPayload(name, enriched, this.payloadFormat);
			phaseMs.buildPayloadMs = performance.now() - buildStart;
			if (this.needStop) return;

			const hasExternalBindings = this.bindings.some((b) => b.publisher.type !== 'iotistica');
			if (!this.isConnected() && !hasExternalBindings) {
				await this.publishOffline(topic, data, msgId, messageCount, jsonString, jsonBytes);
				return;
			}

			const onlineStart = performance.now();
			await this.publishOnline(topic, data, msgId, baselineSize, messageCount, batchBytes, enriched, name, jsonString, jsonBytes);
			phaseMs.publishOnlineMs = performance.now() - onlineStart;

			this.logger?.debug('[Metrics] Publish cycle phase breakdown', {
				component: LogComponents.devicePublish,
				endpoint: name,
				messageCount,
				stringifyDeferred: jsonString === '',
				globalPayloadFormat: this.payloadFormat,
				...Object.fromEntries(Object.entries(phaseMs).map(([k, v]) => [k, +v.toFixed(1)])),
				totalMs: +(performance.now() - phaseStart).toFixed(1),
			});
		} finally {
			const durationMs = Date.now() - this.publishingStartedAt;

			if (durationMs > 5_000) {
				this.logger?.warn(`Publish cycle took ${durationMs}ms`, { source: this.config.name || 'unknown' });
			}

			this.logger?.debug('[Metrics] Publish cycle completed', {
				component: LogComponents.devicePublish,
				endpoint: this.config.name || 'unknown',
				publishCycleDurationMs: durationMs,
				messageCountProcessed: this.messageCountAtPause,
				queueBytesProcessed: this.queueBytesAtPause,
				queueMB: (this.queueBytesAtPause / (1024 * 1024)).toFixed(2),
				totalPauses: this.socketPauseCount,
			});

			this.publishing = false;
			this.publishingStartedAt = 0;

			if (this.batcher.messageCount > 0 && !this.needStop) {
				setImmediate(() => this.publishBatch());
			}
		}
	}

	private anomalyFeedSkipped = false;

	private processAnomaly(messages: ProtocolMessage[], endpointName: string): ProtocolMessage[] {
		if (!this.anomalyService) {
			return messages;
		}
		if (typeof this.anomalyService.hasConfiguredMetrics === 'function' && !this.anomalyService.hasConfiguredMetrics()) {
			return messages;
		}
		if (this.anomalyFeedSkipped) {
			return messages;
		}

		this.feed.processBatch(messages, endpointName);

		const feedCandidates = this.feed.getLastBatchCandidateCount();
		const feedSkipped = this.feed.getLastBatchSkippedCount();
		if (feedCandidates > 0 && feedSkipped === feedCandidates) {
			this.anomalyFeedSkipped = true;
			this.logger?.info('Anomaly feed: all metrics skipped — bypassing feed for this endpoint until config changes', {
				endpointName,
				skippedMetrics: feedCandidates,
			});
		}

		return this.enricher.enrich(messages, endpointName) as ProtocolMessage[];
	}

	private buildContextBlock(): Record<string, unknown> | undefined {
		const ctx = this.deviceContext;
		if (!ctx) return undefined;
		const block: Record<string, unknown> = { deviceUuid: ctx.deviceUuid };
		if (ctx.assetPath) block.assetPath = ctx.assetPath;
		if (ctx.metadata && Object.keys(ctx.metadata).length > 0) block.metadata = ctx.metadata;
		return Object.keys(block).length > 1 ? block : undefined;
	}

	private buildPayload(endpointName: string, messages: ProtocolMessage[], payloadFormat: PayloadFormat, _filterBadQuality = false, datasetConfig?: MlDatasetRecord): {
    data: PublishPayload;
    msgId: string;
    baselineSize: number;
    jsonString: string;
    jsonBytes: number;
  } {
		const msgId = this.mqttConnection.getMessageIdGenerator?.()?.generate()
			?? `${this.deviceUuid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
		const context = this.buildContextBlock();

		if (payloadFormat === 'custom') {
			const timestampIso = new Date().toISOString();
			const data: Record<string, unknown> = {
				timestamp: timestampIso,
				protocol: this.protocol,
				messages,
				msgId,
			};
			if (context) data.context = context;
			// Defer stringify — per-subscription routing serializes via Rust batch.
			// Lazy-computed in publishOnline only when actually needed (error/retry path).
			return { data, msgId, baselineSize: 0, jsonString: '', jsonBytes: 0 };
		}

		if (payloadFormat === 'ml') {
			const externalGroupName = this.normalizeExternalGroupName(endpointName);
			const tagRecords = this.collectTagRecords(messages);
			const externalNodeName = this.resolveExternalNodeName(externalGroupName, messages, tagRecords);
			const timestampMs = Date.now();
			// Unlike ECP's snapshot semantics, training data keeps every sample in the
			// batch — no dedup by name — since each reading is a separate observation.
			const features = tagRecords.map((message, index) => this.mapMlFeaturePayload(message, index));

			const data: Record<string, unknown> = {
				timestamp: timestampMs,
				node: externalNodeName,
				group: externalGroupName,
				schema: datasetConfig ? 'iotistica.ml.v2' : 'iotistica.ml.v1',
				features,
			};
			if (context) data.context = context;

			if (datasetConfig) {
				data.dataset = {
					id: datasetConfig.id,
					name: datasetConfig.name,
					windowSecs: datasetConfig.window_secs,
					missingValues: datasetConfig.missing_values,
					normalization: datasetConfig.normalization,
					excludeBadQuality: !!datasetConfig.exclude_bad_quality,
					removeOutliers: !!datasetConfig.remove_outliers,
					outlierMethod: datasetConfig.outlier_method,
					outputFormat: datasetConfig.output_format,
				};
			}

			const jsonString = JSON.stringify(data);
			const jsonBytes = Buffer.byteLength(jsonString, 'utf8');
			return { data, msgId, baselineSize: jsonBytes, jsonString, jsonBytes };
		}

		// Defer the expensive collectTagRecords + mapTagPayload + JSON.stringify.
		// Per-subscription routing serializes via Rust batch independently.
		// The data object is built lazily only on the error/retry path.
		const data: Record<string, unknown> = {
			timestamp: Date.now(),
			protocol: this.protocol,
			messages,
		};
		if (context) data.context = context;
		return { data, msgId, baselineSize: 0, jsonString: '', jsonBytes: 0 };
	}

	private buildAccumulatedMlPayload(
		endpointName: string,
		snapshot: Map<string, AccumulatedFeature>,
		datasetConfig: MlDatasetRecord,
		configuredPointKeys: Set<string>,
		lastKnownValues: Map<string, AccumulatedFeature>,
	): { data: PublishPayload; msgId: string; baselineSize: number; jsonString: string; jsonBytes: number } | null {
		const msgId = this.mqttConnection.getMessageIdGenerator?.()?.generate()
			?? `${this.deviceUuid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

		const missingPolicy = datasetConfig.missing_values || 'keep_null';
		const externalGroupName = datasetConfig.name || this.normalizeExternalGroupName(endpointName);
		const features: Record<string, unknown>[] = [];
		const sourceNameSet = new Set<string>();

		for (const pointKey of configuredPointKeys) {
			let parsed: [string, string];
			try { parsed = JSON.parse(pointKey); } catch { continue; }
			const [sourceName, metric] = parsed;
			sourceNameSet.add(sourceName);

			const accumulated = snapshot.get(pointKey);
			if (accumulated) {
				const feat: Record<string, unknown> = { ...accumulated.feature, sourceName: accumulated.sourceName, observedAt: accumulated.observedAt };
				features.push(feat);
			} else if (missingPolicy === 'skip_missing') {
				// omit entirely
			} else if (missingPolicy === 'forward_fill') {
				const lastKnown = lastKnownValues.get(pointKey);
				if (lastKnown) {
					features.push({ ...lastKnown.feature, sourceName: lastKnown.sourceName, status: 'forwarded', observedAt: lastKnown.observedAt });
				} else {
					features.push({ name: metric, sourceName, value: null, status: 'missing', observedAt: null });
				}
			} else {
				features.push({ name: metric, sourceName, value: null, status: 'missing', observedAt: null });
			}
		}

		const collectedFeatures = snapshot.size;
		const expectedFeatures = configuredPointKeys.size;

		if (collectedFeatures === 0) {
			return null;
		}

		if (missingPolicy === 'drop_incomplete' && collectedFeatures < expectedFeatures) {
			return null;
		}

		const data: Record<string, unknown> = {
			timestamp: Date.now(),
			node: datasetConfig.name,
			group: externalGroupName,
			schema: 'iotistica.ml.v2',
			sources: [...sourceNameSet].sort(),
			features,
			dataset: {
				id: datasetConfig.id,
				name: datasetConfig.name,
				expectedFeatures,
				collectedFeatures,
				missingFeatures: expectedFeatures - collectedFeatures,
				complete: collectedFeatures === expectedFeatures,
				samplingIntervalSecs: datasetConfig.sampling_interval_secs,
				windowSecs: datasetConfig.window_secs,
				missingValues: datasetConfig.missing_values,
				normalization: datasetConfig.normalization,
				excludeBadQuality: !!datasetConfig.exclude_bad_quality,
				removeOutliers: !!datasetConfig.remove_outliers,
				outlierMethod: datasetConfig.outlier_method,
				outputFormat: datasetConfig.output_format,
			},
		};

		const jsonString = JSON.stringify(data);
		const jsonBytes = Buffer.byteLength(jsonString, 'utf8');
		return { data, msgId, baselineSize: jsonBytes, jsonString, jsonBytes };
	}

	private async flushDatasetAccumulatorEntry(
		entry: DatasetAccumulatorEntry,
		binding: HostBinding,
		destinationTopic: string,
		endpointName: string,
		sourceTopic: string,
		batchesByPlugin?: Map<IPublishPlugin, PublishBatchItem[]>,
	): Promise<void> {
		if (entry.flushing) return;
		entry.flushing = true;

		const snapshot = entry.features;
		entry.features = new Map();

		for (const [key, feat] of snapshot) {
			entry.lastKnownValues.set(key, feat);
		}

		try {
			if (entry.allExpectedPointKeys.size === 0 || !entry.datasetConfig) return;

			const result = this.buildAccumulatedMlPayload(
				entry.endpointName || endpointName,
				snapshot,
				entry.datasetConfig,
				entry.allExpectedPointKeys,
				entry.lastKnownValues,
			);

			if (!result) {
				this.logger?.debug('Dataset flush suppressed (empty or incomplete)', {
					component: LogComponents.devicePublish,
					protocol: this.protocol,
					subscriptionId: binding.subscription.id,
					datasetId: entry.datasetConfig?.id,
					collectedFeatures: snapshot.size,
					expectedFeatures: entry.allExpectedPointKeys.size,
				});
				return;
			}

			const { data, baselineSize, jsonString, jsonBytes } = result;

			const subscriptionCompression = binding.subscription.compression ?? null;
			const overrideOpts = subscriptionCompression ? compressionToOpts(subscriptionCompression) : undefined;
			
			let payload: string | Buffer;
			
			// Optimization: bypass compress() if no compression is needed
			if (overrideOpts && !Object.values(overrideOpts).some(v => v)) {
				// No compression: use cached JSON directly
				payload = jsonString;
			} else {
				// Compression needed: call compress() normally
				const { payload: compressed } = await this.compressor.compress(data, baselineSize, this.stats.data.messagesPublished, overrideOpts, { jsonString, jsonBytes });
				payload = compressed;
			}

			const item: PublishBatchItem = {
				topic: sourceTopic,
				payload,
				options: { qos: 1, destinationTopic },
			};

			if (batchesByPlugin) {
				const items = batchesByPlugin.get(binding.plugin) || [];
				items.push(item);
				batchesByPlugin.set(binding.plugin, items);
			} else {
				await binding.plugin.publishBatch([item]);
			}

			this.logger?.debug('Flushed dataset accumulator', {
				component: LogComponents.devicePublish,
				protocol: this.protocol,
				endpoint: this.endpointName,
				subscriptionId: binding.subscription.id,
				datasetId: entry.datasetConfig?.id,
				collectedFeatures: snapshot.size,
				expectedFeatures: entry.allExpectedPointKeys.size,
			});
		} catch (err) {
			this.logger?.error('Failed to flush dataset accumulator', err instanceof Error ? err : new Error(String(err)), {
				component: LogComponents.devicePublish,
				protocol: this.protocol,
				endpoint: this.endpointName,
				subscriptionId: binding.subscription.id,
				datasetId: entry.datasetConfig?.id,
			});
		} finally {
			entry.lastFlushedAt = Date.now();
			entry.flushing = false;
		}
	}

	private flushPendingDatasetAccumulators(): void {
		if (this.needStop) return;
		if (!this.sharedDatasetAccumulators) return;
		let sourceTopic: string;
		try {
			sourceTopic = agentTopic(this.deviceUuid, 'endpoints', this.config.mqttTopic);
		} catch {
			sourceTopic = `local/${this.deviceUuid}/${this.config.mqttTopic || 'data'}`;
		}
		const now = Date.now();
		for (const entry of this.sharedDatasetAccumulators.values()) {
			if (now - entry.lastFlushedAt < entry.samplingIntervalMs) continue;
			if (entry.flushing) continue;
			let { destinationTopic } = entry;
			if (!destinationTopic) {
				const resolved = this.resolveDestinationTopic(entry.binding, sourceTopic);
				if (resolved === null) continue;
				destinationTopic = resolved;
				entry.destinationTopic = resolved;
			}
			this.flushDatasetAccumulatorEntry(
				entry,
				entry.binding,
				destinationTopic,
				entry.endpointName || this.endpointName,
				sourceTopic,
			).catch((err) => {
				this.logger?.error('Dataset accumulator flush failed', err instanceof Error ? err : new Error(String(err)));
			});
		}
	}

	private collectTagRecords(messages: ProtocolMessage[]): ProtocolMessage[] {
		const tagRecords: ProtocolMessage[] = [];
		for (const message of messages) {
			if (Array.isArray(message.readings)) {
				for (const reading of message.readings) tagRecords.push(reading);
				continue;
			}

			tagRecords.push(message);
		}

		return tagRecords;
	}

	/** Flat unit fields for outbound tag/ml payloads — reads the interceptor-attached
	 *  unitValue struct when present (see src/normalization/interceptor.ts), falling
	 *  back to the plain .unit field for messages that never passed through it. */
	private readNormalizedUnit(message: ProtocolMessage): { unit?: string; rawUnit?: string } {
		const unitValue = message.unitValue as { unit?: string; rawUnit?: string } | undefined;
		const unit = unitValue?.unit ?? (typeof message.unit === 'string' ? message.unit : undefined);
		const rawUnit = unitValue?.rawUnit;
		return { ...(unit && { unit }), ...(rawUnit && { rawUnit }) };
	}

	/** Compact quality projection for tag/ml payloads — reads message.dataQuality (see src/quality/interceptor.ts)
	 *  when present. Never carries checks{}/ruleId/protocolCode/issue messages/rulesVersion/engineVersion —
	 *  those stay 'custom'-format-only. */
	private readQualityFields(message: ProtocolMessage): { dqStatus?: string; dqUnitConfidence?: number; dqIssueCodes?: string[] } {
		const dataQuality = message.dataQuality as DataQuality | undefined;
		if (!dataQuality) return {};
		const dqUnitConfidence = dataQuality.checks.unit?.confidence;
		const dqIssueCodes = buildCompactIssueCodes(dataQuality.checks);
		return {
			...(dataQuality.status && { dqStatus: dataQuality.status }),
			...(dqUnitConfidence !== undefined && { dqUnitConfidence }),
			...(dqIssueCodes && { dqIssueCodes }),
		};
	}

	/** Compact anomaly-enrichment projection for tag/ml payloads — reads whatever
	 *  AnomalyEnricher.enrich() attached directly onto the message (see processAnomaly()).
	 *  Only present when anomaly detection is bound AND this specific reading was
	 *  actually scored — never fabricated for a reading that wasn't. Shared by
	 *  mapTagPayload() ('tags'/'ecp') and attachMlEnrichment() ('ml') so both formats
	 *  carry the identical field set instead of two independently-maintained copies. */
	private readAnomalyFields(message: ProtocolMessage): {
		anomaly_score?: number;
		anomaly_threshold?: number;
		baseline_samples?: number;
		detection_methods?: string[];
		trend?: string;
		trend_strength?: number;
		predicted_next?: number;
		forecast_confidence?: number;
		device_state?: unknown;
		state_duration_seconds?: number;
	} {
		return {
			...(typeof message.anomaly_score === 'number' && { anomaly_score: message.anomaly_score }),
			...(typeof message.anomaly_threshold === 'number' && { anomaly_threshold: message.anomaly_threshold }),
			...(typeof message.baseline_samples === 'number' && { baseline_samples: message.baseline_samples }),
			...(Array.isArray(message.detection_methods) && { detection_methods: message.detection_methods as string[] }),
			...(typeof message.trend === 'string' && { trend: message.trend }),
			...(typeof message.trend_strength === 'number' && { trend_strength: message.trend_strength }),
			...(typeof message.predicted_next === 'number' && { predicted_next: message.predicted_next }),
			...(typeof message.forecast_confidence === 'number' && { forecast_confidence: message.forecast_confidence }),
			...(message.device_state !== undefined && { device_state: message.device_state }),
			...(typeof message.state_duration_seconds === 'number' && { state_duration_seconds: message.state_duration_seconds }),
		};
	}

	/** Compact point-identity projection for the Live View activity-monitor path (see the
	 *  activityMonitor.record() call site below) — reads message.pointIdentity (see
	 *  src/points/interceptor.ts) when present. Unlike tag/ml payloads (mapTagPayload()/
	 *  attachMlEnrichment()), Live View's own `metric`/`lastMetric` deliberately stays raw
	 *  with normalizedName as a separate additive field, so both are kept here. Never carries
	 *  rawName/sourceAddress/rulesVersion/provenance — those stay 'custom'-format-only. Field
	 *  is provisionalPointId, never pointId — see src/points/types.ts's PointIdentity doc
	 *  comment on why. */
	private readPointIdentity(message: ProtocolMessage): { provisionalPointId?: string; normalizedName?: string; pointIdentityEndpointName?: string } {
		const pointIdentity = message.pointIdentity as PointIdentity | undefined;
		if (!pointIdentity) return {};
		return {
			...(pointIdentity.provisionalPointId && { provisionalPointId: pointIdentity.provisionalPointId }),
			...(pointIdentity.normalizedName && { normalizedName: pointIdentity.normalizedName }),
			...(pointIdentity.endpointName && { pointIdentityEndpointName: pointIdentity.endpointName }),
		};
	}

	private mapTagPayload(message: ProtocolMessage, index: number, payloadFormat: Exclude<PayloadFormat, 'custom'>, filterBadQuality = false): TagPayload | null {
		const rawName = this.readRawPointName(message, index);
		const pointIdentity = message.pointIdentity as PointIdentity | undefined;
		// Standardized primary identifier (see timescaledb.ts): normalized point name
		// when available, falling back to the raw protocol identifier otherwise. Never
		// loses the raw value — always also carried as `rawName`.
		const name = pointIdentity?.normalizedName ?? rawName;
		const provisionalPointId = pointIdentity?.provisionalPointId;

		const unitFields = this.readNormalizedUnit(message);
		const qualityFields = this.readQualityFields(message);
		const anomalyFields = this.readAnomalyFields(message);

		const quality = typeof message.quality === 'string' ? message.quality.toUpperCase() : undefined;
		const hasError = message.error !== undefined
			|| message.errorCode !== undefined
			|| quality === 'BAD'
			|| message.qualityCode !== undefined;

		if (hasError) {
			// Only drop bad-quality readings when the subscription explicitly restricts quality.
			// An empty qualities filter means "no restriction" — publish errors as error tags.
			if (payloadFormat === 'ecp' && filterBadQuality) {
				return null;
			}

			const tag: TagPayload = {
				name,
				rawName,
				error: message.error ?? message.errorCode ?? message.qualityCode ?? 'READ_ERROR',
			};
			Object.assign(tag, unitFields, qualityFields, anomalyFields);
			if (provisionalPointId) tag.provisionalPointId = provisionalPointId;
			return tag;
		}

		const value = message.value ?? message.rawValue ?? null;
		if (payloadFormat === 'ecp') {
			if (value === null || value === undefined) {
				return null;
			}

			const tag: TagPayload = {
				name,
				rawName,
				value,
				type: this.inferEcpType(value),
			};
			Object.assign(tag, unitFields, qualityFields, anomalyFields);
			if (provisionalPointId) tag.provisionalPointId = provisionalPointId;
			return tag;
		}

		const tag: TagPayload = { name, rawName, value };
		Object.assign(tag, unitFields, qualityFields, anomalyFields);
		if (provisionalPointId) tag.provisionalPointId = provisionalPointId;
		return tag;
	}

	private mapMlFeaturePayload(message: ProtocolMessage, index: number): MlFeaturePayload {
		const rawName = this.readRawPointName(message, index);
		const pointIdentity = message.pointIdentity as PointIdentity | undefined;
		const name = pointIdentity?.normalizedName ?? rawName;

		const quality = typeof message.quality === 'string' ? message.quality.toUpperCase() : undefined;
		const hasError = message.error !== undefined
			|| message.errorCode !== undefined
			|| quality === 'BAD'
			|| message.qualityCode !== undefined;

		if (hasError) {
			const feature: MlFeaturePayload = {
				name,
				rawName,
				value: null,
				dtype: 'error',
				quality: 'BAD',
				error: message.error ?? message.errorCode ?? message.qualityCode ?? 'READ_ERROR',
			};
			this.attachMlEnrichment(feature, message);
			return feature;
		}

		const rawValue = message.value ?? message.rawValue;
		if (rawValue === null || rawValue === undefined) {
			const feature: MlFeaturePayload = {
				name,
				rawName,
				value: null,
				dtype: 'error',
				quality: 'BAD',
				error: 'NO_VALUE',
			};
			this.attachMlEnrichment(feature, message);
			return feature;
		}

		const feature: MlFeaturePayload = {
			name,
			rawName,
			value: rawValue,
			dtype: this.inferMlDtype(rawValue),
			quality: 'GOOD',
		};
		this.attachMlEnrichment(feature, message);
		return feature;
	}

	private readRawPointName(message: ProtocolMessage, index: number): string {
		return String(
			message.rawPointName
		?? message.rawObjectName
		?? message.metric
		?? message.metric_name
		?? message.nodeName
		?? message.name
		?? message.tag
		?? message.id
		?? `tag_${index}`
		);
	}

	private attachMlEnrichment(feature: MlFeaturePayload, message: ProtocolMessage): void {
		Object.assign(feature, this.readAnomalyFields(message));
		Object.assign(feature, this.readNormalizedUnit(message));
		Object.assign(feature, this.readQualityFields(message));
		const provisionalPointId = (message.pointIdentity as PointIdentity | undefined)?.provisionalPointId;
		if (provisionalPointId) feature.provisionalPointId = provisionalPointId;
	}

	private inferMlDtype(value: unknown): MlDtype {
		if (typeof value === 'boolean') {
			return 'bool';
		}

		if (typeof value === 'number') {
			return Number.isInteger(value) ? 'int' : 'float';
		}

		return 'string';
	}

	private resolvePayloadFormatForBinding(binding: HostBinding): PayloadFormat {
		const candidate = String(binding.subscription.payload_format || '').toLowerCase();
		if (candidate === 'custom' || candidate === 'tags' || candidate === 'ecp' || candidate === 'ml') {
			return candidate;
		}

		return this.payloadFormat;
	}

	private getMaxPayloadSizeBytes(publisher: PublisherRecord): number {
		// Check if maxPayloadSizeBytes is in config_json
		if (publisher.config_json && typeof publisher.config_json === 'object') {
			const configValue = (publisher.config_json).maxPayloadSizeBytes;
			if (typeof configValue === 'number' && configValue > 0) {
				return configValue;
			}
		}
		
		// Default to 1 MB for MQTT, unlimited (Number.MAX_SAFE_INTEGER) for others
		if (publisher.type === 'mqtt') {
			return 1024 * 1024; // 1 MB
		}
		
		return Number.MAX_SAFE_INTEGER;
	}

	private async getCompressedPayloadForFormat(
		payloadFormat: PayloadFormat,
		cacheKey: string,
		endpointName: string,
		messages: ProtocolMessage[],
		compressedPayloadCache: Map<string, string | Buffer>,
		compressionInfoCache: Map<string, CompressionInfo>,
		overrideOpts?: CompressorOptions,
		filterBadQuality = false,
		datasetConfig?: MlDatasetRecord,
		maxPacketSizeBytes?: number,
		maxPointsPerMessage?: number,
		destinationId?: number,
		destinationType?: string,
	): Promise<Array<{ payload: string | Buffer; info?: CompressionInfo }>> {
		// Check cache for unmodified case (backward compatibility)
		const cachedPayload = compressedPayloadCache.get(cacheKey);
		if (cachedPayload !== undefined) {
			// Return single-item array for consistency
			return [{ payload: cachedPayload, info: compressionInfoCache.get(cacheKey) }];
		}

		// Compute payload metadata once for the full batch (enrichment applied per-chunk below)
		const metaStart = performance.now();
		const msgId = this.mqttConnection.getMessageIdGenerator?.()?.generate()
			?? `${this.deviceUuid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
		const context = this.buildContextBlock();
		const externalGroupName = this.normalizeExternalGroupName(endpointName);
		const allTagRecords = this.collectTagRecords(messages);
		const externalNodeName = this.resolveExternalNodeName(externalGroupName, messages, allTagRecords);
		const metaMs = performance.now() - metaStart;
		const timestampMs = Date.now();

		// ── Rust fast-path: flatten + chunk + enrich + serialize in one off-thread call ──
		const canUseRust = !overrideOpts?.useMsgpack && !overrideOpts?.useKeyCompaction;
		if (canUseRust) {
			const useCompression = overrideOpts?.useDeflate ?? false;
			const batchConfig: BatchConfig = {
				payloadFormat,
				maxReadingsPerChunk: maxPointsPerMessage ?? 1000,
				maxPacketSizeBytes: maxPacketSizeBytes,
				filterBadQuality,
				compress: useCompression,
				compressionLevel: 3,
				externalNodeName,
				externalGroupName,
				timestampMs,
				timestampIso: payloadFormat === 'custom' ? new Date(timestampMs).toISOString() : undefined,
				protocol: payloadFormat === 'custom' ? this.protocol : undefined,
				msgId: payloadFormat === 'custom' ? msgId : undefined,
				mlSchema: datasetConfig ? 'iotistica.ml.v2' : 'iotistica.ml.v1',
				context: context ?? undefined,
				dataset: datasetConfig ? {
					id: String(datasetConfig.id),
					name: datasetConfig.name,
					windowSecs: datasetConfig.window_secs,
					missingValues: datasetConfig.missing_values,
					normalization: datasetConfig.normalization,
					excludeBadQuality: !!datasetConfig.exclude_bad_quality,
					removeOutliers: !!datasetConfig.remove_outliers,
					outlierMethod: datasetConfig.outlier_method,
					outputFormat: datasetConfig.output_format,
				} : undefined,
			};

			const stringifyStart = performance.now();
			const jsonStr = JSON.stringify(messages);
			const jsonBuf = Buffer.from(jsonStr, 'utf8');
			const stringifyMs = performance.now() - stringifyStart;

			const rustBatchStart = performance.now();
			const batchResult = await PublishFormatter.processBatchFromJson(jsonBuf, batchConfig);
			const rustWallMs = performance.now() - rustBatchStart;

			if (batchResult) {
				this.logger?.info('[Publish:Rust] batch completed', {
					component: LogComponents.agent,
					endpointName,
					path: 'rust-json',
					chunkCount: batchResult.chunks.length,
					totalReadings: batchResult.totalReadingsInput,
					chunked: batchResult.successfullyChunked,
					quarantined: batchResult.quarantinedCount,
					metaMs: metaMs.toFixed(2),
					stringifyMs: stringifyMs.toFixed(2),
					jsonParseMs: batchResult.timing.jsonParseMs.toFixed(2),
					jsonBytes: jsonBuf.length,
					wallMs: rustWallMs.toFixed(2),
					flattenMs: batchResult.timing.flattenMs.toFixed(2),
					chunkMs: batchResult.timing.chunkMs.toFixed(2),
					enrichMs: batchResult.timing.enrichMs.toFixed(2),
					serializeMs: batchResult.timing.serializeMs.toFixed(2),
					compressMs: batchResult.timing.compressMs.toFixed(2),
					totalOffThreadMs: batchResult.timing.totalMs.toFixed(2),
					mainThreadMs: (rustWallMs - batchResult.timing.totalMs).toFixed(2),
					compressed: useCompression,
					payloadFormat,
					totalPayloadBytes: batchResult.chunks.reduce((s, c) => s + (c.compressedBytes || c.jsonBytes), 0),
				});

				if (batchResult.quarantinedCount > 0) {
					this.logger?.warn('[Publish:Rust] readings quarantined', {
						component: LogComponents.devicePublish,
						endpointName,
						quarantinedCount: batchResult.quarantinedCount,
						totalReadings: batchResult.totalReadingsInput,
					});
				}

				const payloads: Array<{ payload: string | Buffer; info?: CompressionInfo }> = [];
				for (const chunk of batchResult.chunks) {
					const payload = chunk.compressed ?? chunk.jsonString!;
					const info: CompressionInfo = {
						method: chunk.compressed ? 'json+deflate' : 'json',
						originalSize: chunk.jsonBytes,
						compressedSize: chunk.compressedBytes,
						ratio: chunk.compressed
							? ((chunk.jsonBytes - chunk.compressedBytes) / chunk.jsonBytes) * 100
							: 0,
						compressionMs: 0,
						isBaseline: false,
					};
					payloads.push({ payload, info });
				}

				if (payloads.length === 1) {
					compressedPayloadCache.set(cacheKey, payloads[0].payload);
					if (payloads[0].info) compressionInfoCache.set(cacheKey, payloads[0].info);
				}
				return payloads;
			}
		}

		// ── JS fallback (when native module unavailable or msgpack/dictionary needed) ──
		this.logger?.info('[Publish:JS] using JS fallback path', {
			component: LogComponents.agent,
			endpointName,
			path: 'js-fallback',
			reason: !canUseRust ? 'msgpack/dictionary compression' : 'native module unavailable',
			readingCount: messages.length,
			payloadFormat,
		});

		const jsFallbackStart = performance.now();
		// Flatten wrapper messages (which contain nested .readings[] arrays) into
		// individual readings so the chunker estimates per-reading sizes, not per-wrapper.
		const readings: ProtocolMessage[] = this.collectTagRecords(messages);

		// Use PayloadChunker to split at reading level BEFORE serialization
		const chunker = new PayloadChunker({
			maxReadingsPerChunk: maxPointsPerMessage ?? 1000,
			maxPacketSizeBytes: maxPacketSizeBytes ?? Number.MAX_SAFE_INTEGER,
			providerName: destinationType ?? 'unknown',
			destinationId: destinationId ?? 0,
		});

		const chunkResult = chunker.chunk(readings, payloadFormat === 'tags' ? 'ecp' : payloadFormat);

		this.logger?.debug('[Publish] Chunker result', {
			component: LogComponents.devicePublish,
			endpointName,
			payloadFormat,
			inputMessages: messages.length,
			flattenedReadings: readings.length,
			chunks: chunkResult.chunks.length,
			quarantined: chunkResult.quarantined.length,
			failed: chunkResult.failed.length,
			maxPacketSizeBytes: maxPacketSizeBytes ?? 'unlimited',
			maxReadingsPerChunk: maxPointsPerMessage ?? 1000,
		});

		// Log quarantined readings
		if (chunkResult.quarantined.length > 0) {
			this.logger?.warn('[Publish] Readings quarantined — estimated size exceeds max packet', {
				component: LogComponents.devicePublish,
				endpointName,
				quarantinedCount: chunkResult.quarantined.length,
				totalReadings: readings.length,
				maxSafeBytes: Math.floor((maxPacketSizeBytes ?? 1024 * 1024) * 0.9),
				sampleSizes: chunkResult.quarantined.slice(0, 3).map(q => q.estimatedBytes),
			});
			for (const q of chunkResult.quarantined) {
				this.quarantineStore.add(
					q.reading,
					q.estimatedBytes,
					maxPacketSizeBytes ?? Number.MAX_SAFE_INTEGER,
					destinationId ?? 0,
					payloadFormat,
				);
			}
		}

		// If all readings were quarantined, return empty array (no valid payloads to send)
		if (chunkResult.chunks.length === 0) {
			this.logger?.warn('[Publish] All readings quarantined — no payloads to send', {
				component: LogComponents.devicePublish,
				endpointName,
				payloadFormat,
				totalReadings: readings.length,
				quarantined: chunkResult.quarantined.length,
			});
			return [];
		}

		// Serialize and compress each chunk independently
		const serializeStart = performance.now();
		const payloads: Array<{ payload: string | Buffer; info?: CompressionInfo }> = [];

		for (const readingChunk of chunkResult.chunks) {
			// Build enriched payload per chunk — enrichment runs here, not in a discarded whole-batch pass
			let chunkPayload: Record<string, unknown>;

			if (payloadFormat === 'tags' || payloadFormat === 'ecp') {
				const chunkTagRecords = this.collectTagRecords(readingChunk.readings as ProtocolMessage[]);
				const allTags = chunkTagRecords
					.map((message, index) => this.mapTagPayload(message, index, payloadFormat, filterBadQuality))
					.filter((tag): tag is TagPayload => tag !== null);
				const tags = payloadFormat === 'ecp'
					? [...new Map(allTags.map((t) => [t.name, t])).values()]
					: allTags;
				chunkPayload = { timestamp: timestampMs, node: externalNodeName, group: externalGroupName, tags };
			} else if (payloadFormat === 'custom') {
				chunkPayload = {
					timestamp: new Date().toISOString(), protocol: this.protocol,
					messages: readingChunk.readings, msgId,
				};
			} else {
				const features = (readingChunk.readings as ProtocolMessage[])
					.map((message, index) => this.mapMlFeaturePayload(message, index));
				chunkPayload = {
					timestamp: timestampMs, node: externalNodeName, group: externalGroupName,
					schema: datasetConfig ? 'iotistica.ml.v2' : 'iotistica.ml.v1', features,
				};
				if (datasetConfig) {
					chunkPayload.dataset = {
						id: datasetConfig.id, name: datasetConfig.name,
						windowSecs: datasetConfig.window_secs, missingValues: datasetConfig.missing_values,
						normalization: datasetConfig.normalization,
						excludeBadQuality: !!datasetConfig.exclude_bad_quality,
						removeOutliers: !!datasetConfig.remove_outliers,
						outlierMethod: datasetConfig.outlier_method,
						outputFormat: datasetConfig.output_format,
					};
				}
			}
			if (context) chunkPayload.context = context;

			// Serialize via Rust (or Node.js fallback)
			const serialized = await PublishFormatter.serializePayload(chunkPayload);
			const chunkJsonString = serialized.jsonString;
			const chunkJsonBytes = serialized.jsonBytes;

			if (readingChunk.chunkIndex === 0) {
				this.logger?.debug('[Publish] First chunk serialized', {
					component: LogComponents.devicePublish,
					endpointName,
					payloadFormat,
					chunkIndex: readingChunk.chunkIndex,
					readingsInChunk: readingChunk.readings.length,
					jsonBytes: chunkJsonBytes,
					serializeMs: serialized.serializeMs.toFixed(2),
					totalChunks: chunkResult.chunks.length,
				});
			}

			// Optimization: bypass compress() if overrideOpts indicates no compression
			if (overrideOpts && !Object.values(overrideOpts).some(v => v)) {
				// No compression: use JSON directly
				const info: CompressionInfo = {
					method: 'json',
					originalSize: chunkJsonBytes,
					compressedSize: chunkJsonBytes,
					ratio: 0,
					compressionMs: 0,
					isBaseline: false,
				};
				payloads.push({ payload: chunkJsonString, info });
			} else {
				// Apply compression to this chunk
				const { payload, info } = await this.compressor.compress(
					{ dummy: true }, // We already have JSON string, so pass dummy object
					chunkJsonBytes,
					this.stats.data.messagesPublished,
					overrideOpts,
					{ jsonString: chunkJsonString, jsonBytes: chunkJsonBytes },
				);
				payloads.push({ payload, info });
			}
		}

		const serializeDurationMs = performance.now() - serializeStart;
		const jsTotalMs = performance.now() - jsFallbackStart;

		this.logger?.info('[Publish:JS] batch completed', {
			component: LogComponents.agent,
			endpointName,
			path: 'js-fallback',
			chunkCount: chunkResult.chunks.length,
			totalReadings: readings.length,
			serializeMs: serializeDurationMs.toFixed(2),
			totalMs: jsTotalMs.toFixed(2),
			payloadFormat,
			totalPayloadBytes: payloads.reduce((sum, p) => sum + (typeof p.payload === 'string' ? Buffer.byteLength(p.payload) : p.payload.length), 0),
		});

		// The legacy cache holds one payload; never cache a partial multi-chunk batch.
		if (payloads.length === 1) {
			compressedPayloadCache.set(cacheKey, payloads[0].payload);
			if (payloads[0].info) {
				compressionInfoCache.set(cacheKey, payloads[0].info);
			}
		}

		return payloads;
	}

	private normalizeExternalGroupName(endpointName: string): string {
		return endpointName.replace(/(?:^|[-_\s])pipe$/i, '').replace(/[-_\s]+$/g, '');
	}

	private resolveExternalNodeName(
		externalGroupName: string,
		messages: ProtocolMessage[],
		tagRecords: ProtocolMessage[],
	): string {
		const candidates = [
			...messages,
			...tagRecords,
		];

		for (const candidate of candidates) {
			const resolved = this.readExternalNodeCandidate(candidate);
			if (resolved) {
				return this.normalizeExternalGroupName(resolved);
			}
		}

		return externalGroupName;
	}

	private readExternalNodeCandidate(message: ProtocolMessage): string | null {
		const value = message.deviceName
			?? message.device_name
			?? message.resolvedDisplayName
			?? message.resolved_display_name
			?? message.sourceDeviceName
			?? message.source_device_name
			?? null;

		if (typeof value !== 'string') {
			return null;
		}

		const trimmed = value.trim();
		return trimmed.length > 0 ? trimmed : null;
	}

	private resolveRecordMetric(record: ProtocolMessage): string {
		return String(
			record?.metric ?? record?.metric_name ?? record?.nodeName ?? record?.name ?? record?.tag ?? record?.id ?? '—',
		);
	}

	/**
	 * "Publish interval" (route_json.minIntervalMs) enforcement for ONE destination binding.
	 * Reactive, drop-only, per-point throttle — mirrors SocketServer's ClientSubscription
	 * .lastSentAt/applyRoutingRules(), but scoped per (subscription, device, metric) instead of
	 * per whole client. No pending-value cache or scheduled flush: a throttled point is simply
	 * omitted from THIS tick's payload for THIS binding; next time it arrives after the interval
	 * elapses, whatever is current at that moment is admitted — never backfilled or caught up.
	 *
	 * "Admitted"/lastAllowedAtByPoint, not "sent"/"delivered": this gates what's INCLUDED in the
	 * outgoing payload, not confirmed successful delivery — see lastAllowedAtByPoint's doc
	 * comment for why no clean, granular-enough success signal exists to tie this to instead.
	 *
	 * Non-mutating: `messages` and any nested `.readings` are never written in place — the same
	 * objects are shared with every other binding in this tick's collectRouteEntries() loop and
	 * were already handed off earlier (anomaly/quality processing, activityMonitor tracking).
	 */
	private filterMessagesForPublishInterval(
		messages: ProtocolMessage[],
		records: ProtocolMessage[],
		subscriptionId: number | null,
		endpointName: string,
		minIntervalMs: number,
	): ProtocolMessage[] {
		const now = Date.now();
		const allowed = new Set<ProtocolMessage>();

		for (const record of records) {
			const sourceName = this.readExternalNodeCandidate(record) ?? endpointName;
			const metric = this.resolveRecordMetric(record);
			const key = `${subscriptionId ?? 'none'}:${sourceName}:${metric}`;
			const lastAllowedAt = this.lastAllowedAtByPoint.get(key) ?? 0;
			if (lastAllowedAt > 0 && now - lastAllowedAt < minIntervalMs) {
				continue; // too soon since this point was last admitted for THIS subscription — drop
			}
			this.lastAllowedAtByPoint.set(key, now);
			allowed.add(record);
		}

		if (allowed.size === records.length) {
			return messages; // nothing throttled this tick — identical to the unthrottled path
		}

		// Rebuild preserving the original nested shape (rather than returning a flattened leaf
		// array) — buildPayload()'s 'custom' format embeds `messages` verbatim, including each
		// wrapper's .readings[]; flattening here would silently change that wire shape for any
		// 'custom'-format subscription the moment a Publish Interval is set. 'tags'/'ecp'/'ml'
		// are unaffected either way since buildPayload() re-flattens via collectTagRecords()
		// internally, which is idempotent on an already-flat array.
		const rebuilt: ProtocolMessage[] = [];
		for (const message of messages) {
			if (Array.isArray(message.readings)) {
				const keptReadings = message.readings.filter((reading) => allowed.has(reading));
				if (keptReadings.length === 0) continue;
				rebuilt.push(
					keptReadings.length === message.readings.length ? message : { ...message, readings: keptReadings },
				);
				continue;
			}
			if (allowed.has(message)) rebuilt.push(message);
		}
		return rebuilt;
	}

	private rebuildMessagesFromAllowed(messages: ProtocolMessage[], allowed: Set<ProtocolMessage>): ProtocolMessage[] {
		const rebuilt: ProtocolMessage[] = [];
		for (const message of messages) {
			if (Array.isArray(message.readings)) {
				const keptReadings = message.readings.filter((reading) => allowed.has(reading));
				if (keptReadings.length === 0) continue;
				rebuilt.push(
					keptReadings.length === message.readings.length ? message : { ...message, readings: keptReadings },
				);
				continue;
			}
			if (allowed.has(message)) rebuilt.push(message);
		}
		return rebuilt;
	}

	private inferEcpType(value: unknown): 1 | 2 | 3 | 4 {
		if (typeof value === 'boolean') {
			return 1;
		}

		if (typeof value === 'number') {
			if (Number.isInteger(value)) {
				return 2;
			}
			return 3;
		}

		return 4;
	}

	private async persistQueuedBatch(
		topic: string,
		data: PublishPayload,
		msgId: string,
		jsonString: string,
		jsonBytes: number,
	): Promise<number> {
		const MessageBufferModel = await this.getMessageBufferModel();

		return MessageBufferModel.enqueue({
			endpoint_name: this.config.name || 'unknown',
			topic,
			qos: 1,
			payload: jsonString,
			msg_id: msgId,
			payload_bytes: jsonBytes,
		});
	}

	private async persistClaimedBatch(
		topic: string,
		data: PublishPayload,
		msgId: string,
		jsonString: string,
		jsonBytes: number,
	): Promise<{ id: number; lockId: string }> {
		const MessageBufferModel = await this.getMessageBufferModel();
		const lockId = `inline-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

		const id = MessageBufferModel.enqueueClaimed(
			{
				endpoint_name: this.config.name || 'unknown',
				topic,
				qos: 1,
				payload: jsonString,
				msg_id: msgId,
				payload_bytes: jsonBytes,
			},
			lockId,
		);

		return { id, lockId };
	}

	private async publishOnline(
		topic: string,
		data: PublishPayload,
		msgId: string,
		baselineSize: number,
		messageCount: number,
		batchBytes: number,
		enriched: ProtocolMessage[],
		endpointName: string,
		jsonString: string,
		jsonBytes: number,
	): Promise<void> {
		if (this.needStop) return;
		let bufferedRecordId: number | undefined;
		let publishConfirmed = false;
		const destinationContext = this.getPublishDestinationLogContext(topic);
		const needsDurableBuffer = this.bindings.some(b => b.publisher.type !== 'noop');

		try {
			const onlinePhaseStart = performance.now();
			// When buildPayload deferred its stringify (jsonString === ''),
			// per-subscription routing handles serialization via Rust batch.
			// Skip the durable buffer (it would store the wrong payload format
			// anyway — global format vs per-subscription format) and the global
			// compression cache (the key never matches per-subscription lookups).
			const stringifyDeferred = jsonString === '';

			if (needsDurableBuffer && !stringifyDeferred) {
				const claimed = await this.persistClaimedBatch(topic, data, msgId, jsonString, jsonBytes);
				bufferedRecordId = claimed.id;
				if (this.needStop) {
					const MessageBufferModel = await this.getMessageBufferModel();
					MessageBufferModel.markRetryFailed(claimed.id, 'Publish interrupted during shutdown');
					return;
				}
			} else if (this.needStop) {
				return;
			}
			const persistMs = performance.now() - onlinePhaseStart;

			const compressedPayloadCache = new Map<string, string | Buffer>();
			const compressionInfoCache = new Map<string, CompressionInfo>();

			const compressStart = performance.now();
			if (!stringifyDeferred) {
				// Check if any subscription requires compression (not "none"/null)
				const needsGlobalCompress = this.bindings.some(b =>
					this.resolveDestinationTopic(b, topic) !== null &&
					this.matchesSubscription(b.subscription) &&
					b.subscription.compression !== null
				);

				// Optimization: bypass compress() if all subscriptions have compression="none"
				// Still route and publish to all destinations
				if (!needsGlobalCompress) {
					// Use cached JSON directly without compression (avoid unnecessary Buffer copy)
					const info: CompressionInfo = {
						method: 'json',
						originalSize: baselineSize,
						compressedSize: jsonBytes,
						ratio: 0,
						compressionMs: 0,
						isBaseline: false,
					};
					compressedPayloadCache.set(`${this.payloadFormat}::global::fq=false`, jsonString);
					compressionInfoCache.set(`${this.payloadFormat}::global::fq=false`, info);
				} else {
					// Compression needed: call compress() normally
					const { payload, info } = await this.compressor.compress(data, baselineSize, this.stats.data.messagesPublished, undefined, { jsonString, jsonBytes });
					if (this.needStop) {
						if (bufferedRecordId !== undefined) {
							const MessageBufferModel = await this.getMessageBufferModel();
							MessageBufferModel.markRetryFailed(bufferedRecordId, 'Publish interrupted during shutdown');
						}
						return;
					}
					compressedPayloadCache.set(`${this.payloadFormat}::global::fq=false`, payload);
					compressionInfoCache.set(`${this.payloadFormat}::global::fq=false`, info);
				}
			}
			const compressCacheMs = performance.now() - compressStart;

			const routeStart = performance.now();
			const routed = await this.routePublishBatch(topic, compressedPayloadCache, compressionInfoCache, endpointName, enriched);
			const routeMs = performance.now() - routeStart;
			this.logger?.debug('[Metrics] publishOnline phase breakdown', {
				component: LogComponents.devicePublish,
				endpoint: endpointName,
				routed,
				messageCount,
				stringifyDeferred,
				persistMs: +persistMs.toFixed(1),
				compressCacheMs: +compressCacheMs.toFixed(1),
				routeMs: +routeMs.toFixed(1),
				totalOnlineMs: +(performance.now() - onlinePhaseStart).toFixed(1),
				cacheKeys: [...compressedPayloadCache.keys()],
			});
			publishConfirmed = true;

			if (bufferedRecordId !== undefined) {
				const MessageBufferModel = await this.getMessageBufferModel();
				MessageBufferModel.deleteByIds([bufferedRecordId]);
			}
			if (routed) {
				// This point is only reached after routePublishBatch() has already delivered
				// the batch to the destination plugin without throwing — always "Published",
				// never "Buffered". mqttConnection here is the agent's own shared default
				// connection (unrelated to the destination plugin's own client), so its
				// publish mode describes a different link entirely and must not be used to
				// relabel this destination's delivery outcome. Surface it as separate
				// diagnostic context instead, only when actually degraded.
				const cloudLinkMode = this.mqttConnection.getPublishMode?.();
				this.stats.recordPublish(messageCount, batchBytes);
				const compressionInfo = compressionInfoCache.get(`${this.payloadFormat}::global::fq=false`);
				if (compressionInfo) {
					this.stats.logPublishSuccess(messageCount, batchBytes, compressionInfo, endpointName, this.logger, {
						protocol: this.protocol,
						...destinationContext,
						...(cloudLinkMode && cloudLinkMode !== 'direct' ? { cloudLinkMode } : {}),
					});
				}
			}
		} catch (err) {
			this.logger?.error('Publish batch failed', err, { source: endpointName, protocol: this.protocol, ...destinationContext });
			await this.handlePublishFailure(endpointName, err, bufferedRecordId, publishConfirmed, topic, data, msgId, messageCount, jsonString, jsonBytes);
		}
	}

	private async handlePublishFailure(
		endpointName: string,
		err: unknown,
		bufferedRecordId: number | undefined,
		publishConfirmed: boolean,
		topic: string,
		data: PublishPayload,
		msgId: string,
		messageCount: number,
		jsonString: string,
		jsonBytes: number,
	): Promise<void> {
		try {
			if (publishConfirmed) {
				this.logger?.error('Durable buffer cleanup failed after publish', {
					source: endpointName,
					error: err instanceof Error ? err.message : String(err),
				});
				return;
			}

			if (bufferedRecordId !== undefined) {
				const MessageBufferModel = await this.getMessageBufferModel();
				MessageBufferModel.markRetryFailed(
					bufferedRecordId,
					err instanceof Error ? err.message : String(err),
				);
				this.logger?.warn('Queued failed publish for durable retry', { source: endpointName });
				return;
			}

			// Lazy-compute jsonString for the error/retry path if it was deferred
			if (jsonString === '' && data) {
				jsonString = JSON.stringify(data);
				jsonBytes = Buffer.byteLength(jsonString, 'utf8');
			}
			await this.publishOffline(topic, data, msgId, messageCount, jsonString, jsonBytes);
			this.logger?.warn('Buffered failed publish to durable storage', { source: endpointName });
		} catch (bufferError) {
			this.logger?.error('Durable buffer write failed', {
				source: endpointName,
				error: bufferError instanceof Error ? bufferError.message : String(bufferError),
			});
		}
	}

	private getPublishDestinationLogContext(_topic?: string): Record<string, unknown> | undefined {
		if (this.bindings.length === 0) {
			return undefined;
		}

		const online: string[] = [];
		const buffered: string[] = [];
		for (const binding of this.bindings) {
			const destId = binding.publisher.id ?? -1;
			if (destId === -1) continue;
			const name = binding.publisher.name;
			if (!name) continue;
			if (online.includes(name) || buffered.includes(name)) continue;
			const entry = this.pluginByDestinationId.get(destId);
			if (entry?.plugin.isConnected()) {
				online.push(name);
			} else {
				buffered.push(name);
			}
		}

		if (online.length === 0 && buffered.length === 0) return undefined;
		return {
			...(online.length > 0 ? { destinations: online } : {}),
			...(buffered.length > 0 ? { buffered } : {}),
		};
	}

	private async publishOffline(
		topic: string,
		data: PublishPayload,
		msgId: string,
		messageCount: number,
		jsonString: string,
		jsonBytes: number,
	): Promise<void> {
		if (this.needStop) return;
		await this.bufferOfflineMessages(topic, data, msgId, messageCount, jsonString, jsonBytes);
	}

	private async bufferOfflineMessages(
		topic: string,
		data: PublishPayload,
		msgId: string,
		messageCount: number,
		jsonString: string,
		jsonBytes: number,
	): Promise<void> {
		const name = this.config.name || 'unknown';
		this.logger?.warn('Buffering messages (destination offline)', { source: name, messages: messageCount });
		try {
			await this.persistQueuedBatch(topic, data, msgId, jsonString, jsonBytes);
		} catch (err) {
			this.logger?.error('Buffer messages failed', err, { source: name, messages: messageCount });
		}
	}

	// eslint-disable-next-line @typescript-eslint/consistent-type-imports
	private async getMessageBufferModel(): Promise<typeof import('../../db/models/buffer.model.js').MessageBufferModel> {
		if (this.messageBufferModel) {
			return this.messageBufferModel;
		}

		if (!this.messageBufferModelPromise) {
			this.messageBufferModelPromise = import('../../db/models/index.js')
				.then(({ MessageBufferModel }) => {
					this.messageBufferModel = MessageBufferModel;
					return MessageBufferModel;
				})
				.finally(() => {
					this.messageBufferModelPromise = undefined;
				});
		}

		return this.messageBufferModelPromise;
	}

	private startBufferTimer(): void {
		if (this.needStop) return;
		this.clearBufferTimer();
		this.bufferTimer = setInterval(() => {
			if (this.needStop) return;
			if (this.batcher.messageCount > 0) this.publishBatch();
			else this.flushPendingDatasetAccumulators();
		}, this.config.bufferTimeMs);
	}

	private clearBufferTimer(): void {
		if (this.bufferTimer) {
			clearInterval(this.bufferTimer);
			this.bufferTimer = null;
		}
	}

	private startDestinationHealthMonitor(): void {
		this.stopDestinationHealthMonitor();
		this.destinationHealthTimer = setInterval(() => {
			this.checkDestinationHealth().catch((err) => {
				this.logger?.error('Destination health check failed', err instanceof Error ? err : new Error(String(err)));
			});
		}, DESTINATION_HEALTH_INTERVAL_MS);
	}

	private stopDestinationHealthMonitor(): void {
		if (this.destinationHealthTimer) {
			clearInterval(this.destinationHealthTimer);
			this.destinationHealthTimer = null;
		}
		this.disconnectedSince.clear();
	}

	// Phase 6-R1: Metrics collection for queue health and backpressure analysis
	private startMetricsReporting(): void {
		if (this.needStop) return;
		this.stopMetricsReporting();
		this.metricsReportingInterval = setInterval(() => {
			this.reportQueueMetrics();
		}, 10_000); // Report every 10 seconds
	}

	private stopMetricsReporting(): void {
		if (this.metricsReportingInterval) {
			clearInterval(this.metricsReportingInterval);
			this.metricsReportingInterval = null;
		}
	}

	private reportQueueMetrics(): void {
		if (this.needStop || !this.logger) return;

		const queueMessages = this.batcher.messageCount;
		const queueBytes = this.batcher.totalBytes;
		const queueMB = (queueBytes / (1024 * 1024)).toFixed(2);
		const receivedCount = this.batcher.totalReceived;
		const publishedCount = this.stats.data.messagesPublished;
		const pendingCount = receivedCount - publishedCount;
		
		// Calculate average pause duration if we've had pauses
		const avgPauseDurationMs = this.socketPauseCount > 0 
			? Math.round(this.socketPauseDurationMs / this.socketPauseCount)
			: 0;

		// Calculate throughput (messages per second)
		const ipcThroughputMsgSec = pendingCount > 0 ? Math.round(pendingCount * 1000 / (Date.now() - this.publishingStartedAt || 1)) : 0;

		this.logger?.info('[Metrics] Queue health report', {
			component: LogComponents.devicePublish,
			endpoint: this.config.name || 'unknown',
			queueMessages,
			queueBytes,
			queueMB: parseFloat(queueMB),
			totalReceived: receivedCount,
			totalPublished: publishedCount,
			pendingMessages: pendingCount,
			socketPauseCount: this.socketPauseCount,
			avgPauseDurationMs,
			ipcThroughputMsgSec,
			heapUsedMB: (this.getHeapUsedMB()).toFixed(1),
		});
	}

	private getHeapUsedMB(): number {
		const heapStats = getHeapStatistics();
		return heapStats.total_heap_size / (1024 * 1024);
	}

	private async checkDestinationHealth(): Promise<void> {
		if (this.needStop) return;

		const seen = new Set<IPublishPlugin>();
		for (const [destId, { plugin, name: destName, type: destType }] of this.pluginByDestinationId) {
			if (seen.has(plugin)) continue;
			seen.add(plugin);
			const connected = plugin.isConnected();

			if (connected) {
				const offlineSince = this.disconnectedSince.get(plugin);
				if (offlineSince !== undefined) {
					const downtimeMs = Date.now() - offlineSince;
					this.logger?.info('Destination online', {
						destination: destName,
						destinationType: destType,
						destinationId: destId,
						downtimeSeconds: Math.round(downtimeMs / 1000),
					});
					this.disconnectedSince.delete(plugin);
					try { PublishDestinationsModel.update(destId, { last_error: null, last_error_at: null }); } catch { /* best-effort */ }
				}
				continue;
			}

			if (!this.disconnectedSince.has(plugin)) {
				this.disconnectedSince.set(plugin, Date.now());
				this.logger?.info('Destination offline', {
					destination: destName,
					destinationType: destType,
					destinationId: destId,
				});
				try { PublishDestinationsModel.update(destId, { last_error: 'Connection lost', last_error_at: new Date() }); } catch { /* best-effort */ }
				continue;
			}

			const offlineSince = this.disconnectedSince.get(plugin)!;
			const offlineMs = Date.now() - offlineSince;
			if (offlineMs < RECONNECT_FORCE_AFTER_MS) continue;

			this.logger?.info('Destination reconnect forced', {
				destination: destName,
				destinationType: destType,
				destinationId: destId,
				offlineSeconds: Math.round(offlineMs / 1000),
			});

			try {
				await plugin.stop();
				await plugin.start();
				this.disconnectedSince.set(plugin, Date.now());
				this.logger?.info('Destination reconnecting', {
					destination: destName,
					destinationType: destType,
					destinationId: destId,
				});
			} catch (err) {
				const errMsg = err instanceof Error ? err.message : String(err);
				this.disconnectedSince.set(plugin, Date.now());
				this.logger?.warn('Destination reconnect failed', {
					destination: destName,
					destinationType: destType,
					destinationId: destId,
					error: errMsg,
				});
				try { PublishDestinationsModel.update(destId, { last_error: `Reconnect failed: ${errMsg}`, last_error_at: new Date() }); } catch { /* best-effort */ }
			}
		}
	}

	private attachConnectionHandlers(): void {
		if (this.connectionHandlersAttached) return;
		this.connection.on('connected', this.onConnected);
		this.connection.on('data', this.onData);
		this.connection.on('error', this.onConnectionError);
		this.connection.on('disconnected', this.onDisconnected);
		this.connection.on('reconnecting', this.onReconnecting);
		this.connectionHandlersAttached = true;
	}

	private detachConnectionHandlers(): void {
		if (!this.connectionHandlersAttached) return;
		this.connection.off('connected', this.onConnected);
		this.connection.off('data', this.onData);
		this.connection.off('error', this.onConnectionError);
		this.connection.off('disconnected', this.onDisconnected);
		this.connection.off('reconnecting', this.onReconnecting);
		this.connectionHandlersAttached = false;
	}

	private isConnected(): boolean {
		const plugins = this.getUniquePlugins();
		if (plugins.length === 0) {
			return false;
		}

		return plugins.some((plugin) => plugin.isConnected());
	}

	public getPublishDestinationInfo(): PublishDestinationInfo[] {
		if (this.bindings.length === 0) {
			return [];
		}

		const byDestination = new Map<number, PublishDestinationInfo>();

		for (const binding of this.bindings) {
			const destinationId = binding.publisher.id ?? -1;
			const normalizedDestinationType = normalizeTarget(binding.publisher.type);
			const existing = byDestination.get(destinationId);
			if (!existing) {
				byDestination.set(destinationId, {
					destinationId: binding.publisher.id,
					destinationName: binding.publisher.name,
					destinationType: normalizedDestinationType,
					subscriptionIds: binding.subscription.id !== undefined ? [binding.subscription.id] : [],
					topics: this.normalizeTopics(binding.subscription.topics),
				});
				continue;
			}

			if (binding.subscription.id !== undefined && !existing.subscriptionIds.includes(binding.subscription.id)) {
				existing.subscriptionIds.push(binding.subscription.id);
			}

			for (const topic of this.normalizeTopics(binding.subscription.topics)) {
				if (!existing.topics.includes(topic)) {
					existing.topics.push(topic);
				}
			}
		}

		for (const destination of byDestination.values()) {
			destination.subscriptionIds.sort((a, b) => a - b);
			destination.topics.sort();
		}

		return Array.from(byDestination.values());
	}

	public getDestinationHealthMap(): Map<number, boolean> {
		const map = new Map<number, boolean>();
		for (const [destId, { plugin }] of this.pluginByDestinationId) {
			map.set(destId, plugin.isConnected());
		}
		return map;
	}

	private resolveDestinationTopic(binding: HostBinding, sourceTopic: string): string | null {
		if ((binding.publisher.id ?? -1) === -1) {
			return sourceTopic;
		}

		// Iotistica always publishes on the agent's structured MQTT topic regardless of what's stored
		if (binding.publisher.type === 'iotistica') {
			return agentTopic(this.deviceUuid, 'endpoints', this.config.mqttTopic);
		}

		const route = binding.subscription.route_json as PublishSubscriptionRoute | null;
		const destinationTopic = typeof route?.topic === 'string' ? route.topic.trim() : '';
		if (destinationTopic.length === 0) {
			// InfluxDB uses an optional measurement name — empty topic is valid, plugin defaults to 'metrics'.
			// TimescaleDB has no per-topic column at all, so an empty topic is likewise valid and ignored.
			// Noop discards payloads without using a destination topic.
			if (binding.publisher.type === 'influxdb' || binding.publisher.type === 'timescaledb' || binding.publisher.type === 'socket' || binding.publisher.type === 'noop') {
				return '';
			}
			this.logger?.warn('Skipping publish binding without route_json.topic destination', {
				component: LogComponents.devicePublish,
				protocol: this.protocol,
				endpoint: this.endpointName,
				destinationId: binding.publisher.id,
				destinationName: binding.publisher.name,
				subscriptionId: binding.subscription.id,
			});
			return null;
		}

		return destinationTopic;
	}

	private async routePublishBatch(
		sourceTopic: string,
		compressedPayloadCache: Map<string, string | Buffer>,
		compressionInfoCache: Map<string, CompressionInfo>,
		endpointName: string,
		messages: ProtocolMessage[],
	): Promise<boolean> {
		if (this.bindings.length === 0) {
			throw new Error('No publish destinations configured');
		}

		const routeStats = { resolvedDestinations: 0 };
		const entries = await this.collectRouteEntries(sourceTopic, compressedPayloadCache, compressionInfoCache, endpointName, messages, routeStats);
		if (entries.length === 0) {
			this.logger?.warn('[Publish] routePublishBatch: no route entries', {
				component: LogComponents.devicePublish,
				endpointName,
				bindings: this.bindings.length,
				resolvedDestinations: routeStats.resolvedDestinations,
				cacheKeys: [...compressedPayloadCache.keys()],
			});
			// Bindings that resolved a destination but had nothing to send (source filters,
			// dataset windowing, throttling) are not a failure.
			if (routeStats.resolvedDestinations > 0) {
				return false;
			}
			throw new Error('No valid publish destinations configured (missing route_json.topic)');
		}

		const results = await Promise.allSettled(entries.map(([plugin, batch]) => plugin.publishBatch(batch)));
		const failures = results.filter((result) => result.status === 'rejected');
		if (failures.length === 0) {
			return true;
		}

		if (failures.length === results.length) {
			const first = failures[0]?.reason;
			throw first instanceof Error ? first : new Error(String(first));
		}
		return true;
	}

	private async collectRouteEntries(
		sourceTopic: string,
		compressedPayloadCache: Map<string, string | Buffer>,
		compressionInfoCache: Map<string, CompressionInfo>,
		endpointName: string,
		messages: ProtocolMessage[],
		routeStats?: { resolvedDestinations: number },
	): Promise<Array<[IPublishPlugin, PublishBatchItem[]]>> {

		const batchesByPlugin = new Map<IPublishPlugin, PublishBatchItem[]>();
		const eventRecordedPoints = new Set<string>();
		const flushDate = new Date();
		activityMonitor.setFlushTimestamp(flushDate.toISOString(), flushDate.getTime());
		for (const binding of this.bindings) {
			const destinationTopic = this.resolveDestinationTopic(binding, sourceTopic);
			if (destinationTopic === null) {
				continue;
			}
			if (routeStats) routeStats.resolvedDestinations++;

			const payloadFormat = this.resolvePayloadFormatForBinding(binding);
			const route = binding.subscription.route_json as PublishSubscriptionRoute | null;
			const routedMessages = this.filterMessagesForSourceRoute(messages, route, endpointName);

			this.logger?.debug('[Publish] Binding routing', {
				component: LogComponents.devicePublish,
				destination: binding.publisher.name,
				destinationType: binding.publisher.type,
				payloadFormat,
				subscriptionId: binding.subscription.id ?? null,
				hasDatasetPointKeys: !!binding.datasetPointKeys,
				datasetPointKeysSize: binding.datasetPointKeys?.size ?? 0,
				mlDatasetId: binding.subscription.ml_dataset_id ?? null,
				routedMessages: routedMessages.length,
				inputMessages: messages.length,
				sourceFilterMode: route?.sourceFilterMode ?? 'none',
			});

			if (routedMessages.length === 0 && (
				route?.sourceFilterMode === 'specific' ||
				(route?.includeDevices?.length ?? 0) > 0 ||
				(route?.excludeDevices?.length ?? 0) > 0
			)) {
				this.logger?.debug('[Publish] Binding skipped: source filter dropped all messages', {
					component: LogComponents.devicePublish,
					destination: binding.publisher.name,
				});
				continue;
			}
			const qualities = Array.isArray(route?.qualities) ? route.qualities : [];
			// Only drop bad-quality readings when the subscription explicitly restricts to
			// specific qualities and 'BAD' is not in that list.
			let filterBadQuality = qualities.length > 0 && !qualities.includes('BAD');
			if (binding.datasetConfig?.exclude_bad_quality) {
				filterBadQuality = true;
			}
			const subscriptionCompression = (binding.subscription.compression ?? null);

			// Dataset-linked subscriptions use windowed aggregation: accumulate matching
			// readings across buffer ticks, then flush all features as one combined
			// message when the sampling interval elapses.
			if (binding.datasetPointKeys && binding.subscription.id !== undefined) {
				const subscriptionId = binding.subscription.id;
				if (!this.sharedDatasetAccumulators) continue;
				const entry = this.sharedDatasetAccumulators.get(subscriptionId);
				if (!entry) continue;
				entry.destinationTopic = destinationTopic;

				const allowedKeys = binding.datasetPointKeys;
				const allRecords = this.collectTagRecords(routedMessages);
				for (const record of allRecords) {
					const pi = record.pointIdentity as PointIdentity | undefined;
					const sourceName = this.readExternalNodeCandidate(record) ?? endpointName;
					const metric = pi?.normalizedName ?? this.resolveRecordMetric(record);
					const pointKey = JSON.stringify([sourceName, metric]);
					if (!allowedKeys.has(pointKey)) continue;
					if (filterBadQuality) {
						const quality = typeof record.quality === 'string' ? record.quality.toUpperCase() : undefined;
						if (quality === 'BAD') continue;
					}
					const feature = this.mapMlFeaturePayload(record, 0);
					const ts = typeof record.timestamp === 'string' ? new Date(record.timestamp).getTime() : Date.now();
					entry.features.set(pointKey, {
						feature,
						sourceName,
						observedAt: Number.isFinite(ts) ? ts : Date.now(),
					});
				}

				// Activity monitor recording for dataset points
				if (binding.publisher.id !== undefined) {
					for (const record of allRecords) {
						const pi = record.pointIdentity as PointIdentity | undefined;
						const sourceName = this.readExternalNodeCandidate(record) ?? endpointName;
						const metric = pi?.normalizedName ?? this.resolveRecordMetric(record);
						const pointKey = JSON.stringify([sourceName, metric]);
						if (!allowedKeys.has(pointKey)) continue;
						const pointIdentityFields = this.readPointIdentity(record);
						const rulesVersion = (record?.pointIdentity as PointIdentity | undefined)?.rulesVersion;
						const rawObjectName = typeof record?.rawObjectName === 'string' ? record.rawObjectName : undefined;
						const rawPointName = typeof record?.rawPointName === 'string' ? record.rawPointName : undefined;
						const params = {
							subscriptionId: binding.subscription.id ?? null,
							destinationId: binding.publisher.id,
							destinationName: binding.publisher.name,
							destinationType: binding.publisher.type,
							protocol: this.protocol,
							endpointName: sourceName,
							sourceEndpointUuid: typeof record.endpoint_uuid === 'string' ? record.endpoint_uuid : undefined,
							deviceUuid: typeof record.device_uuid === 'string' ? record.device_uuid : undefined,
							deviceDisplayName: typeof record.deviceDisplayName === 'string' ? record.deviceDisplayName : undefined,
							pointUuid: typeof record.pointUuid === 'string' ? record.pointUuid : undefined,
							metric,
							value: record?.value ?? record?.rawValue ?? null,
							unit: typeof record?.unit === 'string' ? record.unit : undefined,
							quality: typeof record?.quality === 'string' ? record.quality : undefined,
							pointCount: allRecords.length,
							...pointIdentityFields,
							...(rulesVersion && { rulesVersion }),
							...(rawObjectName && { rawObjectName }),
							...(rawPointName && { rawPointName }),
						};
						const eventKey = `${this.protocol}\0${sourceName}\0${metric}`;
						if (eventRecordedPoints.has(eventKey)) {
							activityMonitor.recordSubscriptionOnly(params);
						} else {
							activityMonitor.record(params);
							eventRecordedPoints.add(eventKey);
						}
					}
				}

				const now = Date.now();
				if (now - entry.lastFlushedAt >= entry.samplingIntervalMs && !entry.flushing) {
					await this.flushDatasetAccumulatorEntry(entry, binding, destinationTopic, endpointName, sourceTopic, batchesByPlugin);
				}

				continue;
			}

			// Non-dataset binding: standard point filtering and throttle path.
			const bindingMessages = routedMessages;

			// "Publish interval" throttle. `records` is computed eagerly whenever either the
			// throttle needs it OR the activityMonitor loop below needs it — preserves the
			// previous lazy-computation cost for the common case where neither applies.
			const routeMinIntervalMs = typeof route?.minIntervalMs === 'number' && route.minIntervalMs > 0
				? route.minIntervalMs
				: 0;
			const minIntervalMs = routeMinIntervalMs;
			const records = (minIntervalMs > 0 || binding.publisher.id !== undefined)
				? this.collectTagRecords(bindingMessages)
				: [];
			const effectiveMessages = minIntervalMs > 0
				? this.filterMessagesForPublishInterval(bindingMessages, records, binding.subscription.id ?? null, endpointName, minIntervalMs)
				: bindingMessages;

			// Subscriptions with per-binding filters (throttle, metric include/exclude)
			// build their payload from a filtered subset of `messages`, so they can never
			// safely share a compressedPayloadCache entry with another binding — make the
			// key unique.
			const hasMetricFilter = (route?.includeMetrics?.length ?? 0) > 0 || (route?.excludeMetrics?.length ?? 0) > 0;
			const hasPerBindingFilter = minIntervalMs > 0 || hasMetricFilter;
			const cacheKey = hasPerBindingFilter
				? `${payloadFormat}::${subscriptionCompression ?? 'global'}::fq=${filterBadQuality}::sub=${binding.subscription.id ?? 'none'}`
				: subscriptionCompression
					? `${payloadFormat}::${subscriptionCompression}::fq=${filterBadQuality}`
					: `${payloadFormat}::global::fq=${filterBadQuality}`;
			const overrideOpts = subscriptionCompression ? compressionToOpts(subscriptionCompression) : undefined;

			// Every point for this binding currently throttled → send nothing this tick,
			// mirroring SocketServer.routeAndSendToSocket()'s "filteredPoints.length === 0 →
			// return" precedent, instead of publishing an empty/near-empty batch.
			const allThrottledOut = minIntervalMs > 0 && effectiveMessages.length === 0 && bindingMessages.length > 0;
			let payloads: Array<{ payload: string | Buffer; info?: CompressionInfo }> = [];
			if (!allThrottledOut && binding.publisher.type !== 'noop') {
				const maxPayloadBytes = this.getMaxPayloadSizeBytes(binding.publisher);
				const maxPts = typeof route?.maxPointsPerMessage === 'number' && route.maxPointsPerMessage > 0
					? route.maxPointsPerMessage : undefined;
				
				payloads = await this.getCompressedPayloadForFormat(
					payloadFormat,
					cacheKey,
					endpointName,
					effectiveMessages,
					compressedPayloadCache,
					compressionInfoCache,
					overrideOpts,
					filterBadQuality,
					binding.datasetConfig,
					maxPayloadBytes,
					maxPts,
					binding.publisher.id,
					binding.publisher.type,
				);
			}

			this.logger?.debug('Routing batch', {
				source: endpointName,
				protocol: this.protocol,
				destination: binding.publisher.name,
				destinationType: binding.publisher.type,
				destinations: [binding.publisher.name],
				subscription: binding.subscription.id ?? null,
				topic: destinationTopic,
				messages: bindingMessages.length,
				payloadFormat,
				cacheKey,
				payloadCount: payloads.length,
				compression: subscriptionCompression ?? 'global',
				...(minIntervalMs > 0 && { publishIntervalMs: minIntervalMs, throttledOut: allThrottledOut }),
				...(payloads.length > 1 && { chunks: payloads.length }),
			});

			if (payloads.length === 0 && !allThrottledOut && binding.publisher.type !== 'noop') {
				this.logger?.warn('[Publish] Empty payloads from getCompressedPayloadForFormat', {
					component: LogComponents.devicePublish,
					endpointName,
					destination: binding.publisher.name,
					payloadFormat,
					cacheKey,
					maxPayloadBytes: this.getMaxPayloadSizeBytes(binding.publisher),
					effectiveMessages: effectiveMessages.length,
				});
			}

			if (binding.publisher.id !== undefined) {
				// Deliberately unaffected by the throttle above — Recent Activity reflects
				// everything this endpoint actually reported for this subscription, regardless
				// of whether this tick's outgoing payload to the destination was itself
				// throttled down to nothing.
				const byPoint = new Map<string, { metric: string; sourceName: string; record: ProtocolMessage }>();
				for (const record of records) {
					const metric = this.resolveRecordMetric(record);
					const sourceName = this.readExternalNodeCandidate(record) ?? endpointName;
					byPoint.set(JSON.stringify([sourceName, metric]), { metric, sourceName, record });
				}
				for (const [, { metric, sourceName, record }] of byPoint) {
					const pointIdentityFields = this.readPointIdentity(record);
					const rulesVersion = (record?.pointIdentity as PointIdentity | undefined)?.rulesVersion;
					const rawObjectName = typeof record?.rawObjectName === 'string' ? record.rawObjectName : undefined;
					const rawPointName = typeof record?.rawPointName === 'string' ? record.rawPointName : undefined;

					const params = {
						subscriptionId: binding.subscription.id ?? null,
						destinationId: binding.publisher.id,
						destinationName: binding.publisher.name,
						destinationType: binding.publisher.type,
						protocol: this.protocol,
						endpointName: sourceName,
						sourceEndpointUuid: typeof record.endpoint_uuid === 'string' ? record.endpoint_uuid : undefined,
						deviceUuid: typeof record.device_uuid === 'string' ? record.device_uuid : undefined,
						deviceDisplayName: typeof record.deviceDisplayName === 'string' ? record.deviceDisplayName : undefined,
						pointUuid: typeof record.pointUuid === 'string' ? record.pointUuid : undefined,
						metric,
						value: record?.value ?? record?.rawValue ?? null,
						unit: typeof record?.unit === 'string' ? record.unit : undefined,
						quality: typeof record?.quality === 'string' ? record.quality : undefined,
						pointCount: records.length,
						...pointIdentityFields,
						...(rulesVersion && { rulesVersion }),
						...(rawObjectName && { rawObjectName }),
						...(rawPointName && { rawPointName }),
					};

					const eventKey = `${this.protocol}\0${sourceName}\0${metric}`;
					if (eventRecordedPoints.has(eventKey)) {
						activityMonitor.recordSubscriptionOnly(params);
					} else {
						activityMonitor.record(params);
						eventRecordedPoints.add(eventKey);
					}
				}
			}

			// Create PublishBatchItems from all chunks
			if (payloads.length > 0) {
				const items = batchesByPlugin.get(binding.plugin) || [];
				const maxPts = typeof route?.maxPointsPerMessage === 'number' && route.maxPointsPerMessage > 0
					? route.maxPointsPerMessage : undefined;
				
				// Add one item per chunk
				for (const { payload, info } of payloads) {
					if (info) {
						activityMonitor.recordCompression(destinationTopic, info);
					}
					items.push({
						topic: sourceTopic,
						payload,
						options: {
							qos: 1,
							destinationTopic,
							...(maxPts && { maxPointsPerMessage: maxPts }),
						},
					});
				}
				batchesByPlugin.set(binding.plugin, items);
			}
		}

		activityMonitor.clearFlushTimestamp();
		return Array.from(batchesByPlugin.entries());
	}

	private destinationSnapshot(destination: PublisherRecord): string {
		return JSON.stringify({
			type: destination.type,
			name: destination.name,
			enabled: destination.enabled,
			config_json: destination.config_json ?? null,
		});
	}

	private loadBindings(): HostBinding[] {
		const destinations = PublishDestinationsModel.getAll(false);
		const subscriptions = PublishSubscriptionsModel.getAll(false);
		const cloudConnected = this.defaultClient.isConnected();

		if (subscriptions.length === 0 || destinations.length === 0) {
			// No destinations left at all — every cached plugin is genuinely stale.
			this.pluginByDestinationId.clear();
			return cloudConnected ? this.createDefaultIotisticaBinding() : [];
		}

		const destinationsById = new Map<number, PublisherRecord>();
		for (const destination of destinations) {
			if (destination.id !== undefined) {
				destinationsById.set(destination.id, destination);
			}
		}

		// Drop cache entries for destinations that were deleted since the last reload —
		// this is the only case that legitimately invalidates without a config-change
		// check below, since there's no destination record left to compare against.
		for (const id of this.pluginByDestinationId.keys()) {
			if (!destinationsById.has(id)) {
				this.pluginByDestinationId.delete(id);
			}
		}

		const bindings: HostBinding[] = [];

		for (const subscription of subscriptions) {
			const destination = destinationsById.get(subscription.publish_destination_id);
			if (!destination) {
				continue;
			}

			if (!this.matchesSubscription(subscription)) {
				continue;
			}

			// Reuse the cached plugin (and its live MQTT connection) unless this specific
			// destination's config actually changed since it was built. Rebuilding
			// unconditionally on every reload — which happens far more often than actual
			// config edits, e.g. once per endpoint during a bulk device import — used to
			// tear down and recreate every external MQTT client on every reload, which the
			// broker sees as the same clientId reconnecting in a tight loop ("already
			// connected, closing old connection") instead of one stable connection.
			const snapshot = this.destinationSnapshot(destination);
			const cached = this.pluginByDestinationId.get(subscription.publish_destination_id);
			let plugin: IPublishPlugin;
			if (cached?.snapshot === snapshot) {
				plugin = cached.plugin;
			} else {
				plugin = this.buildPlugin(destination, this.defaultClient, this.logger, this.endpointName);
				this.pluginByDestinationId.set(subscription.publish_destination_id, { plugin, snapshot, name: destination.name, type: destination.type });
			}

			const binding: HostBinding = { subscription, publisher: destination, plugin };

			if (subscription.ml_dataset_id) {
				const dataset = MlDatasetModel.getByIdUnscoped(subscription.ml_dataset_id);
				if (!dataset) {
					continue;
				}
				let rawKeys: unknown[];
				try {
					rawKeys = JSON.parse(dataset.point_keys);
				} catch {
					continue;
				}
				const keys = new Set<string>();
				for (const rawKey of rawKeys) {
					const key = typeof rawKey === 'string' ? JSON.parse(rawKey) : rawKey;
					if (Array.isArray(key) && key.length >= 3 && key[0] === this.protocol) {
						keys.add(JSON.stringify([key[1], key[2]]));
					}
				}
				if (keys.size === 0) {
					continue;
				}
				binding.datasetPointKeys = keys;
				binding.datasetSamplingIntervalMs = dataset.sampling_interval_secs * 1000;
				binding.datasetConfig = dataset;
			}

			bindings.push(binding);
		}

		const hasConfiguredIotisticaBinding = bindings.some((binding) => {
			const destinationType = normalizeTarget(binding.publisher.type);
			return destinationType === 'iotistica';
		});

		if (!hasConfiguredIotisticaBinding && cloudConnected) {
			return [...this.createDefaultIotisticaBinding(), ...bindings];
		}

		return bindings;
	}

	private createDefaultIotisticaBinding(): HostBinding[] {
		const target = 'iotistica';
		const publisher: PublisherRecord = {
			id: -1,
			name: target,
			type: target,
			config_json: null,
			enabled: true,
			use_for_commands: false,
		};
		const plugin = this.buildPlugin(publisher, this.defaultClient, this.logger, this.endpointName);
		return [{
			subscription: {
				publish_destination_id: -1,
				topics: [],
				payload_format: 'custom',
				enabled: true,
			},
			publisher: {
				...publisher,
			},
			plugin,
		}];
	}

	private getUniquePlugins(): IPublishPlugin[] {
		const deduped = new Set<IPublishPlugin>();
		for (const binding of this.bindings) {
			deduped.add(binding.plugin);
		}
		return Array.from(deduped);
	}

	private matchesSubscription(subscription: PublishSubscriptionRecord): boolean {
		const topics = Array.isArray(subscription.topics) ? subscription.topics : [];
		if (topics.length > 0 && !topics.includes(this.protocol)) {
			return false;
		}

		return true;
	}

	private filterMessagesForSourceRoute(
		messages: ProtocolMessage[],
		route: PublishSubscriptionRoute | null,
		endpointName: string,
	): ProtocolMessage[] {
		const includedSources = new Set(route?.includeDevices ?? []);
		const excludedSources = new Set(route?.excludeDevices ?? []);
		const includedMetrics = new Set(route?.includeMetrics ?? []);
		const excludedMetrics = new Set(route?.excludeMetrics ?? []);
		if (route?.sourceFilterMode === 'specific' && includedSources.size === 0) return [];

		const hasSourceFilter = includedSources.size > 0 || excludedSources.size > 0;
		const hasMetricFilter = includedMetrics.size > 0 || excludedMetrics.size > 0;
		if (!hasSourceFilter && !hasMetricFilter) return messages;

		if (hasSourceFilter && messages.length > 0) {
			const sample = messages[0];
			const sampleReading = Array.isArray(sample.readings) ? sample.readings[0] : sample;
			const sampleSourceName = this.readExternalNodeCandidate(sampleReading ?? sample);
			this.logger?.debug('[Publish] Source filter comparison', {
				component: LogComponents.devicePublish,
				endpointName,
				includedSources: [...includedSources],
				sampleDeviceName: sampleSourceName,
				sampleSourceEndpointName: typeof (sampleReading ?? sample).sourceEndpointName === 'string' ? (sampleReading ?? sample).sourceEndpointName : null,
				sourceFilterMode: route?.sourceFilterMode ?? 'none',
				messageCount: messages.length,
			});
		}

		const matchesSource = (record: ProtocolMessage, fallback?: string): boolean => {
			if (!hasSourceFilter) return true;
			const sourceName = this.readExternalNodeCandidate(record) ?? fallback ?? endpointName;
			const rawName = typeof record.sourceEndpointName === 'string' ? record.sourceEndpointName : sourceName;
			return (includedSources.size === 0 || includedSources.has(sourceName) || includedSources.has(rawName) || includedSources.has(endpointName))
				&& !excludedSources.has(sourceName)
				&& !excludedSources.has(rawName)
				&& !excludedSources.has(endpointName);
		};

		const matchesMetric = (record: ProtocolMessage): boolean => {
			if (!hasMetricFilter) return true;
			const metric = this.resolveRecordMetric(record);
			if (includedMetrics.size > 0 && !includedMetrics.has(metric)) return false;
			if (excludedMetrics.has(metric)) return false;
			return true;
		};

		const matches = (record: ProtocolMessage, fallback?: string): boolean =>
			matchesSource(record, fallback) && matchesMetric(record);

		const filtered: ProtocolMessage[] = [];
		for (const message of messages) {
			if (Array.isArray(message.readings)) {
				const sourceName = this.readExternalNodeCandidate(message) ?? endpointName;
				const rawFallback = typeof message.sourceEndpointName === 'string' ? message.sourceEndpointName : sourceName;
				const readings = message.readings.filter((reading) => matches(reading, rawFallback));
				if (readings.length === 0) continue;
				filtered.push(readings.length === message.readings.length ? message : { ...message, readings });
			} else if (matches(message)) {
				filtered.push(message);
			}
		}
		return filtered;
	}

	private normalizeTopics(topics: string[] | undefined): string[] {
		if (!Array.isArray(topics) || topics.length === 0) {
			return ['*'];
		}

		const normalized = topics
			.map((topic) => topic.trim())
			.filter((topic) => topic.length > 0);

		return normalized.length > 0 ? normalized : ['*'];
	}

	private projectReadingForSchemaDrift(
		reading: ProtocolMessage,
	): ProtocolMessage {
		const pointIdentity =
		reading.pointIdentity as PointIdentity | undefined;

		const normalizedName =
		typeof pointIdentity?.normalizedName === 'string' &&
		pointIdentity.normalizedName.trim().length > 0
			? pointIdentity.normalizedName.trim()
			: undefined;

		const rawMetric =
		typeof reading.metric === 'string'
			? reading.metric
			: typeof reading.name === 'string'
				? reading.name
				: undefined;

		// Strip annotations the live-data interceptor pipeline itself attaches
		// (unitValue from unit normalization, dataQuality from the quality
		// interceptor, pointIdentity from point-name normalization -- the
		// complete, current liveDataInterceptor chain, see src/init/features.ts).
		// These describe how OUR pipeline processed the reading; they are not
		// part of the device's own reported schema. Left in, SchemaDriftDetector's
		// generic key traversal (it walks every object key it doesn't recognize)
		// picks them up as "new fields" each time one gets attached -- and for a
		// point whose enrichment only lands occasionally, that can repeat
		// indefinitely instead of ever settling into the baseline.
		const deviceReported: ProtocolMessage = { ...reading };
		delete deviceReported.unitValue;
		delete deviceReported.dataQuality;
		delete deviceReported.pointIdentity;

		return {
			...deviceReported,

			// Preserve source evidence for diagnostics and future drift reporting.
			...(rawMetric && { rawMetric }),

			// SchemaDriftDetector continues using its existing `metric` extractor,
			// but now receives the canonical point name.
			...(normalizedName && { metric: normalizedName }),
		};
	}

	private projectMessagesForSchemaDrift(
		messages: ProtocolMessage[],
	): ProtocolMessage[] {
		return messages.map((message) => {
			if (Array.isArray(message.readings)) {
				return {
					...message,
					readings: message.readings.map((reading) =>
						this.projectReadingForSchemaDrift(reading),
					),
				};
			}

			return this.projectReadingForSchemaDrift(message);
		});
	}

	// Phase 6-R2: Queue monitoring and hard limits enforcement
	private startQueueHealthMonitoring(): void {
		this.queueHealthCheckInterval = setInterval(() => this.checkQueueHealth(), QUEUE_CHECK_INTERVAL_MS);
	}

	private stopQueueHealthMonitoring(): void {
		if (this.queueHealthCheckInterval !== null) {
			clearInterval(this.queueHealthCheckInterval);
			this.queueHealthCheckInterval = null;
		}
		this.queueHealthWarningLogged = false;
		this.queueHealthCriticalLogged = false;
	}

	private checkQueueHealth(): void {
		if (this.needStop || this.publishing) {
			return;
		}

		const queueBytes = this.batcher.totalBytes;
		const queueMessages = this.batcher.messageCount;
		const queueMB = (queueBytes / (1024 * 1024)).toFixed(2);
		const endpoint = this.config.name || 'unknown';

		// Check if queue exceeds hard limit — force flush
		if (queueBytes >= QUEUE_HARD_LIMIT_BYTES) {
			this.logger?.error('[Queue] CRITICAL: Queue at hard limit, forcing flush', {
				component: LogComponents.devicePublish,
				endpoint,
				queueBytes,
				queueMB: parseFloat(queueMB),
				queueMessages,
				hardLimitBytes: QUEUE_HARD_LIMIT_BYTES,
				hardLimitMB: (QUEUE_HARD_LIMIT_BYTES / (1024 * 1024)).toFixed(2),
			});
			this.queueHealthCriticalLogged = true;
			this.queueHealthWarningLogged = false;

			// Force publish immediately
			void this.publishBatch();
			return;
		}

		// Check if queue exceeds warning threshold
		if (queueBytes >= QUEUE_PAUSE_THRESHOLD_BYTES && !this.queueHealthWarningLogged) {
			this.logger?.warn('[Queue] WARNING: Queue approaching pause threshold', {
				component: LogComponents.devicePublish,
				endpoint,
				queueBytes,
				queueMB: parseFloat(queueMB),
				queueMessages,
				pauseThresholdBytes: QUEUE_PAUSE_THRESHOLD_BYTES,
				pauseThresholdMB: (QUEUE_PAUSE_THRESHOLD_BYTES / (1024 * 1024)).toFixed(2),
				hardLimitBytes: QUEUE_HARD_LIMIT_BYTES,
			});
			this.queueHealthWarningLogged = true;
			this.queueHealthCriticalLogged = false;
			return;
		}

		// Check if queue has recovered below resume threshold
		if (queueBytes < QUEUE_RESUME_THRESHOLD_BYTES && (this.queueHealthWarningLogged || this.queueHealthCriticalLogged)) {
			this.logger?.info('[Queue] Queue recovered below resume threshold', {
				component: LogComponents.devicePublish,
				endpoint,
				queueBytes,
				queueMB: parseFloat(queueMB),
				queueMessages,
				resumeThresholdBytes: QUEUE_RESUME_THRESHOLD_BYTES,
				resumeThresholdMB: (QUEUE_RESUME_THRESHOLD_BYTES / (1024 * 1024)).toFixed(2),
			});
			this.queueHealthWarningLogged = false;
			this.queueHealthCriticalLogged = false;
		}
	}
}
