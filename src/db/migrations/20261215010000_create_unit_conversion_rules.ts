import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS unit_conversion_rules (
			id           INTEGER PRIMARY KEY AUTOINCREMENT,
			source_unit  TEXT NOT NULL,
			target_unit  TEXT NOT NULL,
			source_system TEXT,
			created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
			UNIQUE (source_unit, source_system),
			FOREIGN KEY (source_unit) REFERENCES unit_definitions(canonical_unit),
			FOREIGN KEY (target_unit) REFERENCES unit_definitions(canonical_unit)
		)
	`);
}

export const migration: NativeSqliteMigration = {
	name: '20261215010000_create_unit_conversion_rules.js',
	up,
};
