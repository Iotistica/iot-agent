<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { message, Modal } from 'ant-design-vue'
import {
  PlusOutlined, EditOutlined, DeleteOutlined,
  WifiOutlined, CheckCircleOutlined, ApiOutlined
} from '@ant-design/icons-vue'
import { mqttApi, type MqttBroker } from '@/api/mqtt'
import { useAuth } from '@/composables/useAuth'

const { hasRole } = useAuth()

const emit = defineEmits<{
  (e: 'broker-changed'): void
}>()

const brokers = ref<MqttBroker[]>([])
const activeBrokerId = ref<number | null>(null)
const loading = ref(true)

// Drawer state
const drawerOpen = ref(false)
const drawerMode = ref<'add' | 'edit'>('add')
const editingId = ref<number | null>(null)
const form = ref({ name: '', url: '', username: '', password: '' })
const saving = ref(false)
const testingId = ref<number | null>(null)
const testResult = ref<{ id: number; ok: boolean; error?: string } | null>(null)

async function load() {
  try {
    const data = await mqttApi.getBrokers()
    brokers.value = data.brokers
    activeBrokerId.value = data.activeBrokerId
  } catch {
    // ignore
  } finally {
    loading.value = false
  }
}

function openAdd() {
  drawerMode.value = 'add'
  editingId.value = null
  form.value = { name: '', url: 'mqtt://', username: '', password: '' }
  drawerOpen.value = true
}

function openEdit(broker: MqttBroker) {
  drawerMode.value = 'edit'
  editingId.value = broker.id
  form.value = {
    name: broker.name,
    url: broker.url,
    username: broker.username ?? '',
    password: broker.password ?? '',
  }
  drawerOpen.value = true
}

async function save() {
  const { name, url, username, password } = form.value
  if (!name.trim() || !url.trim()) {
    message.warning('Name and URL are required')
    return
  }
  saving.value = true
  try {
    if (drawerMode.value === 'add') {
      await mqttApi.createBroker({
        name: name.trim(),
        url: url.trim(),
        username: username.trim() || undefined,
        password: password || undefined,
      })
      message.success('Broker connection added')
    } else if (editingId.value != null) {
      await mqttApi.updateBroker(editingId.value, {
        name: name.trim(),
        url: url.trim(),
        username: username.trim() || null,
        password: password || null,
      })
      message.success('Broker connection updated')
    }
    drawerOpen.value = false
    await load()
    emit('broker-changed')
  } catch (e: any) {
    message.error(e?.response?.data?.error ?? e?.message ?? 'Save failed')
  } finally {
    saving.value = false
  }
}

function confirmDelete(broker: MqttBroker) {
  Modal.confirm({
    title: `Delete "${broker.name}"?`,
    content: 'This broker connection will be permanently removed.',
    okText: 'Delete',
    okType: 'danger',
    async onOk() {
      try {
        await mqttApi.deleteBroker(broker.id)
        message.success('Broker connection deleted')
        await load()
        emit('broker-changed')
      } catch (e: any) {
        message.error(e?.response?.data?.error ?? e?.message ?? 'Delete failed')
      }
    },
  })
}

async function testConnection(broker: MqttBroker) {
  testingId.value = broker.id
  testResult.value = null
  try {
    const result = await mqttApi.testBroker(broker.id)
    testResult.value = { id: broker.id, ...result }
  } catch (e: any) {
    testResult.value = { id: broker.id, ok: false, error: e?.response?.data?.error ?? e?.message ?? 'Test failed' }
  } finally {
    testingId.value = null
  }
}

onMounted(load)
</script>

<template>
  <div class="mqtt-settings">
    <div class="settings-header">
      <div>
        <p class="intro">
          Manage MQTT broker connections. Add external brokers or configure the local
          Mosquitto instance. Switch between brokers from the Monitor tab's dropdown.
        </p>
      </div>
      <a-button v-if="hasRole('admin')" type="primary" @click="openAdd">
        <template #icon><PlusOutlined /></template>
        Add Connection
      </a-button>
    </div>

    <a-spin :spinning="loading">
      <div class="broker-list">
        <a-card
          v-for="broker in brokers"
          :key="broker.id"
          size="small"
          class="broker-card"
          :class="{ 'broker-active': broker.id === activeBrokerId }"
        >
          <div class="broker-row">
            <div class="broker-info">
              <div class="broker-name-row">
                <ApiOutlined class="broker-icon" />
                <span class="broker-name">{{ broker.name }}</span>
                <a-tag v-if="broker.isLocal" color="blue" class="broker-tag">managed</a-tag>
                <a-tag v-if="broker.id === activeBrokerId" color="green" class="broker-tag">connected</a-tag>
              </div>
              <div class="broker-url">{{ broker.url }}</div>
              <div v-if="broker.username && !broker.isLocal" class="broker-cred">
                User: {{ broker.username }}
              </div>
              <div v-if="broker.isLocal" class="broker-cred">
                Credentials from agent environment variables
              </div>
            </div>
            <div class="broker-actions">
              <a-button
                size="small"
                :loading="testingId === broker.id"
                @click="testConnection(broker)"
              >
                <template #icon><WifiOutlined /></template>
                Test
              </a-button>
              <a-button
                v-if="hasRole('admin')"
                size="small"
                @click="openEdit(broker)"
              >
                <template #icon><EditOutlined /></template>
              </a-button>
              <a-button
                v-if="hasRole('admin') && !broker.isLocal"
                size="small"
                danger
                @click="confirmDelete(broker)"
              >
                <template #icon><DeleteOutlined /></template>
              </a-button>
            </div>
          </div>

          <!-- Test result inline -->
          <a-alert
            v-if="testResult?.id === broker.id && testResult.ok"
            type="success"
            show-icon
            class="test-alert"
          >
            <template #icon><CheckCircleOutlined /></template>
            <template #message>Connection successful</template>
          </a-alert>
          <a-alert
            v-else-if="testResult?.id === broker.id && !testResult.ok"
            type="error"
            :message="testResult.error ?? 'Connection failed'"
            show-icon
            class="test-alert"
          />
        </a-card>

        <div v-if="!loading && brokers.length === 0" class="empty">
          No broker connections configured.
        </div>
      </div>
    </a-spin>

    <!-- Add/Edit Drawer -->
    <a-drawer
      :open="drawerOpen"
      :title="drawerMode === 'add' ? 'Add Broker Connection' : 'Edit Broker Connection'"
      :width="420"
      @close="drawerOpen = false"
    >
      <a-form layout="vertical">
        <a-form-item label="Name" required>
          <a-input v-model:value="form.name" placeholder="e.g. Cloud EMQX" />
        </a-form-item>
        <a-form-item label="Broker URL" required>
          <a-input
            v-model:value="form.url"
            placeholder="mqtt://broker.example.com:1883"
            style="font-family: monospace; font-size: 13px"
          />
          <div style="font-size: 12px; color: var(--text-tertiary); margin-top: 4px">
            Use <code>mqtt://</code> for plain TCP or <code>mqtts://</code> for TLS.
          </div>
        </a-form-item>
        <a-form-item label="Username">
          <a-input v-model:value="form.username" placeholder="Optional" autocomplete="off" />
        </a-form-item>
        <a-form-item label="Password">
          <a-input-password v-model:value="form.password" placeholder="Optional" autocomplete="off" />
        </a-form-item>
      </a-form>

      <template #footer>
        <div style="display: flex; gap: 8px; justify-content: flex-end">
          <a-button @click="drawerOpen = false">Cancel</a-button>
          <a-button
            type="primary"
            :loading="saving"
            :disabled="!form.name.trim() || !form.url.trim()"
            @click="save"
          >
            {{ drawerMode === 'add' ? 'Add' : 'Save' }}
          </a-button>
        </div>
      </template>
    </a-drawer>
  </div>
</template>

<style scoped>
.mqtt-settings { max-width: 800px; }
.settings-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 16px; }
.intro { color: var(--text-tertiary); margin: 0; }
.broker-list { display: flex; flex-direction: column; gap: 10px; }
.broker-card { border-radius: 8px; border-color: var(--border-color-card); }
.broker-card.broker-active { border-color: #52c41a; }
.broker-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.broker-info { flex: 1; min-width: 0; }
.broker-name-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.broker-icon { color: var(--text-tertiary); font-size: 15px; }
.broker-name { font-weight: 600; font-size: 14px; }
.broker-tag { margin: 0; font-size: 11px; }
.broker-url { font-family: monospace; font-size: 12px; color: var(--text-secondary); margin-top: 4px; }
.broker-cred { font-size: 11px; color: var(--text-tertiary); margin-top: 2px; }
.broker-actions { display: flex; gap: 6px; flex-shrink: 0; }
.test-alert { margin-top: 10px; }
.empty { padding: 24px; text-align: center; color: var(--text-placeholder); }
</style>
