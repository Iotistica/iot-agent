import type { Protocol } from "../../plugins/types.js";
import { extractRawDeviceState } from "./device-state.js";
import type { Logger } from "../core/types.js";
import type { PointIdentity } from "../../points/types.js";

/**
 * Walks each batch message, extracts every numeric field, and feeds them to the
 * anomaly detector.  The service is resolved lazily via `getService` so that
 * late injection (configureAnomalyFeed called after construction) is supported.
 */
export class AnomalyFeed {
	private static readonly MAX_RECURSION_DEPTH = 6;

	// Per-batch dedup — reset at the start of every processBatch() call
	private batchVisited = new WeakSet<Record<string, unknown> | unknown[]>();
	private batchProcessedMetrics = new Set<string>();
	private batchCandidateMetrics = new Set<string>();
	private batchSkippedMetrics = new Set<string>();
	private batchMetricLabels = new Map<string, string>();
	private currentService?: any;

	// Native batch path — bypasses per-point processDataPoint when Rust engine is active
	private useNativeBatch = false;
	private pendingReadings: Array<{m: string; v: number; ts: number; did: string; ds: string; q?: string; w?: boolean; src?: string; unit?: string; dn?: string}> = [];
	private warmupEndLogged = false;

	constructor(
		private readonly getService: () => any | undefined,
		private readonly deviceUuid: string,
		private readonly protocol: Protocol | undefined,
		private readonly logger?: Logger,
		private readonly getMaintenanceEnergyService?: () => any | undefined,
	) {}

	processBatch(messages: unknown[], sourceName: string): void {
		const service = this.getService();
		const hasService = !!service;

		if (!hasService) {
			this.logger?.debug(
				"Anomaly processing skipped",
				{
					source: sourceName,
					protocol: this.protocol,
					messages: messages.length,
					reason: "service unavailable",
				},
			);
			return;
		}

		// Skip anomaly feed entirely when no rules are enabled or during warmup.
		// System metric rules (cpu_usage, memory_percent) go through processDataPoint,
		// not the endpoint feed — no point iterating 1000+ OPC UA readings here.
		if (!service.hasEnabledRules?.()) return;
		if (service.isWarmingUp()) return;

		this.currentService = service;
		this.useNativeBatch = !!service.hasNativeFeedBatch?.();
		this.pendingReadings = [];

		if (!this.warmupEndLogged) {
			this.warmupEndLogged = true;
			this.logger?.info("[Anomaly] *** Warmup period ended — anomaly detection now active ***", {
				source: sourceName,
				protocol: this.protocol,
				useNativeBatch: this.useNativeBatch,
				hasRustEngine: !!service.hasRustEngine?.(),
				hasNativeFeedBatch: !!service.hasNativeFeedBatch?.(),
			});
		}

		const timestampMs = Date.now();
		this.batchVisited = new WeakSet();
		this.batchProcessedMetrics.clear();
		this.batchCandidateMetrics.clear();
		this.batchSkippedMetrics.clear();
		this.batchMetricLabels.clear();

		try {
			for (const data of messages) {
				this.extractNumericFields(data, sourceName, timestampMs);
			}
		} finally {
			this.currentService = undefined;
		}

		// Native batch path: send lightweight tuples to Rust for config matching + detection
		if (this.useNativeBatch && this.pendingReadings.length > 0) {
			this.logger?.debug("Anomaly feed", {
				source: sourceName,
				readings: this.pendingReadings.length,
			});
			service.processFeedBatchNative(this.pendingReadings, sourceName, this.protocol || '');
			this.pendingReadings = [];
		} else {
			this.logger?.debug("[Anomaly] feed → JS flushBatch", {
				source: sourceName,
				processed: this.batchProcessedMetrics.size,
			});
			service.flushBatch();
		}

		if (this.batchProcessedMetrics.size > 0 && this.batchSkippedMetrics.size < this.batchCandidateMetrics.size) {
			this.logger?.debug("Anomaly processing complete", {
				source: sourceName,
				protocol: this.protocol,
				messages: messages.length,
				extractedMetrics: this.batchProcessedMetrics.size,
				skippedMetrics: this.batchSkippedMetrics.size,
				candidateMetrics: this.batchCandidateMetrics.size,
			});
		} else if (this.batchSkippedMetrics.size > 0) {
			this.logger?.debug("Anomaly evaluation summary", {
				source: sourceName,
				protocol: this.protocol,
				messages: messages.length,
				candidateMetrics: this.batchCandidateMetrics.size,
				evaluatedMetrics: this.batchProcessedMetrics.size,
				skippedMetrics: this.batchSkippedMetrics.size,
				sampleSkippedMetrics: Array.from(this.batchSkippedMetrics).slice(0, 10),
				sampleSkippedLabels: Array.from(this.batchSkippedMetrics)
					.slice(0, 10)
					.map((metricKey) => this.batchMetricLabels.get(metricKey) || metricKey),
			});
		}
	}

	getLastBatchCandidateCount(): number { return this.batchCandidateMetrics.size; }
	getLastBatchSkippedCount(): number { return this.batchSkippedMetrics.size; }

	// --- helpers ----------------------------------------------------------------

	private toFiniteNumber(value: unknown): number | undefined {
		if (typeof value === "number" && Number.isFinite(value)) return value;
		if (typeof value === "string") {
			const trimmed = value.trim();
			if (!trimmed) return undefined;
			const parsed = Number(trimmed);
			if (Number.isFinite(parsed)) return parsed;
		}
		return undefined;
	}

	// Canonical 3-part key: <endpointDeviceUuid>_<deviceIdentifier>_<fieldName>
	private buildMetricKey(
		deviceIdentifier: string | undefined,
		sourceName: string,
		fieldName: string,
	): string {
		const identifier =
			typeof deviceIdentifier === "string" && deviceIdentifier.trim()
				? deviceIdentifier.trim()
				: sourceName || "unknown";
		const metricKey = `${this.deviceUuid}_${identifier}_${fieldName}`;

		// this.logger?.debug('Built metricKey', {
		//   metricKey,
		//   deviceName,
		//   deviceIdentifier: identifier,
		//   fieldName,
		// });

		return metricKey;
	}

	private resolveDeviceId(...candidates: unknown[]): string | undefined {
		for (const c of candidates) {
			if (typeof c === "string" && c.trim()) return c.trim();
			if (typeof c === "number" && Number.isFinite(c)) return String(c);
		}
		return undefined;
	}

	/**
	 * Reads the identity the point-name normalization interceptor already
	 * attached to this reading (src/points/interceptor.ts, earlier in the
	 * same publish flush) — the single normalized source of both the metric
	 * name and the per-device identity, the same one Live View's display
	 * reads from. Returns undefined (never a fabricated identity) when either
	 * piece is missing: a reading with no pointIdentity means the interceptor
	 * didn't run for it; a pointIdentity with an empty deviceKey means it ran
	 * but found no device identity (reading.deviceId / device_uuid /
	 * endpoint_uuid) to key off. Both are real upstream gaps for the caller
	 * to surface, not paper over here.
	 */
	private readPointIdentity(reading: unknown): PointIdentity | undefined {
		const pointIdentity = (reading as { pointIdentity?: PointIdentity })?.pointIdentity;
		if (!pointIdentity?.normalizedName || !pointIdentity.deviceKey) return undefined;
		return pointIdentity;
	}

	private dispatchToAnomaly(
		metricKey: string,
		point: any,
	): boolean {
		this.dispatchToMaintenanceEnergy(point);

		// Writable/commandable points are setpoints whose value changes by
		// operator action — intentional, not anomalous. Still flow to
		// maintenance/energy above but skip anomaly detection entirely.
		if (point.writable) return false;

		const service = this.currentService;
		this.batchCandidateMetrics.add(metricKey);
		this.batchMetricLabels.set(
			metricKey,
			this.buildFriendlyMetricLabel(metricKey, point),
		);
		if (!service) return false;

		// Always call processDataPoint so unconfigured metrics are still recorded
		// in the observed_metrics catalog (recordMetricObservation runs first inside
		// processDataPoint, before the isMetricConfigured check).
		const dedupKey = `${metricKey}:${point.timestamp}`;
		if (this.batchProcessedMetrics.has(dedupKey)) return false;
		this.batchProcessedMetrics.add(dedupKey);
		service.processDataPoint({ metric: metricKey, ...point });

		const configured = service.isMetricConfigured(metricKey, {
			protocol: point.protocol ?? this.protocol,
			sourceName: point.tags?.deviceName,
		});
		if (!configured) {
			this.batchSkippedMetrics.add(metricKey);
			return false;
		}
		return true;
	}

	/**
	 * Forwards the same reading to the (independent, Pro-only) maintenance/
	 * energy service, if one is wired in — regardless of whether anomaly
	 * detection itself is configured/enabled for this metric, since the two
	 * features are unrelated. Every call site above tags its point with
	 * either `fieldName` (reading-object/array dispatch) or `field` (direct-
	 * numeric/generic-walk dispatch) — the bare metric name, as opposed to
	 * `metricKey`'s full canonical `{endpointUuid}_{deviceIdentifier}_{field}`
	 * form, since asset_point_bindings are keyed on the bare name (see
	 * AssetDrawer.vue's metric-binding picker in iot-agent's admin).
	 * Failures here must never affect anomaly dispatch — hence the try/catch.
	 */
	private dispatchToMaintenanceEnergy(point: any): void {
		const service = this.getMaintenanceEnergyService?.();
		if (!service) return;

		const bareMetric: string | undefined = point?.tags?.fieldName ?? point?.tags?.field;
		if (!bareMetric || typeof point?.value !== 'number' || !Number.isFinite(point.value)) return;

		try {
			service.processDataPoint(this.deviceUuid, null, bareMetric, point.value, point.timestamp);
		} catch (error) {
			this.logger?.debug('Maintenance/energy dispatch failed, continuing without it', {
				deviceUuid: this.deviceUuid,
				metric: bareMetric,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private buildFriendlyMetricLabel(
		metricKey: string,
		point: any,
	): string {
		const tags = (point as { tags?: Record<string, unknown> }).tags;
		if (!tags || typeof tags !== "object") return metricKey;

		const deviceName =
			typeof tags.deviceName === "string" && tags.deviceName.trim()
				? tags.deviceName.trim()
				: undefined;

		const fieldName =
			typeof tags.fieldName === "string" && tags.fieldName.trim()
				? tags.fieldName.trim()
				: typeof tags.field === "string" && tags.field.trim()
					? tags.field.trim()
					: undefined;

		if (deviceName && fieldName) return `${deviceName}/${fieldName}`;
		if (fieldName) return fieldName;
		return metricKey;
	}

	// Bare number payload — no device wrapper, falls back to endpoint identity.
	private dispatchDirectNumeric(
		value: number,
		sourceName: string,
		timestampMs: number,
		prefix: string,
	): void {
		const fieldName = prefix || "value";
		const metricKey = this.buildMetricKey(undefined, sourceName, fieldName);
		const fallbackDeviceId = sourceName ? `endpoint:${sourceName}` : undefined;

		this.logger?.warn(
			"No explicit deviceId in payload; using fallback identity",
			{
				source: sourceName,
				protocol: this.protocol,
				metricKey,
				fallbackDeviceId,
				reason: "direct_numeric_payload",
			},
		);

		// Native batch path
		if (this.useNativeBatch && fallbackDeviceId) {
			this.batchCandidateMetrics.add(metricKey);
			this.pendingReadings.push({
				m: metricKey,
				v: value,
				ts: timestampMs,
				did: fallbackDeviceId,
				ds: '',
				q: "GOOD",
			});
			this.dispatchToMaintenanceEnergy({ value, tags: { field: fieldName } });
			return;
		}

		this.dispatchToAnomaly(metricKey, {
			source: "endpoint",
			protocol: this.protocol,
			rawDeviceState: undefined,
			value,
			unit: "",
			timestamp: timestampMs,
			quality: "GOOD",
			deviceId: fallbackDeviceId,
			tags: {
				deviceName: sourceName,
				endpointId: sourceName,
				field: fieldName,
			},
		});
	}

	private resolveDisplayDeviceName(reading: any, fallback: string): string {
		if (typeof reading.resolvedDisplayName === 'string' && reading.resolvedDisplayName.trim()) {
			return reading.resolvedDisplayName.trim();
		}
		return reading.deviceName || fallback;
	}

	// OPC-UA reading object: { deviceName, metric|name, value, ... }
	private dispatchReadingObject(
		data: any,
		parentSourceName: string,
		timestampMs: number,
	): void {
		const readingDeviceName: string = this.resolveDisplayDeviceName(data, parentSourceName);
		const payloadDeviceUuid: string | undefined =
			data.device_uuid || data.deviceUuid;
		const fieldName: string = data.metric || data.name;
		const value = this.toFiniteNumber(data.value);
		const quality: string = data.quality || "GOOD";

		if (value === undefined) {
			
			return;
		}

		const pointIdentity = this.readPointIdentity(data);
		if (!pointIdentity) {
			this.logger?.warn(
				"Skipping reading: no normalized point identity with a device key (point-name interceptor did not tag this reading, or found no device identity on it)",
				{
					source: parentSourceName,
					protocol: this.protocol,
					fieldName,
					deviceName: readingDeviceName,
					reason: "reading_object_missing_point_identity",
				},
			);
			return;
		}

		// Native batch path — push lightweight tuple, skip full DataPoint construction
		if (this.useNativeBatch) {
			this.batchCandidateMetrics.add(pointIdentity.normalizedName);
			this.pendingReadings.push({
				m: pointIdentity.normalizedName,
				v: value,
				ts: timestampMs,
				did: pointIdentity.deviceKey,
				ds: String(data.deviceState ?? data.state ?? data.status ?? ''),
				q: quality === "GOOD" || quality === "Good" ? "GOOD" : "BAD",
				w: data.writable || undefined,
				unit: data.unit || undefined,
				dn: readingDeviceName || undefined,
			});
			this.dispatchToMaintenanceEnergy({ value, tags: { fieldName } });
			return;
		}

		this.dispatchToAnomaly(pointIdentity.normalizedName, {
			source: "endpoint",
			protocol: this.protocol,
			rawDeviceState:
				data.deviceState ??
				data.state ??
				data.status ??
				extractRawDeviceState(data),
			value,
			unit: data.unit || "",
			timestamp: timestampMs,
			quality: quality === "GOOD" || quality === "Good" ? "GOOD" : "BAD",
			deviceId: pointIdentity.deviceKey,
			...(data.writable && { writable: true }),
			tags: {
				endpointId: parentSourceName,
				...(payloadDeviceUuid && { deviceUuid: payloadDeviceUuid }),
				deviceName: readingDeviceName,
				fieldName,
			},
		});
	}

	// Modbus readings array: [{ deviceName, metric|registerName, value, ... }]
	private dispatchReadingsArray(
		readings: any[],
		parentSourceName: string,
		timestampMs: number,
	): void {
		for (const reading of readings) {
			if (typeof reading !== "object" || reading === null) continue;

			const readingDeviceName: string = this.resolveDisplayDeviceName(reading, parentSourceName);
			const payloadDeviceUuid: string | undefined =
				reading.device_uuid || reading.deviceUuid;
			const fieldName: string | undefined =
				reading.metric || reading.registerName || reading.name;
			const value = this.toFiniteNumber(reading.value);
			const quality: string = reading.quality || "GOOD";

			if (!fieldName) continue;

			if (value === undefined) {
				
				continue;
			}

			const pointIdentity = this.readPointIdentity(reading);
			if (!pointIdentity) {
				this.logger?.warn(
					"Skipping reading: no normalized point identity with a device key (point-name interceptor did not tag this reading, or found no device identity on it)",
					{
						source: parentSourceName,
						protocol: this.protocol,
						fieldName,
						deviceName: readingDeviceName,
						reason: "readings_array_missing_point_identity",
					},
				);
				continue;
			}

			// Native batch path
			if (this.useNativeBatch) {
				this.batchCandidateMetrics.add(pointIdentity.normalizedName);
				this.pendingReadings.push({
					m: pointIdentity.normalizedName,
					v: value,
					ts: timestampMs,
					did: pointIdentity.deviceKey,
					ds: String(reading.deviceState ?? reading.state ?? reading.status ?? ''),
					q: quality === "GOOD" || quality === "Good" ? "GOOD" : "BAD",
					w: reading.writable || undefined,
					unit: reading.unit || undefined,
					dn: readingDeviceName || undefined,
				});
				this.dispatchToMaintenanceEnergy({ value, tags: { fieldName } });
				continue;
			}

			this.dispatchToAnomaly(pointIdentity.normalizedName, {
				source: "endpoint",
				protocol: this.protocol,
				rawDeviceState:
					reading.deviceState ??
					reading.state ??
					reading.status ??
					extractRawDeviceState(reading),
				value,
				unit: reading.unit || "",
				timestamp: timestampMs,
				quality: quality === "GOOD" || quality === "Good" ? "GOOD" : "BAD",
				deviceId: pointIdentity.deviceKey,
				...(reading.writable && { writable: true }),
				tags: {
					endpointId: parentSourceName,
					...(payloadDeviceUuid && { deviceUuid: payloadDeviceUuid }),
					deviceName: readingDeviceName,
					fieldName,
				},
			});
		}
	}

	// Walk a payload recursively; routes each numeric field to the anomaly service.
	// Fast-paths (in order): bare number → OPC-UA object → Modbus array → generic walk.
	private extractNumericFields(
		data: any,
		sourceName: string,
		timestampMs: number,
		prefix = "",
		depth = 0,
	): void {
		if (depth > AnomalyFeed.MAX_RECURSION_DEPTH) return;

		if (typeof data === "number") {
			this.dispatchDirectNumeric(data, sourceName, timestampMs, prefix);
			return;
		}

		if (typeof data !== "object" || data === null) return;

		// Circular-reference guard: only reachable if data is an object and not null
		if (this.batchVisited.has(data)) return;
		this.batchVisited.add(data);

		if (
			!Array.isArray(data) &&
			data.deviceName &&
			(data.metric || data.name) &&
			data.value !== undefined
		) {
			this.dispatchReadingObject(data, sourceName, timestampMs);
			return;
		}

		if (Array.isArray(data) && prefix === "readings") {
			this.dispatchReadingsArray(data, sourceName, timestampMs);
			return;
		}

		const rawState = extractRawDeviceState(data);
		const payloadDeviceUuid: string | undefined =
			(typeof data.device_uuid === "string" && data.device_uuid) ||
			(typeof data.deviceUuid === "string" && data.deviceUuid) ||
			undefined;
		const resolvedDeviceId = this.resolveDeviceId(
			typeof data.deviceId === "string" ? data.deviceId : undefined,
			typeof data.device_id === "string" ? data.device_id : undefined,
		);
		const effectiveDeviceId = resolvedDeviceId || payloadDeviceUuid;

		for (const [key, value] of Object.entries(data)) {
			const num = this.toFiniteNumber(value);
			if (num !== undefined) {
				const metricName = prefix ? `${prefix}_${key}` : key;

				if (!effectiveDeviceId) {
					this.logger?.warn(
						"Skipping reading: no real device identity on payload (neither deviceId nor device_uuid)",
						{
							source: sourceName,
							protocol: this.protocol,
							field: metricName,
							reason: "nested_numeric_missing_device_id",
						},
					);
					continue;
				}

				const metricKey = this.buildMetricKey(
					payloadDeviceUuid,
					sourceName,
					metricName,
				);

				// Native batch path
				if (this.useNativeBatch) {
					this.batchCandidateMetrics.add(metricKey);
					this.pendingReadings.push({
						m: metricKey,
						v: num,
						ts: timestampMs,
						did: effectiveDeviceId,
						ds: String(rawState ?? ''),
						q: "GOOD",
						w: data.writable || undefined,
					});
					this.dispatchToMaintenanceEnergy({ value: num, tags: { field: metricName } });
					continue;
				}

				this.dispatchToAnomaly(metricKey, {
					source: "endpoint",
					protocol: this.protocol,
					rawDeviceState: rawState,
					value: num,
					unit: "",
					timestamp: timestampMs,
					quality: "GOOD",
					deviceId: effectiveDeviceId,
					...(data.writable && { writable: true }),
					tags: {
						deviceName: sourceName,
						endpointId: sourceName,
						...(payloadDeviceUuid && { deviceUuid: payloadDeviceUuid }),
						field: metricName,
					},
				});
			} else if (
				Array.isArray(value) ||
				(typeof value === "object" && value !== null)
			) {
				this.extractNumericFields(
					value,
					sourceName,
					timestampMs,
					key,
					depth + 1,
				);
			}
		}
	}
}
