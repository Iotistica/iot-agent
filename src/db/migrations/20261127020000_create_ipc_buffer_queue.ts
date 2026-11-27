import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
    db.exec(`
        CREATE TABLE IF NOT EXISTS ipc_buffer_queue (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id     TEXT NOT NULL,
            created_at    INTEGER NOT NULL,
            reading_count INTEGER NOT NULL,
            payload_size  INTEGER NOT NULL,
            payload       BLOB NOT NULL
        )
    `);

    db.exec(`
        CREATE INDEX IF NOT EXISTS idx_ipc_buffer_source
        ON ipc_buffer_queue (source_id, id)
    `);
}

export const migration: NativeSqliteMigration = {
    name: '20261127020000_create_ipc_buffer_queue.js',
    up,
};