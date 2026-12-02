import { EventEmitter } from 'events';
import type { IPublishClient, IPublishPlugin, PublishBatchItem, Logger } from '../core/types.js';
import type {
  NativeMqttPublishEngine,
  MqttBrokerConfig,
  SubscriptionConfig,
  BatchPublishResult,
  ConnectionStatus,
} from '../../core/rust-mqtt-engine.js';
import { explorerMetrics } from '../core/explorer-metrics.js';

class RustMqttClient implements IPublishClient {
  constructor(
    private readonly engine: NativeMqttPublishEngine,
    private readonly destinationId: number,
    private readonly topicTemplate: string,
    private readonly clientId: string,
  ) {}

  async publish(
    topic: string,
    payload: string | Buffer,
    options?: { qos?: 0 | 1 | 2; destinationTopic?: string },
  ): Promise<void> {
    const targetTopic =
      typeof options?.destinationTopic === 'string' && options.destinationTopic.trim().length > 0
        ? options.destinationTopic.trim()
        : this.buildPublishTopic(topic);
    const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
    explorerMetrics.mqttSeen = true;
    try {
      await this.engine.publishRaw(this.destinationId, targetTopic, buf, options?.qos ?? 1);
      if ((options?.qos ?? 1) === 0) explorerMetrics.mqttCompletedQos0++;
      else explorerMetrics.mqttAcknowledgedMessages++;
    } catch (error) {
      explorerMetrics.mqttFailedMessages++;
      throw error;
    }
  }

  private buildPublishTopic(sourceTopic: string): string {
    const endpoint = sourceTopic.split('/').pop() || 'telemetry';
    return this.topicTemplate
      .replaceAll('{deviceId}', encodeURIComponent(this.clientId))
      .replaceAll('{endpoint}', encodeURIComponent(endpoint))
      .replaceAll('{topic}', sourceTopic)
      .replaceAll('{assetPath}', '');
  }

  isConnected(): boolean {
    const statuses = this.engine.getConnectionStatuses();
    const mine = statuses.find(s => s.destinationId === this.destinationId);
    return mine?.connected ?? false;
  }

  async connect(): Promise<void> {
    // Connection is managed by the engine — add_connection handles it
  }

  async disconnect(): Promise<void> {
    await this.engine.removeConnection(this.destinationId);
  }
}

export class RustMqttPublishPlugin extends EventEmitter implements IPublishPlugin {
  private running = false;
  private readonly client: RustMqttClient;

  constructor(
    private readonly engine: NativeMqttPublishEngine,
    private readonly brokerConfig: MqttBrokerConfig,
    private readonly logger?: Logger,
  ) {
    super();
    this.client = new RustMqttClient(
      engine,
      brokerConfig.destinationId,
      brokerConfig.topicTemplate,
      brokerConfig.clientId,
    );
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.logger?.info(`[RustMqtt] Starting connection to ${this.brokerConfig.destinationName}`);
    await this.engine.addConnection(this.brokerConfig);
    this.running = true;
    this.emit('started');
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.logger?.info(`[RustMqtt] Stopping connection to ${this.brokerConfig.destinationName}`);
    await this.engine.removeConnection(this.brokerConfig.destinationId);
    this.running = false;
    this.emit('stopped');
  }

  isRunning(): boolean {
    return this.running;
  }

  isConnected(): boolean {
    return this.client.isConnected();
  }

  async publish(
    topic: string,
    payload: string | Buffer,
    options?: { qos?: 0 | 1 | 2 },
  ): Promise<void> {
    await this.client.publish(topic, payload, options);
  }

  async publishBatch(batch: PublishBatchItem[]): Promise<void> {
    const MQTT_PUBLISH_CONCURRENCY = 8;
    const pending = new Set<Promise<void>>();
    let successCount = 0;
    let failureCount = 0;
    let eventLoopYieldCount = 0;

    for (const item of batch) {
      if (pending.size >= MQTT_PUBLISH_CONCURRENCY) {
        await Promise.race(Array.from(pending));

        eventLoopYieldCount++;
        if (eventLoopYieldCount % 50 === 0) {
          await new Promise(resolve => setImmediate(resolve));
        }
      }

      try {
        const task = Promise.resolve()
          .then(() => this.client.publish(item.topic, item.payload, item.options))
          .then(() => {
            successCount++;
            if ((item.options?.qos ?? 1) !== 0) {
              if (item.explorerReadingCount !== undefined) {
                explorerMetrics.mqttKnownLiveReadings += item.explorerReadingCount;
                explorerMetrics.mqttKnownLiveMessages++;
              } else {
                explorerMetrics.mqttUnknownLiveMessages++;
              }
            }
          })
          .catch(() => {
            failureCount++;
          })
          .finally(() => {
            pending.delete(task);
          });

        pending.add(task);
      } catch (_error) {
        failureCount++;
      }
    }

    await Promise.all(pending);

    if (failureCount > 0 && successCount === 0) {
      throw new Error(`Rust MQTT batch publish failed: all ${failureCount} items failed`);
    }
  }

  getEngine(): NativeMqttPublishEngine {
    return this.engine;
  }

  getDestinationId(): number {
    return this.brokerConfig.destinationId;
  }
}
