import type { EventEmitter } from 'events';
import type { AlertBus } from '../alert-bus.js';
import type { AlertSeverity } from '../types.js';

export function wireConnectionAlerts(connectionMonitor: EventEmitter, alertBus: AlertBus): void {
	const severityMap: Record<string, AlertSeverity> = {
		online: 'info',
		degraded: 'warning',
		offline: 'critical',
	};

	for (const event of ['online', 'degraded', 'offline'] as const) {
		connectionMonitor.on(event, () => {
			alertBus.submit({
				source: 'connection',
				category: event === 'online' ? 'lifecycle' : 'alert',
				severity: severityMap[event],
				message: `Connection ${event}`,
				fingerprint: `connection:${event}`,
			});
		});
	}
}
