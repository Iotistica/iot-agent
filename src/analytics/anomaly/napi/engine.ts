import * as path from 'path';

export interface NativeAnomalyEngine {
	updateConfig(configsJson: string): void;
	loadBaselines(baselinesJson: string): void;
	exportBaselines(): string;
	processBatch(pointsJson: string): string;
	processFeedBatch(readingsJson: string, sourceName: string, protocol: string): string;
	getAnomalyScore(bufferKey: string): number;
	getAnomalyScoreByMetric(metricName: string): number;
	getAnomalyMetadata(bufferKey: string): string;
	getPredictions(): string;
	getBaselineProgress(): string;
	getTrackedMetrics(): string;
	clear(): void;
	clearDetectorState(): void;
	setOptions(optionsJson: string): void;
}

export interface NativeAnomalyWorker {
	start(onResult: (resultJson: string) => void, onExport: (exportJson: string) => void): void;
	stop(): void;
	sendBatch(readingsJson: string, sourceName: string, protocol: string): void;
	updateConfig(configsJson: string): void;
	loadBaselines(baselinesJson: string): void;
	requestExport(): void;
	setDbPath(path: string): void;
	saveBaselinesToDb(minSamples?: number): void;
	loadBaselinesFromDb(minSamples?: number): void;
	setOptions(optionsJson: string): void;
	clear(): void;
	readonly running: boolean;
}

interface NativeBinding {
	AnomalyEngine: new () => NativeAnomalyEngine;
	AnomalyWorker: new () => NativeAnomalyWorker;
}

let cachedBinding: NativeBinding | undefined;

function loadNativeBinding(): NativeBinding {
	if (cachedBinding) return cachedBinding;
	const bindingPath = path.join(__dirname, '..', '..', '..', '..', 'modules', 'anomaly', 'anomaly.node');
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const binding = require(bindingPath) as Record<string, unknown>;
	if (!binding.AnomalyEngine) {
		throw new Error(`anomaly.node loaded but AnomalyEngine not found (exports: ${Object.keys(binding).join(', ')})`);
	}
	cachedBinding = binding as unknown as NativeBinding;
	return cachedBinding;
}

let instance: NativeAnomalyEngine | undefined;

export function getAnomalyEngine(): NativeAnomalyEngine {
	if (!instance) {
		const binding = loadNativeBinding();
		instance = new binding.AnomalyEngine();
	}
	return instance;
}

export function createAnomalyWorker(): NativeAnomalyWorker {
	const binding = loadNativeBinding();
	return new binding.AnomalyWorker();
}

export function isRustAnomalyAvailable(): boolean {
	try {
		loadNativeBinding();
		return true;
	} catch {
		return false;
	}
}
