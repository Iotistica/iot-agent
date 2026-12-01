import { client } from './client'

export interface PointCatalogEntry {
  sourceSystem: string | null
  endpointName: string
  deviceKey?: string
  rawName: string
  normalizedName: string
  pointKey: string
}

export interface PointCatalogSource {
  device_key: string
  source_system: string | null
  endpoint_name: string
  count: number
}

export interface PointCatalogSearchResult {
  points: PointCatalogEntry[]
  total: number
  limit: number
  offset: number
}

export const pointCatalogApi = {
  getAll(): Promise<PointCatalogEntry[]> {
    return client.get<{ points: PointCatalogEntry[] }>('/v1/point-catalog').then(r => r.data.points)
  },

  getSources(): Promise<PointCatalogSource[]> {
    return client.get<{ sources: PointCatalogSource[] }>('/v1/point-catalog/sources').then(r => r.data.sources)
  },

  search(source: string, q: string = '', limit: number = 50, offset: number = 0): Promise<PointCatalogSearchResult> {
    return client.get<PointCatalogSearchResult>('/v1/point-catalog/search', {
      params: { source, q, limit, offset },
    }).then(r => r.data)
  },
}
