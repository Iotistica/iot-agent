import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	db.exec(`
		DROP INDEX IF EXISTS idx_asset_metrics_asset_id;
		DROP INDEX IF EXISTS idx_asset_metrics_unique;
		DROP TABLE IF EXISTS asset_metrics;
	`);
}

export const migration: NativeSqliteMigration = {
	name: '20261213030000_drop_asset_metrics.js',
	up,
};
