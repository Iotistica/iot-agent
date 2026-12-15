<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { message, Modal } from 'ant-design-vue'
import { EditOutlined, DeleteOutlined } from '@ant-design/icons-vue'
import type { TableColumnType } from 'ant-design-vue'
import TemplateEditorDrawer from './TemplateEditorDrawer.vue'
import { templatesApi, type AssetTemplateData } from '@/api/assets'

const rows = ref<AssetTemplateData[]>([])
const loading = ref(false)
const drawerOpen = ref(false)
const editing = ref<AssetTemplateData | null>(null)

async function load() {
  loading.value = true
  try {
    rows.value = await templatesApi.getAll()
  } catch (err: unknown) {
    const e = err as { message?: string }
    message.error(e?.message ?? 'Failed to load templates')
  } finally {
    loading.value = false
  }
}

function openCreate() {
  editing.value = null
  drawerOpen.value = true
}

function openEdit(row: AssetTemplateData) {
  editing.value = row
  drawerOpen.value = true
}

function confirmDelete(row: AssetTemplateData) {
  Modal.confirm({
    title: `Delete template "${row.asset_type}"?`,
    content: 'This will not affect assets already created from this template.',
    okType: 'danger',
    okText: 'Delete',
    async onOk() {
      await templatesApi.remove(row.template_id)
      message.success('Template deleted')
      await load()
    },
  })
}

function signalNames(signals: AssetTemplateData['signals']['required']): string {
  return signals.map(s => s.name).join(', ')
}

async function toggleEnabled(row: AssetTemplateData) {
  try {
    await templatesApi.toggleEnabled(row.template_id, !row.enabled)
    await load()
  } catch {
    message.error('Failed to update')
  }
}

const columns = computed<TableColumnType<AssetTemplateData>[]>(() => [
  { title: 'Equipment Type', dataIndex: 'asset_type', key: 'asset_type', width: 160, sorter: (a: AssetTemplateData, b: AssetTemplateData) => a.asset_type.localeCompare(b.asset_type) },
  { title: 'Template ID', dataIndex: 'template_id', key: 'template_id', width: 140 },
  { title: 'Priority', dataIndex: 'priority', key: 'priority', width: 90, sorter: (a: AssetTemplateData, b: AssetTemplateData) => a.priority - b.priority },
  { title: 'Required Signals', key: 'required', ellipsis: true },
  { title: 'Optional Signals', key: 'optional', ellipsis: true },
  { title: 'Enabled', key: 'enabled', width: 90, sorter: (a: AssetTemplateData, b: AssetTemplateData) => Number(a.enabled) - Number(b.enabled) },
  { title: 'Actions', key: 'actions', width: 120, fixed: 'right' },
])

defineExpose({ openCreate })

onMounted(load)
</script>

<template>
  <a-card size="small" class="list-card">
    <div class="toolbar-info">{{ rows.length }} template{{ rows.length !== 1 ? 's' : '' }}</div>

    <a-table
      :columns="columns"
      :data-source="rows"
      :loading="loading"
      :pagination="false"
      row-key="template_id"
      size="small"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'enabled'">
          <a-switch :checked="record.enabled" size="small" @change="toggleEnabled(record)" />
        </template>

        <template v-else-if="column.key === 'required'">
          <span style="font-size: 12px">{{ signalNames(record.signals.required) }}</span>
        </template>

        <template v-else-if="column.key === 'optional'">
          <span style="font-size: 12px; color: var(--text-tertiary)">
            {{ record.signals.optional?.length ? signalNames(record.signals.optional) : '—' }}
          </span>
        </template>

        <template v-else-if="column.key === 'actions'">
          <a-space>
            <a-button size="small" @click="openEdit(record)">
              <template #icon><EditOutlined /></template>
            </a-button>
            <a-button size="small" danger @click="confirmDelete(record)">
              <template #icon><DeleteOutlined /></template>
            </a-button>
          </a-space>
        </template>
      </template>

      <template #emptyText>
        <div style="padding: 24px 0; text-align: center; color: var(--text-muted); font-size: 13px">
          No templates yet — create one to define reusable signal patterns for asset identification.
        </div>
      </template>
    </a-table>
  </a-card>

  <TemplateEditorDrawer v-model:open="drawerOpen" :editing="editing" @saved="load" />
</template>

<style scoped>
.list-card { border-radius: 9px; }
.list-card :deep(.ant-table-thead > tr > th) { background: var(--bg-table-header); font-size: 12px; font-weight: 650; }
.list-card :deep(.ant-table-tbody > tr:hover > td) { background: var(--bg-table-hover); }
.toolbar-info { color: var(--text-tertiary); font-size: 12px; margin-bottom: 10px; }
</style>
