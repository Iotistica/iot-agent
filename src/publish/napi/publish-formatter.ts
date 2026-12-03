import * as path from 'path';

export interface SerializeResult {
  jsonString: string;
  jsonBytes: number;
  compressed?: Buffer;
  compressedBytes: number;
  compressionRatio: number;
  serializeMs: number;
  compressMs: number;
  totalMs: number;
}

export interface BatchConfig {
  payloadFormat: string;
  maxReadingsPerChunk: number;
  maxPacketSizeBytes?: number;
  filterBadQuality: boolean;
  compress: boolean;
  compressionLevel?: number;
  externalNodeName: string;
  externalGroupName: string;
  timestampMs: number;
  timestampIso?: string;
  protocol?: string;
  msgId?: string;
  mlSchema?: string;
  context?: Record<string, unknown>;
  dataset?: DatasetConfig;
}

export interface DatasetConfig {
  id: string;
  name: string;
  windowSecs?: number;
  missingValues?: string;
  normalization?: string;
  excludeBadQuality?: boolean;
  removeOutliers?: boolean;
  outlierMethod?: string;
  outputFormat?: string;
}

export interface ProcessedChunk {
  chunkIndex: number;
  totalChunks: number;
  readingsInChunk: number;
  jsonString?: string;
  compressed?: Buffer;
  jsonBytes: number;
  compressedBytes: number;
  compressionRatio: number;
}

export interface BatchTiming {
  jsonParseMs: number;
  flattenMs: number;
  chunkMs: number;
  enrichMs: number;
  serializeMs: number;
  compressMs: number;
  totalMs: number;
}

export interface BatchResult {
  chunks: ProcessedChunk[];
  quarantinedCount: number;
  failedCount: number;
  totalReadingsInput: number;
  successfullyChunked: number;
  timing: BatchTiming;
}

interface NativePublishFormatter {
  PublishFormatter: {
    serializePayload(
      payload: unknown,
      compress: boolean,
      compressionLevel: number,
    ): Promise<SerializeResult>;
    processBatchFromJson(
      jsonBuf: Buffer,
      config: BatchConfig,
    ): Promise<BatchResult>;
  };
}

let nativeBinding: NativePublishFormatter | null = null;

function loadNativeBinding(): NativePublishFormatter {
	const candidates = [
		path.join(__dirname, '..', '..', '..', 'modules', 'publish', 'publish.node'),
	];

	for (const candidate of candidates) {
		try {
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			nativeBinding = require(candidate) as NativePublishFormatter;
			console.info('[PublishFormatter] Loaded native Rust module');
			return nativeBinding;
		} catch {
			continue;
		}
	}

	throw new Error(`Failed to load publish addon. Searched:\n  ${candidates.join('\n  ')}`);
}

export class PublishFormatter {
	private static nativeBinding = loadNativeBinding();

	static async processBatchFromJson(
		jsonBuf: Buffer,
		config: BatchConfig,
	): Promise<BatchResult | null> {
		return this.nativeBinding.PublishFormatter.processBatchFromJson(jsonBuf, config);
	}

	static async serializePayload(
		payload: Record<string, unknown>,
		compress = false,
		compressionLevel = 3,
	): Promise<SerializeResult> {
		return this.nativeBinding.PublishFormatter.serializePayload(payload, compress, compressionLevel);
	}
}

export default PublishFormatter;
