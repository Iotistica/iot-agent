<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { type TableColumnType } from 'ant-design-vue'
import { sourcesApi, type ConfiguredPointWithSource } from '@/api/sources'
import { protocolColor, protocolLabel } from '@/utils/protocol'

const props = withDefaults(defineProps<{
  showSource?: boolean
  revision?: number
  visible?: boolean
  filters?: { search: string; protocol?: string; source?: string; identity?: string }
}>(), { visible: true })
const emit = defineEmits<{ countChange: [state: { count: number; total: number; loading: boolean; error: string }] }>()

type PointRow = ConfiguredPointWithSource & { key: string }
const rows = ref<PointRow[]>([])
const serverTotal = ref(0)
const loading = ref(false)
const error = ref('')
const search = ref('')
const status = ref<string | undefined>()
const drawerOpen = ref(false)
const selectedPoint = ref<PointRow | null>(null)
let searchDebounceTimer: ReturnType<typeof setTimeout> | undefined

function openDrawer(record: PointRow) {
  selectedPoint.value = record
  drawerOpen.value = true
}
let generation = 0
let lastLoadTime = 0
const MIN_LOAD_INTERVAL_MS = 2000

function identityLabel(point: ConfiguredPointWithSource): string {
  if (point.identityStatus === 'resolved') return 'Assigned'
  if (point.identityStatus === 'deferred' || point.identityReason === 'not-found') return 'Pending'
  return 'Unresolvable'
}

function statusReason(reason: string | null): string | undefined {
  return reason === 'namespace-evidence-required'
    ? 'Current namespace evidence is unavailable; an identity may already exist.'
    : reason || undefined
}

function addressText(address: ConfiguredPointWithSource['protocolAddress']): string {
  return address === null ? '—' : typeof address === 'string' ? address : JSON.stringify(address)
}

function browsePath(_point: PointRow): string | null {
  return null
}

const TABLE_LIMIT = 1000
const isTruncated = computed(() => serverTotal.value > rows.value.length)

const columns = computed<TableColumnType<PointRow>[]>(() => [
  ...(props.showSource ? [{ title: 'Protocol', key: 'protocol', width: 105 }] : []),
  ...(props.showSource ? [{ title: 'Source', key: 'source', width: 150, sorter: (a: PointRow, b: PointRow) => a.sourceName.localeCompare(b.sourceName) }] : []),
  { title: 'Point', key: 'name', dataIndex: 'name', width: 150, sorter: (a, b) => a.name.localeCompare(b.name) },
  { title: 'Protocol address', key: 'address', width: 200, ellipsis: true },
  { title: 'Address Status', key: 'canonical', width: 130 },
  { title: 'Identity', key: 'identity', width: 120 },
])


async function load() {
  if (!props.visible) return
  if (loading.value) return
  const now = Date.now()
  if (now - lastLoadTime < MIN_LOAD_INTERVAL_MS) return
  lastLoadTime = now
  const request = ++generation
  loading.value = true
  error.value = ''
  try {
    const searchText = (props.filters ? props.filters.search : search.value).trim() || undefined
    const identity = props.filters ? props.filters.identity : status.value
    const result = await sourcesApi.getConfiguredPointsPaginated({
      limit: TABLE_LIMIT,
      search: searchText,
      protocol: props.filters?.protocol,
      source: props.filters?.source,
      identity,
    })
    if (request !== generation) return
    rows.value = result.points.map((point, index) => ({ ...point, key: `${point.sourceUuid}:${index}` }))
    serverTotal.value = result.total
    error.value = ''
  } catch {
    if (request !== generation) return
    error.value = 'Unable to load configured points.'
  } finally {
    loading.value = false
  }
}

watch(() => [props.revision, props.filters?.protocol, props.filters?.source, props.filters?.identity], () => { void load() }, { immediate: true })
watch(() => props.filters?.search, () => {
  clearTimeout(searchDebounceTimer)
  searchDebounceTimer = setTimeout(() => { void load() }, 300)
})
watch([() => rows.value.length, () => serverTotal.value, loading, error], ([count, total, isLoading, loadError]) => {
  emit('countChange', { count, total, loading: isLoading, error: loadError })
}, { immediate: true })
onBeforeUnmount(() => { generation++; clearTimeout(searchDebounceTimer) })
</script>

<template>
  <div v-if="visible">
    <a-alert v-if="error" type="warning" show-icon :message="error" style="margin-bottom: 12px" />
    <a-space v-if="!filters" wrap style="margin-bottom: 12px">
      <a-input v-model:value="search" placeholder="Search points, source, address or UUID" allow-clear style="width: 260px" />
      <a-select v-model:value="status" placeholder="All identities" allow-clear style="width: 150px"
        :options="['Assigned', 'Pending', 'Unresolvable'].map(value => ({ value, label: value }))" />
      <a-button :loading="loading" @click="load">Refresh</a-button>
    </a-space>
    <p v-if="isTruncated" style="margin-bottom: 8px; color: var(--text-tertiary); font-size: 13px">
      Showing {{ rows.length }} of {{ serverTotal }} points · Search to narrow results
    </p>
    <a-table :columns="columns" :data-source="rows" :loading="loading" row-key="key" size="small"
      :scroll="{ x: showSource ? 1135 : 930 }" :pagination="{ pageSize: 20, showSizeChanger: true, pageSizeOptions: ['20', '50', '100'] }"
      :custom-row="(record: PointRow) => ({ onClick: () => openDrawer(record), style: 'cursor: pointer' })">
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'protocol'"><a-tag :color="protocolColor(record.sourceProtocol)">{{ protocolLabel(record.sourceProtocol) }}</a-tag></template>
        <template v-else-if="column.key === 'source'">{{ record.sourceName }}</template>
        <template v-else-if="column.key === 'address'"><span :title="addressText(record.protocolAddress)">{{ addressText(record.protocolAddress) }}</span></template>
        <template v-else-if="column.key === 'canonical'">
          <a-tooltip :title="statusReason(record.canonicalReason)">{{ record.canonicalStatus }}</a-tooltip>
        </template>
        <template v-else-if="column.key === 'identity'">
          <a-tooltip :title="statusReason(record.identityReason)">{{ identityLabel(record) }}</a-tooltip>
        </template>
      </template>
      <template #emptyText>No configured points found.</template>
    </a-table>

    <a-drawer
      v-model:open="drawerOpen"
      :title="selectedPoint?.name ?? 'Point Details'"
      :width="480"
      placement="right"
    >
      <template v-if="selectedPoint">
        <a-descriptions :column="1" size="small" bordered>
          <a-descriptions-item label="Point name">{{ selectedPoint.name }}</a-descriptions-item>
          <a-descriptions-item label="Source">{{ selectedPoint.sourceName }}</a-descriptions-item>
          <a-descriptions-item label="Protocol">
            <a-tag :color="protocolColor(selectedPoint.sourceProtocol)">{{ protocolLabel(selectedPoint.sourceProtocol) }}</a-tag>
          </a-descriptions-item>
          <a-descriptions-item label="Protocol address">
            <code style="font-size: 12px; word-break: break-all">{{ addressText(selectedPoint.protocolAddress) }}</code>
          </a-descriptions-item>
          <a-descriptions-item v-if="browsePath(selectedPoint)" label="Browse path">
            <code style="font-size: 12px; color: var(--text-secondary)">{{ browsePath(selectedPoint) }}</code>
          </a-descriptions-item>
          <a-descriptions-item label="Address status">
            <a-badge
              :status="selectedPoint.canonicalStatus === 'resolved' ? 'success' : selectedPoint.canonicalStatus === 'deferred' ? 'warning' : 'error'"
              :text="selectedPoint.canonicalStatus"
            />
          </a-descriptions-item>
          <a-descriptions-item v-if="selectedPoint.canonicalReason" label="Address reason">
            <span style="color: var(--text-tertiary)">{{ selectedPoint.canonicalReason }}</span>
          </a-descriptions-item>
          <a-descriptions-item label="Identity">
            <a-badge
              :status="identityLabel(selectedPoint) === 'Assigned' ? 'success' : identityLabel(selectedPoint) === 'Pending' ? 'warning' : 'error'"
              :text="identityLabel(selectedPoint)"
            />
          </a-descriptions-item>
          <a-descriptions-item v-if="selectedPoint.identityReason" label="Identity reason">
            <span style="color: var(--text-tertiary)">{{ selectedPoint.identityReason }}</span>
          </a-descriptions-item>
          <a-descriptions-item label="Point UUID">
            <template v-if="selectedPoint.pointUuid">
              <a-typography-text copyable :content="selectedPoint.pointUuid" style="font-size: 12px">
                {{ selectedPoint.pointUuid }}
              </a-typography-text>
            </template>
            <span v-else style="color: var(--text-tertiary)">Not assigned</span>
          </a-descriptions-item>
          <a-descriptions-item label="Device">
            <template v-if="selectedPoint.deviceName">
              {{ selectedPoint.deviceName }}
              <div v-if="selectedPoint.deviceUuid" style="font-size: 11px; color: var(--text-tertiary)">{{ selectedPoint.deviceUuid }}</div>
            </template>
            <span v-else style="color: var(--text-tertiary)">—</span>
          </a-descriptions-item>
          <a-descriptions-item label="Source UUID">
            <a-typography-text copyable :content="selectedPoint.sourceUuid" style="font-size: 12px">
              {{ selectedPoint.sourceUuid }}
            </a-typography-text>
          </a-descriptions-item>
        </a-descriptions>

        <template v-if="identityLabel(selectedPoint) === 'Pending'">
          <a-alert
            type="info"
            show-icon
            style="margin-top: 16px"
            message="Why is this point pending?"
            description="A point stays Pending until actual data flows through the identity pipeline. Check that this source is receiving messages and that no overlapping subscription on another source is capturing them first."
          />
        </template>
      </template>
    </a-drawer>
  </div>
</template>
