import type { DatabaseSync } from 'node:sqlite';
import { getDatabase } from '../sqlite';

export interface UnitConversionRuleRecord {
	id?: number;
	source_unit: string;
	target_unit: string;
	source_system?: string | null;
	created_at?: string;
}

export class UnitConversionRulesModel {
	private static readonly table = 'unit_conversion_rules';

	private static getDb(): DatabaseSync {
		return getDatabase();
	}

	static getAll(): UnitConversionRuleRecord[] {
		return this.getDb().prepare(`SELECT * FROM ${this.table} ORDER BY id ASC`).all() as unknown as UnitConversionRuleRecord[];
	}

	static findExact(sourceUnit: string, sourceSystem: string | null): UnitConversionRuleRecord | null {
		const row = sourceSystem === null
			? this.getDb().prepare(`SELECT * FROM ${this.table} WHERE source_unit = ? AND source_system IS NULL LIMIT 1`).get(sourceUnit)
			: this.getDb().prepare(`SELECT * FROM ${this.table} WHERE source_unit = ? AND source_system = ? LIMIT 1`).get(sourceUnit, sourceSystem);
		return (row as unknown as UnitConversionRuleRecord | undefined) ?? null;
	}

	static upsert(record: UnitConversionRuleRecord): UnitConversionRuleRecord {
		const sourceSystem = record.source_system ?? null;
		const existing = this.findExact(record.source_unit, sourceSystem);

		if (existing) {
			this.getDb().prepare(`UPDATE ${this.table} SET target_unit = ? WHERE id = ?`).run(record.target_unit, existing.id!);
		} else {
			this.getDb().prepare(`
				INSERT INTO ${this.table} (source_unit, target_unit, source_system) VALUES (?, ?, ?)
			`).run(record.source_unit, record.target_unit, sourceSystem);
		}

		return this.findExact(record.source_unit, sourceSystem)!;
	}

	static deleteById(id: number): void {
		this.getDb().prepare(`DELETE FROM ${this.table} WHERE id = ?`).run(id);
	}
}
