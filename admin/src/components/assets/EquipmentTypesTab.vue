<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { message, Modal } from 'ant-design-vue'
import { DeleteOutlined } from '@ant-design/icons-vue'
import type { TableColumnType } from 'ant-design-vue'
import { equipmentTypesApi, type EquipmentType, type EquipmentTypeFormData } from '@/api/equipment-types'
import type { FormInstance } from 'ant-design-vue'

const rows = ref<EquipmentType[]>([])
const loading = ref(false)
const drawerOpen = ref(false)
const editing = ref<EquipmentType | null>(null)
const formRef = ref<FormInstance>()
const saving = ref(false)

const blankForm = (): EquipmentTypeFormData => ({ name: '', description: null })
const form = ref<EquipmentTypeFormData>(blankForm())

const columns: TableColumnType<EquipmentType>[] = [
  { title: 'Name', dataIndex: 'name', key: 'name', sorter: (a: EquipmentType, b: EquipmentType) => a.name.localeCompare(b.name) },
  { title: 'Description', dataIndex: 'description', key: 'description', ellipsis: true },
  { title: 'Actions', key: 'actions', width: 120, fixed: 'right' },
]

async function load() {
  loading.value = true
  try {
    rows.value = await equipmentTypesApi.getAll()
  } catch (err: unknown) {
    const e = err as { message?: string }
    message.error(e?.message ?? 'Failed to load equipment types')
  } finally {
    loading.value = false
  }
}

function openCreate() {
  editing.value = null
  form.value = blankForm()
  drawerOpen.value = true
}

function openEdit(row: EquipmentType) {
  editing.value = row
  form.value = { name: row.name, description: row.description }
  drawerOpen.value = true
}

function confirmDelete(row: EquipmentType) {
  Modal.confirm({
    title: `Delete "${row.name}"?`,
    okType: 'danger',
    okText: 'Delete',
    async onOk() {
      await equipmentTypesApi.remove(row.id)
      message.success('Deleted')
      await load()
    },
  })
}

async function submit() {
  await formRef.value?.validate()
  saving.value = true
  try {
    if (editing.value) {
      await equipmentTypesApi.update(editing.value.id, form.value)
      message.success('Equipment type updated')
    } else {
      await equipmentTypesApi.create(form.value)
      message.success('Equipment type created')
    }
    drawerOpen.value = false
    await load()
  } catch (err: unknown) {
    const e = err as { message?: string }
    message.error(e?.message ?? 'Save failed')
  } finally {
    saving.value = false
  }
}

defineExpose({ openCreate })

onMounted(load)
</script>

<template>
  <a-card size="small" class="list-card">
    <div class="toolbar-info">{{ rows.length }} equipment type{{ rows.length !== 1 ? 's' : '' }}</div>

    <a-table
      :columns="columns"
      :data-source="rows"
      :loading="loading"
      :pagination="false"
      row-key="id"
      size="small"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'description'">
          <span style="font-size: 12px; color: var(--text-tertiary)">{{ record.description ?? '—' }}</span>
        </template>
        <template v-else-if="column.key === 'actions'">
          <a-space>
            <a-button size="small" @click="openEdit(record)">Edit</a-button>
            <a-button size="small" danger @click="confirmDelete(record)">
              <template #icon><DeleteOutlined /></template>
            </a-button>
          </a-space>
        </template>
      </template>

      <template #emptyText>
        <div style="padding: 24px 0; text-align: center; color: var(--text-muted); font-size: 13px">
          No equipment types yet — add one to standardize your asset classification.
        </div>
      </template>
    </a-table>
  </a-card>

  <a-drawer
    :open="drawerOpen"
    :title="editing ? 'Edit Equipment Type' : 'New Equipment Type'"
    width="420"
    @close="drawerOpen = false"
  >
    <a-form ref="formRef" :model="form" layout="vertical">
      <a-form-item label="Name" name="name" :rules="[{ required: true, message: 'Name is required' }]">
        <a-input v-model:value="form.name" placeholder="e.g. Pump" />
      </a-form-item>
      <a-form-item label="Description" name="description">
        <a-textarea v-model:value="form.description" :rows="2" placeholder="Optional description" />
      </a-form-item>
    </a-form>

    <template #footer>
      <a-space>
        <a-button @click="drawerOpen = false">Cancel</a-button>
        <a-button type="primary" :loading="saving" @click="submit">
          {{ editing ? 'Save' : 'Create' }}
        </a-button>
      </a-space>
    </template>
  </a-drawer>
</template>

<style scoped>
.list-card { border-radius: 9px; }
.list-card :deep(.ant-table-thead > tr > th) { background: var(--bg-table-header); font-size: 12px; font-weight: 650; }
.list-card :deep(.ant-table-tbody > tr:hover > td) { background: var(--bg-table-hover); }
.toolbar-info { color: var(--text-tertiary); font-size: 12px; margin-bottom: 10px; }
</style>
