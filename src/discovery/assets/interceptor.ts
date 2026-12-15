import type { AssetIdentityCache } from './identity-cache.js';

interface ProtocolMessage extends Record<string, unknown> {
	readings?: ProtocolMessage[];
}

interface PointIdentity {
	provisionalPointId?: string;
	[key: string]: unknown;
}

interface Logger {
	warn(message: string, ...args: unknown[]): void;
}

export function createAssetIdentityInterceptor(opts: { cache: AssetIdentityCache; logger?: Logger }) {
	return function assetIdentityInterceptor(
		messages: ProtocolMessage[],
		_endpointName: string,
	): ProtocolMessage[] {
		const { cache } = opts;
		if (cache.size === 0) return messages;

		for (const message of messages) {
			try {
				if (Array.isArray(message.readings)) {
					for (const reading of message.readings) {
						try {
							stampAssetIdentity(reading, cache);
						} catch (err) {
							opts.logger?.warn('Asset identity lookup failed for a reading, skipping', err);
						}
					}
					continue;
				}
				stampAssetIdentity(message, cache);
			} catch (err) {
				opts.logger?.warn('Asset identity lookup failed for a message, skipping', err);
			}
		}
		return messages;
	};
}

function stampAssetIdentity(reading: ProtocolMessage, cache: AssetIdentityCache): void {
	const pointUuid =
		(typeof reading.pointUuid === 'string' ? reading.pointUuid : undefined)
		?? (reading.pointIdentity as PointIdentity | undefined)?.provisionalPointId;
	if (!pointUuid) return;

	const identity = cache.lookup(pointUuid);
	if (identity) {
		reading.assetIdentity = identity;
	}
}
