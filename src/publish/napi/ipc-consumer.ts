import * as path from 'path';

export interface IpcConsumerConfig {
	endpointName: string;
	socketAddr: string;
	delimiter: string;
	protocol: string;
	bufferTimeMs: number;
	bufferSize: number;
	maxMessagesPerFlush: number;
	maxBatchBytes: number;
	maxBacklog: number;
	bufferCapacity?: number;
}

export interface NativeIpcConsumerInstance {
	start(
		config: IpcConsumerConfig,
		onBatch: (messagesJson: Buffer, messageCount: number, totalBytes: number) => void,
		onControl: (controlJson: Buffer) => void,
		onStateChange: (state: string) => void,
	): void;
	readonly state: string;
	readonly shedReadings: number;
	stop(): void;
}

interface NativeIpcConsumerBinding {
	NativeIpcConsumer: new () => NativeIpcConsumerInstance;
}

let cachedBinding: NativeIpcConsumerBinding | null = null;

export function loadIpcConsumerBinding(): NativeIpcConsumerBinding {
	if (cachedBinding) return cachedBinding;
	const candidates = [
		path.join(__dirname, '..', '..', '..', 'modules', 'ipc', 'ipc.node'),
	];
	for (const candidate of candidates) {
		try {
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			cachedBinding = require(candidate) as NativeIpcConsumerBinding;
			return cachedBinding;
		} catch {
			continue;
		}
	}
	throw new Error(`Failed to load ipc addon for consumer. Searched:\n  ${candidates.join('\n  ')}`);
}

export function createNativeIpcConsumer(): NativeIpcConsumerInstance {
	const binding = loadIpcConsumerBinding();
	return new binding.NativeIpcConsumer();
}
