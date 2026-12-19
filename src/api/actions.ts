/**
 * Agent API Actions
 * Core actions for agent management
 */

import { randomUUID } from 'crypto';
import { existsSync, statSync } from 'fs';
import type ContainerManager from '../containers/container-manager';
import type { AgentManager } from '../core/index.js';
import type { CloudSync } from '../sync';
import type { AgentLogger } from '../logging/agent-logger';
import type { DriftOptions } from '../publish/core/types.js';
import type { LocalLogBackend } from '../logging/local-backend';
import type { AdapterManager } from '../plugins';
import type { ConfigManager } from '../core/config';
import type { StateManager } from '../core/state';
import { LogComponents } from '../logging/types';
import type { HealthReport } from '../health/arbiter';
import { MessageBufferModel } from '../db/models/buffer.model';
import { EndpointModel, MlDatasetModel, ProtocolDevicesModel, PublishDestinationsModel, PublishSubscriptionsModel } from '../db/models/index.js';
import { DuplicateEndpointConnectionError } from '../db/models/endpoint.model.js';
import { OPCUAConnectionSchema } from '../plugins/opcua/types.js';
import { generateModbusFingerprint } from '../plugins/modbus/discovery.js';
import { getDatabasePath } from '../db/db-path';
import { getDatabase } from '../db/sqlite';
import { CloudMqttClient } from '../mqtt/manager';
import { encodeIfUuid } from '../mqtt/codec';
import type { AgentUpdater } from '../update/updater';
import type { DiscoveryService } from '../discovery/service';
import type { OPCUABrowseRequest } from '../plugins/opcua/discovery';
import { TailscaleManager } from '../network/vpn/tailscale-manager';
import type { TailscaleConfig, TailscaleStatus } from '../network/vpn/tailscale-manager';
import type { DevicePublish } from '../publish/index.js';
import type { DiscoveryRulesScheduler } from '../discovery/rules-scheduler.js';
import type { AgentFirewall, FirewallMode } from '../network/firewall.js';
import type { CaptureEngine } from '../network/capture.js';
import type { AgentEventInput } from '../alerts/types.js';
import type { DockerOptions } from 'dockerode';
import { isProLicensed } from '../licensing/runtime.js';
import { queueAgentUpdateRequest } from '../update/update-request.js';
import { generateDeviceCandidates, type DeviceCandidateStrategy } from '../discovery/devices/device-candidates.js';
import { DeviceResolutionStore } from '../discovery/devices/device-resolution-store.js';
import { previewDeviceResolution, resolveConfirmedDevicePoints } from '../discovery/devices/device-resolution.js';

type AgentInstance = {
	getLifecycleState: () => string;
	isFullyOperational: () => boolean;
	restartServices: () => Promise<void>;
};

let containerManager: ContainerManager | undefined;

function requireCM(): ContainerManager {
	if (!containerManager) throw new Error('Container manager not initialized — is Docker configured?');
	return containerManager;
}
let agentManager: AgentManager;
let cloudSync: CloudSync | undefined;
let logger: AgentLogger | undefined;
let anomalyService: any | undefined;
let maintenanceEnergyService: any | undefined;
let simulationOrchestrator: any;
let adapterManager: AdapterManager | undefined;
let configManager: ConfigManager | undefined;
let stateManager: StateManager | undefined;
let discoveryService: DiscoveryService | undefined;
let agentInstance: AgentInstance | undefined;
let healthReporter: (() => HealthReport) | undefined;
let agentUpdater: AgentUpdater | undefined;
let tailscaleManager: TailscaleManager | null = null;
let devicePublish: DevicePublish | undefined;
let discoveryRulesScheduler: DiscoveryRulesScheduler | undefined;
let localLogBackend: LocalLogBackend | undefined;
let firewall: AgentFirewall | undefined;
let captureEngine: CaptureEngine | undefined;
let eventBus: { submit: (event: AgentEventInput) => void } | undefined;
let assetIdentityCache: { reload(): void } | undefined;
let pointNamingConfigSetter: ((config: any) => void) | undefined;

export function setAssetIdentityCache(cache: { reload(): void } | undefined): void {
	assetIdentityCache = cache;
}

export function setPointNamingConfigSetter(setter: ((config: any) => void) | undefined): void {
	pointNamingConfigSetter = setter;
}

export function reloadAssetIdentityCache(): void {
	try { assetIdentityCache?.reload(); } catch { /* graceful — cache stays stale until next reload */ }
}

export function setFirewall(fw: AgentFirewall | undefined): void {
	firewall = fw;
}

export function getFirewall(): AgentFirewall | undefined {
	return firewall;
}

export function setCaptureEngine(engine: CaptureEngine | undefined): void {
	captureEngine = engine;
}

export function getCaptureEngine(): CaptureEngine | undefined {
	return captureEngine;
}

export function setEventBus(eb: typeof eventBus): void {
	eventBus = eb;
}

function logEvent(event: AgentEventInput): void {
	eventBus?.submit(event);
}

export function setDevicePublish(dp: DevicePublish | undefined): void {
	devicePublish = dp;
}

export function setDiscoveryRulesScheduler(s: DiscoveryRulesScheduler | undefined): void {
	discoveryRulesScheduler = s;
}

export function setAgent(agent: AgentInstance): void {
	agentInstance = agent;
}

export function getAgent(): AgentInstance {
	if (!agentInstance) {
		throw new Error('Agent not initialized');
	}
	return agentInstance;
}

export function getLifecycleStateSafe(): string {
	return agentInstance?.getLifecycleState?.() ?? 'UNKNOWN';
}

export function getReadinessSafe(): boolean {
	return agentInstance?.isFullyOperational?.() ?? false;
}

function getHealthReportSafe(): HealthReport | undefined {
	try {
		return healthReporter?.();
	} catch {
		return undefined;
	}
}

export function setHealthReporter(reporter?: () => HealthReport): void {
	healthReporter = reporter;
}

export function getHealthPayload(isHealthy: boolean): {
	status: 'healthy' | 'unhealthy';
	ready: boolean;
	state: string;
	criticalFailures?: string[];
	unhealthySubsystems?: string[];
} {
	const report = getHealthReportSafe();
	const unhealthySubsystems = report?.unhealthySubsystems || [];
	const criticalFailures = report?.criticalFailures || [];

	return {
		status: isHealthy ? 'healthy' : 'unhealthy',
		ready: getReadinessSafe(),
		state: getLifecycleStateSafe(),
		...(criticalFailures.length > 0 ? { criticalFailures } : {}),
		...(unhealthySubsystems.length > 0 ? { unhealthySubsystems } : {}),
	};
}

export function getReadinessPayload(): {
	ready: boolean;
	state: string;
	criticalFailures?: string[];
	} {
	const report = getHealthReportSafe();
	const criticalFailures = report?.criticalFailures || [];

	return {
		ready: getReadinessSafe(),
		state: getLifecycleStateSafe(),
		...(criticalFailures.length > 0 ? { criticalFailures } : {}),
	};
}

export function getHealthReportPayload(): {
	overall: 'healthy' | 'unhealthy';
	ready: boolean;
	state: string;
	report: HealthReport;
	} {
	const report =
		getHealthReportSafe() ||
		({
			overall: false,
			subsystems: [],
			unhealthySubsystems: [],
			criticalFailures: [],
		} as HealthReport);

	return {
		overall: report.overall ? 'healthy' : 'unhealthy',
		ready: getReadinessSafe(),
		state: getLifecycleStateSafe(),
		report,
	};
}

export async function getBufferStatusPayload(): Promise<{
	mode: 'standalone' | 'provisioned-online' | 'provisioned-degraded-offline';
	cloudReportQueueCount: number;
	cloudReportOldestAge?: number;
	transportPublishMode?: 'direct' | 'buffer-only' | 'recovering';
	mqttMessageBufferCount: number;
	mqttBufferBytes: number;
	mqttBufferOldestAge?: number;
	lastFlushAttempt?: string;
	lastFlushSuccess?: string;
	agentLogBufferEnabled: boolean;
	agentLogBufferLogs?: number;
	agentLogBufferBytes?: number;
	agentLogPendingBatches?: number;
	agentLogDroppedTotal?: number;
	agentLogCircuitOpen?: boolean;
	agentLogLastFlushAttempt?: string;
	agentLogLastFlushSuccess?: string;
	agentLogLastFlushError?: string;
}> {
	const info = agentManager.getAgentInfo();
	const mqttConnected = CloudMqttClient.getInstance().isConnected();
	const cloudOnline = cloudSync?.isOnline() === true;
	const mqttStats = await MessageBufferModel.getStats();
	const defaultCloudStats: {
		cloudReportQueueCount: number;
		cloudReportOldestAge?: number;
		transportPublishMode?: 'direct' | 'buffer-only' | 'recovering';
		lastFlushAttempt?: string;
		lastFlushSuccess?: string;
	} = {
		cloudReportQueueCount: 0,
	};
	const cloudStats = cloudSync
		? await cloudSync.getBufferStatus()
		: defaultCloudStats;

	const mode = !info.provisioned
		? 'standalone'
		: (mqttConnected || cloudOnline ? 'provisioned-online' : 'provisioned-degraded-offline');

	const cloudLogBackend = (logger?.getBackends?.() || []).find((backend: any) => {
		if (!backend || typeof backend.getMetrics !== 'function') {
			return false;
		}
		return backend?.constructor?.name === 'CloudLogBackend' || 'pendingBatches' in (backend.getMetrics() || {});
	}) as any;

	const cloudLogMetrics = cloudLogBackend?.getMetrics?.();

	return {
		mode,
		cloudReportQueueCount: cloudStats.cloudReportQueueCount,
		...(cloudStats.cloudReportOldestAge !== undefined ? { cloudReportOldestAge: cloudStats.cloudReportOldestAge } : {}),
		...(cloudStats.transportPublishMode ? { transportPublishMode: cloudStats.transportPublishMode } : {}),
		mqttMessageBufferCount: mqttStats.current_count,
		mqttBufferBytes: mqttStats.current_bytes,
		...(mqttStats.oldest_record_age_hours !== undefined ? { mqttBufferOldestAge: mqttStats.oldest_record_age_hours } : {}),
		...(cloudStats.lastFlushAttempt ? { lastFlushAttempt: cloudStats.lastFlushAttempt } : {}),
		...(cloudStats.lastFlushSuccess ? { lastFlushSuccess: cloudStats.lastFlushSuccess } : {}),
		agentLogBufferEnabled: !!cloudLogMetrics,
		...(cloudLogMetrics ? {
			agentLogBufferLogs: cloudLogMetrics.bufferLogs,
			agentLogBufferBytes: cloudLogMetrics.bufferBytes,
			agentLogPendingBatches: cloudLogMetrics.pendingBatches,
			agentLogDroppedTotal: cloudLogMetrics.droppedTotal,
			agentLogCircuitOpen: cloudLogMetrics.circuitOpen === 1,
			...(cloudLogMetrics.lastFlushAttemptAt ? { agentLogLastFlushAttempt: cloudLogMetrics.lastFlushAttemptAt } : {}),
			...(cloudLogMetrics.lastFlushSuccessAt ? { agentLogLastFlushSuccess: cloudLogMetrics.lastFlushSuccessAt } : {}),
			...(cloudLogMetrics.lastFlushError ? { agentLogLastFlushError: cloudLogMetrics.lastFlushError } : {}),
		} : {}),
	};
}

export function initialize(
	cm: ContainerManager,
	dm: AgentManager,
	ab?: CloudSync,
	agentLogger?: AgentLogger,
	anomaly?: any,
	simulation?: any,
	maintenanceEnergy?: any
) {
	containerManager = cm;
	agentManager = dm;
	cloudSync = ab;
	logger = agentLogger;
	anomalyService = anomaly;
	simulationOrchestrator = simulation;
	maintenanceEnergyService = maintenanceEnergy;
}

/**
 * Initialize VPN actions with logger.
 */
export function initVpnActions(agentLogger?: AgentLogger): void {
	if (agentLogger) {
		logger = agentLogger;
	}
	tailscaleManager = new TailscaleManager(logger);
}

/**
 * Connect to Tailscale VPN.
 */
export async function connectTailscale(config: TailscaleConfig): Promise<{ success: boolean; status: TailscaleStatus }> {
	if (!tailscaleManager) {
		throw new Error('VPN actions not initialized');
	}

	logger?.infoSync('Connecting to Tailscale VPN via API...', {
		component: LogComponents.deviceApi,
		tailnet: config.tailnetName,
		hostname: config.hostname,
	});

	try {
		await tailscaleManager.configure(config);
		const status = await tailscaleManager.getStatus();

		logger?.infoSync('Tailscale VPN connected via API', {
			component: LogComponents.deviceApi,
			tailnetIP: status.tailnetIP,
			hostname: status.hostname,
		});

		return { success: true, status };
	} catch (error) {
		const err = error instanceof Error ? error : new Error(String(error));
		logger?.errorSync('Failed to connect to Tailscale VPN via API', err, {
			component: LogComponents.deviceApi,
		});
		throw err;
	}
}

/**
 * Disconnect from Tailscale VPN.
 */
export async function disconnectTailscale(): Promise<{ success: boolean }> {
	if (!tailscaleManager) {
		throw new Error('VPN actions not initialized');
	}

	logger?.infoSync('Disconnecting from Tailscale VPN via API...', {
		component: LogComponents.deviceApi,
	});

	try {
		await tailscaleManager.disconnect();

		logger?.infoSync('Tailscale VPN disconnected via API', {
			component: LogComponents.deviceApi,
		});

		return { success: true };
	} catch (error) {
		const err = error instanceof Error ? error : new Error(String(error));
		logger?.errorSync('Failed to disconnect from Tailscale VPN via API', err, {
			component: LogComponents.deviceApi,
		});
		throw err;
	}
}

/**
 * Get Tailscale VPN status.
 */
export async function getTailscaleStatus(): Promise<TailscaleStatus> {
	if (!tailscaleManager) {
		throw new Error('VPN actions not initialized');
	}

	try {
		return await tailscaleManager.getStatus();
	} catch (error) {
		const err = error instanceof Error ? error : new Error(String(error));
		logger?.errorSync('Failed to get Tailscale status via API', err, {
			component: LogComponents.deviceApi,
		});
		throw err;
	}
}

/**
 * Get Tailscale IP address.
 */
export async function getTailscaleIP(): Promise<string | null> {
	if (!tailscaleManager) {
		throw new Error('VPN actions not initialized');
	}

	try {
		return await tailscaleManager.getIP();
	} catch (error) {
		const err = error instanceof Error ? error : new Error(String(error));
		logger?.errorSync('Failed to get Tailscale IP via API', err, {
			component: LogComponents.deviceApi,
		});
		throw err;
	}
}

/**
 * Ping another Tailscale node.
 */
export async function pingTailscaleNode(hostname: string, count: number = 3): Promise<boolean> {
	if (!tailscaleManager) {
		throw new Error('VPN actions not initialized');
	}

	try {
		return await tailscaleManager.ping(hostname, count);
	} catch (error) {
		const err = error instanceof Error ? error : new Error(String(error));
		logger?.errorSync('Failed to ping Tailscale node via API', err, {
			component: LogComponents.deviceApi,
			hostname,
		});
		throw err;
	}
}

/**
 * Set adapter manager (called by agent after initialization)
 */
export function setAdapterManager(feature: AdapterManager | undefined) {
	adapterManager = feature;
}

/**
 * Set config manager (called by agent after initialization)
 */
export function setConfigManager(cm: ConfigManager | undefined): void {
	configManager = cm;
}

/**
 * Set state manager (canonical target-state owner)
 */
export function setStateManager(sm: StateManager | undefined): void {
	stateManager = sm;
}

export async function persistFirewallMode(mode: FirewallMode): Promise<void> {
	if (!stateManager) throw new Error('State manager not initialized');

	const targetState = stateManager.getTargetState();
	const config = targetState.config ?? {};
	const settings = { ...(config.settings ?? {}) };
	settings.firewallMode = mode;

	await stateManager.updateTargetStateQuietly(
		{ ...targetState, config: { ...config, settings } },
		{ throwOnSaveError: true },
	);
}

/**
 * Propagate ContainerManager's current apps to StateManager so the two
 * stores stay in sync.  Without this, local app mutations (deploy, remove,
 * add/remove service) only touch CM, and the next applyConfigUpdate() can
 * resurrect deleted apps from StateManager's stale copy.
 */
async function syncAppsToStateManager(): Promise<void> {
	if (!stateManager || !containerManager) return;
	const smState = stateManager.getTargetState?.() ?? { apps: {}, config: {} };
	const cmApps = requireCM().getTargetState().apps ?? {};
	smState.apps = cmApps;
	await stateManager.setTarget(smState);
}

async function applyConfigUpdate(mutator: (config: Record<string, any>) => void): Promise<void> {
	if (stateManager) {
		const currentTarget = stateManager.getTargetState?.() ?? { apps: {}, config: {} };

		// ContainerManager is the authoritative source for apps — all local API
		// operations (deploy, remove, add/remove service) write to CM first.
		// Cloud polls also reach CM via StateManager reconciliation.  Using CM's
		// apps prevents stale entries in StateManager from resurrecting apps
		// that were deleted locally.
		if (containerManager) {
			const cmTarget = containerManager.getTargetState();
			if (Object.keys(cmTarget.apps || {}).length > 0) {
				currentTarget.apps = { ...(currentTarget.apps || {}), ...cmTarget.apps };
			}
		}

		const nextConfig = { ...(currentTarget.config || {}) };

		mutator(nextConfig);
		await stateManager.setTarget({
			apps: currentTarget.apps || {},
			config: nextConfig,
		});
		return;
	}

	if (!configManager) {
		throw new Error('Config manager not initialized');
	}

	const config = configManager.getTargetConfig() as Record<string, any>;
	mutator(config);
	await configManager.setTarget(config as any);
}

/**
 * Get target configuration (for CLI config get)
 */
export function getConfig(): Record<string, any> {
	if (!configManager) throw new Error('Config manager not initialized');
	return configManager.getTargetConfig() as Record<string, any>;
}

/**
 * Set configuration key-values (for CLI config set)
 */
export async function setConfig(updates: Record<string, any>): Promise<void> {
	if (!configManager) throw new Error('Config manager not initialized');
	const config = configManager.getTargetConfig() as Record<string, any>;
	Object.assign(config, updates);
	await configManager.setTarget(config as any);
}

/**
 * Get adapter manager (for accessing protocol adapters)
 */
export function getAdapterManager(): AdapterManager | undefined {
	return adapterManager;
}

/**
 * Get anomaly detection service (for testing endpoints)
 */
export function getAnomalyService(): any | undefined {
	return anomalyService;
}

/**
 * Get the preventive maintenance / energy recommendations service (Pro-only —
 * undefined when the agent lacks an active Pro license, same gating as anomalyService).
 */
export function getMaintenanceEnergyService(): any | undefined {
	return maintenanceEnergyService;
}

/**
 * Get simulation orchestrator (for testing endpoints)
 */
export function getSimulationOrchestrator(): any {
	return simulationOrchestrator;
}

/**
 * Set discovery service (called by agent after initialization)
 */
export function setDiscoveryService(service: DiscoveryService | undefined) {
	discoveryService = service;
}

/**
 * Get discovery service (for accessing discovery functionality)
 */
export function getDiscoveryService(): DiscoveryService | undefined {
	return discoveryService;
}

export function setUpdater(updater: AgentUpdater | undefined): void {
	agentUpdater = updater;
}

export function setLocalLogBackend(backend: LocalLogBackend | undefined): void {
	localLogBackend = backend;
}

export function getLocalLogBackend(): LocalLogBackend | undefined {
	return localLogBackend;
}

export async function triggerUpdate(targetVersion: string, force = false): Promise<void> {
	const currentVersion = agentUpdater?.getCurrentVersion() ?? '0.0.0';

	if (!force && targetVersion === currentVersion) {
		throw new Error(`Already on version ${currentVersion}`);
	}

	logger?.infoSync('Queueing agent update through the root-owned systemd updater', {
		component: 'agent-updater',
		currentVersion,
		targetVersion,
		force,
	});

	queueAgentUpdateRequest(targetVersion, force);
	logger?.infoSync('Agent update request queued for systemd', {
		component: 'agent-updater',
		targetVersion,
	});
}

const DEFAULT_MANIFEST_URL = 'https://iotistic.blob.core.windows.net/scripts/agent/latest-version.json';
const UPDATE_CHECK_CACHE_MS = 5 * 60 * 1000;
let updateCheckCache: { data: UpdateCheckResult; fetchedAt: number } | undefined;

export interface UpdateCheckResult {
	currentVersion: string;
	latestVersion: string | null;
	updateAvailable: boolean;
	releaseDate?: string;
	notes?: string;
	error?: string;
}

function compareVersionParts(a: string, b: string): number {
	const ap = a.split('.').map(Number);
	const bp = b.split('.').map(Number);
	for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
		if ((ap[i] || 0) < (bp[i] || 0)) return -1;
		if ((ap[i] || 0) > (bp[i] || 0)) return 1;
	}
	return 0;
}

export async function checkForUpdate(force = false): Promise<UpdateCheckResult> {
	const currentVersion = agentUpdater?.getCurrentVersion() ?? '0.0.0';

	if (!force && updateCheckCache && (Date.now() - updateCheckCache.fetchedAt) < UPDATE_CHECK_CACHE_MS) {
		return { ...updateCheckCache.data, currentVersion };
	}

	const manifestUrl = process.env.UPDATE_MANIFEST_URL?.trim() || DEFAULT_MANIFEST_URL;
	try {
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 10_000);
		const res = await fetch(manifestUrl, { signal: controller.signal });
		clearTimeout(timeout);

		if (!res.ok) {
			const result: UpdateCheckResult = { currentVersion, latestVersion: null, updateAvailable: false, error: `Manifest fetch failed: ${res.status}` };
			return result;
		}

		const manifest = await res.json() as { version?: string; releaseDate?: string; notes?: string };
		const latestVersion = manifest.version ?? null;
		const updateAvailable = !!latestVersion && /^\d+\.\d+\.\d+/.test(latestVersion) && compareVersionParts(latestVersion, currentVersion) > 0;

		const result: UpdateCheckResult = {
			currentVersion,
			latestVersion,
			updateAvailable,
			releaseDate: manifest.releaseDate,
			notes: manifest.notes,
		};
		updateCheckCache = { data: result, fetchedAt: Date.now() };
		return result;
	} catch (err: any) {
		return { currentVersion, latestVersion: null, updateAvailable: false, error: err?.name === 'AbortError' ? 'Manifest fetch timed out' : (err?.message ?? 'Unknown error') };
	}
}

/**
 * Run an array of healthchecks, outputting whether all passed or not
 * Used by: GET /v1/healthy
 */
export const runHealthchecks = async (
	healthchecks: Array<() => Promise<boolean>>,
): Promise<boolean> => {
	const HEALTHCHECK_FAILURE = 'Healthcheck failed';

	try {
		const checks = await Promise.all(healthchecks.map((fn) => fn()));
		if (checks.some((check) => !check)) {
			throw new Error(HEALTHCHECK_FAILURE);
		}
	} catch (error) {
		logger?.errorSync(HEALTHCHECK_FAILURE, error instanceof Error ? error : new Error(String(error)), {
			component: LogComponents.agent
		});
		return false;
	}

	return true;
};

/**
 * Restarts an application by recreating containers
 * Used by: POST /v1/apps/:appId/restart
 */
export const restartApp = async (appId: number, _force: boolean = false) => {
	const currentState = await requireCM().getCurrentState();
	const app = currentState.apps[appId];
	
	if (!app) {
		throw new Error(`Application with ID ${appId} not found`);
	}

	// Get target state and update it
	const targetState = requireCM().getTargetState();
	if (!targetState.apps[appId]) {
		throw new Error(`Application ${appId} not in target state`);
	}

	// Trigger reconciliation
	await requireCM().applyTargetState();
};

/**
 * Stops a service
 * Used by: POST /v1/apps/:appId/stop
 */
export const stopService = async (appId: number, serviceName?: string, _force: boolean = false) => {
	const currentState = await requireCM().getCurrentState();
	const app = currentState.apps[appId];
	
	if (!app) {
		throw new Error(`Application with ID ${appId} not found`);
	}

	// For single-container apps, stop the first service
	const service = serviceName 
		? app.services.find(s => s.serviceName === serviceName)
		: app.services[0];

	if (!service) {
		throw new Error(`Service not found`);
	}

	// Update target state so reconciliation doesn't restart the container
	const targetState = requireCM().getTargetState();
	const targetApp = (targetState.apps ?? {} as any)[appId];
	if (targetApp) {
		const svcName = service.serviceName;
		const updatedServices = (targetApp.services as any[]).map((s: any) =>
			s.serviceName === svcName ? { ...s, state: 'stopped' } : s,
		);
		await requireCM().setTarget({
			...targetState,
			apps: { ...targetState.apps, [appId]: { ...targetApp, services: updatedServices } },
		} as any);
	}

	// Stop the container (ignore 304 = already stopped)
	if (service.containerId) {
		const docker = requireCM().getDocker();
		if (docker) {
			const container = docker.getContainer(service.containerId);
			try { await container.stop(); } catch (e: any) {
				if (e?.statusCode !== 304) throw e;
			}
		}
	}

	return service;
};

/**
 * Starts a service
 * Used by: POST /v1/apps/:appId/start
 */
export const startService = async (appId: number, serviceName?: string, _force: boolean = false) => {
	const currentState = await requireCM().getCurrentState();
	const app = currentState.apps[appId];

	if (!app) {
		throw new Error(`Application with ID ${appId} not found`);
	}

	// For single-container apps, start the first service
	const service = serviceName
		? app.services.find(s => s.serviceName === serviceName)
		: app.services[0];

	if (!service) {
		throw new Error(`Service not found`);
	}

	// Update target state so reconciliation knows we want it running
	const targetState = requireCM().getTargetState();
	const targetApp = (targetState.apps ?? {} as any)[appId];
	if (targetApp) {
		const svcName = service.serviceName;
		const updatedServices = (targetApp.services as any[]).map((s: any) =>
			s.serviceName === svcName ? { ...s, state: 'running' } : s,
		);
		await requireCM().setTarget({
			...targetState,
			apps: { ...targetState.apps, [appId]: { ...targetApp, services: updatedServices } },
		} as any);
	}

	// Start the container (ignore 304 = already running, 404 = container gone → reconcile)
	let needsReconcile = !service.containerId;
	if (service.containerId) {
		const docker = requireCM().getDocker();
		if (docker) {
			const container = docker.getContainer(service.containerId);
			try { await container.start(); } catch (e: any) {
				if (e?.statusCode === 304) { /* already running */ }
				else if (e?.statusCode === 404) { needsReconcile = true; }
				else throw e;
			}
		}
	}
	if (needsReconcile) {
		await requireCM().applyTargetState();
	}

	return service;
};

/**
 * Get application information for a single-container app
 * Used by: GET /v1/apps/:appId
 */
export const getApp = async (appId: number) => {
	const currentState = await requireCM().getCurrentState();
	const app = currentState.apps[appId];
	
	if (!app) {
		throw new Error('App not found');
	}

	const service = app.services[0];
	if (!service) {
		throw new Error('App has no services');
	}

	return {
		appId,
		appName: app.appName,
		containerId: service.containerId,
		serviceName: service.serviceName,
		imageName: service.imageName,
		status: service.status,
		config: service.config,
	};
};

/**
 * Get agent state information
 * Used by: GET /v1/device
 */
export const getDeviceState = async () => {
	const agentInfo = agentManager.getAgentInfo();
	const currentState = await requireCM().getCurrentState();
	const isOnline = cloudSync?.isOnline?.() ?? false;
	const dockerAvailable = await requireCM().isDockerAvailable();

	return {
		...agentInfo,
		apps: Object.keys(currentState.apps).length,
		is_online: isOnline,
		status: 'Idle',
		pro_installed: isProLicensed(),
		docker_available: dockerAvailable,
	};
};

/**
 * Get persisted state snapshots (current + target)
 * Used by: GET /v1/state
 */
export const getStateSnapshot = async (type?: 'current' | 'target') => {
	if (!stateManager) throw new Error('State manager not initialized');
	if (type === 'current') {
		return { current: stripDataPoints(await stateManager.getCurrentState()) };
	}
	if (type === 'target') {
		return { target: stripDataPoints(stateManager.getTargetState()) };
	}
	return {
		current: stripDataPoints(await stateManager.getCurrentState()),
		target: stripDataPoints(stateManager.getTargetState()),
	};
};

function stripDataPoints(state: any): any {
	if (!state?.config?.endpoints) return state;
	return {
		...state,
		config: {
			...state.config,
			endpoints: state.config.endpoints.map((ep: any) => {
				const { dataPoints: _dataPoints, data_points: _data_points, ...rest } = ep;
				return rest;
			}),
		},
	};
}

/**
 * Update target state from admin UI
 * Used by: PUT /v1/state/target
 */
export const updateTargetState = async (state: Record<string, unknown>) => {
	if (!stateManager) throw new Error('State manager not initialized');
	await stateManager.setTarget(state as any);
	return { target: stripDataPoints(stateManager.getTargetState()) };
};

/**
 * Purge volumes for an application
 * Used by: POST /v1/apps/:appId/purge
 */
export const purgeApp = async (appId: number, _force: boolean = false) => {
	const currentState = await requireCM().getCurrentState();
	const app = currentState.apps[appId];
	
	if (!app) {
		throw new Error(`Application with ID ${appId} not found`);
	}

	logger?.infoSync('Purging data for app', {
		component: LogComponents.agent,
		appId
	});

	// Remove app from target state
	const targetState = requireCM().getTargetState();
	delete targetState.apps[appId];
	await requireCM().setTarget(targetState);

	// Apply changes
	await requireCM().applyTargetState();

	// Restore app to target state
	targetState.apps[appId] = app;
	await requireCM().setTarget(targetState);
	
	logger?.infoSync('Purge complete for app', {
		component: LogComponents.agent,
		appId
	});
};

/**
 * Resolve the containerId for a named service — used by the log streaming route
 */
export const getServiceContainerId = async (appId: number, serviceName: string): Promise<string | undefined> => {
	const currentState = await requireCM().getCurrentState();
	const app = (currentState.apps as any)[appId];
	const svc = (app?.services as any[] | undefined)?.find((s: any) => s.serviceName === serviceName);
	return svc?.containerId;
};

export const getServiceInfo = async (appId: number, serviceName: string): Promise<any | undefined> => {
	const currentState = await requireCM().getCurrentState();
	const targetState = requireCM().getTargetState();
	const cur = ((currentState.apps as any)[appId]?.services as any[] | undefined)?.find((s: any) => s.serviceName === serviceName);
	const target = ((targetState.apps ?? {} as any)[appId]?.services as any[] | undefined)?.find((s: any) => s.serviceName === serviceName);
	return cur ?? target;
};

/**
 * Expose the Docker instance for streaming operations in routes
 */
let _imageUpdateCache: { data: any; expiresAt: number } | null = null;
const IMAGE_UPDATE_CACHE_TTL_MS = 5 * 60 * 1000;

export const checkImageUpdates = async (force?: boolean) => {
	if (!force && _imageUpdateCache && Date.now() < _imageUpdateCache.expiresAt) return _imageUpdateCache.data;
	const data = await requireCM().checkImageUpdates();
	_imageUpdateCache = { data, expiresAt: Date.now() + IMAGE_UPDATE_CACHE_TTL_MS };
	return data;
};
export const invalidateImageUpdateCache = () => { _imageUpdateCache = null; };
export const approveImageUpdate = async (appId: number, serviceName: string, expectedDigest?: string) => {
	const result = await requireCM().approveImageUpdate(appId, serviceName, expectedDigest);
	_imageUpdateCache = null;
	return result;
};

export const getDockerInstance = () => containerManager ? requireCM().getDocker() : undefined;

export function getDockerPortBindings(): Array<{ port: number; protocol: string; address: string; appName: string; serviceName: string }> {
	if (!containerManager) return [];
	const targetState = requireCM().getTargetState();
	const entries: Array<{ port: number; protocol: string; address: string; appName: string; serviceName: string }> = [];
	for (const [, app] of Object.entries(targetState.apps ?? {})) {
		for (const svc of (app as any).services ?? []) {
			if (svc.state === 'stopped') continue;
			const ports: string[] = svc.config?.ports ?? [];
			for (const p of ports) {
				const hp = extractHostPort(p);
				if (hp) {
					entries.push({
						port: parseInt(hp, 10),
						protocol: 'tcp',
						address: '0.0.0.0',
						appName: (app as any).appName,
						serviceName: svc.serviceName,
					});
				}
			}
		}
	}
	return entries;
}

/**
 * List all apps merged from current + target state
 * Used by: GET /v1/apps
 */
export const getAllApps = async () => {
	if (!containerManager) return [];
	const currentState = await requireCM().getCurrentState();
	const targetState = requireCM().getTargetState();
	const healthMap = devicePublish?.getDestinationHealthMap();

	const allIds = new Set([
		...Object.keys(currentState.apps).map(String),
		...Object.keys(targetState.apps ?? {}).map(String),
	]);

	const apps = [];
	for (const id of allIds) {
		const target = (targetState.apps ?? {} as Record<string, any>)[id as any];
		const current = (currentState.apps ?? {} as Record<string, any>)[id as any];
		const base = target ?? current;
		if (!base) continue;

		const services = (base.services as any[]).map((targetSvc: any) => {
			const cur = (current?.services as any[] | undefined)?.find(
				(s: any) => s.serviceName === targetSvc.serviceName,
			);
			const serviceStatus = cur?.serviceStatus ?? targetSvc.serviceStatus;
			const error = serviceStatus === 'running'
				? undefined
				: (cur?.error ?? targetSvc.error);

			let socketConnected: boolean | undefined;
			if (targetSvc.config?.enableSocketDestination && healthMap) {
				const dest = PublishDestinationsModel.getByName(`socket:${base.appName}/${targetSvc.serviceName}`);
				if (dest?.id !== undefined) socketConnected = healthMap.get(dest.id) ?? false;
			}

			return {
				...targetSvc,
				containerId: cur?.containerId ?? targetSvc.containerId,
				state: cur?.state ?? targetSvc.state,
				status: cur?.status ?? targetSvc.status,
				serviceStatus,
				error,
				...(socketConnected !== undefined ? { socketConnected } : {}),
			};
		});

		apps.push({ appId: base.appId, appName: base.appName, services });
	}

	return apps;
};

/**
 * Extract the host port from a port mapping string like "8080:80", "8080", "0.0.0.0:8080:80/tcp".
 * Returns the host port as a string, or null if unparseable.
 */
function extractHostPort(portMapping: string): string | null {
	const stripped = portMapping.replace(/\/(tcp|udp|sctp)$/i, '');
	const parts = stripped.split(':');
	if (parts.length === 1) return parts[0];
	if (parts.length === 2) return parts[0];
	if (parts.length === 3) return parts[1];
	return null;
}

/**
 * Check whether the given port bindings conflict with any existing service
 * in another app (or the same app, excluding a specific service).
 */
export function findPortConflicts(
	ports: string[],
	excludeAppId?: number,
	excludeServiceName?: string,
): Array<{ port: string; hostPort: string; appName: string; serviceName: string }> {
	if (!containerManager || ports.length === 0) return [];

	const targetState = requireCM().getTargetState();
	const conflicts: Array<{ port: string; hostPort: string; appName: string; serviceName: string }> = [];

	const requestedHostPorts = new Map<string, string>();
	for (const p of ports) {
		const hp = extractHostPort(p);
		if (hp) requestedHostPorts.set(hp, p);
	}
	if (requestedHostPorts.size === 0) return [];

	for (const [id, app] of Object.entries(targetState.apps ?? {})) {
		const appId = Number(id);
		for (const svc of (app as any).services ?? []) {
			if (appId === excludeAppId && svc.serviceName === excludeServiceName) continue;
			if (svc.state === 'stopped') continue;
			const svcPorts: string[] = svc.config?.ports ?? [];
			for (const sp of svcPorts) {
				const hp = extractHostPort(sp);
				if (hp && requestedHostPorts.has(hp)) {
					conflicts.push({
						port: requestedHostPorts.get(hp)!,
						hostPort: hp,
						appName: (app as any).appName,
						serviceName: svc.serviceName,
					});
				}
			}
		}
	}

	return conflicts;
}

/**
 * Deploy a new app (or update existing) by adding it to target state
 * Used by: POST /v1/apps
 */
export const deployApp = async (body: {
	appName: string;
	services: Array<{
		serviceName: string;
		imageName: string;
		state?: 'running' | 'stopped';
		config: {
			image: string;
			ports?: string[];
			environment?: Record<string, string>;
			volumes?: string[];
			restart?: string;
			labels?: Record<string, string>;
		};
	}>;
}) => {
	const targetState = requireCM().getTargetState();

	// Pick an appId: max existing + 1, or 1
	const existing = Object.keys(targetState.apps ?? {}).map(Number).filter(n => !isNaN(n));
	const appId = existing.length > 0 ? Math.max(...existing) + 1 : 1;

	const services = body.services.map((svc, idx) => ({
		serviceId: Date.now() + idx,
		serviceName: svc.serviceName,
		imageName: svc.imageName,
		appId,
		appName: body.appName,
		state: svc.state ?? 'running',
		config: { ...svc.config, image: svc.imageName },
	}));

	const newTargetState = {
		...targetState,
		apps: {
			...targetState.apps,
			[appId]: { appId, appName: body.appName, services },
		},
	};

	await requireCM().setTarget(newTargetState as any);
	await syncAppsToStateManager();
	return { appId, appName: body.appName };
};

/**
 * Add a service to an existing app's target state
 * Used by: POST /v1/apps/:appId/services
 */
export const addService = async (
	appId: number,
	svc: {
		serviceName: string;
		imageName: string;
		state?: 'running' | 'stopped';
		config: {
			image: string;
			ports?: string[];
			environment?: Record<string, string>;
			volumes?: string[];
			restart?: string;
			enableSocketDestination?: boolean;
		};
	},
) => {
	const targetState = requireCM().getTargetState();
	const app = (targetState.apps ?? {} as any)[appId];
	if (!app) throw new Error(`App ${appId} not found`);

	const newService = {
		serviceId: Date.now(),
		serviceName: svc.serviceName,
		imageName: svc.imageName,
		appId,
		appName: app.appName,
		state: svc.state ?? 'running',
		config: { ...svc.config, image: svc.imageName },
	};

	const updatedApp = { ...app, services: [...app.services, newService] };
	await requireCM().setTarget({
		...targetState,
		apps: { ...targetState.apps, [appId]: updatedApp },
	} as any);
	await syncAppsToStateManager();

	return newService;
};

/**
 * Update an existing service's config in target state
 * Used by: PUT /v1/apps/:appId/services/:serviceName
 */
export const updateService = async (
	appId: number,
	serviceName: string,
	svc: {
		serviceName?: string;
		imageName: string;
		state?: 'running' | 'stopped';
		config: {
			image: string;
			ports?: string[];
			environment?: Record<string, string>;
			volumes?: string[];
			restart?: string;
			enableSocketDestination?: boolean;
		};
	},
) => {
	const targetState = requireCM().getTargetState();
	const app = (targetState.apps ?? {} as any)[appId];
	if (!app) throw new Error(`App ${appId} not found`);

	const idx = (app.services as any[]).findIndex((s: any) => s.serviceName === serviceName);
	if (idx === -1) throw new Error(`Service "${serviceName}" not found in app ${appId}`);

	const existing = app.services[idx];
	const updated = {
		...existing,
		serviceName: svc.serviceName ?? existing.serviceName,
		imageName: svc.imageName,
		state: svc.state ?? existing.state,
		config: { ...svc.config, image: svc.imageName },
	};

	const updatedServices = [...app.services];
	updatedServices[idx] = updated;
	const updatedApp = { ...app, services: updatedServices };

	await requireCM().setTarget({
		...targetState,
		apps: { ...targetState.apps, [appId]: updatedApp },
	} as any);
	await syncAppsToStateManager();

	return updated;
};

/**
 * Update an app's name (propagates to all services, triggers container recreate)
 * Used by: PATCH /v1/apps/:appId
 */
export const updateApp = async (appId: number, body: { appName: string }) => {
	const targetState = requireCM().getTargetState();
	const app = (targetState.apps ?? {} as any)[appId];
	if (!app) throw new Error(`App ${appId} not found`);

	const oldAppName = app.appName;
	const updatedServices = (app.services as any[]).map((s: any) => ({
		...s,
		appName: body.appName,
	}));
	const updatedApp = { ...app, appName: body.appName, services: updatedServices };

	await requireCM().setTarget({
		...targetState,
		apps: { ...targetState.apps, [appId]: updatedApp },
	} as any);

	if (oldAppName !== body.appName) {
		for (const svc of updatedServices) {
			const oldName = `socket:${oldAppName}/${svc.serviceName}`;
			const dest = PublishDestinationsModel.getByName(oldName);
			if (dest?.id) {
				PublishDestinationsModel.update(dest.id, { name: `socket:${body.appName}/${svc.serviceName}` });
			}
		}
	}

	await syncAppsToStateManager();
	return { appId, appName: body.appName };
};

/**
 * Remove a single service from an app's target state (stops + removes its container)
 * Used by: DELETE /v1/apps/:appId/services/:serviceName
 */
export const removeService = async (appId: number, serviceName: string) => {
	const targetState = requireCM().getTargetState();
	const app = (targetState.apps ?? {} as any)[appId];
	if (!app) throw new Error(`App ${appId} not found`);

	const idx = (app.services as any[]).findIndex((s: any) => s.serviceName === serviceName);
	if (idx === -1) throw new Error(`Service "${serviceName}" not found in app ${appId}`);

	const updatedServices = (app.services as any[]).filter((_: any, i: number) => i !== idx);
	const updatedApp = { ...app, services: updatedServices };

	await requireCM().setTarget({
		...targetState,
		apps: { ...targetState.apps, [appId]: updatedApp },
	} as any);
	await syncAppsToStateManager();
};

/**
 * Remove an app from target state (stops + removes containers)
 * Used by: DELETE /v1/apps/:appId
 */
export const removeApp = async (appId: number) => {
	const targetState = requireCM().getTargetState();
	if (!(targetState.apps ?? {} as any)[appId]) {
		throw new Error(`App ${appId} not found in target state`);
	}

	const newApps = { ...targetState.apps } as Record<string, any>;
	delete newApps[appId];

	await requireCM().setTarget({ ...targetState, apps: newApps } as any);
	await syncAppsToStateManager();
};

/**
 * Start / stop / restart a specific service within an app
 * Used by: POST /v1/apps/:appId/services/:serviceName/:action
 */
export const serviceAction = async (
	appId: number,
	serviceName: string,
	action: 'start' | 'stop' | 'restart',
) => {
	const currentState = await requireCM().getCurrentState();
	const targetState = requireCM().getTargetState();

	// A freshly deployed app only exists in targetState until Docker creates the container
	const currentApp = (currentState.apps as Record<string, any>)[appId];
	const targetApp = (targetState.apps as Record<string, any>)[appId];
	if (!currentApp && !targetApp) throw new Error(`App ${appId} not found`);

	const currentSvc = currentApp
		? (currentApp.services as any[]).find((s: any) => s.serviceName === serviceName)
		: undefined;
	const targetSvc = targetApp
		? (targetApp.services as any[]).find((s: any) => s.serviceName === serviceName)
		: undefined;

	if (!currentSvc && !targetSvc) throw new Error(`Service "${serviceName}" not found in app ${appId}`);

	const containerId: string | undefined = currentSvc?.containerId;

	if (action === 'stop' || action === 'start') {
		const desiredState = action === 'stop' ? 'stopped' : 'running';
		if (targetSvc && targetApp) {
			const updatedServices = (targetApp.services as any[]).map((s: any) =>
				s.serviceName === serviceName ? { ...s, state: desiredState } : s,
			);
			const updatedApp = { ...targetApp, services: updatedServices };
			await requireCM().setTarget({
				...targetState,
				apps: { ...targetState.apps, [appId]: updatedApp },
			} as any);
			await syncAppsToStateManager();
		}
	}

	let needsReconcile = !containerId && (action === 'start' || action === 'restart');
	if (containerId) {
		const docker = requireCM().getDocker();
		if (!docker) throw new Error('Docker not available');
		const container = docker.getContainer(containerId);
		try {
			if (action === 'start') await container.start();
			else if (action === 'stop') await container.stop();
			else await container.restart();
		} catch (e: any) {
			if (e?.statusCode === 304) { /* already in desired state */ }
			else if (e?.statusCode === 404 && (action === 'start' || action === 'restart')) { needsReconcile = true; }
			else if (e?.statusCode !== 304) throw e;
		}
	}
	if (needsReconcile) {
		await requireCM().applyTargetState();
	}

	return { appId, serviceName, action };
};

/**
 * Get connection health status
 * Used by: GET /v2/connection/health
 */
export const getConnectionHealth = async () => {
	if (!cloudSync) {
		return {
			status: 'offline',
			message: 'API binder not initialized',
		};
	}
	
	return cloudSync.getConnectionHealth();
};

/**
 * Trigger immediate target-state pull from cloud API
 * Used by: POST /v1/sync/pull
 */
export const pullTargetStateNow = async () => {
	if (!cloudSync) {
		throw new Error('Cloud sync not initialized');
	}

	return cloudSync.pullTargetStateNow(true);
};

/**
 * Provision agent with provisioning key
 * Used by: POST /v1/provision
 */
export const provisionDevice = async (config: {
	provisioningApiKey: string;
	deviceName?: string;
	deviceType?: string;
	apiEndpoint?: string;
	applicationId?: number;
}) => {
	logger?.infoSync('Provisioning agent', {
		component: LogComponents.agentManager,
		operation: 'provision',
		deviceName: config.deviceName,
		apiEndpoint: config.apiEndpoint
	});

	const result = await agentManager.provision(config);
	
	logger?.infoSync('Agent provisioned successfully', {
		component: LogComponents.agentManager,
		operation: 'provision',
		uuid: result.uuid,
		provisioned: result.provisioned
	});

	return {
		success: true,
		device: {
			uuid: result.uuid,
			deviceName: result.name,
			provisioned: result.provisioned,
			mqttBrokerUrl: result.mqttBrokerConfig ? `${result.mqttBrokerConfig.protocol}://${result.mqttBrokerConfig.host}:${result.mqttBrokerConfig.port}` : undefined
		}
	};
};

/**
 * Get provisioning status
 * Used by: GET /v1/provision/status
 */
export const getProvisionStatus = async () => {
	const agentInfo = agentManager.getAgentInfo();
	
	return {
		provisioned: agentInfo.provisioned,
		uuid: agentInfo.uuid,
		deviceName: agentInfo.name,
		apiEndpoint: agentInfo.apiEndpoint,
		hasProvisioningKey: !!agentInfo.provisioningApiKey,
		mqttConfigured: !!(agentInfo.mqttBrokerConfig?.username && agentInfo.mqttBrokerConfig?.password),
		mqttBrokerUrl: agentInfo.mqttBrokerConfig 
			? `${agentInfo.mqttBrokerConfig.protocol}://${agentInfo.mqttBrokerConfig.host}:${agentInfo.mqttBrokerConfig.port}` 
			: undefined
	};
};

/**
 * Deprovision agent
 * Used by: POST /v1/deprovision
 */
export const deprovisionDevice = async () => {
	logger?.infoSync('Deprovisioning agent', {
		component: LogComponents.agentManager,
		operation: 'deprovision'
	});

	await agentManager.reset();
	
	logger?.infoSync('Agent deprovisioned successfully', {
		component: LogComponents.agentManager,
		operation: 'deprovision'
	});
};

/**
 * Get all configured endpoints/devices
 * Used by: GET /v1/endpoints
 */
export const getEndpoints = async (protocol?: string, includeDataPoints = true) => {
	const { EndpointModel: EndpointModel } = await import('../db/models/endpoint.model.js');
	const { EndpointDataPointModel } = await import('../db/models/endpoint-data-points.model.js');
	const endpoints = await EndpointModel.getAll(protocol, includeDataPoints);
	const deviceHealth = adapterManager
		? await adapterManager.getAllDeviceStatuses(endpoints).catch(() => ({} as Record<string, any>))
		: {};
	const pointCounts = EndpointDataPointModel.countAll();

	return endpoints.map((endpoint: any) => {
		const health = deviceHealth[endpoint.name];
		return {
			...endpoint,
			pointCount: pointCounts.get(endpoint.id) ?? 0,
			...(health ? {
				health: {
					status: health.status,
					connected: health.connected,
					communicationQuality: health.communicationQuality,
					lastSeen: health.lastSeen,
					lastPoll: health.lastPoll,
					lastError: health.lastError,
					responseTimeMs: health.responseTimeMs,
				},
			} : {}),
		};
	});
};

/**
 * For Modbus, stamp metadata.fingerprint from the connection's physical
 * identity (host+port+slaveId, or serialPort+slaveId) — the same value
 * src/discovery/db.ts's existingByFingerprint match expects. Without this,
 * an endpoint created outside discovery (e.g. via the register-map editor)
 * has no fingerprint, so a later discovery rescan of the same slave can't
 * recognize it and creates a duplicate "<name>_slave_<N>" endpoint instead
 * of updating the existing one. Deterministic from the connection, so it's
 * safe to recompute (and overwrite any stale value) on every create/update.
 */
async function withModbusFingerprint(
	protocol: string,
	connection: Record<string, any>,
	metadata: Record<string, any> | undefined,
): Promise<Record<string, any> | undefined> {
	if (protocol !== 'modbus') return metadata;

	const slaveId = connection?.slaveId;
	const busId = connection?.type === 'rtu'
		? connection?.serialPort
		: connection?.host ? `${connection.host}:${connection.port || 502}` : undefined;

	if (slaveId === undefined || !busId) return metadata;

	return { ...metadata, fingerprint: generateModbusFingerprint(busId, slaveId) };
}

async function validateOpcuaIdentification(protocol: string, connection: Record<string, any>): Promise<void> {
	if (protocol !== 'opcua' || connection.deviceIdentification === undefined) return;
	const parsed = OPCUAConnectionSchema.safeParse(connection);
	if (!parsed.success) {
		throw Object.assign(new Error(`Invalid OPC UA identification configuration: ${parsed.error.message}`), { statusCode: 400 });
	}
	try {
		await browseOPCUAAddressSpace({
			endpointUrl: parsed.data.endpointUrl,
			securityMode: parsed.data.securityMode,
			securityPolicy: parsed.data.securityPolicy,
			certificateTrustMode: parsed.data.certificateTrustMode,
			expectedServerThumbprint: parsed.data.expectedServerThumbprint,
			username: parsed.data.username,
			password: parsed.data.password,
			identifierValidation: parsed.data.deviceIdentification,
		});
	} catch (error) {
		throw Object.assign(new Error(`OPC UA device identification validation failed: ${error instanceof Error ? error.message : String(error)}`), { statusCode: 400 });
	}
}

/**
 * Add a new endpoint via target state (persists across cloud sync cycles)
 * Used by: POST /v1/endpoints
 */
export const addEndpoint = async (body: {
	name: string;
	protocol: string;
	connection: Record<string, any>;
	poll_interval?: number;
	enabled?: boolean;
	data_points?: any[];
	metadata?: Record<string, any>;
	fingerprint?: string;
}) => {
	if (!configManager && !stateManager) throw new Error('Config manager not initialized');
	if (!body.name) throw new Error('name is required');
	if (!body.protocol) throw new Error('protocol is required');
	if (!body.connection) throw new Error('connection is required');
	await validateOpcuaIdentification(body.protocol, body.connection);

	const uuid = randomUUID();

	// For MQTT: derive auth.mqtt from connection credentials so
	// MqttFileAuthReconciler writes a passwd/ACL entry on reconcile.
	// Also promote the first data_point topic to connection.topic (the
	// reconciler uses it as the base ACL topic pattern).
	// If no topics were supplied, auto-generate the canonical topic:
	//   i/<encodedTenant>/a/<encodedAgent>/d/<encodedEndpoint>
	let mqttAuth: Record<string, any> | undefined;
	const resolvedConnection = { ...body.connection };
	let resolvedDataPoints = body.data_points ? [...body.data_points] : [];
	if (body.protocol === 'mqtt') {
		const username = body.connection?.username as string | undefined;
		const password = body.connection?.password as string | undefined;
		if (username && password) {
			mqttAuth = { username, passwordPlaintext: password, access: 2 };
		}
		// connection.topic drives the ACL pattern; fall back to first data_point,
		// then to canonical i/<tenant>/a/<agent>/d/<endpoint> when provisioned,
		// then to '#' (all topics) so the passwd entry is always written.
		if (!resolvedConnection.topic) {
			const firstTopic = body.data_points?.[0]?.topic as string | undefined;
			if (firstTopic) {
				resolvedConnection.topic = firstTopic;
			} else {
				const agentInfo = agentManager.getAgentInfo();
				const tenantId = agentInfo?.tenantId;
				const agentUuid = agentInfo?.uuid as string | undefined;
				if (tenantId && agentUuid) {
					const generatedTopic = `i/${encodeIfUuid(tenantId)}/a/${encodeIfUuid(agentUuid)}/d/${encodeIfUuid(uuid)}`;
					resolvedConnection.topic = generatedTopic;
					resolvedDataPoints = [{ topic: generatedTopic }];
				} else {
					resolvedConnection.topic = '#';
				}
			}
		}
	}

	const resolvedMetadata = await withModbusFingerprint(body.protocol, resolvedConnection, body.metadata);

	const newEndpoint = {
		id: uuid,
		uuid,
		name: body.name,
		protocol: body.protocol,
		connection: resolvedConnection,
		poll_interval: body.poll_interval ?? 5000,
		pollInterval: body.poll_interval ?? 5000,
		enabled: body.enabled !== false,
		...(mqttAuth ? { auth: { mqtt: mqttAuth } } : {}),
		...(resolvedMetadata ? { metadata: resolvedMetadata } : {}),
	};

	await applyConfigUpdate((config) => {
		if (!Array.isArray(config.endpoints)) config.endpoints = [];
		config.endpoints.push(newEndpoint as any);
	});

	// Write directly to the endpoints table so GET /v1/endpoints reflects the new
	// endpoint immediately. applyConfigUpdate only updates target state; the reconciler
	// that syncs target state → DB runs asynchronously and would otherwise leave the
	// table empty until the next reconciliation cycle.
	let savedEndpoint;
	try {
		savedEndpoint = await EndpointModel.upsert({
			uuid,
			fingerprint: body.fingerprint,
			name: body.name,
			protocol: body.protocol as any,
			connection: resolvedConnection,
			poll_interval: body.poll_interval ?? 5000,
			enabled: body.enabled !== false,
			data_points: resolvedDataPoints.length > 0 ? resolvedDataPoints : undefined,
			metadata: resolvedMetadata,
		});
	} catch (err) {
		if (err instanceof DuplicateEndpointConnectionError) {
			throw Object.assign(
				new Error(`${body.name || 'This endpoint'} is already configured as "${err.existing.name}"`),
				{ statusCode: 409 },
			);
		}
		throw err;
	}

	// Keep the devices table in step so this source's readings resolve to a
	// friendly name (not a raw "<name>-<uuid8>" string) in the Live/Dashboard
	// views immediately — normally only discovery does this (src/discovery/db.ts),
	// which a manually-added source (e.g. via the register-map editor) never runs.
	if (savedEndpoint) {
		try {
			await ProtocolDevicesModel.syncFromEndpoint(savedEndpoint);
		} catch {
			// Non-fatal: device rows will be created on the next discovery or poll cycle.
		}
	}

	logEvent({
		source: 'audit',
		category: 'lifecycle',
		severity: 'info',
		message: `Source created: ${body.name}`,
		actor: 'api',
		resource_type: 'endpoint',
		resource_id: uuid,
		metadata: { protocol: body.protocol, endpoint_name: body.name, enabled: newEndpoint.enabled },
	});

	return {
		uuid,
		name: body.name,
		protocol: body.protocol,
		enabled: newEndpoint.enabled,
		topic: newEndpoint.connection?.topic,
	};
};

/**
 * Update an endpoint (e.g. enable/disable) by UUID or name.
 * Updates the target state and lets reconcile apply the change.
 * Also writes to DB directly for immediate API response.
 * Used by: PATCH /v1/endpoints/:uuid
 */
export const updateEndpoint = async (uuidOrName: string, patch: { enabled?: boolean; poll_interval?: number }) => {
	const { EndpointModel } = await import('../db/models/endpoint.model.js');

	const ep = await EndpointModel.getByUuid(uuidOrName) ?? await EndpointModel.getByName(uuidOrName);

	if (!ep) {
		throw Object.assign(new Error(`Endpoint not found: ${uuidOrName}`), { statusCode: 404 });
	}

	// Update target state — reconcile will apply it to DB and adapters
	await applyConfigUpdate((config) => {
		if (!Array.isArray(config.endpoints)) return;
		const target = config.endpoints.find((e: any) => e.uuid === ep.uuid || e.id === ep.uuid);
		if (!target) return;
		if (patch.enabled !== undefined) target.enabled = patch.enabled;
		if (patch.poll_interval !== undefined) {
			target.poll_interval = patch.poll_interval;
			target.pollInterval = patch.poll_interval;
		}
	});

	// Also write directly to DB so GET /v1/endpoints reflects the change
	// immediately, without waiting for the reconciliation cycle.
	const updates: Record<string, any> = {};
	if (patch.enabled !== undefined) updates.enabled = patch.enabled;
	if (patch.poll_interval !== undefined) updates.poll_interval = patch.poll_interval;
	const result = await EndpointModel.update(ep.name, updates);

	if (patch.enabled !== undefined) {
		logEvent({
			source: 'audit',
			category: 'lifecycle',
			severity: 'info',
			message: `Endpoint ${patch.enabled ? 'enabled' : 'disabled'}: ${ep.name}`,
			actor: 'api',
			resource_type: 'endpoint',
			resource_id: ep.uuid,
			metadata: { protocol: ep.protocol, endpoint_name: ep.name },
		});
	}

	return { uuid: ep.uuid, name: ep.name, enabled: result?.enabled };
};

/**
 * Remove an endpoint by UUID via target state
 * Used by: DELETE /v1/endpoints/:uuid
 */
export const removeEndpoint = async (uuid: string) => {
	if (!configManager && !stateManager) throw new Error('Config manager not initialized');

	// Verify the endpoint exists before attempting removal
	const existing = await EndpointModel.getByUuid(uuid);
	if (!existing) {
		throw Object.assign(new Error(`Endpoint not found: ${uuid}`), { statusCode: 404 });
	}

	// Remove from target state config (keeps reconciler in sync)
	await applyConfigUpdate((config) => {
		if (Array.isArray(config.endpoints)) {
			config.endpoints = config.endpoints.filter((e: any) => e.uuid !== uuid && e.id !== uuid);
		}
	});

	// Remove directly from the endpoints table so GET /v1/endpoints reflects
	// the deletion immediately, without waiting for the reconciliation cycle.
	await EndpointModel.deleteByUuid(uuid);

	logEvent({
		source: 'audit',
		category: 'lifecycle',
		severity: 'info',
		message: `Endpoint removed: ${existing.name}`,
		actor: 'api',
		resource_type: 'endpoint',
		resource_id: uuid,
		metadata: { protocol: existing.protocol, endpoint_name: existing.name },
	});

	// Tell the live protocol adapter to drop this device now. Try targeted
	// removal first (disconnects only the deleted endpoint, leaves siblings
	// untouched); fall back to full protocol reload if targeted removal can't
	// find the endpoint in a running adapter.
	logger?.info(`[Endpoint] Attempting targeted removal of ${existing.name} (protocol=${existing.protocol})`);
	const removed = await adapterManager?.removeEndpointLive(existing.protocol, existing.name).catch((err) => {
		logger?.warn(`[Endpoint] Targeted removal failed for ${existing.name}: ${err}`);
		return false;
	});
	if (removed) {
		logger?.info(`[Endpoint] Targeted removal succeeded for ${existing.name} — no adapter restart`);
	} else {
		logger?.info(`[Endpoint] Targeted removal not possible for ${existing.name} — falling back to full ${existing.protocol} adapter reload`);
		adapterManager?.reloadAdapterGroup(existing.protocol).catch((err) => {
			logger?.warn(`[Endpoint] Full adapter reload failed for ${existing.protocol}: ${err}`);
		});
	}
	devicePublish?.reloadAllBindings().catch((err) => {
		logger?.warn('Failed to reload publish bindings after endpoint removal', err as Error);
	});
};

/**
 * Full replace of an endpoint — preserves UUID, updates all fields.
 * Used by: PUT /v1/endpoints/:uuid
 */
export const replaceEndpoint = async (
	uuid: string,
	body: {
		name: string;
		protocol: string;
		connection: Record<string, any>;
		poll_interval?: number;
		enabled?: boolean;
		data_points?: any[];
		metadata?: Record<string, any>;
		fingerprint?: string;
	},
) => {
	if (!configManager && !stateManager) throw new Error('Config manager not initialized');

	const existing = await EndpointModel.getByUuid(uuid);
	if (!existing) throw Object.assign(new Error(`Endpoint not found: ${uuid}`), { statusCode: 404 });

	const nameConflict = await EndpointModel.getByName(body.name);
	if (nameConflict && nameConflict.uuid !== uuid) {
		throw Object.assign(new Error(`A source named "${body.name}" already exists`), { statusCode: 409 });
	}
	const connectionConflict = await EndpointModel.findDuplicateConnection(body.protocol, body.connection, uuid);
	if (connectionConflict) {
		throw Object.assign(new Error(`${body.name} is already configured as "${connectionConflict.name}"`), { statusCode: 409 });
	}
	await validateOpcuaIdentification(body.protocol, body.connection);

	let mqttAuth: Record<string, any> | undefined;
	const resolvedConnection = { ...body.connection };
	const resolvedDataPoints = body.data_points ? [...body.data_points] : (existing.data_points ? [...existing.data_points] : []);

	if (body.protocol === 'mqtt') {
		const username = body.connection?.username as string | undefined;
		const password = body.connection?.password as string | undefined;
		if (username && password) {
			mqttAuth = { username, passwordPlaintext: password, access: 2 };
		}
		if (!resolvedConnection.topic) {
			const firstTopic = body.data_points?.[0]?.topic as string | undefined;
			resolvedConnection.topic = firstTopic ?? '#';
		}
	}

	const resolvedMetadata = await withModbusFingerprint(body.protocol, resolvedConnection, body.metadata);

	const updatedEndpoint = {
		id: uuid,
		uuid,
		name: body.name,
		protocol: body.protocol,
		connection: resolvedConnection,
		poll_interval: body.poll_interval ?? existing.poll_interval,
		pollInterval: body.poll_interval ?? existing.poll_interval,
		enabled: body.enabled !== undefined ? body.enabled : existing.enabled,
		...(mqttAuth ? { auth: { mqtt: mqttAuth } } : {}),
		...(resolvedMetadata ? { metadata: resolvedMetadata } : {}),
	};

	await applyConfigUpdate((config) => {
		if (!Array.isArray(config.endpoints)) config.endpoints = [];
		const idx = config.endpoints.findIndex((ep: any) => ep.uuid === uuid || ep.id === uuid);
		if (idx >= 0) {
			config.endpoints[idx] = updatedEndpoint as any;
		} else {
			config.endpoints.push(updatedEndpoint as any);
		}
	});

	const savedEndpoint = await EndpointModel.updateByUuid(uuid, {
		uuid,
		fingerprint: body.fingerprint,
		name: body.name,
		protocol: body.protocol as any,
		connection: resolvedConnection,
		poll_interval: body.poll_interval ?? existing.poll_interval,
		enabled: body.enabled !== undefined ? body.enabled : existing.enabled,
		data_points: resolvedDataPoints.length > 0 ? resolvedDataPoints : undefined,
		metadata: resolvedMetadata,
	});
	if (!savedEndpoint) throw Object.assign(new Error(`Endpoint not found: ${uuid}`), { statusCode: 404 });

	// See addEndpoint() — keeps the devices table (and friendly-name resolution
	// in the Live/Dashboard views) in step with a register-map edit too.
	if (savedEndpoint) {
		try {
			await ProtocolDevicesModel.syncFromEndpoint({
				...savedEndpoint,
				data_points: resolvedDataPoints.length > 0 ? resolvedDataPoints : existing.data_points,
			});
		} catch {
			// Non-fatal: device rows will be synced on the next discovery or poll cycle.
		}
	}

	if (existing.name !== body.name) {
		devicePublish?.reloadAllBindings().catch((err) => {
			logger?.warn('Failed to reload publish bindings after endpoint rename', err as Error);
		});
	}

	logEvent({
		source: 'audit',
		category: 'lifecycle',
		severity: 'info',
		message: `Source updated: ${body.name}`,
		actor: 'api',
		resource_type: 'endpoint',
		resource_id: uuid,
		metadata: { protocol: body.protocol, endpoint_name: body.name, previous_name: existing.name !== body.name ? existing.name : undefined },
	});

	return { uuid, name: body.name, protocol: body.protocol, enabled: updatedEndpoint.enabled };
};

/**
 * Remove all endpoints from target state
 * Used by: DELETE /v1/endpoints
 */
export const removeAllEndpoints = async () => {
	if (!configManager && !stateManager) throw new Error('Config manager not initialized');

	let removed = 0;
	await applyConfigUpdate((config) => {
		removed = Array.isArray(config.endpoints) ? config.endpoints.length : 0;
		config.endpoints = [];
	});

	if (removed > 0) {
		logEvent({
			source: 'audit',
			category: 'lifecycle',
			severity: 'info',
			message: `All sources removed (${removed} total)`,
			actor: 'api',
			resource_type: 'endpoint',
			metadata: { removed_count: removed },
		});
	}

	return { removed };
};

/** Trigger a one-off MQTT auth file reconciliation after local user changes. */
export const reconcileMqttAuth = async (): Promise<void> => {
	if (configManager) await configManager.reconcileMqttAuth();
};

/**
 * Get all protocol devices from the devices table
 * Used by: GET /v1/devices
 *
 * Backfills device.metadata.objectName from the live endpoint record for any
 * device row that predates this field (device.metadata is only written by
 * syncFromEndpoint() on endpoint create/update, so a device provisioned before
 * that field existed won't have it until its endpoint happens to change again).
 */
export const getDevices = async (protocol?: string) => {
	const { DeviceModel } = await import('../db/models/device.model.js');
	const { EndpointModel } = await import('../db/models/endpoint.model.js');

	const devices = await DeviceModel.getAll(protocol);
	if (devices.length === 0) return devices;

	const endpoints = await EndpointModel.getAll(protocol);
	const objectNameByEndpointId = new Map<number, string>();
	for (const endpoint of endpoints) {
		const objectName = endpoint.metadata?.objectName;
		if (typeof objectName === 'string' && endpoint.id !== undefined) {
			objectNameByEndpointId.set(endpoint.id, objectName);
		}
	}

	return devices.map((device) => {
		if (device.metadata?.objectName) return device;
		const objectName = objectNameByEndpointId.get(device.endpoint_id);
		return objectName ? { ...device, metadata: { ...device.metadata, objectName } } : device;
	});
};

/**
 * Enable/disable a device (and cascade to its parent endpoint when it's a
 * genuine 1:1 device — see DeviceModel.setEnabled for why).
 * Used by: PATCH /v1/devices/:uuid
 */
export const setDeviceEnabled = async (uuid: string, enabled: boolean) => {
	const { DeviceModel } = await import('../db/models/device.model.js');
	const device = await DeviceModel.setEnabled(uuid, enabled);
	if (!device) throw Object.assign(new Error(`Device not found: ${uuid}`), { statusCode: 404 });
	return device;
};

/**
 * Remove a cached device row (reappears on next discovery if the endpoint
 * is still reachable).
 * Used by: DELETE /v1/devices/:uuid
 */
export const deleteDevice = async (uuid: string) => {
	const { DeviceModel } = await import('../db/models/device.model.js');
	const removed = await DeviceModel.deleteByUuid(uuid);
	if (!removed) throw Object.assign(new Error(`Device not found: ${uuid}`), { statusCode: 404 });
};

export const getDevice = async (uuid: string) => {
	const { DeviceModel } = await import('../db/models/device.model.js');
	return DeviceModel.getByUuid(uuid);
};

export const updateDevice = async (uuid: string, fields: { metadata?: Record<string, any>; assetPath?: string | null }) => {
	const { DeviceModel } = await import('../db/models/device.model.js');
	const device = await DeviceModel.updateDevice(uuid, fields);
	if (!device) throw Object.assign(new Error(`Device not found: ${uuid}`), { statusCode: 404 });
	return device;
};

/**
 * Publish control: list publishers
 */
export const listPublishDestinations = async (includeDisabled: boolean = true) => {
	const destinations = PublishDestinationsModel.getAll(includeDisabled);
	const healthMap = devicePublish?.getDestinationHealthMap();
	return destinations.map((d) => ({
		...d,
		connected: healthMap?.get(d.id!) ?? null,
	}));
};

/**
 * Publish control: create publisher
 */
export const createPublisher = async (body: {
	name: string;
	type: string;
	config_json?: Record<string, unknown>;
	enabled?: boolean;
	use_for_commands?: boolean;
}) => {
	if (!body?.name || !body?.type) {
		throw new Error('name and type are required');
	}

	const created = PublishDestinationsModel.create({
		name: body.name,
		type: body.type,
		config_json: body.config_json ?? null,
		enabled: body.enabled !== false,
		use_for_commands: body.use_for_commands ?? false,
	});

	if (!created) {
		throw new Error('Failed to create publisher');
	}

	if (devicePublish) {
		devicePublish.reloadAllBindings().catch((err) => {
			logger?.warnSync('Failed to reload publish bindings after creating destination', {
				error: err instanceof Error ? err.message : String(err),
			});
		});
	} else {
		logger?.warnSync('[publish-destination] devicePublish is not initialized — bindings will not reload until agent restart');
	}

	logEvent({
		source: 'audit',
		category: 'lifecycle',
		severity: 'info',
		message: `Destination created: ${body.name}`,
		actor: 'api',
		resource_type: 'destination',
		resource_id: String(created.id),
		metadata: { type: body.type, destination_name: body.name, enabled: created.enabled },
	});

	return created;
};

/**
 * Publish control: update publisher
 */
export const updatePublisher = async (id: number, body: {
	name?: string;
	type?: string;
	config_json?: Record<string, unknown> | null;
	enabled?: boolean;
	use_for_commands?: boolean;
}) => {
	const existing = PublishDestinationsModel.getById(id);
	if (!existing) {
		throw Object.assign(new Error(`Publisher not found: ${id}`), { statusCode: 404 });
	}

	const updated = PublishDestinationsModel.update(id, body);
	if (!updated) {
		throw new Error(`Failed to update publisher: ${id}`);
	}

	devicePublish?.reloadAllBindings().catch((err) => {
		logger?.warnSync('Failed to reload publish bindings after updating destination', {
			error: err instanceof Error ? err.message : String(err),
		});
	});

	logEvent({
		source: 'audit',
		category: 'lifecycle',
		severity: 'info',
		message: `Destination updated: ${updated.name}`,
		actor: 'api',
		resource_type: 'destination',
		resource_id: String(id),
		metadata: { type: updated.type, destination_name: updated.name },
	});

	return updated;
};

/**
 * Publish control: delete destination
 */
export const deletePublisher = async (id: number) => {
	const existing = PublishDestinationsModel.getById(id);
	const deleted = PublishDestinationsModel.delete(id);
	if (!deleted) {
		throw Object.assign(new Error(`Destination not found: ${id}`), { statusCode: 404 });
	}

	devicePublish?.reloadAllBindings().catch((err) => {
		logger?.warnSync('Failed to reload publish bindings after deleting destination', {
			error: err instanceof Error ? err.message : String(err),
		});
	});

	logEvent({
		source: 'audit',
		category: 'lifecycle',
		severity: 'info',
		message: `Destination removed: ${existing?.name ?? String(id)}`,
		actor: 'api',
		resource_type: 'destination',
		resource_id: String(id),
		metadata: { type: existing?.type, destination_name: existing?.name },
	});

	return { deleted: true };
};

/**
 * Publish control: list subscriptions (optionally filtered by publish_destination_id)
 */
export const listPublishSubscriptions = async (publishDestinationId?: number, includeDisabled: boolean = true) => {
	if (publishDestinationId !== undefined) {
		return PublishSubscriptionsModel.getByPublishDestinationId(publishDestinationId, includeDisabled);
	}

	return PublishSubscriptionsModel.getAll(includeDisabled);
};

// Destination types with no per-topic column to route into — 'iotistica' always
// publishes on the agent's own structured MQTT topic regardless of what's stored,
// while 'influxdb' (optional measurement name) and 'timescaledb' (writes straight
// into the readings table by metric name) simply have nothing to route on.
const TOPIC_OPTIONAL_DESTINATION_TYPES = new Set(['iotistica', 'influxdb', 'timescaledb', 'socket', 'databricks', 'noop']);

/**
 * Publish control: create subscription
 */
export const createPublishSubscription = async (body: {
	publish_destination_id: number;
	topics?: string[];
	route_json?: Record<string, unknown> | null;
	payload_format?: 'custom' | 'tags' | 'ecp' | 'ml';
	compression?: 'json' | 'json+deflate' | null;
	ml_dataset_id?: string | null;
	enabled?: boolean;
}) => {
	if (!body || !Number.isFinite(body.publish_destination_id)) {
		throw new Error('publish_destination_id is required');
	}

	const destination = PublishDestinationsModel.getById(body.publish_destination_id);
	if (!destination) {
		throw Object.assign(new Error(`Destination not found: ${body.publish_destination_id}`), { statusCode: 404 });
	}

	const format = body.payload_format || 'custom';
	if (format !== 'custom' && format !== 'tags' && format !== 'ecp' && format !== 'ml') {
		throw new Error(`Invalid payload_format: ${format}`);
	}

	const VALID_COMPRESSIONS = ['json', 'json+deflate'];
	if (body.compression != null && !VALID_COMPRESSIONS.includes(body.compression)) {
		throw new Error(`Invalid compression: ${body.compression}. Supported: ${VALID_COMPRESSIONS.join(', ')}`);
	}

	if (body.route_json?.minIntervalMs !== undefined && body.route_json.minIntervalMs !== null) {
		const minInterval = body.route_json.minIntervalMs;
		if (typeof minInterval !== 'number' || !Number.isFinite(minInterval) || minInterval < 0) {
			throw new Error('route_json.minIntervalMs must be a non-negative number');
		}
	}

	if (!TOPIC_OPTIONAL_DESTINATION_TYPES.has(destination.type)) {
		const destinationTopic = typeof body.route_json?.topic === 'string' ? body.route_json.topic.trim() : '';
		if (!destinationTopic) {
			throw new Error('route_json.topic is required for external destinations');
		}
	}

	const mlDatasetId = body.ml_dataset_id ?? null;
	if (mlDatasetId) {
		if (format !== 'ml') {
			throw new Error('ml_dataset_id can only be used with payload_format "ml"');
		}
		const dataset = MlDatasetModel.getByIdUnscoped(mlDatasetId);
		if (!dataset) {
			throw Object.assign(new Error(`Dataset not found: ${mlDatasetId}`), { statusCode: 404 });
		}
	}

	const created = PublishSubscriptionsModel.create({
		publish_destination_id: body.publish_destination_id,
		topics: body.topics ?? [],
		route_json: (body.route_json as any) ?? null,
		payload_format: format,
		compression: (body.compression as any) ?? null,
		ml_dataset_id: mlDatasetId,
		enabled: body.enabled !== false,
	});

	if (!created) {
		throw new Error('Failed to create publish subscription');
	}

	if (devicePublish) {
		devicePublish.reloadAllBindings().catch((err) => {
			logger?.warnSync('Failed to reload publish bindings after creating subscription', {
				error: err instanceof Error ? err.message : String(err),
			});
		});
	} else {
		logger?.warnSync('[publish-subscription] devicePublish is not initialized — bindings will not reload until agent restart');
	}

	return created;
};

/**
 * Publish control: update subscription
 */
export const updatePublishSubscription = async (id: number, body: {
	publish_destination_id?: number;
	topics?: string[];
	route_json?: Record<string, unknown> | null;
	payload_format?: 'custom' | 'tags' | 'ecp' | 'ml';
	compression?: 'json' | 'json+deflate' | null;
	ml_dataset_id?: string | null;
	enabled?: boolean;
}) => {
	const existing = PublishSubscriptionsModel.getById(id);
	if (!existing) {
		throw Object.assign(new Error(`Publish subscription not found: ${id}`), { statusCode: 404 });
	}

	let destination = existing.publish_destination_id ? PublishDestinationsModel.getById(existing.publish_destination_id) : null;
	if (body.publish_destination_id !== undefined) {
		destination = PublishDestinationsModel.getById(body.publish_destination_id);
		if (!destination) {
			throw Object.assign(new Error(`Destination not found: ${body.publish_destination_id}`), { statusCode: 404 });
		}
	}

	if (!destination) {
		throw Object.assign(new Error(`Destination not found: ${existing.publish_destination_id}`), { statusCode: 404 });
	}

	if (body.payload_format !== undefined) {
		const format = body.payload_format;
		if (format !== 'custom' && format !== 'tags' && format !== 'ecp' && format !== 'ml') {
			throw new Error(`Invalid payload_format: ${format}`);
		}
	}

	const VALID_COMPRESSIONS = ['json', 'json+deflate'];
	if (body.compression != null && !VALID_COMPRESSIONS.includes(body.compression)) {
		throw new Error(`Invalid compression: ${body.compression}. Supported: ${VALID_COMPRESSIONS.join(', ')}`);
	}

	if (body.route_json?.minIntervalMs !== undefined && body.route_json.minIntervalMs !== null) {
		const minInterval = body.route_json.minIntervalMs;
		if (typeof minInterval !== 'number' || !Number.isFinite(minInterval) || minInterval < 0) {
			throw new Error('route_json.minIntervalMs must be a non-negative number');
		}
	}

	if (!TOPIC_OPTIONAL_DESTINATION_TYPES.has(destination.type)) {
		const effectiveRoute = body.route_json !== undefined ? body.route_json : (existing.route_json as Record<string, unknown> | null | undefined);
		const destinationTopic = typeof effectiveRoute?.topic === 'string' ? effectiveRoute.topic.trim() : '';
		if (!destinationTopic) {
			throw new Error('route_json.topic is required for external destinations');
		}
	}

	if (body.ml_dataset_id !== undefined) {
		const effectiveFormat = body.payload_format ?? existing.payload_format;
		const mlDatasetId = body.ml_dataset_id;
		if (mlDatasetId) {
			if (effectiveFormat !== 'ml') {
				throw new Error('ml_dataset_id can only be used with payload_format "ml"');
			}
			const dataset = MlDatasetModel.getByIdUnscoped(mlDatasetId);
			if (!dataset) {
				throw Object.assign(new Error(`Dataset not found: ${mlDatasetId}`), { statusCode: 404 });
			}
		}
	}

	const updated = PublishSubscriptionsModel.update(id, body as any);
	if (!updated) {
		throw new Error(`Failed to update publish subscription: ${id}`);
	}

	devicePublish?.reloadAllBindings().catch((err) => {
		logger?.warnSync('Failed to reload publish bindings after updating subscription', {
			error: err instanceof Error ? err.message : String(err),
		});
	});

	return updated;
};

/**
 * Publish control: delete subscription
 */
export const deletePublishSubscription = async (id: number) => {
	const deleted = PublishSubscriptionsModel.delete(id);
	if (!deleted) {
		throw Object.assign(new Error(`Publish subscription not found: ${id}`), { statusCode: 404 });
	}

	devicePublish?.reloadAllBindings().catch((err) => {
		logger?.warnSync('Failed to reload publish bindings after deleting subscription', {
			error: err instanceof Error ? err.message : String(err),
		});
	});

	return { deleted: true };
};

/**
 * Factory reset agent - complete data wipe
 * Used by: POST /v1/factory-reset
 */
export const factoryResetDevice = async () => {
	logger?.warnSync('Factory reset requested', {
		component: LogComponents.agentManager,
		operation: 'factoryReset',
		warning: 'This will delete all apps, services, and data'
	});

	await agentManager.factoryReset();
	
	logger?.warnSync('Factory reset completed', {
		component: LogComponents.agentManager,
		operation: 'factoryReset'
	});
};

/**
 * Return all metric names the user could plausibly add anomaly rules for.
 * Merges three sources so the admin UI can show an informed autocomplete:
 *   - observed — every metric ever seen by this agent (primary, from SQLite catalog)
 *   - system   — always-available system metrics seeded as defaults
 *   - endpoint — data-point names from configured endpoints not yet seen in live data
 * Each entry carries a `configured` flag so the UI can highlight gaps.
 * Used by: GET /v1/anomaly/points
 */
// Metric name alone isn't unique across devices — some sources (e.g. OPC-UA's
// bare field names, "hc_valve" reported identically by every AHU) reuse the
// same name across many physically different devices. Every source below
// must key its rows by (name, deviceId), or every device's occurrence of a
// shared name collapses into one row, discarding which devices report it —
// the same fix already applied to AnomalyDetectionService's observedMetrics.
function anomalyMetricResultKey(name: string, sourceId?: string): string {
	return `${name}::${sourceId ?? ''}`;
}

export const getAvailableAnomalyMetrics = async (): Promise<
	Array<{
		name: string;
		sourceId?: string;
		sourceName?: string;
		source: 'live';
		score?: number;
		deviceState?: string;
		unit?: string;
		configured: boolean;
		endpointName?: string;
		protocol?: string;
	}>
> => {
	const configuredNames = new Set(anomalyService?.getConfig().metrics.map((m: any) => m.name) ?? []);
	const results = new Map<
		string,
		{
			name: string;
			sourceId?: string;
			sourceName?: string;
			source: 'live';
			score?: number;
			deviceState?: string;
			unit?: string;
			configured: boolean;
			endpointName?: string;
			protocol?: string;
		}
	>();

	// Load endpoints and devices up front — used to annotate live metrics with
	// a human-readable name (see below). Two separate lookups, not a fallback
	// chain: a reading's deviceId is either the owning ENDPOINT's own uuid
	// (BACnet/Modbus — resolveEnrichedDeviceName in src/plugins/index.ts uses
	// the endpoint's uuid directly when a reading carries no device-level
	// identity of its own) or a real per-DEVICE uuid from the `devices` table
	// (OPC-UA, where one endpoint can span many physical devices) — each
	// entry's deviceId only ever matches one of the two, by construction.
	let endpoints: any[] = [];
	const endpointById = new Map<string, string>();
	try {
		const { EndpointModel } = await import('../db/models/endpoint.model.js');
		endpoints = await EndpointModel.getAll();
		for (const ep of endpoints) {
			// Key by UUID — metric names contain UUIDs, not integer row IDs.
			const uuid = ep.uuid ? String(ep.uuid).toLowerCase() : undefined;
			if (!uuid) continue;
			let meta: Record<string, unknown> | undefined;
			try { meta = typeof ep.metadata === 'string' ? JSON.parse(ep.metadata) : ep.metadata; } catch { /* ignore */ }
			const displayName: string = (meta?.objectName as string | undefined) || String(ep.name ?? uuid);
			endpointById.set(uuid, displayName);
		}
	} catch {
		// non-fatal
	}
	const deviceById = new Map<string, string>();
	try {
		const { DeviceModel } = await import('../db/models/device.model.js');
		for (const d of await DeviceModel.getAll()) {
			if (d.uuid) deviceById.set(d.uuid.toLowerCase(), d.name);
		}
	} catch {
		// non-fatal
	}

	// 1. Persistent metric catalog — every metric the agent has ever observed.
	//    This is the primary source; falls back gracefully if service unavailable.
	if (anomalyService) {
		for (const observed of anomalyService.getObservedMetrics()) {
			if (!observed.name?.trim()) continue;
			results.set(anomalyMetricResultKey(observed.name, observed.sourceId), {
				name: observed.name,
				sourceId: observed.sourceId,
				source: 'live',
				unit: observed.unit,
				configured: configuredNames.has(observed.name),
				protocol: observed.protocol,
			});
		}

		// Overlay live anomaly scores and deviceState on top of catalog entries.
		for (const { metricName, deviceState, sourceId, score } of anomalyService.getTrackedMetrics()) {
			const key = anomalyMetricResultKey(metricName, sourceId);
			const existing = results.get(key);
			if (existing) {
				existing.score = score;
				existing.deviceState = deviceState;
			} else {
				results.set(key, {
					name: metricName,
					sourceId,
					source: 'live',
					score,
					deviceState,
					configured: configuredNames.has(metricName),
				});
			}
		}
	}

	// Annotate live metrics with a human-readable name via deviceId.
	// AnomalyFeed now records metrics under their normalized name (no
	// embedded UUID — see src/publish/anomaly/feed.ts) paired with the
	// metric's real per-device UUID as deviceId, so that's the reliable join
	// key; the metric name itself never carries one to scan for.
	//
	// Check endpointById first, not deviceById: for a 1:1 protocol (BACnet/
	// Modbus/MQTT) a device's own uuid in the `devices` table is literally
	// the SAME value as its endpoint's uuid (DeviceModel.syncFromEndpoint()
	// sets it to endpoint.uuid for these), so both maps have an entry for
	// the same key — and endpointById's name is the richer one (prefers the
	// discovery-captured objectName, e.g. "RTU-1 Controller", over the raw
	// sanitized config name devices.name stores, e.g. "rtu_1_controller_1001").
	// deviceById is only actually needed — and only ever matches — for a
	// multi-device endpoint (OPC-UA), where a device's own uuid is genuinely
	// distinct from its parent endpoint's uuid and endpointById has no entry
	// for it at all.
	for (const entry of results.values()) {
		if (!entry.sourceId) continue;
		const key = entry.sourceId.toLowerCase();
		const name = endpointById.get(key) ?? deviceById.get(key);
		if (name) entry.endpointName = name;
	}

	// No fallback source for configured-but-never-observed data points: a
	// point that has never actually flowed through the live pipeline has no
	// real normalized name on record anywhere (normalization only runs on
	// live readings, src/points/interceptor.ts) — showing it under its
	// raw, un-normalized config name would be exactly the kind of invented
	// placeholder identity this catalog must not produce. If a configured
	// point has no entry here, that's the honest state: it hasn't reported
	// live data (yet, or possibly ever), and the UI's existing "No metrics
	// flowing yet — enter a name manually" empty state already covers it.

	return Array.from(results.values()).sort((a, b) => a.name.localeCompare(b.name) || (a.sourceId ?? '').localeCompare(b.sourceId ?? ''));
};

/**
 * Persist the current in-memory anomaly config back to the local target state.
 * This is the key piece that makes standalone mode work: changes saved via the
 * admin UI survive agent restarts and are used as the local source of truth when
 * no cloud reconciliation is available.
 *
 * When the agent IS provisioned and the cloud later pushes a new target state,
 * the cloud config wins (standard reconciliation behaviour — by design).
 */
export const persistAnomalyConfig = async (config: Record<string, unknown>): Promise<void> => {
	await applyConfigUpdate((targetConfig) => {
		targetConfig.anomalyDetection = config;
	});
};

/**
 * Delete all anomaly baselines from SQLite and reset in-memory buffers.
 * Used by: DELETE /v1/anomaly/baselines
 */
export const clearAnomalyBaselines = (): number => {
	try {
		const db = getDatabase();
		const result = db.prepare('DELETE FROM anomaly_baselines').run();
		anomalyService?.clearBaselines?.();
		return result.changes as number;
	} catch {
		return 0;
	}
};

/**
 * Delete all schema-drift baselines from SQLite and reset every endpoint's
 * in-memory drift state. Used by: DELETE /v1/schema-drift/baselines
 */
export const clearSchemaDriftBaselines = async (): Promise<number> => {
	try {
		const { SchemaDriftModel } = await import('../db/models/schema-drift.model.js');
		const deleted = SchemaDriftModel.clearAllBaselines();
		devicePublish?.clearSchemaDriftBaselines();
		return deleted;
	} catch {
		return 0;
	}
};

/**
 * Applies a drift_options change to the already-running agent, without
 * requiring a restart. Fire-and-forget (mirrors reloadAllBindings's call
 * style above) — the Pro package's dynamic import shouldn't block the
 * PATCH response. Used by: PATCH /v1/protocol-outputs/:protocol/drift and
 * PATCH /v1/protocol-outputs/drift.
 */
export const reconfigureSchemaDrift = async (protocol: string, driftOptions: DriftOptions | undefined): Promise<void> => {
	devicePublish?.reconfigureSchemaDrift(protocol, driftOptions).catch((err) => {
		logger?.warnSync('Failed to live-reconfigure schema drift', {
			protocol,
			error: err instanceof Error ? err.message : String(err),
		});
	});
};

export const reloadDriftRules = (): void => {
	devicePublish?.reloadDriftRules();
};

/**
 * Query stored anomaly baselines from SQLite
 * Used by: GET /v1/anomaly/baselines
 */
export const getAnomalyBaselines = (metric?: string, limit: number = 100): any[] => {
	try {
		const db = getDatabase();
		const cap = Math.min(limit, 500);
		if (metric) {
			// Substring match: the admin UI's "Filter by metric..." box is a friendly
			// partial-text search (e.g. "rtu"), but the stored metric column is the full
			// UUID-prefixed name (e.g. "{agentUuid}_{deviceUuid}_rtu_1_space_temp"), so an
			// exact match here would never hit — always returning zero rows for any
			// realistic search term. Escape SQL LIKE wildcards in the user's input so a
			// literal "%" or "_" in a metric name doesn't get treated as a pattern.
			const escaped = metric.replace(/[%_]/g, (ch) => `\\${ch}`);
			return db.prepare(
				`SELECT metric, device_id, device_state, time_slot, mean, std_dev, median, mad,
				        sample_count, calculated_at
				   FROM anomaly_baselines
				  WHERE metric LIKE ? ESCAPE '\\'
				  ORDER BY calculated_at DESC
				  LIMIT ?`,
			).all(`%${escaped}%`, cap) as any[];
		}
		return db.prepare(
			`SELECT metric, device_id, device_state, time_slot, mean, std_dev, median, mad,
			        sample_count, calculated_at
			   FROM anomaly_baselines
			  ORDER BY calculated_at DESC
			  LIMIT ?`,
		).all(cap) as any[];
	} catch {
		return [];
	}
};

/**
 * Run device discovery
 * @param options Discovery options
 * @returns Array of discovered devices
 */
export async function runDiscovery(options: {
	trigger: 'manual' | 'first_boot' | 'scheduled' | 'config-change';
	protocols?: string[];
	validate?: boolean;
	forceRun?: boolean;
	skipDbWrites?: boolean;
	optionOverrides?: Record<string, Record<string, any>>;
	prune?: boolean;
	pruneDryRun?: boolean;
}): Promise<any[]> {
	if (!discoveryService) {
		throw new Error('DiscoveryService not initialized');
	}
	return discoveryService.runDiscovery({
		...options,
		protocols: options.protocols as any,
	});
}

/**
 * Run discovery and resolve with prune results alongside the discovered devices —
 * runDiscovery() only returns the device array (several other callers depend on
 * that exact shape), so prune counts ride along on the discovery-complete event
 * that runDiscovery() already emits for savedCount/skippedCount.
 */
export async function runDiscoveryWithPruneResult(options: {
	trigger: 'manual' | 'first_boot' | 'scheduled' | 'config-change';
	protocols?: string[];
	validate?: boolean;
	forceRun?: boolean;
	skipDbWrites?: boolean;
	optionOverrides?: Record<string, Record<string, any>>;
	prune?: boolean;
	pruneDryRun?: boolean;
}): Promise<{
	devices: any[];
	prunedCount: number;
	prunedDevices?: Array<{ name: string; protocol: string }>;
	pruneDryRun?: boolean;
}> {
	if (!discoveryService) {
		throw new Error('DiscoveryService not initialized');
	}

	let pruneResult: { prunedCount: number; prunedDevices?: Array<{ name: string; protocol: string }>; pruneDryRun?: boolean } = {
		prunedCount: 0,
	};
	const onComplete = (payload: any) => {
		pruneResult = {
			prunedCount: payload.prunedCount ?? 0,
			prunedDevices: payload.prunedDevices,
			pruneDryRun: payload.pruneDryRun,
		};
	};
	discoveryService.once('discovery-complete', onComplete);

	try {
		const devices = await discoveryService.runDiscovery({
			...options,
			protocols: options.protocols as any,
		});
		try {
			const { DiscoveryBlocklistModel } = await import('../db/models/discovery-blocklist.model.js');
			const blocked = DiscoveryBlocklistModel.getFingerprints();
			for (const d of devices) {
				(d as any).blocked = blocked.has(d.fingerprint);
			}
		} catch { /* non-fatal */ }
		return { devices, ...pruneResult };
	} finally {
		discoveryService.off('discovery-complete', onComplete);
	}
}

/**
 * Browse OPC UA address space and return full tree nodes for UI tag browser.
 */
export async function browseOPCUAAddressSpace(options: OPCUABrowseRequest) {
	if (!discoveryService) {
		throw new Error('DiscoveryService not initialized');
	}

	return discoveryService.browseOPCUAAddressSpace(options);
}

export async function previewOPCUADevices(options: OPCUABrowseRequest, strategy: DeviceCandidateStrategy, sourceUuid?: string) {
	if (!discoveryService) throw new Error('DiscoveryService not initialized');
	if (sourceUuid) {
		const source = await EndpointModel.getByUuid(sourceUuid);
		if (source?.protocol !== 'opcua') {
			throw Object.assign(new Error('OPC UA source not found'), { statusCode: 404 });
		}
		if (source.connection.endpointUrl !== options.endpointUrl) {
			throw Object.assign(new Error('Save the changed OPC UA endpoint URL before previewing existing device identities'), { statusCode: 409 });
		}
	}
	const snapshot = await discoveryService.snapshotOPCUAAddressSpace(
		options, strategy.type === 'identifier' ? strategy.identifierPath : undefined,
	);
	const { candidates } = generateDeviceCandidates(snapshot, strategy);
	const previews = sourceUuid
		? new DeviceResolutionStore(getDatabase()).preview(sourceUuid, candidates)
		: previewDeviceResolution('unsaved-source', candidates, []);
	const points = resolveConfirmedDevicePoints(snapshot.points.map(point => point.address), previews);
	return { candidates: previews, unassignedPointAddresses: points.unassignedPointAddresses, pointCount: snapshot.points.length };
}

/**
 * Discovery rules: list all rules
 */
export const listDiscoveryRules = async () => {
	const { DiscoveryRuleModel } = await import('../db/models/discovery-rule.model.js');
	return DiscoveryRuleModel.getAll();
};

/**
 * Discovery rules: create a rule
 */
export const createDiscoveryRule = async (body: {
	name: string;
	protocol: string;
	interval_seconds?: number;
	enabled?: boolean;
	auto_enable?: boolean;
	target_json?: Record<string, any> | null;
	params_json?: Record<string, any> | null;
}) => {
	if (!body.name) throw new Error('name is required');
	if (!body.protocol) throw new Error('protocol is required');

	const { DiscoveryRuleModel } = await import('../db/models/discovery-rule.model.js');
	const rule = DiscoveryRuleModel.create({
		name: body.name,
		protocol: body.protocol,
		interval_seconds: body.interval_seconds ?? 3600,
		enabled: body.enabled !== false,
		auto_enable: body.auto_enable === true,
		target_json: body.target_json ?? null,
		params_json: body.params_json ?? null,
	});

	logger?.infoSync('Discovery rule created', {
		component: LogComponents.deviceApi,
		ruleUuid: rule.uuid,
		name: rule.name,
		protocol: rule.protocol,
	});

	return rule;
};

/**
 * Discovery rules: update a rule
 */
export const updateDiscoveryRule = async (uuid: string, body: {
	name?: string;
	protocol?: string;
	interval_seconds?: number;
	enabled?: boolean;
	auto_enable?: boolean;
	target_json?: Record<string, any> | null;
	params_json?: Record<string, any> | null;
}) => {
	const { DiscoveryRuleModel } = await import('../db/models/discovery-rule.model.js');
	const existing = DiscoveryRuleModel.getByUuid(uuid);
	if (!existing) {
		throw Object.assign(new Error(`Discovery rule not found: ${uuid}`), { statusCode: 404 });
	}

	// next_run_at is otherwise only recomputed when a run finishes (rules-scheduler.ts),
	// using whatever interval_seconds was true at that moment — so editing the interval
	// (or re-enabling a rule) left the old schedule frozen in place until one more run
	// fired under the stale interval. Recompute it here whenever the effective schedule
	// actually changes, so the new interval/enable state takes effect immediately.
	const intervalChanged = body.interval_seconds !== undefined && body.interval_seconds !== existing.interval_seconds;
	const reEnabled = body.enabled === true && existing.enabled === false;
	const patch: typeof body & { next_run_at?: string } = { ...body };
	if (intervalChanged || reEnabled) {
		const effectiveInterval = body.interval_seconds ?? existing.interval_seconds;
		patch.next_run_at = new Date(Date.now() + effectiveInterval * 1000).toISOString();
	}

	const rule = DiscoveryRuleModel.update(uuid, patch);

	logger?.infoSync('Discovery rule updated', {
		component: LogComponents.deviceApi,
		ruleUuid: uuid,
	});

	return rule;
};

/**
 * Discovery rules: delete a rule
 */
export const deleteDiscoveryRule = async (uuid: string) => {
	if (discoveryRulesScheduler) {
		try {
			discoveryRulesScheduler.pauseRule(uuid);
			logger?.info(`[Discovery] Aborted in-flight browse for rule ${uuid} before delete`);
		} catch {
			logger?.debug(`[Discovery] Rule ${uuid} was not running — delete proceeds without abort`);
		}
	}

	const { DiscoveryRuleModel } = await import('../db/models/discovery-rule.model.js');
	const deleted = DiscoveryRuleModel.delete(uuid);
	if (!deleted) {
		throw Object.assign(new Error(`Discovery rule not found: ${uuid}`), { statusCode: 404 });
	}

	// Best-effort: clean up run history. Wrapped so a missing table doesn't fail the delete.
	try {
		const { DiscoveryRunModel } = await import('../db/models/discovery-run.model.js');
		DiscoveryRunModel.deleteByRule(uuid);
	} catch {
		// ignore
	}

	logger?.infoSync('Discovery rule deleted', {
		component: LogComponents.deviceApi,
		ruleUuid: uuid,
	});

	return { deleted: true };
};

/**
 * Anomaly rule templates: list all saved (custom) templates
 */
export const listAnomalyTemplates = async () => {
	const { AnomalyRuleTemplateModel } = await import('../db/models/anomaly-rule-template.model.js');
	return AnomalyRuleTemplateModel.getAll();
};

/**
 * Anomaly rule templates: save the current rule form as a new template
 */
export const createAnomalyTemplate = async (body: {
	name: string;
	category?: string | null;
	purpose?: string | null;
	methods: string[];
	threshold: number;
	window_size: number;
	min_confidence?: number | null;
	cooldown_ms?: number | null;
	seasonality?: string | null;
	expected_range?: [number, number] | null;
}) => {
	if (!body.name?.trim()) throw new Error('name is required');
	if (!Array.isArray(body.methods) || body.methods.length === 0) throw new Error('methods must be a non-empty array');

	const { AnomalyRuleTemplateModel } = await import('../db/models/anomaly-rule-template.model.js');
	const template = AnomalyRuleTemplateModel.create({
		name: body.name.trim(),
		category: body.category ?? null,
		purpose: body.purpose ?? null,
		methods: body.methods,
		threshold: body.threshold,
		window_size: body.window_size,
		min_confidence: body.min_confidence ?? null,
		cooldown_ms: body.cooldown_ms ?? null,
		seasonality: body.seasonality ?? null,
		expected_range: body.expected_range ?? null,
	});

	logger?.infoSync('Anomaly rule template created', {
		component: LogComponents.deviceApi,
		templateUuid: template.uuid,
		name: template.name,
	});

	return template;
};

/**
 * Anomaly rule templates: update a saved template
 */
export const updateAnomalyTemplate = async (uuid: string, body: Partial<{
	name: string;
	category: string | null;
	purpose: string | null;
	methods: string[];
	threshold: number;
	window_size: number;
	min_confidence: number | null;
	cooldown_ms: number | null;
	seasonality: string | null;
	expected_range: [number, number] | null;
}>) => {
	const { AnomalyRuleTemplateModel } = await import('../db/models/anomaly-rule-template.model.js');
	const existing = AnomalyRuleTemplateModel.getByUuid(uuid);
	if (!existing) {
		throw Object.assign(new Error(`Anomaly rule template not found: ${uuid}`), { statusCode: 404 });
	}

	const template = AnomalyRuleTemplateModel.update(uuid, body);

	logger?.infoSync('Anomaly rule template updated', {
		component: LogComponents.deviceApi,
		templateUuid: uuid,
	});

	return template;
};

/**
 * Anomaly rule templates: delete a saved template
 */
export const deleteAnomalyTemplate = async (uuid: string) => {
	const { AnomalyRuleTemplateModel } = await import('../db/models/anomaly-rule-template.model.js');
	const deleted = AnomalyRuleTemplateModel.delete(uuid);
	if (!deleted) {
		throw Object.assign(new Error(`Anomaly rule template not found: ${uuid}`), { statusCode: 404 });
	}

	logger?.infoSync('Anomaly rule template deleted', {
		component: LogComponents.deviceApi,
		templateUuid: uuid,
	});

	return { deleted: true };
};

/**
 * Discovery rules: get run history for a specific rule
 */
export const listDiscoveryRuns = async (ruleUuid: string, limit = 50) => {
	const { DiscoveryRunModel } = await import('../db/models/discovery-run.model.js');
	return DiscoveryRunModel.getByRule(ruleUuid, limit);
};

/**
 * Discovery rules: get recent runs across all rules
 */
export const listRecentDiscoveryRuns = async (limit = 20) => {
	const { DiscoveryRunModel } = await import('../db/models/discovery-run.model.js');
	return DiscoveryRunModel.getRecent(limit);
};

/**
 * Get agent settings — the config sub-keys that are user-editable via the admin UI.
 * Returns the settings shape plus read-only agent info (uuid, name, version).
 * Deliberately excludes `endpoints`, `apps`, and other internal-only fields.
 */
export const getSettings = async (): Promise<Record<string, any>> => {
	// Prefer the live config manager; fall back to the raw snapshot in SQLite.
	let config: Record<string, any> = {};
	if (configManager) {
		config = configManager.getTargetConfig() as unknown as Record<string, any>;
	} else if (stateManager) {
		const raw = stateManager.getTargetState?.();
		config = (raw as any)?.config ?? {};
	}

	const settings: Record<string, any> = {};
	for (const key of ['logging', 'features', 'intervals', 'runtime', 'anomalyDetection', 'mqttMonitor', 'pointNaming']) {
		if (config[key] !== undefined) settings[key] = config[key];
	}

	if (!settings.mqttMonitor) {
		settings.mqttMonitor = {
			url: process.env.LOCAL_MQTT_URL ?? process.env.MQTT_BROKER_URL ?? 'mqtt://localhost:1883',
		};
	}

	// Attach read-only agent identity (mix DB row for version + agentManager for parsed mqtt config).
	try {
		const { AgentModel } = await import('../db/models/agent.model.js');
		const agent = await AgentModel.get();
		const agentInfo = agentManager.getAgentInfo();
		const mqttCfg = agentInfo.mqttBrokerConfig;
		settings.agent = {
			uuid: agent?.uuid ?? null,
			name: agent?.name ?? null,
			type: agent?.type ?? null,
			version: agentUpdater?.getCurrentVersion() ?? agent?.agentVersion ?? null,
			buildId: process.env.BUILD_ID ?? null,
			provisioned: agentInfo.provisioned ?? false,
			tenantId: agentInfo.tenantId ?? null,
			apiEndpoint: agentInfo.apiEndpoint ?? null,
			registeredAt: agent?.registeredAt ?? null,
			mqttBrokerUrl: mqttCfg
				? `${mqttCfg.protocol}://${mqttCfg.host}:${mqttCfg.port}`
				: null,
			mqttUsername: mqttCfg?.username ?? null,
			mqttClientIdPrefix: mqttCfg?.clientIdPrefix ?? null,
			mqttUseTls: mqttCfg?.useTls ?? null,
			macAddress: agent?.macAddress ?? null,
			osVersion: agent?.osVersion ?? null,
			targetSyncEnabled: agentInfo.targetSyncEnabled !== false,
		};
	} catch {
		settings.agent = { uuid: null, name: null, type: null, version: null, buildId: process.env.BUILD_ID ?? null, provisioned: false, tenantId: null, apiEndpoint: null, registeredAt: null, mqttBrokerUrl: null, mqttUsername: null, mqttClientIdPrefix: null, mqttUseTls: null, macAddress: null, osVersion: null, targetSyncEnabled: true };
	}

	return settings;
};

/**
 * Persist a partial settings update to target state and trigger reconciliation.
 * Only the keys present in `patch` are merged; unrecognised keys are ignored so
 * callers cannot accidentally overwrite endpoints or apps config.
 */
export const updateSettings = async (patch: Record<string, any>): Promise<void> => {
	const ALLOWED = new Set(['logging', 'features', 'intervals', 'runtime', 'anomalyDetection', 'mqttMonitor', 'pointNaming']);
	await applyConfigUpdate((config) => {
		for (const [key, value] of Object.entries(patch)) {
			if (ALLOWED.has(key)) {
				config[key] = value;
			}
		}
	});
	if (patch.pointNaming && pointNamingConfigSetter) {
		pointNamingConfigSetter(patch.pointNaming);
	}
};

export const setTargetSyncEnabled = async (enabled: boolean): Promise<void> => {
	await agentManager.setTargetSyncEnabled(enabled);
	if (enabled && cloudSync) {
		await cloudSync.enablePoller();
	}
};

// ── Docker daemon configuration ───────────────────────────────────────────────

export interface DockerConnectionConfig {
	type: 'socket' | 'tcp' | 'tcp+tls';
	socketPath?: string;
	host?: string;
	port?: number;
	ca?: string;
	cert?: string;
	key?: string;
}

function buildDockerOptions(cfg: DockerConnectionConfig): DockerOptions {
	if (cfg.type === 'tcp') {
		return { host: cfg.host || 'localhost', port: cfg.port || 2375, protocol: 'http' as const };
	}
	if (cfg.type === 'tcp+tls') {
		return { host: cfg.host || 'localhost', port: cfg.port || 2376, ca: cfg.ca, cert: cfg.cert, key: cfg.key, protocol: 'https' as const };
	}
	// socket (default)
	const defaultSocket = process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock';
	return { socketPath: cfg.socketPath || defaultSocket };
}

export const getDockerConfig = async (): Promise<DockerConnectionConfig> => {
	const config = configManager ? (configManager.getTargetConfig() as unknown as Record<string, any>) : {};
	return (config.docker ?? { type: 'socket' }) as DockerConnectionConfig;
};

export const saveDockerConfig = async (cfg: DockerConnectionConfig): Promise<void> => {
	await applyConfigUpdate((config) => { config.docker = cfg; });
	requireCM().setDockerOptions(buildDockerOptions(cfg));
};

export const testDockerConnection = async (cfg: DockerConnectionConfig): Promise<{ version: string; containers: number }> => {
	const { default: Docker } = await import('dockerode');
	const docker = new Docker(buildDockerOptions(cfg));
	await docker.ping();
	const info = await docker.info();
	return { version: info.ServerVersion as string, containers: info.Containers as number };
};

/**
 * Discovery rules: trigger a rule immediately
 */
export const runDiscoveryRule = async (
	uuid: string,
	pruneOptions?: { prune?: boolean; pruneDryRun?: boolean; forceFullBrowse?: boolean }
) => {
	if (!discoveryRulesScheduler) {
		throw new Error('Discovery rules scheduler not initialized');
	}
	return discoveryRulesScheduler.runNow(uuid, pruneOptions);
};

/**
 * Discovery rules: pause a running rule
 */
export const pauseDiscoveryRule = async (uuid: string) => {
	if (!discoveryRulesScheduler) {
		throw new Error('Discovery rules scheduler not initialized');
	}
	discoveryRulesScheduler.pauseRule(uuid);
	const { DiscoveryRuleModel } = await import('../db/models/discovery-rule.model.js');
	return DiscoveryRuleModel.getByUuid(uuid);
};

/**
 * Get SQLite database stats for diagnostics
 * Used by: GET /v1/db/stats
 */
export const getDbStats = async () => {
	const path = getDatabasePath();
	const exists = existsSync(path);

	if (!exists) {
		return {
			path,
			exists: false,
			sizeBytes: 0,
			sizeMb: 0,
			tableCount: 0,
			tables: [] as string[],
		};
	}

	const sizeBytes = statSync(path).size;
	const sizeMb = Number((sizeBytes / 1024 / 1024).toFixed(2));

	const db = getDatabase();
	const rows = db
		.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
		.all() as Array<{ name: string }>;
	const tables = rows.map((row) => row.name);

	return {
		path,
		exists: true,
		sizeBytes,
		sizeMb,
		tableCount: tables.length,
		tables,
	};
};

/**
 * Assets: list all assets
 */
export const listAssets = async () => {
	const { AssetModel } = await import('../db/models/asset.model.js');
	const { AssetMetricModel } = await import('../db/models/asset-metric.model.js');
	return AssetModel.getAll().map((asset) => ({
		...asset,
		point_bindings: AssetMetricModel.listPointsByAssetId(asset.id!),
	}));
};

/**
 * Assets: get a single asset (with its metric bindings)
 */
export const getAsset = async (uuid: string) => {
	const { AssetModel } = await import('../db/models/asset.model.js');
	const { AssetMetricModel } = await import('../db/models/asset-metric.model.js');
	const asset = AssetModel.getByUuid(uuid);
	if (!asset) {
		throw Object.assign(new Error(`Asset not found: ${uuid}`), { statusCode: 404 });
	}
	return { ...asset, point_bindings: AssetMetricModel.listPointsByAssetId(asset.id!) };
};

/**
 * Assets: create an asset
 */
export const createAsset = async (body: {
	name: string;
	asset_type?: string | null;
	criticality?: 'low' | 'medium' | 'high' | 'critical';
	manufacturer?: string | null;
	model?: string | null;
	rated_life_hours?: number | null;
	rated_cycles?: number | null;
	install_date?: number | null;
	last_service_date?: number | null;
	location?: string | null;
}) => {
	if (!body.name) throw new Error('name is required');

	const { AssetModel } = await import('../db/models/asset.model.js');
	const asset = AssetModel.create({
		name: body.name,
		asset_type: body.asset_type ?? null,
		criticality: body.criticality ?? 'medium',
		manufacturer: body.manufacturer ?? null,
		model: body.model ?? null,
		rated_life_hours: body.rated_life_hours ?? null,
		rated_cycles: body.rated_cycles ?? null,
		install_date: body.install_date ?? null,
		last_service_date: body.last_service_date ?? null,
		location: body.location ?? null,
	});

	logger?.infoSync('Asset created', {
		component: LogComponents.deviceApi,
		assetUuid: asset.uuid,
		name: asset.name,
	});

	return { ...asset, metrics: [] };
};

/**
 * Assets: update an asset
 */
export const updateAsset = async (uuid: string, body: {
	name?: string;
	asset_type?: string | null;
	criticality?: 'low' | 'medium' | 'high' | 'critical';
	manufacturer?: string | null;
	model?: string | null;
	rated_life_hours?: number | null;
	rated_cycles?: number | null;
	install_date?: number | null;
	last_service_date?: number | null;
	location?: string | null;
}) => {
	const { AssetModel } = await import('../db/models/asset.model.js');
	const existing = AssetModel.getByUuid(uuid);
	if (!existing) {
		throw Object.assign(new Error(`Asset not found: ${uuid}`), { statusCode: 404 });
	}

	const asset = AssetModel.update(uuid, body);

	logger?.infoSync('Asset updated', {
		component: LogComponents.deviceApi,
		assetUuid: uuid,
	});

	reloadAssetIdentityCache();
	return asset;
};

/**
 * Assets: delete an asset and its metric bindings
 *
 * Bindings are explicitly cleaned up before deleting the asset.
 */
export const deleteAsset = async (uuid: string) => {
	const { AssetModel } = await import('../db/models/asset.model.js');
	const { AssetMetricModel } = await import('../db/models/asset-metric.model.js');

	const asset = AssetModel.getByUuid(uuid);
	if (!asset) {
		throw Object.assign(new Error(`Asset not found: ${uuid}`), { statusCode: 404 });
	}

	AssetMetricModel.deletePointsByAssetId(asset.id!);
	AssetModel.delete(uuid);

	logger?.infoSync('Asset deleted', {
		component: LogComponents.deviceApi,
		assetUuid: uuid,
	});

	reloadAssetIdentityCache();
	return { deleted: true };
};

export const removeAssetPointBinding = async (assetUuid: string, bindingId: number) => {
	const { AssetModel } = await import('../db/models/asset.model.js');
	const { AssetMetricModel } = await import('../db/models/asset-metric.model.js');
	const asset = AssetModel.getByUuid(assetUuid);
	if (!asset) throw Object.assign(new Error(`Asset not found: ${assetUuid}`), { statusCode: 404 });
	if (!AssetMetricModel.deletePoint(asset.id!, bindingId)) {
		throw Object.assign(new Error(`Point binding not found: ${bindingId}`), { statusCode: 404 });
	}
	reloadAssetIdentityCache();
	return { deleted: true };
};

/**
 * Bind points to an asset using pointKeys from the point catalog.
 * Each pointKey is JSON.stringify([sourceSystem, endpointName, normalizedName]).
 * Resolves point_uuid, device_uuid, endpoint_uuid via getConfiguredPointRows().
 */
export const addAssetPointBindings = async (assetUuid: string, pointKeys: string[]) => {
	const { AssetModel } = await import('../db/models/asset.model.js');
	const { AssetMetricModel } = await import('../db/models/asset-metric.model.js');
	const { EndpointModel } = await import('../db/models/endpoint.model.js');
	const { getConfiguredPointRows } = await import('./configured-points.js');
	const { unscopeRawName } = await import('../points/identity.js');
	const { getDatabase } = await import('../db/sqlite.js');

	const asset = AssetModel.getByUuid(assetUuid);
	if (!asset) throw Object.assign(new Error(`Asset not found: ${assetUuid}`), { statusCode: 404 });

	const db = getDatabase();

	// Parse pointKeys into entries
	const entries: Array<{ sourceSystem: string; endpointName: string; normalizedName: string }> = [];
	for (const key of pointKeys) {
		const [sourceSystem, endpointName, normalizedName] = JSON.parse(key) as [string, string, string];
		entries.push({ sourceSystem, endpointName, normalizedName });
	}

	// Build a global rawName → point identity map across ALL endpoints.
	// point_name_mappings.endpoint_name is the pipeline name at ingestion time
	// and may differ from endpoints.name if the endpoint was renamed, so we
	// cannot rely on EndpointModel.getByName().
	const allEndpoints = await EndpointModel.getAll();
	const globalRowsByName = new Map<string, Array<{ pointUuid: string; deviceUuid: string | undefined; endpointUuid: string }>>();
	for (const ep of allEndpoints) {
		if (!ep.uuid) continue;
		const evidence = ep.protocol === 'opcua'
			? getAdapterManager()?.getOpcuaNamespaceEvidence(ep) : undefined;
		const rows = getConfiguredPointRows(ep, db, evidence);
		for (const r of rows) {
			if (!r.pointUuid) continue;
			const bucket = globalRowsByName.get(r.name) ?? [];
			bucket.push({ pointUuid: r.pointUuid, deviceUuid: r.deviceUuid, endpointUuid: ep.uuid });
			globalRowsByName.set(r.name, bucket);
		}
	}

	const findMapping = db.prepare(
		`SELECT raw_name, provisional_point_id FROM point_name_mappings WHERE source_system = ? AND endpoint_name = ? AND normalized_name = ? LIMIT 1`,
	);
	const findMappingNullSource = db.prepare(
		`SELECT raw_name, provisional_point_id FROM point_name_mappings WHERE source_system IS NULL AND endpoint_name = ? AND normalized_name = ? LIMIT 1`,
	);
	const findDeviceUuid = db.prepare(
		`SELECT device_uuid FROM point_identity WHERE point_uuid = ? LIMIT 1`,
	);

	const created: string[] = [];
	for (const { sourceSystem, endpointName, normalizedName } of entries) {
		const mappingRow = sourceSystem === ''
			? findMappingNullSource.get(endpointName, normalizedName) as { raw_name: string; provisional_point_id: string } | undefined
			: findMapping.get(sourceSystem, endpointName, normalizedName) as { raw_name: string; provisional_point_id: string } | undefined;
		if (!mappingRow) continue;

		const rawName = unscopeRawName(mappingRow.raw_name);
		const candidates = globalRowsByName.get(rawName);
		if (!candidates?.length) continue;

		const match = candidates.length === 1 ? candidates[0] : candidates.find(c => c.pointUuid) ?? candidates[0];

		const existing = db.prepare('SELECT 1 FROM asset_point_bindings WHERE point_uuid = ? LIMIT 1').get(match.pointUuid);
		if (existing) continue;

		const deviceRow = match.deviceUuid
			? undefined
			: findDeviceUuid.get(match.pointUuid) as { device_uuid: string | null } | undefined;
		const deviceUuid = match.deviceUuid ?? deviceRow?.device_uuid ?? match.endpointUuid;

		AssetMetricModel.createPoint({
			asset_id: asset.id!,
			point_uuid: match.pointUuid,
			endpoint_uuid: match.endpointUuid,
			device_uuid: deviceUuid,
			metric: normalizedName,
			provisional_point_id: mappingRow.provisional_point_id ?? null,
		});
		created.push(normalizedName);
	}

	logger?.infoSync('Asset point bindings created', {
		component: LogComponents.deviceApi,
		assetUuid,
		count: created.length,
	});

	reloadAssetIdentityCache();
	return AssetMetricModel.listPointsByAssetId(asset.id!);
};

// ─────────────────────────────────────────────────────────────────────────
// Preventive maintenance / energy rules + recommendations.
//
// Route-level gating: v1.ts checks actions.getMaintenanceEnergyService() and
// returns 503 before calling any of these — same pattern as the anomaly
// routes — so these functions assume the Pro service is already known to be
// available and focus only on the CRUD/validation logic itself.
//
// Public API surface deals in asset_uuid (never the raw numeric asset_id),
// matching how /v1/assets works — these functions resolve asset_uuid to the
// internal asset_id FK and denormalize asset_uuid/asset_name back onto rule
// responses for the caller's convenience.
// ─────────────────────────────────────────────────────────────────────────

async function resolveAssetOr404(assetUuid: string) {
	const { AssetModel } = await import('../db/models/asset.model.js');
	const asset = AssetModel.getByUuid(assetUuid);
	if (!asset) {
		throw Object.assign(new Error(`Asset not found: ${assetUuid}`), { statusCode: 404 });
	}
	return asset;
}

/**
 * Maintenance rules: list all, with asset_uuid/asset_name resolved for display.
 */
export const listMaintenanceRules = async () => {
	const { MaintenanceRuleModel } = await import('../db/models/maintenance-rule.model.js');
	const { AssetModel } = await import('../db/models/asset.model.js');
	const assetsById = new Map(AssetModel.getAll().map((a) => [a.id, a]));
	return MaintenanceRuleModel.getAll().map((rule) => {
		const asset = assetsById.get(rule.asset_id);
		return { ...rule, asset_uuid: asset?.uuid, asset_name: asset?.name };
	});
};

/**
 * Maintenance rules: create a rule
 */
export const createMaintenanceRule = async (body: {
	asset_uuid: string;
	component: string;
	rule_type: string;
	enabled?: boolean;
	config: Record<string, any>;
}) => {
	if (!body.asset_uuid) throw new Error('asset_uuid is required');
	if (!body.component) throw new Error('component is required');
	if (!body.rule_type) throw new Error('rule_type is required');
	if (!body.config) throw new Error('config is required');

	const asset = await resolveAssetOr404(body.asset_uuid);
	const { MaintenanceRuleModel } = await import('../db/models/maintenance-rule.model.js');
	const rule = MaintenanceRuleModel.create({
		asset_id: asset.id!,
		component: body.component,
		rule_type: body.rule_type as any,
		enabled: body.enabled !== false,
		config: body.config,
	});

	logger?.infoSync('Maintenance rule created', {
		component: LogComponents.deviceApi,
		ruleId: rule.id,
		assetUuid: body.asset_uuid,
		ruleType: rule.rule_type,
	});

	return { ...rule, asset_uuid: asset.uuid, asset_name: asset.name };
};

/**
 * Maintenance rules: update a rule
 */
export const updateMaintenanceRule = async (id: number, body: {
	component?: string;
	rule_type?: string;
	enabled?: boolean;
	config?: Record<string, any>;
}) => {
	const { MaintenanceRuleModel } = await import('../db/models/maintenance-rule.model.js');
	const existing = MaintenanceRuleModel.getById(id);
	if (!existing) {
		throw Object.assign(new Error(`Maintenance rule not found: ${id}`), { statusCode: 404 });
	}

	const rule = MaintenanceRuleModel.update(id, body as any);

	logger?.infoSync('Maintenance rule updated', { component: LogComponents.deviceApi, ruleId: id });

	return rule;
};

/**
 * Maintenance rules: delete a rule
 */
export const deleteMaintenanceRule = async (id: number) => {
	const { MaintenanceRuleModel } = await import('../db/models/maintenance-rule.model.js');
	const deleted = MaintenanceRuleModel.delete(id);
	if (!deleted) {
		throw Object.assign(new Error(`Maintenance rule not found: ${id}`), { statusCode: 404 });
	}

	logger?.infoSync('Maintenance rule deleted', { component: LogComponents.deviceApi, ruleId: id });

	return { deleted: true };
};

/**
 * Energy rules: list all, with asset_uuid/asset_name resolved for display.
 */
export const listEnergyRules = async () => {
	const { EnergyRuleModel } = await import('../db/models/energy-rule.model.js');
	const { AssetModel } = await import('../db/models/asset.model.js');
	const assetsById = new Map(AssetModel.getAll().map((a) => [a.id, a]));
	return EnergyRuleModel.getAll().map((rule) => {
		const asset = assetsById.get(rule.asset_id);
		return { ...rule, asset_uuid: asset?.uuid, asset_name: asset?.name };
	});
};

/**
 * Energy rules: create a rule
 */
export const createEnergyRule = async (body: {
	asset_uuid: string;
	metric: string;
	rule_type: string;
	enabled?: boolean;
	config: Record<string, any>;
}) => {
	if (!body.asset_uuid) throw new Error('asset_uuid is required');
	if (!body.metric) throw new Error('metric is required');
	if (!body.rule_type) throw new Error('rule_type is required');
	if (!body.config) throw new Error('config is required');

	const asset = await resolveAssetOr404(body.asset_uuid);
	const { EnergyRuleModel } = await import('../db/models/energy-rule.model.js');
	const rule = EnergyRuleModel.create({
		asset_id: asset.id!,
		metric: body.metric,
		rule_type: body.rule_type as any,
		enabled: body.enabled !== false,
		config: body.config,
	});

	logger?.infoSync('Energy rule created', {
		component: LogComponents.deviceApi,
		ruleId: rule.id,
		assetUuid: body.asset_uuid,
		ruleType: rule.rule_type,
	});

	return { ...rule, asset_uuid: asset.uuid, asset_name: asset.name };
};

/**
 * Energy rules: update a rule
 */
export const updateEnergyRule = async (id: number, body: {
	metric?: string;
	rule_type?: string;
	enabled?: boolean;
	config?: Record<string, any>;
}) => {
	const { EnergyRuleModel } = await import('../db/models/energy-rule.model.js');
	const existing = EnergyRuleModel.getById(id);
	if (!existing) {
		throw Object.assign(new Error(`Energy rule not found: ${id}`), { statusCode: 404 });
	}

	const rule = EnergyRuleModel.update(id, body as any);

	logger?.infoSync('Energy rule updated', { component: LogComponents.deviceApi, ruleId: id });

	return rule;
};

/**
 * Energy rules: delete a rule
 */
export const deleteEnergyRule = async (id: number) => {
	const { EnergyRuleModel } = await import('../db/models/energy-rule.model.js');
	const deleted = EnergyRuleModel.delete(id);
	if (!deleted) {
		throw Object.assign(new Error(`Energy rule not found: ${id}`), { statusCode: 404 });
	}

	logger?.infoSync('Energy rule deleted', { component: LogComponents.deviceApi, ruleId: id });

	return { deleted: true };
};

/**
 * Maintenance recommendations: list all (read-only — rows are written by the
 * Pro rule evaluator via upsert(), never created directly through this API).
 */
export const listMaintenanceRecommendations = async () => {
	const { MaintenanceRecommendationModel } = await import('../db/models/maintenance-recommendation.model.js');
	return MaintenanceRecommendationModel.getAll();
};

/**
 * Maintenance recommendations: update status (the operator action — mark
 * scheduled/completed/dismissed).
 */
export const updateMaintenanceRecommendationStatus = async (id: number, status: string) => {
	const validStatuses = ['open', 'scheduled', 'completed', 'dismissed'];
	if (!validStatuses.includes(status)) {
		throw new Error(`status must be one of: ${validStatuses.join(', ')}`);
	}

	const { MaintenanceRecommendationModel } = await import('../db/models/maintenance-recommendation.model.js');
	const existing = MaintenanceRecommendationModel.getById(id);
	if (!existing) {
		throw Object.assign(new Error(`Maintenance recommendation not found: ${id}`), { statusCode: 404 });
	}

	const rec = MaintenanceRecommendationModel.updateStatus(id, status as any);

	logger?.infoSync('Maintenance recommendation status updated', {
		component: LogComponents.deviceApi,
		recommendationId: id,
		status,
	});

	return rec;
};

/**
 * Energy recommendations: list all (read-only, same reasoning as maintenance above).
 */
export const listEnergyRecommendations = async () => {
	const { EnergyRecommendationModel } = await import('../db/models/energy-recommendation.model.js');
	return EnergyRecommendationModel.getAll();
};

/**
 * Energy recommendations: update status.
 */
export const updateEnergyRecommendationStatus = async (id: number, status: string) => {
	const validStatuses = ['open', 'scheduled', 'completed', 'dismissed'];
	if (!validStatuses.includes(status)) {
		throw new Error(`status must be one of: ${validStatuses.join(', ')}`);
	}

	const { EnergyRecommendationModel } = await import('../db/models/energy-recommendation.model.js');
	const existing = EnergyRecommendationModel.getById(id);
	if (!existing) {
		throw Object.assign(new Error(`Energy recommendation not found: ${id}`), { statusCode: 404 });
	}

	const rec = EnergyRecommendationModel.updateStatus(id, status as any);

	logger?.infoSync('Energy recommendation status updated', {
		component: LogComponents.deviceApi,
		recommendationId: id,
		status,
	});

	return rec;
};

/**
 * Recommendation publish settings: get (maintenance or energy — same shape, own row).
 */
export const getRecommendationPublishSettings = async (module: 'maintenance' | 'energy') => {
	const { RecommendationPublishSettingsModel } = await import('../db/models/recommendation-publish-settings.model.js');
	return RecommendationPublishSettingsModel.getByModule(module);
};

/**
 * Recommendation publish settings: update.
 */
export const updateRecommendationPublishSettings = async (module: 'maintenance' | 'energy', body: {
	mqtt?: boolean;
	cloud?: boolean;
	alert_destination_id?: number | null;
	alert_topic?: string | null;
}) => {
	const { RecommendationPublishSettingsModel } = await import('../db/models/recommendation-publish-settings.model.js');
	const settings = RecommendationPublishSettingsModel.update(module, body);

	logger?.infoSync('Recommendation publish settings updated', {
		component: LogComponents.deviceApi,
		module,
	});

	return settings;
};
