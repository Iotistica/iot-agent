import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	const rows = db.prepare(
		`SELECT id, state FROM stateSnapshot WHERE type IN ('target', 'current')`
	).all() as Array<{ id: number; state: string }>;

	const update = db.prepare(`UPDATE stateSnapshot SET state = ? WHERE id = ?`);

	let stripped = 0;
	for (const row of rows) {
		try {
			const parsed = JSON.parse(row.state);
			const endpoints = parsed?.config?.endpoints;
			if (!Array.isArray(endpoints)) continue;

			let changed = false;
			for (const ep of endpoints) {
				if ('dataPoints' in ep) { delete ep.dataPoints; changed = true; }
				if ('data_points' in ep) { delete ep.data_points; changed = true; }
			}

			if (changed) {
				update.run(JSON.stringify(parsed), row.id);
				stripped++;
			}
		} catch {
			// Skip rows with unparseable JSON
		}
	}

	if (stripped > 0) {
		// VACUUM runs after the migration transaction commits (see post-migration
		// checkpoint in connection.ts). Cannot run inside a transaction.
	}
}

export const migration: NativeSqliteMigration = {
	name: '20261206010000_strip_state_datapoints.js',
	up,
};
