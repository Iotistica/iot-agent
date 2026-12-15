/**
 * Adapter Initializer
 *
 * Handles initialization and lifecycle management of protocol adapters
 * (Modbus, OPC-UA, MQTT, SNMP, CAN) and the event listeners that reload
 * them when discovery or reconciliation changes endpoint configuration.
 *
 * Extracted from features.ts to keep feature orchestration focused.
 */

import { LogComponents } from '../logging/types.js';
import { AdapterManager, type AdapterConfig } from '../plugins/index.js';
import type { FeatureContext } from './features.js';
import type { EndpointChange } from '../core/types.js';
import { suppressLeakDetection, resumeLeakDetection } from '../system/memory.js';
import { wireAdapterAlerts } from '../alerts/sources/adapter.js';

export interface AdapterFeatures {
	devices?: AdapterManager;
}

/**
 * AdapterInitializer
 *
 * Responsibilities:
 * - Create and start AdapterManager based on database-enabled endpoints
 * - Wire the rediscovery-needed listener (OPC-UA stale-node detection)
 * - Set up endpoint auto-reload listeners (pre-discovery, endpoint-enabled,
 *   discovery-complete, reconciliation-complete)
 */
export class AdapterInitializer {
	private features: AdapterFeatures = {};
	// Serializes all adapter reload operations so concurrent reconciliation-complete
	// events cannot create multiple DevicePublish instances simultaneously.
	private reloadQueue: Promise<void> = Promise.resolve();
	private scheduleReload(label: string, fn: () => Promise<void>): void {
		this.reloadQueue = this.reloadQueue.then(() => fn()).catch((err) => {
			this.context.logger?.errorSync(`Adapter reload failed (${label})`, err as Error, {
				component: LogComponents.agent,
			});
		});
	}

	constructor(
    private context: FeatureContext,
    private onAdaptersReady: () => Promise<void>,  // called after (re)init to start DevicePublish
    private onAdaptersStopping: () => Promise<void>,  // called before stop to tear down DevicePublish
    private getCloudSync: () => any
	) {}

	getFeatures(): AdapterFeatures {
		return this.features;
	}

	// ============================================================================
	// PUBLIC INIT / RELOAD
	// ============================================================================

	async initProtocolAdapters(): Promise<void> {
		const { logger, deviceInfo } = this.context;

		try {
			const devicesConfig: AdapterConfig & Record<string, any> = {
				modbus: { enabled: false },
				opcua:  { enabled: false },
				snmp:   { enabled: false },
				can:    { enabled: false },
				mqtt:   { enabled: false }
			};

			const { EndpointModel } = await import('../db/models/endpoint.model.js');
			const enabledProtocols: string[] = [];

			for (const protocol of ['modbus', 'opcua', 'snmp', 'can', 'mqtt', 'bacnet']) {
				const devices = await EndpointModel.getEnabled(protocol);
				const validDevices = devices.filter((d: any) => !!d.uuid);

				if (validDevices.length > 0) {
					enabledProtocols.push(protocol);
					devicesConfig[protocol] = { enabled: true };
				} else if (devices.length > 0) {
					logger.warnSync('Ignoring enabled endpoints without UUID for protocol startup', {
						component: LogComponents.agent,
						protocol,
						invalidCount: devices.length
					});
				}
			}

			// MQTT adapter starts whenever MQTT_BROKER_URL is set, even with zero DB endpoints.
			if (!enabledProtocols.includes('mqtt') && process.env.MQTT_BROKER_URL) {
				enabledProtocols.push('mqtt');
				devicesConfig.mqtt = { enabled: true };
				logger.infoSync('Enabling MQTT adapter via MQTT_BROKER_URL (no DB endpoints required)', {
					component: LogComponents.agent,
					brokerUrl: process.env.MQTT_BROKER_URL
				});
			}

			// Always create AdapterManager so health reporting works before any endpoints are enabled.
			this.features.devices = new AdapterManager(devicesConfig, logger, deviceInfo.uuid);

			if (enabledProtocols.length === 0) {
				logger.debugSync('No protocols enabled initially, AdapterManager created but not started', {
					component: LogComponents.agent,
					note: 'Will be started when endpoints are enabled via discovery or config'
				});
			} else {
				await this.features.devices.start();
			}

			const { setAdapterManager } = await import('../api/actions.js');
			setAdapterManager(this.features.devices);

			if (this.context.eventBus) {
				wireAdapterAlerts(this.features.devices, this.context.eventBus as any);
			}

			this._resolveConfiguredPointIdentities().catch((err) => {
				logger.warnSync('Configured-point identity resolution failed (non-fatal)', {
					component: LogComponents.agent,
					error: (err as Error)?.message,
				});
			});

			this._wireRediscoveryListener();

		} catch (error) {
			logger.errorSync('Failed to initialize Protocol Adapters', error as Error, {
				component: LogComponents.agent,
				note: 'Continuing without Protocol Adapters'
			});
			this.features.devices = undefined;
		}
	}

	setupEndpointAutoReloadListener(): void {
		const { logger } = this.context;

		if (!this.context.discoveryService) {
			logger.debugSync('Discovery service not available, skipping endpoint auto-reload setup', {
				component: LogComponents.agent
			});
			return;
		}

		this.context.discoveryService.on('pre-discovery', (data: any) => {
			suppressLeakDetection(`discovery (trigger: ${data.trigger})`);
		});

		this.context.discoveryService.on('discovery-complete', (data: any) => {
			resumeLeakDetection();

			if (data.savedCount > 0) {
				logger.infoSync('Reloading protocol adapters and Device Publish after endpoint changes', {
					component: LogComponents.agent,
					trigger: data.trigger,
					savedCount: data.savedCount,
					skippedCount: data.skippedCount,
				});
				this.scheduleReload('discovery-complete', () => this._fullReload());
			}
		});

		let batchReloadInProgress = false;
		const BATCH_RELOAD_COOLDOWN_MS = 30_000;
		this.context.discoveryService.on('batch-points-updated', (data: { protocol: string; dataPointCount: number }) => {
			if (batchReloadInProgress) return;
			batchReloadInProgress = true;

			this.scheduleReload('batch-points-updated', async () => {
				try {
					if (!this.features.devices) return;
					await this.features.devices.reloadAdapterGroup(data.protocol);
					await this.onAdaptersStopping();
					await this.onAdaptersReady();
					this._updateCloudSync();
					logger.infoSync('Protocol adapter reloaded with new discovery batch points', {
						component: LogComponents.agent,
						protocol: data.protocol,
						dataPointCount: data.dataPointCount,
					});
				} finally {
					setTimeout(() => { batchReloadInProgress = false; }, BATCH_RELOAD_COOLDOWN_MS);
				}
			});
		});

		logger.infoSync('Endpoint auto-reload watcher initialized', {
			component: LogComponents.agent,
			note: 'Device Publish will reload automatically when discovery finds new enabled endpoints'
		});

		if (this.context.stateReconciler) {
			this.context.stateReconciler.on('reconciliation-complete', (hasEndpointChanges: boolean, changedProtocols: string[] = [], changedEndpoints: EndpointChange[] = []) => {
				if (!hasEndpointChanges) {
					logger.debugSync('Skipping adapter reload on reconciliation-complete — no endpoint changes', {
						component: LogComponents.agent
					});
					return;
				}

				if (this.context.discoveryService?.isDiscoveryRunning()) {
					logger.infoSync('Skipping adapter reload on reconciliation-complete — discovery in progress; will reload on discovery-complete', {
						component: LogComponents.agent
					});
					return;
				}

				// Queue the reload so rapid back-to-back reconciliation events (e.g. user adds
				// multiple endpoints in quick succession) execute one at a time.  Without this,
				// concurrent async handlers each call onAdaptersReady() concurrently and create
				// duplicate DevicePublish instances with the same MQTT clientId.
				this.scheduleReload('reconciliation-complete', async () => {
					// Per-endpoint path: reconnect only the specific endpoints that changed,
					// leaving other endpoints of the same protocol connected and publishing.
					if (changedEndpoints.length > 0 && this.features.devices) {
						const _hasAdded = changedEndpoints.some(ep => ep.action === 'added');
						logger.infoSync('Reloading specific endpoints after reconciliation', {
							component: LogComponents.agent,
							trigger: 'reconciliation-complete',
							endpoints: changedEndpoints.map(ep => `${ep.action}:${ep.name}`),
						});

						for (const ep of changedEndpoints) {
							if (ep.action === 'removed') {
								await this.features.devices.removeEndpointLive(ep.protocol, ep.name);
							} else if (ep.action === 'modified') {
								await this.features.devices.removeEndpointLive(ep.protocol, ep.name);
								await this.features.devices.addEndpointLive(ep.protocol, ep.name);
							} else if (ep.action === 'added') {
								await this.features.devices.addEndpointLive(ep.protocol, ep.name);
							}
						}

						await this.onAdaptersStopping();
						await this.onAdaptersReady();
						this._updateCloudSync();

						logger.infoSync('Endpoint(s) reloaded after reconciliation (per-endpoint)', {
							component: LogComponents.agent,
							endpoints: changedEndpoints.map(ep => ep.name),
						});
						return;
					}

					// Protocol-scoped path: per-endpoint info not available but protocols known
					if (changedProtocols.length > 0 && this.features.devices) {
						logger.infoSync('Reloading changed protocol adapter(s) after reconciliation', {
							component: LogComponents.agent,
							trigger: 'reconciliation-complete',
							changedProtocols
						});

						for (const protocol of changedProtocols) {
							await this.features.devices.reloadAdapterGroup(protocol);
						}
						await this.onAdaptersStopping();
						await this.onAdaptersReady();
						this._updateCloudSync();

						logger.infoSync('Protocol adapter(s) reloaded after reconciliation (scoped)', {
							component: LogComponents.agent,
							changedProtocols
						});
						return;
					}

					// Fallback: no AdapterManager yet, or reconciliation didn't report which
					// protocol(s) changed — full reinit (previous, broader-but-safe behavior).
					logger.infoSync('Reloading protocol adapters after reconciliation complete', {
						component: LogComponents.agent,
						trigger: 'reconciliation-complete',
						reason: changedProtocols.length === 0 ? 'no changedProtocols reported' : 'no AdapterManager running yet'
					});

					await this._fullReload();

					logger.infoSync('Protocol adapters reloaded after reconciliation', {
						component: LogComponents.agent
					});
				});
			});

			logger.infoSync('Reconciliation reload watcher initialized', {
				component: LogComponents.agent,
				note: 'Protocol adapters reload after reconciliation completes (not during discovery)'
			});
		}
	}

	// ============================================================================
	// PRIVATE HELPERS
	// ============================================================================

	/** Wire the rediscovery-needed listener on the current AdapterManager instance. */
	private _wireRediscoveryListener(): void {
		const { logger } = this.context;
		if (!this.context.discoveryService || !this.features.devices) return;

		this.features.devices.on('rediscovery-needed', async (data: { deviceName: string; protocol?: string; endpointUrl?: string; connection?: Record<string, any> }) => {
			const protocol = data.protocol;
			if (!protocol) {
				logger.warnSync('rediscovery-needed event missing protocol, ignoring', {
					component: LogComponents.agent,
					deviceName: data.deviceName,
				});
				return;
			}

			logger.warnSync(`${protocol.toUpperCase()} adapter detected a device that no longer matches reality - triggering rediscovery`, {
				component: LogComponents.agent,
				deviceName: data.deviceName,
				protocol,
				endpointUrl: data.endpointUrl,
				note: 'Server/device config may have changed; will re-browse after brief stabilization delay'
			});
			try {
				await new Promise<void>(resolve => setTimeout(resolve, 3000));
				await this.context.discoveryService!.runDiscovery({
					trigger: 'manual',
					protocols: [protocol],
					validate: true,
					forceRun: true,
					// OPC-UA specifically needs to be pointed at the real device's endpoint:
					// getDiscoveryTargets('opcua') only returns endpoints with ZERO data points
					// (config.ts's hasNoDataPoints check), so a device with stale/invalid data
					// points — the one that just triggered this listener — is invisible to it.
					// Without this override, discover() falls through to its hardcoded
					// 'opc.tcp://localhost:4840' default instead of re-browsing the actual
					// device. Other protocols (BACnet's WhoIs broadcast, etc.) scan the whole
					// network from global config regardless of which device triggered this, so
					// they need no per-device targeting here.
					// Security fields come from the device's own already-working connection
					// (data.connection) — rediscovery must authenticate the same way the live
					// session already does, not fall back to NoSecurity/Anonymous.
					...(protocol === 'opcua' && data.endpointUrl
						? {
							optionOverrides: {
								opcua: {
									discoveryUrls: [data.endpointUrl],
									securityMode: data.connection?.securityMode,
									securityPolicy: data.connection?.securityPolicy,
									certificateTrustMode: data.connection?.certificateTrustMode,
									expectedServerThumbprint: data.connection?.expectedServerThumbprint,
									username: data.connection?.username,
									password: data.connection?.password,
									deviceIdentification: data.connection?.deviceIdentification,
									forceFullBrowse: true,
								},
							},
						}
						: {}),
				});
			} catch (error) {
				logger.errorSync(`Rediscovery triggered by ${protocol.toUpperCase()} adapter failed`, error as Error, {
					component: LogComponents.agent,
					deviceName: data.deviceName
				});
			}
		});
	}

	/** Stop adapters, reinit, restart DevicePublish, update CloudSync. */
	private async _fullReload(): Promise<void> {
		// Release the BACnet discovery plugin's socket so the adapter can bind
		// to the same port without conflict (both use port 47809 by default).
		this.context.discoveryService?.releasePluginClient('bacnet');

		if (this.features.devices) {
			await this.features.devices.stop();
			this.features.devices = undefined;
		}

		await this.onAdaptersStopping();
		await this.initProtocolAdapters();
		await this.onAdaptersReady();
		this._updateCloudSync();
	}

	/** Push the current AdapterManager reference into CloudSync. */
	private _updateCloudSync(): void {
		const cloudSync = this.getCloudSync();
		if (cloudSync && this.features.devices) {
			cloudSync.setDevices(this.features.devices);
		}
	}

	/** Resolve canonical addresses for all configured points, then create durable identities. */
	private async _resolveConfiguredPointIdentities(): Promise<void> {
		const { logger } = this.context;
		const { EndpointModel } = await import('../db/models/endpoint.model.js');
		const { resolveEndpoints, createIdentities } = await import('../points/configured-point-resolver.js');
		const { getDatabase } = await import('../db/sqlite.js');

		const protocols = ['mqtt', 'modbus', 'bacnet', 'opcua'] as const;
		const endpoints = (await Promise.all(protocols.map((p) => EndpointModel.getEnabled(p)))).flat()
			.filter((e) => !!e.uuid);

		if (endpoints.length === 0) return;

		const result = resolveEndpoints(endpoints);

		logger.infoSync('Configured-point identity resolution', {
			component: LogComponents.agent,
			endpoints: result.summary.endpoints,
			resolved: result.summary.resolved,
			unresolved: result.summary.unresolved,
			deferred: result.summary.deferred,
		});

		for (const ep of result.endpoints) {
			const unresolvedPoints = ep.points.filter((p) => p.result.status === 'unresolved');
			if (unresolvedPoints.length > 0) {
				logger.debugSync('Unresolved points in endpoint', {
					component: LogComponents.agent,
					endpoint: ep.endpointName,
					protocol: ep.protocol,
					unresolvedCount: unresolvedPoints.length,
					reasons: [...new Set(unresolvedPoints.map((p) =>
						p.result.status === 'unresolved' ? p.result.reason : ''))],
				});
			}
		}

		if (result.summary.resolved === 0) return;

		const db = getDatabase();
		const identityResult = await createIdentities(db, result);

		logger.infoSync('Configured-point identity creation', {
			component: LogComponents.agent,
			created: identityResult.summary.created,
			failed: identityResult.summary.failed,
			lookupSize: identityResult.lookup.size,
		});

		if (identityResult.pointNameLookup.size > 0 && this.features.devices) {
			this.features.devices.mergePointIdentities(identityResult.pointNameLookup);
		}

		if (identityResult.summary.failed > 0) {
			const failures = identityResult.identities.filter((i) => i.catalogResult.status === 'unresolved');
			for (const f of failures.slice(0, 10)) {
				logger.debugSync('Identity creation failed for point', {
					component: LogComponents.agent,
					pointName: f.pointName,
					reason: f.catalogResult.status === 'unresolved' ? f.catalogResult.reason : 'unknown',
				});
			}
		}
	}
}
