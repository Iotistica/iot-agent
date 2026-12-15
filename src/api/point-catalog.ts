import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { requireRole } from './middleware/roles.js';
import { PointNameMappingsModel } from '../db/models/point-name.model.js';
import { unscopeRawName } from '../points/identity.js';

export const pointCatalogRouter = express.Router();

interface PointCatalogEntry {
	sourceSystem: string | null;
	endpointName: string;
	deviceKey: string;
	rawName: string;
	normalizedName: string;
	pointKey: string;
}

pointCatalogRouter.get(
	'/v1/point-catalog',
	requireRole('viewer'),
	(_req: Request, res: Response, next: NextFunction) => {
		try {
			const records = PointNameMappingsModel.getAll();
			const points: PointCatalogEntry[] = records.map(r => ({
				sourceSystem: r.source_system ?? null,
				endpointName: r.endpoint_name,
				deviceKey: r.device_key,
				rawName: unscopeRawName(r.raw_name),
				normalizedName: r.normalized_name,
				pointKey: JSON.stringify([r.source_system ?? '', r.endpoint_name, r.normalized_name]),
			}));
			return res.json({ points });
		} catch (error) {
			next(error);
		}
	},
);

pointCatalogRouter.get(
	'/v1/point-catalog/sources',
	requireRole('viewer'),
	(_req: Request, res: Response, next: NextFunction) => {
		try {
			const sources = PointNameMappingsModel.getSourceSummary();
			return res.json({ sources });
		} catch (error) {
			next(error);
		}
	},
);

pointCatalogRouter.get(
	'/v1/point-catalog/search',
	requireRole('viewer'),
	(req: Request, res: Response, next: NextFunction) => {
		try {
			const source = req.query.source as string | undefined;
			if (!source) return res.status(400).json({ error: 'source query parameter is required' });
			const q = (req.query.q as string | undefined) ?? '';
			const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 200);
			const offset = Math.max(parseInt(req.query.offset as string) || 0, 0);
			const { points: records, total } = PointNameMappingsModel.searchBySource(source, q, limit, offset);
			const points: PointCatalogEntry[] = records.map(r => ({
				sourceSystem: r.source_system ?? null,
				endpointName: r.endpoint_name,
				deviceKey: r.device_key,
				rawName: unscopeRawName(r.raw_name),
				normalizedName: r.normalized_name,
				pointKey: JSON.stringify([r.source_system ?? '', r.endpoint_name, r.normalized_name]),
			}));
			return res.json({ points, total, limit, offset });
		} catch (error) {
			next(error);
		}
	},
);
