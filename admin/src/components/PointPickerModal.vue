<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { SearchOutlined, ArrowLeftOutlined } from '@ant-design/icons-vue'
import { pointCatalogApi, type PointCatalogEntry, type PointCatalogSource } from '@/api/point-catalog'
import { client } from '@/api/client'
import { sourcesApi, type ConfiguredPoint } from '@/api/sources'
import type { Endpoint } from '@/types'
import { protocolColor, protocolLabel } from '@/utils/protocol'
import { normalizeDataExplorerPointKey } from '@/utils/data-explorer-point-key'

const props = withDefaults(defineProps<{
  open: boolean
  selectedKeys?: string[]
  mode?: 'multi' | 'single'
  replaceSelectionOnSourceSelect?: boolean
}>(), {
  selectedKeys: () => [],
  mode: 'multi',
  replaceSelectionOnSourceSelect: false,
})

const emit = defineEmits<{
  'update:open': [val: boolean]
  confirm: [keys: string[]]
  select: [point: PointCatalogEntry, deviceName: string]
}>()

interface PickerDevice {
  uuid: string
  endpoint_id: number
  name: string
  metadata?: Record<string, unknown>
}

interface SourceItem {
  source: Endpoint
  catalogSource: PointCatalogSource
  deviceName?: string
}

const loading = ref(false)
const loadError = ref('')
const sources = ref<Endpoint[]>([])
const catalogSources = ref<PointCatalogSource[]>([])
const devices = ref<PickerDevice[]>([])
const checkedKeys = ref(new Set<string>())
const normalizedCheckedKeys = computed(() => new Set([...checkedKeys.value].map(normalizeDataExplorerPointKey)))

// Source selection step
const selectedSource = ref<SourceItem | null>(null)
const sourceSearch = ref('')

// Point search step
const searchText = ref('')
const searchResults = ref<PointCatalogEntry[]>([])
const searchTotal = ref(0)
const searchOffset = ref(0)
const searchLoading = ref(false)
const configuredPoints = ref(new Map<string, ConfiguredPoint[]>())
const SEARCH_LIMIT = 50

let searchDebounce: ReturnType<typeof setTimeout> | null = null

watch(() => props.open, async (isOpen, _wasOpen, onCleanup) => {
  if (!isOpen) return
  let active = true
  onCleanup(() => { active = false })
  checkedKeys.value = new Set(props.selectedKeys)
  selectedSource.value = null
  sourceSearch.value = ''
  searchText.value = ''
  searchResults.value = []
  searchTotal.value = 0
  searchOffset.value = 0
  loading.value = true
  loadError.value = ''
  try {
    const [sourceList, catalogSourceList, { data }] = await Promise.all([
      sourcesApi.getAll(),
      pointCatalogApi.getSources(),
      client.get<{ devices: PickerDevice[] }>('/v1/devices'),
    ])
    if (!active) return
    sources.value = sourceList
    catalogSources.value = catalogSourceList
    devices.value = data.devices
  } catch {
    if (active) loadError.value = 'Unable to load sources. Close and reopen the picker to retry.'
  } finally {
    if (active) loading.value = false
  }
})

const sourceItems = computed<SourceItem[]>(() => {
  const byUuid = new Map(sources.value.map(s => [s.uuid, s]))
  const byName = new Map(sources.value.map(s => [s.name, s]))
  const deviceByUuid = new Map(devices.value.map(d => [d.uuid, d]))
  const q = sourceSearch.value.toLowerCase()
  return catalogSources.value
    .map(cs => {
      const source = byUuid.get(cs.device_key) ?? byName.get(cs.endpoint_name)
      if (!source) return null
      const device = deviceByUuid.get(cs.device_key)
      const objectName = device?.metadata?.objectName
      const deviceName = device ? (typeof objectName === 'string' && objectName ? objectName : device.name) : undefined
      return { source, catalogSource: cs, deviceName } as SourceItem
    })
    .filter((item): item is SourceItem => {
      if (!item) return false
      if (q && !item.source.name.toLowerCase().includes(q)
            && !(item.catalogSource.endpoint_name ?? '').toLowerCase().includes(q)
            && !(item.catalogSource.source_system ?? '').toLowerCase().includes(q)) return false
      return true
    })
    .sort((a, b) => a.source.name.localeCompare(b.source.name))
})

function selectSource(item: SourceItem) {
  selectedSource.value = item
  searchText.value = ''
  searchResults.value = []
  searchTotal.value = 0
  searchOffset.value = 0
  loadPointsForSource(item.catalogSource.device_key, '', 0)
}

function goBackToSources() {
  selectedSource.value = null
  searchText.value = ''
  searchResults.value = []
}

async function loadPointsForSource(deviceKey: string, query: string, offset: number) {
  searchLoading.value = true
  try {
    const result = await pointCatalogApi.search(deviceKey, query, SEARCH_LIMIT, offset)
    if (!selectedSource.value || selectedSource.value.catalogSource.device_key !== deviceKey) return

    if (!configuredPoints.value.has(deviceKey)) {
      const configured = await sourcesApi.getPoints(deviceKey)
      configuredPoints.value = new Map(configuredPoints.value).set(deviceKey, configured)
    }

    searchResults.value = offset === 0 ? result.points : [...searchResults.value, ...result.points]
    searchTotal.value = result.total
    searchOffset.value = offset + result.points.length
  } catch {
    // keep existing results on error
  } finally {
    searchLoading.value = false
  }
}

function onSearchInput() {
  if (searchDebounce) clearTimeout(searchDebounce)
  searchDebounce = setTimeout(() => {
    if (!selectedSource.value) return
    searchOffset.value = 0
    loadPointsForSource(selectedSource.value.catalogSource.device_key, searchText.value, 0)
  }, 300)
}

function loadMore() {
  if (!selectedSource.value || searchLoading.value) return
  loadPointsForSource(selectedSource.value.catalogSource.device_key, searchText.value, searchOffset.value)
}

const pointItems = computed(() => {
  if (!selectedSource.value) return []
  const deviceKey = selectedSource.value.catalogSource.device_key
  const configured = configuredPoints.value.get(deviceKey) ?? []
  const configuredByName = new Map<string, ConfiguredPoint[]>()
  for (const point of configured) {
    const matches = configuredByName.get(point.name) ?? []
    matches.push(point)
    configuredByName.set(point.name, matches)
  }

  const device = devices.value.find(d => d.uuid === deviceKey)
  const keyCounts = new Map<string, number>()
  for (const p of searchResults.value) {
    keyCounts.set(p.pointKey, (keyCounts.get(p.pointKey) ?? 0) + 1)
  }

  return searchResults.value.map(point => {
    const matches = configuredByName.get(point.rawName) ?? []
    const unsafeReason = (keyCounts.get(point.pointKey) ?? 0) > 1 || matches.length > 1
      ? 'Ambiguous point identity; individual selection is unavailable.'
      : !point.sourceSystem ? 'Point key has no protocol; selection is unavailable.'
      : matches.length !== 1 || matches[0].protocolAddress === null || (matches[0].deviceUuid && matches[0].deviceUuid !== device?.uuid)
        ? 'Cannot verify this point against the configured source; selection is unavailable.' : undefined
    return { point, unsafeReason, deviceName: selectedSource.value?.deviceName }
  })
})

function isChecked(key: string) {
  return normalizedCheckedKeys.value.has(normalizeDataExplorerPointKey(key))
}

function removeMatchingKeys(keys: Set<string>, key: string) {
  const normalized = normalizeDataExplorerPointKey(key)
  for (const selected of keys) {
    if (normalizeDataExplorerPointKey(selected) === normalized) keys.delete(selected)
  }
}

function togglePoint(key: string) {
  const next = new Set(checkedKeys.value)
  if (isChecked(key)) removeMatchingKeys(next, key)
  else next.add(key)
  checkedKeys.value = next
}

function selectAllVisible() {
  const next = new Set(checkedKeys.value)
  if (props.replaceSelectionOnSourceSelect) {
    const visibleKeys = new Set(pointItems.value.filter(p => !p.unsafeReason).map(p => p.point.pointKey))
    for (const key of next) {
      const normalized = normalizeDataExplorerPointKey(key)
      if (!visibleKeys.has(normalized)) next.delete(key)
    }
  }
  for (const item of pointItems.value) {
    if (!item.unsafeReason && !isChecked(item.point.pointKey)) next.add(item.point.pointKey)
  }
  checkedKeys.value = next
}

function deselectAllVisible() {
  const next = new Set(checkedKeys.value)
  for (const item of pointItems.value) {
    if (!item.unsafeReason) removeMatchingKeys(next, item.point.pointKey)
  }
  checkedKeys.value = next
}

const allVisibleChecked = computed(() => {
  const selectable = pointItems.value.filter(p => !p.unsafeReason)
  return selectable.length > 0 && selectable.every(p => isChecked(p.point.pointKey))
})

const someVisibleChecked = computed(() => {
  return pointItems.value.some(p => !p.unsafeReason && isChecked(p.point.pointKey))
})

function selectSinglePoint(item: { point: PointCatalogEntry; unsafeReason?: string; deviceName?: string }) {
  if (item.unsafeReason || !item.deviceName) return
  emit('select', item.point, item.deviceName)
  emit('update:open', false)
}

function onConfirm() {
  emit('confirm', [...checkedKeys.value])
  emit('update:open', false)
}
</script>

<template>
  <a-modal
    :open="open"
    :title="mode === 'single' ? 'Select Point' : 'Select Points'"
    :width="680"
    :footer="null"
    @cancel="emit('update:open', false)"
  >
    <!-- Source selection step -->
    <template v-if="!selectedSource">
      <div class="picker-toolbar">
        <a-input
          v-model:value="sourceSearch"
          placeholder="Filter sources…"
          allow-clear
          style="flex: 1"
        >
          <template #prefix><SearchOutlined style="color: var(--text-placeholder)" /></template>
        </a-input>
        <span v-if="mode === 'multi'" class="selection-count">{{ checkedKeys.size }} selected</span>
      </div>

      <a-spin :spinning="loading">
        <a-alert v-if="loadError" :message="loadError" type="error" show-icon />
        <div class="picker-list">
          <template v-if="sourceItems.length">
            <div
              v-for="item in sourceItems"
              :key="item.catalogSource.device_key"
              class="source-row"
              @click="selectSource(item)"
            >
              <a-tag :color="protocolColor(item.source.protocol)" class="proto-tag">{{ protocolLabel(item.source.protocol) }}</a-tag>
              <span class="source-name">{{ item.source.name }}</span>
              <span class="point-count">{{ item.catalogSource.count.toLocaleString() }} points</span>
            </div>
          </template>
          <a-empty v-else-if="!loading && !loadError" description="No sources found" />
        </div>
      </a-spin>
    </template>

    <!-- Point search step -->
    <template v-else>
      <div class="picker-toolbar">
        <a-button type="text" size="small" @click="goBackToSources">
          <template #icon><ArrowLeftOutlined /></template>
        </a-button>
        <a-tag :color="protocolColor(selectedSource.source.protocol)" class="proto-tag">{{ protocolLabel(selectedSource.source.protocol) }}</a-tag>
        <span class="source-label">{{ selectedSource.source.name }}</span>
        <span v-if="mode === 'multi'" class="selection-count">{{ checkedKeys.size }} selected</span>
      </div>
      <div class="picker-toolbar">
        <a-input
          v-model:value="searchText"
          placeholder="Search points by name…"
          allow-clear
          style="flex: 1"
          @input="onSearchInput"
        >
          <template #prefix><SearchOutlined style="color: var(--text-placeholder)" /></template>
        </a-input>
        <span class="point-count">{{ searchTotal.toLocaleString() }} results</span>
      </div>

      <a-spin :spinning="searchLoading && searchResults.length === 0">
        <div v-if="mode === 'multi' && pointItems.length > 0" class="bulk-actions">
          <a-checkbox
            :checked="allVisibleChecked"
            :indeterminate="someVisibleChecked && !allVisibleChecked"
            @change="allVisibleChecked ? deselectAllVisible() : selectAllVisible()"
          >
            Select all visible
          </a-checkbox>
        </div>
        <div class="picker-list">
          <template v-if="pointItems.length">
            <div
              v-for="(item, idx) in pointItems"
              :key="idx"
              class="point-item"
              :class="{ 'point-item--clickable': mode === 'single' && !item.unsafeReason && item.deviceName }"
              @click="mode === 'single' && selectSinglePoint(item)"
            >
              <a-checkbox
                v-if="mode === 'multi'"
                :checked="isChecked(item.point.pointKey)"
                :disabled="!!item.unsafeReason"
                @change="togglePoint(item.point.pointKey)"
              />
              <span v-if="mode === 'single' && !item.unsafeReason && item.deviceName" class="radio-dot" />
              <div class="point-info">
                <span class="pt-name">{{ item.point.normalizedName }}</span>
                <span v-if="item.point.rawName !== item.point.normalizedName" class="pt-raw">{{ item.point.rawName }}</span>
              </div>
              <span v-if="item.unsafeReason" class="pt-warn">{{ item.unsafeReason }}</span>
              <span v-else-if="mode === 'single' && !item.deviceName" class="pt-warn">Device metadata is required for this selection.</span>
            </div>
          </template>
          <a-empty v-else-if="!searchLoading" description="No points match the search" />
        </div>
        <div v-if="searchOffset < searchTotal" class="load-more">
          <a-button type="link" :loading="searchLoading" @click="loadMore">
            Load more ({{ (searchTotal - searchOffset).toLocaleString() }} remaining)
          </a-button>
        </div>
      </a-spin>
    </template>

    <div v-if="mode === 'multi'" class="picker-footer">
      <a-button @click="emit('update:open', false)">Cancel</a-button>
      <a-button type="primary" :disabled="loading || !!loadError || checkedKeys.size === 0" @click="onConfirm">
        Confirm ({{ checkedKeys.size }})
      </a-button>
    </div>
  </a-modal>
</template>

<style scoped>
.picker-toolbar { display: flex; gap: 8px; align-items: center; margin-bottom: 12px; }
.selection-count { font-size: 12px; color: var(--text-tertiary); white-space: nowrap; margin-left: auto; }
.source-label { font-size: 13px; font-weight: 500; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.picker-list { max-height: 55vh; overflow-y: auto; border: 1px solid var(--border-color); border-radius: 6px; }

.source-row { display: flex; align-items: center; gap: 8px; padding: 10px 12px; cursor: pointer; border-bottom: 1px solid var(--border-color); }
.source-row:last-child { border-bottom: none; }
.source-row:hover { background: var(--bg-selected-light); }
.source-name { font-size: 13px; font-weight: 500; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.point-count { font-size: 11px; color: var(--text-tertiary); flex-shrink: 0; }
.proto-tag { margin: 0; font-size: 10px; min-width: 50px; text-align: center; flex-shrink: 0; }

.bulk-actions { padding: 6px 12px; border: 1px solid var(--border-color); border-bottom: none; border-radius: 6px 6px 0 0; background: var(--bg-subtle); }
.bulk-actions + .picker-list { border-top-left-radius: 0; border-top-right-radius: 0; }

.point-item { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--border-color); }
.point-item:last-child { border-bottom: none; }
.point-item--clickable { cursor: pointer; }
.point-item--clickable:hover { background: var(--bg-selected-light); }
.point-item--clickable:hover .radio-dot { border-color: #1677ff; }
.radio-dot { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--border-color-strong); flex-shrink: 0; box-sizing: border-box; }
.point-info { display: flex; flex-direction: column; gap: 2px; overflow: hidden; flex: 1; }
.pt-name { font-size: 13px; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pt-raw { font-size: 11px; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pt-warn { font-size: 11px; color: var(--text-tertiary); flex-shrink: 0; max-width: 200px; }

.load-more { text-align: center; padding: 8px; }

.picker-footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
</style>
