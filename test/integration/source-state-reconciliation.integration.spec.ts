import { DatabaseSync } from 'node:sqlite';
import { ConfigManager } from '../../src/core/config.js';
import { EndpointDataPointModel } from '../../src/db/models/endpoint-data-points.model.js';
import * as sqlite from '../../src/db/sqlite.js';

describe('source-only reconciliation', () => {
	it('updates one source without reading or rewriting 200,000 stored points', async () => {
		const db = new DatabaseSync(':memory:');
		try {
			db.exec(`
				CREATE TABLE endpoints (
					id INTEGER PRIMARY KEY, uuid TEXT, fingerprint TEXT, name TEXT, protocol TEXT,
					group_name TEXT, enabled INTEGER, poll_interval INTEGER, connection TEXT,
					metadata TEXT, lastSeenAt TEXT, created_at TEXT, updated_at TEXT
				);
				CREATE TABLE devices (id INTEGER PRIMARY KEY, endpoint_id INTEGER, enabled INTEGER, updated_at TEXT);
				CREATE TABLE endpoint_data_points (endpoint_id INTEGER, point_key TEXT, configuration TEXT);
			`);
			const insert = db.prepare(`INSERT INTO endpoints
				(id, uuid, name, protocol, enabled, poll_interval, connection, updated_at)
				VALUES (?, ?, ?, 'opcua', 1, 5000, ?, 'before')`);
			const sources = Array.from({ length: 20 }, (_, i) => ({
				id: `source-${i}`, uuid: `source-${i}`, name: `source-${i}`,
				protocol: 'opcua', enabled: true, pollInterval: 5000,
				connection: { endpointUrl: `opc.tcp://host-${i}:4840` },
			}));
			sources.forEach((source, i) => insert.run(i + 1, source.uuid, source.name, JSON.stringify(source.connection)));
			db.exec(`WITH RECURSIVE points(n) AS (
				SELECT 1 UNION ALL SELECT n + 1 FROM points WHERE n < 200000
			) INSERT INTO endpoint_data_points SELECT ((n - 1) % 20) + 1, CAST(n AS TEXT), '{}' FROM points`);

			jest.spyOn(sqlite, 'getDatabase').mockReturnValue(db);
			const pointReads = jest.spyOn(EndpointDataPointModel, 'getByEndpoint');
			const pointWrites = jest.spyOn(EndpointDataPointModel, 'replaceInTransaction');
			const manager = new ConfigManager();
			(manager as any).currentConfig = { endpoints: sources };
			jest.spyOn(manager as any, 'syncMosquittoAuthToFiles').mockResolvedValue(undefined);
			jest.spyOn(manager as any, 'saveCurrentConfigToDB').mockResolvedValue(undefined);
			const target = sources.map((source, i) => i === 7 ? { ...source, name: 'renamed' } : source);

			const result = await manager.setTarget({ endpoints: target } as any);
			expect(result.devicesUpdated).toBe(1);
			expect(result.changedProtocols).toEqual(['opcua']);
			expect(db.prepare("SELECT uuid FROM endpoints WHERE updated_at != 'before'").all())
				.toEqual([{ uuid: 'source-7' }]);
			expect(db.prepare('SELECT COUNT(*) AS count FROM endpoint_data_points').get()?.count).toBe(200000);
			const current = await manager.getCurrentConfig();
			expect(current.endpoints).toHaveLength(20);
			expect(current.endpoints?.every((endpoint) =>
				!('dataPoints' in endpoint) && !('data_points' in endpoint),
			)).toBe(true);
			expect(pointReads).not.toHaveBeenCalled();
			expect(pointWrites).not.toHaveBeenCalled();

			const unchanged = await manager.setTarget({ endpoints: target } as any);
			expect(unchanged.devicesUpdated).toBe(0);

			db.prepare('UPDATE endpoints SET name = ? WHERE uuid = ?').run('local-edit', 'source-8');
			const localTarget = target.map((source, i) => i === 8 ? { ...source, name: 'local-edit' } : source);
			const localResult = await manager.setTarget({ endpoints: localTarget } as any);
			expect(localResult.devicesUpdated).toBe(1);
			expect(localResult.changedProtocols).toEqual(['opcua']);
			expect(pointReads).not.toHaveBeenCalled();
		} finally {
			jest.restoreAllMocks();
			db.close();
		}
	});
});
