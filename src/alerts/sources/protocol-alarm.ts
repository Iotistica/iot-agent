import type { AlertBus } from '../alert-bus.js';
import type { AlertSeverity } from '../types.js';

let registeredBus: AlertBus | undefined;

export function registerProtocolAlarmBus(alertBus: AlertBus): void {
	registeredBus = alertBus;
}

export interface ProtocolAlarmEvent {
	protocol: string;
	conditionId: string;
	eventType: string;
	deviceName: string;
	message: string;
	severity: number;
}

function mapOpcUaSeverity(severity: number): AlertSeverity {
	if (severity >= 800) return 'critical';
	if (severity >= 400) return 'warning';
	return 'info';
}

export function submitProtocolAlarm(alarm: ProtocolAlarmEvent): void {
	if (!registeredBus) return;
	registeredBus.submit({
		source: 'protocol-alarm',
		category: 'alert',
		severity: mapOpcUaSeverity(alarm.severity),
		message: `[${alarm.protocol}] ${alarm.message}`,
		fingerprint: `protocol-alarm:${alarm.protocol}:${alarm.conditionId}`,
		device_name: alarm.deviceName,
		metadata: { protocol: alarm.protocol, conditionId: alarm.conditionId, eventType: alarm.eventType, rawSeverity: alarm.severity },
	});
}
