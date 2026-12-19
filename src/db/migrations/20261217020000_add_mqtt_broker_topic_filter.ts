import type { DatabaseSync } from 'node:sqlite';
import type { NativeSqliteMigration } from '../migration-types.js';

function up(db: DatabaseSync): void {
	const cols = db.prepare(`PRAGMA table_info(mqtt_brokers)`).all() as { name: string }[];
	if (!cols.some(c => c.name === 'topic_filter')) {
		db.exec(`ALTER TABLE mqtt_brokers ADD COLUMN topic_filter TEXT`);
	}
}

export const migration: NativeSqliteMigration = {
	name: '20261217020000_add_mqtt_broker_topic_filter.js',
	up,
};
