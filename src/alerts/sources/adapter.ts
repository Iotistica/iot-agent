import type { EventEmitter } from 'events';
import type { AlertBus } from '../alert-bus.js';

export function wireAdapterAlerts(adapterManager: EventEmitter, alertBus: AlertBus): void {
	adapterManager.on('device-error', (deviceName: string, error: unknown, protocol: string) => {
		const message = error instanceof Error ? error.message : String(error);
		alertBus.submit({
			source: 'adapter',
			category: 'error',
			severity: 'warning',
			message: `[${protocol}] Device error on ${deviceName}: ${message}`,
			fingerprint: `adapter:${protocol}:${deviceName}`,
			device_name: deviceName,
			metadata: { protocol },
		});
	});
}
