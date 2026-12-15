<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { message, Modal } from 'ant-design-vue'
import { PlusOutlined, PlayCircleOutlined, PauseCircleOutlined, HistoryOutlined, DeleteOutlined, CheckCircleOutlined, StopOutlined } from '@ant-design/icons-vue'
import type { TableColumnType } from 'ant-design-vue'
import AppLayout from '@/components/layout/AppLayout.vue'
import DiscoveryRuleDrawer from '@/components/discovery/DiscoveryRuleDrawer.vue'
import DiscoveryDrawer from '@/components/discovery/DiscoveryDrawer.vue'
import DiscoveryRunsDrawer from '@/components/discovery/DiscoveryRunsDrawer.vue'
import type { DiscoveryRule, DiscoveryRun } from '@/types'
import { discoveryRulesApi } from '@/api/discovery'
import { protocolColor, protocolLabel } from '@/utils/protocol'

const STATUS_COLOR: Record<string, string> = {
  idle: 'default',
  running: 'processing',
  ok: 'success',
  error: 'error',
  paused: 'warning',
}

const activeTab = ref('rules')

const selectedUuids = ref<string[]>([])
const deleting = ref(false)
const bulkEnabling = ref(false)
const bulkDisabling = ref(false)

const rowSelection = computed(() => ({
  selectedRowKeys: selectedUuids.value,
  onChange: (keys: string[]) => { selectedUuids.value = keys },
}))

const rows = ref<DiscoveryRule[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const drawerOpen = ref(false)
const editing = ref<DiscoveryRule | null>(null)
const scanDrawerOpen = ref(false)
const scanRuleUuid = ref<string | undefined>()
const runsDrawerOpen = ref(false)
const runsDrawerRule = ref<DiscoveryRule | null>(null)
const recentRuns = ref<DiscoveryRun[]>([])
const recentRunsLoading = ref(false)
const runsLoaded = ref(false)

// STATUS_COLOR is shared with discovery rule status (idle/running/ok/error)

function fmtDuration(ms: number | null): string {
  if (ms == null) return '—'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

async function loadRecentRuns(silent = false) {
  if (!silent) recentRunsLoading.value = true
  try {
    recentRuns.value = await discoveryRulesApi.getRecentRuns(15)
    runsLoaded.value = true
  } catch {
    // non-fatal
  } finally {
    if (!silent) recentRunsLoading.value = false
  }
}

function onTabChange(key: string) {
  activeTab.value = key
  if (key === 'runs' && !runsLoaded.value) loadRecentRuns()
}

function openRunsDrawer(row: DiscoveryRule) {
  runsDrawerRule.value = row
  runsDrawerOpen.value = true
}

const recentRunsColumns: TableColumnType<DiscoveryRun>[] = [
  { title: 'Rule', key: 'rule', ellipsis: true },
  { title: 'Started', key: 'started_at', width: 165 },
  { title: 'Duration', key: 'duration_ms', width: 90 },
  { title: 'Status', key: 'status', width: 90 },
  { title: 'Trigger', key: 'trigger', width: 90 },
  { title: 'Result / Error', key: 'result', ellipsis: true },
]

const columns: TableColumnType<DiscoveryRule>[] = [
  { title: 'Name', dataIndex: 'name', key: 'name', ellipsis: true, minWidth: 140, sorter: (a: DiscoveryRule, b: DiscoveryRule) => a.name.localeCompare(b.name) },
  { title: 'Protocol', key: 'protocol', width: 95, sorter: (a: DiscoveryRule, b: DiscoveryRule) => a.protocol.localeCompare(b.protocol) },
  { title: 'Interval', key: 'interval_seconds', width: 85 },
  { title: 'Auto-enable', key: 'auto_enable', width: 100 },
  { title: 'Status', key: 'status', width: 95 },
  { title: 'Last run', key: 'last_run_at', width: 140, ellipsis: true },
  { title: 'Next run', key: 'next_run_at', width: 140, ellipsis: true },
  { title: 'Last result', key: 'last_result_json', width: 130, ellipsis: true },
  { title: 'Enabled', key: 'enabled', width: 90, sorter: (a: DiscoveryRule, b: DiscoveryRule) => Number(a.enabled) - Number(b.enabled) },
  { title: 'Actions', key: 'actions', width: 160, fixed: 'right' },
]

function fmtInterval(s: number): string {
  if (s >= 86400) return `${s / 86400}d`
  if (s >= 3600) return `${s / 3600}h`
  if (s >= 60) return `${s / 60}m`
  return `${s}s`
}

function fmtDate(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString()
}

function fmtCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return String(n)
}

function resultSummary(rule: DiscoveryRule): string {
  const r = rule.last_result_json as any
  if (!r) return '—'
  const pts = r.data_points ? ` · ${fmtCount(r.data_points)} points` : ''
  if (r.paused) return `paused at ${fmtCount(r.found)} found`
  if (r.in_progress) return `browsing… ${fmtCount(r.found)} found`
  if (r.error) return `Error: ${r.error.slice(0, 40)}`
  if (r.mode === 'cached') return `${r.found} sources${pts} (cached)`
  if (r.mode === 'delta' && r.new_nodes) return `${r.found} sources${pts} (+${fmtCount(r.new_nodes)} new)`
  return `${r.found} ${r.found === 1 ? 'connection' : 'connections'}${pts}`
}

// silent=true (used by the background auto-refresh poll) skips toggling
// `loading` so the table doesn't flash its spinner every 5s — only the
// initial mount and manual actions show it.
async function load(silent = false) {
  if (!silent) loading.value = true
  error.value = null
  try {
    rows.value = await discoveryRulesApi.getAll()
  } catch (err: unknown) {
    const e = err as { message?: string }
    error.value = e?.message ?? 'Failed to load discovery rules'
  } finally {
    if (!silent) loading.value = false
  }
}

async function toggleEnabled(row: DiscoveryRule) {
  try {
    await discoveryRulesApi.update(row.uuid, { enabled: !row.enabled })
    await load()
  } catch {
    message.error('Failed to update')
  }
}

async function pauseRule(row: DiscoveryRule) {
  try {
    await discoveryRulesApi.pause(row.uuid)
    message.success('Discovery paused')
    await load()
  } catch {
    message.error('Failed to pause')
  }
}

function openScanDrawer(row: DiscoveryRule) {
  scanRuleUuid.value = row.uuid
  scanDrawerOpen.value = true
}

function openCreate() {
  editing.value = null
  drawerOpen.value = true
}

function openEdit(row: DiscoveryRule) {
  editing.value = row
  drawerOpen.value = true
}

function confirmDelete(row: DiscoveryRule) {
  Modal.confirm({
    title: `Delete "${row.name}"?`,
    okType: 'danger',
    okText: 'Delete',
    async onOk() {
      await discoveryRulesApi.remove(row.uuid)
      message.success('Deleted')
      await load()
    },
  })
}

function confirmDeleteSelected() {
  const count = selectedUuids.value.length
  Modal.confirm({
    title: `Delete ${count} rule${count !== 1 ? 's' : ''}?`,
    okType: 'danger',
    okText: `Delete ${count}`,
    async onOk() {
      deleting.value = true
      try {
        await Promise.allSettled(selectedUuids.value.map((uuid) => discoveryRulesApi.remove(uuid)))
        selectedUuids.value = []
        message.success(`Deleted ${count} rule${count !== 1 ? 's' : ''}`)
        await load()
      } finally {
        deleting.value = false
      }
    },
  })
}

async function bulkEnable() {
  const uuids = [...selectedUuids.value]
  bulkEnabling.value = true
  try {
    await Promise.allSettled(uuids.map((uuid) => discoveryRulesApi.update(uuid, { enabled: true })))
    selectedUuids.value = []
    message.success(`Enabled ${uuids.length} rule${uuids.length !== 1 ? 's' : ''}`)
    await load()
  } finally {
    bulkEnabling.value = false
  }
}

async function bulkDisable() {
  const uuids = [...selectedUuids.value]
  bulkDisabling.value = true
  try {
    await Promise.allSettled(uuids.map((uuid) => discoveryRulesApi.update(uuid, { enabled: false })))
    selectedUuids.value = []
    message.success(`Disabled ${uuids.length} rule${uuids.length !== 1 ? 's' : ''}`)
    await load()
  } finally {
    bulkDisabling.value = false
  }
}

// A discovery run against a large fleet (e.g. 500 BACnet devices) can take
// several minutes with no visible log activity during validation — without
// polling, this page only ever shows whatever was loaded at the moment it was
// opened, so a run's status/last-run/next-run can look stuck or stale for the
// entire time you're looking at it. Refresh whichever tab is currently active.
const REFRESH_MS = 5000
let refreshTimer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  load()
  refreshTimer = setInterval(() => {
    if (activeTab.value === 'rules') load(true)
    else if (activeTab.value === 'runs') loadRecentRuns(true)
  }, REFRESH_MS)
})
onUnmounted(() => { if (refreshTimer) clearInterval(refreshTimer) })
</script>

<template>
  <AppLayout title="Discovery">
    <div class="heading">
      <p>Scheduled protocol scans — runs automatically, or trigger manually.</p>
      <div class="header-actions">
        <template v-if="selectedUuids.length > 0">
          <span style="font-size: 13px; color: var(--text-secondary)">{{ selectedUuids.length }} selected</span>
          <a-button :loading="bulkEnabling" @click="bulkEnable"><template #icon><CheckCircleOutlined /></template>Enable</a-button>
          <a-button :loading="bulkDisabling" @click="bulkDisable"><template #icon><StopOutlined /></template>Disable</a-button>
          <a-button danger :loading="deleting" @click="confirmDeleteSelected"><template #icon><DeleteOutlined /></template>Delete</a-button>
        </template>
        <a-button type="primary" @click="openCreate"><template #icon><PlusOutlined /></template>New Rule</a-button>
      </div>
    </div>

    <a-alert v-if="error" type="error" :message="error" show-icon style="margin-bottom: 16px" />

    <a-tabs :active-key="activeTab" @change="onTabChange">

      <!-- ── Rules tab ───────────────────────────────────────────────────── -->
      <a-tab-pane key="rules" tab="Rules">
        <a-card size="small" class="list-card">
          <div class="toolbar-info">{{ rows.length }} rule{{ rows.length !== 1 ? 's' : '' }}</div>
          <a-table
            :columns="columns"
            :data-source="rows"
            :loading="loading"
            :pagination="{ pageSize: 20, showSizeChanger: true, pageSizeOptions: ['10', '20', '50'] }"
            :scroll="{ x: 'max-content' }"
            :row-selection="rowSelection"
            row-key="uuid"
            size="small"
          >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'protocol'">
              <a-tag :color="protocolColor(record.protocol)">{{ protocolLabel(record.protocol) }}</a-tag>
            </template>

            <template v-else-if="column.key === 'interval_seconds'">
              <span style="color: var(--text-tertiary); font-size: 12px">{{ fmtInterval(record.interval_seconds) }}</span>
            </template>

            <template v-else-if="column.key === 'auto_enable'">
              <a-tag :color="record.auto_enable ? 'green' : 'default'">
                {{ record.auto_enable ? 'yes' : 'no' }}
              </a-tag>
            </template>

            <template v-else-if="column.key === 'status'">
              <a-badge :status="STATUS_COLOR[record.status]" :text="record.status" />
            </template>

            <template v-else-if="column.key === 'last_run_at'">
              <span style="color: var(--text-tertiary); font-size: 12px">{{ fmtDate(record.last_run_at) }}</span>
            </template>

            <template v-else-if="column.key === 'next_run_at'">
              <span style="color: var(--text-tertiary); font-size: 12px">
                {{ record.enabled ? fmtDate(record.next_run_at) : '—' }}
              </span>
            </template>

            <template v-else-if="column.key === 'last_result_json'">
              <span :style="{ color: record.last_result_json?.error ? '#cf1322' : 'var(--text-tertiary)', fontSize: '12px' }">
                {{ resultSummary(record) }}
              </span>
            </template>

            <template v-else-if="column.key === 'enabled'">
              <a-switch :checked="record.enabled" size="small" @change="toggleEnabled(record)" />
            </template>

            <template v-else-if="column.key === 'actions'">
              <a-space>
                <a-button v-if="record.status === 'running'" size="small" title="Pause discovery" @click="pauseRule(record)">
                  <template #icon><PauseCircleOutlined /></template>
                </a-button>
                <a-button v-else size="small" :title="record.status === 'paused' ? 'Resume discovery' : 'Run and review results'" @click="openScanDrawer(record)">
                  <template #icon><PlayCircleOutlined /></template>
                </a-button>
                <a-button size="small" title="Run history" @click="openRunsDrawer(record)">
                  <template #icon><HistoryOutlined /></template>
                </a-button>
                <a-button size="small" @click="openEdit(record)">Edit</a-button>
                <a-button size="small" danger @click="confirmDelete(record)">
                  <template #icon><DeleteOutlined /></template>
                </a-button>
              </a-space>
            </template>
          </template>
        </a-table>
        </a-card>
      </a-tab-pane>

      <!-- ── Recent runs tab ────────────────────────────────────────────── -->
      <a-tab-pane key="runs" tab="Recent Runs">
        <a-card size="small" class="list-card">
          <div class="toolbar-info" style="display: flex; justify-content: space-between; align-items: center">
            <span>{{ recentRuns.length }} recent runs</span>
            <a-button size="small" :loading="recentRunsLoading" @click="loadRecentRuns">Refresh</a-button>
          </div>
          <a-table
            :columns="recentRunsColumns"
            :data-source="recentRuns"
            :loading="recentRunsLoading"
            :pagination="{ pageSize: 20, showSizeChanger: true, pageSizeOptions: ['10', '20', '50'] }"
            row-key="id"
            size="small"
          >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'rule'">
              <span style="font-size: 12px">{{ record.rule_name }}</span>
              <a-tag :color="protocolColor(record.protocol)" style="margin-left: 6px; font-size: 11px">
                {{ record.protocol }}
              </a-tag>
            </template>
            <template v-else-if="column.key === 'started_at'">
              <span style="font-size: 12px; color: var(--text-tertiary)">{{ fmtDate(record.started_at) }}</span>
            </template>
            <template v-else-if="column.key === 'duration_ms'">
              <span style="font-size: 12px; color: var(--text-tertiary)">{{ fmtDuration(record.duration_ms) }}</span>
            </template>
            <template v-else-if="column.key === 'status'">
              <a-badge :status="STATUS_COLOR[record.status]" :text="record.status" />
            </template>
            <template v-else-if="column.key === 'trigger'">
              <a-tag :color="record.trigger === 'manual' ? 'blue' : 'default'" style="font-size: 11px">
                {{ record.trigger }}
              </a-tag>
            </template>
            <template v-else-if="column.key === 'result'">
              <span v-if="record.error" style="font-size: 11px; color: #cf1322">{{ record.error }}</span>
              <span v-else style="font-size: 12px; color: var(--text-tertiary)">
                found {{ record.found }}
                <template v-if="record.saved > 0"> · {{ record.saved }} auto-added</template>
                <template v-if="record.skipped > 0"> · {{ record.skipped }} skipped</template>
              </span>
            </template>
          </template>
          <template #emptyText>
            <div style="padding: 24px 0; text-align: center; color: var(--text-muted); font-size: 13px">
              No runs yet — rules will appear here once they execute.
            </div>
          </template>
        </a-table>
        </a-card>
      </a-tab-pane>

    </a-tabs>

    <DiscoveryRuleDrawer
      v-model:open="drawerOpen"
      :editing="editing"
      @saved="load"
    />

    <DiscoveryDrawer
      v-model:open="scanDrawerOpen"
      :pre-selected-rule-uuid="scanRuleUuid"
      @saved="load"
    />

    <DiscoveryRunsDrawer
      v-model:open="runsDrawerOpen"
      :rule="runsDrawerRule"
    />
  </AppLayout>
</template>

<style scoped>
.heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 16px; }
.heading p { color: var(--text-tertiary); margin: 0; }
.header-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.list-card { border-radius: 9px; }
.list-card :deep(.ant-table-thead > tr > th) { background: var(--bg-table-header); font-size: 12px; font-weight: 650; }
.list-card :deep(.ant-table-tbody > tr:hover > td) { background: var(--bg-table-hover); }
.toolbar-info { color: var(--text-tertiary); font-size: 12px; margin-bottom: 10px; }
</style>
