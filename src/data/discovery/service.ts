/** Discovery orchestration service for protocol plugins and persistence. */
import crypto from 'crypto';
import { EventEmitter } from 'events';
import type { AgentLogger } from '../../logging/agent-logger';
import { LogComponents } from '../../logging/types';
import { EndpointModel } from '../../db/models/endpoint.model';
import { MetadataModel } from '../../db/models';
import type { IDiscovery, DiscoveredDevice } from '../../plugins/types';
import { ModbusDiscovery } from '../../plugins/modbus/discovery';
import { OPCUADiscovery, type OPCUABrowseRequest, type OPCUABrowseTreeNode } from '../../plugins/opcua/discovery';
import { MqttDiscovery } from '../../plugins/mqtt/discovery';
import { BACnetDiscovery } from '../../plugins/bacnet/discovery';
import type { ConfigManager } from '../../core/config.js';
import { DiscoveryOptionsBuilder } from './options.js';
import { DiscoveryStore } from './db.js';
import type { DiscoverySnapshot } from './device-candidates.js';

export type DiscoveryTrigger = 'first_boot' | 'manual' | 'scheduled' | 'config-change';
export type DiscoveryProtocol = 'modbus' | 'opcua' | 'can' | 'snmp' | 'mqtt' | 'bacnet';

export interface DiscoveryOptions {
  trigger: DiscoveryTrigger;
	validate?: boolean;
	forceRun?: boolean;
	protocols?: Array<DiscoveryProtocol>;
	failOnError?: boolean;
	skipDbWrites?: boolean;
	// Per-protocol option overrides — merged on top of ConfigManager defaults.
	// Key is protocol name, value is the plugin-specific options object.
	// When present for a protocol, the scan runs even if that protocol is globally disabled.
	optionOverrides?: Record<string, Record<string, any>>;
	// When true, endpoints of the scanned protocol(s) that existed before this run
	// but weren't matched by any discovered device get disabled (soft, reversible —
	// re-running discovery re-enables them if they reappear). Opt-in and explicit:
	// discovery never prunes on its own.
	prune?: boolean;
	// Preview what `prune` would disable without writing anything — independent of
	// skipDbWrites, which has an unrelated meaning (skip creating new endpoints).
	pruneDryRun?: boolean;
	// Default `enabled` state for newly-created endpoints (a discovery rule's
	// "auto-enable found endpoints" setting) — independent of skipDbWrites, which
	// controls whether new endpoints get created at all, not what state they start in.
	autoEnableNew?: boolean;
	onProgress?: (progress: { found: number; phase: string; target?: string }) => void;
	signal?: AbortSignal;
}

export type { DiscoveredDevice } from '../../plugins/types';

export interface DiscoveryMetadata {
  lastDiscoveryAt?: Date;
  discoveryCount: number;
  lastTrigger?: DiscoveryTrigger;
}

export class DiscoveryService extends EventEmitter {
	private logger?: AgentLogger;
	private configManager?: ConfigManager;
	private metadata: DiscoveryMetadata;
	private readonly MIN_DISCOVERY_INTERVAL_MS = 60 * 60 * 1000;
	private plugins: Map<string, IDiscovery>;
	private optionsBuilder: DiscoveryOptionsBuilder;
	private store: DiscoveryStore;

	private discoveredDevicesCache: Map<string, DiscoveredDevice> = new Map();

	private discoveryRunning: boolean = false;

	public isDiscoveryRunning(): boolean {
		return this.discoveryRunning;
	}

	constructor(logger?: AgentLogger, configManager?: ConfigManager) {
		super();
		this.logger = logger;
		this.configManager = configManager;
		this.metadata = { discoveryCount: 0 };
		this.plugins = this.initializePlugins();
		this.optionsBuilder = new DiscoveryOptionsBuilder(configManager, logger);
		this.store = new DiscoveryStore(logger, configManager, this.emit.bind(this));
	}

	public releasePluginClient(protocol: string): void {
		const plugin = this.plugins.get(protocol) as any;
		if (plugin && typeof plugin.close === 'function') {
			plugin.close();
		}
	}

	private initializePlugins(): Map<string, IDiscovery> {
		const plugins = new Map<string, IDiscovery>();
    
		plugins.set('modbus', new ModbusDiscovery(this.logger, this.configManager));
		plugins.set('opcua', new OPCUADiscovery(this.logger, this.configManager));
		plugins.set('mqtt', new MqttDiscovery(this.logger));
		plugins.set('bacnet', new BACnetDiscovery(this.logger));
    
		return plugins;
	}

	async browseOPCUAAddressSpace(request: OPCUABrowseRequest): Promise<OPCUABrowseTreeNode[]> {
		const plugin = this.plugins.get('opcua');
		if (!plugin) {
			throw new Error('OPC-UA discovery plugin not initialized');
		}

		if (!(plugin instanceof OPCUADiscovery)) {
			throw new Error('OPC-UA discovery plugin type mismatch');
		}

		if (!(await plugin.isAvailable())) {
			throw new Error('OPC-UA discovery plugin is not available on this platform');
		}

		return plugin.browseAddressSpace(request);
	}

	async snapshotOPCUAAddressSpace(request: OPCUABrowseRequest, identifierPath?: string): Promise<DiscoverySnapshot> {
		const plugin = this.plugins.get('opcua');
		if (!(plugin instanceof OPCUADiscovery)) throw new Error('OPC-UA discovery plugin is not initialized');
		if (!(await plugin.isAvailable())) throw new Error('OPC-UA discovery plugin is not available on this platform');
		return plugin.snapshotAddressSpace(request, identifierPath);
	}

	public cleanup(): void {
		this.removeAllListeners();
	}

	public getDiscoveredDevice(endpointUrl: string): DiscoveredDevice | undefined {
		const device = this.discoveredDevicesCache.get(endpointUrl);
		if (device) {
			this.logger?.debugSync('Retrieved discovered device from cache', {
				component: LogComponents.discovery,
				endpointUrl,
				dataPointsCount: device.dataPoints?.length || 0,
				cacheSize: this.discoveredDevicesCache.size
			});
		}
		return device;
	}

	async runDiscovery(options: DiscoveryOptions): Promise<DiscoveredDevice[]> {
		const {
			trigger: _trigger,
			validate: _validate = false,
			forceRun: _forceRun = false,
			protocols: _protocols,
		} = options;
		const traceId = crypto.randomUUID();

		this.discoveryRunning = true;
		try {
			return await this._runDiscovery(options, traceId);
		} finally {
			this.discoveryRunning = false;
		}
	}

	private async _runDiscovery(options: DiscoveryOptions, traceId: string): Promise<DiscoveredDevice[]> {
		const { trigger, validate = false, forceRun = false, protocols } = options;

		const selectedProtocols = protocols || Array.from(this.plugins.keys());
		const effectiveValidate = validate;

		if (!forceRun && !this.shouldRunDiscovery(trigger)) {
			this.logger?.debugSync('Discovery skipped due to rate limiting', {
				component: LogComponents.discovery,
				traceId,
				trigger,
				lastDiscoveryAt: this.metadata.lastDiscoveryAt
			});
			return [];
		}

		if (trigger === 'first_boot') {
			this.logger?.infoSync('Running device discovery scan with full validation', {
				component: LogComponents.discovery,
				traceId,
				validate: effectiveValidate,
				protocols: protocols || 'all'
			});
		} else {
			this.logger?.debugSync('Starting discovery', {
				component: LogComponents.discovery,
				traceId,
				trigger,
				validate: effectiveValidate,
				forceRun,
				protocols: protocols || 'all'
			});
		}

		const startTime = Date.now();

		const allDiscovered: DiscoveredDevice[] = [];
		// Pruning operates on all endpoints of a protocol, not just the scan targets.
		const pruneEligibleProtocols = new Set<string>();
		const pruneIneligibleProtocols = new Set<string>();

		for (const protocol of selectedProtocols) {
			const plugin = this.plugins.get(protocol);
			if (!plugin) {
				pruneEligibleProtocols.delete(protocol);
				pruneIneligibleProtocols.add(protocol);
				this.logger?.warnSync(`Unknown protocol: ${protocol}`, {
					component: LogComponents.discovery,
					traceId
				});
				continue;
			}

			if (!(await plugin.isAvailable())) {
				pruneEligibleProtocols.delete(protocol);
				pruneIneligibleProtocols.add(protocol);
				this.logger?.debugSync(`Plugin '${protocol}' not available on this platform`, {
					component: LogComponents.discovery,
					traceId
				});
				continue;
			}

			try {

				const baseOptions = this.optionsBuilder.build(protocol);
				const override = options.optionOverrides?.[protocol];
				// When a rule provides explicit overrides, run even if global config is absent/disabled.
				const pluginOptions = override !== undefined
					? { ...(baseOptions ?? {}), ...override }
					: baseOptions;

				if (protocol === 'mqtt') {
					this.logger?.infoSync('MQTT discovery option merge', {
						component: LogComponents.discovery,
						traceId,
						hasBaseOptions: baseOptions !== undefined,
						baseTopics: baseOptions?.topics,
						hasOverride: override !== undefined,
						overrideKeys: override ? Object.keys(override) : [],
						overrideTopics: override?.topics,
						mergedTopics: pluginOptions?.topics,
						mergedPluginOptions: pluginOptions ? Object.keys(pluginOptions) : undefined,
					});
				}

				if (pluginOptions === undefined) {
					pruneEligibleProtocols.delete(protocol);
					pruneIneligibleProtocols.add(protocol);
					this.logger?.debugSync(`No configuration for ${protocol}, skipping discovery`, {
						component: LogComponents.discovery,
						protocol,
						traceId
					});
					continue;
				}

				if (options.onProgress && pluginOptions) {
					pluginOptions.onProgress = options.onProgress;
				}
				if (options.signal && pluginOptions) {
					pluginOptions.signal = options.signal;
				}
				if (pluginOptions && !options.skipDbWrites) {
					let batchEndpointUuid: string | undefined;
					let highWaterMark = 0;
					pluginOptions.onBatch = async (device: DiscoveredDevice) => {
						const batchCount = device.dataPoints?.length ?? 0;
						if (batchCount <= highWaterMark) return;
						try {
							const result = await this.store.appendDataPoints(
								device, traceId, batchEndpointUuid, options.autoEnableNew,
							);
							if (!result) return;
							if (!batchEndpointUuid && result.existingPointCount > 0) {
								highWaterMark = result.existingPointCount;
								batchEndpointUuid = result.uuid;
								if (batchCount <= highWaterMark) return;
								await this.store.appendDataPoints(device, traceId, batchEndpointUuid);
							} else {
								batchEndpointUuid = result.uuid;
							}
							highWaterMark = batchCount;
							this.emit('batch-points-updated', {
								protocol: device.protocol,
								endpointUuid: batchEndpointUuid,
								dataPointCount: batchCount,
							});
						} catch (err) {
							this.logger?.warnSync('Incremental batch save failed', {
								component: LogComponents.discovery,
								traceId,
								error: err instanceof Error ? err.message : String(err),
							});
						}
					};
				}
				const discovered = await plugin.discover(pluginOptions);
				const status = discovered.scanStatus;
				if (status?.successful === true && status.complete === true && status.authoritative === true &&
					!pruneIneligibleProtocols.has(protocol)) {
					pruneEligibleProtocols.add(protocol);
				} else {
					pruneEligibleProtocols.delete(protocol);
					pruneIneligibleProtocols.add(protocol);
					if (options.prune) {
						this.logger?.warnSync(`Discovery for ${protocol} is not verified as authoritative; excluding it from pruning`, {
							component: LogComponents.discovery, traceId, protocol, scanStatus: status,
						});
					}
				}

				allDiscovered.push(...discovered);

				if (discovered.length > 0) {
					this.logger?.infoSync(`${protocol.toUpperCase()} found ${discovered.length} device(s)`, {
						component: LogComponents.discovery,
						protocol,
						traceId
					});
				}

				if (effectiveValidate && discovered.length > 0) {
					this.logger?.debugSync(`Validating ${discovered.length} ${protocol} devices`, {
						component: LogComponents.discovery,
						traceId,
						protocol,
						phase: 'validation'
					});

					for (const device of discovered) {
						try {
							const validationData = await plugin.validate(device);
							if (validationData) {
								device.validated = true;
								device.validationData = validationData;
								device.confidence = 'high';

								if (validationData.manufacturer || validationData.modelNumber) {
									if (protocol === 'bacnet') {
										// BACnet discover() already named the device from its BACnet objectName —
										// don't clobber with manufacturer+modelNumber (which gives generic names
										// like "iotistica_bacnet_simulator_1001" for all devices).
									} else {
										const baseName = `${validationData.manufacturer || protocol}_${validationData.modelNumber || device.name}`
											.toLowerCase()
											.replace(/\s+/g, '_');
										device.name = baseName;
									}
								}

								if (validationData.dataPointValidation) {
									const pv = validationData.dataPointValidation;
                  
									if (pv.result === 'config_mismatch') {
										this.logger?.warnSync(`⚠️  Data point config mismatch detected for ${device.name}`, {
											component: LogComponents.discovery,
											traceId,
											slaveId: device.metadata?.slaveId,
											result: pv.result,
											responseConfidence: pv.responseConfidence.toFixed(2),
											dataConfidence: pv.dataConfidence.toFixed(2),
											readableCount: pv.readableCount,
											errorCount: pv.errorCount,
											details: pv.details,
											guidance: pv.guidance || 'Check profile configuration in dashboard',
											meiVendor: pv.meiVendor,
											meiModel: pv.meiModel
										});
									}

									try {
										await EndpointModel.update(device.name, {
											metadata: {
												...device.metadata,
												dataPointValidation: pv,
												validated: true,
												confidence: device.confidence
											}
										});
									} catch (updateError) {
										this.logger?.warnSync(`Failed to update validation results for ${device.name}`, {
											component: LogComponents.discovery,
											error: (updateError as Error).message
										});
									}
								}
							}

						} catch (error) {
							pruneEligibleProtocols.delete(protocol);
							pruneIneligibleProtocols.add(protocol);
							this.logger?.warnSync(`Validation failed for ${device.name}`, {
								component: LogComponents.discovery,
								traceId,
								error: (error as Error).message
							});
						}
					}
				}
				// A known incomplete point result cannot authorize protocol-wide pruning,
				// even when a plugin reports contradictory protocol-level status.
				if (discovered.some(device => device.dataPointsComplete === false)) {
					pruneEligibleProtocols.delete(protocol);
					pruneIneligibleProtocols.add(protocol);
					if (options.prune) {
						this.logger?.warnSync(`Discovery for ${protocol} contains incomplete point results; excluding it from pruning`, {
							component: LogComponents.discovery, traceId, protocol,
						});
					}
				}
			} catch (error) {
				pruneEligibleProtocols.delete(protocol);
				pruneIneligibleProtocols.add(protocol);
				this.logger?.errorSync(
					`Discovery failed for protocol ${protocol}`,
          error as Error,
          { component: LogComponents.discovery, traceId }
				);
				if (options.failOnError) {
					throw error;
				}
			}
		}

		const duration = Date.now() - startTime;

		this.logger?.infoSync(`Discovery complete: ${allDiscovered.length} devices found in ${duration}ms`, {
			component: LogComponents.discovery,
			traceId,
			validated: effectiveValidate,
			protocols: selectedProtocols
		});

		// Skip store.save() when paused — incremental batch saves have already
		// persisted partial data to the endpoint (disabled). Enabling it and
		// firing adapter events would be premature with an incomplete browse.
		if (options.signal?.aborted) {
			return allDiscovered;
		}

		const saveResults = await this.store.save(
			allDiscovered,
			traceId,
			options.skipDbWrites || false,
			options.prune
				? { protocols: Array.from(pruneEligibleProtocols), dryRun: options.pruneDryRun ?? false }
				: undefined,
			options.autoEnableNew ?? false
		);

		for (const device of allDiscovered) {
			const endpointUrl = device.connection?.endpointUrl || device.metadata?.endpointUrl;
			if (endpointUrl) {
				this.discoveredDevicesCache.set(endpointUrl, device);
			}
		}

		if (options.skipDbWrites) {
			this.logger?.debugSync('Discovery in update-only mode (reconcile creates records)', {
				component: LogComponents.discovery,
				traceId,
				devicesValidated: allDiscovered.length,
				updatedCount: saveResults.saved,
				skippedCount: saveResults.skipped,
				protocols: selectedProtocols,
				cachedDevices: this.discoveredDevicesCache.size
			});
		}

		this.updateMetadata(trigger);

		this.emit('discovery-complete', {
			trigger,
			validate: effectiveValidate,
			deviceCount: allDiscovered.length,
			savedCount: saveResults.saved,
			skippedCount: saveResults.skipped,
			prunedCount: saveResults.pruned,
			prunedDevices: saveResults.prunedDevices,
			pruneDryRun: options.prune ? (options.pruneDryRun ?? false) : undefined,
			traceId
		});

		return allDiscovered;
	}

	private shouldRunDiscovery(trigger: DiscoveryTrigger): boolean {

		if (trigger === 'first_boot' || trigger === 'manual' || trigger === 'scheduled') {
			return true;
		}

		if (!this.metadata.lastDiscoveryAt) {
			return true;
		}

		const timeSinceLastDiscovery = Date.now() - this.metadata.lastDiscoveryAt.getTime();
		return timeSinceLastDiscovery >= this.MIN_DISCOVERY_INTERVAL_MS;
	}

	async init(): Promise<void> {
		try {
			const data = await MetadataModel.getByPrefix('discovery.');
      
			this.metadata = {
				lastDiscoveryAt: data['discovery.lastDiscoveryAt'] ? new Date(data['discovery.lastDiscoveryAt']) : undefined,
				discoveryCount: data['discovery.discoveryCount'] ? parseInt(data['discovery.discoveryCount'], 10) : 0,
				lastTrigger: data['discovery.lastTrigger'] as DiscoveryTrigger | undefined
			};

		} catch (error) {
			this.logger?.warnSync('Failed to load discovery metadata, using defaults', {
				component: LogComponents.discovery,
				error: (error as Error).message
			});
		}
	}

	private async updateMetadata(trigger: DiscoveryTrigger): Promise<void> {
		const now = new Date();

		this.metadata.lastDiscoveryAt = now;
		this.metadata.lastTrigger = trigger;
		this.metadata.discoveryCount++;

		try {
			await MetadataModel.set('discovery.lastDiscoveryAt', now.toISOString());
			await MetadataModel.set('discovery.lastTrigger', trigger);
			await MetadataModel.set('discovery.discoveryCount', this.metadata.discoveryCount.toString());
		} catch (error) {
			this.logger?.warnSync('Failed to persist discovery metadata', {
				component: LogComponents.discovery,
				error: (error as Error).message
			});
		}
	}

	getMetadata(): DiscoveryMetadata {
		return { ...this.metadata };
	}
}
