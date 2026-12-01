import { EventEmitter } from 'events';
import type { IPublishClient, IPublishPlugin, PublishBatchItem, Logger } from './types.js';

type EventSource = { on(event: string, listener: (...args: any[]) => void): any; off(event: string, listener: (...args: any[]) => void): any };

function isEventSource(obj: unknown): obj is EventSource {
	return typeof obj === 'object' && obj !== null && typeof (obj as any).on === 'function' && typeof (obj as any).off === 'function';
}

export class BasePublishPlugin extends EventEmitter implements IPublishPlugin {
	protected running = false;
	private connectRelay?: () => void;

	constructor(
    protected readonly client: IPublishClient,
    protected readonly logger?: Logger,
	) {
		super();
	}

	async start(): Promise<void> {
		if (this.running) {
			return;
		}

		this.logger?.info('Starting publish plugin');
		if (this.client.connect && !this.client.isConnected()) {
			await this.client.connect();
		}

		if (isEventSource(this.client)) {
			this.connectRelay = () => this.emit('connect');
			this.client.on('connect', this.connectRelay);
		}

		this.running = true;
		this.logger?.info('Publish plugin started');
		this.emit('started');
	}

	async stop(): Promise<void> {
		this.logger?.info('Stopping publish plugin');

		if (this.connectRelay && isEventSource(this.client)) {
			this.client.off('connect', this.connectRelay);
			this.connectRelay = undefined;
		}

		if (this.client.disconnect) {
			await this.client.disconnect();
		}

		if (!this.running) {
			return;
		}

		this.running = false;
		this.emit('stopped');
	}

	isRunning(): boolean {
		return this.running;
	}

	isConnected(): boolean {
		return this.client.isConnected();
	}

	async publish(topic: string, payload: string | Buffer, options?: { qos?: 0 | 1 | 2 }): Promise<void> {
		await this.client.publish(topic, payload, options);
	}

	async publishBatch(batch: PublishBatchItem[]): Promise<void> {
		for (const item of batch) {
			await this.client.publish(item.topic, item.payload, item.options);
		}
	}
}
