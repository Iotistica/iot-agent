import type { DatabaseSync } from 'node:sqlite';
import { getDatabase } from '../sqlite';

export interface AssetPointBinding {
	id: number;
	asset_id: number;
	point_uuid: string;
	endpoint_uuid: string;
	device_uuid: string | null;
	metric: string;
	provisional_point_id: string | null;
	created_at: string;
}

export class AssetMetricModel {
	private static getDb(): DatabaseSync {
		return getDatabase();
	}

	static listPointsByAssetId(assetId: number): AssetPointBinding[] {
		return this.getDb().prepare('SELECT * FROM asset_point_bindings WHERE asset_id = ? ORDER BY id')
			.all(assetId) as unknown as AssetPointBinding[];
	}

	static createPoint(data: Omit<AssetPointBinding, 'id' | 'created_at'>): void {
		this.getDb().prepare(`
			INSERT INTO asset_point_bindings (asset_id, point_uuid, endpoint_uuid, device_uuid, metric, provisional_point_id)
			VALUES (?, ?, ?, ?, ?, ?)
		`).run(data.asset_id, data.point_uuid, data.endpoint_uuid, data.device_uuid, data.metric, data.provisional_point_id);
	}

	static deletePoint(assetId: number, bindingId: number): boolean {
		return this.getDb().prepare('DELETE FROM asset_point_bindings WHERE asset_id = ? AND id = ?')
			.run(assetId, bindingId).changes > 0;
	}

	static deletePointsByAssetId(assetId: number): void {
		this.getDb().prepare('DELETE FROM asset_point_bindings WHERE asset_id = ?').run(assetId);
	}
}
