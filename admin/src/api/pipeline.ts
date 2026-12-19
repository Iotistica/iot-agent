import { client } from './client'

const PIPELINE_TIMEOUT_MS = 30000

export interface SubscriptionActivity {
  key: string
  subscriptionId: number | null
  destinationId: number
  destinationName: string
  destinationType: string
  protocol: string
  endpointName: string
  sourceEndpointUuid?: string
  deviceUuid?: string
  deviceDisplayName?: string
  lastMetric: string
  lastValue: unknown
  lastUnit?: string
  lastQuality?: string
  lastQualityCode?: string
  lastRawValue?: unknown
  lastRawUnit?: string
  lastSourceTimestamp?: string
  lastDqStatus?: string
  lastDqUnitConfidence?: number
  lastDqIssueCodes?: string[]
  pointCount: number
  totalBatches: number
  lastPublishTime: string
  // From Point Name Normalization — additive/optional, absent for readings the
  // interceptor skipped or predating this feature. provisionalPointId/rulesVersion
  // are carried for future developer tooling; DataFlowView.vue's standard UI only renders normalizedName.
  normalizedName?: string
  pointIdentityEndpointName?: string
  provisionalPointId?: string
  pointUuid?: string
  rulesVersion?: string
  // True protocol-reported name, when the adapter captured one separately from the
  // sanitized lastMetric identifier (currently BACnet only). Display-only.
  rawObjectName?: string
  rawPointName?: string
}

export interface ActivityEvent {
  id: number
  timestamp: string
  endpointName: string
  protocol: string
  sourceEndpointUuid?: string
  deviceUuid?: string
  deviceDisplayName?: string
  metric: string
  value: unknown
  unit?: string
  quality?: string
  qualityCode?: string
  rawValue?: unknown
  rawUnit?: string
  sourceTimestamp?: string
  dqStatus?: string
  dqUnitConfidence?: number
  dqIssueCodes?: string[]
  subscriptionId: number | null
  destinationId: number
  destinationName: string
  pointCount: number
  normalizedName?: string
  pointIdentityEndpointName?: string
  provisionalPointId?: string
  pointUuid?: string
  rulesVersion?: string
  rawObjectName?: string
  rawPointName?: string
}

export interface PointStats {
  total: number
  bad: number
  badAny: number
  stale: number
  recentIn5m: number
  subscriptions: number
  revision: number
}

export interface PointsPage {
  points: ActivityEvent[]
  total: number
  revision: number
}

export interface PipelineOverview {
  activePoints: number
  activeDevices: number
  goodQualityPct: number | null
}

export interface ExplorerHealth {
  timestamp: number
  incomingReadings: number
  ipcRejectedReadings: number
  acquisitionSeen: boolean
  mqttKnownLiveMessages: number
  mqttKnownLiveReadings: number
  mqttUnknownLiveMessages: number
  mqttSeen: boolean
  mqttAcknowledgedMessages: number
  mqttCompletedQos0: number
  mqttFailedMessages: number
  monitored: number | null
  ipcDiskBytes: number | null
  destinationQueue: { count: number; bytes: number } | null
  processingSamples: number
  shedFrames: number
  shedReadings: number
  uptimeSeconds: number
  destinationPublishedMessages: number
  destinationPublishedReadings: number
  destinationFailedMessages: number
  destinationSeen: boolean
  compactedReadings: number
  configuredTotal?: number
}

export const pipelineApi = {
  getExplorerHealth(): Promise<ExplorerHealth> {
    return client.get<ExplorerHealth>('/v1/pipeline/explorer-health', { timeout: 5000 }).then(r => r.data)
  },
   getSubscriptions(): Promise<SubscriptionActivity[]> {
    return client.get<{ subscriptions: SubscriptionActivity[] }>(
      '/v1/pipeline/subscriptions',
      { timeout: PIPELINE_TIMEOUT_MS }
    ).then(r => r.data.subscriptions)
  },
  getEvents(limit = 100, protocol?: string): Promise<ActivityEvent[]> {
    const query = protocol ? `?limit=${limit}&protocol=${encodeURIComponent(protocol)}` : `?limit=${limit}`
    return client.get<{ events: ActivityEvent[] }>(`/v1/pipeline/events${query}`).then(r => r.data.events)
  },
  getPoints(): Promise<ActivityEvent[]> {
    return client
      .get<{ points: ActivityEvent[] }>('/v1/pipeline/points', {
        timeout: PIPELINE_TIMEOUT_MS
      })
      .then(r => r.data.points)
  },
  getPointsPaginated(opts: {
    limit?: number; offset?: number; search?: string; protocol?: string
    source?: string; quality?: string; sort?: string; order?: 'asc' | 'desc'
    etag?: string
  } = {}): Promise<PointsPage | null> {
    const params: Record<string, string | number> = {}
    if (opts.limit !== undefined) params.limit = opts.limit
    if (opts.offset !== undefined) params.offset = opts.offset
    if (opts.search) params.search = opts.search
    if (opts.protocol) params.protocol = opts.protocol
    if (opts.source) params.source = opts.source
    if (opts.quality) params.quality = opts.quality
    if (opts.sort) params.sort = opts.sort
    if (opts.order) params.order = opts.order
    const headers: Record<string, string> = {}
    if (opts.etag) headers['If-None-Match'] = opts.etag
    return client.get<PointsPage>('/v1/pipeline/points', { params, headers, timeout: PIPELINE_TIMEOUT_MS, validateStatus: s => s === 200 || s === 304 })
      .then(r => r.status === 304 ? null : r.data)
  },
  getPointStats(etag?: string): Promise<PointStats | null> {
    const headers: Record<string, string> = {}
    if (etag) headers['If-None-Match'] = etag
    return client.get<{ stats: PointStats }>('/v1/pipeline/points/stats', { headers, timeout: 5000, validateStatus: s => s === 200 || s === 304 })
      .then(r => r.status === 304 ? null : r.data.stats)
  },
  getPointHistory(key: string): Promise<Array<{ ts: number; value: unknown }>> {
    return client.get<{ samples: Array<{ ts: number; value: unknown }> }>('/v1/pipeline/points/history', { params: { key } }).then(r => r.data.samples)
  },
  getThroughput(): Promise<Record<string, number>> {
    return client.get<{ counters: Record<string, number> }>('/v1/pipeline/throughput').then(r => r.data.counters)
  },
  getOverview(): Promise<PipelineOverview> {
    return client.get<{ overview: PipelineOverview }>(
      '/v1/pipeline/overview',
      { timeout: PIPELINE_TIMEOUT_MS }
    ).then(r => r.data.overview)
  },
}

export function connectStatsWebSocket(onMessage: (data: { stats: PointStats; health: ExplorerHealth; configuredTotal: number }) => void): { close: () => void } {
  let ws: WebSocket | null = null
  let closed = false
  let backoff = 1000

  function connect() {
    if (closed) return
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    ws = new WebSocket(`${proto}//${location.host}/v1/pipeline/stats/ws`)
    ws.onopen = () => { backoff = 1000 }
    ws.onmessage = (e) => {
      try { onMessage(JSON.parse(e.data)) } catch { /* ignore */ }
    }
    ws.onclose = () => {
      ws = null
      if (!closed) setTimeout(connect, Math.min(backoff, 10000))
      backoff *= 2
    }
    ws.onerror = () => { ws?.close() }
  }

  connect()
  return {
    close() {
      closed = true
      ws?.close()
      ws = null
    },
  }
}
