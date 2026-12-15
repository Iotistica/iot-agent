import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	db.prepare(`DELETE FROM anomaly_baselines`).run();
}

export const migration: NativeSqliteMigration = {
	name: '20261207010000_reset_anomaly_baselines.js',
	up,
};
