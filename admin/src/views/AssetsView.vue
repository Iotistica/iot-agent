<script setup lang="ts">
import { ref, computed } from 'vue'
import { message, Modal } from 'ant-design-vue'
import { PlusOutlined, DeleteOutlined, SearchOutlined, ReloadOutlined, ClearOutlined } from '@ant-design/icons-vue'
import type { TableColumnType } from 'ant-design-vue'
import AppLayout from '@/components/layout/AppLayout.vue'
import AssetDrawer from '@/components/assets/AssetDrawer.vue'
import IdentifyAssetsModal from '@/components/assets/IdentifyAssetsModal.vue'
import MaintenanceTab from '@/components/maintenance/MaintenanceTab.vue'
import EnergyTab from '@/components/energy/EnergyTab.vue'
import TemplatesTab from '@/components/assets/TemplatesTab.vue'
import EquipmentTypesTab from '@/components/assets/EquipmentTypesTab.vue'
import type { Asset } from '@/types'
import { assetsApi } from '@/api/assets'

const CRITICALITY_TAG_COLOR: Record<string, string> = { critical: 'red', high: 'orange', medium: 'blue', low: 'default' }
const CRITICALITY_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 }

const activeTopTab = ref('assets')
const templatesTabRef = ref<InstanceType<typeof TemplatesTab>>()
const maintenanceTabRef = ref<InstanceType<typeof MaintenanceTab>>()
const energyTabRef = ref<InstanceType<typeof EnergyTab>>()
const equipmentTypesTabRef = ref<InstanceType<typeof EquipmentTypesTab>>()

const assetRows = ref<Asset[]>([])
const assetsLoading = ref(false)
const assetsError = ref<string | null>(null)
const assetDrawerOpen = ref(false)
const identifyAssetsOpen = ref(false)
const assetEditing = ref<Asset | null>(null)
const assetSearch = ref('')
const assetCriticalityFilter = ref<string | undefined>(undefined)

const filteredAssetRows = computed(() => {
  let rows = assetRows.value
  const q = assetSearch.value.toLowerCase().trim()
  if (q) {
    rows = rows.filter(r =>
      (r.name ?? '').toLowerCase().includes(q) ||
      (r.asset_type ?? '').toLowerCase().includes(q) ||
      (r.location ?? '').toLowerCase().includes(q) ||
      (r.manufacturer ?? '').toLowerCase().includes(q) ||
      (r.model ?? '').toLowerCase().includes(q),
    )
  }
  if (assetCriticalityFilter.value) {
    rows = rows.filter(r => r.criticality === assetCriticalityFilter.value)
  }
  return rows
})

const assetColumns: TableColumnType<Asset>[] = [
  { title: 'Name', dataIndex: 'name', key: 'name', ellipsis: true, minWidth: 160, sorter: (a: Asset, b: Asset) => (a.name ?? '').localeCompare(b.name ?? '') },
  { title: 'Equipment Type', dataIndex: 'asset_type', key: 'asset_type', width: 130, ellipsis: true, sorter: (a: Asset, b: Asset) => (a.asset_type ?? '').localeCompare(b.asset_type ?? '') },
  { title: 'Criticality', key: 'criticality', width: 100, sorter: (a: Asset, b: Asset) => (CRITICALITY_ORDER[a.criticality] ?? 9) - (CRITICALITY_ORDER[b.criticality] ?? 9) },
  { title: 'Metrics', key: 'metrics', width: 90 },
  { title: 'Manufacturer / Model', key: 'manufacturer', width: 180, ellipsis: true },
  { title: 'Location', dataIndex: 'location', key: 'location', width: 140, ellipsis: true, sorter: (a: Asset, b: Asset) => (a.location ?? '').localeCompare(b.location ?? '') },
  { title: 'Actions', key: 'actions', width: 120, fixed: 'right' },
]

async function loadAssets() {
  assetsLoading.value = true
  assetsError.value = null
  try {
    assetRows.value = await assetsApi.getAll()
  } catch (err: unknown) {
    const e = err as { message?: string }
    assetsError.value = e?.message ?? 'Failed to load assets'
  } finally {
    assetsLoading.value = false
  }
}

function openCreateAsset() {
  assetEditing.value = null
  assetDrawerOpen.value = true
}

function openEditAsset(row: Asset) {
  assetEditing.value = row
  assetDrawerOpen.value = true
}

function assetBindingCount(row: Asset): number {
  return row.point_bindings?.length ?? 0
}

function confirmDeleteAsset(row: Asset) {
  const count = assetBindingCount(row)
  Modal.confirm({
    title: `Delete "${row.name}"?`,
    content: count ? `This also removes its ${count} point or metric binding${count !== 1 ? 's' : ''}.` : undefined,
    okType: 'danger',
    okText: 'Delete',
    async onOk() {
      await assetsApi.remove(row.uuid)
      message.success('Deleted')
      await loadAssets()
    },
  })
}

function manufacturerModel(row: Asset): string {
  if (row.manufacturer && row.model) return `${row.manufacturer} / ${row.model}`
  return row.manufacturer || row.model || '—'
}

loadAssets()
</script>

<template>
  <AppLayout title="Assets">
    <div class="heading">
      <p>Equipment registry — criticality drives maintenance and energy rule prioritization.</p>
      <div class="header-actions">
        <a-button v-if="activeTopTab === 'assets'" @click="identifyAssetsOpen = true">Discover Assets</a-button>
        <a-button v-if="activeTopTab === 'assets'" type="primary" @click="openCreateAsset">
          <template #icon><PlusOutlined /></template>
          New Asset
        </a-button>
        <a-button v-if="activeTopTab === 'templates'" type="primary" @click="templatesTabRef?.openCreate()">
          <template #icon><PlusOutlined /></template>
          New Template
        </a-button>
        <a-button v-if="activeTopTab === 'maintenance'" type="primary" @click="maintenanceTabRef?.openCreate()">
          <template #icon><PlusOutlined /></template>
          New Rule
        </a-button>
        <a-button v-if="activeTopTab === 'energy'" type="primary" @click="energyTabRef?.openCreate()">
          <template #icon><PlusOutlined /></template>
          New Rule
        </a-button>
        <a-button v-if="activeTopTab === 'equipment-types'" type="primary" @click="equipmentTypesTabRef?.openCreate()">
          <template #icon><PlusOutlined /></template>
          New Type
        </a-button>
      </div>
    </div>

    <a-tabs :active-key="activeTopTab" @change="(k: string) => activeTopTab = k">
      <!-- ══ ASSETS ═══════════════════════════════════════════════════════ -->
      <a-tab-pane key="assets" tab="Assets">
        <a-alert v-if="assetsError" type="error" :message="assetsError" show-icon style="margin-bottom: 16px" />

        <a-card size="small" class="list-card">
        <div class="toolbar-row">
          <a-input
            v-model:value="assetSearch"
            placeholder="Search assets…"
            allow-clear
            style="width: 220px"
          >
            <template #prefix><SearchOutlined style="color: var(--text-muted)" /></template>
          </a-input>
          <a-select
            v-model:value="assetCriticalityFilter"
            placeholder="All criticalities"
            allow-clear
            style="width: 160px"
          >
            <a-select-option value="critical">Critical</a-select-option>
            <a-select-option value="high">High</a-select-option>
            <a-select-option value="medium">Medium</a-select-option>
            <a-select-option value="low">Low</a-select-option>
          </a-select>
          <a-button
            v-if="assetSearch || assetCriticalityFilter"
            size="small"
            @click="assetSearch = ''; assetCriticalityFilter = undefined"
          >
            <template #icon><ClearOutlined /></template>
            Clear
          </a-button>
          <div style="flex: 1" />
          <span class="toolbar-info">{{ filteredAssetRows.length }} of {{ assetRows.length }} asset{{ assetRows.length !== 1 ? 's' : '' }}</span>
          <a-button size="small" :loading="assetsLoading" @click="loadAssets">
            <template #icon><ReloadOutlined /></template>
          </a-button>
        </div>
        <a-table
          :columns="assetColumns"
          :data-source="filteredAssetRows"
          :loading="assetsLoading"
          :pagination="{ pageSize: 20, showSizeChanger: true, pageSizeOptions: ['10', '20', '50'] }"
          :scroll="{ x: 'max-content' }"
          row-key="uuid"
          size="small"
          :custom-row="(record: Asset) => ({ onClick: () => openEditAsset(record), style: 'cursor: pointer' })"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'criticality'">
              <a-tag :color="CRITICALITY_TAG_COLOR[record.criticality]">{{ record.criticality }}</a-tag>
            </template>

            <template v-else-if="column.key === 'metrics'">
              <span style="color: var(--text-tertiary); font-size: 12px">{{ assetBindingCount(record) }}</span>
            </template>

            <template v-else-if="column.key === 'manufacturer'">
              <span style="font-size: 12px">{{ manufacturerModel(record) }}</span>
            </template>

            <template v-else-if="column.key === 'actions'">
              <a-space @click.stop>
                <a-button size="small" @click="openEditAsset(record)">Edit</a-button>
                <a-button size="small" danger @click="confirmDeleteAsset(record)">
                  <template #icon><DeleteOutlined /></template>
                </a-button>
              </a-space>
            </template>
          </template>

          <template #emptyText>
            <div style="padding: 24px 0; text-align: center; color: var(--text-muted); font-size: 13px">
              No assets yet — add one to start tying metrics to real equipment.
            </div>
          </template>
        </a-table>
        </a-card>
      </a-tab-pane>

      <!-- ══ TEMPLATES ══════════════════════════════════════════════════ -->
      <a-tab-pane key="templates" tab="Templates">
        <TemplatesTab ref="templatesTabRef" />
      </a-tab-pane>

      <!-- ══ EQUIPMENT TYPES ═══════════════════════════════════════════════ -->
      <a-tab-pane key="equipment-types" tab="Equipment Types">
        <EquipmentTypesTab ref="equipmentTypesTabRef" />
      </a-tab-pane>

      <!-- ══ MAINTENANCE ══════════════════════════════════════════════════ -->
      <a-tab-pane key="maintenance" tab="Maintenance">
        <MaintenanceTab ref="maintenanceTabRef" />
      </a-tab-pane>

      <!-- ══ ENERGY ═══════════════════════════════════════════════════════ -->
      <a-tab-pane key="energy" tab="Energy">
        <EnergyTab ref="energyTabRef" />
      </a-tab-pane>
    </a-tabs>

    <AssetDrawer v-model:open="assetDrawerOpen" :editing="assetEditing" @saved="loadAssets" />
    <IdentifyAssetsModal v-model:open="identifyAssetsOpen" @saved="loadAssets" />
  </AppLayout>
</template>

<style scoped>
.heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 16px; }
.heading p { color: var(--text-tertiary); margin: 0; }
.header-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.list-card { border-radius: 9px; }
.list-card :deep(.ant-table-thead > tr > th) { background: var(--bg-table-header); font-size: 12px; font-weight: 650; }
.list-card :deep(.ant-table-tbody > tr:hover > td) { background: var(--bg-table-hover); }
.toolbar-row { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.toolbar-info { color: var(--text-tertiary); font-size: 12px; white-space: nowrap; }
</style>
