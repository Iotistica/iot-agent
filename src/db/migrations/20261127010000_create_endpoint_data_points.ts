import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	// ── endpoint_data_points ────────────────────────────────────────────
	// Store individual protocol data point configurations separately
	// from endpoints to support efficient retrieval, updates and pagination.
	db.exec(`
		CREATE TABLE IF NOT EXISTS endpoint_data_points (
			id            INTEGER PRIMARY KEY,
			endpoint_id   INTEGER NOT NULL,
			point_key     TEXT NOT NULL,
			name          TEXT NOT NULL,
			position      INTEGER NOT NULL DEFAULT 0,
			configuration TEXT NOT NULL
				CHECK (json_valid(configuration)),

			FOREIGN KEY (endpoint_id)
				REFERENCES endpoints(id)
				ON DELETE CASCADE,

			UNIQUE (endpoint_id, point_key)
		)
	`);

	// ── indexes ────────────────────────────────────────────────────────
	// Supports ordered point retrieval and pagination per endpoint.
	db.exec(`
		CREATE INDEX IF NOT EXISTS idx_endpoint_points_position
		ON endpoint_data_points (endpoint_id, position)
	`);
}

export const migration: NativeSqliteMigration = {
	name: '20261127010000_create_endpoint_data_points.js',
	up,
};