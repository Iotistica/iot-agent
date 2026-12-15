import type {
	CanonicalDeviceState,
	DataPoint,
	MetricConfig,
} from './types.js';

export interface MetricMatchContext {
	protocol?: string;
	sourceName?: string;
}

export function getMetricConfig(
	metrics: readonly MetricConfig[],
	metricName: string,
	context?: MetricMatchContext,
): MetricConfig | undefined {
	const pointScoped = metrics.filter((m) => !m.scope || m.scope === 'point');

	const exact = pointScoped.find((metric) => metric.name === metricName);
	if (exact) return exact;

	for (const metric of pointScoped) {
		if (metric.deviceName && `${metric.deviceName}_${metric.name}` === metricName) {
			return metric;
		}
	}

	const systemPrefixMatch = metricName.match(/^[0-9a-f-]{36}_system_(.+)$/);
	if (systemPrefixMatch) {
		const bareName = systemPrefixMatch[1];
		const bare = pointScoped.find((metric) => metric.name === bareName);
		if (bare) return bare;
	}

	const endpointPrefixMatch = metricName.match(/^[0-9a-f-]{36}_[0-9a-f-]{36}_(.+)$/);
	if (endpointPrefixMatch) {
		const bareName = endpointPrefixMatch[1];
		const bare = pointScoped.find((metric) => metric.name === bareName);
		if (bare) return bare;
	}

	if (!context) return undefined;

	if (context.sourceName) {
		for (const metric of metrics) {
			if (metric.scope === 'source' && metric.enabled && metric.sourcePattern === context.sourceName) {
				return metric;
			}
		}
	}

	if (context.protocol) {
		const proto = context.protocol.toLowerCase();
		for (const metric of metrics) {
			if (metric.scope === 'protocol' && metric.enabled && metric.protocolPattern?.toLowerCase() === proto) {
				return metric;
			}
		}
	}

	return undefined;
}

export function resolveSourceId(dataPoint: DataPoint): string {
	const candidate =
		dataPoint.deviceId ??
		dataPoint.tags?.deviceId ??
		dataPoint.tags?.endpointId ??
		dataPoint.tags?.containerId ??
		dataPoint.tags?.deviceUuid;

	if (typeof candidate === 'string' && candidate.trim().length > 0) {
		return candidate.trim();
	}

	if (dataPoint.source === 'system') {
		return 'system';
	}

	if (dataPoint.source === 'container') {
		return 'unknown-container';
	}

	return 'unknown';
}

export function parseBufferKey(
	bufferKey: string,
): { metricName: string; deviceState: CanonicalDeviceState; sourceId: string; timeSlot: number } {
	// Buffer key format: {metricName}::{timeSlot}
	const parts = bufferKey.split('::');

	if (parts.length === 2) {
		const timeSlot = parseInt(parts[1], 10);
		return {
			metricName: parts[0],
			deviceState: '' as CanonicalDeviceState,
			sourceId: '',
			timeSlot: Number.isFinite(timeSlot) ? timeSlot : -1,
		};
	}

	return { metricName: bufferKey, deviceState: '' as CanonicalDeviceState, sourceId: '', timeSlot: -1 };
}
