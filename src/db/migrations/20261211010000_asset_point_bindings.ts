import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS asset_point_bindings (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			asset_id INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
			point_uuid TEXT NOT NULL UNIQUE,
			endpoint_uuid TEXT NOT NULL,
			device_uuid TEXT,
			metric TEXT NOT NULL,
			created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
			FOREIGN KEY (point_uuid, endpoint_uuid)
				REFERENCES point_identity (point_uuid, endpoint_uuid) ON DELETE CASCADE
		);
		CREATE INDEX IF NOT EXISTS idx_asset_point_bindings_asset_id ON asset_point_bindings (asset_id);
	`);
}

export const migration: NativeSqliteMigration = {
	name: '20261211010000_asset_point_bindings.js',
	up,
};
