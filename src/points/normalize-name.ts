import type { PointNamingConfig } from './types.js';
import { POINT_NAMING_PRESETS } from './types.js';

// Pre-suffix cap — leaves room for "_" + a 6-character collision suffix
// within the overall 128-character normalized-name ceiling.
const MAX_BASE_LENGTH = 120;
const MAX_NORMALIZED_NAME_LENGTH = 128;

// Unicode combining diacritical marks (U+0300-U+036F).
const COMBINING_MARKS = new RegExp('[̀-ͯ]', 'g');
const SEPARATOR_CHARS = /[\s\-./:()&+]/g;
const UNSAFE_CHARS = /[^a-z0-9_]/g;
const REPEATED_UNDERSCORES = /_+/g;
const TRIM_UNDERSCORES = /^_+|_+$/g;

/**
 * Pure, deterministic slug normalization.
 *
 * Examples:
 *   "AHU-Test Filter DP Alarm" -> "ahu_test_filter_dp_alarm"
 *   "VAV-101 Zone Temp"        -> "vav_101_zone_temp"
 */
export function normalizePointName(rawName: string): string {
	if (typeof rawName !== 'string') return '';

	let normalized = rawName
		.normalize('NFKD')
		.replace(COMBINING_MARKS, '')
		.trim()
		.toLowerCase()
		.replace(SEPARATOR_CHARS, '_')
		.replace(UNSAFE_CHARS, '_')
		.replace(REPEATED_UNDERSCORES, '_')
		.replace(TRIM_UNDERSCORES, '');

	if (normalized.length > MAX_BASE_LENGTH) {
		normalized = normalized
			.slice(0, MAX_BASE_LENGTH)
			.replace(TRIM_UNDERSCORES, '');
	}

	return normalized;
}

/**
 * Builds the canonical dot-delimited point name:
 *
 *   source.device.point   (device identified)
 *   source.point           (no device)
 *
 * Dots delimit segments; underscores remain within each segment.
 * Adjacent identical segments are deduplicated.
 *
 * Examples:
 *
 * source = "opcua_simulator_11", device = "ahu_1", point = "zone_temp"
 * result = "opcua_simulator_11.ahu_1.zone_temp"
 *
 * source = "opcua_simulator_11", device = undefined, point = "zone_temp"
 * result = "opcua_simulator_11.zone_temp"
 *
 * source = undefined, device = "AHU-Test", point = "Zone Temp"
 * result = "ahu_test.zone_temp"
 */
export function buildNormalizedPointName(
	rawSourceName: string | undefined,
	rawDeviceName: string | undefined,
	rawPointName: string,
): string {
	const sourcePart = rawSourceName ? normalizePointName(rawSourceName) : '';
	const devicePart = rawDeviceName ? normalizePointName(rawDeviceName) : '';
	const pointPart = normalizePointName(rawPointName);

	if (!pointPart && !devicePart && !sourcePart) {
		return '';
	}

	const parts = [sourcePart, devicePart, pointPart].filter(Boolean);
	const deduped = parts.filter((p, i) => i === 0 || p !== parts[i - 1]);

	return deduped.join('.').slice(0, MAX_NORMALIZED_NAME_LENGTH);
}

function resolveTemplate(config: PointNamingConfig): string {
	if (config.preset === 'custom' && config.customTemplate) {
		return config.customTemplate;
	}
	return POINT_NAMING_PRESETS[config.preset] ?? POINT_NAMING_PRESETS.hierarchical;
}

const TEMPLATE_PLACEHOLDER = /\{(source|device|point)\}/g;
const REPEATED_SEPARATORS = /([./_])\1+/g;
const TRIM_SEPARATORS = /^[./_]+|[./_]+$/g;

export function buildNameFromTemplate(
	config: PointNamingConfig,
	rawSourceName: string | undefined,
	rawDeviceName: string | undefined,
	rawPointName: string,
): string {
	const template = resolveTemplate(config);
	const sourcePart = rawSourceName ? normalizePointName(rawSourceName) : '';
	const devicePart = rawDeviceName ? normalizePointName(rawDeviceName) : '';
	const pointPart = normalizePointName(rawPointName);

	if (!pointPart && !devicePart && !sourcePart) {
		return '';
	}

	const vars: Record<string, string> = {
		source: sourcePart,
		device: devicePart,
		point: pointPart,
	};

	const result = template
		.replace(TEMPLATE_PLACEHOLDER, (_, key: string) => vars[key] ?? '')
		.replace(REPEATED_SEPARATORS, '$1')
		.replace(TRIM_SEPARATORS, '');

	return result.slice(0, MAX_NORMALIZED_NAME_LENGTH);
}
