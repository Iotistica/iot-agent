<script setup lang="ts">
import { ref } from 'vue'
import type { TableColumnType } from 'ant-design-vue'
import type { NormalizationHealth, NormalizationIssue } from '@/api/dashboard'
import ResolveUnitModal from '@/components/units/ResolveUnitModal.vue'

defineProps<{
  open: boolean
  data: NormalizationHealth | null
}>()

const emit = defineEmits<{ 'update:open': [val: boolean]; resolved: [] }>()

const unknownUnitColumns: TableColumnType<NormalizationIssue>[] = [
  { title: 'Unit', dataIndex: 'label', key: 'label', ellipsis: true },
  { title: 'Protocol', key: 'protocol', width: 110 },
  { title: 'Count', dataIndex: 'count', key: 'count', width: 80, align: 'right' },
  { title: 'First seen', key: 'firstSeen', width: 150 },
  { title: 'Last seen', key: 'lastSeen', width: 150 },
  { title: 'Actions', key: 'actions', width: 90 },
]

const conversionFailureColumns: TableColumnType<NormalizationIssue>[] = [
  { title: 'Conversion', dataIndex: 'label', key: 'label', ellipsis: true },
  { title: 'Protocol', key: 'protocol', width: 110 },
  { title: 'Count', dataIndex: 'count', key: 'count', width: 80, align: 'right' },
  { title: 'First seen', key: 'firstSeen', width: 150 },
  { title: 'Last seen', key: 'lastSeen', width: 150 },
]

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString()
}

const resolveModalOpen = ref(false)
const resolveTarget = ref<NormalizationIssue | null>(null)

function openResolve(record: NormalizationIssue): void {
  resolveTarget.value = record
  resolveModalOpen.value = true
}
</script>

<template>
  <a-drawer
    :open="open"
    title="Normalization Health — Details"
    width="760"
    @close="emit('update:open', false)"
  >
    <a-tabs>
      <a-tab-pane key="unknown-units" :tab="`Unknown Units (${data?.unknownUnits.count ?? 0})`">
        <a-table
          :columns="unknownUnitColumns"
          :data-source="data?.unknownUnits.items ?? []"
          :pagination="{ pageSize: 20, size: 'small' }"
          row-key="label"
          size="small"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'protocol'">
              <span style="font-size:12px; color:var(--text-tertiary)">{{ record.protocol ?? '—' }}</span>
            </template>
            <template v-else-if="column.key === 'firstSeen'">
              <span style="font-size:11px; color:var(--text-muted)">{{ fmtDate(record.firstSeen) }}</span>
            </template>
            <template v-else-if="column.key === 'lastSeen'">
              <span style="font-size:11px; color:var(--text-muted)">{{ fmtDate(record.lastSeen) }}</span>
            </template>
            <template v-else-if="column.key === 'actions'">
              <a-button type="link" size="small" @click="openResolve(record)">Resolve</a-button>
            </template>
          </template>
          <template #emptyText>
            <div style="padding: 32px 0; text-align: center; color: var(--text-tertiary)">
              No unknown units observed since the agent last started.
            </div>
          </template>
        </a-table>
      </a-tab-pane>

      <a-tab-pane key="conversion-failures" :tab="`Conversion Failures (${data?.conversionFailures.count ?? 0})`">
        <a-table
          :columns="conversionFailureColumns"
          :data-source="data?.conversionFailures.items ?? []"
          :pagination="{ pageSize: 20, size: 'small' }"
          row-key="label"
          size="small"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'protocol'">
              <span style="font-size:12px; color:var(--text-tertiary)">{{ record.protocol ?? '—' }}</span>
            </template>
            <template v-else-if="column.key === 'firstSeen'">
              <span style="font-size:11px; color:var(--text-muted)">{{ fmtDate(record.firstSeen) }}</span>
            </template>
            <template v-else-if="column.key === 'lastSeen'">
              <span style="font-size:11px; color:var(--text-muted)">{{ fmtDate(record.lastSeen) }}</span>
            </template>
          </template>
          <template #emptyText>
            <div style="padding: 32px 0; text-align: center; color: var(--text-tertiary)">
              No conversion failures observed since the agent last started.
            </div>
          </template>
        </a-table>
      </a-tab-pane>
    </a-tabs>
  </a-drawer>

  <ResolveUnitModal
    v-model:open="resolveModalOpen"
    :raw-unit="resolveTarget?.label ?? ''"
    :protocol="resolveTarget?.protocol ?? null"
    @resolved="emit('resolved')"
  />
</template>
