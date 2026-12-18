/**
 * IPC Server N-API Integration Smoke Test
 *
 * Validates the NativeIpcServer N-API wrapper delegates correctly to the
 * extracted Rust library ServerHandle. Tests memory mode, disk mode, stats,
 * lifecycle, and BatchSender pointer API.
 */
'use strict';

const net = require('net');
const path = require('path');
const fs = require('fs');
const os = require('os');

const { NativeIpcServer, NativeIpcConsumer } = require('./ipc.node');

let passed = 0;
let total = 0;

function ok(cond, label) {
  total++;
  if (cond) {
    passed++;
    console.log(`  ok: ${label}`);
  } else {
    console.log(`  FAIL: ${label}`);
  }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function testMemoryMode() {
  console.log('\n--- Test: memory mode send/receive ---');
  const port = await freePort();
  const addr = `127.0.0.1:${port}`;

  const server = new NativeIpcServer(addr, '\n', 'mem-test');
  ok(!server.isRunning(), 'not running before start');
  ok(server.getClientCount() === 0, 'no clients before start');

  server.start();
  ok(server.isRunning(), 'running after start');

  await sleep(100);

  // Connect a raw TCP client
  const client = net.createConnection(port, '127.0.0.1');
  await new Promise(resolve => client.on('connect', resolve));
  await sleep(200);

  ok(server.getClientCount() >= 1, 'client connected');

  // Read ACK
  const ack = await new Promise(resolve => {
    client.once('data', resolve);
    // Fallback if already received
    setTimeout(() => resolve(Buffer.alloc(0)), 500);
  });

  // Send a JSON frame
  const sent = server.send('{"test":"memory"}');
  ok(sent === true, 'send returned true');

  await sleep(300);

  // Read data from client
  let received = '';
  client.on('data', chunk => { received += chunk.toString(); });
  await sleep(300);

  // Server may have already delivered while we set up listener
  ok(received.includes('test') || ack.toString().includes('ok'), 'client received data or ACK');

  // Stats
  const stats = server.getStats();
  ok(stats.includes('queued='), 'getStats has queued');
  ok(stats.includes('msgs='), 'getStats has msgs');
  ok(stats.includes('disk_bytes='), 'getStats has disk_bytes');

  const qb = server.getQueuedBytes();
  ok(typeof qb === 'number', 'getQueuedBytes returns number');

  const evStats = server.getEvictionStats();
  ok(evStats.includes('evicted_batches='), 'eviction stats format');

  client.destroy();
  server.stop();
  ok(!server.isRunning(), 'not running after stop');
}

async function testDiskMode() {
  console.log('\n--- Test: disk mode lifecycle ---');
  const port = await freePort();
  const addr = `127.0.0.1:${port}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-napi-test-'));
  const dbPath = path.join(tmpDir, 'agent.sqlite');

  const server = new NativeIpcServer(addr, '\n', 'disk-test', dbPath);
  server.start();
  ok(server.isRunning(), 'disk mode running');

  // Send some data (goes to SQLite spool)
  const sent = server.send('{"test":"disk"}');
  ok(sent === true, 'disk send accepted');

  await sleep(200);

  // Verify ipc-buffer.sqlite was created
  const bufferPath = path.join(tmpDir, 'ipc-buffer.sqlite');
  ok(fs.existsSync(bufferPath), 'ipc-buffer.sqlite created');

  server.stop();
  ok(!server.isRunning(), 'disk mode stopped');

  // Cleanup
  try { fs.rmSync(tmpDir, { recursive: true }); } catch {}
}

async function testStartStopCycle() {
  console.log('\n--- Test: start/stop cycles ---');
  for (let i = 0; i < 3; i++) {
    const port = await freePort();
    const server = new NativeIpcServer(`127.0.0.1:${port}`, '\n', `cycle-${i}`);
    server.start();
    ok(server.isRunning(), `cycle ${i} running`);
    await sleep(50);
    server.stop();
    ok(!server.isRunning(), `cycle ${i} stopped`);
  }
}

async function testBatchSenderPtr() {
  console.log('\n--- Test: BatchSender pointer API ---');
  const port = await freePort();
  const server = new NativeIpcServer(`127.0.0.1:${port}`, '\n', 'ptr-test');
  server.start();

  const ptr = server.createBatchSenderPtr();
  ok(typeof ptr === 'number', 'createBatchSenderPtr returns number');
  ok(ptr !== 0, 'pointer is non-zero');

  // Release is safe
  server.releaseBatchSenderPtr(ptr);
  ok(true, 'releaseBatchSenderPtr succeeded');

  // Release zero is safe
  server.releaseBatchSenderPtr(0);
  ok(true, 'releaseBatchSenderPtr(0) is safe');

  server.stop();
}

async function testServerConsumerIntegration() {
  console.log('\n--- Test: server → consumer round trip ---');
  const port = await freePort();
  const addr = `127.0.0.1:${port}`;

  const server = new NativeIpcServer(addr, '\n', 'integ-test');
  server.start();
  await sleep(100);

  const batches = [];
  const states = [];

  const consumer = new NativeIpcConsumer();

  consumer.start(
    {
      endpointName: 'integ-consumer',
      socketAddr: addr,
      delimiter: '\n',
      protocol: 'test',
      bufferTimeMs: 100,
      bufferSize: 1,
      maxMessagesPerFlush: 100,
      maxBatchBytes: 4 * 1024 * 1024,
      maxBacklog: 1000,
    },
    (data, count, bytes) => { batches.push({ data, count, bytes }); },
    () => {},
    (state) => { states.push(state); },
  );

  // Wait for connection
  await sleep(500);

  // Send a frame through the server
  server.send('{"from":"server","value":42}');
  await sleep(500);

  consumer.stop();
  server.stop();

  ok(states.includes('connecting'), 'consumer saw connecting');
  ok(states.includes('connected'), 'consumer saw connected');
  ok(batches.length > 0, 'consumer received batch');

  if (batches.length > 0) {
    const payload = batches[0].data.toString();
    ok(payload.includes('"from"'), 'batch contains sent data');
    ok(batches[0].count >= 1, 'batch count >= 1');
    ok(batches[0].bytes > 0, 'batch bytes > 0');
  } else {
    ok(false, 'batch contains sent data (no batches)');
    ok(false, 'batch count (no batches)');
    ok(false, 'batch bytes (no batches)');
  }
}

(async () => {
  console.log('IPC Server N-API Integration Smoke Test');
  console.log('=======================================');

  await testMemoryMode();
  await testDiskMode();
  await testStartStopCycle();
  await testBatchSenderPtr();
  await testServerConsumerIntegration();

  console.log(`\n${total} checks, ${passed === total ? 'ALL PASSED' : `${total - passed} FAILED`}\n`);
  process.exit(passed === total ? 0 : 1);
})().catch(e => {
  console.error(e);
  process.exit(1);
});
