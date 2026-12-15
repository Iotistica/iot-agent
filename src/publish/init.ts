import { type AgentLogger } from '../logging/agent-logger.js';
import { LogComponents } from '../logging/types.js';
import type { Protocol } from '../plugins/types.js';
import {
	type DevicePublishConfig,
	type DeviceConfig,
	type DriftOptions,
	type MqttConnection,
	type Logger,
} from './core/types.js';
import { PublishManager, type DatasetAccumulatorEntry, type DeviceContext, type DeviceIdentity } from './core/manager.js';
import { getDatabase } from '../db/sqlite.js';
import { CloudMqttClient } from '../mqtt/manager.js';
import { EventEmitter } from 'events';
import { compactedReaders } from './core/explorer-metrics.js';
import { isProLicensed } from '../licensing/runtime.js';
import { AzurePublishPlugin } from './plugins/azure.js';
import { AwsPublishPlugin } from './plugins/aws.js';
import { GcpPublishPlugin } from './plugins/gcp.js';
import { InfluxDbPublishPlugin } from './plugins/influxdb.js';
import { RustMqttPublishPlugin } from './plugins/rust-mqtt.js';
import { createMqttPublishEngine, type NativeMqttPublishEngine, type MqttBrokerConfig } from './napi/mqtt-engine.js';
import { NoopPublishPlugin } from './plugins/noop.js';
import { TimescaleDbPublishPlugin } from './plugins/timescaledb.js';
import { SocketPublishPlugin } from './plugins/socket.js';
import { DatabricksPublishPlugin } from './plugins/databricks.js';
import { BasePublishPlugin } from './core/base-plugin.js';
import { createExternalMqttClientFromDestination } from './plugins/mqtt.js';
import type { IPublishPlugin, IPublishClient } from './core/types.js';
import type { AgentEventInput } from '../events/types.js';

/**
 * DevicePublish - Manages multiple devices and publishes data to MQTT

 */
export class DevicePublish extends EventEmitter {
	private devices: PublishManager[] = [];
	private config: DevicePublishConfig & { enabled: boolean };
	private agentLogger: AgentLogger;
	private logger: {
		info: (message: string, context?: Record<string, any>) => void;
		infoSync: (message: string, context?: Record<string, any>) => void;
		warn: (message: string, context?: Record<string, any>) => void;
		warnSync: (message: string, context?: Record<string, any>) => void;
		error: (message: string, error?: unknown, context?: Record<string, any>) => void;
		errorSync: (message: string, error?: Error, context?: Record<string, any>) => void;
		debug: (message: string, context?: Record<string, any>) => void;
		debugSync: (message: string, context?: Record<string, any>) => void;
	};
	private mqttConnection?: MqttConnection;
	private readonly deviceUuid: string;
	private isRunning = false;
	private readonly useDeflatePoc: boolean;
	private anomalyService?: any;
	private maintenanceEnergyService?: any;
	private eventBus?: { submit: (event: AgentEventInput) => void };
	private liveDataInterceptor?: (messages: any[], endpointName: string) => Promise<any[]> | any[];
	private proPlugins: { azure?: any; aws?: any; gcp?: any; influxdb?: any } = {};
	private rustMqttEngine: NativeMqttPublishEngine | null = null;
	private readonly sharedDatasetAccumulators = new Map<number, DatasetAccumulatorEntry>();

	constructor(
		config: DevicePublishConfig & { enabled: boolean },
		agentLogger: AgentLogger,
		deviceUuid: string,
		useDeflatePoc: boolean = false, // Enable DEFLATE compression POC
		anomalyService?: any,
		maintenanceEnergyService?: any,
	) {
		super();
		this.config = config;
		this.agentLogger = agentLogger;
		this.deviceUuid = deviceUuid;
		this.mqttConnection = CloudMqttClient.getInstance();
		this.logger = {
			info: (message: string, context?: Record<string, any>) =>
				this.agentLogger.infoSync(message, {
					component: LogComponents.devicePublish,
					...(context || {}),
				}),
			infoSync: (message: string, context?: Record<string, any>) =>
				this.agentLogger.infoSync(message, {
					component: LogComponents.devicePublish,
					...(context || {}),
				}),
			warn: (message: string, context?: Record<string, any>) =>
				this.agentLogger.warnSync(message, {
					component: LogComponents.devicePublish,
					...(context || {}),
				}),
			warnSync: (message: string, context?: Record<string, any>) =>
				this.agentLogger.warnSync(message, {
					component: LogComponents.devicePublish,
					...(context || {}),
				}),
			error: (message: string, error?: unknown, context?: Record<string, any>) =>
				this.agentLogger.errorSync(
					message,
					error instanceof Error ? error : undefined,
					{
						component: LogComponents.devicePublish,
						...(context || {}),
					}
				),
			errorSync: (message: string, error?: Error, context?: Record<string, any>) =>
				this.agentLogger.errorSync(
					message,
					error,
					{
						component: LogComponents.devicePublish,
						...(context || {}),
					}
				),
			debug: (message: string, context?: Record<string, any>) =>
				this.agentLogger.debugSync(message, {
					component: LogComponents.devicePublish,
					...(context || {}),
				}),
			debugSync: (message: string, context?: Record<string, any>) =>
				this.agentLogger.debugSync(message, {
					component: LogComponents.devicePublish,
					...(context || {}),
				}),
		};
		this.useDeflatePoc = useDeflatePoc;
		this.anomalyService = anomalyService;
		this.maintenanceEnergyService = maintenanceEnergyService;
	}

	public setAnomalyService(anomalyService?: any): void {
		this.anomalyService = anomalyService;
		for (const device of this.devices) {
			device.setAnomalyService(anomalyService);
		}
	}

	public setMaintenanceEnergyService(maintenanceEnergyService?: any): void {
		this.maintenanceEnergyService = maintenanceEnergyService;
		for (const device of this.devices) {
			device.setMaintenanceEnergyService(maintenanceEnergyService);
		}

		this.logger.debug('Updated maintenance/energy service binding for Device Publish Feature', {
			hasMaintenanceEnergyService: !!maintenanceEnergyService,
			deviceCount: this.devices.length,
		});
	}

	/**
	 * Wires (or clears) the shared incident correlator so critical schema
	 * drift feeds into Events/Incidents/Alerts alongside anomalies. Stored on
	 * this instance (not just forwarded) so devices created later — via
	 * onInitialize()'s per-device loop, before this method may have run yet —
	 * still pick it up, the same way liveDataInterceptor already works.
	 */
	public setEventBus(eventBus?: { submit: (event: AgentEventInput) => void }): void {
		this.eventBus = eventBus;
		for (const device of this.devices) {
			device.setEventBus(eventBus);
		}

		this.logger.debug('Updated event bus binding for Device Publish Feature', {
			hasEventBus: !!eventBus,
			deviceCount: this.devices.length,
		});
	}

	public setLiveDataInterceptor(interceptor?: (messages: any[], endpointName: string) => Promise<any[]> | any[]): void {
		this.liveDataInterceptor = interceptor;
		for (const device of this.devices) {
			device.setLiveDataInterceptor(interceptor);
		}

		this.logger.debug('Updated live data interceptor for Device Publish Feature', {
			hasInterceptor: !!interceptor,
			deviceCount: this.devices.length,
		});
	}

	/**
   * Get feature name
   */
	public getName(): string {
		return 'DevicePublish';
	}

	private validateConfig(): void {
		const deviceConfig = this.config as DevicePublishConfig;
    
		if (!deviceConfig.endpoints || !Array.isArray(deviceConfig.endpoints)) {
			throw new Error('Device Publish configuration must include endpoints array');
		}

		// Validate each Device configuration
		deviceConfig.endpoints.forEach((config: DeviceConfig) => {
			this.validateDeviceConfig(config);
		});
	}

	private async onInitialize(): Promise<void> {
		const deviceConfig = this.config as DevicePublishConfig;
    
		if (deviceConfig.endpoints.length === 0) {
			this.logger.warn('No devices configured');
			return;
		}

		this.logger.debug('Starting publish feature', { sourceCount: deviceConfig.endpoints.length });
	}

	private async onStart(): Promise<void> {
		if (!this.config.enabled) {
			this.logger.info('Device Publish disabled by config');
			return;
		}

		if (!this.mqttConnection) {
			throw new Error('MQTT connection required for Device Publish feature');
		}

		const deviceConfig = this.config as DevicePublishConfig;

		if (deviceConfig.endpoints.length === 0) {
			return;
		}

		// Eagerly create Rust MQTT engine so it's available when managers are created
		if (!this.rustMqttEngine) {
			this.rustMqttEngine = createMqttPublishEngine();
		}

		// Create and start all devices
		for (let i = 0; i < deviceConfig.endpoints.length; i++) {
			const config = deviceConfig.endpoints[i];

			const device = this.createDeviceManager(config, i, deviceConfig.endpoints.length);
			device.setSharedDatasetAccumulators(this.sharedDatasetAccumulators);
			if (this.liveDataInterceptor) device.setLiveDataInterceptor(this.liveDataInterceptor);
			if (this.eventBus) device.setEventBus(this.eventBus);
			this.attachDeviceEventHandlers(device, config.name!);
			this.devices.push(device);
			compactedReaders.set(device, () => device.getTotalCompacted());
			await this.startDeviceManager(device, config);
		}
	}

	private async onStop(): Promise<void> {
		for (const device of this.devices) compactedReaders.delete(device);
		await Promise.all(this.devices.map(device => device.stop()));

		this.devices = [];
		this.sharedDatasetAccumulators.clear();
	}

	public async start(): Promise<void> {
		if (this.isRunning) {
			return;
		}

		if (!this.config.enabled) {
			this.logger.info('Device Publish disabled by config');
			return;
		}

		this.validateConfig();
		await this.onInitialize();
		if (isProLicensed()) {
			this.proPlugins.azure = AzurePublishPlugin;
			this.proPlugins.aws = AwsPublishPlugin;
			this.proPlugins.gcp = GcpPublishPlugin;
			this.proPlugins.influxdb = InfluxDbPublishPlugin;
		}
		await this.onStart();
		this.isRunning = true;
	}

	public async stop(): Promise<void> {
		if (!this.isRunning) {
			return;
		}

		await this.onStop();
		this.isRunning = false;
	}

	/**
	 * Get statistics for all devices (includes health status)
	 */
	public getStats(): Record<string, any> {
		const stats: Record<string, any> = {};
		const publishConfig = this.config as DevicePublishConfig;

		for (let i = 0; i < this.devices.length; i++) {
			const device = this.devices[i];
			const config = publishConfig.endpoints[i];
			const name = config?.name || `device-${i + 1}`;
			stats[name] = device.getRuntimeSnapshot(60000);
		}

		return stats;
	}

	/**
   * Inject one simulated message into a specific endpoint topic pipeline.
   * Returns true when a matching endpoint exists and message was routed.
   */
	public publishSimulationMessage(endpointTopic: string, message: Record<string, any>): boolean {
		const publishConfig = this.config as DevicePublishConfig;

		for (let i = 0; i < this.devices.length; i++) {
			const endpoint = publishConfig.endpoints[i];
			if (!endpoint) {
				continue;
			}

			if (endpoint.mqttTopic === endpointTopic) {
				this.devices[i].injectSimulationMessage(message);
				return true;
			}
		}

		return false;
	}

	private loadDeviceContext(endpointName: string): DeviceContext | undefined {
		try {
			const db = getDatabase();
			const endpointRow = db.prepare('SELECT id, protocol FROM endpoints WHERE name = ? LIMIT 1').get(endpointName) as { id: number; protocol: string } | undefined;
			if (!endpointRow) return undefined;
			const deviceRow = db.prepare('SELECT uuid, name, metadata, asset_path FROM devices WHERE endpoint_id = ? LIMIT 1').get(endpointRow.id) as {
				uuid: string; name: string; metadata: string | null; asset_path: string | null;
			} | undefined;
			if (!deviceRow) return undefined;

			const parsed = deviceRow.metadata ? JSON.parse(deviceRow.metadata) : undefined;

			const device: DeviceIdentity = {};
			if (deviceRow.name) device.name = deviceRow.name;
			if (endpointRow.protocol) device.protocol = endpointRow.protocol;
			if (parsed?.manufacturer) device.manufacturer = String(parsed.manufacturer);
			if (parsed?.model) device.model = String(parsed.model);
			if (parsed?.firmware) device.firmware = String(parsed.firmware);

			return {
				deviceUuid: deviceRow.uuid,
				metadata: parsed,
				assetPath: deviceRow.asset_path,
				device: Object.keys(device).length > 0 ? device : undefined,
			};
		} catch {
			return undefined;
		}
	}

	private createDeviceManager(config: DeviceConfig, index: number, total: number): PublishManager {
		config.name = config.name || `device-${index + 1}`;
		this.logger.debug('Creating source', { source: config.name, index: index + 1, total });
		const protocolName = config.protocol || config.name.split('-')[0];
		if (!this.isValidProtocol(protocolName)) {
			throw new Error(`Unknown protocol '${protocolName}' for endpoint '${config.name}'`);
		}
		const protocol = protocolName as Protocol;

		const protocolLogger = {
			debug: (message: string, ...args: any[]) => {
				this.agentLogger.debugSync(message, {
					component: LogComponents.devicePublish,
					protocol,
					...args[0]
				});
			},
			debugSync: (message: string, context?: Record<string, any>) => {
				this.agentLogger.debugSync(message, {
					component: LogComponents.devicePublish,
					protocol,
					...context
				});
			},
			info: (message: string, ...args: any[]) => {
				this.agentLogger.infoSync(message, {
					component: LogComponents.devicePublish,
					protocol,
					...args[0]
				});
			},
			infoSync: (message: string, context?: Record<string, any>) => {
				this.agentLogger.infoSync(message, {
					component: LogComponents.devicePublish,
					protocol,
					...context
				});
			},
			warn: (message: string, ...args: any[]) => {
				this.agentLogger.warnSync(message, {
					component: LogComponents.devicePublish,
					protocol,
					...args[0]
				});
			},
			warnSync: (message: string, context?: Record<string, any>) => {
				this.agentLogger.warnSync(message, {
					component: LogComponents.devicePublish,
					protocol,
					...context
				});
			},
			error: (message: string, ...args: any[]) => {
				this.agentLogger.errorSync(message, args[0] instanceof Error ? args[0] : undefined, {
					component: LogComponents.devicePublish,
					protocol,
					...(args[0] instanceof Error ? args[1] : args[0])
				});
			},
			errorSync: (message: string, error?: Error, context?: Record<string, any>) => {
				this.agentLogger.errorSync(message, error, {
					component: LogComponents.devicePublish,
					protocol,
					...context
				});
			}
		};

		const deviceContext = this.loadDeviceContext(config.name);

		const manager = new PublishManager(
			config,
			this.mqttConnection!,
			protocol,
			config.name,
			this.mqttConnection!,
			(publisher, client, logger, endpointName) => this.createPublishPlugin(publisher, client, logger, endpointName),
			protocolLogger,
			this.deviceUuid,
			this.useDeflatePoc,
			this.anomalyService,
			'custom',
			this.maintenanceEnergyService,
			deviceContext,
		);
		manager.setRustMqttEngine(this.rustMqttEngine);
		return manager;
	}

	private createPublishPlugin(
		publisher: { type: string; name?: string; config_json?: Record<string, unknown> | null; id?: number },
		client: IPublishClient,
		logger?: Logger,
		_endpointName?: string,
	): IPublishPlugin {
		const target = publisher.type.trim().toLowerCase();
		const config = publisher.config_json ?? null;
		switch (target) {
			case 'noop': return new NoopPublishPlugin(logger);
			case 'iotistica': return new BasePublishPlugin(client, logger);
			case 'azure':
				if (!this.proPlugins.azure) throw new Error('Azure IoT Hub destination requires Iotistica Agent Pro');
				return this.proPlugins.azure.fromEnv(this.agentLogger, logger);
			case 'aws':
				if (!this.proPlugins.aws) throw new Error('AWS IoT Core destination requires Iotistica Agent Pro');
				return this.proPlugins.aws.fromEnv(this.agentLogger, logger);
			case 'gcp':
				if (!this.proPlugins.gcp) throw new Error('Google Cloud IoT destination requires Iotistica Agent Pro');
				return this.proPlugins.gcp.fromEnv(this.agentLogger, logger);
			case 'mqtt': return this.createMqttPlugin(config, logger, publisher.id, publisher.name);
			case 'influxdb':
				if (!this.proPlugins.influxdb) throw new Error('InfluxDB destination requires Iotistica Agent Pro');
				return this.proPlugins.influxdb.fromConfig(config, logger);
			case 'timescaledb': return TimescaleDbPublishPlugin.fromConfig(config, logger, this.deviceUuid);
			case 'socket': return SocketPublishPlugin.fromConfig(config, logger);
			case 'databricks': return DatabricksPublishPlugin.fromConfig(config, logger, this.deviceUuid);
			default: throw new Error(`Publish destination type not found: ${target}`);
		}
	}

	private createMqttPlugin(
		config: Record<string, unknown> | null | undefined,
		logger: Logger | undefined,
		destinationId: number | undefined,
		destinationName: string | undefined,
	): IPublishPlugin {
		if (!this.rustMqttEngine) {
			this.rustMqttEngine = createMqttPublishEngine();
		}

		if (this.rustMqttEngine) {
			if (destinationId === undefined) {
				throw new Error(`MQTT destination requires a destinationId (destination: ${destinationName ?? 'unknown'})`);
			}

			const brokerConfig = this.buildRustBrokerConfig(config, destinationId, destinationName);
			if (!brokerConfig) {
				throw new Error(`Failed to build MQTT broker config for ${destinationName ?? destinationId}`);
			}

			this.logger.info(`[RustMqtt] Using Rust MQTT engine for destination ${destinationName ?? destinationId}`);
			return new RustMqttPublishPlugin(this.rustMqttEngine, brokerConfig, logger);
		}

		// JS fallback when Rust native module is not available
		this.logger.info(`[Mqtt] Rust engine not available — using JS MQTT client for ${destinationName ?? destinationId}`);
		const client = createExternalMqttClientFromDestination(config, destinationName, this.agentLogger);
		if (!client) {
			throw new Error(`Failed to create MQTT client for ${destinationName ?? destinationId}`);
		}
		return new BasePublishPlugin(client, logger);
	}

	private buildRustBrokerConfig(
		config: Record<string, unknown> | null | undefined,
		destinationId: number,
		destinationName: string | undefined,
	): MqttBrokerConfig | null {
		if (!config || typeof config !== 'object') return null;

		let brokerUrl = typeof config.brokerUrl === 'string'
			? config.brokerUrl
			: typeof config.url === 'string'
				? config.url
				: '';

		if (!brokerUrl && typeof config.host === 'string' && config.host) {
			const port = typeof config.port === 'number' ? config.port : 1883;
			brokerUrl = `mqtt://${config.host}:${port}`;
		}

		if (!brokerUrl) return null;
		if (!brokerUrl.includes('://')) brokerUrl = `mqtt://${brokerUrl}`;

		const parsed = new URL(brokerUrl);
		const protocol = parsed.protocol.replace(':', '').toLowerCase();
		const defaultPort = protocol === 'mqtts' ? 8883 : protocol === 'mqtt' ? 1883 : protocol === 'wss' ? 443 : 80;

		const sanitize = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
		const namePart = destinationName?.trim() ? sanitize(destinationName) : '';
		const generatedClientId = `iotistica-${namePart || 'mqtt'}-${destinationId}`;

		const topicTemplate = typeof config.topicTemplate === 'string' && config.topicTemplate.trim().length > 0
			? config.topicTemplate
			: typeof config.publishTopicTemplate === 'string' && (config.publishTopicTemplate as string).trim().length > 0
				? config.publishTopicTemplate as string
				: '{topic}';

		return {
			destinationId,
			destinationName: destinationName ?? `mqtt-${destinationId}`,
			host: parsed.hostname,
			port: parsed.port ? Number(parsed.port) : defaultPort,
			protocol,
			path: typeof config.path === 'string'
				? config.path
				: parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : undefined,
			clientId: typeof config.clientId === 'string' && (config.clientId as string).trim().length > 0
				? config.clientId as string
				: generatedClientId,
			username: typeof config.username === 'string' ? config.username : parsed.username || undefined,
			password: typeof config.password === 'string' ? config.password : parsed.password || undefined,
			topicTemplate,
			ca: typeof config.ca === 'string' ? config.ca : undefined,
			cert: typeof config.cert === 'string' ? config.cert : undefined,
			key: typeof config.key === 'string' ? config.key : undefined,
			rejectUnauthorized: typeof config.rejectUnauthorized === 'boolean' ? config.rejectUnauthorized : undefined,
		};
	}

	private isValidProtocol(value: string): boolean {
		const validProtocols = ['modbus', 'opcua', 'bacnet', 'mqtt', 'system'];
		return validProtocols.includes(value.toLowerCase());
	}

	private attachDeviceEventHandlers(device: PublishManager, deviceName: string): void {
		device.on('connected', () => {
			this.logger.debug('Source connected', { source: deviceName });
		});

		device.on('disconnected', () => {
			this.logger.debug('Source disconnected', { source: deviceName });
		});

		device.on('error', (error: Error) => {
			const isNotReady = (error as NodeJS.ErrnoException).code === 'ENOENT';
			if (!isNotReady) {
				this.logger.error('Source error', error, { source: deviceName });
			}
		});
	}

	private async startDeviceManager(device: PublishManager, config: DeviceConfig): Promise<void> {
		try {
			this.logger.debug('Starting source', { source: config.name });
			await device.start();
			this.logger.debug('Source started', { source: config.name });
		} catch (error) {
			this.logger.error('Source start failed', error, { source: config.name, address: config.addr });
			throw error;
		}
	}

	/**
   * Get Device by name
   */
	public getDevice(name: string): PublishManager | undefined {
		const deviceConfig = this.config as DevicePublishConfig;
		const index = deviceConfig.endpoints.findIndex((s: DeviceConfig) => s.name === name);
		return index >= 0 ? this.devices[index] : undefined;
	}

	/**
   * Get all devices with their configuration
   */
	public getDevices(): Array<{ name: string; enabled: boolean; addr: string; publishInterval: number }> {
		const deviceConfig = this.config as DevicePublishConfig;
		return deviceConfig.endpoints.map((config: DeviceConfig, index: number) => {
			return {
				name: config.name || `device-${index + 1}`,
				enabled: config.enabled !== false,
				addr: config.addr,
				publishInterval: config.publishInterval || 30000
			};
		});
	}

	/**
   * Enable a Device by name
   */
	public async enableDevice(deviceName: string): Promise<void> {
		const publishConfig = this.config as DevicePublishConfig;
		const index = publishConfig.endpoints.findIndex((s: DeviceConfig) => s.name === deviceName);
		if (index < 0) {
			throw new Error(`Device not found: ${deviceName}`);
		}

		const deviceConfig = publishConfig.endpoints[index];
		const device = this.devices[index];

		if (deviceConfig.enabled === false) {
			deviceConfig.enabled = true;
      
			if (device && this.isRunning) {
				await device.start();
			}
      
			this.logger.debug('Source enabled', { source: deviceName });
		}
	}

	/**
   * Disable a Device by name
   */
	public async disableDevice(deviceName: string): Promise<void> {
		const publishConfig = this.config as DevicePublishConfig;
		const index = publishConfig.endpoints.findIndex((s: DeviceConfig) => s.name === deviceName);
		if (index < 0) {
			throw new Error(`Device not found: ${deviceName}`);
		}

		const deviceConfig = publishConfig.endpoints[index];
		const device = this.devices[index];

		if (deviceConfig.enabled !== false) {
			deviceConfig.enabled = false;
      
			if (device && this.isRunning) {
				await device.stop();
			}
      
			this.logger.debug('Source disabled', { source: deviceName });
		}
	}

	/**
   * Update publish interval for a device
   */
	public async updateInterval(deviceName: string, intervalMs: number): Promise<void> {
		const publishConfig = this.config as DevicePublishConfig;
		const index = publishConfig.endpoints.findIndex((s: DeviceConfig) => s.name === deviceName);
		if (index < 0) {
			throw new Error(`Device not found: ${deviceName}`);
		}

		const deviceConfig = publishConfig.endpoints[index];
		const device = this.devices[index];

		if (intervalMs < 1000) {
			throw new Error(`Invalid interval for ${deviceName}: minimum 1000ms`);
		}

		deviceConfig.publishInterval = intervalMs;
    
		// Update the device's interval if it's running
		if (device && this.isRunning && deviceConfig.enabled !== false) {
			device.updateInterval(intervalMs);
		}
    
		this.logger.debug('Source interval updated', { source: deviceName, intervalMs });
	}

	/**
	 * Reload publish bindings across all active device managers.
	 * Called after destinations or subscriptions are created/updated/deleted via admin UI.
	 */
	public async reloadAllBindings(): Promise<void> {
		await Promise.all(this.devices.map((device) => device.reloadBindings()));
		this.logger.info('Reloaded publish bindings for all endpoints', { deviceCount: this.devices.length });
	}

	/**
	 * Resets every endpoint's in-memory schema-drift state. Paired with
	 * SchemaDriftModel.clearAllBaselines() (the persisted-row deletion) by
	 * the DELETE /v1/schema-drift/baselines route — call both together, since
	 * clearing only the DB row without this lets a still-populated detector
	 * silently re-persist its old state on its next observe() call.
	 */
	public getDestinationHealthMap(): Map<number, boolean> {
		const merged = new Map<number, boolean>();
		for (const device of this.devices) {
			for (const [id, connected] of device.getDestinationHealthMap()) {
				merged.set(id, connected);
			}
		}
		return merged;
	}

	public clearSchemaDriftBaselines(): void {
		for (const device of this.devices) {
			device.clearSchemaDriftBaseline();
		}
		this.logger.info('Cleared in-memory schema-drift state for all endpoints', { deviceCount: this.devices.length });
	}

	/**
	 * Applies a new drift_options config to the live PublishManager for one
	 * protocol pipe, without requiring an agent restart. PublishManager
	 * exposes no public .protocol getter, so — same as enableDevice/
	 * disableDevice/updateInterval above — this matches a protocol string
	 * against the parallel DeviceConfig array (which does carry .protocol,
	 * populated 1:1 from endpoint_outputs rows) to find the right index into
	 * this.devices.
	 */
	public async reconfigureSchemaDrift(protocol: string, driftOptions: DriftOptions | undefined): Promise<void> {
		const publishConfig = this.config as DevicePublishConfig;
		const index = publishConfig.endpoints.findIndex((e: DeviceConfig) => e.protocol === protocol);
		if (index < 0) return;
		await this.devices[index]?.reconfigureSchemaDrift(driftOptions);
	}

	public reloadDriftRules(): void {
		for (const device of this.devices) {
			device?.reloadDriftRules();
		}
	}

	/**
   * Check if MQTT is connected
   */
	public isMqttConnected(): boolean {
		return this.mqttConnection?.isConnected() ?? false;
	}



	/**
   * Validate individual Device configuration
   */
	protected validateDeviceConfig(config: DeviceConfig): void {
		// Check required fields
		if (!config.addr) {
			throw new Error(`Device '${config.name}': 'addr' is required`);
		}

		if (!config.eomDelimiter) {
			throw new Error(`Device '${config.name}': 'eomDelimiter' is required`);
		}

		if (!config.mqttTopic) {
			throw new Error(`Device '${config.name}': 'mqttTopic' is required`);
		}

		// Validate buffer capacity
		if (config.bufferCapacity && config.bufferCapacity < 1024) {
			throw new Error(`Device '${config.name}': 'bufferCapacity' must be at least 1024 bytes`);
		}

		// Validate regex
		try {
			new RegExp(config.eomDelimiter);
		} catch (_error) {
			throw new Error(`Device '${config.name}': Invalid 'eomDelimiter' regex: ${config.eomDelimiter}`);
		}

		this.logger.debug('Source config validated', { source: config.name });
	}
}
