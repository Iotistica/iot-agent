import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	const row = db.prepare(
		`SELECT COUNT(*) as cnt FROM message_schema_drift_log`
	).get() as { cnt: number };

	if (row.cnt > 50000) {
		db.prepare(`
			DELETE FROM message_schema_drift_log
			WHERE id NOT IN (
				SELECT id FROM message_schema_drift_log
				ORDER BY detected_at DESC
				LIMIT 50000
			)
		`).run();
	}
}

export const migration: NativeSqliteMigration = {
	name: '20261206020000_trim_drift_log.js',
	up,
};
