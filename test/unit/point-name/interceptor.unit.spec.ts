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
import { createPointNameNormalizationInterceptor } from '../../../src/points/interceptor';
import { resetPointNameCatalogForTests } from '../../../src/points/catalog';

const mockedModel = PointNameMappingsModel as unknown as { __reset: () => void };

beforeEach(() => {
	mockedModel.__reset();
	resetPointNameCatalogForTests();
});

describe('pointNameNormalizationInterceptor', () => {
	it('normalizes a flat-shape reading in place, leaving reading.metric/reading.name untouched', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const messages = [{ protocol: 'bacnet', metric: 'AHU-1 SAT', value: 21.5 }];
		const result = interceptor(messages, 'endpoint-1') as any[];

		expect(result).toBe(messages); // same array reference
		expect(result[0].metric).toBe('AHU-1 SAT'); // untouched
		expect(result[0].pointIdentity).toBeDefined();
		expect(result[0].pointIdentity.normalizedName).toBe('ahu_1_sat');
		expect(result[0].pointIdentity.rawName).toBe('AHU-1 SAT');
	});

	it('normalizes every reading inside a {readings: [...]} wrapper message', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const messages = [{
			protocol: 'modbus',
			readings: [
				{ metric: 'Zone Temp', value: 20 },
				{ metric: 'Supply Fan Status', value: true },
			],
		}];
		const result = interceptor(messages, 'endpoint-1') as any[];

		expect(result[0].readings[0].pointIdentity.normalizedName).toBe('zone_temp');
		expect(result[0].readings[1].pointIdentity.normalizedName).toBe('supply_fan_status');
		expect(result[0].readings[0].metric).toBe('Zone Temp');
	});

	it('handles a mixed array of flat and wrapper messages', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const messages = [
			{ protocol: 'opcua', metric: 'Temp-1', value: 1 },
			{ protocol: 'modbus', readings: [{ metric: 'Pressure-1', value: 2 }] },
		];
		const result = interceptor(messages, 'endpoint-1') as any[];

		expect(result[0].pointIdentity.normalizedName).toBe('temp_1');
		expect(result[1].readings[0].pointIdentity.normalizedName).toBe('pressure_1');
	});

	it('leaves a reading with no metric/name field untouched (no pointIdentity attached)', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const messages = [{ value: 5 }];
		const result = interceptor(messages, 'endpoint-1') as any[];
		expect(result[0].pointIdentity).toBeUndefined();
	});

	it('populates sourceAddress only when already present on the incoming reading, never fabricating it', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const withAddress = [{ metric: 'SAT', value: 1, sourceAddress: 'bacnet:1:AI:3' }];
		const withoutAddress = [{ metric: 'SAT', value: 1, deviceId: 'dev-2' }];

		const r1 = interceptor(withAddress, 'endpoint-1') as any[];
		const r2 = interceptor(withoutAddress, 'endpoint-1') as any[];

		expect(r1[0].pointIdentity.sourceAddress).toBe('bacnet:1:AI:3');
		expect(r2[0].pointIdentity.sourceAddress).toBeUndefined();
	});

	it('uses deviceName as source segment (not device) — produces source.point format', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const messages = [{ metric: 'SAT', value: 1, deviceName: 'AHU-1' }];
		const result = interceptor(messages, 'endpoint-1') as any[];
		expect(result[0].pointIdentity.normalizedName).toBe('ahu_1.sat');
		expect(result[0].pointIdentity.rawDeviceName).toBeUndefined();
	});

	it('carries rawDeviceName through from normalizationDeviceName when it differs from source', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const messages = [{ metric: 'SAT', value: 1, sourceEndpointName: 'bacnet-conn-1', normalizationDeviceName: 'AHU-1' }];
		const result = interceptor(messages, 'endpoint-1') as any[];
		expect(result[0].pointIdentity.rawDeviceName).toBe('AHU-1');
		expect(result[0].pointIdentity.normalizedName).toBe('bacnet_conn_1.ahu_1.sat');
	});

	it('keeps same-named OPC UA points under different equipment folders distinct when no device identity applies', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const reading = (folder: string, extra: Record<string, unknown> = {}) => ({
			protocol: 'opcua', metric: 'analoginput0002', sourceEndpointName: 'sim-1',
			endpoint_uuid: 'ep-1', device_uuid: 'ep-1', normalizationDeviceName: folder, ...extra,
		});
		const messages = [reading('Motor02'), reading('Tank01'), reading('Motor02')];
		const result = interceptor(messages, 'sim-1') as any[];

		expect(result[0].pointIdentity.normalizedName).toBe('sim_1.motor02.analoginput0002');
		expect(result[1].pointIdentity.normalizedName).toBe('sim_1.tank01.analoginput0002');
		expect(result[1].pointIdentity.provisionalPointId).not.toBe(result[0].pointIdentity.provisionalPointId);
		expect(result[2].pointIdentity.provisionalPointId).toBe(result[0].pointIdentity.provisionalPointId);
		expect(result[0].pointIdentity.rawName).toBe('analoginput0002');
	});

	it('does not scope points of an identified device or of other protocols', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const messages = [
			{ protocol: 'opcua', metric: 'temp', sourceEndpointName: 'sim-1', endpoint_uuid: 'ep-1', device_uuid: 'dev-1', normalizationDeviceName: 'AHU-1' },
			{ protocol: 'bacnet', metric: 'temp', sourceEndpointName: 'sim-1', endpoint_uuid: 'ep-1', device_uuid: 'ep-1', normalizationDeviceName: 'AHU-1' },
		];
		const result = interceptor(messages, 'sim-1') as any[];
		expect(result[0].pointIdentity.normalizedName).toBe('sim_1.ahu_1.temp');
		expect(result[1].pointIdentity.rawName).toBe('temp');
	});

	it('fault isolation: a malformed reading (non-extensible) is skipped without affecting other readings in the same batch', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const goodReading = { metric: 'Good', value: 1 };
		const malformedReading = Object.freeze({ metric: 'Bad', value: 2 }); // assigning .pointIdentity throws in strict mode
		const messages = [{ readings: [malformedReading, goodReading] }];

		expect(() => interceptor(messages, 'endpoint-1')).not.toThrow();
		expect((goodReading as any).pointIdentity).toBeDefined();
		expect((malformedReading as any).pointIdentity).toBeUndefined();
	});

	it('publish continues (returns the full messages array) even when a whole message would fail', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const malformedMessage = Object.freeze({ metric: 'X', value: 1 });
		const goodMessage = { metric: 'Y', value: 2 };
		const messages = [malformedMessage, goodMessage];

		const result = interceptor(messages, 'endpoint-1') as any[];
		expect(result).toHaveLength(2);
		expect((goodMessage as any).pointIdentity).toBeDefined();
	});
});

// The on/off toggle (admin Settings → Features → "Point-Name Normalization",
// 2026-10-04) — readings must pass through raw and untouched when disabled,
// and the live .setEnabled() mechanism is what src/init/core.ts's
// 'features-changed' handler depends on to toggle this without a restart.
describe('pointNameNormalizationInterceptor — enabled/disabled toggle', () => {
	it('with no enabled option (existing default), behaves exactly as enabled — unchanged from before this feature', () => {
		const interceptor = createPointNameNormalizationInterceptor();
		const messages = [{ protocol: 'bacnet', metric: 'AHU-1 SAT', value: 21.5 }];
		const result = interceptor(messages, 'endpoint-1') as any[];
		expect(result[0].pointIdentity).toBeDefined();
	});

	it('constructed with enabled: false leaves the reading untouched — no identity resolution, no pointIdentity', () => {
		const interceptor = createPointNameNormalizationInterceptor({ enabled: false });
		const messages = [{ protocol: 'bacnet', metric: 'AHU-1 SAT', value: 21.5 }];
		const result = interceptor(messages, 'endpoint-1') as any[];
		expect(result[0].pointIdentity).toBeUndefined();
		expect(result[0].metric).toBe('AHU-1 SAT');
	});

	it('.setEnabled(false) on an already-built interceptor disables it live', () => {
		const interceptor = createPointNameNormalizationInterceptor({ enabled: true });
		interceptor.setEnabled(false);
		const messages = [{ protocol: 'bacnet', metric: 'AHU-1 SAT', value: 21.5 }];
		const result = interceptor(messages, 'endpoint-1') as any[];
		expect(result[0].pointIdentity).toBeUndefined();
	});

	it('.setEnabled(true) re-enables an interceptor that was constructed/toggled disabled', () => {
		const interceptor = createPointNameNormalizationInterceptor({ enabled: false });
		interceptor.setEnabled(true);
		const messages = [{ protocol: 'bacnet', metric: 'AHU-1 SAT', value: 21.5 }];
		const result = interceptor(messages, 'endpoint-1') as any[];
		expect(result[0].pointIdentity).toBeDefined();
		expect(result[0].pointIdentity.normalizedName).toBe('ahu_1_sat');
	});
});
