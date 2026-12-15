import type { Server, IncomingMessage } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { AdminSessionModel } from '../db/models/admin-session.model.js';
import { parseCookie, SESSION_COOKIE } from './middleware/roles.js';
import { activityMonitor } from '../publish/napi/activity-monitor.js';
import { explorerNativeSnapshot } from '../publish/core/explorer-metrics.js';
import { MessageBufferModel } from '../db/models/buffer.model.js';
import { getConfiguredPointsTotal } from './configured-points.js';
import type { AgentLogger } from '../logging/agent-logger.js';

function authenticate(req: IncomingMessage): boolean {
	const token = parseCookie(req.headers.cookie, SESSION_COOKIE);
	if (!token) return false;
	return !!AdminSessionModel.find(token);
}

export function attachStatsHandler(server: Server, _logger?: AgentLogger): void {
	const wss = new WebSocketServer({ noServer: true });
	let lastPayload = '';
	let queueCache: { at: number; value: { count: number; bytes: number } | null } = { at: 0, value: null };
	let configuredCache: { at: number; value: number } = { at: 0, value: 0 };

	function buildPayload() {
		const stats = activityMonitor.getPointStats();
		const health = { ...activityMonitor.getExplorerHealth(), ...explorerNativeSnapshot(), destinationQueue: queueCache.value };
		return JSON.stringify({ stats, health, configuredTotal: configuredCache.value });
	}

	server.on('upgrade', (req, socket, head) => {
		const url = req.url?.split('?')[0];
		if (url !== '/v1/pipeline/stats/ws') return;

		if (!authenticate(req)) {
			socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n');
			socket.destroy();
			return;
		}

		wss.handleUpgrade(req, socket, head, (ws) => {
			wss.emit('connection', ws, req);
		});
	});

	wss.on('connection', (ws) => {
		try { ws.send(buildPayload()); } catch { /* best-effort initial push */ }

		ws.on('message', (raw) => {
			try {
				const msg = JSON.parse(raw.toString());
				if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
			} catch { /* ignore */ }
		});
	});

	setInterval(async () => {
		if (wss.clients.size === 0) return;
		if (Date.now() - queueCache.at >= 5000) {
			try { queueCache = { at: Date.now(), value: await MessageBufferModel.getExplorerDestinationQueue() }; } catch { queueCache = { at: Date.now(), value: queueCache.value }; }
		}
		if (Date.now() - configuredCache.at >= 60_000) {
			try { configuredCache = { at: Date.now(), value: getConfiguredPointsTotal() }; } catch { configuredCache = { at: Date.now(), value: configuredCache.value }; }
		}
		const payload = buildPayload();
		if (payload === lastPayload) return;
		lastPayload = payload;
		for (const client of wss.clients) {
			if (client.readyState === WebSocket.OPEN) {
				try { client.send(payload); } catch { /* ignore dead sockets */ }
			}
		}
	}, 1000);
}
