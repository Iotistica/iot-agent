
/**
 * @deprecated Frame reassembly and batching replaced by NativeIpcConsumer
 * (modules/ipc/src/consumer.rs). Kept as fallback when the native addon is
 * not available. Remove once NativeIpcConsumer is proven stable in production.
 *
 * Owns the raw socket read buffer (frame reassembly) and the parsed message
 * batch.  Emits:
 *   'flush'         — batch should be published immediately
 *   'message-added' — one parsed message was accepted into the batch
 */

import { EventEmitter } from 'events';
import { activityMonitor } from './activity-monitor.js';
import type { DeviceConfig, Logger } from './types.js';

export class MessageBatcher extends EventEmitter {
	// Raw socket buffer — accumulates partial frames until a delimiter is seen
	private readBuffer: Buffer = Buffer.alloc(0);

	// Parsed-object batch (FIFO mode)
	private _messages: any[] = [];
	private _rawFrames: string[] = [];
	private _totalBytes = 0;
	private _firstMessageTime = Date.now();
	private _totalReceived = 0;  // lifetime counter (never reset)
	private _totalShed = 0;      // lifetime counter of messages dropped by backlog cap

	// Compaction mode: Map<metric, reading> — bounded by unique point count, no shedding.
	// When enabled, incoming frames are flattened into individual readings and upserted
	// by their metric key. Only the latest value per point is kept.
	private readonly compaction: boolean;
	private _compacted: Map<string, any> = new Map();
	private _compactedBytes: Map<string, number> = new Map();
	private _totalCompacted = 0; // lifetime counter of readings replaced by newer values

	private readonly delimiterRegex: RegExp;
	private readonly delimiterLiteral?: string;
	private readonly delimiterLiteralBytes?: Buffer;
	private readonly maxBacklog: number;

	constructor(
    private readonly config: DeviceConfig,
    private readonly maxMessages: number,
    private readonly maxBytes: number,
    private readonly logger?: Logger,
    maxBacklog = 500,
    compaction = false,
	) {
		super();
		this.maxBacklog = maxBacklog;
		this.compaction = compaction;
		if (!this.isAsciiSafe(config.eomDelimiter)) {
			throw new Error(`Invalid eom_delimiter: ${config.eomDelimiter}. Delimiter must be ASCII-safe.`);
		}
		if (config.eomDelimiter.length === 0) {
			throw new Error('Invalid eom_delimiter: delimiter must not be empty.');
		}
		if (this.isPlainDelimiter(config.eomDelimiter)) {
			this.delimiterLiteral = config.eomDelimiter;
			this.delimiterLiteralBytes = Buffer.from(config.eomDelimiter, 'ascii');
		}
		try {
			this.delimiterRegex = new RegExp(config.eomDelimiter);
		} catch {
			throw new Error(`Invalid eom_delimiter regex: ${config.eomDelimiter}`);
		}
	}

	get messages(): any[] {
		if (!this.compaction) return this._messages;
		const all = Array.from(this._compacted.values());
		if (this._messages.length > 0) all.push(...this._messages);
		return all;
	}
	get totalBytes(): number { return this._totalBytes; }
	get firstMessageTime(): number { return this._firstMessageTime; }
	get messageCount(): number { return this.compaction ? this._compacted.size + this._messages.length : this._messages.length; }
	get totalReceived(): number { return this._totalReceived; }
	get totalShed(): number { return this._totalShed; }
	get totalCompacted(): number { return this._totalCompacted; }


	/** Called by EndpointConnection whenever data arrives on the socket. */
	appendData(data: Buffer): void {
		const deviceName = this.config.name || 'unknown';

		if (this.readBuffer.length + data.length > this.config.bufferCapacity) {
			this.logger?.error(
				`Buffer capacity exceeded for '${deviceName}' ` +
        `(current: ${this.readBuffer.length}, incoming: ${data.length}, max: ${this.config.bufferCapacity}). ` +
        `Discarding buffer — check delimiter or message size.`,
			);
			// Drop accumulated partial state, then treat incoming bytes as a fresh segment.
			this.readBuffer = Buffer.alloc(0);
			if (data.length > this.config.bufferCapacity) {
				this.logger?.error(`Single chunk exceeds capacity (${data.length}), discarding`);
				return;
			}
			this.readBuffer = data;
			this.parseFrames();
			return;
		}

		if (this.readBuffer.length === 0) {
			this.readBuffer = data;
		} else {
			const merged = Buffer.allocUnsafe(this.readBuffer.length + data.length);
			this.readBuffer.copy(merged, 0);
			data.copy(merged, this.readBuffer.length);
			this.readBuffer = merged;
		}

		this.parseFrames();
	}

	take(): { messages: any[]; totalBytes: number; messageCount: number; rawFrames?: string[] } {
		if (this.compaction) {
			const messages = Array.from(this._compacted.values());
			if (this._messages.length > 0) messages.push(...this._messages);
			const snapshot = { messages, totalBytes: this._totalBytes, messageCount: messages.length };
			this._compacted.clear();
			this._compactedBytes.clear();
			this._messages = [];
			this._rawFrames = [];
			this._totalBytes = 0;
			this._firstMessageTime = Date.now();
			return snapshot;
		}
		const snapshot = { messages: this._messages, totalBytes: this._totalBytes, messageCount: this._messages.length, rawFrames: this._rawFrames };
		this._messages = [];
		this._rawFrames = [];
		this._totalBytes = 0;
		this._firstMessageTime = Date.now();
		return snapshot;
	}

	takeUpTo(limit: number): { messages: any[]; totalBytes: number; messageCount: number; rawFrames?: string[] } {
		if (this.compaction) {
			const totalCount = this._compacted.size + this._messages.length;
			if (totalCount <= limit) return this.take();
			const taken: any[] = [];
			let takenBytes = 0;
			for (const [key, reading] of this._compacted) {
				if (taken.length >= limit) break;
				taken.push(reading);
				takenBytes += this._compactedBytes.get(key) ?? 0;
				this._compacted.delete(key);
				this._compactedBytes.delete(key);
			}
			while (taken.length < limit && this._messages.length > 0) {
				taken.push(this._messages.shift());
				takenBytes += 250;
			}
			this._totalBytes = Math.max(0, this._totalBytes - takenBytes);
			return { messages: taken, totalBytes: takenBytes, messageCount: taken.length };
		}
		if (this._messages.length <= limit) return this.take();
		const taken = this._messages.splice(0, limit);
		const takenRaw = this._rawFrames.splice(0, limit);
		const ratio = taken.length / (taken.length + this._messages.length);
		const takenBytes = Math.round(this._totalBytes * ratio);
		this._totalBytes -= takenBytes;
		return { messages: taken, totalBytes: takenBytes, messageCount: taken.length, rawFrames: takenRaw };
	}

	reset(): void {
		this._messages.length = 0;
		this._rawFrames.length = 0;
		if (this.compaction) {
			this._compacted.clear();
			this._compactedBytes.clear();
		}
		this._totalBytes = 0;
		this._firstMessageTime = Date.now();
	}

	/**
	 * Clears the raw socket read buffer — call when the underlying connection
	 * drops (not on every reset()), so a partial frame left over from the old
	 * connection can never be silently concatenated with bytes from a new one
	 * after reconnect. Without this, a connection dropped mid-message (e.g.
	 * the IPC server's backpressure handling destroying the socket) leaves
	 * its partial bytes sitting in readBuffer; the next complete message
	 * after reconnect then gets prefixed with that stale fragment and fails
	 * to parse as JSON. Distinct from reset() (parsed-message batch state
	 * only) since clearing readBuffer mid-stream on a still-healthy
	 * connection would wrongly discard a frame that's simply still arriving
	 * in pieces.
	 */
	resetReadBuffer(): void {
		this.readBuffer = Buffer.alloc(0);
	}


	private isPlainDelimiter(pattern: string): boolean {
		// Fast-path only literal delimiters with no regex metacharacters.
		return !/[\\^$.*+?()[\]{}|]/.test(pattern);
	}

	private isAsciiSafe(value: string): boolean {
		for (let i = 0; i < value.length; i += 1) {
			if (value.charCodeAt(i) > 0x7f) {
				return false;
			}
		}
		return true;
	}

	private parseFrames(): void {
		if (this.delimiterLiteralBytes) {
			this.parseFramesWithLiteralDelimiter(this.delimiterLiteralBytes);
			return;
		}

		const str = this.readBuffer.toString('utf8');

		const parts = str.split(this.delimiterRegex);
		const tail = parts.length > 0 ? parts[parts.length - 1] : str;
		if (Buffer.byteLength(tail, 'utf8') > this.config.bufferCapacity) {
			this.logger?.error(
				`Incomplete frame exceeds capacity for '${this.config.name || 'unknown'}'. Discarding.`,
			);
			this.readBuffer = Buffer.alloc(0);
		} else {
			this.readBuffer = Buffer.from(tail, 'utf8');
		}

		for (let i = 0; i < parts.length - 1; i++) {
			if (parts[i].length > 0) this.addMessage(parts[i]);
		}
	}

	private parseFramesWithLiteralDelimiter(delimiter: Buffer): void {
		let scanIndex = 0;
		let delimIndex = this.readBuffer.indexOf(delimiter, scanIndex);

		while (delimIndex !== -1) {
			const frameBytes = this.readBuffer.subarray(scanIndex, delimIndex);
			if (frameBytes.length > 0) this.addMessage(frameBytes.toString('utf8'));
			scanIndex = delimIndex + delimiter.length;
			delimIndex = this.readBuffer.indexOf(delimiter, scanIndex);
		}

		// No delimiter found: keep buffered bytes untouched.
		if (scanIndex === 0) return;

		const tail = this.readBuffer.subarray(scanIndex);
		if (tail.length > this.config.bufferCapacity) {
			this.logger?.error(
				`Incomplete frame exceeds capacity for '${this.config.name || 'unknown'}'. Discarding.`,
			);
			this.readBuffer = Buffer.alloc(0);
			return;
		}

		// Copy tail to avoid retaining references to already-processed bytes.
		this.readBuffer = tail.length > 0 ? Buffer.from(tail) : Buffer.alloc(0);
	}

	private addMessage(raw: string): void {
		const deviceName = this.config.name || 'unknown';
		const byteLen = Buffer.byteLength(raw, 'utf8');

		if (byteLen > this.config.bufferCapacity) {
			this.logger?.error(`Message size exceeds capacity for '${deviceName}', discarding`);
			return;
		}

		let parsed: any;

		try {
			parsed = JSON.parse(raw);
		} catch (err) {
			const error = err instanceof Error
				? err.message
				: String(err);

			const match = error.match(/position\s+(\d+)/i);
			const position = match ? Number(match[1]) : -1;

			const context = position >= 0
				? raw.slice(
					Math.max(0, position - 100),
					Math.min(raw.length, position + 100)
				)
				: '';

			const errorChar = position >= 0
				? raw.charCodeAt(position)
				: -1;

			this.logger?.warn(
				`JSON parse failed for '${deviceName}': ${error}` +
				` | frameBytes=${byteLen}` +
				` | errorPosition=${position}` +
				` | errorChar=${errorChar}` +
				` | context=${JSON.stringify(context)}`
			);

			return;
		}

		// A control frame (see SocketServer.sendControl()) — not a device
		// reading. Route it out-of-band instead of feeding it into the batch,
		// where it would otherwise be published as bogus telemetry and fed to
		// schema drift as a malformed message.
		if (parsed && typeof parsed === 'object' && parsed.__control) {
			// TEMPORARY diagnostic — see issue #17 follow-up investigation.
			this.logger?.debug(`[SCHEMA_DECLARE_DIAG] batcher routing control frame: ${parsed.__control}`);
			this.emit(parsed.__control, parsed);
			return;
		}

		if (this.compaction) {
			this.addCompacted(parsed, byteLen, deviceName);
			return;
		}

		if (this._messages.length === 0) this._firstMessageTime = Date.now();
		this._messages.push(parsed);
		this._rawFrames.push(raw);
		this._totalBytes += byteLen;
		this._totalReceived++;
		this.emit('message-added');

		// Backlog cap: shed oldest messages to prevent unbounded heap growth.
		// This triggers when the publish cycle can't keep up with the production
		// rate — the flush fires but gets skipped because a cycle is running,
		// so messages accumulate. Without this, the heap grows until OOM.
		if (this._messages.length > this.maxBacklog) {
			const target = Math.floor(this.maxBacklog * 0.8);
			const dropCount = this._messages.length - target;
			const dropped = this._messages.splice(0, dropCount);
			this._rawFrames.splice(0, dropCount);
			const droppedBytes = dropped.reduce(
				(sum, msg) => sum + (typeof msg === 'string' ? Buffer.byteLength(msg, 'utf8') : 250),
				0,
			);
			this._totalBytes = Math.max(0, this._totalBytes - droppedBytes);
			this._totalShed += dropCount;
			activityMonitor.recordShedFrames(dropCount);
			const droppedReadings = dropped.reduce(
				(sum, msg: any) => sum + (Array.isArray(msg?.readings) ? msg.readings.length : 1), 0);
			activityMonitor.recordShedReadings(droppedReadings);
			this.logger?.warn(
				`[Backlog] Shed ${dropCount} oldest messages for '${deviceName}' ` +
				`(backlog was ${this._messages.length + dropCount}, capped to ${this._messages.length}, ` +
				`lifetime shed: ${this._totalShed})`,
			);
		}

		// Safety: force flush if batch grows past hard limits
		if (this._messages.length >= this.maxMessages || this._totalBytes >= this.maxBytes) {
			this.logger?.debug(
				`Batch safety limit reached for '${deviceName}' ` +
				`(${this._messages.length} msgs / ${(this._totalBytes / (1024 * 1024)).toFixed(1)} MB). Force flushing.`,
			);
			this.emit('flush');
			return;
		}

		const bufferSize = this.config.bufferSize ?? 0;
		const bufferTimeMs = this.config.bufferTimeMs ?? 0;

		// No buffering configured → publish immediately
		if (bufferSize <= 0 && bufferTimeMs <= 0) {
			this.emit('flush');
			return;
		}

		// Size-based flush (timer-based flush is driven by the manager's interval)
		if (bufferSize > 0 && this._messages.length >= bufferSize) {
			this.emit('flush');
		}
	}

	private addCompacted(parsed: any, byteLen: number, deviceName: string): void {
		const readings: any[] = Array.isArray(parsed.readings) ? parsed.readings : [parsed];
		const perReadingBytes = Math.max(1, Math.floor(byteLen / readings.length));
		let added = false;

		for (const reading of readings) {
			const key = this.compactionKey(reading);
			if (key === null) {
				this._messages.push(reading);
				this._totalBytes += perReadingBytes;
				this._totalReceived++;
				added = true;
				continue;
			}

			const prevBytes = this._compactedBytes.get(key);
			if (prevBytes !== undefined) {
				this._totalBytes -= prevBytes;
				this._totalCompacted++;
			}

			if (this._compacted.size === 0 && this._messages.length === 0) {
				this._firstMessageTime = Date.now();
			}
			this._compacted.set(key, reading);
			this._compactedBytes.set(key, perReadingBytes);
			this._totalBytes += perReadingBytes;
			this._totalReceived++;
			added = true;
		}

		if (added) this.emit('message-added');

		const count = this._compacted.size + this._messages.length;
		if (count >= this.maxMessages || this._totalBytes >= this.maxBytes) {
			this.emit('flush');
			return;
		}

		const bufferSize = this.config.bufferSize ?? 0;
		const bufferTimeMs = this.config.bufferTimeMs ?? 0;
		if (bufferSize <= 0 && bufferTimeMs <= 0) {
			this.emit('flush');
			return;
		}
		if (bufferSize > 0 && count >= bufferSize) {
			this.emit('flush');
		}
	}

	private compactionKey(reading: any): string | null {
		if (typeof reading.metric === 'string') return reading.metric;
		if (typeof reading.name === 'string') return reading.name;
		if (typeof reading.id === 'string') return reading.id;
		return null;
	}
}
