/**
 * Device Application Entry Point
 * 
 * This is the main entry point for the device-side code.
 * Runs on the device (Raspberry Pi, etc.) and manages:
 * - Container lifecycle
 * - Device provisioning
 * - System monitoring
 * - Device API (for cloud communication)
 */

import process from 'process';
import { writeHeapSnapshot } from 'v8';
import { mkdirSync } from 'fs';
import { join } from 'path';
import Agent from './agent.js';
import { startWatchdog, notifySystemd, notifyReady } from './system/watchdog';
import { HealthArbiter } from './health/arbiter.js';
import { healthcheck } from './system/memory';
import { CloudMqttClient } from './mqtt';
import { DatabaseModel } from './db/models';
import { setHealthReporter } from './api/actions';
import { initLifecycleEvents, emitShutdown, emitCrash, emitFatal, emitWatchdogDrift, emitWatchdogSkip } from './system/lifecycle-events.js';
import { AlertBus } from './alerts/alert-bus.js';
import { wireContainerAlerts, wireConnectionAlerts, registerProtocolAlarmBus } from './alerts/sources/index.js';

// Heap profiling for memory leak investigation
// Enable with: ENABLE_HEAP_PROFILING=true HEAP_SNAPSHOT_INTERVAL_MIN=5
if (process.env.ENABLE_HEAP_PROFILING === 'true') {
	const intervalMin = parseInt(process.env.HEAP_SNAPSHOT_INTERVAL_MIN || '5', 10);
	const snapshotDir = process.env.HEAP_SNAPSHOT_DIR || '/tmp/heap-snapshots';
	
	try {
		mkdirSync(snapshotDir, { recursive: true });
		console.log(`[PROFILING] Heap profiling enabled - snapshots every ${intervalMin} min → ${snapshotDir}`);
		
		setInterval(() => {
			try {
				const filename = join(snapshotDir, `heap-${Date.now()}.heapsnapshot`);
				writeHeapSnapshot(filename);
				const stats = process.memoryUsage();
				console.log(`[PROFILING] Heap snapshot written: ${filename}`, {
					heapUsedMB: (stats.heapUsed / 1024 / 1024).toFixed(2),
					heapTotalMB: (stats.heapTotal / 1024 / 1024).toFixed(2),
					rssMB: (stats.rss / 1024 / 1024).toFixed(2)
				});
			} catch (err) {
				console.error('[PROFILING] Failed to write heap snapshot:', err);
			}
		}, intervalMin * 60 * 1000);
	} catch (err) {
		console.error(`[PROFILING] Failed to create snapshot directory ${snapshotDir}:`, err);
	}
}

// Start the device agent
const agent = new Agent();

// Create centralized health arbiter (single source of truth for all subsystem health)
// Logger will be set after agent.init() completes
const health = new HealthArbiter();

// Register memory health subsystem (critical - memory leaks must trigger restart)
health.registerSubsystem('memory', async () => {
	const ok = await healthcheck();
	if (!ok) {
		// Discovery browses thousands of OPC UA nodes, creating sustained heap
		// growth that looks identical to a real leak over the 10-minute regression
		// window. Suppress the fatal action while any discovery rule is running —
		// the heap settles once the browse completes.
		try {
			const { DiscoveryRuleModel } = await import('./db/models/discovery-rule.model.js');
			const running = DiscoveryRuleModel.getAll().some((r) => r.status === 'running');
			if (running) {
				agent.agentLogger?.warnSync('Memory health check failed but discovery is running — deferring fatal action', {
					component: 'main',
					operation: 'memoryHealth',
					action: 'deferred',
				});
				return false;
			}
		} catch { /* DB not ready — fall through to fatal */ }

		// Log but do NOT mark fatal — the growth patterns detected during the
		// first 20-30 minutes at high point counts (100K+) are almost always
		// transient warmup, not real leaks.  If a genuine OOM occurs, the V8
		// heap limit or the OS OOM-killer will terminate the process and the
		// runtime (systemd / Docker restart policy) brings it back.
		agent.agentLogger?.warnSync('Memory health check failed — monitoring only (no restart)', {
			component: 'main',
			operation: 'memoryHealth',
			action: 'monitor',
		});
	}
	return ok;
}, {
	critical: true,
	description: 'V8 heap memory health - detects leaks via growth rate analysis'
});

function registerRuntimeHealthSubsystems(): void {
	const isProvisioned = agent.isProvisioned();

	health.registerSubsystem('lifecycle', async () => {
		// Only checks lifecycle state — individual subsystem checks (mqtt, cloud-sync, database,
		// etc.) already cover their respective components. Calling isFullyOperational() here
		// creates a circular runtime re-check that triggers spurious restarts.
		return agent.getLifecycleState() === 'RUNNING';
	}, {
		critical: true,
		description: 'Agent lifecycle state (must be RUNNING)',
	});

	health.registerSubsystem('container-manager', async () => {
		try {
			agent.getContainerManager().getStatus();
			return true;
		} catch {
			return false;
		}
	}, {
		critical: true,
		description: 'Container manager status query',
	});

	health.registerSubsystem('database', async () => {
		try {
			return DatabaseModel.ping();
		} catch {
			return false;
		}
	}, {
		critical: true,
		description: 'SQLite query check',
	});

	health.registerSubsystem('agent-api', async () => {
		try {
			const port = process.env.DEVICE_API_PORT || '48484';
			const response = await fetch(`http://127.0.0.1:${port}/ping`, {
				signal: AbortSignal.timeout(3000),
			});
			return response.ok;
		} catch (err) {
			agent.agentLogger?.warnSync('Agent API ping failed', {
				component: 'agent',
				operation: 'health-agent-api',
				error: err instanceof Error ? err.message : String(err),
			});
			return false;
		}
	}, {
		critical: !agent.isProvisioned(),
		description: 'Local Agent API ping check',
		minFailuresBeforeLatch: 3,
		recoverySuccessThreshold: 3,
	});

	health.registerSubsystem('mqtt', async () => {
		if (!isProvisioned) {
			return true;
		}
		return CloudMqttClient.getInstance().isConnected();
	}, {
		// Non-critical: temporary broker restarts must not force agent restarts.
		// MQTT has built-in reconnect; restarting the agent won't fix a downed broker.
		critical: false,
		description: 'MQTT broker connectivity',
	});

	health.registerSubsystem('cloud-sync', async () => {
		if (!isProvisioned) {
			return true;
		}
		return agent.getCloudSync()?.isOperational() === true;
	}, {
		// Non-critical: cloud outages must NOT trigger systemd restarts — the device must
		// operate standalone when the cloud is temporarily unreachable.
		critical: false,
		description: 'Cloud synchronization loop health',
	});
}

// Ready flag - prevents watchdog pings until agent fully initialized
// This ensures systemd startup timeout (not watchdog timeout) governs agent.init() duration
let ready = false;

// Start systemd watchdog with centralized health check
// CRITICAL: Watchdog is suppressed until READY=1 is sent to systemd
// This prevents premature timeouts during slow initialization (network, VPN, MQTT, TPM)
const stopWatchdog = startWatchdog(async () => {
	if (!ready) return { healthy: false, reason: 'initializing' as const };
	const ok = await health.isHealthy();
	return { healthy: ok, reason: ok ? 'ok' as const : 'health_check_failed' as const };
}, undefined, {
	onDrift: emitWatchdogDrift,
	onSkip: emitWatchdogSkip,
});

// Track if shutdown is in progress
let shuttingDown = false;

// Graceful shutdown handler
// exitCode distinguishes an operator-requested stop (0, the default — what
// every signal handler below uses) from a self-triggered fatal recovery
// (non-zero — see markFatalAndRecover()), so `docker inspect`/exit-code
// monitoring can tell the two apart after the fact.
async function gracefulShutdown(signal: string, exitCode = 0) {
	if (shuttingDown) {
		console.log(`Already shutting down, ignoring ${signal}`);
		return;
	}

	shuttingDown = true;
	console.log(`\n${signal} received. Starting graceful shutdown...`);
	emitShutdown(signal, exitCode);

	// Hard timeout to avoid hang during shutdown (edge devices may stall)
	const shutdownTimeout = setTimeout(() => {
		console.error('Graceful shutdown timed out, forcing exit');
		process.exit(1);
	}, 20_000);

	try {
		// Stop health checks first so watchdog stops sending pings
		health.stop();

		// Stop watchdog timer next (no further WATCHDOG=1 messages)
		await stopWatchdog();

		// Stop the agent (closes Device API, MQTT, etc.)
		await agent.stop();
		clearTimeout(shutdownTimeout);
		process.exit(exitCode);
	} catch (error) {
		clearTimeout(shutdownTimeout);
		console.error('Error during shutdown:', error);
		process.exit(1);
	}
}

/**
 * True when running under systemd with watchdog support (NOTIFY_SOCKET set
 * — see src/system/watchdog.ts's own identical check). When true, marking
 * health fatal and withholding the watchdog ping is the correct, safer-
 * than-self-exit recovery path: systemd notices the silence and restarts
 * the unit cleanly (see markFatal()'s doc comment in src/health/arbiter.ts
 * for why that's preferred over calling process.exit() directly).
 *
 * Outside systemd — Docker/tini, bare `node`, CI, etc. — nothing is ever
 * listening for that withheld ping (startWatchdog() itself no-ops without
 * NOTIFY_SOCKET), so marking fatal alone is a silent, permanent dead end:
 * the process stays up, forever reporting unhealthy, with no path back to
 * healthy. There the process has to exit itself so the container runtime's
 * own restart policy (e.g. docker-compose's `restart: unless-stopped`) can
 * bring up a fresh one.
 */
function hasSystemdWatchdog(): boolean {
	return !!process.env.NOTIFY_SOCKET;
}

/**
 * Marks health fatal and, only when there's no systemd watchdog to rely on,
 * triggers the same graceful-shutdown path SIGTERM uses. Centralizes the
 * "how do we actually recover from fatal" decision here so the call sites
 * below stay a single line each, regardless of which environment they end
 * up running in.
 */
function markFatalAndRecover(reason: string): void {
	emitFatal(reason);
	health.markFatal(reason);

	if (hasSystemdWatchdog()) {
		return; // Existing behavior: withhold the watchdog ping, let systemd restart us.
	}

	agent.agentLogger?.errorSync(
		'No systemd watchdog available — exiting so the container runtime can restart the process',
		undefined,
		{ component: 'main', operation: 'markFatalAndRecover', reason }
	);
	void gracefulShutdown(`fatal:${reason}`, 1);
}

// Register signal handlers for graceful shutdown
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGQUIT', () => gracefulShutdown('SIGQUIT'));
process.on('SIGHUP', () => gracefulShutdown('SIGHUP'));

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
	const errorMsg = reason instanceof Error ? reason.message : String(reason);
	const stack = reason instanceof Error ? reason.stack : undefined;
	
	// Log error with full context (visible in journalctl)
	agent.agentLogger?.errorSync('Unhandled promise rejection detected', reason instanceof Error ? reason : undefined, {
		component: 'main',
		operation: 'unhandledRejection',
		reason: errorMsg,
		stack,
		promise: String(promise)
	});
	
	// Record the crash event before marking fatal.
	emitCrash('unhandledRejection', errorMsg);

	// Mark health as fatal. Under systemd, the watchdog withholds pings and
	// systemd restarts us cleanly (safer than calling process.exit() directly
	// here — no racing shutdown logic, no risk of a half-alive process).
	// Without a systemd watchdog (Docker/tini, etc.), markFatalAndRecover()
	// falls back to the same graceful-shutdown path SIGTERM uses, so the
	// container runtime's own restart policy can bring up a fresh process.
	markFatalAndRecover(`unhandledRejection: ${errorMsg}`);
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
	// Log error with full context
	agent.agentLogger?.errorSync('Uncaught exception detected', error, {
		component: 'main',
		operation: 'uncaughtException',
		message: error.message,
		stack: error.stack
	});
	
	// Record the crash event before marking fatal.
	emitCrash('uncaughtException', error.message);

	// Mark health as fatal — see the unhandledRejection handler above for why
	// markFatalAndRecover() (not a direct process.exit()) is the right call
	// both under systemd and under Docker/tini.
	markFatalAndRecover(`uncaughtException: ${error.message}`);
});

// Create unified alert bus before init so all phases share one instance
const alertBus = new AlertBus();
agent.setAlertBus(alertBus);
registerProtocolAlarmBus(alertBus);

// Start the device agent
agent.init()
	.then(async () => {
		const ciReadyMode = process.env.CI === 'true' || process.env.SYSTEMD_READY_MODE === 'ci';

		notifySystemd('STATUS=Verifying readiness...');

		// Verify agent is fully operational before marking ready
		// READY=1 semantics: "Restarting me after this point is meaningful"
		if (!ciReadyMode && !agent.isFullyOperational()) {
			throw new Error('Agent initialized but not fully operational - missing critical components');
		}

		if (ciReadyMode && !agent.isFullyOperational()) {
			console.warn('[READY] CI readiness mode active - skipping strict isFullyOperational gate');
		}

		// Set logger after agent initialization
		health.setLogger(agent.agentLogger);
		setHealthReporter(() => health.getHealthReport());
		registerRuntimeHealthSubsystems();
		// Start periodic health checks (includes memory) on fixed cadence
		health.startPeriodicChecks(parseInt(process.env.HEALTH_CHECK_INTERVAL_MS || '30000', 10));

		// Start correlator and wire lifecycle events (DB ready after init)
		alertBus.start();
		initLifecycleEvents(alertBus, agent.agentLogger);

		// Wire infrastructure alert sources
		const dockerEmitter = agent.getContainerManager()?.getDockerEventEmitter?.();
		if (dockerEmitter) wireContainerAlerts(dockerEmitter, alertBus);

		const cloudSync = agent.getCloudSync();
		if (cloudSync) wireConnectionAlerts(cloudSync, alertBus);

		// Mark agent as ready - enables watchdog pings
		// IMPORTANT: Set this BEFORE notifyReady() to ensure health checks work
		ready = true;

		notifySystemd('STATUS=Ready');
		await notifyReady();

	})
	.catch((error) => {
		console.error('Failed to initialize device agent:', error);
		process.exit(1);
	});
