/**
 * Device API v1 Router
 * Simplified version of balena supervisor v1 API
 */

import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import type { LogFilter } from '../logging/types.js';
import { PassThrough } from 'stream';
import * as actions from './actions';
import { dispatchWrite } from '../commands/write-dispatcher.js';
import { CommandError } from '../commands/errors.js';
import { DeviceModel } from '../db/models/device.model.js';
import { EndpointModel } from '../db/models/endpoint.model.js';
import { ModbusAdapter } from '../plugins/modbus/adapter.js';
import { normalizeModbusRegisters } from '../plugins/modbus/types.js';
import { getMemoryDiagnostics, getRestartPolicyStatus } from '../system/memory.js';
import { getDockerImageUsageByApp } from './docker-image-usage';
import {
	getCpuUsage,
	getMemoryInfo,
	getStorageInfo,
	getUptime,
	getHostname,
	getNetworkBandwidth,
} from '../system/metrics.js';
import bcrypt from 'bcryptjs';
import { UserModel } from '../db/models/admin-user.model.js';
import { AdminSessionModel } from '../db/models/admin-session.model.js';
import { getLicenseService } from '../licensing/runtime.js';
import { requireRole, parseCookie, SESSION_COOKIE } from './middleware/roles.js';
import { AppMarketplaceModel } from '../db/models/app-marketplace.model.js';
import type { MarketplaceImage } from '../containers/types.js';
import { MarketplaceCategoriesModel } from '../db/models/marketplace-categories.model.js';
import { DeviceCandidateStrategySchema } from '../discovery/devices/device-candidates.js';
import { OPCUAConnectionSchema } from '../plugins/opcua/types.js';
import { configuredPointsRouter, getConfiguredPointsTotal } from './configured-points.js';
import { assetPreviewRequestSchema, assetConfirmRequestSchema, previewAssets, confirmAssets } from '../discovery/assets/asset-preview.js';

export const router = express.Router();
router.use(configuredPointsRouter);

/**
 * POST /v1/restart
 * Restart an application
 */
router.post('/v1/restart', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const appId = parseInt(req.body.appId);
		const force = req.body.force === true || req.body.force === 'true';

		if (isNaN(appId)) {
			return res.status(400).json({ error: 'Missing or invalid app id' });
		}

		await actions.restartApp(appId, force);
		return res.status(200).send('OK');
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/apps/:appId/stop
 * Stop a service in an application
 */
router.post('/v1/apps/:appId/stop', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const appId = parseInt(req.params.appId);
		const force = req.body.force === true || req.body.force === 'true';

		if (isNaN(appId)) {
			return res.status(400).json({ error: 'Invalid app id' });
		}

		const service = await actions.stopService(appId, undefined, force);
		return res.status(200).json({ 
			containerId: service.containerId,
			status: 'stopped' 
		});
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/apps/:appId/start
 * Start a service in an application
 */
router.post('/v1/apps/:appId/start', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const appId = parseInt(req.params.appId);
		const force = req.body.force === true || req.body.force === 'true';

		if (isNaN(appId)) {
			return res.status(400).json({ error: 'Invalid app id' });
		}

		const service = await actions.startService(appId, undefined, force);
		return res.status(200).json({ 
			containerId: service.containerId,
			status: 'started' 
		});
	} catch (error) {
		next(error);
	}
});

// ── Container system stats (CPU + Docker disk breakdown) ─────────────────────


router.get('/v1/apps/system-stats', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const [cpu, storage] = await Promise.all([
			getCpuUsage(),
			getStorageInfo(),
		]);

		let dockerDisk: {
			images: number;
			volumes: number;
			total: number;
			images_by_app: Array<{ app_id: number; app_name: string; size: number }>;
		} | null = null;
		let dockerReclaimable: { images: number; volumes: number; total: number } | null = null;

		try {
			const docker = actions.getDockerInstance();

			if (docker) {
				const df = await docker.df();

				const images = df.Images ?? [];
				const volumes = df.Volumes ?? [];
				const apps = await actions.getAllApps().catch(() => []);

				// Image size excluding layers shared with other images.
				const imageBytes = images.reduce(
					(sum: number, img: any) =>
						sum + Math.max(0, (img.Size ?? 0) - (img.SharedSize ?? 0)),
					0,
				);

				// Reclaimable unique image layers.
				const unusedImageBytes = images
					.filter((img: any) => img.Containers === 0)
					.reduce(
						(sum: number, img: any) =>
							sum + Math.max(0, (img.Size ?? 0) - (img.SharedSize ?? 0)),
						0,
					);

				const volumeBytes = volumes.reduce(
					(sum: number, vol: any) =>
						sum + Math.max(0, vol.UsageData?.Size ?? 0),
					0,
				);

				const unusedVolumeBytes = volumes
					.filter((vol: any) => vol.UsageData?.RefCount === 0)
					.reduce(
						(sum: number, vol: any) =>
							sum + Math.max(0, vol.UsageData?.Size ?? 0),
						0,
					);

				const toMb = (bytes: number) => Math.round(bytes / 1048576);
				const imagesByApp = getDockerImageUsageByApp(apps, images);

				dockerDisk = {
					images: toMb(imageBytes),
					volumes: toMb(volumeBytes),
					total: toMb(imageBytes + volumeBytes),
					images_by_app: imagesByApp.map(app => ({
						app_id: app.appId,
						app_name: app.appName,
						size: toMb(app.bytes),
					})),
				};

				dockerReclaimable = {
					images: toMb(unusedImageBytes),
					volumes: toMb(unusedVolumeBytes),
					// Purge only removes images, not volumes.
					total: toMb(unusedImageBytes),
				};
			}
		} catch {
			// Docker unavailable — return null.
		}

		return res.status(200).json({
			cpu_usage: cpu,
			storage_used: storage.used,
			storage_total: storage.total,
			storage_percent: storage.percent,
			docker_disk: dockerDisk,
			docker_reclaimable: dockerReclaimable,
		});
	} catch (error) {
		next(error);
	}
});


/**
 * GET /v1/apps/container-metrics
 * Per-container CPU and memory usage, grouped by app
 */
router.get('/v1/apps/container-metrics', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const docker = actions.getDockerInstance();
		if (!docker) {
			return res.status(200).json({ apps: [] });
		}

		const apps = await actions.getAllApps().catch(() => []);
		const result: Array<{
			app_id: number;
			app_name: string;
			cpu_percent: number;
			memory_usage: number;
			memory_limit: number;
			services: Array<{
				service_name: string;
				cpu_percent: number;
				memory_usage: number;
				memory_limit: number;
			}>;
		}> = [];

		for (const app of apps) {
			const services: typeof result[number]['services'] = [];
			for (const svc of app.services) {
				if (!svc.containerId) continue;
				try {
					const container = docker.getContainer(svc.containerId);
					const stats = await container.stats({ stream: false });
					const cpuDelta = stats.cpu_stats.cpu_usage.total_usage - stats.precpu_stats.cpu_usage.total_usage;
					const systemDelta = stats.cpu_stats.system_cpu_usage - stats.precpu_stats.system_cpu_usage;
					const cpuPercent = systemDelta > 0
						? (cpuDelta / systemDelta) * (stats.cpu_stats.online_cpus || 1) * 100
						: 0;
					services.push({
						service_name: svc.serviceName,
						cpu_percent: Math.round(cpuPercent * 100) / 100,
						memory_usage: stats.memory_stats.usage || 0,
						memory_limit: stats.memory_stats.limit || 0,
					});
				} catch {
					// container may have stopped between listing and stats call
				}
			}
			if (services.length > 0) {
				result.push({
					app_id: app.appId,
					app_name: app.appName,
					cpu_percent: Math.round(services.reduce((s, v) => s + v.cpu_percent, 0) * 100) / 100,
					memory_usage: services.reduce((s, v) => s + v.memory_usage, 0),
					memory_limit: services.reduce((s, v) => s + v.memory_limit, 0),
					services,
				});
			}
		}

		return res.status(200).json({ apps: result });
	} catch (error) {
		next(error);
	}
});


/**
 * POST /v1/apps/purge-unused
 * Remove unused Docker images and volumes
 */

router.post(
	'/v1/apps/purge-unused',
	requireRole('operator'),
	async (_req: Request, res: Response, next: NextFunction) => {
		try {
			const docker = actions.getDockerInstance();

			if (!docker) {
				return res.status(503).json({
					error: 'Docker not available',
				});
			}

			// Remove all images not referenced by any container.
			// Do not delete volumes.
			const images: any = await docker.pruneImages({
				filters: {
					dangling: { false: true },
				},
			});

			const imageBytes = images?.SpaceReclaimed ?? 0;

			return res.status(200).json({
				images_deleted: (images?.ImagesDeleted ?? []).length,
				volumes_deleted: 0,
				space_reclaimed: Math.round(imageBytes / 1048576),
			});
		} catch (error) {
			next(error);
		}
	},
);


/**
 * GET /v1/apps/image-updates
 * Check registries for newer images (detection only; nothing is pulled or deployed)
 */
router.get(
	'/v1/apps/image-updates',
	requireRole('operator'),
	async (req: Request, res: Response, next: NextFunction) => {
		try {
			const force = req.query.force === 'true' || req.query.force === '1';
			res.status(200).json({ updates: await actions.checkImageUpdates(force) });
		} catch (error) {
			next(error);
		}
	},
);

/**
 * POST /v1/apps/:appId/services/:serviceName/update-image
 * Approve an image update. Body: { expected_digest?: string } (digest the user was shown)
 */
router.post(
	'/v1/apps/:appId/services/:serviceName/update-image',
	requireRole('operator'),
	async (req: Request, res: Response, next: NextFunction) => {
		try {
			const appId = parseInt(req.params.appId);
			if (Number.isNaN(appId)) return res.status(400).json({ error: 'Invalid appId' });
			const expected = typeof req.body?.expected_digest === 'string' ? req.body.expected_digest : undefined;
			const result = await actions.approveImageUpdate(appId, req.params.serviceName, expected);
			return res.status(200).json(result);
		} catch (error) {
			next(error);
		}
	},
);

/**
 * GET /v1/apps/:appId
 * Get application information
 */
router.get('/v1/apps/:appId', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const appId = parseInt(req.params.appId);

		if (isNaN(appId)) {
			return res.status(400).json({ error: 'Invalid app id' });
		}

		const app = await actions.getApp(appId);
		return res.status(200).json(app);
	} catch (error) {
		next(error);
	}
});

function validateMarketplaceImage(value: unknown): { image?: MarketplaceImage; error?: string } {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return { error: 'Marketplace entry must be an object' };
	}

	const entry = value as Record<string, unknown>;
	const requiredStrings = ['id', 'name', 'category', 'description', 'color', 'letter', 'image'];
	for (const field of requiredStrings) {
		if (typeof entry[field] !== 'string' || !entry[field].trim()) {
			return { error: `${field} is required` };
		}
	}
	if (!/^[a-z0-9][a-z0-9-]*$/.test(entry.id as string)) {
		return { error: 'id must contain lowercase letters, numbers, and hyphens' };
	}
	if (!/^#[0-9a-f]{6}$/i.test(entry.color as string)) {
		return { error: 'color must be a six-digit hex color' };
	}
	if ((entry.letter as string).length > 5) {
		return { error: 'letter must be 5 characters or fewer' };
	}
	if (entry.ports !== undefined &&
		(!Array.isArray(entry.ports) || entry.ports.some(port => typeof port !== 'string'))) {
		return { error: 'ports must be an array of strings' };
	}
	if (entry.volumes !== undefined &&
		(!Array.isArray(entry.volumes) || entry.volumes.some(volume => typeof volume !== 'string'))) {
		return { error: 'volumes must be an array of strings' };
	}
	if (entry.environment !== undefined &&
		(!entry.environment || typeof entry.environment !== 'object' || Array.isArray(entry.environment) ||
			Object.values(entry.environment as Record<string, unknown>).some(item => typeof item !== 'string'))) {
		return { error: 'environment must contain string values' };
	}
	for (const optStr of ['restart', 'command', 'entrypoint', 'user', 'networkMode']) {
		if (entry[optStr] !== undefined && typeof entry[optStr] !== 'string') {
			return { error: `${optStr} must be a string` };
		}
	}
	if (entry.enableSocketDestination !== undefined && typeof entry.enableSocketDestination !== 'boolean') {
		return { error: 'enableSocketDestination must be a boolean' };
	}

	return { image: entry as unknown as MarketplaceImage };
}

function getMarketplaceCategories(): string[] {
	const dbCategories = MarketplaceCategoriesModel.getAll().map(c => c.name);
	return ['All', ...dbCategories];
}

/**
 * GET /v1/app-templates
 * Returns the database-backed catalog of marketplace images.
 */
router.get('/v1/app-templates', (_req: Request, res: Response, next: NextFunction) => {
	try {
		const templates = AppMarketplaceModel.getAll();
		return res.status(200).json({ templates, categories: getMarketplaceCategories() });
	} catch (error) {
		next(error);
	}
});

router.get('/v1/app-templates/:id', (req: Request, res: Response, next: NextFunction) => {
	try {
		const template = AppMarketplaceModel.getById(req.params.id);
		if (!template) return res.status(404).json({ error: 'Marketplace entry not found' });
		return res.status(200).json(template);
	} catch (error) {
		next(error);
	}
});

router.post('/v1/app-templates', requireRole('admin'), (req: Request, res: Response, next: NextFunction) => {
	const { image, error } = validateMarketplaceImage(req.body);
	if (error || !image) return res.status(400).json({ error });
	try {
		if (AppMarketplaceModel.getById(image.id)) {
			return res.status(409).json({ error: 'A marketplace entry with this id already exists' });
		}
		return res.status(201).json(AppMarketplaceModel.create(image));
	} catch (err) {
		if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
			return res.status(409).json({ error: 'A marketplace entry with this id already exists' });
		}
		next(err);
	}
});

router.put('/v1/app-templates/:id', requireRole('admin'), (req: Request, res: Response, next: NextFunction) => {
	const { image, error } = validateMarketplaceImage(req.body);
	if (error || !image) return res.status(400).json({ error });
	if (image.id !== req.params.id) {
		return res.status(400).json({ error: 'Marketplace entry id cannot be changed' });
	}
	try {
		const updated = AppMarketplaceModel.update(req.params.id, image);
		if (!updated) return res.status(404).json({ error: 'Marketplace entry not found' });
		return res.status(200).json(updated);
	} catch (err) {
		next(err);
	}
});

router.delete('/v1/app-templates/:id', requireRole('admin'), (req: Request, res: Response, next: NextFunction) => {
	try {
		if (!AppMarketplaceModel.delete(req.params.id)) {
			return res.status(404).json({ error: 'Marketplace entry not found' });
		}
		return res.status(204).send();
	} catch (error) {
		next(error);
	}
});

/**
 * Marketplace categories CRUD
 */
router.get('/v1/marketplace-categories', (_req: Request, res: Response, next: NextFunction) => {
	try {
		return res.status(200).json(MarketplaceCategoriesModel.getAll());
	} catch (error) {
		next(error);
	}
});

router.post('/v1/marketplace-categories', requireRole('admin'), (req: Request, res: Response, next: NextFunction) => {
	try {
		const { name, color } = req.body as { name?: string; color?: string };
		if (!name || typeof name !== 'string' || !name.trim()) {
			return res.status(400).json({ error: 'name is required' });
		}
		if (color !== undefined && (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color))) {
			return res.status(400).json({ error: 'color must be a six-digit hex color' });
		}
		const category = MarketplaceCategoriesModel.create(name.trim(), color);
		return res.status(201).json(category);
	} catch (err) {
		if (err instanceof Error && err.message.includes('UNIQUE constraint')) {
			return res.status(409).json({ error: 'A category with this name already exists' });
		}
		next(err);
	}
});

router.delete('/v1/marketplace-categories/:id', requireRole('admin'), (req: Request, res: Response, next: NextFunction) => {
	try {
		const images = AppMarketplaceModel.getAll();
		const cat = MarketplaceCategoriesModel.getAll().find(c => c.id === req.params.id);
		if (!cat) return res.status(404).json({ error: 'Category not found' });
		if (images.some(img => img.category === cat.name)) {
			return res.status(409).json({ error: 'Cannot delete a category that is in use by marketplace images' });
		}
		MarketplaceCategoriesModel.delete(req.params.id);
		return res.status(204).send();
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/apps
 * List all apps with current runtime state
 */
router.get('/v1/apps', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const apps = await actions.getAllApps();
		return res.status(200).json({ apps });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/apps
 * Deploy a new application (adds to target state and reconciles)
 */
router.post('/v1/apps', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const services: any[] = req.body?.services ?? [];
		const allPorts = services.flatMap((s: any) => s.config?.ports ?? []);
		if (allPorts.length > 0) {
			const conflicts = actions.findPortConflicts(allPorts);
			if (conflicts.length > 0) {
				return res.status(409).json({
					error: 'Port conflict',
					message: conflicts.map(c => `Port ${c.hostPort} is already used by service '${c.serviceName}' in application '${c.appName}'`).join('; '),
					conflicts,
				});
			}
		}
		const result = await actions.deployApp(req.body);
		return res.status(201).json(result);
	} catch (error) {
		next(error);
	}
});

/**
 * PATCH /v1/apps/:appId
 * Update application properties (e.g. rename)
 */
router.patch('/v1/apps/:appId', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const appId = parseInt(req.params.appId);
		if (isNaN(appId)) return res.status(400).json({ error: 'Invalid app id' });
		if (!req.body.appName || typeof req.body.appName !== 'string') {
			return res.status(400).json({ error: 'appName is required' });
		}
		const result = await actions.updateApp(appId, { appName: req.body.appName });
		return res.status(200).json(result);
	} catch (error) {
		next(error);
	}
});

/**
 * DELETE /v1/apps/:appId
 * Remove an application from target state (stops + removes containers)
 */
router.delete('/v1/apps/:appId', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const appId = parseInt(req.params.appId);
		if (isNaN(appId)) return res.status(400).json({ error: 'Invalid app id' });
		await actions.removeApp(appId);
		return res.status(204).send();
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/apps/:appId/services
 * Add a service to an existing application
 */
router.post('/v1/apps/:appId/services', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const appId = parseInt(req.params.appId);
		if (isNaN(appId)) return res.status(400).json({ error: 'Invalid app id' });
		const svcPorts: string[] = req.body?.config?.ports ?? [];
		if (svcPorts.length > 0) {
			const conflicts = actions.findPortConflicts(svcPorts, appId, req.body?.serviceName);
			if (conflicts.length > 0) {
				return res.status(409).json({
					error: 'Port conflict',
					message: conflicts.map(c => `Port ${c.hostPort} is already used by service '${c.serviceName}' in application '${c.appName}'`).join('; '),
					conflicts,
				});
			}
		}
		const result = await actions.addService(appId, req.body);
		return res.status(201).json(result);
	} catch (error) {
		next(error);
	}
});

/**
 * PUT /v1/apps/:appId/services/:serviceName
 * Update a service's config; triggers reconciliation (container recreated if needed)
 */
router.put('/v1/apps/:appId/services/:serviceName', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const appId = parseInt(req.params.appId);
		const { serviceName } = req.params;
		if (isNaN(appId)) return res.status(400).json({ error: 'Invalid app id' });
		const result = await actions.updateService(appId, serviceName, req.body);
		return res.status(200).json(result);
	} catch (error) {
		next(error);
	}
});

/**
 * DELETE /v1/apps/:appId/services/:serviceName
 * Remove a service from an app (stops + removes its container)
 */
router.delete('/v1/apps/:appId/services/:serviceName', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const appId = parseInt(req.params.appId);
		const { serviceName } = req.params;
		if (isNaN(appId)) return res.status(400).json({ error: 'Invalid app id' });
		await actions.removeService(appId, serviceName);
		return res.status(204).send();
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/apps/:appId/services/:serviceName/logs
 * Stream container logs via SSE.
 * ?tail=200   — how many historical lines to include
 * ?follow=true — keep connection open and stream new lines
 * ?timestamps=true — prefix each line with Docker timestamp
 */
router.get('/v1/apps/:appId/services/:serviceName/logs', async (req: Request, res: Response) => {
	const appId = parseInt(req.params.appId);
	const { serviceName } = req.params;
	const raw = parseInt(req.query.tail as string, 10);
	const tail = Number.isNaN(raw) ? 200 : Math.min(Math.max(raw, 0), 2000);
	const follow = req.query.follow === 'true';
	const timestamps = req.query.timestamps !== 'false';

	res.setHeader('Content-Type', 'text/event-stream');
	res.setHeader('Cache-Control', 'no-cache');
	res.setHeader('Connection', 'keep-alive');
	res.flushHeaders();

	const send = (data: object) => {
		try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch { /* ignore closed connection */ }
	};

	if (isNaN(appId)) { send({ error: 'Invalid app id' }); res.end(); return; }

	try {
		const containerId = await actions.getServiceContainerId(appId, serviceName);
		if (!containerId) {
			const svcInfo = await actions.getServiceInfo(appId, serviceName);
			const detail = svcInfo?.error?.message || svcInfo?.error?.type;
			send({ error: detail ? `Container is not running: ${detail}` : 'Container is not running' });
			res.end();
			return;
		}

		const docker = actions.getDockerInstance();
		if (!docker) { send({ error: 'Docker not available' }); res.end(); return; }

		const container = docker.getContainer(containerId);

		if (!follow) {
			// One-shot: get buffer, parse multiplexed frames, close
			const buf = await (container as any).logs({
				follow: false, stdout: true, stderr: true, timestamps, tail,
			}) as Buffer;
			for (const line of parseMuxedLogs(buf)) send(line);
			res.end();
		} else {
			// Live follow: demux stream into SSE events until client disconnects
			const logStream = await (container as any).logs({
				follow: true, stdout: true, stderr: true, timestamps, tail,
			}) as NodeJS.ReadableStream;

			const stdout = new PassThrough();
			const stderr = new PassThrough();
			(container as any).modem.demuxStream(logStream, stdout, stderr);

			const writeLines = (stream: 'stdout' | 'stderr') => (chunk: Buffer) => {
				for (const line of chunk.toString('utf8').split('\n')) {
					if (line) send({ msg: line, stream });
				}
			};

			stdout.on('data', writeLines('stdout'));
			stderr.on('data', writeLines('stderr'));
			stdout.on('end', () => { try { res.end(); } catch { /* ignore */ } });

			req.on('close', () => {
				try { (logStream as any).destroy(); } catch { /* ignore */ }
				stdout.destroy();
				stderr.destroy();
			});
		}
	} catch (e) {
		send({ error: (e as Error).message });
		try { res.end(); } catch { /* ignore */ }
	}
});

function parseMuxedLogs(buf: Buffer): Array<{ msg: string; stream: 'stdout' | 'stderr' }> {
	const result: Array<{ msg: string; stream: 'stdout' | 'stderr' }> = [];
	let offset = 0;
	while (offset + 8 <= buf.length) {
		const streamType = buf[offset];
		const size = buf.readUInt32BE(offset + 4);
		offset += 8;
		if (offset + size > buf.length) break;
		const text = buf.subarray(offset, offset + size).toString('utf8');
		const stream: 'stdout' | 'stderr' = streamType === 2 ? 'stderr' : 'stdout';
		for (const line of text.split('\n')) {
			if (line.trim()) result.push({ msg: line, stream });
		}
		offset += size;
	}
	return result;
}

/**
 * POST /v1/apps/:appId/services/:serviceName/start|stop|restart
 * Perform an action on a specific service
 */
router.post('/v1/apps/:appId/services/:serviceName/:action', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const appId = parseInt(req.params.appId);
		const { serviceName, action } = req.params;
		if (isNaN(appId)) return res.status(400).json({ error: 'Invalid app id' });
		if (!['start', 'stop', 'restart'].includes(action)) {
			return res.status(400).json({ error: 'Invalid action — use start, stop, or restart' });
		}
		const result = await actions.serviceAction(appId, serviceName, action as 'start' | 'stop' | 'restart');
		return res.status(200).json(result);
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/docker/config — read current Docker daemon config
 * POST /v1/docker/config — save + reconnect
 * POST /v1/docker/test  — test without saving
 */
router.get('/v1/docker/config', async (_req: Request, res: Response, next: NextFunction) => {
	try { return res.json(await actions.getDockerConfig()); } catch (e) { next(e); }
});
router.post('/v1/docker/config', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try { await actions.saveDockerConfig(req.body); return res.json({ ok: true }); } catch (e) { next(e); }
});
router.post('/v1/docker/test', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try { return res.json(await actions.testDockerConnection(req.body)); } catch (e) { next(e); }
});

/**
 * POST /v1/discover
 * Run device discovery for protocols
 */
router.post('/v1/discover', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const protocols = req.body.protocols as string[] | undefined;
		const validate = req.body.validate === true || req.body.validate === 'true';
		const forceRun = req.body.forceRun === true || req.body.forceRun === 'true';
		const optionOverrides = req.body.overrides as Record<string, Record<string, any>> | undefined;
		const prune = req.body.prune === true || req.body.prune === 'true';
		const pruneDryRun = req.body.pruneDryRun === true || req.body.pruneDryRun === 'true';

		const result = await actions.runDiscoveryWithPruneResult({
			trigger: 'manual',
			protocols,
			validate,
			forceRun,
			skipDbWrites: true,
			...(optionOverrides ? { optionOverrides } : {}),
			...(prune ? { prune, pruneDryRun } : {}),
		});

		return res.status(200).json({
			devices: result.devices,
			prunedCount: result.prunedCount,
			...(result.prunedDevices ? { prunedDevices: result.prunedDevices } : {}),
			...(result.pruneDryRun !== undefined ? { pruneDryRun: result.pruneDryRun } : {}),
		});
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/discover/opcua/browse
 * Browse OPC UA address space and return full tree nodes for tag-browser UI.
 * Body: { endpointUrl, maxDepth?, securityMode?, securityPolicy?, certificateTrustMode?, username?, password? }
 */
router.post('/v1/discover/opcua/browse', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { endpointUrl, maxDepth, securityMode, securityPolicy, certificateTrustMode, expectedServerThumbprint, username, password, nodeId, identifierValidation } = req.body ?? {};

		if (!endpointUrl || typeof endpointUrl !== 'string') {
			return res.status(400).json({ error: 'Missing or invalid endpointUrl' });
		}

		const parsedMaxDepth = maxDepth === undefined ? undefined : Number(maxDepth);
		if (parsedMaxDepth !== undefined && (!Number.isInteger(parsedMaxDepth) || parsedMaxDepth < 1 || parsedMaxDepth > 20)) {
			return res.status(400).json({ error: 'maxDepth must be an integer between 1 and 20' });
		}
		if (nodeId !== undefined && (typeof nodeId !== 'string' || !nodeId.trim())) {
			return res.status(400).json({ error: 'nodeId must be a non-empty string' });
		}
		const { OPCUADeviceIdentificationSchema } = await import('../plugins/opcua/device-identity.js');
		const validation = identifierValidation === undefined ? undefined : OPCUADeviceIdentificationSchema.safeParse(identifierValidation);
		if (validation && !validation.success) return res.status(400).json({ error: 'Invalid device identification configuration' });

		const nodes = await actions.browseOPCUAAddressSpace({
			endpointUrl,
			maxDepth: parsedMaxDepth,
			securityMode,
			securityPolicy,
			certificateTrustMode,
			expectedServerThumbprint,
			username,
			password,
			nodeId,
			identifierValidation: validation?.success ? validation.data : undefined,
		});

		router.post('/v1/discover/opcua/device-preview', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
			try {
				const connection = OPCUAConnectionSchema.safeParse(req.body?.connection);
				const strategy = DeviceCandidateStrategySchema.safeParse(req.body?.strategy);
				const sourceUuid = req.body?.sourceUuid;
				if (!connection.success || !strategy.success || (sourceUuid !== undefined && (typeof sourceUuid !== 'string' || !sourceUuid.trim()))) {
					return res.status(400).json({ error: 'Invalid OPC UA connection, discovery strategy or source UUID' });
				}
				const preview = await actions.previewOPCUADevices(connection.data, strategy.data, sourceUuid);
				return res.status(200).json(preview);
			} catch (error) {
				next(error);
			}
		});

		return res.status(200).json({
			endpointUrl,
			nodes,
		});
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/device
 * Get device state information
 */
router.get('/v1/device', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const deviceState = await actions.getDeviceState();
		return res.status(200).json(deviceState);
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/config
 * Get target configuration key-values
 */
router.get('/v1/config', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const config = actions.getConfig();
		return res.status(200).json({ config });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/config
 * Update configuration key-values
 */
router.post('/v1/config', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		await actions.setConfig(req.body);
		return res.status(200).json({ ok: true });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/state
 * Get persisted current and/or target state snapshots
 */
router.get('/v1/state', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const type = req.query.type as string | undefined;
		const validType = type === 'current' || type === 'target' ? type : undefined;
		const state = await actions.getStateSnapshot(validType);
		return res.status(200).json(state);
	} catch (error) {
		next(error);
	}
});

/**
 * PUT /v1/state/target
 * Update target state from admin UI
 */
router.put('/v1/state/target', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const result = await actions.updateTargetState(req.body);
		return res.status(200).json(result);
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/sync/pull
 * Trigger on-demand target-state pull from cloud API
 */
router.post('/v1/sync/pull', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const result = await actions.pullTargetStateNow();
		return res.status(200).json(result);
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/purge
 * Purge application data (volumes)
 */
router.post('/v1/purge', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const appId = parseInt(req.body.appId);
		const force = req.body.force === true || req.body.force === 'true';

		if (isNaN(appId)) {
			return res.status(400).json({ error: 'Missing or invalid app id' });
		}

		await actions.purgeApp(appId, force);
		return res.status(200).send('OK');
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/reboot
 * Restart agent services (soft restart - keeps API running)
 */
router.post('/v1/reboot', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const agent = actions.getAgent();
		const state = agent.getLifecycleState?.() ?? 'UNKNOWN';

		if (state !== 'RUNNING') {
			return res.status(409).json({
				error: 'Restart not allowed in current lifecycle state',
				state,
				hint: 'Wait for RUNNING state before requesting restart',
			});
		}
		
		// Send response immediately (don't wait for restart)
		res.status(202).json({ 
			Data: 'Agent services restarting', 
			Error: null,
			state,
		});
		
		// Restart services asynchronously (keeps API running)
		setImmediate(async () => {
			try {
				await agent.restartServices();
			} catch (error) {
				console.error('Agent restart failed:', error);
			}
		});
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/shutdown
 * Shutdown the device (placeholder - requires platform-specific implementation)
 */
router.post('/v1/shutdown', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		console.log('Shutdown requested');
		// This would need platform-specific implementation
		// For now, just return success
		return res.status(202).json({ 
			Data: 'Shutdown scheduled', 
			Error: null 
		});
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/test/anomaly
 * Inject test data to simulate anomalies (for testing only)
 * Body: { metric: 'cpu_usage', value: 95, count: 5 }
 */
router.post('/v1/test/anomaly', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const anomalyService = actions.getAnomalyService();
		if (!anomalyService) return handleDisabledAnomaly(res);

		const { metric = 'cpu_usage', value, count = 1 } = req.body;
		
		if (value === undefined) {
			return res.status(400).json({ error: 'Missing value parameter' });
		}
		
		// Inject test data points
		const injectedPoints = [];
		for (let i = 0; i < count; i++) {
			const dataPoint = {
				source: 'test' as const,
				metric,
				value: typeof value === 'number' ? value : parseFloat(value),
				unit: metric === 'cpu_usage' || metric === 'memory_percent' ? '%' : '°C',
				timestamp: Date.now() + (i * 1000), // Spread over time
				quality: 'GOOD' as const
			};
			
			anomalyService.processDataPoint(dataPoint);
			injectedPoints.push(dataPoint);
		}
		
		const stats = anomalyService.getStats();

		return res.status(200).json({
			message: `Injected ${count} test data point(s)`,
			injectedPoints,
			currentStats: stats,
		});
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/anomaly/points
 * Return all point names available for anomaly rule configuration.
 * Merges live tracked metrics, always-on system metrics, and endpoint data-point names.
 * Each entry carries source, optional live score, and a `configured` flag.
 */
router.get('/v1/anomaly/points', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const anomalyService = actions.getAnomalyService();
		if (!anomalyService) return handleDisabledAnomaly(res);

		const metrics = await actions.getAvailableAnomalyMetrics();
		const sourceDevices = typeof anomalyService?.getObservedSourceNames === 'function'
			? anomalyService.getObservedSourceNames()
			: [];
		return res.status(200).json({ metrics, sourceDevices });
	} catch (error) {
		next(error);
	}
});

/**
 * Helper: Return 404 with friendly message if anomaly detection is disabled
 */
function handleDisabledAnomaly(res: Response): Response {
	return res.status(404).json({
		error: 'Anomaly detection is not enabled',
		note: 'Enable anomaly detection in Settings > Features > Anomaly Detection to use this feature',
	});
}

/**
 * GET /v1/anomaly/config
 * Return current anomaly detection configuration
 */
router.get('/v1/anomaly/config', (req: Request, res: Response, next: NextFunction) => {
	try {
		const anomalyService = actions.getAnomalyService();
		if (!anomalyService) return handleDisabledAnomaly(res);
		return res.status(200).json({ config: anomalyService.getConfig() });
	} catch (error) {
		next(error);
	}
});

/**
 * PATCH /v1/anomaly/config
 * Hot-reload anomaly detection configuration (no restart required).
 * Also persists the merged config to the local target state so it survives
 * restarts in standalone mode. When the agent is provisioned, the cloud
 * target state continues to take precedence on the next reconciliation cycle.
 */
router.patch('/v1/anomaly/config', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const anomalyService = actions.getAnomalyService();
		if (!anomalyService) return handleDisabledAnomaly(res);
		if (!req.body || typeof req.body !== 'object') {
			return res.status(400).json({ error: 'Request body must be a JSON object' });
		}
		// 1. Apply immediately to the running service (in-memory hot-reload).
		anomalyService.updateConfig(req.body);
		// 2. Persist the full merged config to local target state (SQLite) so the
		//    change survives restarts in standalone mode.
		await actions.persistAnomalyConfig(anomalyService.getConfig() as unknown as Record<string, unknown>);
		return res.status(200).json({ config: anomalyService.getConfig() });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/logs
 * Return in-memory agent logs from LocalLogBackend.
 * Query: ?level=info|warn|error|debug, ?source=system|container|manager,
 *        ?since=<unixMs>, ?limit=<n> (default 200)
 */
router.get('/v1/logs', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const backend = actions.getLocalLogBackend();
		if (!backend) {
			return res.status(503).json({ error: 'Log backend not available' });
		}
		const filter: LogFilter = {
			level: req.query.level as any,
			sourceType: req.query.source as any,
			since: req.query.since ? Number(req.query.since) : undefined,
			limit: req.query.limit ? Math.min(Number(req.query.limit), 1000) : 200,
		};
		// Drop undefined keys so getLogs doesn't treat them as active filters
		Object.keys(filter).forEach(k => (filter as any)[k] === undefined && delete (filter as any)[k]);
		const logs = await backend.getLogs(filter);
		const total = await backend.getLogCount();
		return res.json({ logs, total });
	} catch (error) {
		next(error);
	}
});

/** @deprecated Use GET /v1/anomaly-alerts (persisted pipeline) */
router.get('/v1/anomaly/alerts', (req: Request, res: Response) => {
	res.redirect(301, `/v1/anomaly-alerts${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`);
});

/** @deprecated In-memory alert queue removed — alerts are persisted via the alert pipeline */
router.delete('/v1/anomaly/alerts', requireRole('operator'), (_req: Request, res: Response) => {
	res.status(410).json({ error: 'In-memory alert queue removed. Alerts are now persisted via the alert pipeline. Use GET /v1/anomaly-alerts to query.' });
});

/**
 * GET /v1/anomaly/stats
 * Get anomaly detection stats, live per-metric scores, and predictions
 */
router.get('/v1/anomaly/stats', (req: Request, res: Response, next: NextFunction) => {
	try {
		const anomalyService = actions.getAnomalyService();
		if (!anomalyService) return handleDisabledAnomaly(res);

		return res.status(200).json({
			stats: anomalyService.getStats(),
			scores: anomalyService.getAllAnomalyScores(),
			predictions: anomalyService.getPredictions() ?? null,
		});
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/anomaly/baselines
 * Query persisted baseline statistics from SQLite
 * Query: ?metric=<name>, ?limit=<n> (max 500)
 */
router.get('/v1/anomaly/baselines', (req: Request, res: Response, next: NextFunction) => {
	try {
		const anomalyService = actions.getAnomalyService();
		if (!anomalyService) return handleDisabledAnomaly(res);

		const metric = req.query.metric as string | undefined;
		const limit = req.query.limit ? Number(req.query.limit) : 100;
		const baselines = actions.getAnomalyBaselines(metric, limit);
		return res.status(200).json({ baselines, total: baselines.length });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/anomaly/baseline-progress
 * Per-metric baseline collection progress (samples buffered vs. the metric's
 * configured windowSize) — for metrics that haven't accumulated enough data
 * to persist a real baseline yet, so the admin UI can show "N of M samples"
 * instead of the metric simply not appearing anywhere.
 */
router.get('/v1/anomaly/baseline-progress', (req: Request, res: Response, next: NextFunction) => {
	try {
		const anomalyService = actions.getAnomalyService();
		if (!anomalyService) return handleDisabledAnomaly(res);
		if (typeof anomalyService.getBaselineProgress !== 'function') {
			return res.status(200).json({ progress: [] });
		}
		const progress = anomalyService.getBaselineProgress();
		return res.status(200).json({ progress });
	} catch (error) {
		next(error);
	}
});

/**
 * DELETE /v1/anomaly/baselines
 * Clear all persisted baseline statistics from SQLite and reset in-memory buffers.
 */
router.delete('/v1/anomaly/baselines', requireRole('operator'), (req: Request, res: Response, next: NextFunction) => {
	try {
		const anomalyService = actions.getAnomalyService();
		if (!anomalyService) return handleDisabledAnomaly(res);

		const deleted = actions.clearAnomalyBaselines();
		return res.status(200).json({ deleted });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/anomaly/templates
 * List saved (custom) anomaly rule templates
 */
router.get('/v1/anomaly/templates', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const anomalyService = actions.getAnomalyService();
		if (!anomalyService) return handleDisabledAnomaly(res);

		const templates = await actions.listAnomalyTemplates();
		return res.status(200).json({ templates });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/anomaly/templates
 * Save the current rule form as a new template
 */
router.post('/v1/anomaly/templates', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const anomalyService = actions.getAnomalyService();
		if (!anomalyService) return handleDisabledAnomaly(res);

		const template = await actions.createAnomalyTemplate(req.body);
		return res.status(201).json({ template });
	} catch (error) {
		next(error);
	}
});

/**
 * PATCH /v1/anomaly/templates/:uuid
 * Update a saved template
 */
router.patch('/v1/anomaly/templates/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const anomalyService = actions.getAnomalyService();
		if (!anomalyService) return handleDisabledAnomaly(res);

		const template = await actions.updateAnomalyTemplate(req.params.uuid, req.body);
		return res.status(200).json({ template });
	} catch (error) {
		next(error);
	}
});

/**
 * DELETE /v1/anomaly/templates/:uuid
 * Delete a saved template
 */
router.delete('/v1/anomaly/templates/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		await actions.deleteAnomalyTemplate(req.params.uuid);
		return res.status(204).send();
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/memory
 * Get agent process memory diagnostics and leak detection status
 */
router.get('/v1/memory', (req: Request, res: Response, next: NextFunction) => {
	try {
		const diagnostics = getMemoryDiagnostics();
		const restartPolicy = getRestartPolicyStatus();
		return res.status(200).json({ diagnostics, restartPolicy });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/db/stats
 * Get SQLite database stats (path, size, and table inventory)
 */
router.get('/v1/db/stats', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const stats = await actions.getDbStats();
		return res.status(200).json(stats);
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/simulation/status
 * Get simulation orchestrator status
 */
router.get('/v1/simulation/status', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const simulationOrchestrator = (actions as any).getSimulationOrchestrator?.();
		if (!simulationOrchestrator) {
			return res.status(404).json({ 
				error: 'Simulation mode not available',
				hint: 'Set SIMULATION_MODE=true to enable'
			});
		}
		
		const status = simulationOrchestrator.getStatus();
		return res.status(200).json(status);
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/simulation/scenarios/:scenario/start
 * Start a specific simulation scenario
 */
router.post('/v1/simulation/scenarios/:scenario/start', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { scenario } = req.params;
		
		const simulationOrchestrator = (actions as any).getSimulationOrchestrator?.();
		if (!simulationOrchestrator) {
			return res.status(404).json({ error: 'Simulation mode not available' });
		}
		
		await simulationOrchestrator.startScenario(scenario);
		const status = simulationOrchestrator.getStatus();
		
		return res.status(200).json({
			message: `Scenario ${scenario} started`,
			status
		});
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/simulation/scenarios/:scenario/stop
 * Stop a specific simulation scenario
 */
router.post('/v1/simulation/scenarios/:scenario/stop', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { scenario } = req.params;
		
		const simulationOrchestrator = (actions as any).getSimulationOrchestrator?.();
		if (!simulationOrchestrator) {
			return res.status(404).json({ error: 'Simulation mode not available' });
		}
		
		await simulationOrchestrator.stopScenario(scenario);
		const status = simulationOrchestrator.getStatus();
		
		return res.status(200).json({
			message: `Scenario ${scenario} stopped`,
			status
		});
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/simulation/stop-all
 * Stop all running simulation scenarios
 */
router.post('/v1/simulation/stop-all', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const simulationOrchestrator = (actions as any).getSimulationOrchestrator?.();
		if (!simulationOrchestrator) {
			return res.status(404).json({ error: 'Simulation mode not available' });
		}
		
		await simulationOrchestrator.stop();
		const status = simulationOrchestrator.getStatus();
		
		return res.status(200).json({
			message: 'All simulations stopped',
			status
		});
	} catch (error) {
		next(error);
	}
});

/**
 * License activation is admin-only; signed-in users can reset an expired trial.
 */
function licenseService() {
	const svc = getLicenseService();
	if (!svc) {
		const err: any = new Error('Licensing is not initialized');
		err.statusCode = 503;
		throw err;
	}
	return svc;
}

router.get('/v1/license', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		return res.status(200).json(licenseService().getStatus());
	} catch (error) {
		next(error);
	}
});

router.post('/v1/license/trial', requireRole('admin'), async (_req: Request, res: Response, next: NextFunction) => {
	try {
		return res.status(200).json(await licenseService().activateTrial());
	} catch (error) {
		next(error);
	}
});

router.post('/v1/license/trial/reset', requireRole('viewer'), async (_req: Request, res: Response, next: NextFunction) => {
	try {
		return res.status(200).json(await licenseService().resetTrial());
	} catch (error) {
		next(error);
	}
});

router.post('/v1/license/activate', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		return res.status(200).json(await licenseService().activatePaid(req.body?.licenseKey));
	} catch (error) {
		next(error);
	}
});

router.post('/v1/license/token', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		return res.status(200).json(licenseService().applyToken(req.body?.token));
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/provision
 * Provision device with a provisioning key
 * Body: { provisioningApiKey: string, deviceName?: string, deviceType?: string, apiEndpoint?: string }
 */
router.post('/v1/provision', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const result = await actions.provisionDevice(req.body);
		return res.status(200).json(result);
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/provision/status
 * Get provisioning status
 */
router.get('/v1/provision/status', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const status = await actions.getProvisionStatus();
		return res.status(200).json(status);
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/deprovision
 * Deprovision device (remove cloud registration, keep UUID and deviceApiKey)
 */
router.post('/v1/deprovision', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		await actions.deprovisionDevice();
		return res.status(200).json({ 
			message: 'Device deprovisioned successfully. UUID and deviceApiKey preserved for re-provisioning.',
			status: 'deprovisioned'
		});
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/factory-reset
 * Factory reset - complete data wipe (WARNING: deletes all apps, services, state, devices)
 */
router.post('/v1/factory-reset', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		await actions.factoryResetDevice();
		return res.status(200).json({ 
			message: 'Factory reset complete. All data deleted. Only UUID preserved.',
			status: 'factory-reset'
		});
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/vpn/tailscale/connect
 * Connect to Tailscale VPN
 * 
 * Body: {
 *   authKey: string,
 *   tailnetName: string,
 *   hostname?: string,
 *   shieldsUp?: boolean,
 *   acceptRoutes?: boolean,
 *   acceptDNS?: boolean
 * }
 */
router.post('/v1/vpn/tailscale/connect', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { authKey, tailnetName, hostname, shieldsUp, acceptRoutes, acceptDNS } = req.body;

		if (!authKey || !tailnetName) {
			return res.status(400).json({ 
				error: 'Missing required fields: authKey and tailnetName are required' 
			});
		}

		const result = await actions.connectTailscale({
			authKey,
			tailnetName,
			hostname,
			shieldsUp: shieldsUp ?? true,  // Default true for security
			acceptRoutes: acceptRoutes ?? false,  // Default false for edge devices
			acceptDNS: acceptDNS ?? false,  // Default false to avoid DNS hijacking
		});

		return res.status(200).json(result);
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/vpn/tailscale/disconnect
 * Disconnect from Tailscale VPN
 */
router.post('/v1/vpn/tailscale/disconnect', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const result = await actions.disconnectTailscale();
		return res.status(200).json(result);
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/vpn/tailscale/status
 * Get Tailscale VPN status
 */
router.get('/v1/vpn/tailscale/status', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const status = await actions.getTailscaleStatus();
		return res.status(200).json(status);
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/vpn/tailscale/ip
 * Get Tailscale IP address
 */
router.get('/v1/vpn/tailscale/ip', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const ip = await actions.getTailscaleIP();
		return res.status(200).json({ ip });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/vpn/tailscale/ping
 * Ping another Tailscale node
 * 
 * Body: {
 *   hostname: string,
 *   count?: number
 * }
 */
router.post('/v1/vpn/tailscale/ping', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { hostname, count } = req.body;

		if (!hostname) {
			return res.status(400).json({ 
				error: 'Missing required field: hostname' 
			});
		}

		const success = await actions.pingTailscaleNode(hostname, count);
		return res.status(200).json({ success, hostname });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/adapters/:protocol/devices
 * Get all device statuses for a given protocol adapter
 */
router.get('/v1/adapters/:protocol/devices', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { protocol } = req.params;
		const adapterManager = actions.getAdapterManager();
		if (!adapterManager) {
			return res.status(503).json({ error: 'devices feature not initialized' });
		}

		const adapter = adapterManager.getAdapter(protocol);
		if (!adapter) {
			return res.status(404).json({ error: `No adapter running for protocol: ${protocol}` });
		}

		const devices = adapter.getDeviceStatuses();
		return res.status(200).json({ devices });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/adapters/:protocol/devices/:deviceName
 * Get a specific device status. Returns enriched status when the adapter supports it.
 */
router.get('/v1/adapters/:protocol/devices/:deviceName', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { protocol, deviceName } = req.params;
		const adapterManager = actions.getAdapterManager();
		if (!adapterManager) {
			return res.status(503).json({ error: 'devices feature not initialized' });
		}

		const adapter = adapterManager.getAdapter(protocol);
		if (!adapter) {
			return res.status(404).json({ error: `No adapter running for protocol: ${protocol}` });
		}

		// Use enriched status if the adapter supports it (e.g. ModbusAdapter), otherwise filter from statuses
		if ('getEnrichedDeviceStatus' in adapter && typeof (adapter as any).getEnrichedDeviceStatus === 'function') {
			const status = (adapter as any).getEnrichedDeviceStatus(deviceName);
			if (!status) {
				return res.status(404).json({ error: `Device not found: ${deviceName}` });
			}
			return res.status(200).json(status);
		}

		const status = adapter.getDeviceStatuses().find((d) => d.deviceName === deviceName);
		if (!status) {
			return res.status(404).json({ error: `Device not found: ${deviceName}` });
		}
		return res.status(200).json(status);
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/adapters/:protocol/devices/:deviceName/metrics
 * Get metrics summary for a specific device. Only supported by adapters that expose getDeviceMetricsSummary().
 */
router.get('/v1/adapters/:protocol/devices/:deviceName/metrics', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { protocol, deviceName } = req.params;
		const adapterManager = actions.getAdapterManager();
		if (!adapterManager) {
			return res.status(503).json({ error: 'devices feature not initialized' });
		}

		const adapter = adapterManager.getAdapter(protocol);
		if (!adapter) {
			return res.status(404).json({ error: `No adapter running for protocol: ${protocol}` });
		}

		if (!('getDeviceMetricsSummary' in adapter) || typeof (adapter as any).getDeviceMetricsSummary !== 'function') {
			return res.status(501).json({ error: `Metrics summary not supported for protocol: ${protocol}` });
		}

		const metrics = (adapter as any).getDeviceMetricsSummary(deviceName);
		if (!metrics) {
			return res.status(404).json({ error: `Device not found: ${deviceName}` });
		}
		return res.status(200).json(metrics);
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/adapters/modbus/devices/:deviceName/write
 * Write value to a Modbus register
 * Body: { register: string, value: number | boolean | string }
 */
router.post('/v1/adapters/modbus/devices/:deviceName/write', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { deviceName } = req.params;
		const { register, value } = req.body ?? {};

		if (!register || typeof register !== 'string') {
			return res.status(400).json({ error: 'Missing or invalid register field' });
		}

		if (value === undefined || value === null) {
			return res.status(400).json({ error: 'Missing value field' });
		}

		const adapterManager = actions.getAdapterManager();
		if (!adapterManager) {
			return res.status(503).json({ error: 'devices feature not initialized' });
		}

		const adapter = adapterManager.getAdapter('modbus');
		if (!adapter) {
			return res.status(404).json({ error: 'No adapter running for protocol: modbus' });
		}

		if (!(adapter instanceof ModbusAdapter)) {
			return res.status(500).json({ error: 'Adapter type mismatch for protocol: modbus' });
		}

		await adapter.writeRegister(deviceName, register, value);

		return res.status(200).json({
			success: true,
			deviceName,
			register,
			value
		});
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/devices/:deviceUuid/writable-points
 * Returns the list of writable points for a device.
 */
router.get('/v1/devices/:deviceUuid/writable-points', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const device = await DeviceModel.getByUuid(req.params.deviceUuid);
		if (!device) {
			return res.status(404).json({ error: 'Device not found' });
		}

		const endpoint = await EndpointModel.getById(device.endpoint_id);
		if (!endpoint?.data_points) {
			return res.status(200).json({ points: [] });
		}

		const points = (endpoint.data_points as unknown as any[])
			.filter((dp: any) => {
				if (dp.writable !== true) return false;
				if (device.identifier && dp.device_uuid) {
					return dp.device_uuid === device.identifier;
				}
				return true;
			})
			.map((dp: any) => ({
				name: dp.name || dp.objectName,
				type: dp.writeDataType || dp.dataType || dp.objectType || dp.type || null,
				unit: dp.unit || dp.units || null,
			}));

		return res.status(200).json({ points });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/devices/:deviceUuid/write
 * Unified write endpoint — works for Modbus, OPC UA, and BACnet.
 * Body: { pointName: string, value: number | boolean | string }
 */
router.post('/v1/devices/:deviceUuid/write', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { deviceUuid } = req.params;
		const { pointName, value } = req.body ?? {};

		if (!pointName || typeof pointName !== 'string') {
			return res.status(400).json({ error: 'Missing or invalid pointName field' });
		}

		if (value === undefined || value === null) {
			return res.status(400).json({ error: 'Missing value field' });
		}

		const adapterManager = actions.getAdapterManager();
		if (!adapterManager) {
			return res.status(503).json({ error: 'devices feature not initialized' });
		}

		await dispatchWrite(adapterManager, deviceUuid, pointName, value);

		return res.status(200).json({
			success: true,
			deviceUuid,
			pointName,
			value,
		});
	} catch (error) {
		if (error instanceof CommandError) {
			const code = error.code;
			if (code === 'NODE_NOT_ALLOWED') return res.status(403).json({ error: error.message });
			if (code === 'DEVICE_NOT_CONNECTED') return res.status(404).json({ error: error.message });
			if (code === 'WRITE_TIMEOUT') return res.status(504).json({ error: error.message });
			return res.status(500).json({ error: error.message });
		}
		next(error);
	}
});

/**
 * GET /v1/adapters/:protocol/metrics
 * Get metrics summaries for all devices. Only supported by adapters that expose getAllDeviceMetrics().
 */
router.get('/v1/adapters/:protocol/metrics', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { protocol } = req.params;
		const adapterManager = actions.getAdapterManager();
		if (!adapterManager) {
			return res.status(503).json({ error: 'devices feature not initialized' });
		}

		const adapter = adapterManager.getAdapter(protocol);
		if (!adapter) {
			return res.status(404).json({ error: `No adapter running for protocol: ${protocol}` });
		}

		if (!('getAllDeviceMetrics' in adapter) || typeof (adapter as any).getAllDeviceMetrics !== 'function') {
			return res.status(501).json({ error: `Device metrics not supported for protocol: ${protocol}` });
		}

		const allMetrics: Map<string, unknown> = (adapter as any).getAllDeviceMetrics();
		const metricsObject: Record<string, unknown> = {};
		for (const [name, metrics] of allMetrics) {
			metricsObject[name] = metrics;
		}
		return res.status(200).json(metricsObject);
	} catch (error) {
		next(error);
	}
});

/** Rejects with a timeout error if `promise` doesn't settle within `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('Connection timed out')), ms);
		promise.then(
			(v) => { clearTimeout(timer); resolve(v); },
			(e) => { clearTimeout(timer); reject(e); }
		);
	});
}

// Silent logger for ad-hoc test-connection clients — these are one-shot,
// outside the normal adapter lifecycle, and the API response already carries
// the result, so routing debug/info noise through AgentLogger isn't useful.
const testConnectionLogger = { debug() {}, info() {}, warn() {}, error() {} };

/**
 * POST /v1/endpoints/test
 * Test connectivity for a source/endpoint config without saving it.
 * Body: { protocol, connection }
 */
router.post('/v1/endpoints/test', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { protocol, connection: conn, registers: testRegisters } = req.body as {
			protocol?: string;
			connection?: Record<string, any>;
			registers?: any[];
		};
		if (!protocol) return res.status(200).json({ ok: false, error: 'protocol is required' });
		const connection = conn ?? {};

		if (protocol === 'modbus') {
			const { ModbusClient } = await import('../plugins/modbus/client.js');
			const host = typeof connection.host === 'string' ? connection.host.trim() : '';
			const serialPort = typeof connection.serialPort === 'string' ? connection.serialPort.trim() : '';
			if (connection.type !== 'rtu' && !host) return res.status(200).json({ ok: false, error: 'Host is required' });
			if (connection.type === 'rtu' && !serialPort) return res.status(200).json({ ok: false, error: 'Serial port is required' });

			// slaveId defaults to 1 for the plain connectivity test (no registers
			// supplied); the register-map editor's "Test All" always passes the
			// real slaveId along with its draft registers.
			const slaveId = typeof connection.slaveId === 'number' ? connection.slaveId : 1;
			const registers = normalizeModbusRegisters(Array.isArray(testRegisters) ? testRegisters : []);
			const device: any = { name: 'connection-test', slaveId, connection, registers, pollInterval: 5000, enabled: true };
			const client = new ModbusClient(device, testConnectionLogger as any);
			try {
				await withTimeout(client.connect(), (connection.timeout as number) || 5000);

				if (registers.length === 0) {
					return res.status(200).json({ ok: true, message: `Connected to ${host || serialPort}` });
				}

				// Register-level test: read every draft register in one batched
				// pass (readAllRegisters() groups contiguous addresses itself) and
				// report each one's live value or its own read error.
				const dataPoints = await withTimeout(client.readAllRegisters(), (connection.timeout as number) || 5000);
				const results = dataPoints.map((dp: any) => ({
					name: dp.metric,
					value: dp.value,
					unit: dp.unit || undefined,
					quality: dp.quality,
					error: dp.quality !== 'GOOD' ? (dp.qualityCode ?? 'Read failed') : undefined,
				}));
				const allGood = results.every((r) => r.quality === 'GOOD');
				return res.status(200).json({
					ok: allGood,
					message: allGood ? `Read ${results.length} register(s) successfully` : 'Some registers failed to read',
					results,
				});
			} catch (err: any) {
				return res.status(200).json({ ok: false, error: err?.message ?? 'Connection failed' });
			} finally {
				await client.disconnect().catch(() => undefined);
			}
		}

		if (protocol === 'opcua') {
			const { OPCUADeviceClient } = await import('../plugins/opcua/client.js');
			const endpointUrl = typeof connection.endpointUrl === 'string' ? connection.endpointUrl.trim() : '';
			if (!endpointUrl) return res.status(200).json({ ok: false, error: 'Endpoint URL is required' });

			const device: any = { name: 'connection-test', protocol: 'opcua', enabled: true, pollInterval: 5000, connection, dataPoints: [] };
			const client = new OPCUADeviceClient(device, testConnectionLogger as any);
			try {
				await withTimeout(client.connect(), 10000);
				return res.status(200).json({ ok: true, message: `Connected to ${endpointUrl}` });
			} catch (err: any) {
				return res.status(200).json({ ok: false, error: err?.message ?? 'Connection failed' });
			} finally {
				await client.disconnect().catch(() => undefined);
			}
		}

		if (protocol === 'bacnet') {
			const { BACnetClient } = await import('../plugins/bacnet/client.js');
			const ipAddress = typeof connection.ipAddress === 'string' ? connection.ipAddress.trim() : '';
			const deviceInstance = typeof connection.deviceInstance === 'number' ? connection.deviceInstance : undefined;
			if (!ipAddress) return res.status(200).json({ ok: false, error: 'IP address is required' });
			if (deviceInstance === undefined) return res.status(200).json({ ok: false, error: 'Device instance is required' });

			const device: any = {
				name: 'connection-test',
				ipAddress,
				port: (connection.port as number) || 47808,
				deviceInstance,
				objects: [],
				connectionTimeoutMs: 5000,
			};
			const client = new BACnetClient(device, 0, testConnectionLogger as any);
			try {
				// connect() only opens the local UDP socket — it doesn't actually
				// contact the device, so readDeviceName() (a real ReadProperty
				// round-trip) is the only part of this that proves reachability.
				await client.connect();
				const name = await withTimeout(client.readDeviceName(), 6000);
				if (name === null) {
					return res.status(200).json({ ok: false, error: 'No response from device — check IP, port, and device instance' });
				}
				return res.status(200).json({ ok: true, message: `Connected — device reports "${name}"` });
			} catch (err: any) {
				return res.status(200).json({ ok: false, error: err?.message ?? 'Connection failed' });
			} finally {
				await client.disconnect().catch(() => undefined);
			}
		}

		if (protocol === 'mqtt') {
			const mqttLib = await import('mqtt');
			const host = typeof connection.host === 'string' ? connection.host.trim() : '';
			if (!host) return res.status(200).json({ ok: false, error: 'Broker host is required' });
			const port = typeof connection.port === 'number' ? connection.port : 1883;
			const url = /^mqtts?:\/\//.test(host) ? host : `mqtt://${host}:${port}`;

			const mqttClient = mqttLib.connect(url, {
				username: process.env.MQTT_USERNAME || undefined,
				password: process.env.MQTT_PASSWORD || undefined,
				connectTimeout: 5000,
				reconnectPeriod: 0,
			});
			try {
				await withTimeout(
					new Promise<void>((resolve, reject) => {
						mqttClient.once('connect', () => resolve());
						mqttClient.once('error', (err) => reject(err));
					}),
					6000
				);
				return res.status(200).json({ ok: true, message: `Connected to ${host}:${port}` });
			} catch (err: any) {
				return res.status(200).json({ ok: false, error: err?.message ?? 'Connection failed' });
			} finally {
				mqttClient.end(true);
			}
		}

		return res.status(200).json({ ok: false, error: `Connection test not supported for protocol "${protocol}"` });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/endpoints
 * Get all configured device endpoints/devices
 * Supports filtering by protocol via query parameter: ?protocol=modbus
 */
router.get('/v1/endpoints', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const includeDataPoints = req.query.fields !== 'summary';
		const endpoints = await actions.getEndpoints(req.query.protocol as string | undefined, includeDataPoints);
		return res.status(200).json({ endpoints });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/endpoints
 * Add a new endpoint to the agent configuration
 * Body: { name, protocol, connection, poll_interval?, enabled?, data_points?, metadata? }
 */
router.post('/v1/endpoints', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const endpoint = await actions.addEndpoint(req.body);
		return res.status(201).json({ endpoint });
	} catch (error: any) {
		if (error?.statusCode === 400) return res.status(400).json({ error: error.message });
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * PATCH /v1/endpoints/:uuid
 * Update an endpoint (enable/disable, poll interval) by UUID or name
 * Body: { enabled?: boolean, poll_interval?: number }
 */
router.patch('/v1/endpoints/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const result = await actions.updateEndpoint(req.params.uuid, req.body);
		return res.status(200).json({ endpoint: result });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * PUT /v1/endpoints/:uuid
 * Full replace — update all fields including name, protocol, connection, data_points.
 */
router.put('/v1/endpoints/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const result = await actions.replaceEndpoint(req.params.uuid, req.body);
		return res.status(200).json({ endpoint: result });
	} catch (error: any) {
		if (error?.statusCode === 400) return res.status(400).json({ error: error.message });
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		if (error?.statusCode === 409) return res.status(409).json({ error: error.message });
		next(error);
	}
});

/**
 * DELETE /v1/endpoints/:uuid
 * Remove an endpoint from the agent configuration by UUID
 */
router.delete('/v1/endpoints/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		await actions.removeEndpoint(req.params.uuid);
		return res.status(200).json({ message: 'Endpoint removed' });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * DELETE /v1/endpoints
 * Remove all endpoints from the agent configuration
 */
router.delete('/v1/endpoints', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const result = await actions.removeAllEndpoints();
		return res.status(200).json({ message: `Removed ${result.removed} endpoint(s)`, removed: result.removed });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/devices
 * Get all physical/logical protocol devices
 * Supports filtering by protocol via query parameter: ?protocol=modbus
 */
router.get('/v1/devices', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const devices = await actions.getDevices(req.query.protocol as string | undefined);
		return res.status(200).json({ devices });
	} catch (error) {
		next(error);
	}
});

/**
 * PATCH /v1/devices/:uuid
 * Update a device — enable/disable, set metadata, set assetPath
 */
router.patch('/v1/devices/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { enabled, metadata, assetPath } = req.body as {
			enabled?: boolean;
			metadata?: Record<string, any>;
			assetPath?: string | null;
		};

		let device = null;

		if (typeof enabled === 'boolean') {
			device = await actions.setDeviceEnabled(req.params.uuid, enabled);
		}

		if (metadata !== undefined || assetPath !== undefined) {
			device = await actions.updateDevice(req.params.uuid, { metadata, assetPath });
		}

		if (!device) {
			device = await actions.getDevice(req.params.uuid);
		}

		if (!device) return res.status(404).json({ error: 'Device not found' });
		return res.status(200).json({ device });
	} catch (error) {
		next(error);
	}
});

/**
 * DELETE /v1/devices/:uuid
 * Remove a cached device row
 */
router.delete('/v1/devices/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		await actions.deleteDevice(req.params.uuid);
		return res.status(204).send();
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/publish/destinations
 * List configured upstream publish destinations
 */
router.get('/v1/publish/destinations', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const includeDisabled = req.query.includeDisabled !== 'false';
		const publishers = await actions.listPublishDestinations(includeDisabled);
		return res.status(200).json({ publishers });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/publish/destinations/test
 * Test connectivity for a destination config without saving it
 */
router.post('/v1/publish/destinations/test', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { type, config_json: cfg } = req.body as { type?: string; config_json?: Record<string, unknown> };
		if (!type) return res.status(400).json({ ok: false, error: 'type is required' });

		if (type === 'influxdb') {
			const url = typeof cfg?.url === 'string' ? cfg.url.trim() : '';
			const token = typeof cfg?.token === 'string' ? cfg.token.trim() : '';
			const org = typeof cfg?.org === 'string' ? cfg.org.trim() : '';
			const bucket = typeof cfg?.bucket === 'string' ? cfg.bucket.trim() : '';

			if (!url) return res.status(200).json({ ok: false, error: 'URL is required' });
			if (!token) return res.status(200).json({ ok: false, error: 'Token is required' });
			if (!org) return res.status(200).json({ ok: false, error: 'Org is required' });
			if (!bucket) return res.status(200).json({ ok: false, error: 'Bucket is required' });

			const controller = new AbortController();
			const timeout = setTimeout(() => controller.abort(), 8000);
			try {
				// Write a single test point — directly validates token + org + bucket write access
				const testLine = `_connection_test value=1 ${Date.now()}`;
				const r = await fetch(
					`${url}/api/v2/write?org=${encodeURIComponent(org)}&bucket=${encodeURIComponent(bucket)}&precision=ms`,
					{
						method: 'POST',
						headers: { Authorization: `Token ${token}`, 'Content-Type': 'text/plain; charset=utf-8' },
						body: testLine,
						signal: controller.signal,
					}
				);
				clearTimeout(timeout);
				if (r.status === 204) return res.status(200).json({ ok: true, message: `Connected — ${org}/${bucket}` });
				if (r.status === 401) return res.status(200).json({ ok: false, error: 'Invalid or missing token' });
				if (r.status === 403) return res.status(200).json({ ok: false, error: 'Token lacks write permission for this bucket' });
				if (r.status === 404) return res.status(200).json({ ok: false, error: `Org "${org}" or bucket "${bucket}" not found` });
				const body = await r.text().catch(() => '');
				return res.status(200).json({ ok: false, error: `HTTP ${r.status}${body ? ': ' + body.slice(0, 120) : ''}` });
			} catch (err: any) {
				clearTimeout(timeout);
				const msg = err?.name === 'AbortError' ? 'Connection timed out' : (err?.message ?? 'Connection failed');
				return res.status(200).json({ ok: false, error: msg });
			}
		}

		if (type === 'timescaledb') {
			const host = typeof cfg?.host === 'string' ? cfg.host.trim() : '';
			const database = typeof cfg?.database === 'string' ? cfg.database.trim() : '';
			const user = typeof cfg?.user === 'string' ? cfg.user.trim() : '';

			if (!host) return res.status(200).json({ ok: false, error: 'Host is required' });
			if (!database) return res.status(200).json({ ok: false, error: 'Database is required' });
			if (!user) return res.status(200).json({ ok: false, error: 'User is required' });

			const { Pool } = await import('pg');
			const pool = new Pool({
				host,
				port: typeof cfg?.port === 'number' ? cfg.port : 5432,
				database,
				user,
				password: typeof cfg?.password === 'string' ? cfg.password : undefined,
				ssl: cfg?.ssl === true ? { rejectUnauthorized: cfg?.rejectUnauthorized !== false } : false,
				connectionTimeoutMillis: 8000,
				max: 1,
			});
			try {
				await pool.query('SELECT 1');
				return res.status(200).json({ ok: true, message: `Connected — ${host}/${database}` });
			} catch (err: any) {
				return res.status(200).json({ ok: false, error: err?.message ?? 'Connection failed' });
			} finally {
				await pool.end().catch(() => undefined);
			}
		}

		if (type === 'mqtt') {
			const { createConnection } = await import('net');
			let brokerUrl = typeof cfg?.brokerUrl === 'string' ? cfg.brokerUrl.trim() : '';
			if (!brokerUrl && typeof cfg?.host === 'string' && cfg.host) {
				const port = typeof cfg.port === 'number' ? cfg.port : 1883;
				brokerUrl = `mqtt://${cfg.host}:${port}`;
			}
			if (!brokerUrl) return res.status(200).json({ ok: false, error: 'Host is required' });
			try {
				const u = new URL(brokerUrl);
				const host = u.hostname;
				const port = Number(u.port) || (u.protocol === 'mqtts:' ? 8883 : 1883);
				await new Promise<void>((resolve, reject) => {
					const sock = createConnection({ host, port, timeout: 5000 }, () => { sock.destroy(); resolve(); });
					sock.on('error', reject);
					sock.on('timeout', () => { sock.destroy(); reject(new Error('TCP connection timed out')); });
				});
				return res.status(200).json({ ok: true, message: `TCP reachable at ${host}:${port}` });
			} catch (err: any) {
				return res.status(200).json({ ok: false, error: err?.message ?? 'Connection failed' });
			}
		}

		if (type === 'socket') {
			const { createConnection } = await import('net');
			const socketPath = typeof cfg?.socketPath === 'string' ? cfg.socketPath.trim() : '';
			if (!socketPath) return res.status(200).json({ ok: false, error: 'Socket path is required' });
			try {
				await new Promise<void>((resolve, reject) => {
					const sock = createConnection({ path: socketPath }, () => { sock.destroy(); resolve(); });
					sock.on('error', reject);
					const timer = setTimeout(() => { sock.destroy(); reject(new Error('Connection timed out')); }, 5000);
					sock.on('connect', () => clearTimeout(timer));
					sock.on('close', () => clearTimeout(timer));
				});
				return res.status(200).json({ ok: true, message: `Socket connected at ${socketPath}` });
			} catch (err: any) {
				const msg = err?.code === 'ENOENT' ? 'Socket not found — container may not be listening yet' : (err?.message ?? 'Connection failed');
				return res.status(200).json({ ok: false, error: msg });
			}
		}

		if (type === 'databricks') {
			try {
				const { DatabricksPublishPlugin } = await import('../publish/plugins/databricks.js');
				const result = await DatabricksPublishPlugin.testConnection(cfg);
				return res.status(200).json(result);
			} catch (err: any) {
				return res.status(200).json({ ok: false, error: err?.message ?? 'Connection test failed' });
			}
		}

		return res.status(200).json({ ok: false, error: `Connection test not supported for type "${type}"` });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/publish/destinations
 * Create an upstream publish destination
 */
router.post('/v1/publish/destinations', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const publisher = await actions.createPublisher(req.body);
		return res.status(201).json({ publisher });
	} catch (error) {
		next(error);
	}
});

/**
 * PATCH /v1/publish/destinations/:id
 * Update an upstream publish destination
 */
router.patch('/v1/publish/destinations/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isFinite(id)) {
			return res.status(400).json({ error: 'Invalid destination id' });
		}

		const publisher = await actions.updatePublisher(id, req.body);
		return res.status(200).json({ publisher });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * DELETE /v1/publish/destinations/:id
 * Delete an upstream publish destination
 */
router.delete('/v1/publish/destinations/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isFinite(id)) {
			return res.status(400).json({ error: 'Invalid destination id' });
		}

		await actions.deletePublisher(id);
		return res.status(200).json({ deleted: true });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * GET /v1/publish/subscriptions
 * List publish subscriptions (optional query: publish_destination_id)
 */
router.get('/v1/publish/subscriptions', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const includeDisabled = req.query.includeDisabled !== 'false';
		const publishDestinationId = req.query.publish_destination_id ? Number(req.query.publish_destination_id) : undefined;
		if (publishDestinationId !== undefined && !Number.isFinite(publishDestinationId)) {
			return res.status(400).json({ error: 'Invalid publish_destination_id' });
		}

		const subscriptions = await actions.listPublishSubscriptions(publishDestinationId, includeDisabled);
		return res.status(200).json({ subscriptions });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/publish/subscriptions
 * Create a publish subscription
 */
router.post('/v1/publish/subscriptions', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const subscription = await actions.createPublishSubscription(req.body);
		return res.status(201).json({ subscription });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * PATCH /v1/publish/subscriptions/:id
 * Update a publish subscription
 */
router.patch('/v1/publish/subscriptions/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isFinite(id)) {
			return res.status(400).json({ error: 'Invalid subscription id' });
		}

		const subscription = await actions.updatePublishSubscription(id, req.body);
		return res.status(200).json({ subscription });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * DELETE /v1/publish/subscriptions/:id
 * Delete a publish subscription
 */
router.delete('/v1/publish/subscriptions/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isFinite(id)) {
			return res.status(400).json({ error: 'Invalid subscription id' });
		}

		await actions.deletePublishSubscription(id);
		return res.status(200).json({ deleted: true });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * GET /v1/update/check
 * Check for available agent updates by fetching the remote manifest.
 * Query: ?force=true to bypass 5-minute cache.
 */
router.get('/v1/update/check', requireRole('admin'), async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const force = _req.query.force === 'true';
		const result = await actions.checkForUpdate(force);
		return res.json(result);
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/update
 * Trigger an OTA agent self-update.
 * Body: { version: string, force?: boolean }
 * - version: target version string or "latest"
 * - force: skip same-version guard (default false)
 */
router.post('/v1/update', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { version, force } = req.body as { version?: string; force?: boolean };

		if (!version || typeof version !== 'string' || version.trim() === '') {
			return res.status(400).json({ error: 'version is required (string)' });
		}

		await actions.triggerUpdate(version.trim(), force === true);
		return res.status(202).json({ status: 'update_triggered', version: version.trim() });
	} catch (error: any) {
		if (error?.message === 'Agent updater not available') {
			return res.status(503).json({ error: 'Agent updater not available' });
		}
		next(error);
	}
});

/**
 * GET /v1/discovery-rules
 * List all discovery rules
 */
router.get('/v1/discovery-rules', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const rules = await actions.listDiscoveryRules();
		return res.status(200).json({ rules });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/discovery-rules
 * Create a discovery rule
 */
router.post('/v1/discovery-rules', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const rule = await actions.createDiscoveryRule(req.body);
		return res.status(201).json({ rule });
	} catch (error) {
		next(error);
	}
});

/**
 * PATCH /v1/discovery-rules/:uuid
 * Update a discovery rule
 */
router.patch('/v1/discovery-rules/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const rule = await actions.updateDiscoveryRule(req.params.uuid, req.body);
		return res.status(200).json({ rule });
	} catch (error) {
		next(error);
	}
});

/**
 * DELETE /v1/discovery-rules/:uuid
 * Delete a discovery rule
 */
router.delete('/v1/discovery-rules/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		await actions.deleteDiscoveryRule(req.params.uuid);
		return res.status(204).send();
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/discovery-rules/:uuid/run
 * Trigger a discovery rule immediately
 */
router.post('/v1/discovery-rules/:uuid/run', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const prune = req.body?.prune === true || req.body?.prune === 'true';
		const pruneDryRun = req.body?.pruneDryRun === true || req.body?.pruneDryRun === 'true';
		const forceFullBrowse = req.body?.forceFullBrowse === true || req.body?.forceFullBrowse === 'true';
		const result = await actions.runDiscoveryRule(req.params.uuid, {
			...(prune ? { prune, pruneDryRun } : {}),
			...(forceFullBrowse ? { forceFullBrowse } : {}),
		});
		return res.status(200).json(result);
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		if (error?.statusCode === 409) return res.status(409).json({ error: error.message });
		next(error);
	}
});

/**
 * POST /v1/discovery-rules/:uuid/pause
 * Pause a running discovery rule
 */
router.post('/v1/discovery-rules/:uuid/pause', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const rule = await actions.pauseDiscoveryRule(req.params.uuid);
		return res.status(200).json({ rule });
	} catch (error: any) {
		if (error?.statusCode === 409) return res.status(409).json({ error: error.message });
		next(error);
	}
});

/**
 * GET /v1/discovery-rules/:uuid/runs
 * Run history for a specific rule
 */
router.get('/v1/discovery-rules/:uuid/runs', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;
		const runs = await actions.listDiscoveryRuns(req.params.uuid, limit);
		return res.status(200).json({ runs });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/discovery-runs
 * Recent runs across all rules
 */
router.get('/v1/discovery-runs', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
		const runs = await actions.listRecentDiscoveryRuns(limit);
		return res.status(200).json({ runs });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/discovery-blocklist
 * List all blocked discovery fingerprints
 */
router.get('/v1/discovery-blocklist', requireRole('operator'), async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const { DiscoveryBlocklistModel } = await import('../db/models/discovery-blocklist.model.js');
		return res.status(200).json({ blocked: DiscoveryBlocklistModel.getAll() });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/discovery-blocklist
 * Block a device fingerprint from being added by discovery
 */
router.post('/v1/discovery-blocklist', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { fingerprint, protocol, name } = req.body ?? {};
		if (!fingerprint || !protocol || !name) {
			return res.status(400).json({ error: 'fingerprint, protocol and name are required' });
		}
		const { DiscoveryBlocklistModel } = await import('../db/models/discovery-blocklist.model.js');
		const blocked = DiscoveryBlocklistModel.add({ fingerprint, protocol, name });
		return res.status(201).json({ blocked });
	} catch (error) {
		next(error);
	}
});

/**
 * DELETE /v1/discovery-blocklist/:fingerprint
 * Unblock a device fingerprint
 */
router.delete('/v1/discovery-blocklist/:fingerprint', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { DiscoveryBlocklistModel } = await import('../db/models/discovery-blocklist.model.js');
		const removed = DiscoveryBlocklistModel.remove(req.params.fingerprint);
		if (!removed) return res.status(404).json({ error: 'Fingerprint not found in blocklist' });
		return res.status(204).send();
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/assets
 * List all assets (with their metric bindings)
 */
router.post('/v1/assets/identify/preview', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const parsed = assetPreviewRequestSchema.safeParse(req.body);
		if (!parsed.success) return res.status(400).json({ error: 'Invalid asset preview request' });
		return res.status(200).json(await previewAssets(parsed.data));
	} catch (error) {
		if (error instanceof Error && 'statusCode' in error &&
			(error.statusCode === 400 || error.statusCode === 404 || error.statusCode === 409)) {
			return res.status(error.statusCode).json({ error: error.message });
		}
		next(error);
	}
});

router.post('/v1/assets/identify/confirm', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const parsed = assetConfirmRequestSchema.safeParse(req.body);
		if (!parsed.success) return res.status(400).json({ error: 'Invalid asset confirmation request' });
		const assets = await confirmAssets(parsed.data);
		actions.reloadAssetIdentityCache();
		return res.status(201).json({ assets });
	} catch (error) {
		if (error instanceof Error && 'statusCode' in error &&
			(error.statusCode === 400 || error.statusCode === 404 || error.statusCode === 409)) {
			return res.status(error.statusCode).json({ error: error.message });
		}
		next(error);
	}
});

router.get('/v1/assets', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const assets = await actions.listAssets();
		return res.status(200).json({ assets });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/assets/:uuid
 * Get a single asset with its metric bindings
 */
router.get('/v1/assets/:uuid', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const asset = await actions.getAsset(req.params.uuid);
		return res.status(200).json({ asset });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * POST /v1/assets
 * Create an asset
 */
router.post('/v1/assets', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const asset = await actions.createAsset(req.body);
		return res.status(201).json({ asset });
	} catch (error) {
		next(error);
	}
});

/**
 * PATCH /v1/assets/:uuid
 * Update an asset
 */
router.patch('/v1/assets/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const asset = await actions.updateAsset(req.params.uuid, req.body);
		return res.status(200).json({ asset });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * DELETE /v1/assets/:uuid
 * Delete an asset (its metric bindings cascade with it)
 */
router.delete('/v1/assets/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		await actions.deleteAsset(req.params.uuid);
		return res.status(204).send();
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * POST /v1/assets/:uuid/points
 * Bind points to an asset by their point catalog keys
 */
router.post('/v1/assets/:uuid/points', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { pointKeys } = req.body;
		if (!Array.isArray(pointKeys) || pointKeys.length === 0) {
			return res.status(400).json({ error: 'pointKeys array is required' });
		}
		if (pointKeys.length > 200) {
			return res.status(400).json({ error: 'Too many point keys (max 200)' });
		}
		const bindings = await actions.addAssetPointBindings(req.params.uuid, pointKeys);
		return res.status(201).json({ bindings });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

router.delete('/v1/assets/:uuid/points/:bindingId', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		await actions.removeAssetPointBinding(req.params.uuid, parseInt(req.params.bindingId, 10));
		res.json({ deleted: true });
	} catch (error) {
		next(error);
	}
});

// ── Equipment types ─────────────────────────────────────────────────────────

router.get('/v1/equipment-types', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const { EquipmentTypeModel } = await import('../db/models/equipment-type.model.js');
		return res.json({ equipmentTypes: EquipmentTypeModel.getAll() });
	} catch (error) {
		next(error);
	}
});

router.post('/v1/equipment-types', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { name, description } = req.body;
		if (!name || typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
			return res.status(400).json({ error: 'name is required (1-100 chars)' });
		}
		const { EquipmentTypeModel } = await import('../db/models/equipment-type.model.js');
		if (EquipmentTypeModel.getByName(name.trim())) {
			return res.status(409).json({ error: `Equipment type '${name.trim()}' already exists` });
		}
		const equipmentType = EquipmentTypeModel.create({ name, description });
		return res.status(201).json({ equipmentType });
	} catch (error) {
		next(error);
	}
});

router.patch('/v1/equipment-types/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid id' });
		const { EquipmentTypeModel } = await import('../db/models/equipment-type.model.js');
		if (req.body.name) {
			const existing = EquipmentTypeModel.getByName(req.body.name.trim());
			if (existing && existing.id !== id) {
				return res.status(409).json({ error: `Equipment type '${req.body.name.trim()}' already exists` });
			}
		}
		const updated = EquipmentTypeModel.update(id, req.body);
		if (!updated) return res.status(404).json({ error: 'Equipment type not found' });
		return res.json({ equipmentType: updated });
	} catch (error) {
		next(error);
	}
});

router.delete('/v1/equipment-types/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid id' });
		const { EquipmentTypeModel } = await import('../db/models/equipment-type.model.js');
		if (!EquipmentTypeModel.delete(id)) {
			return res.status(404).json({ error: 'Equipment type not found' });
		}
		return res.status(204).send();
	} catch (error) {
		next(error);
	}
});

// ── Asset templates ──────────────────────────────────────────────────────────

router.get('/v1/asset-templates', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const { AssetTemplateModel } = await import('../db/models/asset-template.model.js');
		return res.json({ templates: AssetTemplateModel.getAll() });
	} catch (error) {
		next(error);
	}
});

router.post('/v1/asset-templates', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { template_id, asset_type, signals, priority, enabled } = req.body;
		if (!template_id || typeof template_id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(template_id) || template_id.length > 50) {
			return res.status(400).json({ error: 'template_id must be a kebab-case slug (1-50 chars)' });
		}
		if (!asset_type || typeof asset_type !== 'string' || asset_type.length > 100) {
			return res.status(400).json({ error: 'asset_type is required (1-100 chars)' });
		}
		if (!signals?.required?.length || !Array.isArray(signals.required)) {
			return res.status(400).json({ error: 'signals.required must be a non-empty array' });
		}
		const { AssetTemplateModel } = await import('../db/models/asset-template.model.js');
		if (AssetTemplateModel.getByTemplateId(template_id)) {
			return res.status(409).json({ error: `Template '${template_id}' already exists` });
		}
		const template = AssetTemplateModel.create({ template_id, asset_type, signals, priority, enabled });
		return res.status(201).json({ template });
	} catch (error) {
		next(error);
	}
});

router.patch('/v1/asset-templates/:templateId', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { AssetTemplateModel } = await import('../db/models/asset-template.model.js');
		const updated = AssetTemplateModel.update(req.params.templateId, req.body);
		if (!updated) return res.status(404).json({ error: 'Template not found' });
		return res.json({ template: updated });
	} catch (error) {
		next(error);
	}
});

router.delete('/v1/asset-templates/:templateId', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { AssetTemplateModel } = await import('../db/models/asset-template.model.js');
		if (!AssetTemplateModel.delete(req.params.templateId)) {
			return res.status(404).json({ error: 'Template not found' });
		}
		return res.status(204).send();
	} catch (error) {
		next(error);
	}
});

/**
 * Preventive maintenance / energy recommendations.
 */

router.get('/v1/maintenance/rules', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const rules = await actions.listMaintenanceRules();
		return res.status(200).json({ rules });
	} catch (error) {
		next(error);
	}
});

router.post('/v1/maintenance/rules', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const rule = await actions.createMaintenanceRule(req.body);
		return res.status(201).json({ rule });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

router.patch('/v1/maintenance/rules/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const rule = await actions.updateMaintenanceRule(parseInt(req.params.id, 10), req.body);
		return res.status(200).json({ rule });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

router.delete('/v1/maintenance/rules/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		await actions.deleteMaintenanceRule(parseInt(req.params.id, 10));
		return res.status(204).send();
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

router.get('/v1/maintenance/recommendations', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const recommendations = await actions.listMaintenanceRecommendations();
		return res.status(200).json({ recommendations });
	} catch (error) {
		next(error);
	}
});

router.patch('/v1/maintenance/recommendations/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const recommendation = await actions.updateMaintenanceRecommendationStatus(parseInt(req.params.id, 10), req.body?.status);
		return res.status(200).json({ recommendation });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

router.get('/v1/energy/rules', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const rules = await actions.listEnergyRules();
		return res.status(200).json({ rules });
	} catch (error) {
		next(error);
	}
});

router.post('/v1/energy/rules', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const rule = await actions.createEnergyRule(req.body);
		return res.status(201).json({ rule });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

router.patch('/v1/energy/rules/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const rule = await actions.updateEnergyRule(parseInt(req.params.id, 10), req.body);
		return res.status(200).json({ rule });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

router.delete('/v1/energy/rules/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		await actions.deleteEnergyRule(parseInt(req.params.id, 10));
		return res.status(204).send();
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

router.get('/v1/energy/recommendations', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const recommendations = await actions.listEnergyRecommendations();
		return res.status(200).json({ recommendations });
	} catch (error) {
		next(error);
	}
});

router.patch('/v1/energy/recommendations/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const recommendation = await actions.updateEnergyRecommendationStatus(parseInt(req.params.id, 10), req.body?.status);
		return res.status(200).json({ recommendation });
	} catch (error: any) {
		if (error?.statusCode === 404) return res.status(404).json({ error: error.message });
		next(error);
	}
});

/**
 * GET /v1/maintenance/publish-settings
 * PATCH /v1/maintenance/publish-settings
 * GET /v1/energy/publish-settings
 * PATCH /v1/energy/publish-settings
 * Alert routing config (mqtt/cloud toggles, destination, topic) — same shape
 * for both modules, own row each (see recommendation_publish_settings).
 */
router.get('/v1/maintenance/publish-settings', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const settings = await actions.getRecommendationPublishSettings('maintenance');
		return res.status(200).json({ settings });
	} catch (error) {
		next(error);
	}
});

router.patch('/v1/maintenance/publish-settings', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const settings = await actions.updateRecommendationPublishSettings('maintenance', req.body);
		return res.status(200).json({ settings });
	} catch (error) {
		next(error);
	}
});

router.get('/v1/energy/publish-settings', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const settings = await actions.getRecommendationPublishSettings('energy');
		return res.status(200).json({ settings });
	} catch (error) {
		next(error);
	}
});

router.patch('/v1/energy/publish-settings', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const settings = await actions.updateRecommendationPublishSettings('energy', req.body);
		return res.status(200).json({ settings });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/protocol-outputs
 * Return all protocol output configs (one per protocol: modbus, opcua, bacnet…).
 */
router.get('/v1/protocol-outputs', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const { EndpointOutputModel } = await import('../db/models/endpoint-outputs.model.js');
		const outputs = await EndpointOutputModel.getAll();
		res.json({ outputs });
	} catch (err) {
		next(err);
	}
});

/**
 * PATCH /v1/protocol-outputs/:protocol/drift
 * Update schema drift options for a single protocol pipe.
 */
router.patch('/v1/protocol-outputs/:protocol/drift', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { protocol } = req.params;
		const { EndpointOutputModel } = await import('../db/models/endpoint-outputs.model.js');
		const existing = await EndpointOutputModel.getOutput(protocol);
		if (!existing) {
			res.status(404).json({ error: `Protocol output not found: ${protocol}` });
			return;
		}
		const body = req.body ?? {};
		const drift_options = body.drift_options === null ? null : {
			...existing.drift_options,
			...body.drift_options,
		};
		const updated = await EndpointOutputModel.setOutput({ ...existing, drift_options });
		actions.reconfigureSchemaDrift(protocol, drift_options ?? undefined);
		res.json({ output: updated });
	} catch (err) {
		next(err);
	}
});

/**
 * PATCH /v1/protocol-outputs/drift
 * Apply the same schema drift options to every configured protocol pipe.
 * Drift tuning (warmup length, missing-field tolerance, cooldown, presence
 * ratio) isn't actually protocol-specific — it's stored per-row on
 * endpoint_outputs alongside genuinely protocol-specific fields (socket_path,
 * buffer_capacity) as a storage convenience, not because bacnet/modbus/opcua
 * need different values. This is the one control surface operators use;
 * the per-protocol PATCH above still exists for scripting/edge cases.
 */
router.patch('/v1/protocol-outputs/drift', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { EndpointOutputModel } = await import('../db/models/endpoint-outputs.model.js');
		const body = req.body ?? {};
		const drift_options = body.drift_options === null ? null : body.drift_options;

		const outputs = await EndpointOutputModel.getAll();
		const updated = [];
		for (const existing of outputs) {
			const merged = drift_options === null ? null : {
				...existing.drift_options,
				...drift_options,
			};
			updated.push(await EndpointOutputModel.setOutput({ ...existing, drift_options: merged }));
			actions.reconfigureSchemaDrift(existing.protocol, merged ?? undefined);
		}

		res.json({ outputs: updated });
	} catch (err) {
		next(err);
	}
});

/**
 * PATCH /v1/protocol-outputs/:protocol
 * Update core fields (socket_path, buffer_capacity) for a protocol pipe.
 */
router.patch('/v1/protocol-outputs/:protocol', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { protocol } = req.params;
		const { EndpointOutputModel } = await import('../db/models/endpoint-outputs.model.js');
		const existing = await EndpointOutputModel.getOutput(protocol);
		if (!existing) {
			res.status(404).json({ error: `Protocol output not found: ${protocol}` });
			return;
		}
		const body = req.body ?? {};
		const updates: Partial<typeof existing> = {};
		if (body.socket_path !== undefined) updates.socket_path = String(body.socket_path);
		if (body.buffer_capacity !== undefined) {
			const cap = Number(body.buffer_capacity);
			if (!Number.isFinite(cap) || cap < 1024) {
				res.status(400).json({ error: 'buffer_capacity must be at least 1024 bytes' });
				return;
			}
			updates.buffer_capacity = cap;
		}
		if (body.data_format !== undefined) updates.data_format = String(body.data_format);
		if (body.delimiter !== undefined) updates.delimiter = String(body.delimiter);
		const updated = await EndpointOutputModel.setOutput({ ...existing, ...updates });
		res.json({ output: updated });
	} catch (err) {
		next(err);
	}
});

/**
 * POST /v1/protocol-outputs
 * Register a new protocol output pipe.
 */
router.post('/v1/protocol-outputs', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { EndpointOutputModel } = await import('../db/models/endpoint-outputs.model.js');
		const body = req.body ?? {};
		if (!body.protocol || !body.socket_path) {
			res.status(400).json({ error: 'protocol and socket_path are required' });
			return;
		}
		const existing = await EndpointOutputModel.getOutput(body.protocol);
		if (existing) {
			res.status(409).json({ error: `Protocol output already exists: ${body.protocol}` });
			return;
		}
		const _isWindows = process.platform === 'win32';
		const output = await EndpointOutputModel.setOutput({
			protocol: body.protocol,
			socket_path: String(body.socket_path),
			data_format: body.data_format || 'json',
			delimiter: body.delimiter || '\n',
			include_timestamp: body.include_timestamp ?? true,
			include_device_name: body.include_device_name ?? true,
			buffer_capacity: Number(body.buffer_capacity) || (1024 * 1024),
		});
		res.status(201).json({ output });
	} catch (err) {
		next(err);
	}
});

/**
 * DELETE /v1/protocol-outputs/:protocol
 * Remove a protocol output pipe.
 */
router.delete('/v1/protocol-outputs/:protocol', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { protocol } = req.params;
		const { EndpointOutputModel } = await import('../db/models/endpoint-outputs.model.js');
		const deleted = await EndpointOutputModel.delete(protocol);
		if (!deleted) {
			res.status(404).json({ error: `Protocol output not found: ${protocol}` });
			return;
		}
		res.json({ deleted: protocol });
	} catch (err) {
		next(err);
	}
});

/**
 * GET /v1/schema-drift/baselines
 * Returns one row per field per endpoint — established baseline fields plus
 * fields still accumulating toward promotion — for the admin UI's Schema Drift grid.
 * Query: ?q=<search text across protocol/field>
 */
router.get('/v1/schema-drift/baselines', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { SchemaDriftModel } = await import('../db/models/schema-drift.model.js');
		const { cleanProtocolPipeName } = await import('../db/models/drift-labels.js');
		const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : undefined;

		const rows: Array<{
			protocol: string;
			field: string;
			status: 'baseline' | 'pending';
			dominantType?: string;
			missingStreak?: number;
			stableBatches?: number;
			elapsedMs?: number;
			updatedAt: string;
		}> = [];

		for (const state of SchemaDriftModel.getAllBaselines()) {
			const protocol = cleanProtocolPipeName(state.endpointName);

			for (const field of state.baselineFields ?? []) {
				const freq = state.baselineTypeFreq?.[field];
				const dominantType = freq
					? Object.entries(freq.counts).sort((a, b) => b[1] - a[1])[0]?.[0]
					: undefined;

				rows.push({
					protocol,
					field,
					status: 'baseline',
					dominantType,
					missingStreak: state.missingStreakByField?.[field] ?? 0,
					updatedAt: state.updatedAt ?? '',
				});
			}

			for (const [field, stableBatches] of Object.entries(state.newFieldCounts ?? {})) {
				const firstSeen = state.newFieldFirstSeen?.[field];
				const elapsedMs = firstSeen != null ? Date.now() - firstSeen : undefined;

				rows.push({
					protocol,
					field,
					status: 'pending',
					stableBatches,
					elapsedMs,
					updatedAt: state.updatedAt ?? '',
				});
			}
		}

		const filtered = q
			? rows.filter((r) => `${r.protocol} ${r.field}`.toLowerCase().includes(q))
			: rows;

		res.json({ baselines: filtered, total: filtered.length });
	} catch (err) {
		next(err);
	}
});

/**
 * DELETE /v1/schema-drift/baselines
 * Clear all persisted schema-drift baselines from SQLite and reset every
 * endpoint's in-memory drift state — same pattern as DELETE /v1/anomaly/baselines.
 */
router.delete('/v1/schema-drift/baselines', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const deleted = await actions.clearSchemaDriftBaselines();
		return res.status(200).json({ deleted });
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/schema-drift/config
 * Return the effective schema drift configuration and its sensitivity classification.
 */
router.get('/v1/schema-drift/config', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { EndpointOutputModel } = await import('../db/models/endpoint-outputs.model.js');
		const { classifySensitivity } = await import('../publish/core/drift-presets.js');
		const outputs = await EndpointOutputModel.getAll();
		const withDrift = outputs.find((o: any) => o.drift_options);
		const config = withDrift?.drift_options ?? {};
		res.json({ config, sensitivity: classifySensitivity(config) });
	} catch (err) {
		next(err);
	}
});

/**
 * PATCH /v1/schema-drift/config
 * Update schema drift configuration fields. Flat body — { warmupBatches: 30 },
 * not wrapped in drift_options. Rejects unknown keys. Merges onto existing,
 * applies to all protocol pipes, live-reloads.
 */
router.patch('/v1/schema-drift/config', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { DriftOptionsSchema } = await import('../publish/core/types.js');
		const { EndpointOutputModel } = await import('../db/models/endpoint-outputs.model.js');
		const { classifySensitivity } = await import('../publish/core/drift-presets.js');

		const inner = DriftOptionsSchema.unwrap();
		const parsed = inner.strict().partial().parse(req.body);
		if (Object.keys(parsed).length === 0) {
			res.status(400).json({ error: 'No valid drift options provided' });
			return;
		}

		const outputs = await EndpointOutputModel.getAll();
		let merged: any = {};
		for (const existing of outputs) {
			merged = { ...existing.drift_options, ...parsed };
			await EndpointOutputModel.setOutput({ ...existing, drift_options: merged });
			actions.reconfigureSchemaDrift(existing.protocol, merged);
		}

		res.json({ config: merged, sensitivity: classifySensitivity(merged) });
	} catch (err: any) {
		if (err?.name === 'ZodError') {
			res.status(400).json({ error: 'Validation failed', details: err.issues });
			return;
		}
		next(err);
	}
});

/**
 * POST /v1/schema-drift/config/reset-advanced
 * Reset only the 11 advanced tuning fields to their defaults. Does not touch
 * sensitivity preset fields, enabled, alertCooldownMs, or alertOnDriftTypes.
 */
router.post('/v1/schema-drift/config/reset-advanced', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { EndpointOutputModel } = await import('../db/models/endpoint-outputs.model.js');
		const { ADVANCED_DRIFT_DEFAULTS, classifySensitivity } = await import('../publish/core/drift-presets.js');

		const outputs = await EndpointOutputModel.getAll();
		let merged: any = {};
		for (const existing of outputs) {
			merged = { ...existing.drift_options, ...ADVANCED_DRIFT_DEFAULTS };
			await EndpointOutputModel.setOutput({ ...existing, drift_options: merged });
			actions.reconfigureSchemaDrift(existing.protocol, merged);
		}

		res.json({ config: merged, sensitivity: classifySensitivity(merged) });
	} catch (err) {
		next(err);
	}
});

// ── Schema Drift Rules CRUD ──────────────────────────────────────

router.get('/v1/schema-drift/rules', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const { SchemaDriftRuleModel } = await import('../db/models/schema-drift-rule.model.js');
		res.json({ rules: SchemaDriftRuleModel.getAll() });
	} catch (err) { next(err); }
});

router.post('/v1/schema-drift/rules', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { DriftRuleConfigSchema } = await import('../publish/core/types.js');
		const parsed = DriftRuleConfigSchema.parse(req.body);
		const { SchemaDriftRuleModel } = await import('../db/models/schema-drift-rule.model.js');
		const rule = SchemaDriftRuleModel.create(parsed);
		actions.reloadDriftRules();
		res.status(201).json({ rule });
	} catch (err: any) {
		if (err?.name === 'ZodError') {
			res.status(400).json({ error: 'Validation failed', details: err.issues });
			return;
		}
		next(err);
	}
});

router.patch('/v1/schema-drift/rules/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { SchemaDriftRuleModel } = await import('../db/models/schema-drift-rule.model.js');
		const rule = SchemaDriftRuleModel.update(req.params.uuid, req.body);
		if (!rule) { res.status(404).json({ error: 'Rule not found' }); return; }
		actions.reloadDriftRules();
		res.json({ rule });
	} catch (err) { next(err); }
});

router.delete('/v1/schema-drift/rules/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { SchemaDriftRuleModel } = await import('../db/models/schema-drift-rule.model.js');
		const deleted = SchemaDriftRuleModel.delete(req.params.uuid);
		if (!deleted) { res.status(404).json({ error: 'Rule not found' }); return; }
		actions.reloadDriftRules();
		res.status(204).end();
	} catch (err) { next(err); }
});

// ── Schema Drift Rule Templates CRUD ─────────────────────────────

router.get('/v1/schema-drift/templates', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const { SchemaDriftRuleTemplateModel } = await import('../db/models/schema-drift-rule-template.model.js');
		res.json({ templates: SchemaDriftRuleTemplateModel.getAll() });
	} catch (err) { next(err); }
});

router.post('/v1/schema-drift/templates', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { SchemaDriftRuleTemplateModel } = await import('../db/models/schema-drift-rule-template.model.js');
		const template = SchemaDriftRuleTemplateModel.create(req.body);
		res.status(201).json({ template });
	} catch (err) { next(err); }
});

router.patch('/v1/schema-drift/templates/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { SchemaDriftRuleTemplateModel } = await import('../db/models/schema-drift-rule-template.model.js');
		const template = SchemaDriftRuleTemplateModel.update(req.params.uuid, req.body);
		if (!template) { res.status(404).json({ error: 'Template not found' }); return; }
		res.json({ template });
	} catch (err) { next(err); }
});

router.delete('/v1/schema-drift/templates/:uuid', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { SchemaDriftRuleTemplateModel } = await import('../db/models/schema-drift-rule-template.model.js');
		const deleted = SchemaDriftRuleTemplateModel.delete(req.params.uuid);
		if (!deleted) { res.status(404).json({ error: 'Template not found' }); return; }
		res.status(204).end();
	} catch (err) { next(err); }
});

/**
 * GET /v1/settings
 * Return the user-editable agent settings (logging, features, intervals, runtime,
 * anomalyDetection) plus read-only agent identity (uuid, name, version).
 */
router.get('/v1/settings', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const settings = await actions.getSettings();
		return res.status(200).json({ settings });
	} catch (error) {
		next(error);
	}
});

/**
 * PATCH /v1/settings
 * Merge a partial settings object into the target config and trigger reconciliation.
 * Only recognised top-level keys (logging, features, intervals, runtime,
 * anomalyDetection) are applied; everything else is silently ignored.
 */
router.patch('/v1/settings', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		if (!req.body || typeof req.body !== 'object') {
			return res.status(400).json({ error: 'Request body must be a JSON object' });
		}
		await actions.updateSettings(req.body);
		const settings = await actions.getSettings();
		return res.status(200).json({ settings });
	} catch (error) {
		next(error);
	}
});

router.patch('/v1/settings/target-sync', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { enabled } = req.body ?? {};
		if (typeof enabled !== 'boolean') {
			return res.status(400).json({ error: '"enabled" (boolean) is required' });
		}
		await actions.setTargetSyncEnabled(enabled);
		const settings = await actions.getSettings();
		return res.status(200).json({ settings });
	} catch (error) {
		next(error);
	}
});

// ── Dashboard stats ───────────────────────────────────────────────────────────

router.get('/v1/dashboard/stats', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const [cpu, mem, storage, uptime, hostname, network] = await Promise.all([
			getCpuUsage(),
			getMemoryInfo(),
			getStorageInfo(),
			getUptime(),
			getHostname(),
			getNetworkBandwidth(),
		]);
		return res.status(200).json({
			cpu_usage: cpu,
			memory_percent: mem.percent,
			memory_used: mem.used,
			memory_total: mem.total,
			storage_percent: storage.percent,
			storage_used: storage.used,
			storage_total: storage.total,
			uptime,
			hostname,
			network,
		});
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/normalization-health
 * Counts of unit-normalization problems since the agent last started —
 * unresolved unit names and failed unit conversions (see
 * src/units/normalization-health-tracker.ts). In-memory only, resets on
 * restart; readings that hit either problem still process/publish normally,
 * this is purely a visibility surface for the admin Dashboard.
 */
router.get('/v1/normalization-health', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const { getNormalizationHealthTracker } = await import('../units/normalization-health-tracker.js');
		return res.status(200).json(getNormalizationHealthTracker().getSummary());
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/units/canonical
 * The catalog's canonical units, for the admin "Resolve unit" picker.
 */
router.get('/v1/units/canonical', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const { UnitDefinitionsModel } = await import('../db/models/index.js');
		const units = UnitDefinitionsModel.getAll().map(({ canonical_unit, quantity, symbol, description }) => ({
			canonical_unit,
			quantity,
			symbol,
			description,
		}));
		return res.status(200).json(units);
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/units/suggest?q=<rawUnit>&source_system=<protocol>&limit=<n>
 * Ranked canonical-unit suggestions for a raw/unknown unit string.
 * Read-only — never writes or modifies mappings.
 */
router.get('/v1/units/suggest', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const q = (req.query.q as string | undefined)?.trim();
		if (!q) return res.status(400).json({ error: 'Missing required query parameter: q' });
		const sourceSystem = (req.query.source_system as string | undefined) ?? undefined;
		const limit = req.query.limit ? Math.min(Math.max(1, parseInt(req.query.limit as string, 10) || 10), 50) : undefined;
		const { suggestCanonicalUnits } = await import('../units/suggest-canonical-units.js');
		return res.status(200).json(suggestCanonicalUnits(q, sourceSystem, limit));
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/units/custom-aliases
 * Admin-created unit mappings (src/db/models/custom-unit-aliases.model.ts) —
 * the "Resolve unit" dashboard action's output. Separate from the built-in,
 * read-only catalog at GET /v1/units/canonical. Powers the admin Settings
 * "Units" tab's Custom Unit Mappings list.
 */
router.get('/v1/units/custom-aliases', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const { CustomUnitAliasesModel } = await import('../db/models/index.js');
		return res.status(200).json(CustomUnitAliasesModel.getAll());
	} catch (error) {
		next(error);
	}
});

/**
 * GET /v1/units/conversions
 * Global unit conversion rules (Settings > Units tab).
 */
router.get('/v1/units/conversions', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const { UnitConversionRulesModel } = await import('../db/models/index.js');
		return res.status(200).json(UnitConversionRulesModel.getAll());
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/units/conversions
 * Create or update a global unit conversion rule.
 */
router.post('/v1/units/conversions', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { source_unit, target_unit, source_system } = req.body as {
			source_unit?: string;
			target_unit?: string;
			source_system?: string | null;
		};

		if (typeof source_unit !== 'string' || !source_unit.trim()) {
			return res.status(400).json({ error: 'source_unit is required' });
		}
		if (typeof target_unit !== 'string' || !target_unit.trim()) {
			return res.status(400).json({ error: 'target_unit is required' });
		}
		if (source_unit.trim() === target_unit.trim()) {
			return res.status(400).json({ error: 'source_unit and target_unit must be different' });
		}

		const { UnitDefinitionsModel, UnitConversionRulesModel } = await import('../db/models/index.js');
		const { getUnitCatalog } = await import('../units/catalog.js');

		const srcDef = UnitDefinitionsModel.getByCanonicalUnit(source_unit.trim());
		const tgtDef = UnitDefinitionsModel.getByCanonicalUnit(target_unit.trim());
		if (!srcDef) return res.status(400).json({ error: `Unknown canonical unit "${source_unit}"` });
		if (!tgtDef) return res.status(400).json({ error: `Unknown canonical unit "${target_unit}"` });
		if (srcDef.base_unit !== tgtDef.base_unit) {
			return res.status(400).json({ error: `Cannot convert "${source_unit}" (${srcDef.quantity}) to "${target_unit}" (${tgtDef.quantity}) — incompatible quantities` });
		}

		const record = UnitConversionRulesModel.upsert({
			source_unit: source_unit.trim(),
			target_unit: target_unit.trim(),
			source_system: source_system?.trim() || null,
		});

		getUnitCatalog().reload();
		return res.status(201).json(record);
	} catch (error) {
		next(error);
	}
});

/**
 * DELETE /v1/units/conversions/:id
 * Remove a global unit conversion rule.
 */
router.delete('/v1/units/conversions/:id', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const id = parseInt(req.params.id, 10);
		if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });

		const { UnitConversionRulesModel } = await import('../db/models/index.js');
		const { getUnitCatalog } = await import('../units/catalog.js');

		UnitConversionRulesModel.deleteById(id);
		getUnitCatalog().reload();
		return res.status(200).json({ ok: true });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/units/canonical
 * Create a custom canonical unit definition (passthrough — identity conversion).
 * Admins use this when the seed catalog doesn't cover a unit they need.
 * Custom units survive restarts (the seed only upserts its own known set).
 */
router.post('/v1/units/canonical', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { canonical_unit, quantity, symbol, description } = req.body as {
			canonical_unit?: string;
			quantity?: string;
			symbol?: string;
			description?: string;
		};

		if (typeof canonical_unit !== 'string' || !canonical_unit.trim()) {
			return res.status(400).json({ error: 'canonical_unit is required' });
		}

		const { UnitDefinitionsModel } = await import('../db/models/index.js');
		const { getUnitCatalog } = await import('../units/catalog.js');

		if (UnitDefinitionsModel.getByCanonicalUnit(canonical_unit)) {
			return res.status(409).json({ error: `"${canonical_unit}" already exists` });
		}

		const unit = UnitDefinitionsModel.upsert({
			canonical_unit: canonical_unit.trim(),
			quantity: quantity?.trim() || 'custom',
			symbol: symbol?.trim() || null,
			description: description?.trim() || null,
			base_unit: canonical_unit.trim(),
			multiplier: 1,
			offset: 0,
		});

		getUnitCatalog().reload();
		return res.status(201).json(unit);
	} catch (error) {
		next(error);
	}
});

/**
 * DELETE /v1/units/canonical/:name
 * Remove a custom canonical unit. Seed-defined units cannot be deleted.
 * Cascades: also removes any custom_unit_aliases referencing it.
 */
router.delete('/v1/units/canonical/:name', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { name } = req.params;

		const { UnitDefinitionsModel, CustomUnitAliasesModel } = await import('../db/models/index.js');
		const { UNIT_DEFINITIONS } = await import('../units/unit-catalog-seed.js');
		const { getUnitCatalog } = await import('../units/catalog.js');

		if (!UnitDefinitionsModel.getByCanonicalUnit(name)) {
			return res.status(404).json({ error: `"${name}" not found` });
		}

		if (UNIT_DEFINITIONS.some((d) => d.canonical_unit === name)) {
			return res.status(400).json({ error: `"${name}" is a built-in unit and cannot be deleted` });
		}

		CustomUnitAliasesModel.deleteByCanonicalUnit(name);
		UnitDefinitionsModel.deleteByCanonicalUnit(name);
		getUnitCatalog().reload();

		return res.status(200).json({ ok: true });
	} catch (error) {
		next(error);
	}
});

/**
 * POST /v1/normalization-health/resolve-unit
 * Maps a raw/unknown unit string to a canonical unit, so future readings
 * using it normalize automatically. If the canonical unit doesn't exist yet,
 * it is auto-created as a passthrough (identity conversion). Stored in
 * custom_unit_aliases — a separate, admin-owned table that the built-in
 * catalog's startup reseed never touches.
 */
router.post('/v1/normalization-health/resolve-unit', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { rawUnit, sourceSystem, canonicalUnit } = req.body as {
			rawUnit?: string;
			sourceSystem?: string | null;
			canonicalUnit?: string;
		};

		if (typeof rawUnit !== 'string' || !rawUnit.trim() || typeof canonicalUnit !== 'string' || !canonicalUnit.trim()) {
			return res.status(400).json({ error: 'rawUnit and canonicalUnit are required' });
		}

		const { UnitDefinitionsModel, CustomUnitAliasesModel } = await import('../db/models/index.js');
		const { getUnitCatalog } = await import('../units/catalog.js');
		const { getNormalizationHealthTracker } = await import('../units/normalization-health-tracker.js');
		const { normalizeSourceSystem } = await import('../units/source-system.js');

		if (!UnitDefinitionsModel.getByCanonicalUnit(canonicalUnit)) {
			UnitDefinitionsModel.upsert({
				canonical_unit: canonicalUnit,
				quantity: 'custom',
				symbol: null,
				description: null,
				base_unit: canonicalUnit,
				multiplier: 1,
				offset: 0,
			});
		}

		const normalizedSourceSystem = normalizeSourceSystem(sourceSystem);
		if (!normalizedSourceSystem && rawUnit.trim().length === 1) {
			return res.status(400).json({ error: 'A single-character alias must be scoped to a source system, not global' });
		}

		const catalog = getUnitCatalog();
		if (catalog.resolvesViaBuiltIn(rawUnit, normalizedSourceSystem)) {
			return res.status(409).json({ error: `"${rawUnit}" already resolves via the built-in catalog — it cannot be overridden` });
		}

		CustomUnitAliasesModel.upsert({ source_system: normalizedSourceSystem, alias: rawUnit, canonical_unit: canonicalUnit });
		catalog.reload();
		getNormalizationHealthTracker().clearUnknownUnit(rawUnit, normalizedSourceSystem);

		return res.status(200).json(getNormalizationHealthTracker().getSummary());
	} catch (error) {
		next(error);
	}
});

// ── Auth: login / logout / me ────────────────────────────────────────────────

const COOKIE_OPTS = 'HttpOnly; Path=/; SameSite=Strict; Max-Age=86400';

router.post('/v1/auth/login', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { username, password } = req.body ?? {};
		if (!username || !password) {
			return res.status(400).json({ error: 'username and password are required' });
		}
		const user = UserModel.getByUsername(username);
		if (!user?.is_active) {
			return res.status(401).json({ error: 'Invalid credentials' });
		}
		const hash = UserModel.getPasswordHash(username);
		if (!hash) return res.status(401).json({ error: 'Invalid credentials' });
		const ok = await bcrypt.compare(password, hash);
		if (!ok) return res.status(401).json({ error: 'Invalid credentials' });
		const token = AdminSessionModel.create(username);
		res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; ${COOKIE_OPTS}`);
		return res.status(200).json({ username, role: user.role, is_superuser: user.is_superuser, must_change_password: user.must_change_password });
	} catch (error) {
		next(error);
	}
});

router.post('/v1/auth/logout', (req: Request, res: Response) => {
	const token = parseCookie(req.headers.cookie, SESSION_COOKIE);
	if (token) AdminSessionModel.delete(token);
	res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0`);
	return res.status(200).json({ ok: true });
});

router.get('/v1/auth/me', (req: Request, res: Response) => {
	const token = parseCookie(req.headers.cookie, SESSION_COOKIE);
	if (!token) return res.status(401).json({ error: 'Not authenticated' });
	const session = AdminSessionModel.find(token);
	if (!session) return res.status(401).json({ error: 'Session expired' });
	const user = UserModel.getByUsername(session.username);
	if (!user) return res.status(401).json({ error: 'User not found' });
	return res.status(200).json({ username: user.username, role: user.role, is_superuser: user.is_superuser, must_change_password: user.must_change_password });
});

// ── Bootstrap: allow first user creation without authentication ──
// This endpoint is placed BEFORE the admin role guard so it's not protected.
// It only works when NO users exist, preventing unauthorized user creation.
router.post('/v1/admin/users/bootstrap', async (req: Request, res: Response, next: NextFunction) => {
	try {
		// Only allow if NO users exist
		if (UserModel.count() > 0) {
			return res.status(403).json({ error: 'Bootstrap endpoint only available when no users exist' });
		}

		const { username, password, role = 'admin' } = req.body ?? {};
		if (!username || typeof username !== 'string' || !username.trim()) {
			return res.status(400).json({ error: 'username is required' });
		}
		if (!password || typeof password !== 'string' || password.length < 6) {
			return res.status(400).json({ error: 'password must be at least 6 characters' });
		}
		if (!VALID_ROLES.includes(role)) {
			return res.status(400).json({ error: `role must be one of: ${VALID_ROLES.join(', ')}` });
		}

		const hash = await bcrypt.hash(password, 10);
		const user = UserModel.create(username.trim(), hash, role);
		return res.status(201).json({ user });
	} catch (error) {
		next(error);
	}
});

// ── Role guard for all /v1/admin/* routes EXCEPT bootstrap (user/session/MQTT-user/backup management) ──
// Apply a conditional middleware that skips authentication for the bootstrap endpoint
router.use('/v1/admin', (req, res, next) => {
	// Allow bootstrap endpoint to bypass auth check
	if (req.path === '/users/bootstrap' && req.method === 'POST') {
		return next();
	}
	// For all other /v1/admin routes, require admin role
	return requireRole('admin')(req, res, next);
});

// ── Administration: Users ────────────────────────────────────────────────────

router.get('/v1/admin/users', (_req: Request, res: Response, next: NextFunction) => {
	try {
		return res.status(200).json({ users: UserModel.getAll() });
	} catch (error) {
		next(error);
	}
});

const VALID_ROLES = ['viewer', 'operator', 'admin'] as const;

router.post('/v1/admin/users', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { username, password, role = 'operator' } = req.body ?? {};
		if (!username || typeof username !== 'string' || !username.trim()) {
			return res.status(400).json({ error: 'username is required' });
		}
		if (!password || typeof password !== 'string' || password.length < 6) {
			return res.status(400).json({ error: 'password must be at least 6 characters' });
		}
		if (!VALID_ROLES.includes(role)) {
			return res.status(400).json({ error: `role must be one of: ${VALID_ROLES.join(', ')}` });
		}
		if (UserModel.existsByUsername(username.trim())) {
			return res.status(409).json({ error: 'Username already exists' });
		}
		const hash = await bcrypt.hash(password, 10);
		const user = UserModel.create(username.trim(), hash, role);
		return res.status(201).json({ user });
	} catch (error) {
		next(error);
	}
});

router.patch('/v1/admin/users/:username', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { username } = req.params;
		if (!UserModel.existsByUsername(username)) {
			return res.status(404).json({ error: 'User not found' });
		}
		const { is_active, role, password } = req.body ?? {};
		const fields: { is_active?: boolean; role?: typeof VALID_ROLES[number]; password_hash?: string } = {};
		if (is_active !== undefined) fields.is_active = Boolean(is_active);
		if (role !== undefined) {
			if (!VALID_ROLES.includes(role)) {
				return res.status(400).json({ error: `role must be one of: ${VALID_ROLES.join(', ')}` });
			}
			fields.role = role;
		}
		if (password) {
			if (typeof password !== 'string' || password.length < 6) {
				return res.status(400).json({ error: 'password must be at least 6 characters' });
			}
			fields.password_hash = await bcrypt.hash(password, 10);
		}
		const user = UserModel.update(username, fields);
		return res.status(200).json({ user });
	} catch (error) {
		next(error);
	}
});

router.delete('/v1/admin/users/:username', (req: Request, res: Response, next: NextFunction) => {
	try {
		const { username } = req.params;
		if (!UserModel.existsByUsername(username)) {
			return res.status(404).json({ error: 'User not found' });
		}
		UserModel.delete(username);
		return res.status(200).json({ ok: true });
	} catch (error) {
		next(error);
	}
});

// ── Administration: Sessions ──────────────────────────────────────────────────

router.get('/v1/admin/sessions', (_req: Request, res: Response, next: NextFunction) => {
	try {
		const now = Date.now();
		const sessions = AdminSessionModel.getAll().map((s) => ({
			token: s.token.slice(0, 8) + '…',
			token_id: s.token,
			username: s.username,
			created_at: new Date(s.created_at).toISOString(),
			expires_at: new Date(s.expires_at).toISOString(),
			active: s.expires_at > now,
		}));
		return res.status(200).json({ sessions });
	} catch (error) {
		next(error);
	}
});

router.delete('/v1/admin/sessions/:token', (req: Request, res: Response, next: NextFunction) => {
	try {
		const deleted = AdminSessionModel.deleteByToken(req.params.token);
		if (!deleted) return res.status(404).json({ error: 'Session not found' });
		return res.status(200).json({ ok: true });
	} catch (error) {
		next(error);
	}
});

// ── MQTT Broker Monitor (/v1/mqtt/*) ──────────────────────────────────────────

import { BrokerMonitorService, BrokerMonitorRegistry } from '../mqtt/monitor.js';
import { MqttBrokerModel } from '../db/models/mqtt-broker.model.js';

// ── MQTT Users (/v1/mqtt/users) ───────────────────────────────────────────────
// Users are stored in the mqtt_users SQLite table so they survive builds and
// cloud-state syncs. The auth reconciler picks them up on every reconcile cycle.

import { generateMosquittoHash } from '../mqtt/auth.js';
import { MqttUserModel } from '../db/models/mqtt-user.model.js';

router.get('/v1/mqtt/users', (_req: Request, res: Response, next: NextFunction) => {
	try {
		const bootstrapUsername = process.env.MQTT_USERNAME ?? 'admin';
		const localUsers = MqttUserModel.getAll();
		const users = [
			{ username: bootstrapUsername, topic: '#', access: 'readwrite', superuser: true },
			...localUsers
				.filter(u => u.username !== bootstrapUsername)
				.map(u => ({
					username: u.username,
					topic: '#',
					access: u.is_superuser ? 'readwrite' : 'readwrite',
					superuser: u.is_superuser,
				})),
		];
		res.json({ users });
	} catch (err) { next(err); }
});

router.post('/v1/mqtt/users', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { username, password } = req.body ?? {};
		if (!username || typeof username !== 'string') return res.status(400).json({ error: '"username" is required' });
		if (!password || typeof password !== 'string') return res.status(400).json({ error: '"password" is required' });
		const bootstrapUsername = process.env.MQTT_USERNAME ?? 'admin';
		if (username === bootstrapUsername) return res.status(400).json({ error: 'Cannot create a user with the admin username' });
		if (MqttUserModel.existsByUsername(username)) return res.status(409).json({ error: `User "${username}" already exists` });

		const passwordHash = generateMosquittoHash(password);
		MqttUserModel.create(username, passwordHash);
		await actions.reconcileMqttAuth();
		res.status(201).json({ ok: true, username });
	} catch (err) { next(err); }
});

router.delete('/v1/mqtt/users/:username', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { username } = req.params;
		const bootstrapUsername = process.env.MQTT_USERNAME ?? 'admin';
		if (username === bootstrapUsername) return res.status(400).json({ error: 'Cannot delete the bootstrap admin user' });
		if (!MqttUserModel.existsByUsername(username)) return res.status(404).json({ error: `User "${username}" not found` });
		MqttUserModel.delete(username);
		await actions.reconcileMqttAuth();
		res.json({ ok: true });
	} catch (err) { next(err); }
});

router.post('/v1/mqtt/users/admin/reset-password', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { password } = req.body ?? {};
		if (!password || typeof password !== 'string' || password.length < 4) {
			return res.status(400).json({ error: 'Password must be at least 4 characters' });
		}

		const bootstrapUsername = process.env.MQTT_USERNAME ?? 'admin';
		const passwordHash = generateMosquittoHash(password);

		if (MqttUserModel.existsByUsername(bootstrapUsername)) {
			MqttUserModel.update(bootstrapUsername, { password_hash: passwordHash, password_plaintext: password });
		} else {
			MqttUserModel.create(bootstrapUsername, passwordHash, true, password);
		}

		process.env.MQTT_PASSWORD = password;

		// Persist to env file so the new password survives agent restarts
		const envFile = '/etc/iotistic/agent.env';
		try {
			const fs = await import('fs');
			if (fs.existsSync(envFile)) {
				let content = fs.readFileSync(envFile, 'utf8');
				if (/^MQTT_PASSWORD=.*/m.test(content)) {
					content = content.replace(/^MQTT_PASSWORD=.*/m, `MQTT_PASSWORD=${password}`);
				} else {
					content = content.trimEnd() + `\nMQTT_PASSWORD=${password}\n`;
				}
				fs.writeFileSync(envFile, content, 'utf8');
			}
		} catch { /* non-fatal — env file may not exist in dev/docker mode */ }

		await actions.reconcileMqttAuth();

		const am = actions.getAdapterManager();
		if (am) {
			try { await am.restartMqttAdapter(); } catch { /* non-fatal */ }
		}

		try {
			BrokerMonitorRegistry.getActiveMonitor().updateCredentials(bootstrapUsername, password);
		} catch { /* non-fatal */ }

		res.json({ ok: true, username: bootstrapUsername });
	} catch (err) { next(err); }
});

// ── MQTT Brokers CRUD (/v1/mqtt/brokers) ─────────────────────────────────────

router.get('/v1/mqtt/brokers', (_req: Request, res: Response, next: NextFunction) => {
	try {
		const brokers = MqttBrokerModel.getAll();
		const activeBrokerId = BrokerMonitorRegistry.getActiveBrokerId();
		res.json({ brokers, activeBrokerId });
	} catch (err) { next(err); }
});

router.post('/v1/mqtt/brokers', requireRole('admin'), (req: Request, res: Response, next: NextFunction) => {
	try {
		const { name, url, username, password, topicFilter } = req.body ?? {};
		if (!name || typeof name !== 'string') return res.status(400).json({ error: '"name" is required' });
		if (!url || typeof url !== 'string') return res.status(400).json({ error: '"url" is required' });
		const broker = MqttBrokerModel.create({
			name: name.trim(),
			url: url.trim(),
			username: username || undefined,
			password: password || undefined,
			topicFilter: topicFilter ? String(topicFilter).trim() : undefined,
		});
		res.status(201).json(broker);
	} catch (err) { next(err); }
});

router.put('/v1/mqtt/brokers/:id', requireRole('admin'), (req: Request, res: Response, next: NextFunction) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid broker id' });
		const { name, url, username, password, topicFilter } = req.body ?? {};
		const updated = MqttBrokerModel.update(id, {
			...(name !== undefined ? { name: String(name).trim() } : {}),
			...(url !== undefined ? { url: String(url).trim() } : {}),
			...(username !== undefined ? { username: username ?? null } : {}),
			...(password !== undefined ? { password: password ?? null } : {}),
			...(topicFilter !== undefined ? { topicFilter: topicFilter ? String(topicFilter).trim() : null } : {}),
		});
		if (!updated) return res.status(404).json({ error: 'Broker not found' });

		if (BrokerMonitorRegistry.getActiveBrokerId() === id) {
			BrokerMonitorRegistry.switchTo(id);
		}
		res.json(updated);
	} catch (err) { next(err); }
});

router.delete('/v1/mqtt/brokers/:id', requireRole('admin'), (req: Request, res: Response, next: NextFunction) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid broker id' });
		const broker = MqttBrokerModel.getById(id);
		if (!broker) return res.status(404).json({ error: 'Broker not found' });
		if (broker.isLocal) return res.status(400).json({ error: 'Cannot delete the local broker' });
		if (BrokerMonitorRegistry.getActiveBrokerId() === id) {
			const local = MqttBrokerModel.getLocal();
			if (local) BrokerMonitorRegistry.switchTo(local.id);
		}
		MqttBrokerModel.delete(id);
		res.json({ ok: true });
	} catch (err) { next(err); }
});

router.post('/v1/mqtt/brokers/:id/connect', requireRole('operator'), (req: Request, res: Response, next: NextFunction) => {
	try {
		const id = Number(req.params.id);
		if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid broker id' });
		BrokerMonitorRegistry.switchTo(id);
		res.json({ ok: true, activeBrokerId: id });
	} catch (err) { next(err); }
});

router.post('/v1/mqtt/brokers/:id/test', requireRole('operator'), (req: Request, res: Response) => {
	const id = Number(req.params.id);
	const broker = Number.isFinite(id) ? MqttBrokerModel.getById(id) : null;
	if (!broker) return res.status(404).json({ ok: false, error: 'Broker not found' });

	const username = broker.username ?? (broker.isLocal ? (process.env.MQTT_USERNAME || undefined) : undefined);
	const password = broker.password ?? (broker.isLocal ? (process.env.MQTT_PASSWORD || undefined) : undefined);

	import('mqtt').then(({ default: mqtt }) => {
		let settled = false;
		const client = mqtt.connect(broker.url, {
			clientId: `iotistica-test-${Math.random().toString(36).slice(2, 8)}`,
			clean: true,
			reconnectPeriod: 0,
			connectTimeout: 8000,
			username,
			password,
		});
		const finish = (ok: boolean, error?: string) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			client.end(true);
			res.json({ ok, ...(error ? { error } : {}) });
		};
		const timer = setTimeout(() => finish(false, 'Connection timed out'), 9000);
		client.on('connect', () => finish(true));
		client.on('error', (err: Error) => finish(false, err.message));
	}).catch((err: Error) => res.status(500).json({ ok: false, error: err.message }));
});

// ── MQTT Broker Monitor (/v1/mqtt/broker/*) ──────────────────────────────────

router.get('/v1/mqtt/broker/status', (_req: Request, res: Response) => {
	const monitor = BrokerMonitorRegistry.getActiveMonitor();
	res.json({ ...monitor.getStatus(), activeBrokerId: BrokerMonitorRegistry.getActiveBrokerId() });
});

router.get('/v1/mqtt/broker/metrics', (_req: Request, res: Response) => {
	const monitor = BrokerMonitorRegistry.getActiveMonitor();
	res.json(monitor.getMetrics());
});

router.get('/v1/mqtt/broker/topic-tree', (_req: Request, res: Response) => {
	const monitor = BrokerMonitorRegistry.getActiveMonitor();
	res.json(monitor.getTopicTree());
});

router.get('/v1/mqtt/topics', (_req: Request, res: Response) => {
	const monitor = BrokerMonitorRegistry.getActiveMonitor();
	res.json(monitor.getTopics());
});

// Side effect: starts/keeps-alive history tracking for this topic (lazy/LRU —
// see MAX_WATCHED_TOPICS in broker-monitor.ts). List omits full payload text
// so polling it is cheap; fetch one entry's text via the route below.
router.get('/v1/mqtt/broker/history', (req: Request, res: Response) => {
	const topic = typeof req.query.topic === 'string' ? req.query.topic : '';
	if (!topic.trim()) return res.status(400).json({ error: '"topic" query param is required' });
	const monitor = BrokerMonitorRegistry.getActiveMonitor();
	monitor.watchTopic(topic);
	const entries = monitor.getHistory(topic).map(({ text: _text, ...rest }) => rest);
	res.json({ topic, entries });
});

router.get('/v1/mqtt/broker/history/:id', (req: Request, res: Response) => {
	const topic = typeof req.query.topic === 'string' ? req.query.topic : '';
	const id = Number(req.params.id);
	if (!topic.trim() || !Number.isFinite(id)) {
		return res.status(400).json({ error: '"topic" query param and numeric id are required' });
	}
	const entry = BrokerMonitorRegistry.getActiveMonitor().getHistoryEntry(topic, id);
	if (!entry) return res.status(404).json({ error: 'History entry not found (topic not watched, or entry evicted)' });
	res.json(entry);
});

// Latest compression result for this exact destination topic, if the publish
// pipeline has recorded one — see PublishManager.collectRouteEntries() /
// ActivityMonitor.recordCompression() (../publish/napi/activity-monitor.js,
// imported below for the Pipeline Activity Monitor routes). Not every topic
// has one: only topics actually fed by a publish subscription (not every
// MQTT topic the broker-monitor's `#` firehose happens to see) ever get a
// snapshot recorded.
router.get('/v1/mqtt/broker/compression', (req: Request, res: Response) => {
	const topic = typeof req.query.topic === 'string' ? req.query.topic : '';
	if (!topic.trim()) return res.status(400).json({ error: '"topic" query param is required' });
	const snapshot = activityMonitor.getCompression(topic);
	res.json({ topic, snapshot: snapshot ?? null });
});

router.post('/v1/mqtt/broker/test', requireRole('operator'), (req: Request, res: Response) => {
	const { url } = req.body ?? {};
	if (typeof url !== 'string' || !url.trim()) {
		return res.status(400).json({ ok: false, error: '"url" is required' });
	}
	import('mqtt').then(({ default: mqtt }) => {
		let settled = false;
		const client = mqtt.connect(url.trim(), {
			clientId: `iotistica-test-${Math.random().toString(36).slice(2, 8)}`,
			clean: true,
			reconnectPeriod: 0,
			connectTimeout: 8000,
			username: process.env.MQTT_USERNAME || undefined,
			password: process.env.MQTT_PASSWORD || undefined,
		});
		const finish = (ok: boolean, error?: string) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			client.end(true);
			res.json({ ok, ...(error ? { error } : {}) });
		};
		const timer = setTimeout(() => finish(false, 'Connection timed out'), 9000);
		client.on('connect', () => finish(true));
		client.on('error', (err: Error) => finish(false, err.message));
	}).catch((err: Error) => res.status(500).json({ ok: false, error: err.message }));
});

// Legacy config endpoint — redirects to broker CRUD. Kept for backward compat
// with older frontends that may still call it.
router.patch('/v1/mqtt/broker/config', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const { url } = req.body ?? {};
		if (typeof url !== 'string' || !url.trim()) {
			return res.status(400).json({ error: '"url" (string) is required' });
		}
		const activeBrokerId = BrokerMonitorRegistry.getActiveBrokerId();
		if (activeBrokerId != null) {
			MqttBrokerModel.update(activeBrokerId, { url: url.trim() });
		}
		const monitor = BrokerMonitorRegistry.getActiveMonitor();
		monitor.reconfigure(url.trim(), process.env.MQTT_USERNAME ?? 'admin', process.env.MQTT_PASSWORD ?? '');
		return res.status(200).json({ ok: true });
	} catch (error) {
		next(error);
	}
});

// ── Pipeline Activity Monitor (/v1/pipeline/*) ────────────────────────────────
// Live view of data flowing Sources → Subscriptions → Destinations. Same
// in-memory-observer + REST-polling shape as the MQTT Broker Monitor above —
// aggregate "last value per subscription" plus a bounded recent-events feed,
// not a raw per-message firehose (endpoints can poll as fast as every second).

import { activityMonitor } from '../publish/napi/activity-monitor.js';

router.get('/v1/pipeline/subscriptions', (_req: Request, res: Response) => {
	res.json({ subscriptions: activityMonitor.getSubscriptions() });
});

router.get('/v1/pipeline/events', (req: Request, res: Response) => {
	const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? '100'), 10) || 100, 1), 2000);
	const protocol = typeof req.query.protocol === 'string' && req.query.protocol.trim() ? req.query.protocol.trim() : undefined;
	res.json({ events: activityMonitor.getRecentEvents(limit, protocol) });
});

router.get('/v1/pipeline/points/stats', (_req: Request, res: Response) => {
	const stats = activityMonitor.getPointStats();
	res.set('ETag', `"${stats.revision}"`);
	res.json({ stats });
});

router.get('/v1/pipeline/points', (req: Request, res: Response) => {
	const limit = req.query.limit !== undefined ? Math.min(Math.max(parseInt(String(req.query.limit), 10) || 1000, 1), 5000) : undefined;
	const offset = req.query.offset !== undefined ? Math.max(parseInt(String(req.query.offset), 10) || 0, 0) : undefined;
	const search = typeof req.query.search === 'string' && req.query.search.trim() ? req.query.search.trim() : undefined;
	const protocol = typeof req.query.protocol === 'string' && req.query.protocol.trim() ? req.query.protocol.trim() : undefined;
	const sourceUuid = typeof req.query.source === 'string' && req.query.source.trim() ? req.query.source.trim() : undefined;
	const quality = typeof req.query.quality === 'string' && req.query.quality.trim() ? req.query.quality.trim() : undefined;
	const sort = typeof req.query.sort === 'string' && req.query.sort.trim() ? req.query.sort.trim() : undefined;
	const order = req.query.order === 'asc' ? 'asc' as const : 'desc' as const;

	if (limit !== undefined || offset !== undefined || search || protocol || sourceUuid || quality || sort) {
		const result = activityMonitor.getLatestPointsPaginated({ limit, offset, search, protocol, sourceUuid, quality, sort, order });
		if (!(globalThis as any).__sourceTimestampPaginatedLogged && result.points.length > 0) {
			(globalThis as any).__sourceTimestampPaginatedLogged = true;
			const s = result.points[0];
			console.log('[sourceTimestamp-debug] API paginated point:', JSON.stringify({
				sourceTimestamp: s.sourceTimestamp, timestamp: s.timestamp,
				metric: s.metric, keys: Object.keys(s),
			}));
		}
		const etag = `"${result.revision}"`;
		if (req.headers['if-none-match'] === etag) return res.status(304).end();
		res.set('ETag', etag);
		return res.json(result);
	}
	const points = activityMonitor.getLatestPoints();
	if (!(globalThis as any).__sourceTimestampApiLogged && points.length > 0) {
		(globalThis as any).__sourceTimestampApiLogged = true;
		const s = points[0];
		console.log('[sourceTimestamp-debug] API points sample:', JSON.stringify({
			sourceTimestamp: s.sourceTimestamp, timestamp: s.timestamp,
			metric: s.metric, keys: Object.keys(s),
		}));
	}
	const revision = activityMonitor.getPointsRevision();
	const etag = `"${revision}"`;
	if (req.headers['if-none-match'] === etag) return res.status(304).end();
	res.set('ETag', etag);
	res.json({ points, total: points.length, revision });
});

router.get('/v1/pipeline/points/history', (req: Request, res: Response) => {
	const key = typeof req.query.key === 'string' ? req.query.key : '';
	if (!key) return res.status(400).json({ error: 'key is required' });
	res.json({ samples: activityMonitor.getPointHistory(key) });
});

// Cumulative (never-resets-until-restart) point counters per protocol. Callers
// poll this repeatedly and diff two snapshots to derive a points/sec rate —
// same client-side-history approach the Dashboard already uses for CPU/network
// sparklines, rather than the agent maintaining its own time-bucketed series.
router.get('/v1/pipeline/throughput', (_req: Request, res: Response) => {
	res.json({ counters: activityMonitor.getThroughputCounters() });
});

// Point-in-time snapshot (not a counter to diff) of distinct-point/device activity
// and quality mix over the trailing window — powers the Dashboard's "Data Overview"
// tiles. Wrapped under `overview` for consistency with the sibling routes above.
import { explorerNativeSnapshot } from "../publish/core/explorer-metrics.js";
import { MessageBufferModel as ExplorerBufferModel } from "../db/models/buffer.model.js";
let explorerQueueCache: { at: number; value: { count: number; bytes: number } | null } = { at: 0, value: null };
router.get('/v1/pipeline/explorer-health', async (_req: Request, res: Response) => {
	if (Date.now() - explorerQueueCache.at >= 5000) {
		let value: { count: number; bytes: number } | null = null;
		try { value = await ExplorerBufferModel.getExplorerDestinationQueue(); } catch { /* unavailable */ }
		explorerQueueCache = { at: Date.now(), value };
	}
	let configuredTotal = 0;
	try { configuredTotal = getConfiguredPointsTotal(); } catch { /* unavailable */ }
	res.json({ ...activityMonitor.getExplorerHealth(), ...explorerNativeSnapshot(), destinationQueue: explorerQueueCache.value, configuredTotal });
});

router.get('/v1/pipeline/overview', (_req: Request, res: Response) => {
	res.json({ overview: activityMonitor.getOverviewStats() });
});

// ─── Database Backups ─────────────────────────────────────────────────────────

import {
	createDbBackup,
	listDbBackups,
	restoreDbFromBackup,
	saveUploadedBackup,
	getDefaultBackupDir,
} from '../db/backup.js';
import { getDatabasePath } from '../db/db-path.js';
import { BackupScheduleModel } from '../db/models/backup-schedule.model.js';
import { join as pathJoin, basename } from 'path';
import { existsSync, rmSync } from 'fs';

/** Strips any path segments from a backup filename param — restore/delete/
 *  download all take a filename straight from the URL, and without this a
 *  value like "../../etc/passwd" would resolve outside the backup dir. */
function safeBackupFileName(fileName: string): string {
	return basename(fileName);
}

/** GET /v1/backups — list all database backups */
router.get('/v1/backups', async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const dbPath = getDatabasePath();
		const backupDir = getDefaultBackupDir(dbPath);
		const backups = listDbBackups({ backupDir });
		return res.status(200).json({ backups });
	} catch (error) {
		next(error);
	}
});

/** POST /v1/backups — create a new database backup */
router.post('/v1/backups', requireRole('operator'), async (_req: Request, res: Response, next: NextFunction) => {
	try {
		const dbPath = getDatabasePath();
		const backup = await createDbBackup({ dbPath });
		return res.status(201).json({ backup });
	} catch (error) {
		next(error);
	}
});

/** POST /v1/backups/:fileName/restore — restore database from a named backup */
router.post('/v1/backups/:fileName/restore', requireRole('admin'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const fileName = safeBackupFileName(req.params.fileName);
		const dbPath = getDatabasePath();
		const backupDir = getDefaultBackupDir(dbPath);
		const backupPath = pathJoin(backupDir, fileName);
		const result = await restoreDbFromBackup({ dbPath, backupPath, createPreRestoreBackup: true });
		return res.status(200).json({ ok: true, restoredPath: result.restoredPath, preRestoreBackupPath: result.preRestoreBackupPath });
	} catch (error) {
		next(error);
	}
});

/** DELETE /v1/backups/:fileName — delete a backup file */
router.delete('/v1/backups/:fileName', requireRole('operator'), async (req: Request, res: Response, next: NextFunction) => {
	try {
		const fileName = safeBackupFileName(req.params.fileName);
		const dbPath = getDatabasePath();
		const backupDir = getDefaultBackupDir(dbPath);
		const backupPath = pathJoin(backupDir, fileName);
		const metaPath = `${backupPath}.meta.json`;
		if (!existsSync(backupPath)) {
			return res.status(404).json({ error: 'Backup not found' });
		}
		rmSync(backupPath, { force: true });
		rmSync(metaPath, { force: true });
		return res.status(200).json({ ok: true });
	} catch (error) {
		next(error);
	}
});

/** GET /v1/backups/:fileName/download — download a backup file to your computer */
router.get('/v1/backups/:fileName/download', async (req: Request, res: Response, next: NextFunction) => {
	try {
		const fileName = safeBackupFileName(req.params.fileName);
		const dbPath = getDatabasePath();
		const backupDir = getDefaultBackupDir(dbPath);
		const backupPath = pathJoin(backupDir, fileName);
		if (!existsSync(backupPath)) {
			return res.status(404).json({ error: 'Backup not found' });
		}
		return res.download(backupPath, fileName);
	} catch (error) {
		next(error);
	}
});

/** POST /v1/backups/upload — upload a backup file downloaded from another device */
router.post(
	'/v1/backups/upload',
	requireRole('operator'),
	express.raw({ type: '*/*', limit: '200mb' }),
	async (req: Request, res: Response, next: NextFunction) => {
		try {
			if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
				return res.status(400).json({ error: 'No file uploaded' });
			}
			const dbPath = getDatabasePath();
			const backupDir = getDefaultBackupDir(dbPath);
			const backup = await saveUploadedBackup({ buffer: req.body, backupDir });
			return res.status(201).json({ backup });
		} catch (error) {
			next(error);
		}
	},
);

/** GET /v1/backups/schedule — get the current backup schedule config */
router.get('/v1/backups/schedule', (_req: Request, res: Response, next: NextFunction) => {
	try {
		const schedule = BackupScheduleModel.get();
		return res.status(200).json({ schedule });
	} catch (error) {
		next(error);
	}
});

/** PUT /v1/backups/schedule — update the backup schedule config */
router.put('/v1/backups/schedule', requireRole('operator'), (req: Request, res: Response, next: NextFunction) => {
	try {
		const { enabled, intervalHours, keepCount } = req.body as {
			enabled?: boolean;
			intervalHours?: number;
			keepCount?: number;
		};

		const patch: Parameters<typeof BackupScheduleModel.upsert>[0] = {};
		if (typeof enabled === 'boolean') patch.enabled = enabled;
		if (typeof intervalHours === 'number' && intervalHours >= 1) patch.intervalHours = intervalHours;
		if (typeof keepCount === 'number' && keepCount >= 1) patch.keepCount = keepCount;

		// When enabling or changing the interval, recalculate next_run_at
		if (patch.intervalHours !== undefined || patch.enabled) {
			const current = BackupScheduleModel.get();
			const hours = patch.intervalHours ?? current.intervalHours;
			patch.nextRunAt = new Date(Date.now() + hours * 3_600_000).toISOString();
		}

		const schedule = BackupScheduleModel.upsert(patch);
		return res.status(200).json({ schedule });
	} catch (error) {
		next(error);
	}
});

export default router;
