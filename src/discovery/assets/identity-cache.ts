import { getDatabase } from '../../db/sqlite.js';

export interface AssetIdentity {
	assetUuid: string;
	assetName: string;
	assetType: string | null;
	criticality: string;
	metric: string;
}

interface BindingRow {
	point_uuid: string;
	endpoint_uuid: string;
	device_uuid: string | null;
	metric: string;
	asset_uuid: string;
	asset_name: string;
	asset_type: string | null;
	criticality: string;
}

interface PnmRow {
	device_key: string;
	raw_name: string;
	normalized_name: string;
	provisional_point_id: string;
}

const QUERY = `
	SELECT
		b.point_uuid,
		b.endpoint_uuid,
		b.device_uuid,
		b.metric,
		a.uuid  AS asset_uuid,
		a.name  AS asset_name,
		a.asset_type,
		a.criticality
	FROM asset_point_bindings b
	JOIN assets a ON a.id = b.asset_id
`;

const PNM_BY_DEVICE_KEYS = `
	SELECT device_key, raw_name, normalized_name, provisional_point_id
	FROM point_name_mappings
	WHERE device_key IN (SELECT DISTINCT device_uuid FROM asset_point_bindings
	                     UNION SELECT DISTINCT endpoint_uuid FROM asset_point_bindings)
	  AND provisional_point_id IS NOT NULL
`;

export class AssetIdentityCache {
	private byPointUuid = new Map<string, AssetIdentity>();
	private byProvisionalPointId = new Map<string, AssetIdentity>();

	reload(): void {
		const db = getDatabase();
		const rows = db.prepare(QUERY).all() as unknown as BindingRow[];
		const nextByPointUuid = new Map<string, AssetIdentity>();
		const nextByProvisionalId = new Map<string, AssetIdentity>();
		for (const row of rows) {
			const identity: AssetIdentity = {
				assetUuid: row.asset_uuid,
				assetName: row.asset_name,
				assetType: row.asset_type,
				criticality: row.criticality,
				metric: row.metric,
			};
			nextByPointUuid.set(row.point_uuid, identity);
		}

		try {
			const pnmRows = db.prepare(PNM_BY_DEVICE_KEYS).all() as unknown as PnmRow[];
			const pnmByDeviceKey = new Map<string, PnmRow[]>();
			for (const pnm of pnmRows) {
				let list = pnmByDeviceKey.get(pnm.device_key);
				if (!list) { list = []; pnmByDeviceKey.set(pnm.device_key, list); }
				list.push(pnm);
			}
			for (const row of rows) {
				const candidates = pnmByDeviceKey.get(row.device_uuid ?? row.endpoint_uuid) ?? [];
				const suffix = `.${row.metric}`;
				for (const pnm of candidates) {
					if (pnm.raw_name === row.metric || pnm.normalized_name.endsWith(suffix)) {
						const identity = nextByPointUuid.get(row.point_uuid);
						if (identity) nextByProvisionalId.set(pnm.provisional_point_id, identity);
					}
				}
			}
		} catch {
			// Bridge may fail if point_name_mappings schema differs; non-fatal.
		}

		this.byPointUuid = nextByPointUuid;
		this.byProvisionalPointId = nextByProvisionalId;
	}

	lookup(pointUuid: string | undefined): AssetIdentity | undefined {
		if (!pointUuid) return undefined;
		return this.byPointUuid.get(pointUuid) ?? this.byProvisionalPointId.get(pointUuid);
	}

	get size(): number {
		return this.byPointUuid.size;
	}
}
