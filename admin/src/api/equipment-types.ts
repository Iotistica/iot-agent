import { client } from './client'

const BASE = '/v1/equipment-types'

export interface EquipmentType {
  id: number
  name: string
  description: string | null
  created_at: string
}

export interface EquipmentTypeFormData {
  name: string
  description?: string | null
}

export const equipmentTypesApi = {
  getAll(): Promise<EquipmentType[]> {
    return client.get<{ equipmentTypes: EquipmentType[] }>(BASE).then(r => r.data.equipmentTypes)
  },

  create(data: EquipmentTypeFormData): Promise<EquipmentType> {
    return client.post<{ equipmentType: EquipmentType }>(BASE, data).then(r => r.data.equipmentType)
  },

  update(id: number, data: Partial<EquipmentTypeFormData>): Promise<EquipmentType> {
    return client.patch<{ equipmentType: EquipmentType }>(`${BASE}/${id}`, data).then(r => r.data.equipmentType)
  },

  remove(id: number): Promise<void> {
    return client.delete(`${BASE}/${id}`).then(() => undefined)
  },
}
