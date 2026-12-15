import type { DatabaseSync } from 'node:sqlite';
import { getDatabase } from '../sqlite.js';

export interface AssetSignalData {
	name: string;
	aliases: string[];
}

export interface AssetTemplateSignals {
	required: AssetSignalData[];
	optional?: AssetSignalData[];
}

export interface AssetTemplateRow {
	id: number;
	template_id: string;
	asset_type: string;
	signals: string;
	builtin: number;
	priority: number;
	enabled: number;
	created_at: string;
	updated_at: string;
}

export interface AssetTemplate {
	id: number;
	template_id: string;
	asset_type: string;
	signals: AssetTemplateSignals;
	builtin: boolean;
	priority: number;
	enabled: boolean;
	created_at: string;
	updated_at: string;
}

function rowToTemplate(row: AssetTemplateRow): AssetTemplate {
	return {
		...row,
		signals: JSON.parse(row.signals) as AssetTemplateSignals,
		builtin: row.builtin === 1,
		enabled: row.enabled === 1,
	};
}

export class AssetTemplateModel {
	private static getDb(): DatabaseSync {
		return getDatabase();
	}

	static getAll(): AssetTemplate[] {
		const rows = this.getDb()
			.prepare('SELECT * FROM asset_templates ORDER BY priority DESC, asset_type ASC')
			.all() as unknown as AssetTemplateRow[];
		return rows.map(rowToTemplate);
	}

	static getByTemplateId(templateId: string): AssetTemplate | null {
		const row = this.getDb()
			.prepare('SELECT * FROM asset_templates WHERE template_id = ? LIMIT 1')
			.get(templateId) as unknown as AssetTemplateRow | undefined;
		return row ? rowToTemplate(row) : null;
	}

	static create(data: { template_id: string; asset_type: string; signals: AssetTemplateSignals; priority?: number; enabled?: boolean }): AssetTemplate {
		const now = new Date().toISOString();
		const result = this.getDb().prepare(`
			INSERT INTO asset_templates (template_id, asset_type, signals, builtin, priority, enabled, created_at, updated_at)
			VALUES (?, ?, ?, 0, ?, ?, ?, ?)
		`).run(data.template_id, data.asset_type, JSON.stringify(data.signals), data.priority ?? 0, data.enabled === false ? 0 : 1, now, now);
		return this.getById(Number(result.lastInsertRowid))!;
	}

	static update(templateId: string, data: { asset_type?: string; signals?: AssetTemplateSignals; priority?: number; enabled?: boolean }): AssetTemplate | null {
		const existing = this.getByTemplateId(templateId);
		if (!existing) return null;
		const now = new Date().toISOString();
		const assetType = data.asset_type ?? existing.asset_type;
		const signals = data.signals ?? existing.signals;
		const priority = data.priority ?? existing.priority;
		const enabled = data.enabled !== undefined ? (data.enabled ? 1 : 0) : (existing.enabled ? 1 : 0);
		this.getDb().prepare(`
			UPDATE asset_templates SET asset_type = ?, signals = ?, priority = ?, enabled = ?, updated_at = ? WHERE template_id = ?
		`).run(assetType, JSON.stringify(signals), priority, enabled, now, templateId);
		return this.getByTemplateId(templateId);
	}

	static delete(templateId: string): boolean {
		return this.getDb().prepare('DELETE FROM asset_templates WHERE template_id = ?').run(templateId).changes > 0;
	}

	private static getById(id: number): AssetTemplate | null {
		const row = this.getDb()
			.prepare('SELECT * FROM asset_templates WHERE id = ? LIMIT 1')
			.get(id) as unknown as AssetTemplateRow | undefined;
		return row ? rowToTemplate(row) : null;
	}
}
