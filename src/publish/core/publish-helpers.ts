import { createJsonPayload, serializePayload } from '../../mqtt/manager.js';
import { agentTopic } from '../../mqtt/topics.js';
import type { DeviceConfig, DeviceStats, MqttConnection, Logger, CompressionInfo } from './types.js';
import { DeviceState } from './types.js';

export class HeartbeatManager {
	private timer: NodeJS.Timeout | null = null;

	constructor(
    private readonly config: DeviceConfig,
    private readonly mqttConnection: MqttConnection,
    private readonly deviceUuid: string,
    private readonly logger?: Logger,
	) {}

	start(getState: () => DeviceState, getStats: () => DeviceStats): void {
		this.stop();
		this.timer = setInterval(
			() => this.publish(getState, getStats),
			this.config.heartbeatTimeSec * 1000,
		);
		this.publish(getState, getStats);
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	private async publish(getState: () => DeviceState, getStats: () => DeviceStats): Promise<void> {
		if (!this.config.mqttHeartbeatTopic) return;
		if (getState() !== DeviceState.CONNECTED) return;
		if (!this.mqttConnection.isConnected()) return;

		const name = this.config.name || 'unknown';
		try {
			const topic = agentTopic(this.deviceUuid, 'endpoints', this.config.mqttHeartbeatTopic);
			const data = {
				endpoint: name,
				timestamp: new Date().toISOString(),
				state: getState(),
				stats: getStats(),
			};
			const msgIdGen = this.mqttConnection.getMessageIdGenerator?.();
			const mqttPayload = createJsonPayload(data, msgIdGen);
			await this.mqttConnection.publish(topic, serializePayload(mqttPayload), { qos: 0 });
			this.logger?.debug(`Published heartbeat for endpoint '${name}'`);
		} catch (err) {
			this.logger?.error(`Failed to publish heartbeat for endpoint '${name}'`, err);
		}
	}
}

export class PublishStats {
	readonly data: DeviceStats = {
		messagesReceived: 0,
		messagesPublished: 0,
		bytesReceived: 0,
		bytesPublished: 0,
		reconnectAttempts: 0,
	};

	recordPublish(messageCount: number, batchBytes: number): void {
		this.data.messagesPublished += messageCount;
		this.data.bytesPublished += batchBytes;
		this.data.lastPublishTime = new Date();
	}

	recordError(message: string): void {
		this.data.lastError = message;
		this.data.lastErrorTime = new Date();
	}

	recordConnected(): void {
		this.data.lastConnectedTime = new Date();
		this.data.reconnectAttempts = 0;
	}

	recordHeartbeat(): void {
		this.data.lastHeartbeatTime = new Date();
	}

	logPublishSuccess(
		messageCount: number,
		batchBytes: number,
		info: CompressionInfo,
		deviceName: string,
		logger?: Logger,
		extraContext?: Record<string, unknown>,
	): void {
		if (!logger) return;

		const destinations = Array.isArray(extraContext?.destinations) ? extraContext.destinations as string[] : [];
		const buffered = Array.isArray(extraContext?.buffered) ? extraContext.buffered as string[] : [];

		logger.info('Published batch', {
			source: deviceName,
			messages: messageCount,
			batchBytes,
			...(destinations.length > 0 && { destinations }),
			...(buffered.length > 0 && { buffered }),
			...(info.originalSize > info.compressedSize && { saved: `${info.ratio.toFixed(0)}%` }),
			...(info.isBaseline && { baseline: true }),
		});
	}
}
