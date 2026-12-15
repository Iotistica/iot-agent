<script setup lang="ts">
import { computed, ref } from 'vue'

const props = defineProps<{
  type: string
  modelValue: Record<string, unknown>
}>()

const emit = defineEmits<{
  'update:modelValue': [val: Record<string, unknown>]
}>()

const cfg = computed({
  get: () => props.modelValue,
  set: (val) => emit('update:modelValue', val),
})

const maxPayloadSizeUnit = ref<'KB' | 'MB'>('MB')

function set(key: string, value: unknown) {
  emit('update:modelValue', { ...props.modelValue, [key]: value })
}

function setIn(outer: string, key: string, value: unknown) {
  const parent = (props.modelValue[outer] as Record<string, unknown>) ?? {}
  emit('update:modelValue', { ...props.modelValue, [outer]: { ...parent, [key]: value } })
}

function auth(key: string): unknown {
  return (props.modelValue.auth as Record<string, unknown>)?.[key]
}

/**
 * Get max payload size value in current unit (KB or MB)
 */
function getMaxPayloadSizeValue(): number {
  const bytes = (cfg.value.maxPayloadSize as number) ?? (1024 * 1024)
  if (maxPayloadSizeUnit.value === 'MB') {
    return Math.round((bytes / (1024 * 1024)) * 100) / 100
  }
  return Math.round((bytes / 1024) * 100) / 100
}

/**
 * Set max payload size from input value and unit
 */
function setMaxPayloadSize(value: number | null, unit: 'KB' | 'MB'): void {
  if (value === null || value <= 0) return
  const bytes = unit === 'MB' 
    ? Math.ceil(value * 1024 * 1024)
    : Math.ceil(value * 1024)
  set('maxPayloadSize', bytes)
}

/**
 * Handle unit change and convert the displayed value
 */
function handleUnitChange(newUnit: 'KB' | 'MB'): void {
  const currentValue = getMaxPayloadSizeValue()
  maxPayloadSizeUnit.value = newUnit
  setMaxPayloadSize(currentValue, maxPayloadSizeUnit.value)
}
</script>

<template>
  <!-- MQTT destination -->
  <template v-if="type === 'mqtt'">
    <a-form-item label="Host" :name="['config_json', 'host']" :rules="[{ required: true, message: 'Host is required' }]">
      <a-input :value="(cfg.host as string) ?? ''" placeholder="e.g. 192.168.1.100" @update:value="set('host', $event)" />
    </a-form-item>
    <a-form-item label="Port" :name="['config_json', 'port']">
      <a-input-number :value="(cfg.port as number) ?? 1883" :min="1" :max="65535" style="width: 100%" @update:value="set('port', $event)" />
    </a-form-item>
    <a-form-item label="Username" :name="['config_json', 'username']">
      <a-input :value="(cfg.username as string) ?? ''" autocomplete="off" @update:value="set('username', $event)" />
    </a-form-item>
    <a-form-item label="Password" :name="['config_json', 'password']">
      <a-input-password :value="(cfg.password as string) ?? ''" autocomplete="new-password" @update:value="set('password', $event)" />
    </a-form-item>
    <a-form-item label="Client ID" :name="['config_json', 'clientId']">
      <a-input :value="(cfg.clientId as string) ?? ''" placeholder="Optional — auto-generated if empty" @update:value="set('clientId', $event)" />
    </a-form-item>
    <a-form-item label="Topic prefix" :name="['config_json', 'topicPrefix']">
      <a-input :value="(cfg.topicPrefix as string) ?? ''" placeholder="e.g. edge/device01" @update:value="set('topicPrefix', $event)" />
    </a-form-item>
    <a-form-item label="Max Payload Size" :name="['config_json', 'maxPayloadSize']">
      <div style="display: flex; gap: 8px">
        <a-input-number
          :value="getMaxPayloadSizeValue()"
          :min="1"
          :max="1000"
          :step="0.1"
          style="flex: 1"
          placeholder="1-1000"
          @update:value="(val: number | null) => setMaxPayloadSize(val, maxPayloadSizeUnit)"
        />
        <a-select
          :value="maxPayloadSizeUnit"
          style="width: 80px"
          @update:value="handleUnitChange"
        >
          <a-select-option value="KB">KB</a-select-option>
          <a-select-option value="MB">MB</a-select-option>
        </a-select>
      </div>
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 6px">
        <strong>Defaults:</strong> Azure 256 KB, AWS 128 KB, Mosquitto 1 MB. Leave blank for 1 MB.
      </div>
    </a-form-item>
  </template>

  <!-- Iotistica cloud destination — uses provisioned credentials, no extra config needed -->
  <template v-else-if="type === 'iotistica'">
    <a-alert
      type="info"
      show-icon
      message="No configuration required"
      description="This destination publishes to Iotistica Cloud using the credentials established during provisioning. No additional fields are needed."
      style="margin-bottom: 8px"
    />
  </template>

  <!-- InfluxDB 2.x destination -->
  <template v-else-if="type === 'influxdb'">
    <a-form-item label="URL" :name="['config_json', 'url']" :rules="[{ required: true, message: 'URL is required' }]">
      <a-input :value="(cfg.url as string) ?? ''" placeholder="http://influx:8086" @update:value="set('url', $event)" />
    </a-form-item>
    <a-form-item label="Org" :name="['config_json', 'org']" :rules="[{ required: true, message: 'Org is required' }]">
      <a-input :value="(cfg.org as string) ?? ''" placeholder="e.g. MyOrg" @update:value="set('org', $event)" />
    </a-form-item>
    <a-form-item label="Bucket" :name="['config_json', 'bucket']" :rules="[{ required: true, message: 'Bucket is required' }]">
      <a-input :value="(cfg.bucket as string) ?? ''" placeholder="e.g. sensors" @update:value="set('bucket', $event)" />
    </a-form-item>
    <a-form-item label="Token" :name="['config_json', 'token']" :rules="[{ required: true, message: 'Token is required' }]">
      <a-input-password :value="(cfg.token as string) ?? ''" autocomplete="new-password" @update:value="set('token', $event)" />
    </a-form-item>
    <a-form-item label="Batch size" :name="['config_json', 'batchSize']">
      <a-input-number
        :value="(cfg.batchSize as number) ?? 1000"
        :min="1"
        :max="10000"
        style="width: 100%"
        @update:value="set('batchSize', $event)"
      />
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Points buffered before auto-flush (default: 1000)</div>
    </a-form-item>
    <a-form-item label="Flush interval (ms)" :name="['config_json', 'flushInterval']">
      <a-input-number
        :value="(cfg.flushInterval as number) ?? 10000"
        :min="1000"
        :max="300000"
        :step="1000"
        style="width: 100%"
        @update:value="set('flushInterval', $event)"
      />
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Max ms between flushes (default: 10 000)</div>
    </a-form-item>
    <a-form-item label="Timeout (ms)" :name="['config_json', 'timeout']">
      <a-input-number
        :value="(cfg.timeout as number) ?? 10000"
        :min="1000"
        :max="120000"
        :step="1000"
        style="width: 100%"
        @update:value="set('timeout', $event)"
      />
    </a-form-item>
    <a-form-item label="Verify TLS certificate" :name="['config_json', 'rejectUnauthorized']">
      <a-switch :checked="(cfg.rejectUnauthorized as boolean) !== false" @change="set('rejectUnauthorized', $event)" />
    </a-form-item>
  </template>

  <!-- TimescaleDB / Postgres direct-write destination -->
  <template v-else-if="type === 'timescaledb'">
    <a-alert
      type="info"
      show-icon
      message="Writes directly into the readings table"
      description="Bypasses the cloud pipeline entirely — the agent connects straight to your TimescaleDB/Postgres instance and inserts rows into the same readings table the cloud ingestion service uses."
      style="margin-bottom: 8px"
    />
    <a-form-item label="Host" :name="['config_json', 'host']" :rules="[{ required: true, message: 'Host is required' }]">
      <a-input :value="(cfg.host as string) ?? ''" placeholder="e.g. timescaledb.internal" @update:value="set('host', $event)" />
    </a-form-item>
    <a-form-item label="Port" :name="['config_json', 'port']">
      <a-input-number :value="(cfg.port as number) ?? 5432" :min="1" :max="65535" style="width: 100%" @update:value="set('port', $event)" />
    </a-form-item>
    <a-form-item label="Database" :name="['config_json', 'database']" :rules="[{ required: true, message: 'Database is required' }]">
      <a-input :value="(cfg.database as string) ?? ''" placeholder="e.g. iotistica" @update:value="set('database', $event)" />
    </a-form-item>
    <a-form-item label="User" :name="['config_json', 'user']" :rules="[{ required: true, message: 'User is required' }]">
      <a-input :value="(cfg.user as string) ?? ''" placeholder="e.g. postgres" @update:value="set('user', $event)" />
    </a-form-item>
    <a-form-item label="Password" :name="['config_json', 'password']">
      <a-input-password :value="(cfg.password as string) ?? ''" autocomplete="new-password" @update:value="set('password', $event)" />
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Leave blank if the server uses trust/peer/mTLS authentication</div>
    </a-form-item>
    <a-form-item label="Use SSL" :name="['config_json', 'ssl']">
      <a-switch :checked="(cfg.ssl as boolean) === true" @change="set('ssl', $event)" />
    </a-form-item>
    <a-form-item v-if="cfg.ssl" label="Verify TLS certificate" :name="['config_json', 'rejectUnauthorized']">
      <a-switch :checked="(cfg.rejectUnauthorized as boolean) !== false" @change="set('rejectUnauthorized', $event)" />
    </a-form-item>
    <a-form-item label="Max rows per insert" :name="['config_json', 'maxRowsPerInsert']">
      <a-input-number
        :value="(cfg.maxRowsPerInsert as number) ?? 200"
        :min="1"
        :max="5000"
        style="width: 100%"
        @update:value="set('maxRowsPerInsert', $event)"
      />
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Rows written per bulk INSERT. Higher values can improve import performance.</div>
    </a-form-item>
  </template>

  <!-- Databricks ZeroBus Ingest -->
  <template v-else-if="type === 'databricks'">
    <a-alert
      type="info"
      show-icon
      message="Streams into a Unity Catalog Delta table"
      description="Pushes telemetry directly into a Databricks Lakehouse via the ZeroBus Ingest REST API. Each reading becomes a row in the target table."
      style="margin-bottom: 8px"
    />
    <a-form-item label="Server Endpoint" :name="['config_json', 'serverEndpoint']" :rules="[{ required: true, message: 'Server endpoint is required' }]">
      <a-input :value="(cfg.serverEndpoint as string) ?? ''" placeholder="https://1234567890.zerobus.us-west-2.cloud.databricks.com" @update:value="set('serverEndpoint', $event)" />
    </a-form-item>
    <a-form-item label="Workspace URL" :name="['config_json', 'workspaceUrl']" :rules="[{ required: true, message: 'Workspace URL is required' }]">
      <a-input :value="(cfg.workspaceUrl as string) ?? ''" placeholder="https://dbc-a1b2c3d4-e5f6.cloud.databricks.com" @update:value="set('workspaceUrl', $event)" />
    </a-form-item>
    <a-form-item label="Workspace ID" :name="['config_json', 'workspaceId']" :rules="[{ required: true, message: 'Workspace ID is required' }]">
      <a-input :value="(cfg.workspaceId as string) ?? ''" placeholder="1234567890123456" @update:value="set('workspaceId', $event)" />
    </a-form-item>

    <a-divider orientation="left" orientation-margin="0" style="font-size: 12px; color: var(--text-tertiary)">Authentication (Service Principal)</a-divider>

    <a-form-item label="Client ID" :name="['config_json', 'clientId']" :rules="[{ required: true, message: 'Client ID is required' }]">
      <a-input :value="(cfg.clientId as string) ?? ''" autocomplete="off" @update:value="set('clientId', $event)" />
    </a-form-item>
    <a-form-item label="Client Secret" :name="['config_json', 'clientSecret']" :rules="[{ required: true, message: 'Client secret is required' }]">
      <a-input-password :value="(cfg.clientSecret as string) ?? ''" autocomplete="new-password" @update:value="set('clientSecret', $event)" />
    </a-form-item>

    <a-divider orientation="left" orientation-margin="0" style="font-size: 12px; color: var(--text-tertiary)">Target Table</a-divider>

    <a-form-item label="Table Name" :name="['config_json', 'tableName']" :rules="[{ required: true, message: 'Table name is required' }]">
      <a-input :value="(cfg.tableName as string) ?? ''" placeholder="catalog.schema.table" @update:value="set('tableName', $event)" />
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Fully qualified Unity Catalog table name</div>
    </a-form-item>
    <a-form-item label="Max records per request" :name="['config_json', 'maxRecordsPerRequest']">
      <a-input-number
        :value="(cfg.maxRecordsPerRequest as number) ?? 500"
        :min="1"
        :max="5000"
        style="width: 100%"
        @update:value="set('maxRecordsPerRequest', $event)"
      />
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Records sent per HTTP POST (default: 500)</div>
    </a-form-item>
  </template>

  <!-- Azure IoT Hub -->
  <template v-else-if="type === 'azure'">
    <a-form-item label="Hub Hostname" :rules="[{ required: true, message: 'Required' }]">
      <a-input
        :value="(cfg.hostName as string) ?? ''"
        placeholder="your-hub.azure-devices.net"
        @update:value="set('hostName', $event)"
      />
    </a-form-item>
    <a-form-item label="Device ID" :rules="[{ required: true, message: 'Required' }]">
      <a-input
        :value="(cfg.deviceId as string) ?? ''"
        placeholder="your-device-id"
        @update:value="set('deviceId', $event)"
      />
    </a-form-item>
    <a-divider orientation="left" orientation-margin="0" style="font-size: 12px; color: var(--text-tertiary)">Authentication (SAS)</a-divider>
    <a-form-item label="Shared Access Key" :rules="[{ required: true, message: 'Required' }]">
      <a-input-password
        :value="(auth('sharedAccessKey') as string) ?? ''"
        placeholder="Base64-encoded primary key from Azure portal"
        autocomplete="new-password"
        @update:value="setIn('auth', 'sharedAccessKey', $event)"
      />
    </a-form-item>
    <a-form-item label="Token TTL (seconds)">
      <a-input-number
        :value="(auth('tokenTtlSeconds') as number) ?? 3600"
        :min="300"
        :max="86400"
        :step="300"
        style="width: 100%"
        @update:value="setIn('auth', 'tokenTtlSeconds', $event)"
      />
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">SAS token lifetime — agent auto-renews at 80% (default: 3600s)</div>
    </a-form-item>
  </template>

  <!-- AWS IoT Core -->
  <template v-else-if="type === 'aws'">
    <a-form-item label="Device Data Endpoint" :rules="[{ required: true, message: 'Required' }]">
      <a-input
        :value="(cfg.endpoint as string) ?? ''"
        placeholder="xxxxxxxxxxxx.iot.us-east-1.amazonaws.com"
        @update:value="set('endpoint', $event)"
      />
    </a-form-item>
    <a-form-item label="Port">
      <a-input-number
        :value="(cfg.port as number) ?? 8883"
        :min="1"
        :max="65535"
        style="width: 100%"
        @update:value="set('port', $event)"
      />
    </a-form-item>
    <a-form-item label="Device ID">
      <a-input
        :value="(cfg.deviceId as string) ?? ''"
        placeholder="Leave blank to use the agent UUID"
        @update:value="set('deviceId', $event)"
      />
    </a-form-item>
    <a-form-item label="Topic Template">
      <a-input
        :value="(cfg.topicTemplate as string) ?? 'devices/{deviceId}/messages/events/{endpoint}'"
        @update:value="set('topicTemplate', $event)"
      />
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Supports <code>{deviceId}</code> and <code>{endpoint}</code> placeholders</div>
    </a-form-item>
    <a-divider orientation="left" orientation-margin="0" style="font-size: 12px; color: var(--text-tertiary)">Authentication (mTLS)</a-divider>
    <a-form-item label="Client Certificate (PEM)" :rules="[{ required: true, message: 'Required' }]">
      <a-textarea
        :value="(auth('cert') as string) ?? ''"
        :rows="5"
        style="font-family: monospace; font-size: 11px"
        placeholder="-----BEGIN CERTIFICATE-----&#10;...&#10;-----END CERTIFICATE-----"
        @update:value="setIn('auth', 'cert', $event)"
      />
    </a-form-item>
    <a-form-item label="Private Key (PEM)" :rules="[{ required: true, message: 'Required' }]">
      <a-textarea
        :value="(auth('key') as string) ?? ''"
        :rows="5"
        style="font-family: monospace; font-size: 11px"
        placeholder="-----BEGIN RSA PRIVATE KEY-----&#10;...&#10;-----END RSA PRIVATE KEY-----"
        @update:value="setIn('auth', 'key', $event)"
      />
    </a-form-item>
    <a-form-item label="CA Certificate (PEM)">
      <a-textarea
        :value="(auth('ca') as string) ?? ''"
        :rows="4"
        style="font-family: monospace; font-size: 11px"
        placeholder="Optional — Amazon Root CA (leave blank to use system roots)"
        @update:value="setIn('auth', 'ca', $event)"
      />
    </a-form-item>
  </template>

  <!-- GCP IoT Core -->
  <template v-else-if="type === 'gcp'">
    <a-form-item label="MQTT Endpoint">
      <a-input
        :value="(cfg.endpoint as string) ?? 'mqtt.googleapis.com'"
        @update:value="set('endpoint', $event)"
      />
    </a-form-item>
    <a-form-item label="Port">
      <a-input-number
        :value="(cfg.port as number) ?? 8883"
        :min="1"
        :max="65535"
        style="width: 100%"
        @update:value="set('port', $event)"
      />
    </a-form-item>
    <a-form-item label="Client ID" :rules="[{ required: true, message: 'Required' }]">
      <a-input
        :value="(cfg.clientId as string) ?? ''"
        placeholder="projects/{project}/locations/{region}/registries/{registry}/devices/{deviceId}"
        @update:value="set('clientId', $event)"
      />
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Full GCP resource path for the device</div>
    </a-form-item>
    <a-form-item label="Topic Template">
      <a-input
        :value="(cfg.topicTemplate as string) ?? '/devices/{deviceId}/events/{endpoint}'"
        @update:value="set('topicTemplate', $event)"
      />
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">Supports <code>{deviceId}</code> and <code>{endpoint}</code> placeholders</div>
    </a-form-item>
    <a-divider orientation="left" orientation-margin="0" style="font-size: 12px; color: var(--text-tertiary)">Authentication (JWT)</a-divider>
    <a-form-item label="JWT Token" :rules="[{ required: true, message: 'Required' }]">
      <a-textarea
        :value="(auth('jwt') as string) ?? ''"
        :rows="4"
        style="font-family: monospace; font-size: 11px"
        placeholder="eyJ..."
        @update:value="setIn('auth', 'jwt', $event)"
      />
      <div style="color: var(--text-muted); font-size: 12px; margin-top: 4px">RS256 or ES256 signed JWT — must be renewed manually when it expires</div>
    </a-form-item>
    <a-form-item label="CA Certificate (PEM)">
      <a-textarea
        :value="(cfg.ca as string) ?? ''"
        :rows="4"
        style="font-family: monospace; font-size: 11px"
        placeholder="Optional — GCP root CA (leave blank to use system roots)"
        @update:value="set('ca', $event)"
      />
    </a-form-item>
  </template>

  <!-- No-op demo destination — no configuration needed -->
  <template v-else-if="type === 'noop'">
    <a-alert type="info" show-icon style="margin-bottom: 16px">
      <template #message>Demo / No-op destination</template>
      <template #description>Payloads are accepted and silently discarded. Use this to demo the publish pipeline without sending data anywhere.</template>
    </a-alert>
  </template>

  <!-- Unknown / custom type -->
  <template v-else>
    <a-form-item label="Configuration (JSON)" name="config_json_raw">
      <a-textarea
        :value="JSON.stringify(cfg, null, 2)"
        :rows="6"
        placeholder="{}"
        @update:value="(v: string) => { try { emit('update:modelValue', JSON.parse(v)) } catch {} }"
      />
    </a-form-item>
  </template>
</template>
