// Covers catalog.resolve()'s source.device.point combining behavior
// (buildNormalizedPointName(), src/points/normalize-name.ts) —
// the current "v6" rules (CURRENT_POINT_NAME_RULES_VERSION in types.ts).
// Dot-delimited format: source.device.point (3 segments) or source.point
// (2 segments) or bare point (1 segment). Underscores within segments.
jest.mock('../../../src/db/models/index', () => {
	let rows: any[] = [];
	return {
		PointNameMappingsModel: {
			getAll: jest.fn(() => rows.map((r) => ({ ...r }))),
			upsertMany: jest.fn((records: any[]) => {
				for (const record of records) rows.push({ ...record });
			}),
			__reset: () => { rows = []; },
		},
	};
});

import { PointNameMappingsModel } from '../../../src/db/models/index';
import { computeProvisionalPointId } from '../../../src/points/identity';
import { getPointNameCatalog, resetPointNameCatalogForTests } from '../../../src/points/catalog';

const mockedModel = PointNameMappingsModel as unknown as { __reset: () => void };

beforeEach(() => {
	mockedModel.__reset();
	resetPointNameCatalogForTests();
});

describe('catalog.resolve() source.device.point combination (v6)', () => {
	it('produces source.device.point with all three segments', () => {
		const catalog = getPointNameCatalog();
		catalog.init();

		const identity = catalog.resolve({
			sourceSystem: 'bacnet',
			endpointName: 'ep-1',
			deviceKey: '',
			rawName: 'RF-Run',
			rawSourceName: 'bacnet-conn-1',
			rawDeviceName: 'AHU-1',
		});

		expect(identity.normalizedName).toBe('bacnet_conn_1.ahu_1.rf_run');
		expect(identity.rawName).toBe('RF-Run');
	});

	it('produces source.point when no device name is supplied', () => {
		const catalog = getPointNameCatalog();
		catalog.init();

		const identity = catalog.resolve({
			sourceSystem: 'modbus',
			endpointName: 'ep-1',
			deviceKey: '',
			rawName: 'Status',
			rawSourceName: 'modbus-01',
		});

		expect(identity.normalizedName).toBe('modbus_01.status');
	});

	it('produces device.point when only device (no source) is provided', () => {
		const catalog = getPointNameCatalog();
		catalog.init();

		const identity = catalog.resolve({
			sourceSystem: 'bacnet',
			endpointName: 'ep-1',
			deviceKey: '',
			rawName: 'AHU-1.RF-Run',
			rawDeviceName: 'AHU-1',
		});

		expect(identity.normalizedName).toBe('ahu_1.ahu_1_rf_run');
	});

	it('provisionalPointId is derived from the full rawName, independent of how normalizedName was combined', () => {
		const catalog = getPointNameCatalog();
		catalog.init();

		const identity = catalog.resolve({
			sourceSystem: 'bacnet',
			endpointName: 'ep-1',
			deviceKey: '',
			rawName: 'AHU-1.RF-Run',
			rawSourceName: 'bacnet-conn-1',
			rawDeviceName: 'AHU-1',
		});

		expect(identity.provisionalPointId).toBe(
			computeProvisionalPointId('bacnet', 'ep-1', '', 'AHU-1.RF-Run'),
		);
	});

	it('bare point name when neither source nor device is supplied', () => {
		const catalog = getPointNameCatalog();
		catalog.init();

		const identity = catalog.resolve({
			sourceSystem: 'opcua',
			endpointName: 'ep-1',
			deviceKey: 'dev-1',
			rawName: 'cc-valve',
		});

		expect(identity.normalizedName).toBe('cc_valve');
	});

	it('two different devices (distinct deviceKey) never collide — collision tracking is scoped per (endpoint, deviceKey)', () => {
		const catalog = getPointNameCatalog();
		catalog.init();

		const a = catalog.resolve({ sourceSystem: 'opcua', endpointName: 'ep-1', deviceKey: 'pump-a', rawName: 'status' });
		const b = catalog.resolve({ sourceSystem: 'opcua', endpointName: 'ep-1', deviceKey: 'pump-b', rawName: 'status' });

		expect(a.normalizedName).toBe('status');
		expect(b.normalizedName).toBe('status');
		expect(a.provisionalPointId).not.toBe(b.provisionalPointId);
		expect(a.provenance.collisionSuffix).toBeUndefined();
		expect(b.provenance.collisionSuffix).toBeUndefined();
	});

	it('deduplicates adjacent identical segments (e.g. source name == device name)', () => {
		const catalog = getPointNameCatalog();
		catalog.init();

		const identity = catalog.resolve({
			sourceSystem: 'bacnet',
			endpointName: 'ep-1',
			deviceKey: '',
			rawName: 'Emergency-Test-Ok',
			rawSourceName: 'AHU-1',
			rawDeviceName: 'AHU-1',
		});

		expect(identity.normalizedName).toBe('ahu_1.emergency_test_ok');
	});

	it('source.device.point with UUID-suffixed device name (edge case — in practice interceptor filters this)', () => {
		const catalog = getPointNameCatalog();
		catalog.init();

		const zoneTemp = catalog.resolve({
			sourceSystem: 'bacnet',
			endpointName: 'ep-1',
			deviceKey: '',
			rawName: 'vav_f7_a_zone_temp',
			rawSourceName: 'bacnet-conn-1',
			rawDeviceName: 'vav_f7_a_2041-d0f6e547',
		});

		expect(zoneTemp.normalizedName).toBe('bacnet_conn_1.vav_f7_a_2041_d0f6e547.vav_f7_a_zone_temp');
		expect(zoneTemp.rawName).toBe('vav_f7_a_zone_temp');
	});
});
