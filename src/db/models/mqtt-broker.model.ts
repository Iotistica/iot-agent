import { getDatabase } from '../sqlite.js';

export interface MqttBroker {
	id: number;
	name: string;
	url: string;
	username: string | null;
	password: string | null;
	topicFilter: string | null;
	isLocal: boolean;
	sortOrder: number;
	createdAt: string;
	updatedAt: string;
}

interface MqttBrokerRow {
	id: number;
	name: string;
	url: string;
	username: string | null;
	password: string | null;
	topic_filter: string | null;
	is_local: number;
	sort_order: number;
	created_at: string;
	updated_at: string;
}

function parseRow(row: MqttBrokerRow): MqttBroker {
	return {
		id: row.id,
		name: row.name,
		url: row.url,
		username: row.username,
		password: row.password,
		topicFilter: row.topic_filter,
		isLocal: row.is_local === 1,
		sortOrder: row.sort_order,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export class MqttBrokerModel {
	private static db() { return getDatabase(); }

	static getAll(): MqttBroker[] {
		const rows = this.db()
			.prepare('SELECT * FROM mqtt_brokers ORDER BY sort_order ASC, created_at ASC')
			.all() as unknown as MqttBrokerRow[];
		return rows.map(parseRow);
	}

	static getById(id: number): MqttBroker | null {
		const row = this.db()
			.prepare('SELECT * FROM mqtt_brokers WHERE id = ?')
			.get(id) as unknown as MqttBrokerRow | undefined;
		return row ? parseRow(row) : null;
	}

	static getLocal(): MqttBroker | null {
		const row = this.db()
			.prepare('SELECT * FROM mqtt_brokers WHERE is_local = 1')
			.get() as unknown as MqttBrokerRow | undefined;
		return row ? parseRow(row) : null;
	}

	static create(data: { name: string; url: string; username?: string; password?: string; topicFilter?: string }): MqttBroker {
		const now = new Date().toISOString();
		const maxOrder = (this.db()
			.prepare('SELECT MAX(sort_order) AS m FROM mqtt_brokers')
			.get() as { m: number | null })?.m ?? 0;
		const result = this.db()
			.prepare('INSERT INTO mqtt_brokers (name, url, username, password, topic_filter, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
			.run(data.name, data.url, data.username ?? null, data.password ?? null, data.topicFilter ?? null, maxOrder + 1, now, now);
		return this.getById(Number(result.lastInsertRowid))!;
	}

	static update(id: number, data: { name?: string; url?: string; username?: string | null; password?: string | null; topicFilter?: string | null }): MqttBroker | null {
		const existing = this.getById(id);
		if (!existing) return null;

		const sets: string[] = [];
		const values: (string | number | null)[] = [];

		if (data.name !== undefined)     { sets.push('name = ?');     values.push(data.name); }
		if (data.url !== undefined)      { sets.push('url = ?');      values.push(data.url); }
		if (data.username !== undefined)  { sets.push('username = ?'); values.push(data.username); }
		if (data.password !== undefined)  { sets.push('password = ?'); values.push(data.password); }
		if (data.topicFilter !== undefined) { sets.push('topic_filter = ?'); values.push(data.topicFilter); }

		if (sets.length === 0) return existing;

		sets.push('updated_at = ?');
		values.push(new Date().toISOString(), id);
		this.db().prepare(`UPDATE mqtt_brokers SET ${sets.join(', ')} WHERE id = ?`).run(...values);
		return this.getById(id);
	}

	static delete(id: number): boolean {
		const existing = this.getById(id);
		if (!existing || existing.isLocal) return false;
		this.db().prepare('DELETE FROM mqtt_brokers WHERE id = ?').run(id);
		return true;
	}
}
