import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	db.exec(`ALTER TABLE asset_templates ADD COLUMN priority INTEGER NOT NULL DEFAULT 0`);
	db.exec(`ALTER TABLE asset_templates ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1`);
}

export const migration: NativeSqliteMigration = {
	name: '20261213040000_asset_template_priority_enabled.js',
	up,
};
