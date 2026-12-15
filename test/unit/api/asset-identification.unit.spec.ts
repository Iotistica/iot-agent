jest.mock('../../../src/api/actions', () => ({}));
jest.mock('../../../src/commands/write-dispatcher', () => ({}));
jest.mock('../../../src/plugins/modbus/adapter', () => ({}));
jest.mock('../../../src/plugins/opcua/adapter', () => ({}));
jest.mock('../../../src/publish/napi/activity-monitor', () => ({}));
jest.mock('../../../src/discovery/assets/asset-preview', () => {
	const { z } = jest.requireActual<typeof import('zod')>('zod');
	return {
		assetPreviewRequestSchema: z.object({ sourceUuid: z.string() }),
		assetConfirmRequestSchema: z.object({ sourceUuid: z.string() }),
		previewAssets: jest.fn().mockResolvedValue({ candidates: [] }),
		confirmAssets: jest.fn().mockRejectedValue(Object.assign(new Error('Preview is stale'), { statusCode: 409 })),
	};
});

import express from 'express';
import { once } from 'node:events';
import { router } from '../../../src/api/v1';
import { AdminSessionModel } from '../../../src/db/models/admin-session.model';
import { UserModel, type User } from '../../../src/db/models/admin-user.model';

it('requires an operator and returns confirmation conflicts explicitly', async () => {
	const user: User = {
		id: 1, username: 'test', is_superuser: false, role: 'viewer', is_active: true,
		must_change_password: false, created_at: '', updated_at: '',
	};
	jest.spyOn(AdminSessionModel, 'find').mockReturnValue({ username: user.username });
	jest.spyOn(UserModel, 'getByUsername').mockReturnValue(user);
	const app = express();
	app.use(express.json(), router);
	const server = app.listen(0);
	await once(server, 'listening');
	try {
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
		const url = `http://127.0.0.1:${address.port}/v1/assets/identify/confirm`;
		const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceUuid: 'source' }) };
		expect((await fetch(url, options)).status).toBe(401);
		const authenticated = { ...options, headers: { ...options.headers, Cookie: 'admin_session=valid' } };
		expect((await fetch(url, authenticated)).status).toBe(403);
		user.role = 'operator';
		const response = await fetch(url, authenticated);
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: 'Preview is stale' });
	} finally {
		server.close();
		await once(server, 'close');
		jest.restoreAllMocks();
	}
});
