import type { EventEmitter } from 'events';
import type { AlertBus } from '../alert-bus.js';

interface ApiKeyRotatedEvent {
	rotatedAt: number;
	keyFingerprint?: string;
	version: number;
	reason: string;
}

export function wireCredentialAlerts(credentialManager: EventEmitter, alertBus: AlertBus): void {
	credentialManager.on('apiKeyRotated', (evt: ApiKeyRotatedEvent) => {
		alertBus.submit({
			source: 'credential',
			category: 'lifecycle',
			severity: 'info',
			message: `API key rotated (v${evt.version}, reason: ${evt.reason})`,
			fingerprint: `credential:rotation:v${evt.version}`,
			metadata: { keyFingerprint: evt.keyFingerprint, reason: evt.reason, rotatedAt: evt.rotatedAt },
		});
	});
}
