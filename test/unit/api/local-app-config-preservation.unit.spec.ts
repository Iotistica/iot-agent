import * as actions from '../../../src/api/actions';
import { EndpointModel, ProtocolDevicesModel } from '../../../src/db/models/index.js';

describe('local app preservation during configuration updates', () => {
	afterEach(() => {
		jest.restoreAllMocks();
		actions.setStateManager(undefined);
		actions.initialize(undefined as any, {} as any);
	});

	it('stores new source points separately from target state', async () => {
		const points = [{ nodeId: 'ns=2;s=one' }];
		const upsert = jest.spyOn(EndpointModel, 'upsert').mockResolvedValue({
			id: 1, uuid: 'source', name: 'source', protocol: 'opcua',
			connection: { endpointUrl: 'opc.tcp://host:4840' }, enabled: true,
			poll_interval: 5000, data_points: points,
		} as any);
		jest.spyOn(ProtocolDevicesModel, 'syncFromEndpoint').mockResolvedValue(undefined);
		const manager = {
			getTargetState: jest.fn().mockReturnValue({ apps: {}, config: { endpoints: [] } }),
			setTarget: jest.fn().mockResolvedValue(undefined),
		};
		actions.initialize(undefined as any, {} as any);
		actions.setStateManager(manager as any);

		await actions.addEndpoint({
			name: 'source', protocol: 'opcua',
			connection: { endpointUrl: 'opc.tcp://host:4840' }, data_points: points,
		});

		expect(manager.setTarget.mock.calls[0][0].config.endpoints[0]).not.toHaveProperty('dataPoints');
		expect(manager.setTarget.mock.calls[0][0].config.endpoints[0]).not.toHaveProperty('data_points');
		expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ data_points: points }));
	});

	it('keeps points outside target state while preserving device synchronization', async () => {
		const points = [{ nodeId: 'ns=2;s=one' }];
		const endpoint = {
			id: 1, uuid: 'source', name: 'source', protocol: 'opcua',
			connection: { endpointUrl: 'opc.tcp://host:4840' }, enabled: true,
			poll_interval: 5000, data_points: points,
		};
		jest.spyOn(EndpointModel, 'getByUuid').mockResolvedValue(endpoint as any);
		jest.spyOn(EndpointModel, 'getByName').mockResolvedValue(null);
		jest.spyOn(EndpointModel, 'findDuplicateConnection').mockResolvedValue(null);
		jest.spyOn(EndpointModel, 'updateByUuid').mockResolvedValue({ ...endpoint, data_points: undefined } as any);
		const sync = jest.spyOn(ProtocolDevicesModel, 'syncFromEndpoint').mockResolvedValue(undefined);
		const manager = {
			getTargetState: jest.fn().mockReturnValue({ apps: {}, config: { endpoints: [] } }),
			setTarget: jest.fn().mockResolvedValue(undefined),
		};
		actions.initialize(undefined as any, {} as any);
		actions.setStateManager(manager as any);

		await actions.replaceEndpoint('source', {
			name: 'source', protocol: 'opcua', connection: endpoint.connection,
		});

		expect(manager.setTarget.mock.calls[0][0].config.endpoints[0]).not.toHaveProperty('dataPoints');
		expect(manager.setTarget.mock.calls[0][0].config.endpoints[0]).not.toHaveProperty('data_points');
		expect(sync).toHaveBeenCalledWith(expect.objectContaining({ data_points: points }));
	});

	it('preserves local apps while keeping StateManager apps authoritative', async () => {
		const stateManagedApp = { appId: 1, appName: 'cloud-app', services: [] };
		const staleContainerApp = { appId: 1, appName: 'stale-app', services: [] };
		const localApp = { appId: 2, appName: 'local-app', services: [] };
		const stateManager = {
			getTargetState: jest.fn().mockReturnValue({
				apps: { 1: stateManagedApp },
				config: {},
			}),
			setTarget: jest.fn().mockResolvedValue(undefined),
		};
		const containerManager = {
			getTargetState: jest.fn().mockReturnValue({
				apps: { 1: staleContainerApp, 2: localApp },
			}),
		};

		actions.initialize(containerManager as any, {} as any);
		actions.setStateManager(stateManager as any);

		await actions.updateSettings({ logging: { level: 'debug' } });

		expect(stateManager.setTarget).toHaveBeenCalledWith({
			apps: { 1: stateManagedApp, 2: localApp },
			config: { logging: { level: 'debug' } },
		});
	});
});
