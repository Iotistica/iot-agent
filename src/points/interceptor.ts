import { getPointNameCatalog, type PointNameCatalog } from './catalog.js';
import { normalizePointName } from './normalize-name.js';
import type { Logger, PointIdentity, PointNamingConfig } from './types.js';

interface ProtocolMessage extends Record<string, unknown> {
	readings?: ProtocolMessage[];
}

const FLUSH_INTERVAL_MS = 5000;

/**
 * Creates the point-name-normalization stage for PublishManager's
 * liveDataInterceptor hook — registered FIRST via composeInterceptors() (plan
 * §10), ahead of unit-normalization/data-quality. Mirrors the exact dual-shape
 * handling those stages already use. Three fault-isolation layers: per-reading
 * try/catch (below — one malformed reading is skipped, no pointIdentity
 * attached, reading otherwise untouched and still published), per-message
 * try/catch (below), and the existing manager-level try/catch around the
 * whole interceptor chain as the final backstop.
 *
 * Persistence of newly-computed mappings is deferred and batched (catalog.ts)
 * via a periodic flush — never a synchronous DB call from this function's own
 * call stack.
 */
export function createPointNameNormalizationInterceptor(opts: { logger?: Logger; enabled?: boolean; namingConfig?: PointNamingConfig } = {}) {
	const catalog = getPointNameCatalog();
	catalog.init(opts.logger, opts.namingConfig);
	let enabled = opts.enabled ?? true;
	const seenEndpoints = new Set<string>();

	const flushTimer = setInterval(() => catalog.flush(), FLUSH_INTERVAL_MS);
	flushTimer.unref?.();

	const shutdownFlush = (): void => catalog.shutdownFlush();
	process.once('SIGTERM', shutdownFlush);
	process.once('SIGINT', shutdownFlush);

	function pointNameNormalizationInterceptor(
		messages: ProtocolMessage[],
		endpointName: string,
	): ProtocolMessage[] {
		// Disabled: pass every reading through raw and untouched — no identity
		// resolution, no pointIdentity attached.
		if (!enabled) return messages;

		if (!seenEndpoints.has(endpointName)) {
			seenEndpoints.add(endpointName);
			const sample = (Array.isArray((messages[0] as any)?.readings) ? (messages[0] as any).readings[0] : messages[0]) as Record<string, unknown> | undefined;
			opts.logger?.debug(`[point-norm] first batch from endpoint=${endpointName} messages=${messages.length} sample: normalizationDeviceName=${String(sample?.normalizationDeviceName)} sourceEndpointName=${String(sample?.sourceEndpointName)} deviceName=${String(sample?.deviceName)} metric=${String(sample?.metric)}`);
		}

		for (const message of messages) {
			try {
				if (Array.isArray(message.readings)) {
					for (const reading of message.readings) {
						try {
							attachIdentity(reading, endpointName, catalog, opts.logger);
						} catch (err) {
							opts.logger?.warn('Point-name normalization failed for a reading, skipping', err);
						}
					}
					continue;
				}
				attachIdentity(message, endpointName, catalog, opts.logger);
			} catch (err) {
				opts.logger?.warn('Point-name normalization failed for a message, skipping', err);
			}
		}
		return messages;
	}

	pointNameNormalizationInterceptor.setEnabled = (value: boolean): void => {
		enabled = value;
	};

	pointNameNormalizationInterceptor.setNamingConfig = (config: PointNamingConfig): void => {
		catalog.setNamingConfig(config);
	};

	return pointNameNormalizationInterceptor;
}

function attachIdentity(reading: ProtocolMessage, endpointNameHint: string, catalog: PointNameCatalog, _logger?: Logger): void {
	const rawNameCandidate =
	reading.normalizationName ??
	reading.metric ??
	reading.name;

	if (
		typeof rawNameCandidate !== 'string' ||
	rawNameCandidate.trim().length === 0
	) {
		return;
	}

	const rawName = rawNameCandidate.trim();
	if (typeof rawName !== 'string' || rawName.length === 0) return;

	const sourceSystem = typeof reading.protocol === 'string' ? reading.protocol : undefined;
	// device_uuid/endpoint_uuid are the standardized identity AdapterManager's
	// enrichment stamps onto every reading (src/plugins/index.ts) — reliable
	// per-physical-device UUIDs for every protocol as of the fix there.
	// deviceId is each adapter's own ad-hoc, pre-enrichment identity scheme
	// (e.g. OPC-UA's composite "protocol:host:port:device" string) — kept only
	// as a last-resort fallback for the rare case enrichment found no identity
	// at all, not preferred over the standardized value when both exist.
	const deviceKeyRaw = reading.device_uuid ?? reading.endpoint_uuid ?? reading.deviceId;
	const deviceKey = typeof deviceKeyRaw === 'string' ? deviceKeyRaw : '';
	const rawSourceName =
	typeof reading.sourceEndpointName === 'string' && reading.sourceEndpointName.trim().length > 0
		? reading.sourceEndpointName.trim()
		: (typeof reading.deviceName === 'string' && reading.deviceName.trim().length > 0
			? reading.deviceName.trim()
			: undefined);

	const rawDeviceNameCandidate =
	reading.normalizationDeviceName ??
	reading.resolvedDisplayName ??
	reading.rawDeviceName;

	const rawDeviceNameRaw =
	typeof rawDeviceNameCandidate === 'string' &&
	rawDeviceNameCandidate.trim().length > 0
		? rawDeviceNameCandidate.trim()
		: undefined;

	const rawDeviceName = rawDeviceNameRaw && rawDeviceNameRaw !== rawSourceName
		? rawDeviceNameRaw
		: undefined;


	const sourceAddress = typeof reading.sourceAddress === 'string' ? reading.sourceAddress : undefined;

	// OPC UA sources without device identity share one default device key, so the
	// same node name under different equipment folders needs the folder to stay distinct.
	const scope = sourceSystem === 'opcua' && rawDeviceName && deviceKey &&
		deviceKey === reading.endpoint_uuid
		? normalizePointName(rawDeviceName) || undefined
		: undefined;

	const identity: PointIdentity = catalog.resolve({
		sourceSystem,
		endpointName: endpointNameHint,
		deviceKey,
		rawName,
		rawSourceName,
		rawDeviceName,
		sourceAddress,
		scope,
	});


	reading.pointIdentity = identity;

	if (rawDeviceName && !reading.deviceDisplayName) {
		reading.deviceDisplayName = rawDeviceName;
	}
}
