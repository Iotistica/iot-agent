<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { protocolColor, protocolLabel } from '@/utils/protocol'
import { dataExplorerPointName } from '@/utils/data-explorer-point-key'
import ResolveUnitModal from '@/components/units/ResolveUnitModal.vue'

interface Point {
  protocol: string
  endpointName: string
  metric: string
  normalizedName?: string
  rawPointName?: string
  rawObjectName?: string
  pointUuid?: string
  provisionalPointId?: string
  value: unknown
  quality?: string
  qualityCode?: string
  rawValue?: unknown
  rawUnit?: string
  sourceTimestamp?: string
  dqStatus?: string
  dqUnitConfidence?: number
  dqIssueCodes?: string[]
  unit?: string
  timestamp: string
  destinationName: string
}

const props = defineProps<{
  open: boolean
  point: Point | null
  sourceName: string
  deviceName: string
  now: number
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()

const resolveModalOpen = ref(false)
const resolveTarget = ref<{ rawUnit: string; protocol: string } | null>(null)
const resolveDisabledReason = computed(() => {
  if (!props.point?.dqIssueCodes?.includes('UNIT_UNRESOLVED')) return 'Only unresolved unit issues can be resolved here.'
  if (!(props.point.rawUnit || props.point.unit)?.trim() || !props.point.protocol) return 'The raw unit or protocol is unavailable.'
  return ''
})

watch(() => props.open, (open) => {
  if (!open) resolveModalOpen.value = false
})

function openResolve() {
  if (resolveDisabledReason.value || !props.point) return
  const rawUnit = props.point.rawUnit || props.point.unit
  if (!rawUnit) return
  resolveTarget.value = { rawUnit, protocol: props.point.protocol }
  resolveModalOpen.value = true
}

function pointName(point: Point) {
  return dataExplorerPointName(point)
}

function originalName(point: Point) {
  return point.rawPointName || point.rawObjectName || point.metric
}

function valueText(value: unknown) {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(2)
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function age(timestamp: string, now: number) {
  const ms = new Date(timestamp).getTime()
  if (!Number.isFinite(ms)) return 'Unknown'
  const seconds = Math.max(0, Math.floor((now - ms) / 1000))
  if (seconds < 5) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

function qualityColor(point: Point) {
  if (point.quality === 'BAD') return 'red'
  const t = new Date(point.timestamp).getTime()
  if (Number.isFinite(t) && props.now - t > 300000) return 'orange'
  return 'green'
}

function qualityLabel(point: Point) {
  if (point.quality === 'BAD') return 'BAD'
  const t = new Date(point.timestamp).getTime()
  if (Number.isFinite(t) && props.now - t > 300000) return 'STALE'
  return point.quality || 'GOOD'
}

function dqColor(status?: string) {
  switch (status?.toLowerCase()) {
    case 'good': return 'green'
    case 'degraded': return 'orange'
    case 'bad': return 'red'
    default: return 'default'
  }
}

function close() {
  emit('update:open', false)
}
</script>

<template>
  <a-drawer
    :open="open"
    title="Point details"
    width="520"
    @close="close"
  >
    <a-descriptions v-if="point" :column="2" size="small" bordered style="margin-bottom: 24px">
      <a-descriptions-item label="Point" :span="2">{{ pointName(point) }}</a-descriptions-item>
      <a-descriptions-item v-if="originalName(point) !== pointName(point)" label="Original name" :span="2">{{ originalName(point) }}</a-descriptions-item>
      <a-descriptions-item label="Source" :span="2">{{ sourceName }}</a-descriptions-item>
      <a-descriptions-item label="Device/Asset" :span="2">{{ deviceName }}</a-descriptions-item>
      <a-descriptions-item label="Protocol">
        <a-tag :color="protocolColor(point.protocol)" style="margin: 0">{{ protocolLabel(point.protocol) }}</a-tag>
      </a-descriptions-item>
      <a-descriptions-item label="Source quality">
        <a-tag :color="qualityColor(point)" style="margin: 0">{{ qualityLabel(point) }}</a-tag>
        <span v-if="point.qualityCode" class="mono-text" style="margin-left: 8px">{{ point.qualityCode }}</span>
      </a-descriptions-item>
      <a-descriptions-item v-if="point.dqStatus" label="Data quality">
        <a-tag :color="dqColor(point.dqStatus)" style="margin: 0">{{ point.dqStatus.toUpperCase() }}</a-tag>
      </a-descriptions-item>
      <a-descriptions-item v-if="point.dqUnitConfidence !== undefined" label="Unit confidence">{{ Math.round(point.dqUnitConfidence * 100) }}%</a-descriptions-item>
      <a-descriptions-item v-if="point.dqIssueCodes?.length" label="Quality issues" :span="2">
        <a-tag v-for="code in point.dqIssueCodes" :key="code" color="orange" style="margin: 0 4px 4px 0">{{ code }}</a-tag>
        <a-tooltip :title="resolveDisabledReason || undefined">
          <span><a-button type="link" size="small" :disabled="!!resolveDisabledReason" @click="openResolve">Resolve</a-button></span>
        </a-tooltip>
      </a-descriptions-item>
      <a-descriptions-item label="Latest value">{{ valueText(point.value) }}</a-descriptions-item>
      <a-descriptions-item label="Unit">{{ point.unit || '—' }}</a-descriptions-item>
      <a-descriptions-item v-if="point.rawValue !== undefined" label="Original value">{{ valueText(point.rawValue) }}</a-descriptions-item>
      <a-descriptions-item v-if="point.rawUnit" label="Original unit">{{ point.rawUnit }}</a-descriptions-item>
      <a-descriptions-item v-if="point.sourceTimestamp" label="Source timestamp" :span="2">{{ point.sourceTimestamp }}</a-descriptions-item>
      <a-descriptions-item label="Last observed" :span="2">
        {{ point.timestamp }} ({{ age(point.timestamp, now) }})
      </a-descriptions-item>
      <a-descriptions-item label="Destination" :span="2">{{ point.destinationName }}</a-descriptions-item>
      <a-descriptions-item v-if="point.pointUuid" label="Point UUID" :span="2"><span class="mono-text">{{ point.pointUuid }}</span></a-descriptions-item>
    </a-descriptions>
  </a-drawer>
  <ResolveUnitModal
    v-model:open="resolveModalOpen"
    :raw-unit="resolveTarget?.rawUnit ?? ''"
    :protocol="resolveTarget?.protocol ?? null"
  />
</template>

<style scoped>
.mono-text {
  font-family: 'JetBrains Mono', 'Fira Code', monospace;
  font-size: 12px;
  color: var(--text-secondary);
  word-break: break-all;
}
</style>
