<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { message } from 'ant-design-vue'
import type { FormInstance } from 'ant-design-vue'
import { QuestionCircleOutlined } from '@ant-design/icons-vue'
import type { Destination, DestinationFormData } from '@/types'
import { destinationsApi } from '@/api/destinations'
import DestinationConfigFields from './DestinationConfigFields.vue'
import { useProStatus } from '@/composables/useProStatus'

const { proInstalled } = useProStatus()

const props = defineProps<{
  open: boolean
  editing: Destination | null
  provisioned?: boolean
}>()

const emit = defineEmits<{
  'update:open': [val: boolean]
  saved: []
}>()

const ALL_DESTINATION_TYPES = ['iotistica', 'mqtt', 'influxdb', 'timescaledb', 'databricks', 'azure', 'aws', 'gcp', 'noop']
const PRO_DESTINATION_TYPES = new Set(['influxdb', 'azure', 'aws', 'gcp'])
const DEMO_DESTINATION_TYPES = new Set(['noop'])
const DESTINATION_TYPES = computed(() =>
  props.provisioned ? ALL_DESTINATION_TYPES : ALL_DESTINATION_TYPES.filter((t) => t !== 'iotistica'),
)
const TESTABLE_TYPES = ['influxdb', 'mqtt', 'timescaledb', 'socket', 'databricks']

const CONFIG_TEMPLATES: Record<string, Record<string, unknown>> = {
  azure: {
    provider: 'azure',
    hostName: 'your-hub.azure-devices.net',
    deviceId: 'your-device-id',
    auth: {
      type: 'sas',
      sharedAccessKey: '',
      tokenTtlSeconds: 3600,
    },
  },
  aws: {
    provider: 'aws',
    endpoint: 'xxxxxxxxxxxx.iot.us-east-1.amazonaws.com',
    port: 8883,
    deviceId: 'your-device-id',
    topicTemplate: 'devices/{deviceId}/messages/events/{endpoint}',
    auth: {
      type: 'mtls',
      cert: '-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----',
      key: '-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----',
      ca: '-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----',
    },
  },
  databricks: {
    serverEndpoint: '',
    workspaceUrl: '',
    workspaceId: '',
    clientId: '',
    clientSecret: '',
    tableName: '',
  },
  gcp: {
    provider: 'gcp',
    endpoint: 'mqtt.googleapis.com',
    port: 8883,
    clientId: 'projects/{project}/locations/{region}/registries/{registry}/devices/{deviceId}',
    username: 'unused',
    topicTemplate: '/devices/{deviceId}/events/{endpoint}',
    auth: {
      type: 'jwt',
      jwt: '',
    },
    ca: '',
  },
}

function templateFor(type: string): Record<string, unknown> {
  return CONFIG_TEMPLATES[type] ? structuredClone(CONFIG_TEMPLATES[type]) : {}
}

const formRef = ref<FormInstance>()
const saving = ref(false)
const testing = ref(false)
const testResult = ref<{ ok: boolean; message?: string; error?: string } | null>(null)

const canTest = computed(() => TESTABLE_TYPES.includes(form.value.type))

const defaultType = computed(() => props.provisioned ? 'iotistica' : 'mqtt')

const form = ref<DestinationFormData>({
  name: '',
  type: defaultType.value,
  config_json: {},
  enabled: true,
  use_for_commands: false,
})

watch(
  () => props.open,
  (open) => {
    if (!open) return
    testResult.value = null
    if (props.editing) {
      form.value = {
        name: props.editing.name,
        type: props.editing.type,
        config_json: props.editing.config_json ?? {},
        enabled: props.editing.enabled,
        use_for_commands: props.editing.use_for_commands,
      }
    } else {
      form.value = { name: '', type: defaultType.value, config_json: templateFor(defaultType.value), enabled: true, use_for_commands: false }
    }
  },
)

function onTypeChange(newType: string) {
  form.value.config_json = templateFor(newType)
  testResult.value = null
}

async function testConnection() {
  testResult.value = null
  testing.value = true
  try {
    const result = await destinationsApi.test({
      type: form.value.type,
      config_json: form.value.config_json ?? {},
    })
    testResult.value = result
  } catch (err: unknown) {
    const e = err as { message?: string }
    testResult.value = { ok: false, error: e?.message ?? 'Test failed' }
  } finally {
    testing.value = false
  }
}

async function submit() {
  try {
    await formRef.value?.validate()
  } catch (err: unknown) {
    const e = err as { errorFields?: Array<{ name: (string | number)[]; errors: string[] }> }
    const firstError = e?.errorFields?.[0]
    message.error(firstError ? `${firstError.name.join('.')}: ${firstError.errors[0]}` : 'Please fix the highlighted fields')
    return
  }

  saving.value = true
  try {
    if (props.editing) {
      await destinationsApi.update(props.editing.id, form.value)
      message.success('Destination updated')
    } else {
      await destinationsApi.create(form.value)
      message.success('Destination created')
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

const showBufferConfig = computed(() => form.value.type !== 'iotistica' && form.value.type !== 'noop')

const bufferConfig = computed({
  get: () => (form.value.config_json?.buffer ?? {}) as Record<string, unknown>,
  set: (val: Record<string, unknown>) => {
    form.value.config_json = { ...form.value.config_json, buffer: val }
  },
})

function setBuffer(key: string, value: unknown) {
  const current = (form.value.config_json?.buffer ?? {}) as Record<string, unknown>
  form.value.config_json = { ...form.value.config_json, buffer: { ...current, [key]: value } }
}

function close() {
  emit('update:open', false)
}
</script>

<template>
  <a-drawer
    :open="open"
    :title="editing ? 'Edit Destination' : 'New Destination'"
    width="560"
    @close="close"
  >
    <a-form
      ref="formRef"
      :model="form"
      layout="vertical"
      autocomplete="off"
    >
      <a-form-item
        label="Name"
        name="name"
        :rules="[{ required: true, message: 'Name is required' }]"
      >
        <a-input v-model:value="form.name" placeholder="e.g. Cloud MQTT" />
      </a-form-item>

      <a-form-item label="Type" name="type">
        <a-select v-model:value="form.type" @change="onTypeChange">
          <a-select-option
            v-for="t in DESTINATION_TYPES"
            :key="t"
            :value="t"
            :disabled="PRO_DESTINATION_TYPES.has(t) && !proInstalled"
          >
            <a-tooltip
              v-if="PRO_DESTINATION_TYPES.has(t) && !proInstalled"
              title="Requires an active license"
            >
              <span style="color: var(--text-placeholder)">{{ t }}</span>
              <a-tag color="gold" style="font-size:10px;padding:0 4px;height:16px;line-height:16px;margin-left:4px;border-radius:3px">Pro</a-tag>
            </a-tooltip>
            <template v-else>
              {{ t }}
              <a-tag v-if="DEMO_DESTINATION_TYPES.has(t)" color="purple" style="font-size:10px;padding:0 4px;height:16px;line-height:16px;margin-left:4px;border-radius:3px">Demo</a-tag>
            </template>
          </a-select-option>
        </a-select>
      </a-form-item>

      <a-divider orientation="left" orientation-margin="0">Connection</a-divider>

      <DestinationConfigFields
        :type="form.type"
        :model-value="form.config_json ?? {}"
        @update:model-value="form.config_json = $event"
      />

      <template v-if="showBufferConfig">
        <a-divider orientation="left" orientation-margin="0">Offline Buffer</a-divider>

        <a-form-item>
          <template #label>
            Buffer enabled
            <a-tooltip title="Disable when the broker handles its own offline queuing (e.g. EMQX persistent sessions, HiveMQ queues)">
              <QuestionCircleOutlined style="margin-left: 4px; color: var(--text-muted)" />
            </a-tooltip>
          </template>
          <a-switch
            :checked="(bufferConfig.enabled as boolean) !== false"
            @change="setBuffer('enabled', $event)"
          />
        </a-form-item>

        <template v-if="(bufferConfig.enabled as boolean) !== false">
          <a-form-item label="Max buffered records">
            <a-input-number
              :value="(bufferConfig.maxBufferRecords as number) ?? 50000"
              :min="100"
              :max="500000"
              :step="1000"
              style="width: 100%"
              @update:value="setBuffer('maxBufferRecords', $event)"
            />
            <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Hard cap on records stored offline (default: 50 000)</div>
          </a-form-item>

          <a-form-item label="Max buffer size (MB)">
            <a-input-number
              :value="(bufferConfig.maxBufferMb as number) ?? 50"
              :min="1"
              :max="500"
              style="width: 100%"
              @update:value="setBuffer('maxBufferMb', $event)"
            />
            <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Hard cap on total buffered data size (default: 50 MB)</div>
          </a-form-item>

          <a-form-item label="Data retention (hours)">
            <a-input-number
              :value="(bufferConfig.ttlHours as number) ?? 72"
              :min="1"
              :max="720"
              style="width: 100%"
              @update:value="setBuffer('ttlHours', $event)"
            />
            <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">How long buffered records are kept before expiry (default: 72h)</div>
          </a-form-item>

          <a-form-item label="Max retries">
            <a-input-number
              :value="(bufferConfig.maxRetries as number) ?? 3"
              :min="1"
              :max="10"
              style="width: 100%"
              @update:value="setBuffer('maxRetries', $event)"
            />
            <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Per-message retry attempts before dropping (default: 3)</div>
          </a-form-item>

          <a-form-item label="Flush batch size">
            <a-input-number
              :value="(bufferConfig.flushBatchSize as number) ?? 100"
              :min="10"
              :max="1000"
              :step="10"
              style="width: 100%"
              @update:value="setBuffer('flushBatchSize', $event)"
            />
            <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Records sent per flush cycle on reconnect (default: 100)</div>
          </a-form-item>
        </template>
      </template>

      <a-form-item v-if="form.type === 'mqtt'" name="use_for_commands">
        <template #label>
          Use for device-write commands
          <a-tooltip title="Subscribes on this broker for inbound device-write commands and publishes results back on it. Only one destination can be flagged at a time — enabling it here clears the flag on any other destination.">
            <QuestionCircleOutlined style="margin-left: 4px; color: var(--text-muted)" />
          </a-tooltip>
        </template>
        <a-switch v-model:checked="form.use_for_commands" />
      </a-form-item>

      <a-alert
        v-if="testResult"
        :type="testResult.ok ? 'success' : 'error'"
        :message="testResult.ok ? testResult.message : testResult.error"
        show-icon
        style="margin-top: 4px"
      />
    </a-form>

    <template #footer>
      <a-space style="width: 100%; justify-content: space-between">
        <a-button
          v-if="canTest"
          :loading="testing"
          @click="testConnection"
        >
          Test Connection
        </a-button>
        <span v-else />
        <a-space>
          <a-button @click="close">Cancel</a-button>
          <a-button type="primary" :loading="saving" @click="submit">
            {{ editing ? 'Save' : 'Create' }}
          </a-button>
        </a-space>
      </a-space>
    </template>
  </a-drawer>
</template>
