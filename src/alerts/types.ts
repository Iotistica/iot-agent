export type AlertSource =
	| 'anomaly'
	| 'schema-drift'
	| 'discovery'
	| 'memory'
	| 'adapter'
	| 'auth'
	| 'audit'
	| 'system'
	| 'protocol-alarm'
	| 'container'
	| 'connection'
	| 'credential';

export type AlertCategory = 'alert' | 'lifecycle' | 'error' | 'info';
export type AlertSeverity = 'info' | 'warning' | 'critical';

export const DIRECT_INSERT_SOURCES: readonly AlertSource[] = ['audit', 'auth', 'credential'];

export interface AlertInput {
	source: AlertSource;
	category: AlertCategory;
	severity: AlertSeverity;
	message: string;
	fingerprint?: string;
	device_name?: string;
	actor?: string;
	resource_type?: string;
	resource_id?: string;
	metadata?: Record<string, unknown>;
}

export interface AlertEventRow {
	id?: number;
	msg_id: string;
	source: AlertSource;
	category: AlertCategory;
	severity: AlertSeverity;
	fingerprint: string;
	message: string;
	device_name?: string | null;
	timestamp_ms: number;
	actor?: string | null;
	resource_type?: string | null;
	resource_id?: string | null;
	metadata?: string | null;
	created_at?: number;
}

export interface AlertIncidentRow {
	id?: number;
	incident_id: string;
	source: AlertSource;
	fingerprint: string;
	severity: AlertSeverity;
	device_name: string;
	first_seen: number;
	last_seen: number;
	event_count: number;
	status: 'open' | 'active' | 'resolved';
	last_alert_at?: number | null;
	acknowledged_at?: number | null;
	acknowledged_by?: string | null;
	resolution_notes?: string | null;
	resolution_reason?: ResolutionReason | null;
	last_message?: string | null;
	created_at?: number;
	updated_at?: number;
}

export interface AlertRow {
	id?: number;
	alert_id: string;
	incident_id: string;
	source: AlertSource;
	severity: AlertSeverity;
	device_name: string;
	message: string;
	created_at?: number;
}

export type ResolutionReason = 'false_positive' | 'true_positive' | 'expected' | 'accepted';

export type EventSource = AlertSource;
export type EventCategory = AlertCategory;
export type EventSeverity = AlertSeverity;
export const AUDIT_SOURCES: readonly AlertSource[] = DIRECT_INSERT_SOURCES;
export type AgentEventInput = AlertInput;
export type AgentEventRow = AlertEventRow;
export type AgentIncidentRow = AlertIncidentRow;
export type AgentAlertRow = AlertRow;
