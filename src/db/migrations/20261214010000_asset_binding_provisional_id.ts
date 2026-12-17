import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	const hasColumn = db.prepare(`
		SELECT 1 FROM pragma_table_info('asset_point_bindings') WHERE name = 'provisional_point_id'
	`).get();
	if (!hasColumn) {
		db.exec(`ALTER TABLE asset_point_bindings ADD COLUMN provisional_point_id TEXT`);
	}

	// Backfill: for each binding, find the provisional_point_id from point_name_mappings
	// by joining through endpoints to match endpoint_uuid → endpoint name, then matching
	// on normalized_name (stored as metric) and device_key.
	const rows = db.prepare(`
		SELECT b.id, b.endpoint_uuid, b.device_uuid, b.metric
		FROM asset_point_bindings b
		WHERE b.provisional_point_id IS NULL
	`).all() as Array<{ id: number; endpoint_uuid: string; device_uuid: string | null; metric: string }>;

	const findByDeviceKey = db.prepare(`
		SELECT provisional_point_id FROM point_name_mappings
		WHERE endpoint_name = (SELECT name FROM endpoints WHERE uuid = ?)
		AND device_key = ?
		AND (normalized_name = ? OR raw_name = ? OR normalized_name LIKE '%.' || ?)
		LIMIT 1
	`);

	const findByEndpointKey = db.prepare(`
		SELECT provisional_point_id FROM point_name_mappings
		WHERE endpoint_name = (SELECT name FROM endpoints WHERE uuid = ?)
		AND device_key = ?
		AND (normalized_name = ? OR raw_name = ? OR normalized_name LIKE '%.' || ?)
		LIMIT 1
	`);

	const update = db.prepare(`UPDATE asset_point_bindings SET provisional_point_id = ? WHERE id = ?`);

	for (const row of rows) {
		let found: { provisional_point_id: string } | undefined;

		if (row.device_uuid) {
			found = findByDeviceKey.get(row.endpoint_uuid, row.device_uuid, row.metric, row.metric, row.metric) as typeof found;
		}
		if (!found) {
			found = findByEndpointKey.get(row.endpoint_uuid, row.endpoint_uuid, row.metric, row.metric, row.metric) as typeof found;
		}
		if (!found) {
			found = findByEndpointKey.get(row.endpoint_uuid, '', row.metric, row.metric, row.metric) as typeof found;
		}

		if (found?.provisional_point_id) {
			update.run(found.provisional_point_id, row.id);
		}
	}
}

export const migration: NativeSqliteMigration = {
	name: '20261214010000_asset_binding_provisional_id.js',
	up,
};
