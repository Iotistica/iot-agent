import type { DatabaseSync } from 'node:sqlite';
import { getDatabase } from '../sqlite.js';

export interface EquipmentTypeRow {
	id: number;
	name: string;
	description: string | null;
	created_at: string;
}

export class EquipmentTypeModel {
	private static getDb(): DatabaseSync {
		return getDatabase();
	}

	static getAll(): EquipmentTypeRow[] {
		return this.getDb()
			.prepare('SELECT * FROM equipment_types ORDER BY name ASC')
			.all() as unknown as EquipmentTypeRow[];
	}

	static getById(id: number): EquipmentTypeRow | null {
		return (this.getDb()
			.prepare('SELECT * FROM equipment_types WHERE id = ? LIMIT 1')
			.get(id) as unknown as EquipmentTypeRow | undefined) ?? null;
	}

	static getByName(name: string): EquipmentTypeRow | null {
		return (this.getDb()
			.prepare('SELECT * FROM equipment_types WHERE name = ? COLLATE NOCASE LIMIT 1')
			.get(name) as unknown as EquipmentTypeRow | undefined) ?? null;
	}

	static create(data: { name: string; description?: string | null }): EquipmentTypeRow {
		const result = this.getDb().prepare(
			'INSERT INTO equipment_types (name, description) VALUES (?, ?)',
		).run(data.name.trim(), data.description?.trim() || null);
		return this.getById(Number(result.lastInsertRowid))!;
	}

	static update(id: number, data: { name?: string; description?: string | null }): EquipmentTypeRow | null {
		const existing = this.getById(id);
		if (!existing) return null;
		const name = data.name?.trim() ?? existing.name;
		const description = data.description !== undefined ? (data.description?.trim() || null) : existing.description;
		this.getDb().prepare('UPDATE equipment_types SET name = ?, description = ? WHERE id = ?').run(name, description, id);
		return this.getById(id);
	}

	static delete(id: number): boolean {
		return this.getDb().prepare('DELETE FROM equipment_types WHERE id = ?').run(id).changes > 0;
	}
}
