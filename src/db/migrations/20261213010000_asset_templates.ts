import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS asset_templates (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			template_id TEXT NOT NULL UNIQUE,
			asset_type TEXT NOT NULL,
			signals TEXT NOT NULL,
			builtin INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
			updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		);
	`);

	const stmt = db.prepare(`
		INSERT OR IGNORE INTO asset_templates (template_id, asset_type, signals, builtin)
		VALUES (?, ?, ?, 1)
	`);
	stmt.run('pump', 'Pump', JSON.stringify({
		required: [
			{ name: 'pressure', aliases: ['pressure', 'dischargePressure', 'outletPressure'] },
			{ name: 'flow', aliases: ['flow', 'flowRate', 'volumeFlow'] },
			{ name: 'running', aliases: ['running', 'runStatus', 'pumpRunning'] },
		],
		optional: [
			{ name: 'current', aliases: ['current', 'motorCurrent'] },
			{ name: 'vibration', aliases: ['vibration', 'vibrationRms'] },
		],
	}));
	stmt.run('motor', 'Motor', JSON.stringify({
		required: [
			{ name: 'speed', aliases: ['speed', 'motorSpeed', 'rpm'] },
			{ name: 'current', aliases: ['current', 'motorCurrent'] },
			{ name: 'running', aliases: ['running', 'runStatus', 'motorRunning'] },
		],
		optional: [
			{ name: 'temperature', aliases: ['motorTemperature', 'windingTemperature'] },
		],
	}));
	stmt.run('tank', 'Tank', JSON.stringify({
		required: [
			{ name: 'level', aliases: ['level', 'tankLevel', 'liquidLevel'] },
			{ name: 'temperature', aliases: ['temperature', 'tankTemperature'] },
		],
		optional: [
			{ name: 'volume', aliases: ['volume', 'tankVolume'] },
		],
	}));
}

export const migration: NativeSqliteMigration = {
	name: '20261213010000_asset_templates.js',
	up,
};
