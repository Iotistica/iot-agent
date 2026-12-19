import type { DatabaseSync } from 'node:sqlite';
import { getDatabase, transact } from '../sqlite';

export class EndpointDataPointModel {
	// OPC UA identity is known. Other protocols use explicit keys if supplied,
	// otherwise positional identity until their adapter contracts are audited.
	static pointKey(protocol: string, point: any, position: number): string {
		if (protocol === 'opcua' && typeof point.nodeId === 'string' && point.nodeId) return point.nodeId;
		if (typeof point.point_key === 'string' && point.point_key) return point.point_key;
		return `position:${position}`;
	}

	static getByEndpoint(endpointId: number): any[] {
		const rows = getDatabase().prepare(`SELECT configuration FROM endpoint_data_points
			WHERE endpoint_id = ? ORDER BY position, id`).all(endpointId) as { configuration: string }[];
		return rows.map(row => JSON.parse(row.configuration));
	}

	static getPaginated(endpointId: number, limit = 500, offset = 0): any[] {
		if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid pagination');
		const rows = getDatabase().prepare(`SELECT id, point_key, name, position, configuration
			FROM endpoint_data_points WHERE endpoint_id = ? ORDER BY position, id LIMIT ? OFFSET ?`)
			.all(endpointId, limit, offset) as { configuration: string }[];
		return rows.map(row => ({ ...row, configuration: JSON.parse(row.configuration) }));
	}

	static getByPointKey(endpointId: number, key: string): any | null {
		const row = getDatabase().prepare('SELECT configuration FROM endpoint_data_points WHERE endpoint_id = ? AND point_key = ?')
			.get(endpointId, key) as { configuration: string } | undefined;
		return row ? JSON.parse(row.configuration) : null;
	}

	static count(endpointId: number): number {
		return Number(getDatabase().prepare('SELECT COUNT(*) AS count FROM endpoint_data_points WHERE endpoint_id = ?').get(endpointId)?.count);
	}

	static countAll(): Map<number, number> {
		const rows = getDatabase().prepare('SELECT endpoint_id, COUNT(*) AS count FROM endpoint_data_points GROUP BY endpoint_id').all() as { endpoint_id: number; count: number }[];
		return new Map(rows.map(r => [r.endpoint_id, r.count]));
	}

	// Caller MUST own a transaction. Never nest transact() here.
	static replaceInTransaction(db: DatabaseSync, endpointId: number, protocol: string, points: any[]): void {
		if (!Array.isArray(points)) throw new Error('data_points must be an array');
		db.prepare('DELETE FROM endpoint_data_points WHERE endpoint_id = ?').run(endpointId);
		const insert = db.prepare(`INSERT INTO endpoint_data_points (endpoint_id, point_key, name, position, configuration) VALUES (?, ?, ?, ?, ?)`);
		for (const [position, point] of points.entries()) {
			if (!point || typeof point !== 'object' || Array.isArray(point)) throw new Error(`Invalid point at ${position}`);
			const key = this.pointKey(protocol, point, position);
			insert.run(endpointId, key, String(point.name ?? point.browseName ?? key), position, JSON.stringify(point));
		}
	}

	static replaceAll(endpointId: number, points: any[]): void {
		const db = getDatabase();
		transact(db, () => {
			const endpoint = db.prepare('SELECT protocol FROM endpoints WHERE id = ?').get(endpointId);
			if (!endpoint) throw new Error('Endpoint not found');
			this.replaceInTransaction(db, endpointId, String(endpoint.protocol), points);
			db.prepare('UPDATE endpoints SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), endpointId);
		});
	}

	// Replace one complete configuration; changing identity requires replaceAll.
	static updatePoint(endpointId: number, key: string, point: any): boolean {
		if (!point || typeof point !== 'object' || Array.isArray(point)) throw new Error('Invalid point');
		const db = getDatabase();
		let changed = false;
		transact(db, () => {
			const row = db.prepare(`SELECT p.position, e.protocol FROM endpoint_data_points p JOIN endpoints e ON e.id = p.endpoint_id WHERE p.endpoint_id = ? AND p.point_key = ?`).get(endpointId, key);
			if (!row) return;
			if (this.pointKey(String(row.protocol), point, Number(row.position)) !== key) throw new Error('Point identity cannot change');
			changed = Number(db.prepare('UPDATE endpoint_data_points SET name = ?, configuration = ? WHERE endpoint_id = ? AND point_key = ?').run(String(point.name ?? point.browseName ?? key), JSON.stringify(point), endpointId, key).changes) > 0;
			if (changed) db.prepare('UPDATE endpoints SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), endpointId);
		});
		return changed;
	}
}
