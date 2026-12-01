import type { IClientOptions } from 'mqtt';
import type { AgentLogger } from '../../logging/agent-logger.js';
import { LogComponents } from '../../logging/types.js';
import { BasePublishPlugin } from '../core/base-plugin.js';
import type { IPublishClient as ICorePublishClient, PublishBatchItem, Logger } from '../core/types.js';
import { BaseMqttClient } from '../core/base-client.js';
import { PayloadChunkCalculator } from '../core/chunk-calculator.js';

interface ExternalMqttConfig {
	provider: 'mqtt';
	host: string;
	port: number;
	protocol: 'mqtt' | 'mqtts' | 'ws' | 'wss';
	path?: string;
	clientId: string;
	username?: string;
	password?: string;
	topicTemplate: string;
	ca?: string;
	cert?: string;
	key?: string;
	rejectUnauthorized?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function loadExternalMqttConfigFromRecord(
	config: Record<string, unknown> | null | undefined,
	destinationName?: string,
	destinationId?: number,
): ExternalMqttConfig | null {
	if (!isRecord(config)) {
		return null;
	}

	let brokerUrl = typeof config.brokerUrl === 'string'
		? config.brokerUrl
		: typeof config.url === 'string'
			? config.url
			: '';

	// Support { host, port } form from the admin UI
	if (!brokerUrl && typeof config.host === 'string' && config.host) {
		const port = typeof config.port === 'number' ? config.port : 1883;
		brokerUrl = `mqtt://${config.host}:${port}`;
	}

	if (!brokerUrl) {
		return null;
	}

	// Prepend scheme if missing so URL parsing works
	if (!brokerUrl.includes('://')) {
		brokerUrl = `mqtt://${brokerUrl}`;
	}

	let parsedUrl: URL;
	try {
		parsedUrl = new URL(brokerUrl);
	} catch {
		throw new Error('Invalid mqtt publisher config brokerUrl. Expected absolute URL like mqtt://host:1883 or mqtts://host:8883');
	}

	const scheme = parsedUrl.protocol.replace(':', '').toLowerCase();
	if (scheme !== 'mqtt' && scheme !== 'mqtts' && scheme !== 'ws' && scheme !== 'wss') {
		throw new Error('mqtt publisher config brokerUrl must use mqtt, mqtts, ws, or wss scheme');
	}

	const protocol = scheme;
	const defaultPort = protocol === 'mqtts' ? 8883 : protocol === 'mqtt' ? 1883 : protocol === 'wss' ? 443 : 80;
	const rejectUnauthorized = typeof config.rejectUnauthorized === 'boolean' ? config.rejectUnauthorized : undefined;
	const sanitize = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
	const namePart = destinationName?.trim() ? sanitize(destinationName) : '';
	const idSuffix = destinationId !== undefined ? `-${destinationId}` : '';
	const generatedClientId = `iotistica-${namePart || 'mqtt'}${idSuffix}`;

	return {
		provider: 'mqtt',
		host: parsedUrl.hostname,
		port: parsedUrl.port ? Number(parsedUrl.port) : defaultPort,
		protocol,
		path: typeof config.path === 'string'
			? config.path
			: parsedUrl.pathname && parsedUrl.pathname !== '/' ? parsedUrl.pathname : undefined,
		clientId:
			typeof config.clientId === 'string' && config.clientId.trim().length > 0
				? config.clientId
				: generatedClientId,
		username: typeof config.username === 'string' ? config.username : parsedUrl.username || undefined,
		password: typeof config.password === 'string' ? config.password : parsedUrl.password || undefined,
		topicTemplate:
			typeof config.topicTemplate === 'string' && config.topicTemplate.trim().length > 0
				? config.topicTemplate
				: typeof config.publishTopicTemplate === 'string' && config.publishTopicTemplate.trim().length > 0
					? config.publishTopicTemplate
					: '{topic}',
		ca: typeof config.ca === 'string' ? config.ca : undefined,
		cert: typeof config.cert === 'string' ? config.cert : undefined,
		key: typeof config.key === 'string' ? config.key : undefined,
		rejectUnauthorized,
	};
}

function parseSourceTopic(sourceTopic: string): { endpoint: string; originalTopic: string } {
	return {
		endpoint: sourceTopic.split('/').pop() || 'telemetry',
		originalTopic: sourceTopic,
	};
}

function applyTopicTemplate(
	template: string,
	params: { deviceId: string; endpoint: string; topic: string; assetPath?: string },
): string {
	return template
		.replaceAll('{deviceId}', encodeURIComponent(params.deviceId))
		.replaceAll('{endpoint}', encodeURIComponent(params.endpoint))
		.replaceAll('{topic}', params.topic)
		.replaceAll('{assetPath}', params.assetPath ?? '');
}

import { explorerMetrics } from "../core/explorer-metrics.js";

export class ExternalMqttClient extends BaseMqttClient {
	override async publish(topic: string, payload: string | Buffer, options?: { qos?: 0 | 1 | 2; destinationTopic?: string }): Promise<void> {
		explorerMetrics.mqttSeen = true;
		try {
			await super.publish(topic, payload, options);
			if ((options?.qos ?? 1) === 0) explorerMetrics.mqttCompletedQos0++;
			else explorerMetrics.mqttAcknowledgedMessages++;
		} catch (error) { explorerMetrics.mqttFailedMessages++; throw error; }
	}
	constructor(
		private readonly config: ExternalMqttConfig,
		logger?: AgentLogger,
		private readonly destinationName?: string,
	) {
		super(logger);
	}

	protected get providerName(): string {
		return this.destinationName || 'external mqtt';
	}

	protected getLogContext(): Record<string, unknown> {
		return {
			host: this.config.host,
			port: this.config.port,
			protocol: this.config.protocol,
			clientId: this.config.clientId,
		};
	}

	protected buildMqttOptions(): IClientOptions {
		const options: IClientOptions = {
			host: this.config.host,
			port: this.config.port,
			protocol: this.config.protocol,
			clientId: this.config.clientId,
			username: this.config.username,
			password: this.config.password,
			rejectUnauthorized: this.config.rejectUnauthorized ?? true,
			keepalive: 60,
			clean: true,
			reconnectPeriod: 5000,
			connectTimeout: 10000,
		};

		options.path = this.config.path;
		options.ca = this.config.ca?.replace(/\\n/g, '\n');
		options.cert = this.config.cert?.replace(/\\n/g, '\n');
		options.key = this.config.key?.replace(/\\n/g, '\n');

		return options;
	}

	protected buildPublishTopic(sourceTopic: string): string {
		const parsed = parseSourceTopic(sourceTopic);
		return applyTopicTemplate(this.config.topicTemplate || '{topic}', {
			deviceId: this.config.clientId,
			endpoint: parsed.endpoint,
			topic: parsed.originalTopic,
		});
	}
}

const DEFAULT_MAX_READINGS_PER_MESSAGE = 100;

export class MqttPublishPlugin extends BasePublishPlugin {
	private readonly maxReadingsPerMessage: number;
	private readonly chunkCalculator: PayloadChunkCalculator;

	constructor(
		client: ICorePublishClient,
		logger?: Logger,
		private readonly destinationId?: number,
		private readonly agentLogger?: AgentLogger,
		maxReadingsPerMessage?: number,
		private readonly maxPayloadSizeBytes?: number,
		private readonly compressionMethod: string = 'json',
	) {
		super(client, logger);
		this.chunkCalculator = new PayloadChunkCalculator();

		// If maxPayloadSize is provided, calculate optimal chunk size
		if (maxReadingsPerMessage !== undefined && maxReadingsPerMessage > 0) {
			this.maxReadingsPerMessage = maxReadingsPerMessage;
		} else if (maxPayloadSizeBytes && maxPayloadSizeBytes > 0) {
			// Use calculator to determine optimal chunk size from max payload size
			this.maxReadingsPerMessage = this.chunkCalculator.calculateOptimalChunkSize(
				maxPayloadSizeBytes,
				this.compressionMethod,
				150, // Default avg reading size
			);
		} else {
			this.maxReadingsPerMessage = DEFAULT_MAX_READINGS_PER_MESSAGE;
		}
	}

	override async start(): Promise<void> {
		const startTime = Date.now();
		this.agentLogger?.debugSync('MqttPublishPlugin.start()', {
			component: LogComponents.agent,
			destinationId: this.destinationId,
			timestamp: new Date().toISOString(),
		});

		try {
			await super.start();
		} catch (error) {
			const errorMsg = error instanceof Error ? error.message : String(error);
			const elapsedMs = Date.now() - startTime;

			this.agentLogger?.errorSync(
				'MqttPublishPlugin.start() failed',
				error instanceof Error ? error : new Error(String(error)),
				{
					component: LogComponents.agent,
					destinationId: this.destinationId,
					error: errorMsg,
					elapsedMs,
				},
			);

			throw error;
		}
	}

	override async stop(): Promise<void> {
		const startTime = Date.now();
		this.agentLogger?.debugSync('MqttPublishPlugin.stop() - entry', {
			component: LogComponents.agent,
			destinationId: this.destinationId,
			timestamp: new Date().toISOString(),
		});

		try {
			await super.stop();

			const elapsedMs = Date.now() - startTime;
			this.agentLogger?.debugSync('MqttPublishPlugin.stop() - exit success', {
				component: LogComponents.agent,
				destinationId: this.destinationId,
				totalMs: elapsedMs,
				timestamp: new Date().toISOString(),
			});
		} catch (error) {
			const errorMsg = error instanceof Error ? error.message : String(error);
			const elapsedMs = Date.now() - startTime;

			this.agentLogger?.errorSync(
				'MqttPublishPlugin.stop() failed',
				error instanceof Error ? error : new Error(String(error)),
				{
					component: LogComponents.agent,
					destinationId: this.destinationId,
					error: errorMsg,
					elapsedMs,
				},
			);

			throw error;
		}
	}

	override async publishBatch(batch: PublishBatchItem[]): Promise<void> {
		const startTime = Date.now();
		const batchId = Math.random().toString(36).substring(7);

		let successCount = 0;
		let failureCount = 0;

		// Phase 6-R3: Concurrent MQTT publishing (8 at a time, not sequential)
		const MQTT_PUBLISH_CONCURRENCY = 8;
		const pending = new Set<Promise<void>>();
		const batchStartMs = Date.now();
		let eventLoopYieldCount = 0;
		let maxPendingSize = 0;
		let raceWaitCount = 0;

		for (const item of batch) {
			// If we have enough concurrent publishes pending, wait for one to complete
			if (pending.size >= MQTT_PUBLISH_CONCURRENCY) {
				raceWaitCount++;
				const raceStart = Date.now();
				await Promise.race(Array.from(pending));
				const _raceMs = Date.now() - raceStart;

				// Every ~50 items, yield control back to event loop for health checks
				eventLoopYieldCount++;
				if (eventLoopYieldCount % 50 === 0) {
					await new Promise(resolve => setImmediate(resolve));
				}
			}

			// Track max concurrency observed
			if (pending.size > maxPendingSize) {
				maxPendingSize = pending.size;
			}

			try {
				// Don't await here - add to concurrent queue
				const task = Promise.resolve()
					.then(() =>
						this.client.publish(item.topic, item.payload, item.options)
					)
					.then(() => {
						successCount++;
						if ((item.options?.qos ?? 1) !== 0) {
							if (item.explorerReadingCount !== undefined) { explorerMetrics.mqttKnownLiveReadings += item.explorerReadingCount; explorerMetrics.mqttKnownLiveMessages++; }
							else explorerMetrics.mqttUnknownLiveMessages++;
						}
					})
					.catch(() => {
						failureCount++;
					})
					.finally(() => {
						pending.delete(task);
					});

				pending.add(task);
			} catch (_error) {
				failureCount++;
			}
		}

		// Wait for all pending publishes to complete
		const finalWaitStart = Date.now();
		await Promise.all(pending);
		const finalWaitMs = Date.now() - finalWaitStart;

		const batchDurationMs = Date.now() - batchStartMs;

		if (batchDurationMs > 2000 && batch.length > 1000) {
			this.agentLogger?.warnSync('Large batch processing took excessive time', {
				component: LogComponents.agent,
				batchId,
				batchSize: batch.length,
				durationMs: batchDurationMs,
				eventLoopYields: eventLoopYieldCount,
				maxConcurrency: maxPendingSize,
				avgTimePerItem: (batchDurationMs / batch.length).toFixed(2),
				warning: 'Consider reducing MAX_BATCH_MESSAGES if web admin is unresponsive',
			});
		}

		// If every item failed, throw so the manager's buffer catches it
		if (failureCount > 0 && successCount === 0) {
			throw new Error(`MQTT batch publish failed: all ${failureCount} items failed`);
		}
	}

	public static fromConfig(
		config: Record<string, unknown> | null | undefined,
		agentLogger?: AgentLogger,
		logger?: Logger,
		destinationId?: number,
		destinationName?: string,
	): MqttPublishPlugin {
		const resolved = loadExternalMqttConfigFromRecord(config, destinationName, destinationId);
		if (!resolved) {
			throw new Error('mqtt publisher requires config_json with a brokerUrl');
		}

		// Extract configuration values
		const maxReadings = typeof config?.maxReadingsPerMessage === 'number' && config.maxReadingsPerMessage > 0
			? config.maxReadingsPerMessage
			: undefined;

		const maxPayloadSize = typeof config?.maxPayloadSize === 'number' && config.maxPayloadSize > 0
			? config.maxPayloadSize
			: PayloadChunkCalculator.getDefaultMaxPayloadSize('mqtt');

		const compressionMethod = typeof config?.compressionMethod === 'string' && config.compressionMethod.trim().length > 0
			? config.compressionMethod
			: 'json';

		return new MqttPublishPlugin(
			new ExternalMqttClient(resolved, agentLogger, destinationName),
			logger,
			destinationId,
			agentLogger,
			maxReadings,
			maxPayloadSize,
			compressionMethod,
		);
	}
}

/**
 * Build an ExternalMqttClient directly from a destination's config_json record.
 * Returns null if the config is missing or invalid.
 * Used by the anomaly alert publisher to connect to a user-defined MQTT broker.
 */
export function createExternalMqttClientFromDestination(
	config: Record<string, unknown> | null | undefined,
	fallbackName?: string,
	logger?: AgentLogger,
): ExternalMqttClient | null {
	const resolved = loadExternalMqttConfigFromRecord(config, fallbackName);
	if (!resolved) return null;
	return new ExternalMqttClient(resolved, logger);
}
