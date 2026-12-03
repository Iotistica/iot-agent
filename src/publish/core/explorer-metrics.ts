/** Process-local counters; no per-reading allocations or database writes. */
export const explorerMetrics = {
  incomingReadings: 0,
  ipcRejectedReadings: 0,
  mqttAcknowledgedMessages: 0,
  mqttCompletedQos0: 0,
  mqttFailedMessages: 0,
  mqttKnownLiveReadings: 0,
  mqttKnownLiveMessages: 0,
  mqttUnknownLiveMessages: 0,
  acquisitionSeen: false,
  mqttSeen: false,
  destinationPublishedMessages: 0,
  destinationPublishedReadings: 0,
  destinationFailedMessages: 0,
  destinationSeen: false,
};
export const monitoredReaders = new Map<object, () => number>();
export const ipcReaders = new Map<object, () => { server: object | null; stats: string }>();
export const compactedReaders = new Map<object, () => number>();
export function explorerNativeSnapshot() {
  let monitored: number | null = monitoredReaders.size ? 0 : null;
  let ipcDiskBytes: number | null = ipcReaders.size ? 0 : null;
  try { for (const read of monitoredReaders.values()) monitored! += read(); } catch { monitored = null; }
  try {
    const seen = new Set<object>();
    for (const read of ipcReaders.values()) {
      const { server, stats } = read();
      if (!server) { ipcDiskBytes = null; break; }
      if (seen.has(server)) continue;
      seen.add(server);
      const match = /(?:^|\s)disk_bytes=(\d+)(?:\s|$)/.exec(stats);
      if (!match) { ipcDiskBytes = null; break; }
      ipcDiskBytes! += Number(match[1]);
    }
  } catch { ipcDiskBytes = null; }
  let compactedReadings = 0;
  try { for (const read of compactedReaders.values()) compactedReadings += read(); } catch { /* best-effort */ }
  return { ...explorerMetrics, monitored, ipcDiskBytes, compactedReadings };
}
