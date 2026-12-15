<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { StarFilled } from '@ant-design/icons-vue'
import { dashboardApi, type CanonicalUnit, type UnitSuggestion } from '@/api/dashboard'

const props = defineProps<{
  open: boolean
  rawUnit: string
  protocol: string | null
}>()
const emit = defineEmits<{ 'update:open': [value: boolean]; resolved: [] }>()

const canonicalUnits = ref<CanonicalUnit[]>([])
const canonicalUnitsLoaded = ref(false)
const canonicalError = ref('')
const canonicalUnitOptions = computed(() =>
  canonicalUnits.value.map((unit) => ({
    value: unit.canonical_unit,
    label: unit.symbol ? `${unit.canonical_unit} (${unit.symbol})` : unit.canonical_unit,
  })),
)
const selectedCanonicalUnit = ref('')
const resolving = ref(false)
const suggestions = ref<UnitSuggestion[]>([])
const suggestionsLoading = ref(false)
const suggestionsError = ref('')
const selectedSuggestion = ref<string | null>(null)
let requestId = 0

const isNewUnit = computed(() => {
  const value = selectedCanonicalUnit.value.trim()
  return value !== '' && !canonicalUnits.value.some((unit) => unit.canonical_unit === value)
})

watch(
  () => [props.open, props.rawUnit, props.protocol] as const,
  async ([open, rawUnit, protocol]) => {
    const request = ++requestId
    if (!open) return
    selectedCanonicalUnit.value = ''
    selectedSuggestion.value = null
    suggestions.value = []
    suggestionsError.value = ''
    canonicalError.value = ''
    if (!canonicalUnitsLoaded.value) {
      dashboardApi.getCanonicalUnits()
        .then((units) => {
          canonicalUnits.value = units
          canonicalUnitsLoaded.value = true
        })
        .catch(() => {
          if (request === requestId) canonicalError.value = 'Unable to load canonical units. You can still enter a unit manually.'
        })
    }
    suggestionsLoading.value = true
    try {
      const results = await dashboardApi.suggestUnits(rawUnit, protocol)
      if (request === requestId) suggestions.value = results
    } catch {
      if (request === requestId) suggestionsError.value = 'Unable to load suggestions. Use the picker below.'
    } finally {
      if (request === requestId) suggestionsLoading.value = false
    }
  },
  { immediate: true },
)

function selectSuggestion(canonicalUnit: string): void {
  selectedSuggestion.value = canonicalUnit
  selectedCanonicalUnit.value = canonicalUnit
}

function onAutocompleteChange(value: string): void {
  selectedCanonicalUnit.value = value
  if (value !== selectedSuggestion.value) selectedSuggestion.value = null
}

function filterUnitOption(input: string, option?: { label?: unknown }): boolean {
  return typeof option?.label === 'string' && option.label.toLowerCase().includes(input.toLowerCase())
}

async function submitResolve(): Promise<void> {
  const request = requestId
  const rawUnit = props.rawUnit
  const canonicalUnit = selectedCanonicalUnit.value.trim()
  if (!rawUnit || !canonicalUnit) return
  resolving.value = true
  try {
    await dashboardApi.resolveUnknownUnit(rawUnit, props.protocol, canonicalUnit)
    message.success(`"${rawUnit}" now maps to ${canonicalUnit}`)
    if (request === requestId) emit('update:open', false)
    emit('resolved')
  } catch (error: unknown) {
    const text = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
      ? error.message : 'Failed to resolve unit'
    message.error(text)
  } finally {
    resolving.value = false
  }
}
</script>

<template>
  <a-modal
    :open="open"
    title="Resolve unit"
    :confirm-loading="resolving"
    ok-text="Save mapping"
    :ok-button-props="{ disabled: !selectedCanonicalUnit.trim() }"
    @ok="submitResolve"
    @cancel="emit('update:open', false)"
  >
    <p style="margin-bottom: 16px; color: var(--text-tertiary)">
      Map this raw unit to an existing canonical unit. Future readings using it will normalize automatically.
    </p>
    <div style="margin-bottom: 12px">
      <div style="font-size: 12px; color: var(--text-tertiary)">Raw unit</div>
      <div><code>{{ rawUnit }}</code></div>
    </div>
    <div style="margin-bottom: 16px">
      <div style="font-size: 12px; color: var(--text-tertiary)">Protocol</div>
      <div>{{ protocol ?? '— (global)' }}</div>
    </div>

    <div v-if="suggestionsLoading" style="text-align: center; padding: 12px 0">
      <a-spin size="small" />
      <span style="margin-left: 8px; font-size: 12px; color: var(--text-tertiary)">Finding suggestions…</span>
    </div>
    <div v-else-if="suggestions.length > 0" style="margin-bottom: 16px">
      <div style="font-size: 12px; color: var(--text-tertiary); margin-bottom: 8px">Suggestions</div>
      <div class="suggestion-list">
        <div
          v-for="(suggestion, idx) in suggestions"
          :key="suggestion.canonical_unit"
          class="suggestion-item"
          :class="{ 'suggestion-item--selected': selectedSuggestion === suggestion.canonical_unit, 'suggestion-item--top': idx === 0 }"
          @click="selectSuggestion(suggestion.canonical_unit)"
        >
          <a-radio :checked="selectedSuggestion === suggestion.canonical_unit" style="pointer-events: none" />
          <div style="flex: 1; min-width: 0">
            <span style="font-weight: 500">{{ suggestion.canonical_unit }}</span>
            <span v-if="suggestion.symbol" style="color: var(--text-tertiary); margin-left: 4px">({{ suggestion.symbol }})</span>
            <span style="color: var(--text-muted); margin-left: 8px; font-size: 12px">{{ suggestion.quantity }}</span>
          </div>
          <StarFilled v-if="idx === 0" style="color: #faad14; font-size: 12px; flex-shrink: 0" />
          <span style="font-size: 11px; color: var(--text-muted); flex-shrink: 0; min-width: 24px; text-align: right">{{ suggestion.score }}</span>
        </div>
      </div>
    </div>
    <div v-else style="margin-bottom: 16px; font-size: 12px; color: var(--text-muted)">
      {{ suggestionsError || 'No close matches found. Use the picker below.' }}
    </div>

    <a-divider v-if="suggestions.length > 0" style="margin: 8px 0 12px">
      <span style="font-size: 11px; color: var(--text-muted)">or pick manually</span>
    </a-divider>

    <div>
      <div style="font-size: 12px; color: var(--text-tertiary); margin-bottom: 4px">Canonical unit</div>
      <a-auto-complete
        :value="selectedCanonicalUnit"
        placeholder="Select or type a canonical unit"
        style="width: 100%"
        :options="canonicalUnitOptions"
        :filter-option="filterUnitOption"
        @change="onAutocompleteChange"
      />
      <div v-if="canonicalError" style="font-size: 12px; color: #faad14; margin-top: 4px">{{ canonicalError }}</div>
      <div v-if="canonicalError && selectedCanonicalUnit.trim()" style="font-size: 12px; color: #faad14; margin-top: 4px">
        An unknown unit will be created as a passthrough (no conversion).
      </div>
      <div v-if="isNewUnit && canonicalUnitsLoaded" style="font-size: 12px; color: #faad14; margin-top: 4px">
        New unit — will be created as a passthrough (no conversion)
      </div>
    </div>
  </a-modal>
</template>

<style scoped>
.suggestion-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.suggestion-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  cursor: pointer;
  transition: border-color 0.2s, background 0.2s;
}

.suggestion-item:hover {
  background: var(--bg-hover);
}

.suggestion-item--selected {
  border-color: #1677ff;
  background: var(--bg-selected-light);
}

.suggestion-item--top {
  border-color: var(--border-color-strong);
}

.suggestion-item--top.suggestion-item--selected {
  border-color: #1677ff;
}
</style>
