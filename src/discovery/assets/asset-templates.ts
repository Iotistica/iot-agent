import { normalizePointName } from '../../points/normalize-name.js';

/** Optional, protocol-neutral classification catalog. Never identity evidence. */
export interface AssetSignal {
	readonly name: string;
	readonly aliases: readonly string[];
}

export interface AssetTemplate {
	readonly id: string;
	readonly assetType: string;
	readonly required: readonly AssetSignal[];
	readonly optional?: readonly AssetSignal[];
}

/** Exact normalized aliases only; no fuzzy or substring matching.
 *  Delegates to normalizePointName for consistent slug rules (NFKD, underscore-preserving). */
export function normalizeSignal(value: string): string {
	return normalizePointName(value);
}

/** Illustrative starting catalog; customize for the customer's equipment vocabulary. */
export const DEFAULT_ASSET_TEMPLATES: readonly AssetTemplate[] = [
	{
		id: 'pump', assetType: 'Pump',
		required: [
			{ name: 'pressure', aliases: ['pressure', 'dischargePressure', 'outletPressure'] },
			{ name: 'flow', aliases: ['flow', 'flowRate', 'volumeFlow'] },
			{ name: 'running', aliases: ['running', 'runStatus', 'pumpRunning'] },
		],
		optional: [
			{ name: 'current', aliases: ['current', 'motorCurrent'] },
			{ name: 'vibration', aliases: ['vibration', 'vibrationRms'] },
		],
	},
	{
		id: 'motor', assetType: 'Motor',
		required: [
			{ name: 'speed', aliases: ['speed', 'motorSpeed', 'rpm'] },
			{ name: 'current', aliases: ['current', 'motorCurrent'] },
			{ name: 'running', aliases: ['running', 'runStatus', 'motorRunning'] },
		],
		optional: [{ name: 'temperature', aliases: ['motorTemperature', 'windingTemperature'] }],
	},
	{
		id: 'tank', assetType: 'Tank',
		required: [
			{ name: 'level', aliases: ['level', 'tankLevel', 'liquidLevel'] },
			{ name: 'temperature', aliases: ['temperature', 'tankTemperature'] },
		],
		optional: [{ name: 'volume', aliases: ['volume', 'tankVolume'] }],
	},
];
