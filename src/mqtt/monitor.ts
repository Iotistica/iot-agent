import mqtt, { type MqttClient } from 'mqtt';
import { EventEmitter } from 'events';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface JSONSchema {
  type: string;
  properties?: Record<string, JSONSchema>;
  items?: JSONSchema;
}

class SchemaGenerator {
	private static getObjectType(obj: any): string {
		let type: string = typeof obj;
		if (type === 'object') {
			if (Array.isArray(obj)) {
				type = 'array';
			} else if (obj === null) {
				type = 'null';
			}
		}
		return type;
	}

	private static handleArray(obj: any[]): JSONSchema {
		const schema: JSONSchema = { type: 'array' };

		if (obj.length === 0) return schema;

		let arrayType: string | undefined;
		let multipleTypes = false;
		let itemsSchema: any;

		for (let i = 0; i < obj.length; i++) {
			const elementSchema = this.generateSchema(obj[i]);
			const elementType = elementSchema.type;

			if (i > 0 && elementType !== arrayType) {
				multipleTypes = true;
				break;
			} else {
				arrayType = elementType;
				if (elementType === 'object') {
					if (!itemsSchema) {
						itemsSchema = elementSchema;
					} else {
						const keys = Object.keys(elementSchema.properties || {});
						keys.forEach(key => {
							if (!itemsSchema.properties![key]) {
                itemsSchema.properties![key] = elementSchema.properties![key];
							}
						});
					}
				} else {
					itemsSchema = this.generateSchema(obj[i]);
				}
			}
		}

		if (!multipleTypes && arrayType) {
			schema.items = itemsSchema;
		}

		return schema;
	}

	private static handleObject(obj: Record<string, any>): JSONSchema {
		const schema: JSONSchema = {
			type: 'object',
			properties: Object.create(null)
		};

		for (const [key, value] of Object.entries(obj)) {
      schema.properties![key] = this.generateSchema(value);
		}

		return schema;
	}

	static generateSchema(obj: any): JSONSchema {
		const type = this.getObjectType(obj);

		switch (type) {
			case 'object':
				return this.handleObject(obj);
			case 'array':
				return this.handleArray(obj);
			default:
				return { type };
		}
	}
}

export interface TopicNode {
  name: string;
  fullTopic: string;
  count: number;
  bytes: number;
  lastMessage: string | null;
  lastMessageAt: number | null;
  messageType: 'json' | 'string' | 'binary';
  /** True when lastMessage was cut at MAX_MESSAGE_SIZE and isn't the full payload. */
  truncated: boolean;
  retain: boolean;
  qos: number;
  /** Inferred from the latest JSON payload; descriptive, not a validation contract. */
  schema?: JSONSchema;
  children: Record<string, TopicNode>;
}

export interface BrokerMetrics {
  connected: boolean;
  version: string;
  clients: {
    connected: number;
    total: number;
    maximum: number;
  };
  messages: {
    received: number;
    sent: number;
    stored: number;
  };
  bytes: {
    received: number;
    sent: number;
  };
  subscriptions: number;
  retainedMessages: number;
  uptime: number;
  messageRateIn: number;   // msgs/s received (5s rolling)
  messageRateOut: number;  // msgs/s sent (5s rolling)
  throughputIn: number;    // KB/s received (5s rolling)
  throughputOut: number;   // KB/s sent (5s rolling)
}

export interface BrokerStatus {
  connected: boolean;
  topicCount: number;
  messageCount: number;
  monitoringTopics: string[];
}

interface RateSample {
  ts: number;
  messagesReceived: number;
  messagesSent: number;
  bytesReceived: number;
  bytesSent: number;
}

export interface TopicHistoryEntry {
  id: number;
  ts: number;
  bytes: number;          // full original payload size, pre-truncation
  qos: number;
  retain: boolean;
  messageType: 'json' | 'string' | 'binary';
  truncated: boolean;     // true if `text` is cut short of the full payload
  text: string;           // bounded to MAX_HISTORY_ENTRY_SIZE
}

// ── Constants ─────────────────────────────────────────────────────────────────

const MAX_MESSAGE_SIZE = 256 * 1024; // truncate stored payload at 256KB
const RATE_SAMPLE_INTERVAL = 5000;   // sample rates every 5s
const MAX_RATE_SAMPLES = 12;         // keep 1 minute of samples
const MONITOR_CLIENT_ID = `iotistica-monitor-${Math.random().toString(36).slice(2, 8)}`;

// History is only tracked for topics the admin UI has actually selected
// (lazy/LRU), not for every topic the monitor's `#` firehose sees — an
// always-on ring buffer per topic would be unbounded (the monitor sees
// every topic on the broker, with no upstream throttle on message rate).
const MAX_WATCHED_TOPICS = 20;        // LRU-evicted
const MAX_HISTORY_PER_TOPIC = 150;
const MAX_HISTORY_ENTRY_SIZE = 32 * 1024; // tighter than MAX_MESSAGE_SIZE — this cost multiplies by up to 150 entries x 20 topics

// ── BrokerMonitorService ───────────────────────────────────────────────────────

export interface BrokerMonitorConfig {
	url: string;
	username?: string;
	password?: string;
	topicFilter?: string;
}

export class BrokerMonitorService extends EventEmitter {
	private client: MqttClient | null = null;
	private topicTree: Record<string, TopicNode> = {};
	private sysData: Record<string, string> = {};
	private totalTopics = 0;
	private totalMessages = 0;
	private rateSamples: RateSample[] = [];
	private rateTimer: NodeJS.Timeout | null = null;
	private _connected = false;
	private watchedTopics = new Map<string, true>();
	private historyByTopic = new Map<string, TopicHistoryEntry[]>();
	private nextHistoryId = 1;
	private brokerUrl: string;
	private username: string;
	private password: string;
	private topicFilter: string[];

	constructor(config?: BrokerMonitorConfig) {
		super();
		this.brokerUrl = config?.url ?? process.env.LOCAL_MQTT_URL ?? process.env.MQTT_BROKER_URL ?? 'mqtt://localhost:1883';
		this.username  = config?.username ?? process.env.MQTT_USERNAME ?? '';
		this.password  = config?.password ?? process.env.MQTT_PASSWORD ?? '';
		this.topicFilter = config?.topicFilter
			? config.topicFilter.split(',').map(t => t.trim()).filter(Boolean)
			: ['#'];
	}

	/** @deprecated Use BrokerMonitorRegistry.getActiveMonitor() instead. */
	static getInstance(): BrokerMonitorService {
		return BrokerMonitorRegistry.getActiveMonitor();
	}

	// ── Lifecycle ────────────────────────────────────────────────────────────────

	start(): void {
		if (this.client) return;

		const options: mqtt.IClientOptions = {
			clientId: MONITOR_CLIENT_ID,
			clean: true,
			reconnectPeriod: 5000,
			connectTimeout: 10000,
			...(this.username ? { username: this.username, password: this.password } : {}),
		};

		this.client = mqtt.connect(this.brokerUrl, options);

		this.client.on('connect', () => {
			this._connected = true;
			this.client!.subscribe([...this.topicFilter, '$SYS/#'], { qos: 0 }, () => {});
			this.emit('connect');
		});

		this.client.on('disconnect', () => {
			this._connected = false;
		});

		this.client.on('error', () => {
			this._connected = false;
		});

		this.client.on('offline', () => {
			this._connected = false;
		});

		this.client.on('message', (topic, payload, packet) => {
			this.handleMessage(topic, payload, packet);
		});

		this.rateTimer = setInterval(() => this.sampleRates(), RATE_SAMPLE_INTERVAL);
	}

	stop(): void {
		if (this.rateTimer) { clearInterval(this.rateTimer); this.rateTimer = null; }
		this.client?.end(true);
		this.client = null;
		this._connected = false;
	}

	// ── Message handling ──────────────────────────────────────────────────────────

	private handleMessage(topic: string, payload: Buffer, packet: any): void {
		if (topic.startsWith('$SYS/')) {
			this.sysData[topic] = payload.toString('utf8');
			return;
		}
		// Skip our own monitor client's messages
		if (topic.startsWith(`$`)) return;

		const { text, type, truncated, schema } = this.decodePayload(payload);
		this.upsertTopic(topic, text, type, truncated, payload.length, packet, schema);
		if (this.watchedTopics.has(topic)) this.recordHistory(topic, text, type, truncated, payload.length, packet);
		this.totalMessages++;
	}

	private decodePayload(payload: Buffer): { text: string; type: 'json' | 'string' | 'binary'; truncated: boolean; schema?: JSONSchema } {
		if (payload.length === 0) return { text: '', type: 'string', truncated: false };

		const truncated = payload.length > MAX_MESSAGE_SIZE;
		const sample = truncated ? payload.slice(0, MAX_MESSAGE_SIZE) : payload;
		const str = sample.toString('utf8');

		// Classify using the FULL payload, not the truncated sample — a valid JSON
		// message larger than MAX_MESSAGE_SIZE would otherwise have its closing
		// braces cut off, fail JSON.parse on the sample alone, and get silently
		// misclassified as 'string' (losing pretty-print/syntax highlight even
		// though the message genuinely is JSON). The displayed/stored text is
		// still bounded to the sample — only classification sees the full buffer.
		const fullStr = truncated ? payload.toString('utf8') : str;
		try {
			const value = JSON.parse(fullStr);
			// Bound inference to payloads we can store in full.
			let schema: JSONSchema | undefined;
			if (!truncated) {
				try { schema = SchemaGenerator.generateSchema(value); } catch { /* Deep JSON may exceed the recursion limit. */ }
			}
			return { text: str, type: 'json', truncated, schema };
		} catch { /* not JSON */ }

		// Printable string check
		const isPrintable = [...str].every(c => {
			const cp = c.charCodeAt(0);
			return cp >= 0x09 && cp <= 0x7e || cp >= 0x80;
		});
		if (isPrintable) return { text: str, type: 'string', truncated };

		return { text: `<binary ${payload.length}B>`, type: 'binary', truncated: false };
	}

	private upsertTopic(
		topic: string,
		message: string,
		messageType: 'json' | 'string' | 'binary',
		truncated: boolean,
		bytes: number,
		packet: any,
		schema?: JSONSchema,
	): void {
		const parts = topic.split('/');
		let node = this.topicTree;
		let fullPath = '';

		for (let i = 0; i < parts.length; i++) {
			const part = parts[i];
			fullPath = fullPath ? `${fullPath}/${part}` : part;

			if (!node[part]) {
				node[part] = {
					name: part,
					fullTopic: fullPath,
					count: 0,
					bytes: 0,
					lastMessage: null,
					lastMessageAt: null,
					messageType: 'string',
					truncated: false,
					retain: false,
					qos: 0,
					children: {},
				};
				if (i === parts.length - 1) this.totalTopics++;
			}

			const current = node[part];
			if (i === parts.length - 1) {
				current.count++;
				current.bytes += bytes;
				current.lastMessage = message;
				current.lastMessageAt = Date.now();
				current.messageType = messageType;
				current.schema = schema;
				current.truncated = truncated;
				current.retain = packet.retain ?? false;
				current.qos = packet.qos ?? 0;
			}

			node = current.children;
		}
	}

	private recordHistory(
		topic: string,
		text: string,
		type: 'json' | 'string' | 'binary',
		truncated: boolean,
		bytes: number,
		packet: any,
	): void {
		const bucket = this.historyByTopic.get(topic);
		if (!bucket) return; // not watched

		const bounded = text.length > MAX_HISTORY_ENTRY_SIZE ? text.slice(0, MAX_HISTORY_ENTRY_SIZE) : text;
		bucket.push({
			id: this.nextHistoryId++,
			ts: Date.now(),
			bytes,
			qos: packet.qos ?? 0,
			retain: packet.retain ?? false,
			messageType: type,
			truncated: truncated || bounded.length < text.length,
			text: bounded,
		});
		if (bucket.length > MAX_HISTORY_PER_TOPIC) bucket.splice(0, bucket.length - MAX_HISTORY_PER_TOPIC);
	}

	// ── Rate sampling ─────────────────────────────────────────────────────────────

	private sampleRates(): void {
		const received = parseInt(this.sysData['$SYS/broker/messages/received'] ?? '0', 10);
		const sent     = parseInt(this.sysData['$SYS/broker/messages/sent'] ?? '0', 10);
		const bytesIn  = parseInt(this.sysData['$SYS/broker/bytes/received'] ?? '0', 10);
		const bytesOut = parseInt(this.sysData['$SYS/broker/bytes/sent'] ?? '0', 10);

		this.rateSamples.push({ ts: Date.now(), messagesReceived: received, messagesSent: sent, bytesReceived: bytesIn, bytesSent: bytesOut });
		if (this.rateSamples.length > MAX_RATE_SAMPLES) this.rateSamples.shift();
	}

	private calcRate(getter: (s: RateSample) => number): number {
		if (this.rateSamples.length < 2) return 0;
		const oldest = this.rateSamples[0];
		const newest = this.rateSamples[this.rateSamples.length - 1];
		const dt = (newest.ts - oldest.ts) / 1000;
		if (dt <= 0) return 0;
		return Math.max(0, (getter(newest) - getter(oldest)) / dt);
	}

	// ── Public API ────────────────────────────────────────────────────────────────

	getStatus(): BrokerStatus {
		return {
			connected: this._connected,
			topicCount: this.totalTopics,
			messageCount: this.totalMessages,
			monitoringTopics: [...this.topicFilter, '$SYS/#'],
		};
	}

	getMetrics(): BrokerMetrics {
		const sys = this.sysData;
		return {
			connected: this._connected,
			version: sys['$SYS/broker/version'] ?? '',
			clients: {
				connected:  parseInt(sys['$SYS/broker/clients/connected']  ?? '0', 10),
				total:      parseInt(sys['$SYS/broker/clients/total']       ?? '0', 10),
				maximum:    parseInt(sys['$SYS/broker/clients/maximum']     ?? '0', 10),
			},
			messages: {
				received: parseInt(sys['$SYS/broker/messages/received'] ?? '0', 10),
				sent:     parseInt(sys['$SYS/broker/messages/sent']     ?? '0', 10),
				stored:   parseInt(sys['$SYS/broker/messages/stored']   ?? '0', 10),
			},
			bytes: {
				received: parseInt(sys['$SYS/broker/bytes/received'] ?? '0', 10),
				sent:     parseInt(sys['$SYS/broker/bytes/sent']     ?? '0', 10),
			},
			subscriptions:    parseInt(sys['$SYS/broker/subscriptions/count'] ?? '0', 10),
			retainedMessages: parseInt(sys["$SYS/broker/retained messages/count"] ?? '0', 10),
			uptime:           parseInt(sys['$SYS/broker/uptime'] ?? '0', 10),
			messageRateIn:    Math.round(this.calcRate(s => s.messagesReceived) * 10) / 10,
			messageRateOut:   Math.round(this.calcRate(s => s.messagesSent) * 10) / 10,
			throughputIn:     Math.round(this.calcRate(s => s.bytesReceived) / 1024 * 10) / 10,
			throughputOut:    Math.round(this.calcRate(s => s.bytesSent) / 1024 * 10) / 10,
		};
	}

	getTopicTree(): Record<string, TopicNode> {
		return this.topicTree;
	}

	reconfigure(url: string, username: string, password: string): void {
		this.brokerUrl = url;
		this.username  = username;
		this.password  = password;
		this.stop();
		this.start();
	}

	updateCredentials(username: string, password: string): void {
		this.username = username;
		this.password = password;
		this.stop();
		this.start();
	}

	getTopics(): Array<Omit<TopicNode, 'children'> & { children?: never }> {
		const result: Array<Omit<TopicNode, 'children'>> = [];
		const walk = (nodes: Record<string, TopicNode>) => {
			for (const node of Object.values(nodes)) {
				// Only include leaf nodes (actual topics with messages)
				if (node.count > 0) {
					const { children: _c, ...flat } = node;
					result.push(flat);
				}
				walk(node.children);
			}
		};
		walk(this.topicTree);
		return result.sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));
	}

	// ── Topic history (lazy/LRU — see MAX_WATCHED_TOPICS) ──────────────────────────

	/**
	 * Starts tracking history for this topic (idempotent; bumps LRU recency on
	 * repeat calls). Called whenever the admin UI selects a topic, not only when
	 * the History tab is opened, so a backlog has already accumulated by the
	 * time an operator checks it after viewing Points/Raw JSON for a while.
	 */
	watchTopic(fullTopic: string): void {
		if (this.watchedTopics.has(fullTopic)) {
			this.watchedTopics.delete(fullTopic);
			this.watchedTopics.set(fullTopic, true);
			return;
		}
		this.watchedTopics.set(fullTopic, true);
		if (!this.historyByTopic.has(fullTopic)) this.historyByTopic.set(fullTopic, []);
		if (this.watchedTopics.size > MAX_WATCHED_TOPICS) {
			const oldest = this.watchedTopics.keys().next().value as string;
			this.watchedTopics.delete(oldest);
			this.historyByTopic.delete(oldest); // free memory immediately, not just stop appending
		}
	}

	unwatchTopic(fullTopic: string): void {
		this.watchedTopics.delete(fullTopic);
		this.historyByTopic.delete(fullTopic);
	}

	/** Newest-first. Empty if the topic was never watched (or was evicted). */
	getHistory(fullTopic: string): TopicHistoryEntry[] {
		return (this.historyByTopic.get(fullTopic) ?? []).slice().reverse();
	}

	getHistoryEntry(fullTopic: string, id: number): TopicHistoryEntry | undefined {
		return this.historyByTopic.get(fullTopic)?.find(e => e.id === id);
	}
}

// ── BrokerMonitorRegistry ────────────────────────────────────────────────────
// Holds the single active monitor instance and the ID of the broker it's
// connected to. switchTo() stops the current monitor and starts a fresh one.

import { MqttBrokerModel, type MqttBroker } from '../db/models/mqtt-broker.model.js';

export class BrokerMonitorRegistry {
	private static activeMonitor: BrokerMonitorService | null = null;
	private static activeBrokerId: number | null = null;

	static getActiveMonitor(): BrokerMonitorService {
		if (!BrokerMonitorRegistry.activeMonitor) {
			BrokerMonitorRegistry.activeMonitor = new BrokerMonitorService();
		}
		return BrokerMonitorRegistry.activeMonitor;
	}

	static getActiveBrokerId(): number | null {
		return BrokerMonitorRegistry.activeBrokerId;
	}

	static getActiveBroker(): MqttBroker | null {
		if (BrokerMonitorRegistry.activeBrokerId == null) return null;
		return MqttBrokerModel.getById(BrokerMonitorRegistry.activeBrokerId);
	}

	static switchTo(brokerId: number): BrokerMonitorService {
		const broker = MqttBrokerModel.getById(brokerId);
		if (!broker) throw new Error(`Broker ${brokerId} not found`);

		if (BrokerMonitorRegistry.activeMonitor) {
			BrokerMonitorRegistry.activeMonitor.stop();
		}

		const url = broker.url;
		// null = never configured by user → fall back to env vars for local broker
		// empty string = user explicitly cleared credentials → no auth
		const username = broker.username !== null
			? (broker.username || undefined)
			: (broker.isLocal ? (process.env.MQTT_USERNAME || undefined) : undefined);
		const password = broker.password !== null
			? (broker.password || undefined)
			: (broker.isLocal ? (process.env.MQTT_PASSWORD || undefined) : undefined);

		const monitor = new BrokerMonitorService({ url, username, password, topicFilter: broker.topicFilter ?? undefined });
		monitor.start();

		BrokerMonitorRegistry.activeMonitor = monitor;
		BrokerMonitorRegistry.activeBrokerId = broker.id;
		return monitor;
	}

	static reconfigureActive(url: string, username: string, password: string): void {
		const monitor = BrokerMonitorRegistry.getActiveMonitor();
		monitor.reconfigure(url, username, password);
	}
}
