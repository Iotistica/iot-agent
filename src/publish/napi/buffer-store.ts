import * as path from 'path';
import { getDatabasePath } from '../../db/db-path';

export interface NativeBufferStoreInstance {
	enqueue(recordJson: string): Promise<number>;
	enqueueClaimed(recordJson: string, lockId: string, lockedAtIso?: string): Promise<number>;
	dequeueReady(limit: number, lockTimeoutMs: number, maxRetries: Option<number>, scopeJson: Option<string>): Promise<string>;
	deleteByIds(idsJson: string): Promise<number>;
	markRetryFailed(id: number, error: string, nextRetryAtIso?: string): Promise<void>;
	dropByIds(idsJson: string): Promise<number>;
	deleteOldest(limit: number, preserveCritical: boolean): Promise<number>;
	cleanupExpired(maxRetries: Option<number>, lockTimeoutMs: number): Promise<number>;
	getStats(): Promise<string>;
	getExplorerDestinationQueue(): Promise<string>;
	canAcceptMessage(payloadBytes: number): Promise<string>;
	clear(): Promise<void>;
	getByEndpoint(endpointName: string, limit: number): Promise<string>;
	deleteByDestination(destinationId: number): Promise<number>;
	getStatsByDestination(destinationId: number): Promise<string>;
	walCheckpoint(): Promise<void>;
	shutdown(): Promise<void>;
	incrementDropped(amount?: number): Promise<void>;
}

type Option<T> = T | null | undefined;

interface NativeBufferBinding {
	NativeBufferStore: new (databasePath: string) => NativeBufferStoreInstance;
}

let instance: NativeBufferStoreInstance | null = null;

function loadNativeBinding(): NativeBufferBinding {
	const bindingPath = path.join(__dirname, '..', '..', '..', 'modules', 'publish', 'publish.node');
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const binding = require(bindingPath) as Record<string, unknown>;
	if (!binding.NativeBufferStore) {
		throw new Error(`publish.node loaded but NativeBufferStore not found (exports: ${Object.keys(binding).join(', ')})`);
	}
	return binding as unknown as NativeBufferBinding;
}

export function initRustBufferStore(logger?: { infoSync: (msg: string, ctx?: object) => void; warnSync: (msg: string, ctx?: object) => void }): void {
	const binding = loadNativeBinding();
	const bufferDbPath = path.join(path.dirname(getDatabasePath()), 'buffer.sqlite');
	instance = new binding.NativeBufferStore(bufferDbPath);
	logger?.infoSync('[BufferStore] Native Rust buffer store initialized', { path: bufferDbPath });
}

export function getRustBufferStore(): NativeBufferStoreInstance | null {
	return instance;
}

export async function shutdownRustBufferStore(): Promise<void> {
	if (!instance) return;
	try {
		await instance.shutdown();
	} finally {
		instance = null;
	}
}
