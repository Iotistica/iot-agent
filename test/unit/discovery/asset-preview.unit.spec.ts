import { DatabaseSync } from 'node:sqlite';
import { EndpointModel } from '../../../src/db/models/endpoint.model';
import { getDatabase } from '../../../src/db/sqlite';
import { getConfiguredPointRows } from '../../../src/api/configured-points';
import { confirmAssets, previewAssets } from '../../../src/discovery/assets/asset-preview';
import { canonicalizeAddress } from '../../../src/points/canonical-address';

jest.mock('../../../src/db/sqlite', () => ({
	...jest.requireActual('../../../src/db/sqlite'),
	getDatabase: jest.fn(),
}));
jest.mock('../../../src/api/configured-points', () => ({ getConfiguredPointRows: jest.fn() }));
jest.mock('../../../src/api/actions', () => ({ getAdapterManager: jest.fn() }));

const rule = { type: 'tag-pattern' as const, template: '{asset}_{point}' };
const request = { sourceUuid: 'source', rule, classify: true };
let db: DatabaseSync;
let endpoint: Awaited<ReturnType<typeof EndpointModel.getByUuid>>;

function row(name: string, deviceUuid?: string) {
	return {
		name, protocolAddress: `ns=2;s=${name}`,
		canonicalStatus: 'resolved' as const, canonicalReason: null,
		identityStatus: 'resolved' as const, identityReason: null,
		...(deviceUuid && { deviceUuid }),
	};
}

function setRows(rows: ReturnType<typeof row>[]) {
	endpoint!.data_points = rows.map(point => ({ name: point.name }));
	jest.mocked(getConfiguredPointRows).mockReturnValue(rows);
}

beforeEach(() => {
	db = new DatabaseSync(':memory:');
	db.exec(`
		CREATE TABLE endpoints (id INTEGER PRIMARY KEY, uuid TEXT, name TEXT, protocol TEXT, connection TEXT, revision INTEGER);
		INSERT INTO endpoints VALUES (1, 'source', 'Source', 'modbus', '{}', 0);
		CREATE TABLE endpoint_data_points (id INTEGER PRIMARY KEY, endpoint_id INTEGER, point_key TEXT, name TEXT, position INTEGER, configuration TEXT);
		CREATE TABLE point_identity (point_uuid TEXT, endpoint_uuid TEXT, protocol TEXT, device_uuid TEXT);
		CREATE TABLE point_identity_address (endpoint_uuid TEXT, protocol TEXT, address_key TEXT, address_version INTEGER, point_uuid TEXT);
		CREATE TABLE devices (uuid TEXT, endpoint_id INTEGER, protocol TEXT, identifier TEXT);
		CREATE TABLE device_resolution_points (endpoint_id INTEGER, address TEXT, device_uuid TEXT);
		INSERT INTO devices VALUES ('device-a', 1, 'modbus', NULL), ('device-b', 1, 'modbus', NULL);
		CREATE TABLE assets (
			id INTEGER PRIMARY KEY, uuid TEXT NOT NULL, name TEXT NOT NULL, asset_type TEXT,
			criticality TEXT, manufacturer TEXT, model TEXT, rated_life_hours REAL, rated_cycles INTEGER,
			install_date INTEGER, last_service_date INTEGER, location TEXT, created_at TEXT, updated_at TEXT
		);
		CREATE TABLE asset_metrics (
			id INTEGER PRIMARY KEY, asset_id INTEGER, device_uuid TEXT, endpoint_uuid TEXT,
			metric TEXT, created_at TEXT, updated_at TEXT
		);
		CREATE TABLE asset_point_bindings (
			id INTEGER PRIMARY KEY, asset_id INTEGER, point_uuid TEXT UNIQUE, endpoint_uuid TEXT,
			device_uuid TEXT, metric TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
		);
	`);
	jest.mocked(getDatabase).mockReturnValue(db);
	endpoint = {
		id: 1, uuid: 'source', name: 'Source', protocol: 'modbus', enabled: true,
		poll_interval: 1000, connection: {}, data_points: [],
	};
	jest.spyOn(EndpointModel, 'getByUuid').mockImplementation(async () => endpoint);
	setRows([
		row('pump_pressure', 'device-a'), row('pump_flow', 'device-a'), row('pump_running', 'device-a'),
		row('tank_level', 'device-b'), row('tank_temperature', 'device-b'),
		row('pump_vibration'), row('unmatched'),
	]);
});

afterEach(() => {
	jest.restoreAllMocks();
	db.close();
});

it('previews multiple assets with optional classification and visible unresolved points', async () => {
	const preview = await previewAssets(request);
	expect(preview.candidates.map(c => [c.name, c.classification.assetType])).toEqual([
		['pump', 'Pump'], ['tank', 'Tank'],
	]);
	expect(preview.points.find(p => p.name === 'pump_vibration')?.unresolvedReason).toBe('Device association unavailable');
	expect(preview.unproposedPointAddresses).toContain(preview.points.find(p => p.name === 'unmatched')!.address);
	expect(db.prepare('SELECT count(*) AS n FROM assets').get()?.n).toBe(0);
	const withoutTemplates = await previewAssets({ ...request, classify: false });
	expect(withoutTemplates.candidates.every(c => c.classification.status === 'unknown')).toBe(true);
});

it('confirms verified bindings atomically and rejects duplicate confirmation', async () => {
	const preview = await previewAssets(request);
	const selection = { ...request, snapshotId: preview.snapshotId, candidateIds: preview.candidates.map(c => c.candidateId) };
	const created = await confirmAssets(selection);
	expect(created).toHaveLength(2);
	expect(db.prepare('SELECT count(*) AS n FROM asset_metrics').get()?.n).toBe(5);
	expect(db.prepare('SELECT endpoint_uuid FROM asset_metrics LIMIT 1').get()?.endpoint_uuid).toBe('source');
	await expect(confirmAssets(selection)).rejects.toThrow('conflicts');
	expect(db.prepare('SELECT count(*) AS n FROM assets').get()?.n).toBe(2);
});

it('rejects stale configuration and candidates without verified bindings', async () => {
	const preview = await previewAssets(request);
	endpoint!.data_points = [{ name: 'changed' }];
	await expect(confirmAssets({ ...request, snapshotId: preview.snapshotId, candidateIds: [preview.candidates[0].candidateId] }))
		.rejects.toThrow('changed');
	setRows([row('unbound_pressure')]);
	const unbound = await previewAssets(request);
	expect(unbound.candidates[0].conflicts).toContain('No verified point or metric bindings');
	await expect(confirmAssets({ ...request, snapshotId: unbound.snapshotId, candidateIds: [unbound.candidates[0].candidateId] }))
		.rejects.toThrow('conflicts');
});

it('rejects confirmation when persisted source evidence changes', async () => {
	const preview = await previewAssets(request);
	db.prepare('UPDATE endpoints SET revision = revision + 1 WHERE uuid = ?').run('source');
	await expect(confirmAssets({ ...request, snapshotId: preview.snapshotId, candidateIds: [preview.candidates[0].candidateId] }))
		.rejects.toThrow('changed');
});

it('previews explicit manual grouping without creating an asset', async () => {
	const inventory = await previewAssets({ sourceUuid: 'source', classify: true });
	const manual = {
		type: 'manual' as const,
		mappings: [{ id: 'sensor', name: 'Sensor', pointAddresses: [inventory.points[0].address, inventory.points[1].address] }],
	};
	const preview = await previewAssets({ sourceUuid: 'source', rule: manual, classify: false });
	expect(preview.candidates[0]).toMatchObject({ name: 'Sensor', classification: { status: 'unknown' } });
	expect(preview.candidates[0].bindings).toHaveLength(2);
	expect(db.prepare('SELECT count(*) AS n FROM assets').get()?.n).toBe(0);
});

it('rolls back all assets if a binding insert fails', async () => {
	db.exec(`CREATE TRIGGER reject_binding BEFORE INSERT ON asset_metrics
		WHEN NEW.metric = 'tank_level' BEGIN SELECT RAISE(ABORT, 'binding failure'); END;`);
	const preview = await previewAssets(request);
	await expect(confirmAssets({ ...request, snapshotId: preview.snapshotId, candidateIds: preview.candidates.map(c => c.candidateId) }))
		.rejects.toThrow('binding failure');
	expect(db.prepare('SELECT count(*) AS n FROM assets').get()?.n).toBe(0);
	expect(db.prepare('SELECT count(*) AS n FROM asset_metrics').get()?.n).toBe(0);
});

it('flags an existing metric even when the candidate has another name', async () => {
	db.exec(`INSERT INTO assets (id, uuid, name) VALUES (1, 'existing', 'Other');
		INSERT INTO asset_metrics (asset_id, device_uuid, metric) VALUES (1, 'device-a', 'pump_pressure');`);
	const preview = await previewAssets(request);
	expect(preview.candidates.find(c => c.name === 'pump')?.conflicts.join(' ')).toContain('already bound');
});

it('uses a matching configured Modbus slave when point identity has no device association', async () => {
	db.prepare('UPDATE devices SET identifier = ? WHERE uuid = ?').run('7', 'device-a');
	endpoint!.connection = { slaveId: 7 };
	setRows([row('pump_pressure')]);
	const preview = await previewAssets(request);
	expect(preview.candidates[0].bindings).toEqual([
		expect.objectContaining({ deviceUuid: 'device-a', metric: 'pump_pressure' }),
	]);
});

it('resolves a real configured Modbus point without creating point identities', async () => {
	db.exec('PRAGMA foreign_keys = ON');
	db.prepare('UPDATE devices SET identifier = ? WHERE uuid = ?').run('7', 'device-a');
	endpoint!.connection = { slaveId: 7 };
	endpoint!.data_points = [{ name: 'pump_pressure', address: 10, type: 'holding', dataType: 'int16' }];
	jest.mocked(getConfiguredPointRows).mockImplementation(
		jest.requireActual<typeof import('../../../src/api/configured-points')>('../../../src/api/configured-points').getConfiguredPointRows,
	);
	const preview = await previewAssets(request);
	expect(preview.candidates[0].bindings).toEqual([
		expect.objectContaining({ deviceUuid: 'device-a', metric: 'pump_pressure' }),
	]);
	expect(db.prepare('SELECT count(*) AS n FROM point_identity').get()?.n).toBe(0);
});

it('does not bind ambiguous device and metric pairs', async () => {
	setRows([row('pump_pressure', 'device-a'), row('pump_pressure', 'device-a')]);
	const preview = await previewAssets(request);
	expect(preview.points.every(point => point.unresolvedReason === 'Multiple configured points share the same device and metric; a unique point identity is required')).toBe(true);
	expect(preview.candidates[0].bindings).toHaveLength(0);
});

it('treats a matching point with unresolved identity as a possible metric collision', async () => {
	const known = row('pump_pressure', 'device-a');
	const unresolved = { ...row('pump_pressure', 'device-a'), canonicalStatus: 'unresolved' as const, canonicalReason: 'namespace-evidence-required' };
	endpoint!.data_points = [known, unresolved].map(point => ({ name: point.name }));
	jest.mocked(getConfiguredPointRows).mockReturnValue([known, unresolved]);
	const preview = await previewAssets(request);
	expect(preview.candidates[0].bindings).toHaveLength(0);
	expect(preview.points[0].unresolvedReason).toContain('unique point identity is required');
});

it('retains the device-metric binding for a single-device OPC UA source', async () => {
	db.prepare('INSERT INTO devices VALUES (?, 1, ?, NULL)').run('source', 'opcua');
	endpoint!.protocol = 'opcua';
	const point = { ...row('pump_pressure'), pointUuid: 'pressure-id' };
	endpoint!.data_points = [{ nodeId: point.protocolAddress, name: point.name }];
	jest.mocked(getConfiguredPointRows).mockReturnValue([point]);
	const preview = await previewAssets(request);
	expect(preview.candidates[0].bindings).toEqual([
		expect.objectContaining({ deviceUuid: 'source', metric: 'pump_pressure' }),
	]);
	expect(preview.candidates[0].bindings[0].pointUuid).toBeUndefined();
	await confirmAssets({ ...request, snapshotId: preview.snapshotId, candidateIds: [preview.candidates[0].candidateId] });
	expect(db.prepare('SELECT count(*) AS n FROM asset_metrics').get()?.n).toBe(1);
	expect(db.prepare('SELECT count(*) AS n FROM asset_point_bindings').get()?.n).toBe(0);
});

it('binds a verified point without inventing a device association', async () => {
	endpoint!.protocol = 'opcua';
	const point = { ...row('pump_pressure'), pointUuid: 'pressure-id' };
	endpoint!.data_points = [{ nodeId: point.protocolAddress, name: point.name }];
	jest.mocked(getConfiguredPointRows).mockReturnValue([point]);
	const preview = await previewAssets(request);
	expect(preview.candidates[0].bindings[0]).toMatchObject({ deviceUuid: null, pointUuid: 'pressure-id' });
	await confirmAssets({ ...request, snapshotId: preview.snapshotId, candidateIds: [preview.candidates[0].candidateId] });
	expect(db.prepare('SELECT device_uuid, point_uuid FROM asset_point_bindings').get())
		.toEqual(expect.objectContaining({ device_uuid: null, point_uuid: 'pressure-id' }));
});

it('binds duplicate OPC UA metric names by their verified point identities', async () => {
	db.prepare('INSERT INTO devices VALUES (?, 1, ?, NULL)').run('source', 'opcua');
	endpoint!.protocol = 'opcua';
	const motor = { ...row('temperature'), protocolAddress: 'ns=2;s=Motor02/Temperature', pointUuid: 'motor-point' };
	const tank = { ...row('temperature'), protocolAddress: 'ns=2;s=Tank01/Temperature', pointUuid: 'tank-point' };
	endpoint!.data_points = [motor, tank].map(point => ({ nodeId: point.protocolAddress, name: point.name }));
	jest.mocked(getConfiguredPointRows).mockReturnValue([motor, tank]);
	const inventory = await previewAssets({ sourceUuid: 'source', classify: false });
	const manual = {
		type: 'manual' as const,
		mappings: [
			{ id: 'motor', name: 'Motor02', pointAddresses: [inventory.points[0].address] },
			{ id: 'tank', name: 'Tank01', pointAddresses: [inventory.points[1].address] },
		],
	};
	const preview = await previewAssets({ sourceUuid: 'source', rule: manual, classify: false });
	expect(preview.candidates.every(candidate => candidate.conflicts.length === 0)).toBe(true);
	expect(preview.candidates.flatMap(candidate => candidate.bindings.map(binding => binding.pointUuid)).sort())
		.toEqual(['motor-point', 'tank-point']);
	await confirmAssets({ sourceUuid: 'source', rule: manual, classify: false, snapshotId: preview.snapshotId,
		candidateIds: preview.candidates.map(candidate => candidate.candidateId) });
	expect(db.prepare('SELECT point_uuid FROM asset_point_bindings ORDER BY point_uuid').all())
		.toEqual([expect.objectContaining({ point_uuid: 'motor-point' }), expect.objectContaining({ point_uuid: 'tank-point' })]);
	expect(db.prepare('SELECT count(*) AS n FROM asset_metrics').get()?.n).toBe(0);
	const repeated = await previewAssets({ sourceUuid: 'source', rule: manual, classify: false });
	expect(repeated.candidates.every(candidate => candidate.conflicts.some(conflict => conflict.includes('already bound')))).toBe(true);
});

it('blocks point bindings that overlap an existing legacy device and metric binding', async () => {
	db.prepare('INSERT INTO devices VALUES (?, 1, ?, NULL)').run('source', 'opcua');
	db.exec(`INSERT INTO assets (id, uuid, name) VALUES (1, 'existing', 'Existing');
		INSERT INTO asset_metrics (asset_id, device_uuid, metric) VALUES (1, 'source', 'temperature');`);
	endpoint!.protocol = 'opcua';
	const points = ['Motor02', 'Tank01'].map(name => ({
		...row('temperature'), protocolAddress: `ns=2;s=${name}/Temperature`, pointUuid: `${name}-point`,
	}));
	endpoint!.data_points = points.map(point => ({ nodeId: point.protocolAddress, name: point.name }));
	jest.mocked(getConfiguredPointRows).mockReturnValue(points);
	const inventory = await previewAssets({ sourceUuid: 'source', classify: false });
	const manual = { type: 'manual' as const, mappings: [
		{ id: 'motor', name: 'Motor02', pointAddresses: [inventory.points[0].address] },
	] };
	const preview = await previewAssets({ sourceUuid: 'source', rule: manual, classify: false });
	expect(preview.candidates[0].conflicts.join(' ')).toContain('already bound');
	await expect(confirmAssets({ sourceUuid: 'source', rule: manual, classify: false, snapshotId: preview.snapshotId,
		candidateIds: [preview.candidates[0].candidateId] })).rejects.toThrow('conflicts');
});

it('filters large OPC UA sources before resolving points and retains duplicate-name checks', async () => {
	db.prepare('INSERT INTO devices VALUES (?, 1, ?, NULL)').run('source', 'opcua');
	endpoint!.protocol = 'opcua';
	const matching = ['Motor02', 'Tank01'].map(name => ({
		...row('temperature'), protocolAddress: `ns=2;s=${name}/Temperature`, pointUuid: `${name}-point`,
	}));
	endpoint!.data_points = [
		...Array.from({ length: 10001 }, (_, i) => ({ nodeId: `ns=2;s=Other/${i}`, name: `other${i}` })),
		...matching.map(point => ({ nodeId: point.protocolAddress, name: point.name })),
	];
	jest.mocked(getConfiguredPointRows).mockImplementation(selected => {
		expect(selected.data_points).toHaveLength(2);
		return matching;
	});
	await expect(previewAssets({ sourceUuid: 'source', classify: false })).rejects.toThrow('point-name filter');
	const filtered = await previewAssets({ sourceUuid: 'source', classify: false, pointNameFilter: 'temper' });
	expect(filtered.points.map(point => point.binding?.pointUuid).sort()).toEqual(['Motor02-point', 'Tank01-point']);
});

it('resolves and confirms same-named OPC UA points using their real canonical addresses', async () => {
	db.exec(`PRAGMA foreign_keys = ON;
		UPDATE endpoints SET protocol = 'opcua' WHERE uuid = 'source';
		INSERT INTO devices VALUES ('source', 1, 'opcua', NULL);`);
	endpoint!.protocol = 'opcua';
	const points = ['Motor02', 'Tank01'].map(name => ({
		nodeId: `ns=2;s=Plant01/Line01/${name}/Temperature`, name: 'temperature',
	}));
	endpoint!.data_points = points;
	const uris = ['http://opcfoundation.org/UA/', 'urn:other', 'urn:simulator'];
	for (const point of points) {
		const address = canonicalizeAddress({
			protocol: 'opcua', nodeId: point.nodeId,
			namespaceArray: { verified: true, uris }, nodeIdVerifiedAgainstNamespaceArray: true,
		});
		if (address.status !== 'resolved') throw new Error('Expected canonical OPC UA address');
		const uuid = point.nodeId.includes('Motor02') ? 'motor-id' : 'tank-id';
		db.prepare('INSERT INTO point_identity VALUES (?, ?, ?, NULL)').run(uuid, 'source', 'opcua');
		db.prepare('INSERT INTO point_identity_address VALUES (?, ?, ?, ?, ?)')
			.run('source', 'opcua', address.addressKey, 1, uuid);
	}
	jest.requireMock('../../../src/api/actions').getAdapterManager.mockReturnValue({
		getOpcuaNamespaceEvidence: () => ({ namespaceArray: uris, validatedNodeIds: new Set(points.map(point => point.nodeId)) }),
	});
	jest.mocked(getConfiguredPointRows).mockImplementation(
		jest.requireActual<typeof import('../../../src/api/configured-points')>('../../../src/api/configured-points').getConfiguredPointRows,
	);
	const inventory = await previewAssets({ sourceUuid: 'source', classify: false });
	const manual = { type: 'manual' as const, mappings: [
		{ id: 'motor', name: 'Motor02', pointAddresses: [inventory.points[0].address] },
	] };
	const preview = await previewAssets({ sourceUuid: 'source', rule: manual, classify: false });
	expect(preview.candidates[0].bindings).toEqual([expect.objectContaining({ pointUuid: 'motor-id' })]);
	await confirmAssets({ sourceUuid: 'source', rule: manual, classify: false, snapshotId: preview.snapshotId,
		candidateIds: [preview.candidates[0].candidateId] });
	expect(db.prepare('SELECT point_uuid FROM asset_point_bindings').get()?.point_uuid).toBe('motor-id');
});

it('uses an explicitly configured OPC UA device and rejects conflicting evidence', async () => {
	const uuid = '11111111-1111-4111-8111-111111111111';
	db.prepare('INSERT INTO devices VALUES (?, 1, ?, ?)').run(uuid, 'opcua', uuid);
	db.prepare('INSERT INTO devices VALUES (?, 1, ?, ?)').run('other-device', 'opcua', 'other');
	endpoint!.protocol = 'opcua';
	const point = row('pump_pressure');
	endpoint!.data_points = [{ nodeId: point.protocolAddress, name: point.name, device_uuid: uuid }];
	jest.mocked(getConfiguredPointRows).mockReturnValue([point]);
	const preview = await previewAssets(request);
	expect(preview.candidates[0].bindings[0]).toMatchObject({ deviceUuid: uuid, metric: point.name });
	db.prepare('INSERT INTO device_resolution_points VALUES (1, ?, ?)').run(point.protocolAddress, 'other-device');
	const conflicting = await previewAssets(request);
	expect(conflicting.points[0].unresolvedReason).toBe('Conflicting device associations');
	expect(conflicting.candidates[0].bindings).toHaveLength(0);
});
