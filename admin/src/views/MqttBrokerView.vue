<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { message, Modal } from 'ant-design-vue'
import AppLayout from '@/components/layout/AppLayout.vue'
import TopicTree from '@/components/mqtt/TopicTree.vue'
import MessageViewer from '@/components/mqtt/MessageViewer.vue'
import MqttUsersTab from '@/components/mqtt/MqttUsersTab.vue'
import { mqttApi, type TopicNode, type BrokerMetrics, type MqttBroker } from '@/api/mqtt'
import { useAuth } from '@/composables/useAuth'
import {
  WifiOutlined, GlobalOutlined, TeamOutlined, NodeIndexOutlined,
  LoginOutlined, LogoutOutlined, SwapOutlined, DownOutlined,
  PlusOutlined, EditOutlined, DeleteOutlined, SettingOutlined
} from '@ant-design/icons-vue'

const { hasRole } = useAuth()
const route = useRoute()
const router = useRouter()

const VALID_TABS = ['monitor', 'users'] as const
const activeTab = ref(
  typeof route.query.tab === 'string' && (VALID_TABS as readonly string[]).includes(route.query.tab) ? route.query.tab : 'monitor'
)

watch(activeTab, (tab) => {
  router.replace({ query: tab === 'monitor' ? {} : { tab } })
})

const metrics    = ref<BrokerMetrics | null>(null)
const topicTree  = ref<Record<string, TopicNode>>({})
const selected   = ref<TopicNode | null>(null)
const connected  = ref(false)
const loading    = ref(true)
const filterText = ref('')

// Broker selector state
const brokers = ref<MqttBroker[]>([])
const activeBrokerId = ref<number | null>(null)
const switchingBroker = ref(false)
const connectingGrace = ref(true)
let connectingTimer: ReturnType<typeof setTimeout> | null = null

const activeBroker = computed(() =>
  brokers.value.find(b => b.id === activeBrokerId.value) ?? null
)

// Broker drawer state
const drawerOpen = ref(false)
const drawerMode = ref<'add' | 'edit'>('add')
const editingId = ref<number | null>(null)
const form = ref({ name: '', url: '', username: '', password: '' })
const topics = ref<string[]>(['#'])
const newTopic = ref('')
const saving = ref(false)

const POLL_MS = 5000
let timer: ReturnType<typeof setInterval> | null = null

async function loadBrokers() {
  try {
    const data = await mqttApi.getBrokers()
    brokers.value = data.brokers
    activeBrokerId.value = data.activeBrokerId
  } catch { /* ignore */ }
}

async function switchBroker(brokerId: number) {
  if (brokerId === activeBrokerId.value) return
  switchingBroker.value = true
  connectingGrace.value = true
  if (connectingTimer) clearTimeout(connectingTimer)
  try {
    await mqttApi.connectBroker(brokerId)
    activeBrokerId.value = brokerId
    topicTree.value = {}
    selected.value = null
    metrics.value = null
    connected.value = false
    await poll()
  } catch { /* ignore */ }
  finally {
    switchingBroker.value = false
    connectingTimer = setTimeout(() => { connectingGrace.value = false }, 10_000)
  }
}

watch(connected, (val) => {
  if (val) {
    connectingGrace.value = false
    if (connectingTimer) { clearTimeout(connectingTimer); connectingTimer = null }
  }
})

async function poll() {
  try {
    const [m, tree] = await Promise.all([
      mqttApi.getMetrics(),
      mqttApi.getTopicTree(),
    ])
    metrics.value   = m
    topicTree.value = tree
    connected.value = m.connected
    loading.value   = false

    if (selected.value) {
      selected.value = findNode(tree, selected.value.fullTopic) ?? selected.value
    }
  } catch {
    loading.value = false
  }
}

function findNode(nodes: Record<string, TopicNode>, fullTopic: string): TopicNode | null {
  for (const node of Object.values(nodes)) {
    if (node.fullTopic === fullTopic) return node
    const found = findNode(node.children, fullTopic)
    if (found) return found
  }
  return null
}

const filteredTree = computed(() => {
  const q = filterText.value.trim().toLowerCase()
  if (!q) return topicTree.value
  return filterTree(topicTree.value, q)
})

function filterTree(nodes: Record<string, TopicNode>, q: string): Record<string, TopicNode> {
  const result: Record<string, TopicNode> = {}
  for (const [key, node] of Object.entries(nodes)) {
    if (node.fullTopic.toLowerCase().includes(q)) {
      result[key] = node
    } else {
      const filteredChildren = filterTree(node.children, q)
      if (Object.keys(filteredChildren).length) {
        result[key] = { ...node, children: filteredChildren }
      }
    }
  }
  return result
}

function fmtKB(kb: number) {
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB/s`
  return `${kb.toFixed(1)} KB/s`
}

function countTopics(tree: Record<string, TopicNode>, count = 0): number {
  for (const node of Object.values(tree)) {
    if (node.count > 0) count++
    count = countTopics(node.children, count)
  }
  return count
}

function startPolling() {
  if (timer) return
  poll()
  timer = setInterval(poll, POLL_MS)
}

// ── Broker drawer ────────────────────────────────────────────────────────────

function openAddBroker() {
  drawerMode.value = 'add'
  editingId.value = null
  form.value = { name: '', url: 'mqtt://', username: '', password: '' }
  topics.value = ['#']
  newTopic.value = ''
  drawerOpen.value = true
}

function openEditBroker(broker: MqttBroker) {
  drawerMode.value = 'edit'
  editingId.value = broker.id
  form.value = {
    name: broker.name,
    url: broker.url,
    username: broker.username ?? '',
    password: '',
  }
  topics.value = broker.topicFilter
    ? broker.topicFilter.split(',').map(t => t.trim()).filter(Boolean)
    : ['#']
  newTopic.value = ''
  drawerOpen.value = true
}

function editActiveBroker() {
  if (activeBroker.value) openEditBroker(activeBroker.value)
}

function addTopic() {
  const t = newTopic.value.trim()
  if (!t || topics.value.includes(t)) return
  topics.value.push(t)
  newTopic.value = ''
}

function removeTopic(index: number) {
  topics.value.splice(index, 1)
}

async function saveBroker() {
  const { name, url, username, password } = form.value
  if (!name.trim() || !url.trim()) {
    message.warning('Name and URL are required')
    return
  }
  if (topics.value.length === 0) {
    message.warning('At least one topic subscription is required')
    return
  }
  const topicFilter = topics.value.join(', ')
  saving.value = true
  try {
    if (drawerMode.value === 'add') {
      await mqttApi.createBroker({
        name: name.trim(), url: url.trim(),
        username: username.trim() || undefined,
        password: password || undefined,
        topicFilter,
      })
      message.success('Broker connection added')
    } else if (editingId.value != null) {
      const update: Record<string, string | null> = {
        name: name.trim(), url: url.trim(),
        username: username.trim(),
        topicFilter,
      }
      if (password) update.password = password
      await mqttApi.updateBroker(editingId.value, update)
      message.success('Broker connection updated')
    }
    drawerOpen.value = false
    await loadBrokers()
  } catch (e: any) {
    message.error(e?.response?.data?.error ?? e?.message ?? 'Save failed')
  } finally {
    saving.value = false
  }
}

function confirmDeleteBroker() {
  if (editingId.value == null) return
  const broker = brokers.value.find(b => b.id === editingId.value)
  if (!broker || broker.isLocal) return
  Modal.confirm({
    title: `Delete "${broker.name}"?`,
    content: 'This broker connection will be permanently removed.',
    okText: 'Delete',
    okType: 'danger',
    async onOk() {
      try {
        await mqttApi.deleteBroker(broker.id)
        message.success('Broker connection deleted')
        drawerOpen.value = false
        await loadBrokers()
      } catch (e: any) {
        message.error(e?.response?.data?.error ?? e?.message ?? 'Delete failed')
      }
    },
  })
}

const editingBrokerIsLocal = computed(() => {
  if (editingId.value == null) return false
  return brokers.value.find(b => b.id === editingId.value)?.isLocal ?? false
})

function onBrokerMenuClick(info: { key: string | number }) {
  const k = String(info.key)
  if (k === '__add') { openAddBroker(); return }
  if (k.startsWith('__edit:')) {
    const id = Number(k.slice(7))
    const b = brokers.value.find(br => br.id === id)
    if (b) openEditBroker(b)
    return
  }
  switchBroker(Number(info.key))
}

onMounted(() => {
  loadBrokers()
  startPolling()
  connectingTimer = setTimeout(() => { connectingGrace.value = false }, 10_000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
  if (connectingTimer) clearTimeout(connectingTimer)
})
</script>

<template>
  <AppLayout title="MQTT">
    <div class="heading">
      <div class="heading-left">
        <a-dropdown :trigger="['click']">
          <a-button class="broker-selector" :loading="switchingBroker">
            <SwapOutlined />
            <span class="broker-selector-name">{{ activeBroker?.name ?? 'Select Broker' }}</span>
            <DownOutlined style="font-size: 10px; margin-left: 4px" />
          </a-button>
          <template #overlay>
            <a-menu @click="onBrokerMenuClick">
              <a-menu-item v-for="b in brokers" :key="b.id">
                <div class="broker-menu-item">
                  <span class="broker-menu-name">{{ b.name }}</span>
                  <a-tag v-if="b.id === activeBrokerId" color="green" style="margin: 0; font-size: 10px">connected</a-tag>
                  <a-tag v-if="b.isLocal" color="blue" style="margin: 0; font-size: 10px">local</a-tag>
                  <a-button
                    v-if="hasRole('admin')"
                    type="text"
                    size="small"
                    class="broker-menu-edit"
                    :key="`__edit:${b.id}`"
                    @click.stop="openEditBroker(b)"
                  >
                    <template #icon><EditOutlined /></template>
                  </a-button>
                </div>
              </a-menu-item>
              <a-menu-divider v-if="brokers.length > 0" />
              <a-menu-item key="__add">
                <PlusOutlined style="margin-right: 6px" />
                <span>Add Connection</span>
              </a-menu-item>
            </a-menu>
          </template>
        </a-dropdown>
        <span class="heading-url" v-if="activeBroker">{{ activeBroker.url }}</span>
        <a-button
          v-if="activeBroker && hasRole('admin')"
          type="text"
          size="small"
          @click="editActiveBroker"
        >
          <template #icon><SettingOutlined /></template>
        </a-button>
      </div>
    </div>

    <a-tabs v-model:activeKey="activeTab">
      <a-tab-pane key="monitor">
        <template #tab>Monitor</template>

        <!-- Connection banner -->
        <a-alert
          v-if="!loading && !connected && !connectingGrace"
          type="warning"
          show-icon
          style="margin-bottom: 16px"
        >
          <template #message>Not connected to {{ activeBroker?.name ?? 'MQTT broker' }}</template>
          <template #description>
            <div style="margin-top: 4px">
              Check that the broker URL and credentials are configured correctly.
            </div>
            <a-button
              type="primary"
              size="small"
              style="margin-top: 12px"
              @click="editActiveBroker"
            >
              Edit Connection
            </a-button>
          </template>
        </a-alert>

        <!-- Metric cards -->
        <a-row :gutter="12" class="stats">

          <a-col :xs="12" :sm="6">
            <a-card size="small" class="metric-card">
              <div class="metric-inner">
                <span class="metric-icon icon-clients"><TeamOutlined /></span>
                <a-statistic title="Connected clients" :value="metrics?.clients.connected ?? '—'" :value-style="connected ? { color: '#52c41a' } : {}" />
              </div>
            </a-card>
          </a-col>

          <a-col :xs="12" :sm="6">
            <a-card size="small" class="metric-card">
              <div class="metric-inner">
                <span class="metric-icon icon-topics"><NodeIndexOutlined /></span>
                <a-statistic title="Topics" :value="metrics ? Object.keys(topicTree).length > 0 ? countTopics(topicTree) : 0 : '—'">
                  <template #suffix><span class="metric-sub">{{ metrics?.subscriptions ?? '—' }} subs</span></template>
                </a-statistic>
              </div>
            </a-card>
          </a-col>

          <a-col :xs="12" :sm="6">
            <a-card size="small" class="metric-card">
              <div class="metric-inner">
                <span class="metric-icon icon-in"><LoginOutlined /></span>
                <a-statistic title="Msg rate in" :value="metrics ? `${metrics.messageRateIn}/s` : '—'">
                  <template #suffix><span class="metric-sub">{{ metrics ? fmtKB(metrics.throughputIn) : '' }}</span></template>
                </a-statistic>
              </div>
            </a-card>
          </a-col>

          <a-col :xs="12" :sm="6">
            <a-card size="small" class="metric-card">
              <div class="metric-inner">
                <span class="metric-icon icon-out"><LogoutOutlined /></span>
                <a-statistic title="Msg rate out" :value="metrics ? `${metrics.messageRateOut}/s` : '—'">
                  <template #suffix><span class="metric-sub">{{ metrics ? fmtKB(metrics.throughputOut) : '' }}</span></template>
                </a-statistic>
              </div>
            </a-card>
          </a-col>

        </a-row>

        <!-- Main split panel -->
        <div class="split-panel">

          <!-- Left: topic tree -->
          <div class="tree-pane">
            <div class="pane-header">
              <span class="pane-title">
                <WifiOutlined style="margin-right:6px" />
                Topics
              </span>
              <span class="pane-count">{{ countTopics(topicTree) }}</span>
            </div>
            <div class="tree-filter">
              <a-input
                v-model:value="filterText"
                placeholder="Filter topics…"
                allow-clear
                size="small"
              />
            </div>
            <div class="tree-scroll">
              <a-spin :spinning="loading" size="small">
                <div v-if="!loading && Object.keys(filteredTree).length === 0" class="tree-empty">
                  No topics yet — messages will appear as the broker receives them
                </div>
                <TopicTree
                  v-else
                  :nodes="filteredTree"
                  :selected-topic="selected?.fullTopic ?? null"
                  @select="selected = $event"
                />
              </a-spin>
            </div>
          </div>

          <!-- Right: message viewer -->
          <div class="viewer-pane">
            <div class="pane-header">
              <span class="pane-title">
                <GlobalOutlined style="margin-right:6px" />
                Message
              </span>
              <span v-if="metrics?.version" class="broker-version">{{ metrics.version }}</span>
            </div>
            <div class="viewer-scroll">
              <MessageViewer :node="selected" />
            </div>
          </div>

        </div>
      </a-tab-pane>

      <a-tab-pane v-if="activeBroker?.isLocal" key="users">
        <template #tab>Users</template>
        <MqttUsersTab />
      </a-tab-pane>
    </a-tabs>

    <!-- Add/Edit Broker Drawer -->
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
          <a-input v-model:value="form.username" placeholder="Optional — leave blank for no auth" autocomplete="new-password" />
        </a-form-item>
        <a-form-item label="Password">
          <a-input-password
            v-model:value="form.password"
            :placeholder="drawerMode === 'edit' ? 'Leave blank to keep current' : 'Optional'"
            autocomplete="new-password"
          />
        </a-form-item>
        <a-form-item label="Topic Subscriptions">
          <div class="topic-add-row">
            <a-input
              v-model:value="newTopic"
              placeholder="e.g. devices/#"
              style="font-family: monospace; font-size: 13px"
              @pressEnter="addTopic"
            />
            <a-button type="primary" @click="addTopic" :disabled="!newTopic.trim()">
              <template #icon><PlusOutlined /></template>
              Add
            </a-button>
          </div>
          <div class="topic-list" v-if="topics.length > 0">
            <div v-for="(t, i) in topics" :key="i" class="topic-row">
              <a-button
                type="text"
                size="small"
                danger
                class="topic-delete"
                @click="removeTopic(i)"
              >
                <template #icon><DeleteOutlined /></template>
              </a-button>
              <code class="topic-name">{{ t }}</code>
            </div>
          </div>
          <div v-else class="topic-empty">No topics — add at least one subscription</div>
          <div style="font-size: 12px; color: var(--text-tertiary); margin-top: 6px; line-height: 1.5">
            Public brokers typically restrict root wildcard (<code>#</code>) access — use your topic prefix instead.
          </div>
        </a-form-item>
      </a-form>

      <template #footer>
        <div class="drawer-footer">
          <a-button
            v-if="drawerMode === 'edit' && !editingBrokerIsLocal"
            danger
            @click="confirmDeleteBroker"
          >
            <template #icon><DeleteOutlined /></template>
            Delete
          </a-button>
          <div style="flex: 1" />
          <a-button @click="drawerOpen = false">Cancel</a-button>
          <a-button
            type="primary"
            :loading="saving"
            :disabled="!form.name.trim() || !form.url.trim()"
            @click="saveBroker"
          >
            {{ drawerMode === 'add' ? 'Add' : 'Save' }}
          </a-button>
        </div>
      </template>
    </a-drawer>

  </AppLayout>
</template>

<style scoped>
.heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 16px; }
.heading-left { display: flex; align-items: center; gap: 8px; }
.broker-selector { display: inline-flex; align-items: center; gap: 6px; }
.broker-selector-name { font-weight: 500; max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.heading-url { font-family: monospace; font-size: 12px; color: var(--text-tertiary); }
.broker-menu-item { display: flex; align-items: center; gap: 8px; min-width: 180px; }
.broker-menu-name { flex: 1; }
.broker-menu-edit { opacity: 0.4; margin-left: auto; }
.broker-menu-edit:hover { opacity: 1; }
.drawer-footer { display: flex; gap: 8px; align-items: center; }
.topic-add-row { display: flex; gap: 8px; }
.topic-list { margin-top: 8px; border: 1px solid var(--border-color); border-radius: 6px; overflow: hidden; }
.topic-row { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--border-color); }
.topic-row:last-child { border-bottom: none; }
.topic-delete { flex-shrink: 0; }
.topic-name { flex: 1; font-size: 13px; }
.topic-empty { margin-top: 8px; font-size: 12px; color: var(--text-placeholder); }

.stats { margin-bottom: 14px; }
.stats :deep(.ant-card) { border-radius: 9px; border-color: var(--border-color-card); background: var(--bg-subtle); }
.stats :deep(.ant-card-body) { padding: 17px 18px; }
.metric-inner { display: flex; align-items: center; gap: 15px; min-height: 66px; }
.metric-icon { width: 50px; height: 50px; flex-shrink: 0; border-radius: 14px; display: inline-flex; align-items: center; justify-content: center; font-size: 23px; }
.icon-clients { background: var(--icon-bg-green); color: #52c41a; }
.icon-topics { background: var(--icon-bg-blue); color: #1677ff; }
.icon-in { background: var(--icon-bg-blue); color: #1677ff; }
.icon-out { background: var(--icon-bg-purple); color: #722ed1; }
.metric-card :deep(.ant-statistic-title) { color: var(--text-tertiary); }
.metric-card :deep(.ant-statistic-content) { font-size: 23px; }
.metric-sub { font-size: 11px; color: var(--text-placeholder); margin-left: 4px; }
@media (max-width: 850px) { .metric-inner { gap: 8px; } .metric-icon { width: 38px; height: 38px; } }

.split-panel {
  display: flex;
  gap: 0;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
  height: calc(100vh - 52px - 48px - 140px - 32px);
  min-height: 400px;
}

.tree-pane {
  width: 340px;
  flex-shrink: 0;
  border-right: 1px solid var(--border-color);
  display: flex;
  flex-direction: column;
  background: var(--bg-subtle);
}

.viewer-pane {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.pane-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-container);
  flex-shrink: 0;
}

.pane-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.pane-count {
  font-size: 11px;
  color: var(--text-muted);
  background: var(--bg-subtle);
  border-radius: 8px;
  padding: 1px 7px;
}

.broker-version {
  font-size: 10px;
  color: var(--text-placeholder);
}

.tree-filter {
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
}

.tree-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 6px 0;
}

.tree-empty {
  padding: 24px 14px;
  font-size: 12px;
  color: var(--text-placeholder);
  text-align: center;
  line-height: 1.6;
}

.viewer-scroll {
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
</style>
