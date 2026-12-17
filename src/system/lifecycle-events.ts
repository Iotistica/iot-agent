import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import type { AlertBus as EventBus } from '../alerts/alert-bus.js';
import type { AgentLogger } from '../logging/agent-logger.js';
import { LogComponents } from '../logging/types.js';

const HEARTBEAT_FILENAME = 'lifecycle-heartbeat.json';

interface HeartbeatData {
	running: boolean;
	pid: number;
	startedAt: number;
	invocationId: string;
	nodeVersion: string;
}

function heartbeatPath(): string {
	const dataDir = process.env.DATA_DIR || '/app/data';
	return join(dataDir, HEARTBEAT_FILENAME);
}

function processMetadata(): Record<string, unknown> {
	const mem = process.memoryUsage();
	return {
		pid: process.pid,
		nodeVersion: process.version,
		uptimeMs: Math.round(process.uptime() * 1000),
		invocationId: process.env.INVOCATION_ID || null,
		systemdUnit: process.env.SYSTEMD_UNIT || null,
		heapUsedMB: +(mem.heapUsed / 1024 / 1024).toFixed(1),
		rssMB: +(mem.rss / 1024 / 1024).toFixed(1),
	};
}

function fingerprint(parts: string): string {
	return createHash('sha256').update(parts).digest('hex').slice(0, 16);
}

let bus: EventBus | undefined;
let logger: AgentLogger | undefined;
const startedAt = Date.now();

function detectUnexpectedShutdown(): void {
	const path = heartbeatPath();
	try {
		const raw = readFileSync(path, 'utf-8');
		const prev: HeartbeatData = JSON.parse(raw);
		if (prev.running) {
			bus!.submit({
				source: 'system',
				category: 'lifecycle',
				severity: 'warning',
				message: `Unexpected shutdown detected — previous process (PID ${prev.pid}, invocation ${prev.invocationId}) did not shut down cleanly`,
				fingerprint: 'system:unexpected-shutdown',
				metadata: {
					...processMetadata(),
					previousPid: prev.pid,
					previousStartedAt: prev.startedAt,
					previousInvocationId: prev.invocationId,
				},
			});
		}
	} catch {
		// No heartbeat file — first boot or file was removed
	}
}

function writeHeartbeat(running: boolean): void {
	const path = heartbeatPath();
	const data: HeartbeatData = {
		running,
		pid: process.pid,
		startedAt,
		invocationId: process.env.INVOCATION_ID || 'unknown',
		nodeVersion: process.version,
	};
	try {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, JSON.stringify(data), 'utf-8');
	} catch (err) {
		logger?.warnSync('Failed to write lifecycle heartbeat', {
			component: LogComponents.agent,
			operation: 'writeHeartbeat',
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

export function initLifecycleEvents(eventBus: EventBus, agentLogger?: AgentLogger): void {
	bus = eventBus;
	logger = agentLogger;

	detectUnexpectedShutdown();
	writeHeartbeat(true);

	const invocationId = process.env.INVOCATION_ID || 'unknown';
	bus.submit({
		source: 'system',
		category: 'lifecycle',
		severity: 'info',
		message: `Agent started (PID ${process.pid}, invocation ${invocationId})`,
		fingerprint: `system:startup:${invocationId}`,
		metadata: processMetadata(),
	});
}

export function emitShutdown(signal: string, exitCode: number): void {
	if (!bus) return;
	const uptimeMs = Date.now() - startedAt;
	const invocationId = process.env.INVOCATION_ID || 'unknown';
	bus.submit({
		source: 'system',
		category: 'lifecycle',
		severity: 'info',
		message: `Agent shutting down (signal=${signal}, uptime=${Math.round(uptimeMs / 1000)}s, exit=${exitCode})`,
		fingerprint: `system:shutdown:${invocationId}`,
		metadata: { ...processMetadata(), signal, exitCode },
	});
	writeHeartbeat(false);
}

export function emitFatal(reason: string): void {
	if (!bus) return;
	const reasonHash = fingerprint(`system:fatal:${reason}`);
	bus.submit({
		source: 'system',
		category: 'lifecycle',
		severity: 'critical',
		message: `Fatal error: ${reason}`,
		fingerprint: `system:fatal:${reasonHash}`,
		metadata: { ...processMetadata(), reason },
	});
}

export function emitCrash(kind: 'uncaughtException' | 'unhandledRejection', errorMsg: string): void {
	if (!bus) return;
	bus.submit({
		source: 'system',
		category: 'lifecycle',
		severity: 'critical',
		message: `${kind}: ${errorMsg}`,
		fingerprint: `system:crash:${kind}`,
		metadata: { ...processMetadata(), kind, error: errorMsg },
	});
}

export function emitWatchdogDrift(driftMs: number, expectedIntervalMs: number): void {
	if (!bus) return;
	bus.submit({
		source: 'system',
		category: 'lifecycle',
		severity: 'warning',
		message: `Watchdog timer drift detected (${driftMs}ms, expected ${expectedIntervalMs}ms)`,
		fingerprint: 'system:watchdog-drift',
		metadata: { ...processMetadata(), driftMs, expectedIntervalMs },
	});
}

export function emitWatchdogSkip(consecutiveSkips: number): void {
	if (!bus) return;
	bus.submit({
		source: 'system',
		category: 'lifecycle',
		severity: 'critical',
		message: `Watchdog ping withheld — health check failed (${consecutiveSkips} consecutive skips, systemd will restart)`,
		fingerprint: 'system:watchdog-skip',
		metadata: { ...processMetadata(), consecutiveSkips },
	});
}
