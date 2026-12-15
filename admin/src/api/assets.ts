import { client } from './client'
import type { Asset, AssetFormData, AssetPointBinding } from '@/types'

const BASE = '/v1/assets'

export type AssetIdentificationRule =
  | { type: 'identifier'; identifierPath: string }
  | { type: 'device-model' }
  | { type: 'hierarchy'; deviceDepth: number; scopeAddress: string }
  | { type: 'tag-pattern'; template: string }
  | { type: 'path-pattern'; assetSegment: number }
  | { type: 'attribute'; attribute: string }
  | { type: 'address-range'; attribute: string; ranges: Array<{ id: string; name: string; start: number; end: number }> }
  | { type: 'manual'; mappings: Array<{ id: string; name: string; pointAddresses: string[] }> }

export interface AssetIdentificationPreview {
  snapshotId: string
  autoRule?: AssetIdentificationRule
  points: Array<{
    address: string
    name: string
    normalizedName?: string
    pointKey?: string
    protocolAddress: string | Record<string, unknown> | null
    binding?: { deviceUuid: string | null; metric: string; pointUuid?: string }
    unresolvedReason?: string
  }>
  suggestions: Array<{
    type: string
    template?: string
    assetSegment?: number
    candidateCount: number
    coveragePercent: number
    examples: string[]
  }>
  candidates: Array<{
    candidateId: string
    name: string
    pointAddresses: string[]
    bindings: Array<{ address: string; deviceUuid: string | null; metric: string; pointUuid?: string }>
    classification: { status: string; assetType?: string; reasons: string[] }
    conflicts: string[]
  }>
  unproposedPointAddresses: string[]
}

export const assetsApi = {
  previewIdentification(sourceUuid: string, rule?: AssetIdentificationRule, classify = true, pointNameFilter = ''): Promise<AssetIdentificationPreview> {
    return client.post<AssetIdentificationPreview>(`${BASE}/identify/preview`, { sourceUuid, rule, classify, pointNameFilter }, { timeout: 30000 }).then(r => r.data)
  },

  confirmIdentification(sourceUuid: string, rule: AssetIdentificationRule, classify: boolean, snapshotId: string, candidateIds: string[], pointNameFilter = ''): Promise<void> {
    return client.post(`${BASE}/identify/confirm`, { sourceUuid, rule, classify, snapshotId, candidateIds, pointNameFilter }, { timeout: 30000 }).then(() => undefined)
  },

  getAll(): Promise<Asset[]> {
    return client.get<{ assets: Asset[] }>(BASE).then((r) => r.data.assets)
  },

  create(data: AssetFormData): Promise<Asset> {
    return client.post<{ asset: Asset }>(BASE, data).then((r) => r.data.asset)
  },

  update(uuid: string, data: Partial<AssetFormData>): Promise<Asset> {
    return client.patch<{ asset: Asset }>(`${BASE}/${uuid}`, data).then((r) => r.data.asset)
  },

  remove(uuid: string): Promise<void> {
    return client.delete(`${BASE}/${uuid}`).then(() => undefined)
  },

  addPointBindings(assetUuid: string, pointKeys: string[]): Promise<AssetPointBinding[]> {
    return client.post<{ bindings: AssetPointBinding[] }>(`${BASE}/${assetUuid}/points`, { pointKeys }).then(r => r.data.bindings)
  },

  removePoint(assetUuid: string, bindingId: number): Promise<void> {
    return client.delete(`${BASE}/${assetUuid}/points/${bindingId}`).then(() => undefined)
  },
}

// ── Asset templates ──────────────────────────────────────────────────────────

export interface AssetSignalData {
  name: string
  aliases: string[]
}

export interface AssetTemplateSignals {
  required: AssetSignalData[]
  optional?: AssetSignalData[]
}

export interface AssetTemplateData {
  id: number
  template_id: string
  asset_type: string
  signals: AssetTemplateSignals
  builtin: boolean
  priority: number
  enabled: boolean
  created_at: string
  updated_at: string
}

export type AssetTemplateCreateData = Pick<AssetTemplateData, 'template_id' | 'asset_type' | 'signals' | 'priority' | 'enabled'>

const TEMPLATES_BASE = '/v1/asset-templates'

export const templatesApi = {
  getAll(): Promise<AssetTemplateData[]> {
    return client.get<{ templates: AssetTemplateData[] }>(TEMPLATES_BASE).then(r => r.data.templates)
  },

  create(data: AssetTemplateCreateData): Promise<AssetTemplateData> {
    return client.post<{ template: AssetTemplateData }>(TEMPLATES_BASE, data).then(r => r.data.template)
  },

  update(templateId: string, data: Partial<AssetTemplateCreateData>): Promise<AssetTemplateData> {
    return client.patch<{ template: AssetTemplateData }>(`${TEMPLATES_BASE}/${templateId}`, data).then(r => r.data.template)
  },

  toggleEnabled(templateId: string, enabled: boolean): Promise<AssetTemplateData> {
    return client.patch<{ template: AssetTemplateData }>(`${TEMPLATES_BASE}/${templateId}`, { enabled }).then(r => r.data.template)
  },

  remove(templateId: string): Promise<void> {
    return client.delete(`${TEMPLATES_BASE}/${templateId}`).then(() => undefined)
  },
}
