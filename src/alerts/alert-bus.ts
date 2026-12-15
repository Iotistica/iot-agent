import crypto from 'node:crypto';
import { createHash } from 'node:crypto';
import { IncidentCorrelator } from './incident-correlator.js';
import { AgentEventModel } from '../db/models/event.model.js';
import { DIRECT_INSERT_SOURCES, type AlertInput } from './types.js';

export class AlertBus {
	private correlator: IncidentCorrelator;

	constructor() {
		this.correlator = new IncidentCorrelator();
	}

	start(): void {
		this.correlator.start();
	}

	stop(): void {
		this.correlator.stop();
	}

	submit(event: AlertInput): void {
		const fingerprint = event.fingerprint
			?? createHash('sha256').update(`${event.source}:${event.category}:${event.message}`).digest('hex').slice(0, 16);

		const row = {
			msg_id:        crypto.randomUUID(),
			source:        event.source,
			category:      event.category,
			severity:      event.severity,
			fingerprint,
			message:       event.message,
			device_name:   event.device_name,
			timestamp_ms:  Date.now(),
			actor:         event.actor,
			resource_type: event.resource_type,
			resource_id:   event.resource_id,
			metadata:      event.metadata,
		};

		if (DIRECT_INSERT_SOURCES.includes(event.source)) {
			AgentEventModel.insert(row);
			return;
		}

		this.correlator.processEvent(row);
	}
}

/** @deprecated Use AlertBus */
export { AlertBus as EventBus };
