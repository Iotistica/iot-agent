import { BaseProtocolAdapter } from "../base.js";
import type * as mqtt from "mqtt";
import * as mqttPattern from "mqtt-pattern";
import { type DeviceDataPoint, type IDeviceStatus, type Logger } from "../types.js";
import { type MqttAdapterConfig, type MqttDevice, type MqttMetricConfig } from "./types.js";
import { parsePayload, coerceType, isBinaryPayload } from "./payload.js";
import { EndpointModel } from "../../db/models/endpoint.model.js";
import { DeviceModel } from "../../db/models/device.model.js";
import { MqttBrokerClient } from "./client.js";
import { convertUnit } from "../../units/convert-unit.js";
import { getNormalizationHealthTracker } from "../../units/normalization-health-tracker.js";
import { getUnitCatalog } from "../../units/catalog.js";
import type { MqttSelector } from "../../points/canonical-address.js";
import type { PrivateEvidenceRegistry } from "../../points/private-evidence-registry.js";
import type { ObservationRef, SourceBindingRef } from "../../points/private-evidence-types.js";
import type { PrivateShadowObserver } from "../../points/private-shadow-observer.js";

const AUTO_METRICS_SKIP_KEYS = new Set([
	'ts', 'timestamp', 'time', 'datetime', 'created_at', 'updated_at',
	'device_uuid', 'device_id', 'deviceId', 'deviceUuid',
	'units',
]);

export interface MqttShadowOptions {
	registry: PrivateEvidenceRegistry;
	observer: PrivateShadowObserver;
	sources: Array<{ configuration: MqttDevice; endpointUuid: string }>;
	activeFilters?: string[];
}

type MqttSelectorToken = Extract<MqttSelector, { kind: 'path' }>['tokens'][number];
interface MqttTraversal {
	tokens: MqttSelectorToken[];
	valid: boolean;
}

export interface MqttReadingEvidence {
	deviceName: string;
	topic: string;
	subscriptionTopic: string;
	selector: MqttSelector;
	isCurrent(): boolean;
}

// MQTT's own short-code canonical vocabulary (set by canonicalizeUnit()
// below) translated to the shared catalog's canonical unit names
// (src/units/unit-catalog-seed.ts), used only at the boundary where
// convertUnitValue() calls into the shared conversion implementation. MQTT
// keeps its own per-metric "target unit" config and short-code vocabulary —
// no other protocol has an equivalent config surface yet (see
// convert-unit.ts's own cross-reference comment) — only the arithmetic is
// shared, to remove the duplicated conversion formulas/constants that used
// to live here. Any *new* unit support should be added to the shared
// catalog, not a new entry in canonicalizeUnit() below.
const MQTT_UNIT_TO_CANONICAL: Record<string, string> = {
	C: "degreesCelsius",
	F: "degreesFahrenheit",
	K: "kelvin",
	Pa: "pascals",
	kPa: "kilopascals",
	bar: "bars",
	mbar: "millibars",
	psi: "psi",
	atm: "atmospheres",
};

/**
 * MQTT Adapter
 *
 * Architecture: This adapter is socket-agnostic. It subscribes to MQTT topics
 * from external publishers (ESP32, PLCs, IoT devices) publishing to the local
 * Mosquitto broker and emits 'data' events with device readings. The parent
 * AdapterManager manages SocketServer and routes data to the appropriate socket.
 *
 * Pattern: Mosquitto broker acts as the ENDPOINT (data aggregation point),
 *          just like a Modbus gateway or OPC-UA server.
 *
 * Events:
 * - 'started': Adapter started successfully
 * - 'stopped': Adapter stopped
 * - 'data': Emitted with deviceDataPoint[] when data is collected
 * - 'device-connected': Emitted when broker connects
 * - 'device-disconnected': Emitted when broker disconnects
 * - 'device-error': Emitted when an error occurs
 */
export class MqttAdapter extends BaseProtocolAdapter {
	private static readonly MAX_QUEUE_DEPTH = 1000; // Max buffered data batches
	private static readonly MAX_PAYLOAD_BYTES = 1 * 1024 * 1024; // 1MB max payload (edge-safe default)

	private config: MqttAdapterConfig;
	private client: mqtt.MqttClient | null = null;
	private subscriptions: Map<string, MqttDevice> = new Map();
	private connected = false;
	private emitQueue: DeviceDataPoint[][] = [];
	private processingEmitQueue = false;
	private droppedMessageCount = 0;
	private totalMessagesReceived = 0;
	private reconnectAttemptCount = 0;

	protected getProtocolName(): string {
		return 'mqtt';
	}

	private compiledMetrics = new Map<
		string,
		Array<MqttMetricConfig & { path: string[] }>
	>();
	private compiledTimestampFields = new Map<string, string[]>();
	private readonly compiledDeviceConfigurations = new Map<string, string>();
	private lwtDeviceIdToName = new Map<string, string>();
	private brokerStatusTopic: string | null = null;
	private deviceUuid: string | null = null;
	private brokerClient: MqttBrokerClient;
	private readonly shadow?: MqttShadowOptions;
	private readonly shadowBindings = new WeakMap<MqttDevice, SourceBindingRef>();
	private shadowErrorReported = false;
	private shadowTransportReady = false;
	private shadowConfigurationValid = true;
	private readonly readingEvidence = new WeakMap<DeviceDataPoint, MqttReadingEvidence>();
	private identityAmbiguityReported = false;
	private identityEvidenceErrorReported = false;
	// Optional human-readable labels keyed by topic (resolve via subscriptions map at publish time)
	private displayNamesByTopic = new Map<string, string>();

	constructor(config: MqttAdapterConfig, logger: Logger, deviceUuid?: string, shadow?: MqttShadowOptions) {
		super([], logger);
		this.config = config;
		this.shadow = shadow;
		this.deviceUuid = deviceUuid?.trim() || null;
		if (!this.deviceUuid || this.deviceUuid.toLowerCase() === "unknown") {
			throw new Error(
				"MQTT clientId requires a valid device UUID to derive agent-<deviceUuid>.",
			);
		}
		const runtimeDeviceUuid = this.deviceUuid;
		this.brokerClient = new MqttBrokerClient(this.config, this.logger, runtimeDeviceUuid, {
			onConnect: (client, connack, firstConnect) => {
				this.invalidateShadowTransport();
				this.shadowTransportReady = true;
				this.client = client;
				this.connected = true;
				this.setAllDeviceStatusesConnected(true);
				this.emit("device-connected", "mqtt-broker");

				this.brokerStatusTopic = this.brokerClient.getBrokerStatusTopic();
				void this.publishBrokerStatus("online");

				this.subscribeToStatusTopic().catch((err) => {
					this.logger.warn(
						`Failed to subscribe to broker status topic: ${err.message}`,
					);
				});

				if (!connack.sessionPresent) {
					this.logger.warn(
						"MQTT session not present, subscribing all configured topics",
						{
							firstConnect,
							risk: firstConnect
								? "No broker-side session yet; messages published before the first successful subscribe are not recoverable."
								: "Persistent session was lost; messages published while the adapter was disconnected may have been dropped by the broker.",
						},
					);
				} else if (firstConnect) {
					this.logger.debug(
						"Connected with existing persistent session (sessionPresent=true)",
					);
				} else {
					this.logger.debug("Reconnected - refreshing subscriptions");
				}

				this.subscribeAllConfiguredDevices().catch((err) => {
					this.logger.error(
						`Failed to subscribe configured topics after connect: ${err.message}`,
					);
				});
			},
			onError: (err) => {
				this.logger.error(`MQTT client error: ${err.message}`);
				this.emit("device-error", "mqtt-broker", err);
			},
			onOffline: () => {
				this.shadowTransportReady = false;
				this.invalidateShadowTransport();
				this.connected = false;
				this.setAllDeviceStatusesConnected(false);
				this.logger.warn("MQTT broker offline");
				this.emit("device-disconnected", "mqtt-broker");
			},
			onReconnect: (attempt, nextReconnectDelayMs) => {
				this.shadowTransportReady = false;
				this.invalidateShadowTransport();
				this.reconnectAttemptCount = attempt;
				this.logger.debug("MQTT reconnecting to broker", {
					attempt,
					nextReconnectDelayMs,
				});
			},
			onClose: () => {
				this.shadowTransportReady = false;
				this.invalidateShadowTransport();
				this.connected = false;
				this.setAllDeviceStatusesConnected(false);
				this.logger.debug("MQTT connection closed");
			},
			onMessage: (topic, payload, retain) => {
				this.totalMessagesReceived = (this.totalMessagesReceived ?? 0) + 1;
				if (this.totalMessagesReceived <= 5 || this.totalMessagesReceived % 100 === 0) {
					this.logger.info(`MQTT message received: topic='${topic}' size=${payload.length} retain=${retain} total=${this.totalMessagesReceived}`);
				}
				if (topic.startsWith("device/") && topic.endsWith("/status")) {
					this.handleLwtStatus(topic, payload, retain);
					return;
				}
				this.handleMessage(topic, payload, retain);
			},
		});

		for (const device of this.config.devices) {
			if (device.enabled) {
				const subTopic = this.resolveSubscriptionTopic(device);
				this.subscriptions.set(subTopic, device);
			}

			// Cache displayName by subscription topic for fast lookup in enqueueData
			if (device.displayName?.trim()) {
				const subTopic = this.resolveSubscriptionTopic(device);
				this.displayNamesByTopic.set(subTopic, device.displayName.trim());
			}

			const lwtDeviceId = device.deviceId?.trim();
			if (lwtDeviceId) {
				this.lwtDeviceIdToName.set(lwtDeviceId, device.name);
			}

			if (device.timestampField) {
				this.compiledTimestampFields.set(
					device.name,
					this.compileMetricPath(
						device.timestampField,
						Boolean(device.allowArrayMetrics),
					),
				);
			}

			if (device.metrics && device.metrics.length > 0) {
				this.compiledMetrics.set(
					device.name,
					device.metrics.map((metric) => ({
						...metric,
						path: this.compileMetricPath(
							metric.field,
							Boolean(device.allowArrayMetrics),
						),
					})),
				);
			}
			this.rememberCompiledConfiguration(device);
		}

		this.initializeMqttDeviceStatuses();
		if (shadow) {
			for (const source of shadow.sources) {
				if (!config.devices.includes(source.configuration) ||
					shadow.sources.filter(item => item.configuration === source.configuration).length !== 1 ||
					shadow.sources.filter(item => item.endpointUuid === source.endpointUuid).length !== 1) continue;
				this.withShadow(() => {
					const result = shadow.registry.register({
						adapter: this, configuration: source.configuration, protocol: "mqtt",
						claimedProtocol: "mqtt", claimedEndpointUuid: source.endpointUuid,
					});
					if (result.status === "ok") this.shadowBindings.set(source.configuration, result.value.ref);
				});
			}
		}
	}

	private rememberCompiledConfiguration(device: MqttDevice): void {
		try {
			this.compiledDeviceConfigurations.set(device.name, JSON.stringify(device));
		} catch (error) {
			this.logger.warn("MQTT identity configuration could not be recorded; telemetry continues", {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private withShadow(action: () => void): void {
		try {
			action();
		} catch {
			if (!this.shadowErrorReported) {
				this.shadowErrorReported = true;
				this.logger.warn("MQTT shadow evidence failed; telemetry continues");
			}
		}
	}

	private invalidateShadowTransport(): void {
		if (!this.shadow) return;
		for (const source of this.shadow.sources) {
			const ref = this.shadowBindings.get(source.configuration);
			if (ref) this.withShadow(() => { this.shadow!.registry.replaceTransport(ref); });
		}
	}

	public invalidateShadowConfiguration(): void {
		if (!this.shadow || !this.shadowConfigurationValid) return;
		this.shadowConfigurationValid = false;
		this.withShadow(() => { this.shadow!.registry.disposeAdapter(this); });
	}

	private captureReadingEvidence(
		device: MqttDevice, point: DeviceDataPoint, topic: string, selector: MqttSelector,
		origin: "configured" | "automatic" | "fallback",
	): void {
		const isCurrent = () => {
			try {
				if (!this.connected || !device.enabled) return false;
				const allMatches = this.config.devices.filter(candidate =>
					candidate.enabled && mqttPattern.matches(this.resolveSubscriptionTopic(candidate), topic));
				let matches = allMatches;
				if (allMatches.length > 1) {
					const spec = (d: MqttDevice) =>
						this.resolveSubscriptionTopic(d).split('/').filter(s => s !== '#' && s !== '+').length;
					const bestSpec = Math.max(...allMatches.map(m => spec(m)));
					matches = allMatches.filter(m => spec(m) === bestSpec);
				}
				const configuration = JSON.stringify(device);
				return matches.length === 1 && JSON.stringify(matches[0]) === configuration &&
					this.compiledDeviceConfigurations.get(device.name) === configuration &&
					this.subscriptions.get(this.resolveSubscriptionTopic(device)) === device;
			} catch (error) {
				if (!this.identityEvidenceErrorReported) {
					this.identityEvidenceErrorReported = true;
					this.logger.warn("MQTT identity evidence failed; telemetry continues", {
						error: error instanceof Error ? error.message : String(error),
					});
				}
				return false;
			}
		};
		if (topic && !/[+#\0]/.test(topic) && isCurrent()) {
			this.readingEvidence.set(point, {
				deviceName: device.name, topic, subscriptionTopic: this.resolveSubscriptionTopic(device), selector, isCurrent,
			});
		}
		const binding = this.shadowBindings.get(device);
		if (!this.shadow || !binding || !this.connected || !this.shadowTransportReady || !this.shadowConfigurationValid) return;
		this.withShadow(() => {
			if (!topic || topic.includes("+") || topic.includes("#") || topic.includes("\0")) return;
			const allShadowMatches = this.config.devices.filter(candidate =>
				candidate.enabled && mqttPattern.matches(this.resolveSubscriptionTopic(candidate), topic));
			let shadowMatches = allShadowMatches;
			if (allShadowMatches.length > 1) {
				const spec = (d: MqttDevice) =>
					this.resolveSubscriptionTopic(d).split('/').filter(s => s !== '#' && s !== '+').length;
				const bestSpec = Math.max(...allShadowMatches.map(m => spec(m)));
				shadowMatches = allShadowMatches.filter(m => spec(m) === bestSpec);
			}
			if (shadowMatches.length !== 1 || shadowMatches[0] !== device ||
				this.subscriptions.get(this.resolveSubscriptionTopic(device)) !== device) return;
			if (this.shadow!.activeFilters) {
				const allActive = this.shadow!.activeFilters.filter(filter => mqttPattern.matches(filter, topic));
				if (allActive.length > 1) {
					const spec = (f: string) => f.split('/').filter(s => s !== '#' && s !== '+').length;
					const bestSpec = Math.max(...allActive.map(f => spec(f)));
					if (allActive.filter(f => spec(f) === bestSpec).length !== 1) return;
				} else if (allActive.length !== 1) return;
			}
			this.shadow!.registry.observe(binding, this, device, point, { protocol: "mqtt", topic, selector, origin });
		});
	}

	public getReadingEvidence(point: DeviceDataPoint): MqttReadingEvidence | undefined {
		const evidence = this.readingEvidence.get(point);
		return evidence?.isCurrent() ? evidence : undefined;
	}

	private dropShadowPoints(points: DeviceDataPoint[]): void {
		if (!this.shadow) return;
		for (const point of points) this.withShadow(() => {
			const ref = this.shadow!.registry.correlation(point);
			if (ref.status === "ok") this.shadow!.registry.drop(ref.value);
		});
	}

	// Broker connectivity drives the source status; LWT can still override per device.
	private setAllDeviceStatusesConnected(connected: boolean): void {
		const now = new Date();
		for (const status of this.deviceStatuses.values()) {
			status.connected = connected;
			status.communicationQuality = connected ? "good" : "offline";
			if (connected) {
				status.lastPoll = now;
			}
		}
	}

	private compileMetricPath(
		field: string,
		allowArrayMetrics: boolean,
	): string[] {
		if (!field) {
			return [];
		}

		const normalized = allowArrayMetrics
			? // Convert bracket numeric indexing only: values[0] -> values.0
			field.replace(/\[(\d+)\]/g, ".$1")
			: field;

		return normalized.split(".").filter(Boolean);
	}

	private resolveSubscriptionTopic(device: MqttDevice): string {
		if (device.subscriptionTopic) return device.subscriptionTopic;
		const base = device.baseTopic || device.topic;
		if (base) return `${base}/#`;
		return device.name;
	}

	private resolveBaseTopic(device: MqttDevice): string {
		return device.baseTopic || device.topic || device.name;
	}

	private extractSubTopic(fullTopic: string, device: MqttDevice): string {
		const base = this.resolveBaseTopic(device);
		if (fullTopic === base) {
			return '';
		}
		if (fullTopic.startsWith(base + '/')) {
			return fullTopic.substring(base.length + 1);
		}
		return fullTopic;
	}

	private rawPointNameFor(device: MqttDevice, topic: string, metric: string): string {
		const subTopic = this.extractSubTopic(topic, device);
		if ((!device.metric || device.metric === device.name) && subTopic && subTopic !== topic) {
			return subTopic;
		}
		return metric;
	}

	/**
	 * Start the MQTT adapter - create client and let mqtt.js handle reconnection
	 *
	 * Self-healing architecture:
	 * - Creates client immediately (doesn't wait for connection)
	 * - mqtt.js handles automatic reconnection via reconnectPeriod
	 * - Adapter survives broker downtime at startup
	 * - Connection state tracked via events, not promise resolution
	 *
	 * This makes the adapter resilient in edge environments where:
	 * - Broker may start after agent
	 * - Network may be unavailable at startup
	 * - Transient failures should not kill the adapter
	 */
	async start(): Promise<void> {
		if (this.running) {
			return;
		}

		this.logger.debug("Starting MQTT Adapter...");

		// Create client - let mqtt.js handle connection and reconnection
		await this.brokerClient.connect();

		this.running = true;

		this.emit("started");
	}

	/**
	 * Stop the MQTT adapter
	 */
	async stop(): Promise<void> {
		this.shadowTransportReady = false;
		this.invalidateShadowConfiguration();
		if (!this.running) {
			return;
		}

		try {
			this.logger.debug("Stopping MQTT Adapter...");

			if (this.client) {
				// Publish graceful offline status so retained state reflects intentional shutdown.
				await this.publishBrokerStatus("offline");

				// Best-effort unsubscribe to avoid stale persistent subscriptions on broker.
				await this.unsubscribeAll();

				await this.brokerClient.disconnect();

				this.client = null;
				this.connected = false;
			}

			this.subscriptions.clear();
			this.emitQueue = [];
			this.processingEmitQueue = false;
			this.running = false;
			// Runtime first-connect flag is managed by MqttBrokerClient.

			this.logger.debug("MQTT Adapter stopped successfully");
			this.emit("stopped");
		} catch (error) {
			const errorMessage =
				error instanceof Error ? error.message : String(error);
			this.logger.error(`Error stopping MQTT Adapter: ${errorMessage}`);
		}
	}

	isRunning(): boolean {
		return this.running;
	}

	/**
	 * Hot-update device subscriptions without reconnecting to the broker.
	 *
	 * Diffs the new device list against the current one by topic and:
	 * - Subscribes to topics for newly added/enabled devices
	 * - Unsubscribes from topics for removed/disabled devices
	 * - Updates all internal maps (subscriptions, compiledMetrics, etc.)
	 * - Updates config.devices so reconnect logic re-subscribes correctly
	 *
	 * If the client is not yet connected the subscription changes will be
	 * picked up automatically on the next 'connect' event because
	 * subscribeAllConfiguredDevices() reads config.devices.
	 */
	async updateDevices(newDevices: MqttDevice[]): Promise<void> {
		this.invalidateShadowConfiguration();
		const oldTopics = new Set(this.subscriptions.keys());
		const newEnabledDevices = newDevices.filter((d) => d.enabled);
		const newTopics = new Set(newEnabledDevices.map((d) => this.resolveSubscriptionTopic(d)));

		// --- Removed devices ---
		const removedTopics = [...oldTopics].filter((t) => !newTopics.has(t));
		for (const subTopic of removedTopics) {
			const device = this.subscriptions.get(subTopic);
			if (!device) continue;

			if (this.client && this.connected) {
				await new Promise<void>((resolve) => {
					this.client!.unsubscribe(subTopic, () => resolve());
				});
			}

			this.subscriptions.delete(subTopic);
			this.deviceStatuses.delete(device.name);
			this.compiledMetrics.delete(device.name);
			this.compiledTimestampFields.delete(device.name);
			this.compiledDeviceConfigurations.delete(device.name);
			this.displayNamesByTopic.delete(subTopic);

			if (device.deviceId?.trim()) {
				this.lwtDeviceIdToName.delete(device.deviceId.trim());
			}

			this.logger.info(
				`MQTT hot-update: unsubscribed removed device '${device.name}' (${subTopic})`,
			);
		}

		// --- Added devices ---
		const addedDevices = newEnabledDevices.filter(
			(d) => !oldTopics.has(this.resolveSubscriptionTopic(d)),
		);
		for (const device of addedDevices) {
			const subTopic = this.resolveSubscriptionTopic(device);
			this.subscriptions.set(subTopic, device);

			this.deviceStatuses.set(device.name, {
				deviceName: device.name,
				connected: false,
				lastPoll: null,
				lastSeen: null,
				errorCount: 0,
				lastError: null,
				responseTimeMs: null,
				pollSuccessRate: 0,
				registersUpdated: 0,
				communicationQuality: "offline",
			});

			if (device.displayName?.trim()) {
				this.displayNamesByTopic.set(subTopic, device.displayName.trim());
			}

			if (device.deviceId?.trim()) {
				this.lwtDeviceIdToName.set(device.deviceId.trim(), device.name);
			}

			if (device.timestampField) {
				this.compiledTimestampFields.set(
					device.name,
					this.compileMetricPath(
						device.timestampField,
						Boolean(device.allowArrayMetrics),
					),
				);
			}

			if (device.metrics && device.metrics.length > 0) {
				this.compiledMetrics.set(
					device.name,
					device.metrics.map((metric) => ({
						...metric,
						path: this.compileMetricPath(
							metric.field,
							Boolean(device.allowArrayMetrics),
						),
					})),
				);
			}
			this.rememberCompiledConfiguration(device);

			if (this.client && this.connected) {
				try {
					await this.subscribeToDevice(device);
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					this.logger.error(
						`MQTT hot-update: failed to subscribe '${device.name}' (${subTopic}): ${msg}`,
					);
				}
			} else {
				this.logger.debug(
					`MQTT hot-update: queued subscription for '${device.name}' (${subTopic}) — will subscribe on next connect`,
				);
			}
		}

		// Sync config.devices so reconnect/subscribeAllConfiguredDevices() is consistent
		this.config = { ...this.config, devices: newDevices };

		if (removedTopics.length > 0 || addedDevices.length > 0) {
			this.logger.info("MQTT hot-update complete", {
				added: addedDevices.length,
				removed: removedTopics.length,
				totalActive: this.subscriptions.size,
			});
		}
	}

	/**
	 * Get status of all devices
	 */
	getDeviceStatuses(): IDeviceStatus[] {
		return Array.from(this.deviceStatuses.values());
	}

	/**
	 * Get status of a specific device
	 */
	getDeviceStatus(deviceName: string): IDeviceStatus | undefined {
		return this.deviceStatuses.get(deviceName);
	}

	private async publishBrokerStatus(
		status: "online" | "offline",
	): Promise<void> {
		if (!this.client || !this.connected || !this.brokerStatusTopic) {
			return;
		}

		await new Promise<void>((resolve, reject) => {
			this.client!.publish(
				this.brokerStatusTopic!,
				Buffer.from(status),
				{ qos: 1, retain: true },
				(err) => {
					if (err) {
						reject(err);
						return;
					}
					resolve();
				},
			);
		}).catch((err) => {
			const message = err instanceof Error ? err.message : String(err);
			this.logger.warn(
				`Failed to publish broker status '${status}': ${message}`,
				{
					topic: this.brokerStatusTopic,
				},
			);
		});
	}

	private async subscribeAllConfiguredDevices(): Promise<void> {
		for (const device of this.config.devices) {
			if (!device.enabled) {
				continue;
			}

			try {
				await this.subscribeToDevice(device);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				this.logger.error(
					`Failed to subscribe to device topic ${this.resolveSubscriptionTopic(device)}: ${message}`,
				);
			}
		}
	}

	private async subscribeToStatusTopic(): Promise<void> {
		if (!this.client || !this.connected) {
			return;
		}

		const statusTopic = "device/+/status";
		await new Promise<void>((resolve, reject) => {
			this.client!.subscribe(statusTopic, { qos: 1 }, (err) => {
				if (err) {
					reject(err);
					return;
				}
				resolve();
			});
		});
	}

	private async unsubscribeAll(): Promise<void> {
		if (!this.client) {
			return;
		}

		const topics = Array.from(this.subscriptions.keys());
		if (topics.length === 0) {
			return;
		}

		try {
			await new Promise<void>((resolve) => {
				this.client!.unsubscribe(topics, () => resolve());
			});
			this.logger.debug(
				`Unsubscribed from ${topics.length} MQTT topics before shutdown`,
			);
		} catch (error) {
			const errorMessage =
				error instanceof Error ? error.message : String(error);
			this.logger.warn(
				`Failed to unsubscribe all MQTT topics during shutdown: ${errorMessage}`,
			);
		}
	}

	private async subscribeToDevice(device: MqttDevice): Promise<void> {
		if (!this.client || !this.connected) {
			throw new Error("MQTT client not connected");
		}

		const subTopic = this.resolveSubscriptionTopic(device);
		const qos = device.qos || this.config.qos;

		if (qos === 0) {
			this.logger.warn(
				"MQTT subscription uses QoS 0; messages published during disconnects may be lost",
				{
					topic: subTopic,
					deviceName: device.name,
					clientId: this.client.options.clientId,
				},
			);
		}

		return new Promise((resolve, reject) => {
			this.client!.subscribe(subTopic, { qos }, (err) => {
				if (err) {
					this.logger.error(
						`Failed to subscribe to topic: ${subTopic} - ${err.message}`,
					);
					reject(err);
					return;
				}

				this.subscriptions.set(subTopic, device);
				this.logger.info(`MQTT subscribed: topic='${subTopic}' device='${device.name}' qos=${qos}`);
				resolve();
			});
		});
	}

	/**
	 * Find device config for incoming topic (supports MQTT wildcards: +, #)
	 * Uses mqtt-pattern library for proper wildcard matching
	 *
	 * Performance Note: O(N) linear search through subscriptions.
	 * Fine for typical deployments (10-100 devices).
	 * For high-scale (1000+ wildcard filters), consider:
	 * - Pre-compile patterns
	 * - Index by first topic segment
	 * - Use trie-based matching
	 */
	private findDeviceForTopic(topic: string): MqttDevice | undefined {
		let bestDevice: MqttDevice | undefined;
		let bestSpecificity = -1;

		for (const [filter, device] of this.subscriptions.entries()) {
			if (mqttPattern.matches(filter, topic)) {
				const specificity = filter.split("/").filter(s => s !== "#" && s !== "+").length;
				if (specificity > bestSpecificity) {
					bestSpecificity = specificity;
					bestDevice = device;
				}
			}
		}
		return bestDevice;
	}

	private handleLwtStatus(
		topic: string,
		payload: Buffer,
		retain: boolean,
	): void {
		if (retain) {
			return;
		}

		const deviceId = topic.split("/")[1];
		if (!deviceId) {
			return;
		}

		const deviceName = this.lwtDeviceIdToName.get(deviceId);
		if (!deviceName) {
			this.logger.debug(
				`Ignoring LWT status for unmapped deviceId: ${deviceId}`,
				{ topic },
			);
			return;
		}

		const statusText = payload.toString("utf8").trim().toLowerCase();
		const status = this.deviceStatuses.get(deviceName);
		if (!status) {
			return;
		}

		const now = new Date();
		if (statusText === "online") {
			status.connected = true;
			status.communicationQuality = "good";
			status.lastSeen = now;
			status.lastPoll = now;
			this.logger.debug(`LWT: device online`, { deviceId, deviceName });
		} else if (statusText === "offline") {
			status.connected = false;
			status.communicationQuality = "offline";
			this.logger.debug(`LWT: device offline`, { deviceId, deviceName });
		}
	}

	private enqueueData(points: DeviceDataPoint[], topic: string): void {
		if (this.emitQueue.length >= MqttAdapter.MAX_QUEUE_DEPTH) {
			this.dropShadowPoints(points);
			this.droppedMessageCount++;
			if (this.droppedMessageCount % 100 === 1) {
				this.logger.warn("Dropping MQTT messages due to bounded queue limit", {
					queueDepth: this.emitQueue.length,
					droppedTotal: this.droppedMessageCount,
					maxQueueDepth: MqttAdapter.MAX_QUEUE_DEPTH,
					topic,
				});
			}
			return;
		}

		// Attach resolvedDisplayName — look up by the device's subscription topic
		const device = this.findDeviceForTopic(topic);
		const subKey = device ? this.resolveSubscriptionTopic(device) : topic;
		const resolvedDisplayName = this.displayNamesByTopic.get(subKey);
		const enriched = resolvedDisplayName
			? points.map((p) => ({ ...p, resolvedDisplayName }))
			: points;
		if (enriched !== points) {
			for (let i = 0; i < points.length; i++) {
				const evidence = this.readingEvidence.get(points[i]);
				if (evidence) this.readingEvidence.set(enriched[i], evidence);
			}
		}
		if (this.shadow && enriched !== points) {
			for (let i = 0; i < points.length; i++) this.withShadow(() => {
				const ref = this.shadow!.registry.correlation(points[i]);
				if (ref.status !== "ok") return;
				let transferred = false;
				try {
					transferred = this.shadow!.registry.transfer(points[i], enriched[i]).status === "ok";
				} finally {
					if (!transferred) this.shadow!.registry.drop(ref.value);
				}
			});
		}

		this.emitQueue.push(enriched);
		void this.processEmitQueue();
	}

	private async processEmitQueue(): Promise<void> {
		if (this.processingEmitQueue) {
			return;
		}

		this.processingEmitQueue = true;
		try {
			while (this.emitQueue.length > 0) {
				const points = this.emitQueue.shift();
				if (!points) {
					continue;
				}

				const listeners = this.listeners("data");
				const refs: ObservationRef[] = [];
				if (this.shadow && listeners.length) {
					for (const point of points) this.withShadow(() => {
						const ref = this.shadow!.registry.correlation(point);
						if (ref.status !== "ok") return;
						refs.push(ref.value);
						this.shadow!.registry.markDispatched(point);
					});
				}
				let dispatched = listeners.length > 0;
				for (const listener of listeners) {
					try {
						await Promise.resolve(listener(points));
					} catch (error) {
						dispatched = false;
						const errorMessage =
							error instanceof Error ? error.message : String(error);
						this.logger.error(`MQTT data listener failed: ${errorMessage}`);
					}
				}
				if (this.shadow) {
					if (!listeners.length) this.dropShadowPoints(points);
					for (const ref of refs) this.withShadow(() => {
						let accepted = false;
						try {
							const decision = this.shadow!.registry.inspect(ref);
							if (dispatched && this.shadowConfigurationValid && decision.status === "candidate-observed" &&
								decision.phase === "adapter-dispatched") {
								accepted = this.shadow!.observer.submit(ref).status === "ok";
							}
						} finally {
							if (!accepted) this.shadow!.registry.drop(ref);
						}
					});
				}

				await new Promise<void>((resolve) => setImmediate(resolve));
			}
		} finally {
			this.processingEmitQueue = false;
		}
	}

	private getFieldFast(payload: any, path: string[], traversal?: MqttTraversal): any {
		let value = payload;
		for (const segment of path) {
			if (value == null) {
				if (traversal) traversal.valid = false;
				return undefined;
			}
			if (traversal?.valid) {
				if (typeof value !== "object" || !Object.prototype.hasOwnProperty.call(value, segment) ||
					traversal.tokens.length >= 32) {
					traversal.valid = false;
				} else if (Array.isArray(value)) {
					const index = Number(segment);
					if (!Number.isSafeInteger(index) || index < 0 || index > 4294967294 || String(index) !== segment) {
						traversal.valid = false;
					} else {
						traversal.tokens.push({ kind: "index", index });
					}
				} else {
					traversal.tokens.push({ kind: "key", key: segment });
				}
			}
			value = value[segment];
		}
		return value;
	}

	private resolveTimestamp(rawTimestamp: any, fallback: string): string {
		if (rawTimestamp === undefined || rawTimestamp === null) {
			return fallback;
		}

		// Numeric epoch support: seconds or milliseconds
		if (typeof rawTimestamp === "number" && Number.isFinite(rawTimestamp)) {
			const epochMs =
				rawTimestamp < 1_000_000_000_000 ? rawTimestamp * 1000 : rawTimestamp;
			const date = new Date(epochMs);
			return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
		}

		// String support: ISO date or numeric epoch string
		if (typeof rawTimestamp === "string") {
			const trimmed = rawTimestamp.trim();
			if (!trimmed) {
				return fallback;
			}

			const numeric = Number(trimmed);
			if (Number.isFinite(numeric)) {
				const epochMs = numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
				const date = new Date(epochMs);
				return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
			}

			const date = new Date(trimmed);
			return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
		}

		return fallback;
	}

	private resolveIncomingUnit(
		parsed: unknown,
		metric: string,
	): string | undefined {
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const parsedObj = parsed as Record<string, unknown>;

			const units = parsedObj.units;
			if (units && typeof units === "object" && !Array.isArray(units)) {
				const mappedUnit = (units as Record<string, unknown>)[metric];
				if (typeof mappedUnit === "string" && mappedUnit.trim()) {
					return mappedUnit.trim();
				}
			}

			const suffixedUnit = parsedObj[`${metric}_unit`];
			if (typeof suffixedUnit === "string" && suffixedUnit.trim()) {
				return suffixedUnit.trim();
			}

			const payloadName = parsedObj.name;
			const payloadUnit = parsedObj.unit;
			if (
				payloadName === metric &&
				typeof payloadUnit === "string" &&
				payloadUnit.trim()
			) {
				return payloadUnit.trim();
			}
		}

		return undefined;
	}

	private canonicalizeUnit(unit: string | undefined): string | undefined {
		if (!unit) {
			return undefined;
		}

		const trimmed = unit.trim();
		if (!trimmed) {
			return undefined;
		}

		const normalized = trimmed.toLowerCase();
		switch (normalized) {
			case "c":
			case "°c":
			case "degc":
			case "deg_c":
			case "celsius":
				return "C";
			case "f":
			case "°f":
			case "fahrenheit":
				return "F";
			case "k":
			case "kelvin":
				return "K";
			case "pa":
				return "Pa";
			case "kpa":
				return "kPa";
			case "bar":
				return "bar";
			case "mbar":
				return "mbar";
			case "mm/s":
				return "mm/s";
			case "m/s":
				return "m/s";
			case "psi":
				return "psi";
			case "atm":
				return "atm";
			case "%":
			case "percent":
			case "percentage":
				return "%";
			case "ppm":
				return "ppm";
			case "ppb":
				return "ppb";
			case "db":
			case "dba":
				return "dB";
			case "lux":
			case "lx":
				return "lux";
			case "w":
				return "W";
			case "kw":
				return "kW";
			case "kwh":
				return "kWh";
			case "v":
				return "V";
			case "a":
				return "A";
			case "rpm":
				return "RPM";
			default: {
				const catalogAlias = getUnitCatalog().resolveAlias(trimmed, "mqtt");
				if (catalogAlias) return catalogAlias.canonical_unit;
				const globalAlias = getUnitCatalog().resolveAlias(trimmed);
				if (globalAlias) return globalAlias.canonical_unit;
				try { getNormalizationHealthTracker().recordUnknownUnit(trimmed, "mqtt"); } catch { /* best-effort */ }
				return trimmed;
			}
		}
	}

	// Conversion arithmetic itself lives in src/units/convert-unit.ts
	// (shared across all protocols); this just translates MQTT's short codes
	// to that module's canonical names at the boundary and preserves this
	// method's existing throw-on-unsupported-pair contract, so
	// normalizeMetricValue()'s existing catch/fallback-to-raw-value behavior
	// is unaffected.
	private convertUnitValue(
		value: number,
		fromUnit: string,
		toUnit: string,
	): number {
		if (fromUnit === toUnit) {
			return value;
		}

		const fromCanonical = MQTT_UNIT_TO_CANONICAL[fromUnit];
		const toCanonical = MQTT_UNIT_TO_CANONICAL[toUnit];

		if (!fromCanonical || !toCanonical) {
			throw new Error(`Unsupported unit conversion: ${fromUnit} -> ${toUnit}`);
		}

		const result = convertUnit(value, fromCanonical, toCanonical);
		if (!result.converted) {
			throw new Error(result.warning ?? `Unsupported unit conversion: ${fromUnit} -> ${toUnit}`);
		}

		return result.value;
	}

	private normalizePrecision(
		precision: number | undefined,
	): number | undefined {
		if (!Number.isFinite(precision)) {
			return undefined;
		}

		return Math.max(0, Math.floor(Number(precision)));
	}

	private roundNumericValue(value: number, precision: number): number {
		const factor = 10 ** precision;
		return Math.round((value + Number.EPSILON) * factor) / factor;
	}

	private normalizeMetricValue(
		rawValue: any,
		type: string,
		incomingUnit: string | undefined,
		canonicalUnit: string | undefined,
		precision: number | undefined,
	): { value: number | boolean | string | null; unit?: string } {
		const value = coerceType(rawValue, type);
		const normalizedIncoming = this.canonicalizeUnit(incomingUnit);
		const normalizedCanonical = this.canonicalizeUnit(canonicalUnit);
		const normalizedPrecision = this.normalizePrecision(precision);

		if (typeof value !== "number" || !Number.isFinite(value)) {
			return {
				value,
				unit: normalizedCanonical ?? normalizedIncoming,
			};
		}

		if (normalizedCanonical) {
			if (!normalizedIncoming || normalizedIncoming === normalizedCanonical) {
				return {
					value:
						normalizedPrecision !== undefined
							? this.roundNumericValue(value, normalizedPrecision)
							: value,
					unit: normalizedCanonical,
				};
			}

			try {
				const convertedValue = this.convertUnitValue(
					value,
					normalizedIncoming,
					normalizedCanonical,
				);
				return {
					value: this.roundNumericValue(
						convertedValue,
						normalizedPrecision ?? 2,
					),
					unit: normalizedCanonical,
				};
			} catch (error) {
				try {
					getNormalizationHealthTracker().recordConversionFailure(
						normalizedIncoming ?? "unknown",
						normalizedCanonical,
						"mqtt",
					);
				} catch {
					/* best-effort */
				}

				this.logger.warn("Unknown unit conversion, storing raw value", {
					from: normalizedIncoming,
					to: normalizedCanonical,
					error: error instanceof Error ? error.message : String(error),
				});

				return {
					value,
					unit: normalizedIncoming,
				};
			}
		}

		return {
			value:
				normalizedPrecision !== undefined
					? this.roundNumericValue(value, normalizedPrecision)
					: value,
			unit: normalizedIncoming,
		};
	}

	private buildMetricPoint(
		device: MqttDevice,
		metric: string,
		rawValue: any,
		incomingUnit: string | undefined,
		canonicalUnit: string | undefined,
		precision: number | undefined,
		type: string | undefined,
		deviceId: string | undefined,
		topic: string,
		now: string,
		retain: boolean,
		rawPointName?: string,
	): DeviceDataPoint {
		const normalized = this.normalizeMetricValue(
			rawValue,
			type || device.dataType || "string",
			incomingUnit,
			canonicalUnit,
			precision,
		);

		return {
			deviceName: device.name,
			...(deviceId && { deviceId, normalizationDeviceName: deviceId }),
			metric: metric || topic,
			rawPointName: rawPointName || metric || topic,
			value: normalized.value,
			...(normalized.unit !== undefined && { unit: normalized.unit }),
			timestamp: now,
			quality: retain ? "UNCERTAIN" : "GOOD",
			...(retain && { qualityCode: "RETAINED_MESSAGE" }),
			protocol: 'mqtt',
		};
	}

	private resolveMessageDeviceId(
		device: MqttDevice,
		parsed: unknown,
	): string | undefined {
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const obj = parsed as Record<string, unknown>;
			const field = device.deviceIdentityField?.trim();
			const candidate = field
				? obj[field]
				: (obj.deviceId ?? obj.device_id);
			if (typeof candidate === "string" && candidate.trim()) {
				return candidate.trim();
			}
			if (typeof candidate === "number" && Number.isFinite(candidate)) {
				return String(candidate);
			}
		}

		if (typeof device.deviceId === "string" && device.deviceId.trim()) {
			return device.deviceId.trim();
		}

		return undefined;
	}

	/**
	 * Handle incoming MQTT message
	 *
	 * @param topic - MQTT topic
	 * @param payload - Message payload
	 * @param retain - Retained message flag (true = stale/historical data)
	 */
	private handleMessage(
		topic: string,
		payload: Buffer,
		retain: boolean = false,
	): void {
		// Production fix #8: Max payload size guard
		// Protects against memory exhaustion from malicious/corrupt messages
		if (payload.length > MqttAdapter.MAX_PAYLOAD_BYTES) {
			this.droppedMessageCount++;
			this.logger.warn("Dropping oversized MQTT message", {
				topic,
				payloadSize: payload.length,
				maxAllowed: MqttAdapter.MAX_PAYLOAD_BYTES,
				droppedTotal: this.droppedMessageCount,
				hint: "Possible JSON bomb or malicious payload",
			});
			return;
		}

		// Check if topic matches any configured device
		const device = this.findDeviceForTopic(topic);

		// If no device configured for this topic, ignore
		if (!device) {
			if ((this.totalMessagesReceived ?? 0) <= 10) {
				this.logger.info(`MQTT no matching device for topic '${topic}' — subscriptions: [${[...this.subscriptions.keys()].join(', ')}]`);
			}
			return;
		}

		// Liveness is based on message receipt, not parse success.
		if (!retain) {
			this.trackMessageActivity(device.name);
		}

		const points: DeviceDataPoint[] = [];
		try {
			const parsed = parsePayload(payload);
			const now = new Date().toISOString();
			const timestampPath = this.compiledTimestampFields.get(device.name);
			const payloadTimestamp =
				timestampPath && typeof parsed === "object" && parsed !== null
					? this.resolveTimestamp(this.getFieldFast(parsed, timestampPath), now)
					: now;
			const resolvedDeviceId = this.resolveMessageDeviceId(device, parsed);
			const tsTopKey = timestampPath?.length === 1 ? timestampPath[0] : undefined;

			const compiledDeviceMetrics = this.compiledMetrics.get(device.name);
			if (compiledDeviceMetrics && compiledDeviceMetrics.length > 0) {
				if (
					typeof parsed === "object" &&
					parsed !== null &&
					!Array.isArray(parsed)
				) {
					for (const metricConfig of compiledDeviceMetrics) {
						const traversal: MqttTraversal = { tokens: [], valid: true };
						const rawValue = this.getFieldFast(parsed, metricConfig.path, traversal);

						if (rawValue === undefined) {
							this.logger.debug(`MQTT metric field not found in payload`, {
								topic,
								deviceName: device.name,
								field: metricConfig.field,
							});
							continue;
						}

						try {
							points.push(
								this.buildMetricPoint(
									device,
									metricConfig.metric,
									rawValue,
									this.resolveIncomingUnit(parsed, metricConfig.metric),
									metricConfig.unit,
									metricConfig.precision,
									metricConfig.type,
									resolvedDeviceId,
									topic,
									payloadTimestamp,
									retain,
								),
							);
							if (traversal?.valid) {
								const selector: MqttSelector = traversal.tokens.length
									? { kind: "path", tokens: traversal.tokens }
									: { kind: "whole" };
								this.captureReadingEvidence(device, points[points.length - 1], topic, selector, "configured");
							}
						} catch (fieldError) {
							this.logger.warn(
								`Failed to coerce MQTT metric field '${metricConfig.field}'`,
								{
									topic,
									deviceName: device.name,
									metric: metricConfig.metric,
									error:
										fieldError instanceof Error
											? fieldError.message
											: String(fieldError),
								},
							);
						}
					}
				} else {
					this.logger.warn(
						"MQTT multi-metric config requires JSON object payload",
						{
							topic,
							deviceName: device.name,
						},
					);
				}
			}

			if (
				device.autoMetrics &&
				typeof parsed === "object" &&
				parsed !== null &&
				!Array.isArray(parsed)
			) {
				for (const [key, rawValue] of Object.entries(parsed)) {
					// Skip nested objects/arrays in auto mode to avoid emitting ambiguous metrics.
					if (rawValue !== null && typeof rawValue === "object") {
						continue;
					}
					// Skip the configured timestamp field — it's metadata, not a metric.
					if (tsTopKey && key === tsTopKey) {
						continue;
					}
					// Skip common metadata fields that aren't sensor readings.
					if (AUTO_METRICS_SKIP_KEYS.has(key)) {
						continue;
					}

					try {
						points.push(
							this.buildMetricPoint(
								device,
								key,
								rawValue,
								this.resolveIncomingUnit(parsed, key),
								device.defaultUnits?.[key],
								device.defaultPrecisions?.[key],
								undefined,
								resolvedDeviceId,
								topic,
								payloadTimestamp,
								retain,
							),
						);
						this.captureReadingEvidence(device, points[points.length - 1], topic,
							{ kind: "path", tokens: [{ kind: "key", key }] }, "automatic");
					} catch (fieldError) {
						this.logger.warn(
							`Failed to coerce MQTT auto metric field '${key}'`,
							{
								topic,
								deviceName: device.name,
								error:
									fieldError instanceof Error
										? fieldError.message
										: String(fieldError),
							},
						);
					}
				}
			}

			// Default behavior: emit every primitive field from JSON object payloads.
			// No hardcoded metadata key exclusions — all primitives are emitted.
			if (points.length === 0) {
				const subTopic = this.extractSubTopic(topic, device);
				const singleMetric = device.metric || subTopic || device.name;
				const singleRawPointName = this.rawPointNameFor(device, topic, singleMetric);
				let singleType = device.dataType;
				let singleSource: unknown = parsed;
				let singleSelector: MqttSelector | undefined = { kind: "whole" };

				// Plain string payloads (LWT "online"/"offline", status strings) that
				// are not valid numbers should be emitted as strings, not coerced to
				// the device's default numeric type.
				if (typeof parsed === "string" && !Array.isArray(parsed)) {
					const trimmed = parsed.trim();
					if (trimmed === "" || Number.isNaN(Number(trimmed))) {
						singleType = "string";
					}
				}

				if (isBinaryPayload(parsed)) {
					singleSelector = undefined;
					points.push(
						this.buildMetricPoint(
							device,
							singleMetric,
							parsed._raw,
							undefined,
							undefined,
							undefined,
							'string',
							resolvedDeviceId,
							topic,
							payloadTimestamp,
							true,
							singleRawPointName,
						),
					);
				} else if (
					typeof parsed === "object" &&
					parsed !== null &&
					!Array.isArray(parsed)
				) {
					const parsedObj = parsed as Record<string, unknown>;

					if (
						parsedObj.value !== undefined &&
						(parsedObj.value === null || typeof parsedObj.value !== "object")
					) {
						singleSource = parsedObj.value;
						singleSelector = { kind: "path", tokens: [{ kind: "key", key: "value" }] };
					} else {
						const primitiveEntries = Object.entries(parsedObj).filter(
							([key, value]) =>
								!AUTO_METRICS_SKIP_KEYS.has(key) &&
								!(tsTopKey && key === tsTopKey) &&
								(value === null ||
								["string", "number", "boolean"].includes(typeof value)),
						);

						if (primitiveEntries.length > 0) {
							for (const [metricName, metricValue] of primitiveEntries) {
								points.push(
									this.buildMetricPoint(
										device,
										metricName,
										metricValue,
										this.resolveIncomingUnit(parsedObj, metricName),
										device.defaultUnits?.[metricName],
										device.defaultPrecisions?.[metricName],
										undefined,
										resolvedDeviceId,
										topic,
										payloadTimestamp,
										retain,
										metricName,
									),
								);
								this.captureReadingEvidence(device, points[points.length - 1], topic,
									{ kind: "path", tokens: [{ kind: "key", key: metricName }] }, "fallback");
							}

							this.logger.debug(
								"MQTT emitted primitive fields from object payload",
								{
									topic,
									deviceName: device.name,
									fields: primitiveEntries.map(([key]) => key),
								},
							);
						} else {
							singleSource = JSON.stringify(parsedObj);
							singleType = "json";
							singleSelector = undefined;
						}
					}
					if (Array.isArray(parsed)) singleSelector = undefined;
				}

				if (points.length === 0) {
					points.push(
						this.buildMetricPoint(
							device,
							singleMetric,
							singleSource,
							this.resolveIncomingUnit(parsed, singleMetric),
							device.unit,
							device.precision,
							singleType,
							resolvedDeviceId,
							topic,
							payloadTimestamp,
							retain,
							singleRawPointName,
						),
					);
					if (singleSelector) this.captureReadingEvidence(device, points[points.length - 1], topic, singleSelector, "fallback");
				}
			}

			// Emit data through bounded queue for real backpressure handling.
			if (points.length > 0 && (this.totalMessagesReceived ?? 0) <= 5) {
				this.logger.info(`MQTT extracted ${points.length} points from topic '${topic}' device='${device.name}'`);
			}
			this.enqueueData(points, topic);

			if (retain) {
				this.logger.debug(
					`Retained message ignored for device health tracking`,
					{
						topic,
						deviceName: device.name,
					},
				);
			}
		} catch (err) {
			this.dropShadowPoints(points);
			const errorMessage = err instanceof Error ? err.message : String(err);
			this.logger.error(
				`Failed to parse MQTT message from topic ${topic}: ${errorMessage}`,
			);

			// Emit BAD quality data point
			const metric = device.metric || topic;
			const dataPoint: DeviceDataPoint = {
				deviceName: device.name,
				metric,
				rawPointName: this.rawPointNameFor(device, topic, metric),
				value: null,
				...(device.unit !== undefined && { unit: device.unit }),
				timestamp: new Date().toISOString(),
				quality: "BAD",
				qualityCode: "PARSE_ERROR",
				protocol: "mqtt",
			};

			this.enqueueData([dataPoint], topic);
		}
	}

	/**
	 * Initialize device statuses
	 *
	 * Note: MQTT devices don't have persistent connections like Modbus/OPC-UA.
	 * Connection state should be inferred from:
	 * - lastSeen timestamp (message recency)
	 * - Last Will and Testament (LWT) messages
	 * - Application-specific staleness thresholds
	 */
	private initializeMqttDeviceStatuses(): void {
		for (const device of this.config.devices) {
			this.deviceStatuses.set(device.name, {
				deviceName: device.name,
				connected: false, // MQTT: Use LWT or staleness logic to determine this
				lastPoll: null,
				lastSeen: null,
				errorCount: 0,
				lastError: null,
				responseTimeMs: null,
				pollSuccessRate: 0,
				registersUpdated: 0,
				communicationQuality: "offline",
			});
		}
	}

	/**
	 * Track message activity (not connection state)
	 *
	 * For MQTT devices:
	 * - Message arrival ≠ device connected
	 * - Devices may publish once per hour and sleep
	 * - "Connected" state should be inferred from lastSeen + staleness threshold
	 * - Use Last Will and Testament (LWT) for definitive offline detection
	 */
	private trackMessageActivity(deviceName: string): void {
		const status = this.deviceStatuses.get(deviceName);
		if (!status) {
			return;
		}

		const now = new Date();
		status.lastSeen = now;
		status.lastPoll = now;
		status.registersUpdated = (status.registersUpdated || 0) + 1;
		status.communicationQuality = "good";

		// Persist lastSeen to DB so stale-device checks don't flag MQTT endpoints as null
		EndpointModel.updateLastSeenByName(deviceName).catch((err: Error) => {
			this.logger.warn(
				`Failed to update lastSeen for ${deviceName}: ${err.message}`,
			);
		});
		DeviceModel.updateLastSeenByEndpointName(deviceName).catch((err: Error) => {
			this.logger.warn(
				`Failed to update device lastSeenAt for ${deviceName}: ${err.message}`,
			);
		});

		// Note: Don't set connected=true here
		// Let higher-level logic decide connectivity based on:
		// - Time since lastSeen (staleness)
		// - LWT messages
		// - Application requirements
	}
}
