import * as path from "path";

interface SubscriberConfig {
	endpointUrl: string;
	securityMode?: string;
	securityPolicy?: string;
	username?: string;
	password?: string;
	applicationName?: string;
	sessionTimeoutMs?: number;
	sessionRetryLimit?: number;
	sessionRetryIntervalMs?: number;
	keepAliveIntervalMs?: number;
	certificateTrustMode?: string;
}

export interface NodeConfig {
	nodeId: string;
	deviceName: string;
	metric: string;
	deviceId?: string;
	endpointUuid?: string;
	deviceUuid?: string;
	protocol?: string;
	resolvedDisplayName?: string;
	deviceDisplayName?: string;
	sourceEndpointName?: string;
	pointUuid?: string;
	unit?: string;
	writable?: boolean;
	rawObjectName?: string;
	rawPointName?: string;
	normalizationName?: string;
	normalizationDeviceName?: string;
}

export interface OpcuaNative {
	connect(): Promise<void>;
	subscribe(
		nodes: NodeConfig[],
		publishingIntervalMs: number,
		samplingIntervalMs: number,
		deadbandType?: number,
		deadbandValue?: number,
	): Promise<void>;
	disconnect(): Promise<void>;
	isConnected(): boolean;
	getStats(): string;
	getSubscribedCount(): number;
	getDataChangeCount(): number;
	getNamespaceArray(): Promise<string[]>;
	getSubscribedNodeIds(): string[];
	getReconnectCount(): number;
	setIpcSender(ptr: number): void;
	getIncomingReadings(): number;
	getIpcRejectedReadings(): number;
	getBatchesForwarded(): number;
	getBytesForwarded(): number;
	getForwardErrors(): number;
}

interface OpcuaBinding {
	OpcuaSubscriber: new (config: SubscriberConfig) => OpcuaNative;
}

let nativeBinding: OpcuaBinding | null = null;

function loadBinding(): OpcuaBinding {
	if (nativeBinding) return nativeBinding;

	const candidates = [
		path.join(__dirname, "..", "..", "..", "modules", "adapters", "opcua", "opcua.node"),
	];

	for (const candidate of candidates) {
		try {
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			nativeBinding = require(candidate) as OpcuaBinding;
			return nativeBinding;
		} catch {
			continue;
		}
	}

	throw new Error(
		`Failed to load opcua addon. Searched:\n  ${candidates.join("\n  ")}`,
	);
}

export function loadOpcuaBinding(): OpcuaBinding {
	return loadBinding();
}

export function isRustOpcuaAvailable(): boolean {
	try {
		loadBinding();
		return true;
	} catch {
		return false;
	}
}
