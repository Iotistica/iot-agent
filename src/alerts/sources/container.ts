import type { EventEmitter } from 'events';
import type { AlertBus } from '../alert-bus.js';

interface ContainerEvent {
	containerId: string;
	containerName: string;
	appId?: string;
	serviceName?: string;
	exitCode?: string;
}

export function wireContainerAlerts(dockerManager: EventEmitter, alertBus: AlertBus): void {
	dockerManager.on('container:crash', (evt: ContainerEvent) => {
		alertBus.submit({
			source: 'container',
			category: 'alert',
			severity: 'critical',
			message: `Container crashed: ${evt.containerName} (exit ${evt.exitCode ?? 'unknown'})`,
			fingerprint: `container:crash:${evt.containerName}`,
			device_name: evt.containerName,
			metadata: { containerId: evt.containerId, appId: evt.appId, serviceName: evt.serviceName, exitCode: evt.exitCode },
		});
	});

	dockerManager.on('container:oom', (evt: ContainerEvent) => {
		alertBus.submit({
			source: 'container',
			category: 'alert',
			severity: 'critical',
			message: `Container out of memory: ${evt.containerName}`,
			fingerprint: `container:oom:${evt.containerName}`,
			device_name: evt.containerName,
			metadata: { containerId: evt.containerId, appId: evt.appId, serviceName: evt.serviceName },
		});
	});

	dockerManager.on('container:die', (evt: ContainerEvent) => {
		if (evt.exitCode === '0') {
			alertBus.submit({
				source: 'container',
				category: 'lifecycle',
				severity: 'info',
				message: `Container stopped: ${evt.containerName}`,
				fingerprint: `container:stop:${evt.containerName}`,
				device_name: evt.containerName,
				metadata: { containerId: evt.containerId, appId: evt.appId, serviceName: evt.serviceName },
			});
		}
	});
}
