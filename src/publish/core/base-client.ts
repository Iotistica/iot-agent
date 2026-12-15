/** Shared base MQTT client for external cloud publish providers. */

import { EventEmitter } from 'events';
import { randomBytes } from 'crypto';
import mqtt from 'mqtt';
import type { IClientOptions, MqttClient } from 'mqtt';
import type { AgentLogger } from '../../logging/agent-logger.js';
import { LogComponents } from '../../logging/types.js';
import type { Socket as NetSocket } from 'node:net';
import type { MqttConnection, PublishMode } from './types.js';

// If a connection dies this fast after connecting, it's more likely a broker-side
// clientId collision (kicked by another session with the same ID) than a network blip.
const RAPID_DROP_THRESHOLD_MS = 3000;
// Consecutive rapid drops before we assume a collision and rotate the clientId.
const RAPID_DROP_LIMIT = 3;

export abstract class BaseMqttClient extends EventEmitter implements MqttConnection {
	protected client: MqttClient | null = null;
	protected connected = false;
	protected readonly maxPublishRetries = 3;

	// Subscribe support — used by destinations flagged use_for_commands (see
	// src/commands/destination.ts). Destinations were outbound-publish-only
	// until GitHub issues #4/#5/#6; kept here (rather than a separate class) so any
	// destination type built on BaseMqttClient gets it, and so reconnects (mqtt.js's
	// own `resubscribe`, default true) don't need special-casing.
	private readonly messageHandlers = new Map<string, (topic: string, payload: Buffer, retain: boolean) => void>();

	// Collision self-healing: if a duplicate/orphaned client elsewhere holds the same
	// deterministic clientId, both sides kick each other in a tight reconnect loop.
	// Detect the pattern (connect, then drop almost immediately, repeatedly) and rotate
	// the clientId so this instance stops fighting over the same identity.
	private baseClientId?: string;
	private connectedAt = 0;
	private rapidDropCount = 0;
	private connectionPromise: Promise<void> | null = null;
	private disconnectPromise: Promise<void> | null = null;
	private cancelConnect?: (error: Error) => void;

	private runtimeLogContext(client: MqttClient): Record<string, unknown> {
		return { ...this.getLogContext(), clientId: client.options.clientId };
	}

	constructor(protected readonly logger?: AgentLogger) {
		super();
	}

	protected abstract get providerName(): string;
	protected abstract buildMqttOptions(): IClientOptions;
	protected abstract buildPublishTopic(sourceTopic: string): string;
	protected abstract getLogContext(): Record<string, unknown>;

	protected onConnected(): void {}

	protected onPreDisconnect(): void {}

	protected isTransientPublishError(_error: Error): boolean {
		return true;
	}

	protected onPublishRetry(attempt: number, error: Error, nextDelayMs: number): void {
		this.logger?.debugSync('Publish retry', {
			component: LogComponents.agent,
			attempt,
			error: error.message,
			nextDelayMs,
			...this.getLogContext(),
		});
	}

	public async connect(): Promise<void> {
		if (this.disconnectPromise) await this.disconnectPromise;
		if (this.client?.connected && this.connected) return;
		if (this.connectionPromise) return this.connectionPromise;

		// MQTT.js owns automatic reconnection. Reuse its existing transport.
		const options = this.client ? undefined : this.buildMqttOptions();
		const client = this.client ?? mqtt.connect(options as IClientOptions);
		if (!this.client) {
			this.client = client;
			this.baseClientId = client.options.clientId;
			this.rapidDropCount = 0;
			this.attachLifecycle(client);
		}
		if (client.connected) return;

		const attempt = new Promise<void>((resolve, reject) => {
			const cleanup = () => {
				clearTimeout(timer);
				client.removeListener('connect', onConnect);
				client.removeListener('error', onError);
				this.cancelConnect = undefined;
			};
			const onConnect = () => { cleanup(); resolve(); };
			const onError = (error: Error) => { cleanup(); reject(error); };
			const timer = setTimeout(() => onError(new Error(`${this.providerName}: connection timed out`)),
				client.options.connectTimeout ?? 30000);
			this.cancelConnect = onError;
			client.once('connect', onConnect);
			client.once('error', onError);
		});
		this.connectionPromise = attempt;
		try {
			await attempt;
		} finally {
			if (this.connectionPromise === attempt) this.connectionPromise = null;
		}
	}

	private reconnectAttemptStart = 0;
	private reconnectAttemptCount = 0;
	private lastDisconnectAt = 0;

	private attachLifecycle(client: MqttClient): void {
		const current = () => this.client === client;
		client.on('connect', () => {
			if (!current()) return;
			const wasConnected = this.connected;
			this.connected = true;
			this.connectedAt = Date.now();
			if (!wasConnected) {
				const reconnectMs = this.reconnectAttemptStart > 0
					? Date.now() - this.reconnectAttemptStart : 0;
				const downtime = this.lastDisconnectAt > 0
					? Date.now() - this.lastDisconnectAt : 0;
				this.logger?.infoSync('Destination connected', {
					component: LogComponents.agent, destination: this.providerName,
					...(this.reconnectAttemptCount > 0 ? {
						reconnectAttempts: this.reconnectAttemptCount,
						lastAttemptMs: reconnectMs,
						totalDowntimeMs: downtime,
					} : {}),
					...this.runtimeLogContext(client),
				});
				this.reconnectAttemptCount = 0;
				this.reconnectAttemptStart = 0;
				this.emit('connect');
				this.onConnected();
			}
		});
		const onCloseLike = (event: string) => {
			if (!current() || !this.connected) return;
			this.connected = false;
			this.lastDisconnectAt = Date.now();
			this.logger?.infoSync('Destination disconnected', {
				component: LogComponents.agent, destination: this.providerName,
				trigger: event,
				...this.runtimeLogContext(client),
			});
			this.trackRapidDrop(client);
		};
		client.on('disconnect', () => {
			if (!current()) return;
			onCloseLike('disconnect');
			this.emit('disconnect');
		});
		for (const event of ['offline', 'close', 'end'] as const) {
			client.on(event, () => onCloseLike(event));
		}
		client.on('reconnect', () => {
			if (!current()) return;
			this.reconnectAttemptCount++;
			this.reconnectAttemptStart = Date.now();
			const sinceDisconnect = this.lastDisconnectAt > 0
				? Date.now() - this.lastDisconnectAt : 0;
			this.logger?.infoSync('Destination reconnecting', {
				component: LogComponents.agent, destination: this.providerName,
				attempt: this.reconnectAttemptCount,
				sinceDisconnectMs: sinceDisconnect,
				mqttConnected: client.connected,
				mqttReconnecting: client.reconnecting,
				...this.runtimeLogContext(client),
			});
			// mqtt.js fires 'reconnect' BEFORE creating the new stream in connect(),
			// so defer to nextTick to grab the freshly-created socket.
			process.nextTick(() => {
				const stream = (client as unknown as { stream?: NetSocket }).stream;
				if (!stream || typeof stream.once !== 'function') return;
				const attemptNum = this.reconnectAttemptCount;
				const tcpStart = Date.now();
				const onSocketConnect = () => {
					this.logger?.infoSync('Destination TCP socket connected', {
						component: LogComponents.agent, destination: this.providerName,
						attempt: attemptNum,
						tcpConnectMs: Date.now() - tcpStart,
						...this.runtimeLogContext(client),
					});
				};
				stream.once('connect', onSocketConnect);
				stream.once('error', (err: Error) => {
					stream.removeListener('connect', onSocketConnect);
					this.logger?.infoSync('Destination TCP socket error', {
						component: LogComponents.agent, destination: this.providerName,
						attempt: attemptNum,
						error: err.message,
						code: (err as NodeJS.ErrnoException).code,
						tcpElapsedMs: Date.now() - tcpStart,
						...this.runtimeLogContext(client),
					});
				});
			});
		});
		client.on('error', (err) => {
			if (!current()) return;
			const isConnackTimeout = err.message.includes('connack timeout');
			const attemptMs = this.reconnectAttemptStart > 0
				? Date.now() - this.reconnectAttemptStart : 0;
			this.logger?.warnSync(
				isConnackTimeout
					? 'Destination connack timeout — broker did not respond within connectTimeout'
					: 'Destination connection error',
				{
					component: LogComponents.agent, destination: this.providerName,
					error: err.message,
					...(isConnackTimeout ? {
						attempt: this.reconnectAttemptCount,
						attemptDurationMs: attemptMs,
						connectTimeoutMs: client.options.connectTimeout,
					} : {}),
					...this.runtimeLogContext(client),
				},
			);
			if (this.listenerCount('error') > 0) this.emit('error', err);
		});
		client.on('message', (topic, payload, packet) => {
			if (!current()) return;
			this.messageHandlers.get(topic)?.(topic, payload, !!packet.retain);
		});
	}

	public async disconnect(): Promise<void> {
		if (this.disconnectPromise) return this.disconnectPromise;
		this.onPreDisconnect();
		const client = this.client;
		if (!client) return;
		this.client = null;
		this.connected = false;
		this.rapidDropCount = 0;
		this.connectedAt = 0;
		this.cancelConnect?.(new Error(`${this.providerName}: connection cancelled`));
		this.connectionPromise = null;
		const closing = Promise.resolve().then(() => new Promise<void>((resolve) => {
			client.end(true, {}, () => resolve());
		}));
		this.disconnectPromise = closing;
		try {
			await closing;
			this.emit('disconnect');
		} finally {
			if (this.disconnectPromise === closing) this.disconnectPromise = null;
		}
	}

	/**
	 * Detect a suspected clientId collision (another session — e.g. a stale/orphaned
	 * agent instance — holding the same deterministic clientId) and self-heal by
	 * rotating to a suffixed clientId, breaking the connect/kick/reconnect tie-loop
	 * without requiring a manual restart. mqtt.js rebuilds the CONNECT packet from
	 * `client.options.clientId` on every reconnect attempt, so mutating it here takes
	 * effect on the next automatic retry.
	 */
	private trackRapidDrop(client: MqttClient): void {
		if (!this.baseClientId || !this.connectedAt) return;

		const aliveMs = Date.now() - this.connectedAt;
		if (aliveMs >= RAPID_DROP_THRESHOLD_MS) {
			this.rapidDropCount = 0;
			return;
		}

		this.rapidDropCount++;
		if (this.rapidDropCount < RAPID_DROP_LIMIT) return;

		const suffix = randomBytes(3).toString('hex');
		const newClientId = `${this.baseClientId}-${suffix}`;
		const previousClientId = client.options.clientId;
		client.options.clientId = newClientId;
		this.rapidDropCount = 0;

		this.logger?.warnSync('Suspected destination clientId collision, rotating', {
			component: LogComponents.agent,
			destination: this.providerName,
			...this.getLogContext(),
			previousClientId,
			newClientId,
		});
	}

	public async publish(
		topic: string,
		payload: string | Buffer,
		options?: { qos?: 0 | 1 | 2; destinationTopic?: string },
	): Promise<void> {
		if (!this.client || !this.connected) {
			throw new Error(`${this.providerName}: not connected`);
		}

		const targetTopic =
			typeof options?.destinationTopic === 'string' && options.destinationTopic.trim().length > 0
				? options.destinationTopic.trim()
				: this.buildPublishTopic(topic);
		const qos = options?.qos ?? 1;

		// Log outgoing payload size
		const payloadBytes = Buffer.isBuffer(payload) ? payload.length : Buffer.byteLength(payload, 'utf8');
		
		// Final defensive check: validate packet size (most MQTT brokers limit to 256 MB, but
		// many cloud providers limit to 128 MB or less; we use 100 MB as a safe upper bound).
		const maxPacketSize = 100 * 1024 * 1024; // 100 MB
		if (payloadBytes > maxPacketSize) {
			const error = new Error(
				`${this.providerName}: payload size ${(payloadBytes / 1048576).toFixed(2)} MB exceeds maximum allowed ${(maxPacketSize / 1048576).toFixed(0)} MB`,
			);
			this.logger?.errorSync('MQTT packet size validation failed', error, {
				component: LogComponents.agent,
				provider: this.providerName,
				targetTopic,
				payloadBytes,
				maxPacketSize,
				exceedsBy: (payloadBytes - maxPacketSize),
			});
			throw error;
		}

		let lastError: Error | null = null;
		for (let attempt = 0; attempt < this.maxPublishRetries; attempt++) {
			try {
				await new Promise<void>((resolve, reject) => {
					let settled = false;
					const timer = setTimeout(() => {
						if (!settled) {
							settled = true;
							reject(new Error(`${this.providerName}: publish timed out after 30s`));
						}
					}, 30_000);
					this.client!.publish(targetTopic, payload, { qos }, (err) => {
						if (settled) return;
						settled = true;
						clearTimeout(timer);
						if (err) { reject(err); } else { resolve(); }
					});
				});
				return;
			} catch (error) {
				const asError = error instanceof Error ? error : new Error(String(error));
				lastError = asError;

				const isTimeout = asError.message.includes('timed out');
				if (isTimeout) {
					if (this.connected) {
						this.connected = false;
					}
					throw asError;
				}

				const isLast = attempt === this.maxPublishRetries - 1;
				const isTransient = this.isTransientPublishError(asError);

				if (!isTransient || isLast) {
					throw asError;
				}

				const delayMs = this._retryDelayMs(attempt);
				this.onPublishRetry(attempt, asError, delayMs);
				await this._sleep(delayMs);
			}
		}

		throw lastError || new Error(`${this.providerName} publish failed after retries`);
	}

	public async subscribe(
		topic: string,
		qos: 0 | 1 | 2,
		onMessage: (topic: string, payload: Buffer, retain: boolean) => void,
	): Promise<void> {
		if (!this.client || !this.connected) {
			throw new Error(`${this.providerName}: not connected`);
		}
		this.messageHandlers.set(topic, onMessage);
		await new Promise<void>((resolve, reject) => {
			this.client!.subscribe(topic, { qos }, (err) => (err ? reject(err) : resolve()));
		});
	}

	public async unsubscribe(topic: string): Promise<void> {
		this.messageHandlers.delete(topic);
		if (!this.client) return;
		await new Promise<void>((resolve, reject) => {
			this.client!.unsubscribe(topic, (err) => (err ? reject(err) : resolve()));
		});
	}

	public isConnected(): boolean {
		return this.connected;
	}

	public getPublishMode(): PublishMode {
		return this.connected ? 'direct' : 'buffer-only';
	}

	public getMessageIdGenerator(): undefined {
		return undefined;
	}

	protected _retryDelayMs(attempt: number): number {
		return Math.min(250 * 2 ** attempt, 1000);
	}

	protected _sleep(ms: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}
}
