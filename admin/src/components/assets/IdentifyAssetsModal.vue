<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { assetsApi, type AssetIdentificationPreview, type AssetIdentificationRule } from '@/api/assets'
import { sourcesApi } from '@/api/sources'
import type { Endpoint } from '@/types'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [value: boolean]; saved: [] }>()
const sources = ref<Endpoint[]>([])
const sourceUuid = ref<string>()
const pointNameFilter = ref('')
const loadedPointNameFilter = ref('')
const classify = ref(true)
const result = ref<AssetIdentificationPreview | null>(null)
const activeRule = ref<AssetIdentificationRule | null>(null)
const selected = ref<string[]>([])
const loading = ref(false)
const saving = ref(false)
const needsFilter = ref(false)
let generation = 0

watch(() => props.open, async open => {
  generation++
  if (!open) return
  sourceUuid.value = undefined
  result.value = null
  activeRule.value = null
  selected.value = []
  pointNameFilter.value = ''
  loadedPointNameFilter.value = ''
  needsFilter.value = false
  try {
    sources.value = await sourcesApi.getAll(undefined, { summary: true })
  } catch (error) {
    message.error((error as { message?: string }).message ?? 'Unable to load sources')
  }
})

watch(sourceUuid, () => {
  generation++
  pointNameFilter.value = ''
  loadedPointNameFilter.value = ''
  result.value = null
  activeRule.value = null
  selected.value = []
  needsFilter.value = false
  if (sourceUuid.value) discover()
})

const pointInfo = computed(() => new Map((result.value?.points ?? []).map(point => [point.address, {
  name: point.name,
  normalizedName: point.normalizedName,
  protocolAddress: point.protocolAddress,
}])))

async function discover() {
  if (!sourceUuid.value) return
  const current = ++generation
  loading.value = true
  try {
    const filter = pointNameFilter.value.trim()
    const data = await assetsApi.previewIdentification(sourceUuid.value, undefined, classify.value, filter)
    if (current !== generation) return
    result.value = data
    activeRule.value = data.autoRule ?? null
    loadedPointNameFilter.value = filter
    selected.value = []
  } catch (error) {
    if (current !== generation) return
    const msg = (error as { message?: string }).message ?? ''
    if (msg.includes('10,000') || msg.includes('more specific')) {
      needsFilter.value = true
    } else {
      message.error(msg || 'Unable to discover assets')
    }
  } finally {
    loading.value = false
  }
}

async function confirm() {
  if (!sourceUuid.value || !result.value || !activeRule.value || !selected.value.length) return
  saving.value = true
  try {
    await assetsApi.confirmIdentification(sourceUuid.value, activeRule.value, classify.value, result.value.snapshotId, selected.value, loadedPointNameFilter.value)
    message.success('Assets created')
    emit('saved')
    emit('update:open', false)
  } catch (error) {
    message.error((error as { message?: string }).message ?? 'Unable to confirm assets')
  } finally {
    saving.value = false
  }
}

const selectableCandidates = computed(() => result.value?.candidates.filter(c => !c.conflicts.length) ?? [])
const allSelected = computed(() => {
  if (!selectableCandidates.value.length) return false
  return selectableCandidates.value.every(c => selected.value.includes(c.candidateId))
})
const someSelected = computed(() => selected.value.length > 0 && !allSelected.value)

function toggleSelectAll() {
  if (allSelected.value) {
    selected.value = []
  } else {
    selected.value = selectableCandidates.value.map(c => c.candidateId)
  }
}

function toggleCandidate(candidateId: string) {
  if (selected.value.includes(candidateId)) {
    selected.value = selected.value.filter(id => id !== candidateId)
  } else {
    selected.value = [...selected.value, candidateId]
  }
}
</script>

<template>
  <a-modal :open="open" title="Discover Assets" :width="800" :confirm-loading="saving"
    :ok-button-props="{ disabled: !selected.length || loading }" ok-text="Create Selected"
    @cancel="emit('update:open', false)" @ok="confirm">
    <a-space direction="vertical" style="width: 100%">
      <a-select v-model:value="sourceUuid" placeholder="Select a saved source" style="width: 100%"
        :options="sources.filter(source => source.uuid).map(source => ({ value: source.uuid, label: `${source.name} (${source.protocol})` }))" />

      <template v-if="needsFilter">
        <a-input v-model:value="pointNameFilter"
          placeholder="Filter by point name to narrow results"
          @press-enter="discover" />
        <a-button :disabled="!sourceUuid" :loading="loading" @click="discover">Load points</a-button>
      </template>

      <template v-if="result">
        <a-empty v-if="!result.candidates.length" description="No asset candidates found — check that templates match the point signals for this source" />
        <template v-else>
          <div style="margin-bottom: 8px">
            <a-checkbox
              :checked="allSelected"
              :indeterminate="someSelected"
              @change="toggleSelectAll"
            >Select all ({{ selectableCandidates.length }})</a-checkbox>
          </div>
          <a-collapse :bordered="false">
            <a-collapse-panel v-for="candidate in result.candidates" :key="candidate.candidateId"
              :collapsible="'header'" :show-arrow="true">
              <template #header>
                <div style="display: flex; align-items: center; gap: 8px; width: 100%">
                  <a-checkbox
                    :checked="selected.includes(candidate.candidateId)"
                    :disabled="candidate.conflicts.length > 0"
                    @change="toggleCandidate(candidate.candidateId)"
                    @click.stop
                  >{{ candidate.name }} — {{ candidate.pointAddresses.length }} points, {{ candidate.bindings.length }} verified</a-checkbox>
                  <a-tag v-if="classify && candidate.classification.assetType" color="blue" :bordered="false" style="margin-left: auto">
                    {{ candidate.classification.assetType }}
                  </a-tag>
                  <a-tag v-if="candidate.conflicts.length && !candidate.conflicts.some(c => c === 'An asset with this name already exists')" color="red" :bordered="false">conflict</a-tag>
                </div>
              </template>
              <div v-for="address in candidate.pointAddresses" :key="address" style="padding: 2px 0">
                <div style="font-size: 13px">{{ pointInfo.get(address)?.normalizedName ?? pointInfo.get(address)?.name ?? address }}</div>
                <div v-if="pointInfo.get(address)?.protocolAddress" style="font-size: 11px; color: var(--text-tertiary)">
                  {{ typeof pointInfo.get(address)?.protocolAddress === 'string' ? pointInfo.get(address)?.protocolAddress : JSON.stringify(pointInfo.get(address)?.protocolAddress) }}
                </div>
              </div>
              <a-alert v-if="candidate.conflicts.length" type="warning" show-icon
                :message="candidate.conflicts.join('; ')" style="margin-top: 8px" />
            </a-collapse-panel>
          </a-collapse>
        </template>

        <div v-if="result.unproposedPointAddresses.length" style="margin-top: 8px; font-size: 12px; color: var(--text-tertiary)">
          {{ result.unproposedPointAddresses.length }} point(s) not matched
        </div>
      </template>
    </a-space>
  </a-modal>
</template>
