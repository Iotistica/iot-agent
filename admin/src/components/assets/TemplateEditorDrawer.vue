<script setup lang="ts">
import { ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { PlusOutlined, DeleteOutlined } from '@ant-design/icons-vue'
import type { FormInstance } from 'ant-design-vue'
import { templatesApi, type AssetTemplateData, type AssetSignalData } from '@/api/assets'

const props = defineProps<{
  open: boolean
  editing: AssetTemplateData | null
}>()

const emit = defineEmits<{
  'update:open': [val: boolean]
  saved: []
}>()

const formRef = ref<FormInstance>()
const saving = ref(false)

const templateId = ref('')
const assetType = ref('')
const priority = ref(0)
const requiredSignals = ref<AssetSignalData[]>([])
const optionalSignals = ref<AssetSignalData[]>([])

watch(
  [() => props.open, () => props.editing],
  ([open]) => {
    if (!open) return
    if (props.editing) {
      templateId.value = props.editing.template_id
      assetType.value = props.editing.asset_type
      priority.value = props.editing.priority ?? 0
      requiredSignals.value = props.editing.signals.required.map(s => ({ name: s.name, aliases: [...s.aliases] }))
      optionalSignals.value = (props.editing.signals.optional ?? []).map(s => ({ name: s.name, aliases: [...s.aliases] }))
    } else {
      templateId.value = ''
      assetType.value = ''
      priority.value = 0
      requiredSignals.value = [{ name: '', aliases: [] }]
      optionalSignals.value = []
    }
  },
)

function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50)
}

function onAssetTypeInput() {
  if (!props.editing) {
    templateId.value = slugify(assetType.value)
  }
}

function addSignal(list: AssetSignalData[]) {
  list.push({ name: '', aliases: [] })
}

function removeSignal(list: AssetSignalData[], index: number) {
  list.splice(index, 1)
}

function parseAliases(value: string): string[] {
  return value.split(',').map(s => s.trim()).filter(Boolean)
}

function formatAliases(aliases: string[]): string {
  return aliases.join(', ')
}

async function submit() {
  if (!assetType.value.trim()) {
    message.error('Equipment type is required')
    return
  }
  if (!templateId.value.trim()) {
    message.error('Template ID is required')
    return
  }
  const validRequired = requiredSignals.value.filter(s => s.name.trim() && s.aliases.length > 0)
  if (!validRequired.length) {
    message.error('At least one required signal with aliases is needed')
    return
  }
  const validOptional = optionalSignals.value.filter(s => s.name.trim() && s.aliases.length > 0)

  saving.value = true
  try {
    const signals = {
      required: validRequired,
      ...(validOptional.length ? { optional: validOptional } : {}),
    }
    if (props.editing) {
      await templatesApi.update(props.editing.template_id, { asset_type: assetType.value.trim(), signals, priority: priority.value })
      message.success('Template updated')
    } else {
      await templatesApi.create({ template_id: templateId.value.trim(), asset_type: assetType.value.trim(), signals, priority: priority.value, enabled: true })
      message.success('Template created')
    }
    emit('update:open', false)
    emit('saved')
  } catch (err: unknown) {
    const e = err as { message?: string }
    message.error(e?.message ?? 'Save failed')
  } finally {
    saving.value = false
  }
}

function close() {
  emit('update:open', false)
}
</script>

<template>
  <a-drawer
    :open="open"
    :title="editing ? 'Edit Template' : 'New Template'"
    width="520"
    @close="close"
  >
    <a-form ref="formRef" layout="vertical">
      <a-form-item label="Equipment Type" required>
        <a-input v-model:value="assetType" placeholder="e.g. AHU" @input="onAssetTypeInput" />
      </a-form-item>

      <a-form-item label="Template ID" required>
        <a-input v-model:value="templateId" placeholder="e.g. ahu" :disabled="!!editing" />
      </a-form-item>

      <a-form-item label="Priority" extra="Higher priority templates are evaluated first during classification">
        <a-input-number v-model:value="priority" :min="0" :max="999" style="width: 120px" />
      </a-form-item>

      <a-divider orientation="left" orientation-margin="0" style="font-size: 13px">Required Signals</a-divider>
      <div v-for="(signal, idx) in requiredSignals" :key="'req-' + idx" style="margin-bottom: 12px">
        <div style="display: flex; gap: 8px; align-items: center; margin-bottom: 4px">
          <a-input v-model:value="signal.name" placeholder="Signal name (e.g. pressure)" style="flex: 1" />
          <a-button size="small" danger @click="removeSignal(requiredSignals, idx)">
            <template #icon><DeleteOutlined /></template>
          </a-button>
        </div>
        <a-input
          :value="formatAliases(signal.aliases)"
          placeholder="Aliases (comma-separated, e.g. pressure, dischargePressure, outletPressure)"
          @change="(e: Event) => signal.aliases = parseAliases((e.target as HTMLInputElement).value)"
        />
      </div>
      <a-button size="small" @click="addSignal(requiredSignals)">
        <template #icon><PlusOutlined /></template>
        Add required signal
      </a-button>

      <a-divider orientation="left" orientation-margin="0" style="font-size: 13px; margin-top: 20px">Optional Signals</a-divider>
      <div v-for="(signal, idx) in optionalSignals" :key="'opt-' + idx" style="margin-bottom: 12px">
        <div style="display: flex; gap: 8px; align-items: center; margin-bottom: 4px">
          <a-input v-model:value="signal.name" placeholder="Signal name" style="flex: 1" />
          <a-button size="small" danger @click="removeSignal(optionalSignals, idx)">
            <template #icon><DeleteOutlined /></template>
          </a-button>
        </div>
        <a-input
          :value="formatAliases(signal.aliases)"
          placeholder="Aliases (comma-separated)"
          @change="(e: Event) => signal.aliases = parseAliases((e.target as HTMLInputElement).value)"
        />
      </div>
      <a-button size="small" @click="addSignal(optionalSignals)">
        <template #icon><PlusOutlined /></template>
        Add optional signal
      </a-button>
    </a-form>

    <template #footer>
      <a-space>
        <a-button @click="close">Cancel</a-button>
        <a-button type="primary" :loading="saving" @click="submit">
          {{ editing ? 'Save' : 'Create' }}
        </a-button>
      </a-space>
    </template>
  </a-drawer>
</template>
