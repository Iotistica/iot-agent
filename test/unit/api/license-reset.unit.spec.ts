jest.mock('../../../src/api/actions', () => ({}));
jest.mock('../../../src/commands/write-dispatcher', () => ({}));
jest.mock('../../../src/plugins/modbus/adapter', () => ({}));
jest.mock('../../../src/plugins/opcua/adapter', () => ({}));
jest.mock('../../../src/publish/napi/activity-monitor', () => ({}));
jest.mock('../../../src/licensing/runtime', () => ({
	getLicenseService: () => ({ resetTrial: mockResetTrial }),
}));

import express from 'express';
import { once } from 'node:events';
import { router } from '../../../src/api/v1';
import { AdminSessionModel } from '../../../src/db/models/admin-session.model';
import { UserModel, type User } from '../../../src/db/models/admin-user.model';

const mockResetTrial = jest.fn();

describe('POST /v1/license/trial/reset', () => {
	it('requires authentication and allows a viewer to reset', async () => {
		const user: User = {
			id: 1,
			username: 'viewer',
			is_superuser: false,
			role: 'viewer',
			is_active: true,
			must_change_password: false,
			created_at: '',
			updated_at: '',
		};
		jest.spyOn(AdminSessionModel, 'find').mockReturnValue({ username: user.username });
		jest.spyOn(UserModel, 'getByUsername').mockReturnValue(user);
		mockResetTrial.mockResolvedValue({ state: 'trial', daysRemaining: 7 });

		const app = express();
		app.use(router);
		const server = app.listen(0);
		await once(server, 'listening');
		try {
			const address = server.address();
			if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
			const url = `http://127.0.0.1:${address.port}/v1/license/trial/reset`;
			expect((await fetch(url, { method: 'POST' })).status).toBe(401);
			const response = await fetch(url, {
				method: 'POST',
				headers: { Cookie: 'admin_session=valid-session' },
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({ state: 'trial', daysRemaining: 7 });
			expect(mockResetTrial).toHaveBeenCalledTimes(1);
		} finally {
			server.close();
			await once(server, 'close');
			jest.restoreAllMocks();
		}
	});
});
