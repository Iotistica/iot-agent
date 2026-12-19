import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS mqtt_brokers (
			id         INTEGER PRIMARY KEY AUTOINCREMENT,
			name       TEXT NOT NULL,
			url        TEXT NOT NULL,
			username   TEXT,
			password   TEXT,
			topic_filter TEXT,
			is_local   INTEGER NOT NULL DEFAULT 0,
			sort_order INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
			updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		)
	`);

	db.prepare(
		'INSERT INTO mqtt_brokers (name, url, is_local, sort_order) VALUES (?, ?, 1, 0)'
	).run('Local Broker', 'mqtt://localhost:1883');
}

export const migration: NativeSqliteMigration = {
	name: '20261217010000_create_mqtt_brokers.js',
	up,
};
