<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useRoute } from 'vue-router'
import { message, Modal } from 'ant-design-vue'
import { PlusOutlined, EditOutlined, DeleteOutlined, RadarChartOutlined, CheckCircleOutlined, StopOutlined, PlayCircleOutlined, PauseCircleOutlined, HistoryOutlined } from '@ant-design/icons-vue'
import type { TableColumnType } from 'ant-design-vue'
import AppLayout from '@/components/layout/AppLayout.vue'
import { useAuth } from '@/composables/useAuth'
import SourceDrawer from '@/components/sources/SourceDrawer.vue'
import DevicesPanel from '@/components/devices/DevicesPanel.vue'
import DiscoveryDrawer from '@/components/discovery/DiscoveryDrawer.vue'
import DiscoveryRuleDrawer, { type DiscoveryRulePrefill } from '@/components/discovery/DiscoveryRuleDrawer.vue'
import DiscoveryRunsDrawer from '@/components/discovery/DiscoveryRunsDrawer.vue'
import type { Endpoint, EndpointCommunicationQuality, EndpointCreateData, DiscoveryRule } from '@/types'
import { sourcesApi } from '@/api/sources'
import { subscriptionsApi } from '@/api/subscriptions'
import { discoveryRulesApi, discoveryBlocklistApi } from '@/api/discovery'
import { protocolColor, protocolLabel } from '@/utils/protocol'

// Protocols with a real discovery plugin — matches DiscoveryRuleDrawer.vue's
// own hasParamFields list (no snmp plugin exists in this codebase).
const DISCOVERABLE_PROTOCOLS = new Set(['bacnet', 'modbus', 'opcua', 'mqtt'])

const { hasRole } = useAuth()
const route = useRoute()
const VALID_TABS = new Set(['sources', 'devices', 'discovery'])
const activeTab = ref(VALID_TABS.has(route.query.tab as string) ? (route.query.tab as string) : 'sources')
watch(() => route.query.tab, tab => { activeTab.value = VALID_TABS.has(tab as string) ? (tab as string) : 'sources' })

const rows = ref<Endpoint[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const activeProtocol = ref<string | undefined>(undefined)
const search = ref('')
const statusFilter = ref<string | undefined>(undefined)
const enabledFilter = ref<string | undefined>(undefined)
const pageSize = ref(20)
const drawerOpen = ref(false)
const discoveryOpen = ref(false)
const editing = ref<Endpoint | null>(null)
const prefill = ref<EndpointCreateData | null>(null)
const rules = ref<DiscoveryRule[]>([])
const createRuleOpen = ref(false)
const createRulePrefill = ref<DiscoveryRulePrefill | null>(null)
const selectedUuids = ref<string[]>([])
const deleting = ref(false)
const deletingAll = ref(false)
const bulkEnabling = ref(false)
const bulkDisabling = ref(false)

const rowSelection = computed(() => ({
  selectedRowKeys: selectedUuids.value,
  onChange: (keys: string[]) => { selectedUuids.value = keys },
}))

let refreshTimer: ReturnType<typeof setInterval> | null = null

const filteredRows = computed(() => rows.value.filter(r => {
  const q = search.value.trim().toLowerCase()
  const name = (r.metadata?.objectName as string | undefined) || r.name
  const status = !r.enabled ? 'disabled' : (r.health?.communicationQuality ?? 'unknown')
  return (!q || [name, r.name, r.protocol, connSummary(r)].some(v => String(v || '').toLowerCase().includes(q)))
    && (!activeProtocol.value || r.protocol === activeProtocol.value)
    && (!statusFilter.value || status === statusFilter.value)
    && (!enabledFilter.value || (enabledFilter.value === 'enabled' ? r.enabled : !r.enabled))
}))
const protocolOptions = computed(() => Object.keys(protocolCounts.value).sort()
  .map(v => ({ value: v, label: protocolLabel(v) + ' (' + protocolCounts.value[v] + ')' })))
const statusOptions = [
  {value:'good',label:'Connected'}, {value:'degraded',label:'Degraded'},
  {value:'poor',label:'Poor'}, {value:'offline',label:'Offline'},
  {value:'unknown',label:'No data'}, {value:'disabled',label:'Disabled'}
]
function clearFilters() {
  search.value = ''
  activeProtocol.value = undefined
  statusFilter.value = undefined
  enabledFilter.value = undefined
}
const protocolCounts = computed(() => {
  const counts: Record<string, number> = {}
  for (const r of rows.value) {
    counts[r.protocol] = (counts[r.protocol] ?? 0) + 1
  }
  return counts
})

const columns: TableColumnType<Endpoint>[] = [
  { title: 'Name', dataIndex: 'name', key: 'name', ellipsis: true, sorter: (a: Endpoint, b: Endpoint) => ((a.metadata?.objectName as string) || a.name).localeCompare((b.metadata?.objectName as string) || b.name) },
  { title: 'Protocol', key: 'protocol', width: 110, sorter: (a: Endpoint, b: Endpoint) => a.protocol.localeCompare(b.protocol) },
  { title: 'Status', key: 'status', width: 130 },
  { title: 'Last Seen', key: 'last_seen', width: 100 },
  { title: 'Connection', key: 'connection', ellipsis: true },
  { title: 'Rate', key: 'poll_interval', width: 90 },
    { title: 'Enabled', key: 'enabled', width: 90, sorter: (a: Endpoint, b: Endpoint) => Number(a.enabled) - Number(b.enabled) },
  { title: 'Actions', key: 'actions', width: 100, fixed: 'right' },
]

// ── Health helpers ────────────────────────────────────────────────────────────

type QualityMeta = { color: string; dotColor: string; label: string }

const qualityMap: Record<EndpointCommunicationQuality | 'unknown', QualityMeta> = {
  good:     { color: '#52c41a', dotColor: '#52c41a', label: 'Connected'  },
  degraded: { color: '#faad14', dotColor: '#faad14', label: 'Degraded'   },
  poor:     { color: '#ff7a45', dotColor: '#ff7a45', label: 'Poor'       },
  offline:  { color: '#8c8c8c', dotColor: '#8c8c8c', label: 'Offline'    },
  unknown:  { color: '#8c8c8c', dotColor: '#434343', label: 'No data'    },
}

function qualityMeta(ep: Endpoint): QualityMeta {
  if (!ep.enabled) return { color: '#595959', dotColor: '#434343', label: 'Disabled' }
  const q = ep.health?.communicationQuality
  return qualityMap[q ?? 'unknown']
}

function timeSince(ts: string | number | null | undefined): string {
  if (!ts) return ''
  const ms = typeof ts === 'string' ? new Date(ts).getTime() : ts
  if (isNaN(ms)) return ''
  const diff = Math.floor((Date.now() - ms) / 1000)
  if (diff < 5)  return 'just now'
  if (diff < 60) return `${diff}s ago`
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
  return `${Math.floor(diff / 3600)}h ago`
}

// ── Connection summary ────────────────────────────────────────────────────────

function fmtInterval(ms: number): string {
  if (ms >= 60_000) return `${ms / 60_000}m`
  if (ms >= 1_000) return `${ms / 1_000}s`
  return `${ms}ms`
}

function connSummary(ep: Endpoint): string {
  const c = ep.connection
  if (!c) return '—'
  if (ep.protocol === 'modbus') {
    return c.type === 'rtu' ? String(c.serialPort ?? '') : `${c.host ?? ''}:${c.port ?? 502}`
  }
  if (ep.protocol === 'opcua') {
    const raw = String(c.endpointUrl ?? '')
    try {
      const u = new URL(raw)
      return `${u.hostname}:${u.port || 4840}`
    } catch {
      return raw
    }
  }
  if (ep.protocol === 'mqtt') {
    const host = String(c.host ?? c.url ?? '')
    return `${host}:${c.port ?? 1883}`
  }
  if (ep.protocol === 'bacnet') {
    const ip = String(c.ipAddress ?? c.host ?? '')
    const instance = c.deviceInstance != null ? ` · #${c.deviceInstance}` : ''
    return `${ip}${instance}`
  }
  return JSON.stringify(c).slice(0, 40)
}

// ── Discovery rule coverage ──────────────────────────────────────────────────
// "Does an enabled rule already cover this source" isn't uniform across
// protocols — verified by reading each plugin's discover(): opcua/mqtt only
// ever rescan the target named in the rule's own params_json, so coverage
// must be target-matched; modbus's discover() never reads its own options at
// all (always sweeps every configured modbus endpoint via getDiscoveryTargets),
// and bacnet's discoveryTargets is a network/broadcast reach rather than a
// single-device address (one target already found multiple distinct devices
// live) — both are genuinely protocol-level, not a simplification.
function ruleCoversSource(rule: DiscoveryRule, ep: Endpoint): boolean {
  if (!rule.enabled || rule.protocol !== ep.protocol) return false
  if (ep.protocol === 'modbus' || ep.protocol === 'bacnet') return true

  const params = rule.params_json ?? {}
  if (ep.protocol === 'opcua') {
    const urls = (params as Record<string, unknown>).discoveryUrls
    const endpointUrl = String(ep.connection?.endpointUrl ?? '')
    return !!endpointUrl && Array.isArray(urls) && urls.some((u) => String(u) === endpointUrl)
  }
  if (ep.protocol === 'mqtt') {
    const brokerUrl = (params as Record<string, unknown>).brokerUrl
    const host = ep.connection?.host ?? ep.connection?.url
    return !!host && !!brokerUrl && String(brokerUrl).includes(String(host))
  }
  return false
}

function showCreateRuleAction(ep: Endpoint): boolean {
  return DISCOVERABLE_PROTOCOLS.has(ep.protocol) && !rules.value.some((r) => ruleCoversSource(r, ep))
}

function deriveRulePrefillFromSource(ep: Endpoint): DiscoveryRulePrefill {
  const c = ep.connection
  const params: Record<string, any> = {}

  if (ep.protocol === 'opcua') {
    if (c.endpointUrl) params.discoveryUrls = [String(c.endpointUrl)]
    if (c.securityMode) params.securityMode = c.securityMode
    if (c.securityPolicy) params.securityPolicy = c.securityPolicy
    if (c.certificateTrustMode) params.certificateTrustMode = c.certificateTrustMode
    if (c.username) params.username = c.username
    if (c.password) params.password = c.password
  } else if (ep.protocol === 'bacnet') {
    const ip = c.ipAddress ?? c.host
    if (ip) params.discoveryTargets = [String(ip)]
  } else if (ep.protocol === 'modbus') {
    if (c.type !== 'rtu') {
      if (c.host) params.tcpHost = String(c.host)
      if (c.port) params.tcpPort = c.port
    }
    if (typeof c.slaveId === 'number') params.slaveIdRange = [c.slaveId, c.slaveId]
  } else if (ep.protocol === 'mqtt') {
    const host = c.host ?? c.url
    if (host) params.brokerUrl = `mqtt://${String(host)}${c.port ? ':' + c.port : ''}`
    if (c.topic) params.topics = [String(c.topic)]
  }

  return { name: `${ep.protocol} rule — ${ep.name}`, protocol: ep.protocol, params }
}

function openCreateRuleFromSource(ep: Endpoint) {
  createRulePrefill.value = deriveRulePrefillFromSource(ep)
  createRuleOpen.value = true
}

// ── Data loading ──────────────────────────────────────────────────────────────

async function load(showLoader = true) {
  if (showLoader) loading.value = true
  error.value = null
  try {
    rows.value = await sourcesApi.getAll(undefined, { summary: true })
  } catch (err: unknown) {
    const e = err as { message?: string }
    error.value = e?.message ?? 'Failed to load sources'
  } finally {
    loading.value = false
  }
}

async function loadRules() {
  try {
    rules.value = await discoveryRulesApi.getAll()
  } catch {
    // Non-fatal: the "Create discovery rule from source" action just won't
    // appear correctly until the next successful load — sources themselves
    // still work fine.
  }
}

async function toggleEnabled(row: Endpoint) {
  const prev = row.enabled
  row.enabled = !prev
  try {
    await sourcesApi.update(row.uuid, { enabled: !prev })
  } catch {
    row.enabled = prev
    message.error('Failed to update')
  }
}

function openCreate() {
  editing.value = null
  prefill.value = null
  drawerOpen.value = true
}

function openEdit(row: Endpoint) {
  editing.value = row
  prefill.value = null
  drawerOpen.value = true
}

async function subscriptionDeletionWarning(sources: Endpoint[]): Promise<string> {
  const subscriptions = await subscriptionsApi.getAll()
  const names = new Set(sources.map(source => source.name))
  const explicitlySelected = subscriptions.filter(subscription =>
    subscription.route_json?.includeDevices?.some(name => names.has(name)),
  )
  const emptied = explicitlySelected.filter(subscription =>
    subscription.route_json!.includeDevices!.every(name => names.has(name)),
  )
  const broad = subscriptions.filter(subscription => {
    const route = subscription.route_json
    if (route?.sourceFilterMode === 'specific' || route?.includeDevices?.length) return false
    return sources.some(source => !route?.excludeDevices?.includes(source.name) &&
      (!subscription.topics.length || subscription.topics.includes(source.protocol)))
  })
  const parts: string[] = []
  if (explicitlySelected.length) {
    parts.push(`${explicitlySelected.length} subscription${explicitlySelected.length === 1 ? '' : 's'} explicitly select${explicitlySelected.length === 1 ? 's' : ''} these sources; the deleted source associations will be removed.`)
  }
  if (emptied.length) {
    parts.push(`${emptied.length} subscription${emptied.length === 1 ? '' : 's'} will have no selected sources and will receive no source data.`)
  }
  if (broad.length) {
    parts.push(`${broad.length} other subscription${broad.length === 1 ? '' : 's'} select${broad.length === 1 ? 's' : ''} all sources or their protocols and may also be affected.`)
  }
  return parts.length ? ` ${parts.join(' ')}` : ''
}

async function confirmDelete(row: Endpoint) {
  let warning: string
  try {
    warning = await subscriptionDeletionWarning([row])
  } catch {
    message.error('Unable to check associated subscriptions; source was not deleted')
    return
  }
  Modal.confirm({
    title: `Delete "${row.name}"?`,
    content: `This will remove the source and stop data collection from it.${warning}`,
    okType: 'danger',
    okText: 'Delete',
    async onOk() {
      await sourcesApi.remove(row.uuid)
      message.success('Deleted')
      load().catch(() => {})
    },
  })
}

function confirmBlock(row: Endpoint) {
  if (!row.fingerprint) return
  Modal.confirm({
    title: `Block "${row.name}" from discovery?`,
    content: 'This source will be deleted and discovery won\'t re-add it. You can unblock it later from the Discovery Rules tab.',
    okType: 'danger',
    okText: 'Block',
    async onOk() {
      await discoveryBlocklistApi.block({ fingerprint: row.fingerprint!, protocol: row.protocol, name: row.name })
      await sourcesApi.remove(row.uuid)
      message.success('Blocked and deleted')
      load().catch(() => {})
    },
  })
}

async function confirmDeleteAll() {
  let warning: string
  try {
    warning = await subscriptionDeletionWarning(rows.value)
  } catch {
    message.error('Unable to check associated subscriptions; sources were not deleted')
    return
  }
  Modal.confirm({
    title: `Delete all ${rows.value.length} sources?`,
    content: `This removes every source across all protocols — not just the ones currently filtered/shown — and stops data collection from all of them. This cannot be undone from here.${warning}`,
    okType: 'danger',
    okText: 'Delete all',
    async onOk() {
      deletingAll.value = true
      try {
        const { removed } = await sourcesApi.removeAll()
        selectedUuids.value = []
        message.success(`Deleted ${removed} source${removed !== 1 ? 's' : ''}`)
        load().catch(() => {})
      } finally {
        deletingAll.value = false
      }
    },
  })
}

async function confirmDeleteSelected() {
  const count = selectedUuids.value.length
  let warning: string
  try {
    warning = await subscriptionDeletionWarning(rows.value.filter(row => selectedUuids.value.includes(row.uuid)))
  } catch {
    message.error('Unable to check associated subscriptions; sources were not deleted')
    return
  }
  Modal.confirm({
    title: `Delete ${count} source${count !== 1 ? 's' : ''}?`,
    content: `This will remove the selected sources and stop data collection from them.${warning}`,
    okType: 'danger',
    okText: `Delete ${count}`,
    async onOk() {
      deleting.value = true
      try {
        const uuids = [...selectedUuids.value]
        const results = await Promise.allSettled(uuids.map((uuid) => sourcesApi.remove(uuid)))
        const failed = uuids.filter((_, index) => results[index].status === 'rejected')
        selectedUuids.value = failed
        if (failed.length) message.error(`Failed to delete ${failed.length} source${failed.length !== 1 ? 's' : ''}`)
        if (failed.length < count) message.success(`Deleted ${count - failed.length} source${count - failed.length !== 1 ? 's' : ''}`)
        load().catch(() => {})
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
    await Promise.allSettled(uuids.map((uuid) => sourcesApi.update(uuid, { enabled: true })))
    selectedUuids.value = []
    message.success(`Enabled ${uuids.length} source${uuids.length !== 1 ? 's' : ''}`)
    await load()
  } finally {
    bulkEnabling.value = false
  }
}

async function bulkDisable() {
  const uuids = [...selectedUuids.value]
  bulkDisabling.value = true
  try {
    await Promise.allSettled(uuids.map((uuid) => sourcesApi.update(uuid, { enabled: false })))
    selectedUuids.value = []
    message.success(`Disabled ${uuids.length} source${uuids.length !== 1 ? 's' : ''}`)
    await load()
  } finally {
    bulkDisabling.value = false
  }
}

// ── Discovery rules tab ─────────────────────────────────────────────────────
const rulesLoading = ref(false)
const rulesError = ref<string | null>(null)
const ruleDrawerOpen = ref(false)
const ruleEditing = ref<DiscoveryRule | null>(null)
const scanDrawerOpen = ref(false)
const scanRuleUuid = ref<string | undefined>()
const runsDrawerOpen = ref(false)
const runsDrawerRule = ref<DiscoveryRule | null>(null)
const selectedRuleUuids = ref<string[]>([])
const ruleDeleting = ref(false)
const ruleBulkEnabling = ref(false)
const ruleBulkDisabling = ref(false)

const ruleRowSelection = computed(() => ({
  selectedRowKeys: selectedRuleUuids.value,
  onChange: (keys: string[]) => { selectedRuleUuids.value = keys },
}))

const RULE_STATUS_COLOR: Record<string, string> = {
  idle: 'default', running: 'processing', ok: 'success', error: 'error', paused: 'warning',
}

const ruleColumns: TableColumnType<DiscoveryRule>[] = [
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

function fmtRuleInterval(s: number): string {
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

async function loadRulesTab(showLoader = true) {
  if (showLoader) rulesLoading.value = true
  rulesError.value = null
  try {
    rules.value = await discoveryRulesApi.getAll()
  } catch (err: unknown) {
    const e = err as { message?: string }
    rulesError.value = e?.message ?? 'Failed to load discovery rules'
  } finally {
    if (showLoader) rulesLoading.value = false
  }
}

function openRuleCreate() {
  ruleEditing.value = null
  createRulePrefill.value = null
  ruleDrawerOpen.value = true
}

function openRuleEdit(row: DiscoveryRule) {
  ruleEditing.value = row
  ruleDrawerOpen.value = true
}

function openRuleScan(row: DiscoveryRule) {
  scanRuleUuid.value = row.uuid
  scanDrawerOpen.value = true
}

function openRunsDrawer(row: DiscoveryRule) {
  runsDrawerRule.value = row
  runsDrawerOpen.value = true
}

async function toggleRuleEnabled(row: DiscoveryRule) {
  try {
    await discoveryRulesApi.update(row.uuid, { enabled: !row.enabled })
    await loadRulesTab(false)
  } catch {
    message.error('Failed to update')
  }
}

async function pauseRule(row: DiscoveryRule) {
  try {
    await discoveryRulesApi.pause(row.uuid)
    message.success('Discovery paused')
    await loadRulesTab(false)
  } catch {
    message.error('Failed to pause')
  }
}

function confirmDeleteRule(row: DiscoveryRule) {
  Modal.confirm({
    title: `Delete "${row.name}"?`,
    okType: 'danger',
    okText: 'Delete',
    async onOk() {
      await discoveryRulesApi.remove(row.uuid)
      message.success('Deleted')
      await loadRulesTab(false)
    },
  })
}

function confirmDeleteSelectedRules() {
  const count = selectedRuleUuids.value.length
  Modal.confirm({
    title: `Delete ${count} rule${count !== 1 ? 's' : ''}?`,
    okType: 'danger',
    okText: `Delete ${count}`,
    async onOk() {
      ruleDeleting.value = true
      try {
        await Promise.allSettled(selectedRuleUuids.value.map((uuid) => discoveryRulesApi.remove(uuid)))
        selectedRuleUuids.value = []
        message.success(`Deleted ${count} rule${count !== 1 ? 's' : ''}`)
        await loadRulesTab(false)
      } finally {
        ruleDeleting.value = false
      }
    },
  })
}

async function bulkEnableRules() {
  const uuids = [...selectedRuleUuids.value]
  ruleBulkEnabling.value = true
  try {
    await Promise.allSettled(uuids.map((uuid) => discoveryRulesApi.update(uuid, { enabled: true })))
    selectedRuleUuids.value = []
    message.success(`Enabled ${uuids.length} rule${uuids.length !== 1 ? 's' : ''}`)
    await loadRulesTab(false)
  } finally {
    ruleBulkEnabling.value = false
  }
}

async function bulkDisableRules() {
  const uuids = [...selectedRuleUuids.value]
  ruleBulkDisabling.value = true
  try {
    await Promise.allSettled(uuids.map((uuid) => discoveryRulesApi.update(uuid, { enabled: false })))
    selectedRuleUuids.value = []
    message.success(`Disabled ${uuids.length} rule${uuids.length !== 1 ? 's' : ''}`)
    await loadRulesTab(false)
  } finally {
    ruleBulkDisabling.value = false
  }
}

watch(discoveryOpen, (isOpen) => { if (!isOpen) load() })
watch(scanDrawerOpen, (isOpen) => { if (!isOpen) loadRulesTab(false) })

onMounted(() => {
  load()
  loadRules()
  loadRulesTab()
  refreshTimer = setInterval(() => {
    if (activeTab.value === 'sources') load(false)
    else if (activeTab.value === 'discovery') loadRulesTab(false)
  }, 5_000)
})

onUnmounted(() => {
  if (refreshTimer) clearInterval(refreshTimer)
})
</script>

<template>
  <AppLayout title="Sources">
    <a-tabs v-model:active-key="activeTab">
      <a-tab-pane key="sources" tab="Sources">
    <div class="heading">
      <p>Manage connected protocol endpoints and communication health.</p>
      <div class="header-actions">
        <template v-if="selectedUuids.length > 0">
          <span style="font-size: 13px; color: var(--text-secondary)">{{ selectedUuids.length }} selected</span>
          <a-button :loading="bulkEnabling" @click="bulkEnable"><template #icon><CheckCircleOutlined /></template>Enable</a-button>
          <a-button :loading="bulkDisabling" @click="bulkDisable"><template #icon><StopOutlined /></template>Disable</a-button>
          <a-button v-if="hasRole('operator')" danger :loading="deleting" @click="confirmDeleteSelected"><template #icon><DeleteOutlined /></template>Delete</a-button>
        </template>
        <a-button @click="discoveryOpen = true"><template #icon><RadarChartOutlined /></template>Discover</a-button>
        <a-button type="primary" data-testid="sources-add-button" @click="openCreate"><template #icon><PlusOutlined /></template>Add Source</a-button>
        <a-button v-if="rows.length > 0 && hasRole('admin')" danger :loading="deletingAll" :disabled="selectedUuids.length > 0" @click="confirmDeleteAll"><template #icon><DeleteOutlined /></template>Delete All</a-button>
      </div>
    </div>

    <a-alert v-if="error" type="error" :message="error" show-icon style="margin-bottom: 16px" />

    <a-card class="list-card" size="small">
      <div class="filters">
        <a-input v-model:value="search" placeholder="Search source, protocol, connection…" allow-clear class="search" />
        <a-select v-model:value="activeProtocol" :options="protocolOptions" placeholder="All protocols" allow-clear class="filter" />
        <a-select v-model:value="statusFilter" :options="statusOptions" placeholder="All states" allow-clear class="filter" />
        <a-select v-model:value="enabledFilter" :options="[{value:'enabled',label:'Enabled'},{value:'disabled',label:'Disabled'}]" placeholder="All availability" allow-clear class="filter" />
        <a-button @click="clearFilters">Clear</a-button>
      </div>
      <div class="toolbar-info">Showing {{ filteredRows.length }} of {{ rows.length }} sources</div>
    <a-table
      :columns="columns"
      :data-source="filteredRows"
      :loading="loading"
      :pagination="{
        pageSize: pageSize,
        showSizeChanger: true,
        pageSizeOptions: ['20', '50', '100', '200'],
        showTotal: (total: number) => `${total} source${total !== 1 ? 's' : ''}`,
      }"
      :row-selection="rowSelection"
      row-key="uuid"
      size="small"
      :scroll="{ x: 1050 }"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'name'">
          <span :title="record.name">{{ (record.metadata?.objectName as string | undefined) || record.name }}</span>
        </template>

        <template v-else-if="column.key === 'protocol'">
          <a-tag :color="protocolColor(record.protocol)">
            {{ protocolLabel(record.protocol) }}
          </a-tag>
        </template>

        <template v-else-if="column.key === 'status'">
          <a-tooltip
            :title="record.health?.lastError || undefined"
            :color="record.health?.lastError ? '#ff4d4f' : undefined"
          >
            <div class="status-cell">
              <span
                class="status-dot"
                data-testid="source-status-dot"
                :style="{ background: qualityMeta(record).dotColor }"
                :class="{ 'status-dot--pulse': record.health?.communicationQuality === 'good' }">
              </span>
              
              <span class="status-label" data-testid="source-status-label" :style="{ color: qualityMeta(record).color }">
                {{ qualityMeta(record).label }}
              </span>
            </div>
          </a-tooltip>
        </template>

        <template v-else-if="column.key === 'last_seen'">
          <span class="last-seen-cell">{{ record.health?.lastSeen ? timeSince(record.health.lastSeen) : '—' }}</span>
        </template>

        <template v-else-if="column.key === 'connection'">
          <span style="font-size: 13px; color: var(--text-secondary)">{{ connSummary(record) }}</span>
        </template>

        <template v-else-if="column.key === 'enabled'">
          <a-switch
            :checked="record.enabled"
            size="small"
            @change="toggleEnabled(record)"
          />
        </template>

        <template v-else-if="column.key === 'poll_interval'">
          <span v-if="record.protocol === 'opcua' && record.connection?.useSubscription !== false"
            style="color: var(--text-tertiary); font-size: 12px">{{ fmtInterval(record.connection?.publishingInterval ?? 1000) }} pub</span>
          <span v-else style="color: var(--text-tertiary); font-size: 12px">{{ fmtInterval(record.poll_interval) }}</span>
        </template>

        <template v-else-if="column.key === 'actions'">
          <a-space>
            <a-tooltip v-if="hasRole('operator') && showCreateRuleAction(record)" title="Create discovery rule from this source">
              <a-button size="small" @click="openCreateRuleFromSource(record)">
                <template #icon><RadarChartOutlined /></template>
              </a-button>
            </a-tooltip>
            <a-button size="small" data-testid="source-edit" @click="openEdit(record)">
              <template #icon><EditOutlined /></template>
            </a-button>
            <a-tooltip v-if="hasRole('operator') && record.fingerprint" title="Block from discovery">
              <a-button size="small" @click="confirmBlock(record)">
                <template #icon><StopOutlined /></template>
              </a-button>
            </a-tooltip>
            <a-button v-if="hasRole('operator')" size="small" danger @click="confirmDelete(record)">
              <template #icon><DeleteOutlined /></template>
            </a-button>
          </a-space>
        </template>
      </template>
    </a-table>
    </a-card>
      </a-tab-pane>
      <a-tab-pane key="devices" tab="Connected Devices">
        <DevicesPanel />
      </a-tab-pane>

      <!-- ── Discovery Rules tab ──────────────────────────────────────────── -->
      <a-tab-pane key="discovery" tab="Discovery Rules">
        <div class="heading">
          <p>Scheduled protocol scans — runs automatically, or trigger manually.</p>
          <div class="header-actions">
            <template v-if="selectedRuleUuids.length > 0">
              <span style="font-size: 13px; color: var(--text-secondary)">{{ selectedRuleUuids.length }} selected</span>
              <a-button :loading="ruleBulkEnabling" @click="bulkEnableRules"><template #icon><CheckCircleOutlined /></template>Enable</a-button>
              <a-button :loading="ruleBulkDisabling" @click="bulkDisableRules"><template #icon><StopOutlined /></template>Disable</a-button>
              <a-button danger :loading="ruleDeleting" @click="confirmDeleteSelectedRules"><template #icon><DeleteOutlined /></template>Delete</a-button>
            </template>
            <a-button type="primary" @click="openRuleCreate"><template #icon><PlusOutlined /></template>New Rule</a-button>
          </div>
        </div>

        <a-alert v-if="rulesError" type="error" :message="rulesError" show-icon style="margin-bottom: 16px" />

        <a-card size="small" class="list-card">
          <div class="toolbar-info">{{ rules.length }} rule{{ rules.length !== 1 ? 's' : '' }}</div>
          <a-table
            :columns="ruleColumns"
            :data-source="rules"
            :loading="rulesLoading"
            :pagination="{ pageSize: 20, showSizeChanger: true, pageSizeOptions: ['10', '20', '50'] }"
            :scroll="{ x: 'max-content' }"
            :row-selection="ruleRowSelection"
            row-key="uuid"
            size="small"
          >
            <template #bodyCell="{ column, record }">
              <template v-if="column.key === 'protocol'">
                <a-tag :color="protocolColor(record.protocol)">{{ protocolLabel(record.protocol) }}</a-tag>
              </template>

              <template v-else-if="column.key === 'interval_seconds'">
                <span style="color: var(--text-tertiary); font-size: 12px">{{ fmtRuleInterval(record.interval_seconds) }}</span>
              </template>

              <template v-else-if="column.key === 'auto_enable'">
                <a-tag :color="record.auto_enable ? 'green' : 'default'">
                  {{ record.auto_enable ? 'yes' : 'no' }}
                </a-tag>
              </template>

              <template v-else-if="column.key === 'status'">
                <a-badge :status="RULE_STATUS_COLOR[record.status]" :text="record.status" />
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
                <a-switch :checked="record.enabled" size="small" @change="toggleRuleEnabled(record)" />
              </template>

              <template v-else-if="column.key === 'actions'">
                <a-space>
                  <a-button v-if="record.status === 'running'" size="small" title="Pause discovery" @click="pauseRule(record)">
                    <template #icon><PauseCircleOutlined /></template>
                  </a-button>
                  <a-button v-else size="small" :title="record.status === 'paused' ? 'Resume discovery' : 'Run and review results'" @click="openRuleScan(record)">
                    <template #icon><PlayCircleOutlined /></template>
                  </a-button>
                  <a-button size="small" title="Run history" @click="openRunsDrawer(record)">
                    <template #icon><HistoryOutlined /></template>
                  </a-button>
                  <a-button size="small" @click="openRuleEdit(record)">Edit</a-button>
                  <a-button size="small" danger @click="confirmDeleteRule(record)">
                    <template #icon><DeleteOutlined /></template>
                  </a-button>
                </a-space>
              </template>
            </template>
          </a-table>
        </a-card>
      </a-tab-pane>
    </a-tabs>

    <SourceDrawer
      v-model:open="drawerOpen"
      :editing="editing"
      :prefill="prefill"
      @saved="load"
    />

    <DiscoveryDrawer
      v-model:open="discoveryOpen"
      @saved="load"
    />

    <DiscoveryDrawer
      v-model:open="scanDrawerOpen"
      :pre-selected-rule-uuid="scanRuleUuid"
      @saved="() => { loadRulesTab(false); load(false) }"
    />

    <DiscoveryRuleDrawer
      v-model:open="createRuleOpen"
      :editing="null"
      :prefill="createRulePrefill"
      @saved="() => { loadRules(); loadRulesTab(false); load(false) }"
    />

    <DiscoveryRuleDrawer
      v-model:open="ruleDrawerOpen"
      :editing="ruleEditing"
      @saved="() => { loadRules(); loadRulesTab(false) }"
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
.filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
.search { width: 300px; max-width: 100%; }
.filter { width: 170px; max-width: 100%; }
.toolbar-info { color: var(--text-tertiary); font-size: 12px; margin-bottom: 10px; }
.status-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.status-dot--pulse {
  box-shadow: 0 0 0 0 currentColor;
  animation: pulse 2.5s ease-out infinite;
}

@keyframes pulse {
  0%   { box-shadow: 0 0 0 0 rgba(82, 196, 26, 0.6); }
  70%  { box-shadow: 0 0 0 6px rgba(82, 196, 26, 0); }
  100% { box-shadow: 0 0 0 0 rgba(82, 196, 26, 0); }
}

.status-label {
  font-size: 13px;
  font-weight: 500;
}

.last-seen-cell {
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
