/**
 * Endpoint Device Model
 * Manages protocol adapter device configurations (Modbus, CAN, OPC-UA) in SQLite
 */

import { randomUUID } from 'crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getDatabase, transact } from '../sqlite';
import { EndpointDataPointModel } from './endpoint-data-points.model';
import { EndpointOutputModel } from './endpoint-outputs.model';

export interface Endpoint {
  id?: number;
  uuid?: string; // Stable identifier for cloud/edge sync (survives name changes)
  fingerprint?: string; // Cryptographic hash of physical identity (bus+slaveId+deviceId)
  name: string;
  protocol: 'modbus' | 'can' | 'opcua' | 'snmp' | 'mqtt';
  groupName?: string; // Custom adapter group name (e.g., "warehouse-modbus", "factory-opcua") for multi-instance support
  enabled: boolean;
  poll_interval: number;
  connection: Record<string, any>; // Connection config (host, port, serial, etc.)
  data_points?: any[]; // Protocol-agnostic: Modbus registers, OPC-UA nodes, CAN messages, etc.
  metadata?: Record<string, any>; // Additional protocol-specific config
  lastSeenAt?: Date; // Last seen during discovery (for stale device detection)
  created_at?: Date;
  updated_at?: Date;
}

type EndpointRow = Omit<Endpoint, 'enabled' | 'connection' | 'data_points' | 'metadata'> & {
  enabled: number;
  connection: string | Record<string, any>;
  metadata?: string | Record<string, any> | null;
  group_name?: string | null;
};

/**
 * Thrown by EndpointModel.create() when an enabled endpoint already serves
 * the same physical connection target. See findDuplicateConnection()'s doc
 * comment for why this must be rejected rather than silently allowed —
 * callers should catch this and respond with a clear "already configured"
 * message instead of letting the inevitable downstream devices.uuid
 * collision leak through as a raw SQL error.
 */
export class DuplicateEndpointConnectionError extends Error {
	constructor(public readonly existing: Endpoint) {
		super(`An enabled endpoint already serves this connection: "${existing.name}" (uuid ${existing.uuid})`);
		this.name = 'DuplicateEndpointConnectionError';
	}
}

export class EndpointModel {
	private static table = 'endpoints';
	private static columns = 'id, uuid, fingerprint, name, protocol, group_name, enabled, poll_interval, connection, metadata, lastSeenAt, created_at, updated_at';

	private static getDb(): DatabaseSync {
		return getDatabase();
	}

	private static parseRow(row: EndpointRow | undefined, includeDataPoints = true): Endpoint | null {
		if (!row) {
			return null;
		}

		return {
			id: row.id,
			uuid: row.uuid,
			fingerprint: row.fingerprint,
			name: row.name,
			protocol: row.protocol,
			groupName: row.group_name || undefined,
			enabled: !!row.enabled,
			poll_interval: row.poll_interval,
			connection: typeof row.connection === 'string' ? JSON.parse(row.connection) : row.connection,
			...(includeDataPoints ? { data_points: EndpointDataPointModel.getByEndpoint(row.id!) } : {}),
			metadata: row.metadata ? (typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata) : null,
			lastSeenAt: row.lastSeenAt ? new Date(row.lastSeenAt as any) : undefined,
			created_at: row.created_at ? new Date(row.created_at as any) : undefined,
			updated_at: row.updated_at ? new Date(row.updated_at as any) : undefined,
		};
	}

	private static parseRows(rows: EndpointRow[], includeDataPoints = true): Endpoint[] {
		return rows
			.map((row) => this.parseRow(row, includeDataPoints))
			.filter((row): row is Endpoint => row !== null);
	}

	private static serializeEndpoint(endpoint: Partial<Endpoint>, includeDefaults: boolean = false): Record<string, string | number | null> {
		const serialized: Record<string, string | number | null> = {};

		if (endpoint.uuid !== undefined || includeDefaults) serialized.uuid = endpoint.uuid ?? null;
		if (endpoint.fingerprint !== undefined || includeDefaults) serialized.fingerprint = endpoint.fingerprint ?? null;
		if (endpoint.name !== undefined) serialized.name = endpoint.name;
		if (endpoint.protocol !== undefined) serialized.protocol = endpoint.protocol;
		if (endpoint.groupName !== undefined || includeDefaults) serialized.group_name = endpoint.groupName ?? null;
		if (endpoint.enabled !== undefined || includeDefaults) serialized.enabled = endpoint.enabled === undefined ? 1 : (endpoint.enabled ? 1 : 0);
		if (endpoint.poll_interval !== undefined || includeDefaults) serialized.poll_interval = endpoint.poll_interval ?? 5000;
		if (endpoint.connection !== undefined) serialized.connection = JSON.stringify(endpoint.connection);
		if (endpoint.metadata !== undefined) serialized.metadata = endpoint.metadata ? JSON.stringify(endpoint.metadata) : null;
		if (endpoint.lastSeenAt !== undefined) {
			serialized.lastSeenAt = endpoint.lastSeenAt instanceof Date ? endpoint.lastSeenAt.toISOString() : endpoint.lastSeenAt;
		}

		return serialized;
	}

	/**
   * Get all protocol adapter devices
   */
	static async getAll(protocol?: string, includeDataPoints = true): Promise<Endpoint[]> {
		const devices = protocol
			? this.getDb().prepare(`SELECT ${this.columns} FROM ${this.table} WHERE protocol = ? ORDER BY name ASC`).all(protocol) as unknown as EndpointRow[]
			: this.getDb().prepare(`SELECT ${this.columns} FROM ${this.table} ORDER BY name ASC`).all() as unknown as EndpointRow[];

		return this.parseRows(devices, includeDataPoints);
	}

	/**
   * Get device by name
   */
	static async getByName(name: string, includeDataPoints = true): Promise<Endpoint | null> {
		const device = this.getDb()
			.prepare(`SELECT ${this.columns} FROM ${this.table} WHERE name = ? LIMIT 1`)
			.get(name) as unknown as EndpointRow | undefined;

		return this.parseRow(device, includeDataPoints);
	}

	/**
   * Get device by UUID (recommended method for cloud/edge sync)
   */
	static async getByUuid(uuid: string, includeDataPoints = true): Promise<Endpoint | null> {
		// Guard: UUID must be defined
		if (!uuid) {
			console.warn('[WARN] getByUuid called with undefined/empty uuid');
			return null;
		}
    
		try {
			const device = this.getDb()
				.prepare(`SELECT ${this.columns} FROM ${this.table} WHERE uuid = ? LIMIT 1`)
				.get(uuid) as unknown as EndpointRow | undefined;

			return this.parseRow(device, includeDataPoints);
		} catch (error: any) {
			console.error('[ERROR] getByUuid failed', {
				uuid,
				errorMessage: error.message,
				errorCode: error.code,
				fullError: error
			});
			throw error;
		}
	}

	/**
   * Get device by fingerprint (cryptographic hash of physical identity)
   * This is the RECOMMENDED lookup method for discovery - survives name changes
   */
	static async getByFingerprint(fingerprint: string, includeDataPoints = true): Promise<Endpoint | null> {
		const device = this.getDb()
			.prepare(`SELECT ${this.columns} FROM ${this.table} WHERE fingerprint = ? LIMIT 1`)
			.get(fingerprint) as unknown as EndpointRow | undefined;

		return this.parseRow(device, includeDataPoints);
	}

	/**
	 * Finds an existing ENABLED endpoint that already serves the same physical
	 * connection target as `connection`, for protocols where a second endpoint
	 * pointed at the same server is fundamentally incompatible with this
	 * table's device-identity model (devices.uuid is derived from the
	 * device's own identity, independent of which endpoint found it — a
	 * second endpoint for the same server always collides once its devices
	 * get seeded). Scoped to OPC-UA for now, the only protocol with a
	 * confirmed duplicate-connection bug; extend the switch if another
	 * protocol needs the same protection.
	 */
	static async findDuplicateConnection(
    protocol: string,
    connection: Record<string, any>,
    excludeUuid?: string
	): Promise<Endpoint | null> {

		if (protocol !== 'opcua' || !connection?.endpointUrl) {
			return null;
		}

		const row = this.getDb().prepare(`
			SELECT
				id,
				uuid,
				fingerprint,
				name,
				protocol,
				group_name,
				enabled,
				poll_interval,
				connection,
				metadata,
				lastSeenAt,
				created_at,
				updated_at
			FROM endpoints
			WHERE protocol = ?
			AND enabled = 1
			AND json_extract(
				connection, '$.endpointUrl'
			) = ?
			AND (? IS NULL OR uuid IS NOT ?)
			LIMIT 1
		`).get(
			protocol,
			connection.endpointUrl,
			excludeUuid ?? null,
			excludeUuid ?? null
		) as unknown as EndpointRow | undefined;

		return this.parseRow(row, false);
	}

	/**
   * Get enabled devices for a protocol
   */
	static async getEnabled(protocol: string, includeDataPoints = true): Promise<Endpoint[]> {
		const devices = this.getDb()
			.prepare(`SELECT ${this.columns} FROM ${this.table} WHERE protocol = ? AND enabled = 1 ORDER BY name ASC`)
			.all(protocol) as unknown as EndpointRow[];

		return this.parseRows(devices, includeDataPoints);
	}

	/**
   * Create new endpoint
   */
	static async create(device: Endpoint): Promise<Endpoint> {
		const duplicate = await this.findDuplicateConnection(device.protocol, device.connection);
		if (duplicate) throw new DuplicateEndpointConnectionError(duplicate);

		const serialized = this.serializeEndpoint({
			...device,
			uuid: device.uuid || randomUUID(),
			enabled: device.enabled,
			poll_interval: device.poll_interval,
		}, true);

		const columns = Object.keys(serialized);
		const values = Object.values(serialized);
		const db = this.getDb();
		let id = 0;
		transact(db, () => {
			const result = db.prepare(
				`INSERT INTO ${this.table} (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
			).run(...values);
			id = Number(result.lastInsertRowid);
			if (device.data_points !== undefined) {
				EndpointDataPointModel.replaceInTransaction(db, id, device.protocol, device.data_points);
			}
		});
		return await this.getById(id);

	}

	/**
   * Upsert endpoint (insert or update if fingerprint exists)
   * Uses fingerprint-based lookup for stability (survives name changes)
   * Fallback to name-based lookup for legacy devices without fingerprints
   */
	static async upsert(device: Endpoint): Promise<Endpoint> {
		// Primary: Lookup by fingerprint (if available)
		let existing: Endpoint | null = null;
		if (device.fingerprint) {
			existing = await this.getByFingerprint(device.fingerprint, false);
		}
    
		// Fallback: Lookup by name (for legacy devices or manual configs)
		if (!existing) {
			existing = await this.getByName(device.name, false);
		}
    
		if (existing) {
			// Update existing device (preserve UUID). Only key the update on
			// fingerprint when both sides actually have one — a manually-added
			// source (e.g. via the register-map editor, no discovery involved)
			// has none, and falling back to an empty-string fingerprint would
			// match zero rows (WHERE fingerprint = '' never matches a NULL
			// column) and silently return null instead of the updated row.
			// existing.uuid is always present, so it's the reliable fallback key.
			if (device.fingerprint && existing.fingerprint) {
				return await this.updateByFingerprint(device.fingerprint, device) as Endpoint;
			}
			if (existing.uuid) {
				const row = this.updateEndpointRow('uuid', existing.uuid, device);
				return (row === null ? null : this.parseRow(row)) as Endpoint;
			}
			return await this.update(existing.name, device) as Endpoint;
		} else {
			// Create new device
			return await this.create(device);
		}
	}

	/**
   * Update endpoint (by name - legacy method)
   */
	static async update(name: string, updates: Partial<Endpoint>): Promise<Endpoint | null> {
		const row = this.updateEndpointRow('name', name, updates);
		return row === null ? null : this.parseRow(row);
	}

	/**
   * Update endpoint by UUID (recommended method)
   */
	static async updateByUuid(uuid: string, updates: Partial<Endpoint>): Promise<Endpoint | null> {
		// Guard: UUID must be defined
		if (!uuid) {
			console.warn('[WARN] updateByUuid called with undefined/empty uuid');
			return null;
		}
		const row = this.updateEndpointRow('uuid', uuid, updates);
		return row === null ? null : this.parseRow(row, false);
	}

	/**
   * Update endpoint by fingerprint (recommended method)
   * Uses fingerprint for lookup, preserves UUID and other stable fields
   */
	static async updateByFingerprint(fingerprint: string, updates: Partial<Endpoint>): Promise<Endpoint | null> {
		const row = this.updateEndpointRow('fingerprint', fingerprint, updates);
		return row === null ? null : this.parseRow(row);
	}

	private static updateEndpointRow(
		lookupColumn: 'name' | 'uuid' | 'fingerprint',
		lookupValue: string,
		updates: Partial<Endpoint>,
	): EndpointRow | null {
		const db = this.getDb();
		const now = new Date().toISOString();
		const updateData = { ...this.serializeEndpoint(updates), updated_at: now };
		const columns = Object.keys(updateData);
		const values = Object.values(updateData);
		let updatedRow: EndpointRow | null = null;

		transact(db, () => {
			const existing = db
				.prepare(`SELECT id, enabled, protocol FROM ${this.table} WHERE "${lookupColumn}" = ? LIMIT 1`)
				.get(lookupValue) as { id: number; enabled: number | boolean; protocol: string } | undefined;
			if (!existing) return;
			if (updates.protocol !== undefined && updates.protocol !== existing.protocol && updates.data_points === undefined) {
				throw new Error('Protocol changes require an explicit data_points replacement');
			}
			db.prepare(`UPDATE ${this.table} SET ${columns.map((c) => `"${c}" = ?`).join(', ')} WHERE id = ?`)
				.run(...values, existing.id);
			if (updates.data_points !== undefined) {
				EndpointDataPointModel.replaceInTransaction(db, existing.id, updates.protocol ?? existing.protocol, updates.data_points);
			}

			if (existing && typeof updates.enabled === 'boolean' && Boolean(existing.enabled) !== updates.enabled) {
				db.prepare('UPDATE devices SET enabled = ?, updated_at = ? WHERE endpoint_id = ?')
					.run(updates.enabled ? 1 : 0, now, existing.id);
			}
			updatedRow = db
				.prepare(`SELECT ${this.columns} FROM ${this.table} WHERE id = ? LIMIT 1`)
				.get(existing.id) as unknown as EndpointRow | undefined ?? null;
		});
		return updatedRow;
	}

	/**
   * Delete endpoint (by name - legacy method)
   */
	static async delete(name: string): Promise<boolean> {
		const result = this.getDb()
			.prepare(`DELETE FROM ${this.table} WHERE name = ?`)
			.run(name);
		return Number(result.changes) > 0;
	}

	/**
   * Delete endpoint by UUID (recommended method)
   */
	static async deleteByUuid(uuid: string): Promise<boolean> {
		// Guard: UUID must be defined
		if (!uuid) {
			console.warn('[WARN] deleteByUuid called with undefined/empty uuid');
			return false;
		}
		const result = this.getDb()
			.prepare(`DELETE FROM ${this.table} WHERE uuid = ?`)
			.run(uuid);
		return Number(result.changes) > 0;
	}

	static deleteMissingUuid(): number {
		return Number(this.getDb()
			.prepare(`DELETE FROM ${this.table} WHERE uuid IS NULL`)
			.run().changes);
	}

	/**
   * Get endpoint by ID
   */
	static async getById(id: number, includeDataPoints = true): Promise<Endpoint> {
		const device = this.getDb()
			.prepare(`SELECT ${this.columns} FROM ${this.table} WHERE id = ? LIMIT 1`)
			.get(id) as unknown as EndpointRow | undefined;

		return this.parseRow(device, includeDataPoints) as Endpoint;
	}

	/**
   * Get stale endpoints (not seen in X days)
   * NEVER auto-deletes - just marks for user review
   */
	static async getStaleDevices(daysThreshold = 1, includeDataPoints = true): Promise<Endpoint[]> {
		const cutoffDate = new Date();
		cutoffDate.setDate(cutoffDate.getDate() - daysThreshold);

		const devices = this.getDb()
			.prepare(`SELECT ${this.columns} FROM ${this.table} WHERE lastSeenAt < ? OR lastSeenAt IS NULL ORDER BY lastSeenAt ASC`)
			.all(cutoffDate.toISOString()) as unknown as EndpointRow[];

		return this.parseRows(devices, includeDataPoints);
	}

	/**
   * Update lastSeenAt timestamp for a endpoint
   * Uses fingerprint column for fast indexed lookup
   */
	static async updateLastSeen(fingerprint: string): Promise<void> {
		this.getDb()
			.prepare(`UPDATE ${this.table} SET lastSeenAt = ? WHERE fingerprint = ?`)
			.run(new Date().toISOString(), fingerprint);
	}

	/**
   * Update lastSeenAt timestamp by device name
   * Fallback for devices without fingerprints (cloud-synced devices)
   */
	static async updateLastSeenByName(name: string): Promise<void> {
		this.getDb()
			.prepare(`UPDATE ${this.table} SET lastSeenAt = ? WHERE name = ?`)
			.run(new Date().toISOString(), name);
	}

	/**
   * Import endpoints from JSON config (migration helper)
   */
	static async importFromJson(protocol: string, config: any): Promise<void> {
		const db = this.getDb();

		transact(db, () => {
			// Import devices
			if (config.devices && Array.isArray(config.devices)) {
				for (const device of config.devices) {
					const existing = db
						.prepare(`SELECT id FROM ${this.table} WHERE name = ? LIMIT 1`)
						.get(device.name);

					if (!existing) {
						const points = device.data_points ?? device.registers ?? [];
						const result = db
							.prepare(`
                INSERT INTO ${this.table} (
                  uuid,
                  name,
                  protocol,
                  enabled,
                  poll_interval,
                  connection,
                  metadata
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
              `)
							.run(
								randomUUID(),
								device.name,
								protocol,
								device.enabled !== undefined ? (device.enabled ? 1 : 0) : 1,
								device.pollInterval || 5000,
								JSON.stringify(device.connection),
								device.slaveId ? JSON.stringify({ slaveId: device.slaveId }) : null,
							);
						EndpointDataPointModel.replaceInTransaction(db, Number(result.lastInsertRowid), protocol, points);
					}
				}
			}
		});

		// Import output config after the device transaction. EndpointOutputModel now
		// uses the shared direct SQLite helper and exposes an async API.
		if (config.output) {
			const existingOutput = await EndpointOutputModel.getOutput(protocol);

			if (!existingOutput) {
				await EndpointOutputModel.setOutput({
					protocol: protocol as 'modbus' | 'can' | 'opcua',
					socket_path: config.output.socketPath || config.output.socket_path,
					data_format: config.output.dataFormat || 'json',
					delimiter: config.output.delimiter || '\n',
					include_timestamp: config.output.includeTimestamp !== false,
					include_device_name: config.output.includeDeviceName !== false,
					logging: config.output.logging,
				});
			}
		}
	}
}
