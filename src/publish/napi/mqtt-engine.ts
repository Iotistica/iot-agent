import * as path from 'path';

export interface MqttBrokerConfig {
  destinationId: number;
  destinationName: string;
  host: string;
  port: number;
  protocol: string;
  path?: string;
  clientId: string;
  username?: string;
  password?: string;
  topicTemplate: string;
  ca?: string;
  cert?: string;
  key?: string;
  rejectUnauthorized?: boolean;
  maxInflight?: number;
  keepAliveSecs?: number;
}

export interface SubscriptionConfig {
  subscriptionId: number;
  destinationId: number;
  destinationName?: string;
  destinationType?: string;
  destinationTopic: string;
  payloadFormat: string;
  filterBadQuality: boolean;
  compress: boolean;
  compressionLevel?: number;
  maxReadingsPerChunk?: number;
  maxPacketSizeBytes?: number;
  qos?: number;
  sourceFilterMode?: string;
  includeSources?: string[];
  includeDevices?: string[];
  excludeDevices?: string[];
  includeMetrics?: string[];
  excludeMetrics?: string[];
  minIntervalMs?: number;
  externalNodeName: string;
  externalGroupName: string;
  timestampMs: number;
  protocol?: string;
  msgId?: string;
  mlSchema?: string;
  contextJson?: string;
  datasetJson?: string;
}

export interface SubscriptionPublishResult {
  subscriptionId: number;
  destinationId: number;
  publishedChunks: number;
  failedChunks: number;
  readingsPublished: number;
  bytesPublished: number;
  error?: string;
  activityRecordsJson?: string;
  filterMs: number;
  formatMs: number;
  publishMs: number;
  activityMs: number;
  readingsFiltered: number;
}

export interface BatchPublishResult {
  subscriptions: SubscriptionPublishResult[];
  totalReadingsInput: number;
  qualityGoodCount: number;
  qualityTotalCount: number;
  jsonParseMs: number;
  flattenMs: number;
  totalMs: number;
}

export interface ConnectionStatus {
  destinationId: number;
  destinationName: string;
  connected: boolean;
}

export interface NativeMqttPublishEngine {
  addConnection(config: MqttBrokerConfig): Promise<void>;
  removeConnection(destinationId: number): Promise<void>;
  loadSubscriptions(subscriptions: SubscriptionConfig[]): void;
  processAndPublish(messagesJson: Buffer, endpointName: string, subscriptions?: SubscriptionConfig[], endpointProtocol?: string): Promise<BatchPublishResult>;
  publishRaw(destinationId: number, topic: string, payload: Buffer, qos?: number): Promise<void>;
  getConnectionStatuses(): ConnectionStatus[];
  getStats(): string;
  shutdown(): Promise<void>;
}

interface NativeMqttModule {
  MqttPublishEngine: new () => NativeMqttPublishEngine;
}

let nativeModule: NativeMqttModule | null = null;
let loadAttempted = false;

function loadNativeModule(): NativeMqttModule | null {
  if (loadAttempted) return nativeModule;
  loadAttempted = true;

  const candidates = [
    path.join(__dirname, '..', '..', '..', 'modules', 'publish', 'mqtt', 'mqtt-publish.node'),
  ];

  for (const candidate of candidates) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      nativeModule = require(candidate) as NativeMqttModule;
      console.info('[RustMqttEngine] Loaded native Rust MQTT module');
      return nativeModule;
    } catch {
      continue;
    }
  }

  console.info('[RustMqttEngine] Native module not available');
  return null;
}

export function createMqttPublishEngine(): NativeMqttPublishEngine | null {
  const mod = loadNativeModule();
  if (!mod) return null;
  return new mod.MqttPublishEngine();
}

export function isMqttEngineAvailable(): boolean {
  return loadNativeModule() !== null;
}
