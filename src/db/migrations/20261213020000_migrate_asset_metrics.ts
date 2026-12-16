import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

/**
 * Copies resolvable asset_metrics rows into asset_point_bindings,
 * then deletes the migrated rows. Rows that cannot be resolved to
 * a unique point_uuid are left in asset_metrics for manual resolution.
 */
function up(db: DatabaseSync): void {
	const tableExists = db.prepare(
		"SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'asset_metrics' LIMIT 1",
	).get();
	if (!tableExists) return;

	const metrics = db.prepare(`
		SELECT m.id, m.asset_id, m.device_uuid, m.endpoint_uuid, m.metric
		FROM asset_metrics m
	`).all() as Array<{
		id: number; asset_id: number; device_uuid: string;
		endpoint_uuid: string | null; metric: string;
	}>;

	if (!metrics.length) return;

	const findPoint = db.prepare(`
		SELECT pi.point_uuid
		FROM point_identity pi
		INNER JOIN point_identity_address pia
			ON pia.point_uuid = pi.point_uuid AND pia.endpoint_uuid = pi.endpoint_uuid
		INNER JOIN point_name_mappings pnm
			ON pnm.device_key = pi.device_uuid AND (pnm.raw_name = ? OR pnm.normalized_name = ?)
		WHERE pi.endpoint_uuid = ? AND pi.device_uuid = ?
		LIMIT 2
	`);

	const existsBinding = db.prepare(
		'SELECT 1 FROM asset_point_bindings WHERE point_uuid = ? LIMIT 1',
	);

	const insertBinding = db.prepare(`
		INSERT INTO asset_point_bindings (asset_id, point_uuid, endpoint_uuid, device_uuid, metric)
		VALUES (?, ?, ?, ?, ?)
	`);

	const deleteMetric = db.prepare('DELETE FROM asset_metrics WHERE id = ?');

	let migrated = 0;
	for (const row of metrics) {
		if (!row.endpoint_uuid) continue;

		const matches = findPoint.all(
			row.metric, row.metric, row.endpoint_uuid, row.device_uuid,
		) as Array<{ point_uuid: string }>;

		if (matches.length !== 1) continue;

		const pointUuid = matches[0].point_uuid;

		if (existsBinding.get(pointUuid)) continue;

		insertBinding.run(row.asset_id, pointUuid, row.endpoint_uuid, row.device_uuid, row.metric);
		deleteMetric.run(row.id);
		migrated++;
	}

	if (migrated > 0) {
		// Log migration count via a no-op — the caller reads stderr in dev
		void migrated;
	}
}

export const migration: NativeSqliteMigration = {
	name: '20261213020000_migrate_asset_metrics.js',
	up,
};
