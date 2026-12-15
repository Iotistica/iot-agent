/**
 * OPC-UA Adapter Type Definitions
 * 
 * This module defines TypeScript types and Zod schemas for OPC-UA device configuration.
 * OPC-UA (OPC Unified Architecture) is a machine-to-machine communication protocol
 * for industrial automation.
 */

import { z } from 'zod';
import { OPCUADeviceIdentificationSchema } from './device-identity.js';

/**
 * OPC-UA Security Mode
 * - None: No security
 * - Sign: Message signing only
 * - SignAndEncrypt: Message signing and encryption
 */
export const OPCUASecurityModeSchema = z.enum(['None', 'Sign', 'SignAndEncrypt']);
export type OPCUASecurityMode = z.infer<typeof OPCUASecurityModeSchema>;

/**
 * OPC-UA Security Policy
 * Common security policies supported by most OPC-UA servers
 */
export const OPCUASecurityPolicySchema = z.enum([
	'None',
	'Basic128Rsa15',
	'Basic256',
	'Basic256Sha256',
	'Aes128_Sha256_RsaOaep',
	'Aes256_Sha256_RsaPss'
]);
export type OPCUASecurityPolicy = z.infer<typeof OPCUASecurityPolicySchema>;

export const OPCUACertificateTrustModeSchema = z.enum(['strict', 'trust-on-first-use']);
export type OPCUACertificateTrustMode = z.infer<typeof OPCUACertificateTrustModeSchema>;

/**
 * OPC-UA Connection Configuration
 * Stored in the 'connection' JSONB field in the devices table
 */
export const OPCUAConnectionSchema = z.object({
	/** OPC-UA endpoint URL (e.g., opc.tcp://10.0.0.60:4840) */
	endpointUrl: z.string().url(),
	deviceIdentification: OPCUADeviceIdentificationSchema.optional(),
  
	/** Username for authentication (optional) */
	username: z.string().optional(),
  
	/** Password for authentication (optional) */
	password: z.string().optional(),
  
	/** Security mode */
	securityMode: OPCUASecurityModeSchema.default('None'),
  
	/** Security policy */
	securityPolicy: OPCUASecurityPolicySchema.default('None'),

	/** How unknown server certificates are handled */
	certificateTrustMode: OPCUACertificateTrustModeSchema.default('strict'),

	/** Optional pinned SHA-1 thumbprint for the expected server certificate */
	expectedServerThumbprint: z.string().trim().toLowerCase().regex(/^[a-f0-9]{40}$/).optional(),
  
	/** Connection timeout in milliseconds */
	connectionTimeout: z.number().int().positive().default(10000),
  
	/** Session timeout in milliseconds */
	sessionTimeout: z.number().int().positive().default(60000),
  
	/** Keep-alive interval in milliseconds */
	keepAliveInterval: z.number().int().positive().default(5000),

	/** Maximum reconnection attempts before giving up (-1 for unlimited) */
	sessionRetryLimit: z.number().int().min(-1).default(3),

	/** Delay between reconnection attempts in milliseconds */
	sessionRetryInterval: z.number().int().positive().default(10000),
  
	/**
	 * Enable subscription mode (real-time streaming instead of polling).
	 * Defaults to true: subscription creation is now batched via
	 * ClientMonitoredItemGroup (one round-trip per subscription instead of
	 * one per node), data emission is coalesced per publish cycle, and
	 * queueSize defaults to 1 — the failure modes that originally motivated
	 * defaulting this to false (event-loop stalls, IPC backpressure) are
	 * fixed at the source rather than avoided by staying on polling.
	 */
	useSubscription: z.boolean().default(true),
  
	/** Subscription publishing interval in milliseconds (only if useSubscription=true) */
	publishingInterval: z.number().int().positive().default(1000),
  
	/** Subscription sampling interval in milliseconds (only if useSubscription=true) */
	samplingInterval: z.number().int().positive().default(500),

	/** Deadband type for monitored items: 'none' reports every change, 'absolute' uses engineering units, 'percent' uses % of range */
	deadbandType: z.enum(['none', 'absolute', 'percent']).default('none'),

	/** Deadband threshold value (meaning depends on deadbandType) */
	deadbandValue: z.number().min(0).default(0),
  
	/** Maximum monitored items per subscription (default: 5000) */
	maxMonitoredItemsPerSubscription: z.number().int().positive().default(5000),

	/** Absolute safety ceiling for subscription batches (default: 5000) */
	maxMonitoredItemsPerSubscriptionCeiling: z.number().int().positive().optional(),

	/** Maximum notifications the server may bundle into one publish response (default: 2000) */
	maxNotificationsPerPublish: z.number().int().positive().default(2000),

	/**
	 * Per-monitored-item notification queue size (only if useSubscription=true).
	 * Default 1: only the latest value matters for real-time telemetry — a
	 * deeper queue just replays a backlog of stale values after a reconnect.
	 * Paired with discardOldest=true (hardcoded at the monitor() call site),
	 * so once the queue is full the newest value always wins.
	 */
	queueSize: z.number().int().positive().default(1),
});
export type OPCUAConnection = z.infer<typeof OPCUAConnectionSchema>;

/**
 * OPC-UA Data Point Configuration
 * Stored in the 'data_points' JSONB field in the devices table
 */
export const OPCUADataPointSchema = z.object({
	/** Data point name (e.g., temperature, pressure) */
	name: z.string(),

	/** Raw OPC-UA browseName as reported by the server (e.g. "SpaceTemp_device1"),
	 *  preserved for accurate display since `name` above is lowercased and
	 *  truncated to the pre-underscore prefix for use as the metric tag. */
	browseName: z.string().optional(),

	/** OPC-UA Node ID (e.g., ns=2;s=Temperature or ns=3;i=1001) */
	nodeId: z.string(),
  
	/** 
   * Explicit semantic classification (HIGHEST AUTHORITY - user intent)
   * Use this to override auto-classification when semantics cannot be inferred from type.
   * 
   * Examples where explicit classification is needed:
   * - firmware_version (UInt32) → semantic: 'metadata' (numeric but not telemetry)
   * - line1_speed_rpm (Int32) → semantic: 'metric' (numeric telemetry)
   * - alarm_active_count (UInt16) → semantic: 'metric' (numeric telemetry)
   * - max_supported_channels (UInt16) → semantic: 'metadata' (numeric config)
   * 
   * If not specified, classification uses hierarchy:
   * 1. Well-known prefixes (serverinfo_*, deviceinfo_*, metadata_*)
   * 2. OPC UA metadata (NodeClass, DataType)
   * 3. Data type (numeric = metric, non-numeric = metadata)
   */
	semantic: z.enum(['metric', 'metadata']).optional(),
  
	/** Node classification: 'metric' (device data) or 'metadata' (server info, diagnostics) */
	nodeType: z.enum(['metric', 'metadata']).default('metric'),
  
	/** Data type (inferred from OPC-UA, but can be specified) */
	dataType: z.enum(['number', 'string', 'boolean', 'object']).optional(),
  
	/** Unit of measurement (optional) */
	unit: z.string().optional(),
  
	/** Scaling factor (optional) */
	scalingFactor: z.number().optional(),
  
	/** Offset (optional) */
	offset: z.number().optional(),

	/** Device group UUID — shared by all nodes in the same profile group */
	device_uuid: z.string().optional(),

	/** Human-readable device name captured at discovery time (e.g. "AHU-1") —
	 *  the browseName of the folder that owns this node's DeviceUUID marker.
	 *  See discovery.ts's folderDeviceName. Not all servers expose this. */
	device_name: z.string().optional(),

	/** Explicitly allow writes for this node. Default false keeps current read-only behavior. */
	writable: z.boolean().optional().default(false),

	/**
	 * Optional OPC UA data type hint used when writing values.
	 * If omitted, type is inferred from the value at runtime.
	 */
	writeDataType: z.enum([
		'Boolean',
		'SByte',
		'Byte',
		'Int16',
		'UInt16',
		'Int32',
		'UInt32',
		'Int64',
		'UInt64',
		'Float',
		'Double',
		'String'
	]).optional(),

	/** OPC UA NodeClass numeric value (2 = Variable). Cached from last validation. */
	opcNodeClass: z.number().optional(),

	/** OPC UA DataType numeric identifier (e.g. 10 = Float). Cached from last validation. */
	opcDataTypeId: z.number().optional(),

	/** ISO timestamp of last successful validation against the OPC UA server. */
	validatedAt: z.string().optional(),
});
export type OPCUADataPoint = z.infer<typeof OPCUADataPointSchema>;

/**
 * OPC-UA Device Metadata
 * Stored in the 'metadata' JSONB field in the devices table
 */
export const OPCUAMetadataSchema = z.object({
	/** Device manufacturer */
	manufacturer: z.string().optional(),
  
	/** Device model */
	model: z.string().optional(),
  
	/** Firmware version */
	firmwareVersion: z.string().optional(),
  
	/** Application URI */
	applicationUri: z.string().optional(),
  
	/** Application Name */
	applicationName: z.string().optional(),
  
	/** Custom tags for grouping/filtering */
	tags: z.array(z.string()).optional(),

	/** Optional human-readable label. When set, overrides the OPC-UA server DisplayName as the display name in payloads. */
	displayName: z.string().optional(),
});
export type OPCUAMetadata = z.infer<typeof OPCUAMetadataSchema>;

/**
 * Complete OPC-UA Device Configuration
 * Maps to a row in the devices table with protocol='opcua'
 */
export const OPCUADeviceConfigSchema = z.object({
	/** Device name (unique identifier) */
	name: z.string(),
  
	/** Protocol (must be 'opcua') */
	protocol: z.literal('opcua'),
  
	/** Whether device is enabled */
	enabled: z.boolean().default(true),
  
	/** Polling interval in milliseconds */
	pollInterval: z.number().int().positive().default(5000),
  
	/** Connection configuration */
	connection: OPCUAConnectionSchema,
  
	/** Data points to read */
	dataPoints: z.array(OPCUADataPointSchema),
  
	/** Device metadata */
	metadata: OPCUAMetadataSchema.optional(),
});
export type OPCUADeviceConfig = z.infer<typeof OPCUADeviceConfigSchema>;

/**
 * OPC-UA Adapter Configuration
 * Contains all OPC-UA devices managed by this adapter
 */
export const OPCUAAdapterConfigSchema = z.object({
	/** Array of OPC-UA devices */
	devices: z.array(OPCUADeviceConfigSchema),
  
	/** Global timeout for all operations (ms) */
	globalTimeout: z.number().int().positive().optional(),
  
	/** Maximum concurrent connections */
	maxConcurrentConnections: z.number().int().positive().default(5),
});
export type OPCUAAdapterConfig = z.infer<typeof OPCUAAdapterConfigSchema>;
