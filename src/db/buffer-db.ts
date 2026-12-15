import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { getDatabasePath } from './db-path';
import type { AgentLogger } from '../logging/agent-logger';
import { LogComponents } from '../logging/types';

const bufferDbPath = path.join(path.dirname(getDatabasePath()), 'buffer.sqlite');

let bufferDb: DatabaseSync | undefined;
let shuttingDown = false;

const closeCallbacks: Array<() => void> = [];

export function onBufferDatabaseClose(fn: () => void): void {
	closeCallbacks.push(fn);
}

export function initBufferDatabase(logger?: AgentLogger): void {
	if (bufferDb) return;

	const busyTimeoutMs = Number.parseInt(process.env.SQLITE_BUSY_TIMEOUT_MS || '15000', 10);
	const safeBusyTimeoutMs = Number.isFinite(busyTimeoutMs) && busyTimeoutMs > 0 ? busyTimeoutMs : 15000;

	let step = 'open';
	try {
		const db = new DatabaseSync(bufferDbPath);

		step = 'busy_timeout';
		db.exec(`PRAGMA busy_timeout = ${safeBusyTimeoutMs}`);

		step = 'journal_mode';
		const journal = db.prepare('PRAGMA journal_mode = WAL').get() as { journal_mode?: string } | undefined;
		if (journal?.journal_mode !== 'wal') {
			logger?.warnSync('Buffer database WAL mode not confirmed', {
				component: LogComponents.database,
				journal,
				path: bufferDbPath,
			});
		}

		step = 'foreign_keys';
		db.exec('PRAGMA foreign_keys = ON');

		if (process.env.SQLITE_READONLY_MODE === 'true') {
			step = 'query_only';
			db.exec('PRAGMA query_only = ON');
		}

		step = 'schema';
		db.exec(`
			CREATE TABLE IF NOT EXISTS message_buffer (
				id             INTEGER PRIMARY KEY AUTOINCREMENT,
				endpoint_name  VARCHAR(255) NOT NULL,
				topic          VARCHAR(500) NOT NULL,
				qos            INTEGER NOT NULL DEFAULT 1,
				payload        TEXT NOT NULL,
				payload_bytes  INTEGER NOT NULL,
				retry_count    INTEGER NOT NULL DEFAULT 0,
				last_retry_at  DATETIME,
				last_error     TEXT,
				created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
				expires_at     DATETIME NOT NULL,
				msg_id         VARCHAR(255),
				next_retry_at  DATETIME,
				is_critical    INTEGER NOT NULL DEFAULT 0,
				status         VARCHAR(20) NOT NULL DEFAULT 'queued',
				lock_id        VARCHAR(64),
				locked_at      DATETIME,
				destination_id INTEGER
			);

			CREATE TABLE IF NOT EXISTS message_buffer_metadata (
				key        VARCHAR(100) PRIMARY KEY,
				value      TEXT NOT NULL,
				updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
			);

			INSERT OR IGNORE INTO message_buffer_metadata (key, value, updated_at) VALUES
				('max_records',     '10000',                        CURRENT_TIMESTAMP),
				('max_bytes',       '52428800',                     CURRENT_TIMESTAMP),
				('ttl_hours',       '72',                           CURRENT_TIMESTAMP),
				('last_cleanup_at', '1970-01-01T00:00:00.000Z',    CURRENT_TIMESTAMP),
				('total_buffered',  '0',                            CURRENT_TIMESTAMP),
				('total_flushed',   '0',                            CURRENT_TIMESTAMP),
				('total_dropped',   '0',                            CURRENT_TIMESTAMP);

			CREATE INDEX IF NOT EXISTS idx_message_buffer_endpoint_name ON message_buffer (endpoint_name);
			CREATE INDEX IF NOT EXISTS idx_message_buffer_expires_at ON message_buffer (expires_at);
			CREATE INDEX IF NOT EXISTS idx_message_buffer_lock_id ON message_buffer (lock_id);
			CREATE INDEX IF NOT EXISTS idx_message_buffer_lock_recovery ON message_buffer (status, locked_at);
			CREATE INDEX IF NOT EXISTS idx_message_buffer_ready ON message_buffer (status, next_retry_at, created_at);
			CREATE INDEX IF NOT EXISTS idx_message_buffer_status_lock_created ON message_buffer (status, lock_id, created_at);
			CREATE INDEX IF NOT EXISTS idx_message_buffer_status_retry ON message_buffer (status, next_retry_at);
			CREATE INDEX IF NOT EXISTS message_buffer_created_at_index ON message_buffer (created_at);
			CREATE INDEX IF NOT EXISTS message_buffer_endpoint_name_created_at_index ON message_buffer (endpoint_name, created_at);
			CREATE INDEX IF NOT EXISTS message_buffer_is_critical_index ON message_buffer (is_critical);
			CREATE INDEX IF NOT EXISTS message_buffer_msg_id_index ON message_buffer (msg_id);
			CREATE INDEX IF NOT EXISTS idx_message_buffer_destination_id ON message_buffer (destination_id);
			CREATE INDEX IF NOT EXISTS idx_message_buffer_dest_status ON message_buffer (destination_id, status, next_retry_at, created_at);
		`);

		step = 'quick_check';
		const integrity = db.prepare('PRAGMA quick_check').all() as Array<{ quick_check?: string }>;
		if (integrity.some(row => row.quick_check !== 'ok')) {
			throw new Error(`Buffer database integrity check failed: ${JSON.stringify(integrity)}`);
		}

		step = 'wal_checkpoint';
		db.exec('PRAGMA wal_checkpoint(TRUNCATE)');

		bufferDb = db;

		logger?.infoSync('Buffer database initialized', {
			component: LogComponents.database,
			path: bufferDbPath,
		});
	} catch (error) {
		logger?.errorSync(
			'Buffer database initialization failed',
			error instanceof Error ? error : new Error(String(error)),
			{ component: LogComponents.database, path: bufferDbPath, step },
		);
		throw error;
	}
}

export function getBufferDatabase(): DatabaseSync {
	if (!bufferDb) {
		throw new Error('Buffer database not initialized — call initBufferDatabase() first');
	}
	return bufferDb;
}

export function closeBufferDatabase(): void {
	if (!bufferDb) return;
	for (const cb of closeCallbacks) {
		try { cb(); } catch { /* ignore teardown errors */ }
	}
	bufferDb.close();
	bufferDb = undefined;
}

let lastPassiveCheckpointMs = 0;
const PASSIVE_CHECKPOINT_INTERVAL_MS = 60_000;

export function bufferWalCheckpointIfDue(): boolean {
	const now = Date.now();
	if (now - lastPassiveCheckpointMs < PASSIVE_CHECKPOINT_INTERVAL_MS) return false;
	lastPassiveCheckpointMs = now;
	try {
		getBufferDatabase().exec('PRAGMA wal_checkpoint(PASSIVE)');
		return true;
	} catch {
		return false;
	}
}

export async function shutdownBufferDatabase(signal?: string): Promise<void> {
	if (shuttingDown) return;
	shuttingDown = true;

	if (signal) {
		console.log(`[${signal}] Shutting down buffer database...`);
	}

	try {
		await new Promise(resolve => setTimeout(resolve, 200));

		try {
			getBufferDatabase().exec('PRAGMA wal_checkpoint(TRUNCATE)');
		} catch {
			// DB may already be closed or uninitialized
		}

		closeBufferDatabase();

		if (signal) {
			console.log(`[${signal}] Buffer database closed`);
		}
	} catch (err: any) {
		console.error('Buffer database shutdown error:', err.message);
	} finally {
		shuttingDown = false;
	}
}
