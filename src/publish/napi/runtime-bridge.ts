import * as path from 'path';

export interface RuntimeBridgeInstance {
	registerMqttDestination(configJson: string): void;
	updateConfig(configJson: string): void;
	addEndpoint(configJson: string): void;
	removeEndpoint(endpointName: string): void;
	start(): void;
	getHealth(): string;
	getStats(): string;
	shutdown(): string;
}

interface RuntimeBridgeModule {
	RuntimeBridge: new (configJson: string) => RuntimeBridgeInstance;
	getStatus(): string;
}

let nativeModule: RuntimeBridgeModule | null = null;
let loadAttempted = false;

function loadNativeModule(): RuntimeBridgeModule | null {
	if (loadAttempted) return nativeModule;
	loadAttempted = true;

	const candidates = [
		path.join(__dirname, '..', '..', '..', 'modules', 'runtime-bridge', 'runtime-bridge.node'),
	];

	for (const candidate of candidates) {
		try {
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			nativeModule = require(candidate) as RuntimeBridgeModule;
			return nativeModule;
		} catch {
			continue;
		}
	}

	return null;
}

export function createRuntimeBridge(configJson: string): RuntimeBridgeInstance | null {
	const mod = loadNativeModule();
	if (!mod) return null;
	return new mod.RuntimeBridge(configJson);
}

export function isRuntimeBridgeAvailable(): boolean {
	return loadNativeModule() !== null;
}

export function getRuntimeEngineStatus(): string | null {
	const mod = loadNativeModule();
	if (!mod) return null;
	return mod.getStatus();
}
