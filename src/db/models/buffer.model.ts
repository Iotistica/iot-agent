import { getRustBufferStore, type NativeBufferStoreInstance } from '../../publish/napi/buffer-store';

export interface MessageBufferRecord {
  id?: number;
  endpoint_name: string;
  topic: string;
  qos: number;
  payload: string;
  msg_id?: string;
  is_critical?: number;
  status?: 'queued' | 'sending';
  lock_id?: string;
  locked_at?: Date;
  payload_bytes: number;
  retry_count: number;
  last_retry_at?: Date;
  next_retry_at?: Date;
  last_error?: string;
  created_at: Date;
  expires_at: Date;
  destination_id?: number;
  ttl_hours?: number;
}

export interface BufferStats {
  current_count: number;
  current_bytes: number;
  total_buffered: number;
  total_flushed: number;
  total_dropped: number;
  oldest_record_age_hours?: number;
}

export interface BufferAdmissionDecision {
  canAccept: boolean;
  current_count: number;
  current_bytes: number;
  max_records: number;
  max_bytes: number;
  projected_count: number;
  projected_bytes: number;
  exceeds_count: boolean;
  exceeds_bytes: boolean;
}

type MessageBufferRow = Omit<MessageBufferRecord, 'created_at' | 'expires_at' | 'locked_at' | 'last_retry_at' | 'next_retry_at'> & {
  created_at: string | Date;
  expires_at: string | Date;
  locked_at?: string | Date | null;
  last_retry_at?: string | Date | null;
  next_retry_at?: string | Date | null;
};

function native(): NativeBufferStoreInstance {
	const store = getRustBufferStore();
	if (!store) throw new Error('Native buffer store not initialized');
	return store;
}

function mapRow(row: MessageBufferRow): MessageBufferRecord {
	return {
		...row,
		created_at: new Date(row.created_at),
		expires_at: new Date(row.expires_at),
		locked_at: row.locked_at ? new Date(row.locked_at) : undefined,
		last_retry_at: row.last_retry_at ? new Date(row.last_retry_at) : undefined,
		next_retry_at: row.next_retry_at ? new Date(row.next_retry_at) : undefined,
	};
}

export class MessageBufferModel {
	static async enqueue(
		record: Omit<MessageBufferRecord, 'id' | 'created_at' | 'retry_count' | 'expires_at'>
	): Promise<number> {
		return native().enqueue(JSON.stringify({
			endpoint_name: record.endpoint_name,
			topic: record.topic,
			qos: record.qos,
			payload: record.payload,
			msg_id: record.msg_id ?? null,
			is_critical: record.is_critical ?? 0,
			payload_bytes: record.payload_bytes,
			destination_id: record.destination_id ?? null,
			ttl_hours: record.ttl_hours ?? null,
		}));
	}

	static async enqueueClaimed(
		record: Omit<MessageBufferRecord, 'id' | 'created_at' | 'retry_count' | 'expires_at' | 'status'>,
		lockId: string,
		lockedAt: Date = new Date(),
	): Promise<number> {
		return native().enqueueClaimed(
			JSON.stringify({
				endpoint_name: record.endpoint_name,
				topic: record.topic,
				qos: record.qos,
				payload: record.payload,
				msg_id: record.msg_id ?? null,
				is_critical: record.is_critical ?? 0,
				payload_bytes: record.payload_bytes,
				destination_id: record.destination_id ?? null,
				ttl_hours: record.ttl_hours ?? null,
			}),
			lockId,
			lockedAt.toISOString(),
		);
	}

	static async dequeueReady(
		limit: number = 100,
		_now: Date = new Date(),
		lockTimeoutMs: number = 15 * 60 * 1000,
		maxRetries?: number,
		scope?: { exact?: string; excludePrefix?: string; destinationId?: number; iotisticaOnly?: boolean },
	): Promise<MessageBufferRecord[]> {
		const json = await native().dequeueReady(
			limit,
			lockTimeoutMs,
			maxRetries ?? null,
			scope ? JSON.stringify(scope) : null,
		);
		return (JSON.parse(json) as MessageBufferRow[]).map(mapRow);
	}

	static async dequeueOldest(limit: number = 100): Promise<MessageBufferRecord[]> {
		return this.dequeueReady(limit);
	}

	static async canAcceptMessage(payloadBytes: number): Promise<BufferAdmissionDecision> {
		const json = await native().canAcceptMessage(payloadBytes);
		return JSON.parse(json) as BufferAdmissionDecision;
	}

	static async deleteByIds(ids: number[]): Promise<number> {
		return native().deleteByIds(JSON.stringify(ids));
	}

	static async markRetryFailed(id: number, error: string, nextRetryAt?: Date): Promise<void> {
		return native().markRetryFailed(id, error, nextRetryAt ? nextRetryAt.toISOString() : undefined);
	}

	static async deleteOldest(limit: number, preserveCriticalTopics: boolean = false): Promise<number> {
		return native().deleteOldest(limit, preserveCriticalTopics);
	}

	static async dropByIds(ids: number[]): Promise<number> {
		return native().dropByIds(JSON.stringify(ids));
	}

	static async incrementDropped(amount: number = 1): Promise<void> {
		return native().incrementDropped(amount);
	}

	static async getExplorerDestinationQueue(): Promise<{ count: number; bytes: number }> {
		const json = await native().getExplorerDestinationQueue();
		return JSON.parse(json) as { count: number; bytes: number };
	}

	static async getStats(): Promise<BufferStats> {
		const json = await native().getStats();
		return JSON.parse(json) as BufferStats;
	}

	static async cleanupExpired(maxRetries?: number, lockTimeoutMs: number = 15 * 60 * 1000): Promise<number> {
		return native().cleanupExpired(maxRetries ?? null, lockTimeoutMs);
	}

	static async clear(): Promise<void> {
		return native().clear();
	}

	static async getByEndpoint(endpointName: string, limit: number = 100): Promise<MessageBufferRecord[]> {
		const json = await native().getByEndpoint(endpointName, limit);
		return (JSON.parse(json) as MessageBufferRow[]).map(mapRow);
	}

	static async deleteByDestination(destinationId: number): Promise<number> {
		return native().deleteByDestination(destinationId);
	}

	static async getStatsByDestination(destinationId: number): Promise<{ count: number; bytes: number }> {
		const json = await native().getStatsByDestination(destinationId);
		return JSON.parse(json) as { count: number; bytes: number };
	}
}
