import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS equipment_types (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL UNIQUE COLLATE NOCASE,
			description TEXT,
			created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		)
	`);

	const existing = db.prepare('SELECT DISTINCT asset_type FROM assets WHERE asset_type IS NOT NULL AND asset_type != ?').all('') as unknown as Array<{ asset_type: string }>;
	const templateTypes = db.prepare('SELECT DISTINCT asset_type FROM asset_templates WHERE asset_type IS NOT NULL AND asset_type != ?').all('') as unknown as Array<{ asset_type: string }>;

	const names = new Set<string>();
	for (const row of existing) names.add(row.asset_type);
	for (const row of templateTypes) names.add(row.asset_type);

	const insert = db.prepare('INSERT OR IGNORE INTO equipment_types (name) VALUES (?)');
	for (const name of names) insert.run(name);
}

export const migration: NativeSqliteMigration = {
	name: '20261213050000_create_equipment_types.js',
	up,
};
