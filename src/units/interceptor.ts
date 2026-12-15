import { normalizeUnitName, deriveProvenance } from './normalize-unit-name.js';
import type { Logger, UnitValue } from './types.js';
import { getUnitCatalog } from './catalog.js';
import { normalizeSourceSystem } from './source-system.js';
import { convertUnit } from './convert-unit.js';

interface ProtocolMessage extends Record<string, unknown> {
	readings?: ProtocolMessage[];
}

/**
 * Creates the unit-normalization stage for PublishManager's liveDataInterceptor
 * hook. Does name normalization (alias → canonical) and, when global
 * conversion rules are configured (Settings > Units), applies numeric
 * conversion (e.g. celsius → fahrenheit). Mirrors the exact dual-shape handling AnomalyEnricher.enrich()
 * already uses: a message with `.readings: [...]` (wrapper) vs. a flat
 * single-reading object, mutated in place.
 */
export function createUnitNormalizationInterceptor(opts: { logger?: Logger; enabled?: boolean } = {}) {
	getUnitCatalog().init(opts.logger);
	let enabled = opts.enabled ?? true;

	function unitNormalizationInterceptor(
		messages: ProtocolMessage[],
		_endpointName: string,
	): ProtocolMessage[] {
		// Disabled: pass every reading through raw and untouched — no catalog
		// lookup, no unitValue attached, no Normalization Health tracking.
		if (!enabled) return messages;

		for (const message of messages) {
			if (Array.isArray(message.readings)) {
				for (const reading of message.readings) {
					normalizeReadingInPlace(reading, message.protocol as string | undefined);
				}
				continue;
			}
			normalizeReadingInPlace(message, message.protocol as string | undefined);
		}
		return messages;
	}

	unitNormalizationInterceptor.setEnabled = (value: boolean): void => {
		enabled = value;
	};

	return unitNormalizationInterceptor;
}

// Raw unit strings that mean "this point has no engineering unit" rather
// than "an unrecognized unit" -- e.g. PM556x's own register data uses '---'
// for status/logic registers. Treated identically to a reading with no unit
// field at all: skip catalog lookup and Normalization Health tracking,
// rather than inventing an alias mapping it to a canonical unit it doesn't
// represent.
const NO_UNIT_PLACEHOLDERS = new Set(['---']);

function normalizeReadingInPlace(reading: ProtocolMessage, protocolHint?: string): void {
	const rawUnit = reading.unit as string | undefined;
	const rawValue = reading.value;
	if (!rawUnit || typeof rawUnit !== 'string' || typeof rawValue !== 'number') return;
	if (NO_UNIT_PLACEHOLDERS.has(rawUnit.trim())) return;

	const sourceSystem = normalizeSourceSystem((reading.protocol as string | undefined) ?? protocolHint);
	const result = normalizeUnitName(rawUnit, sourceSystem ?? undefined);

	const unitValue: UnitValue = {
		rawValue,
		rawUnit,
		value: rawValue,
		unit: result.normalized ? result.unit : rawUnit,
		quantity: result.quantity,
		normalized: result.normalized,
		converted: false,
		provenance: deriveProvenance(result),
	};

	const catalog = getUnitCatalog();
	const conversionTarget = catalog.getConversionTarget(unitValue.unit, sourceSystem ?? undefined);
	if (conversionTarget) {
		const conv = convertUnit(rawValue, unitValue.unit, conversionTarget);
		if (conv.converted) {
			unitValue.value = conv.value;
			unitValue.unit = conversionTarget;
			unitValue.converted = true;
			unitValue.conversionRule = conv.conversionRule;
			reading.value = conv.value;
		}
	}

	reading.unit = unitValue.unit;
	reading.unitValue = unitValue;
}
