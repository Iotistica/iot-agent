'use strict';
/**
 * Node.js integration smoke test for the N-API IPC consumer wrapper.
 *
 * Starts an in-process TCP server that speaks the IPC handshake protocol,
 * sends data and control frames, then verifies the NativeIpcConsumer callbacks
 * receive the correct Buffer contents, counts, byte totals, state transitions,
 * and graceful shutdown behavior.
 *
 * Usage: node test-napi-consumer.cjs
 * Exit code 0 = all checks pass, non-zero = failure.
 */

const net = require('net');
const path = require('path');

const addon = require(path.join(__dirname, 'ipc.node'));
const { NativeIpcConsumer } = addon;

const TIMEOUT_MS = 10_000;
let exitCode = 0;
let checkCount = 0;

function check(label, condition, detail) {
    checkCount++;
    if (!condition) {
        console.error(`FAIL: ${label}${detail ? ' — ' + detail : ''}`);
        exitCode = 1;
    } else {
        console.log(`  ok: ${label}`);
    }
}

// ── Mock IPC server ────────────────────────────────────────────────────────

function createMockServer(dataFrames, controlFrames) {
    return new Promise((resolve) => {
        const server = net.createServer((socket) => {
            let subBuf = '';
            socket.on('data', (chunk) => {
                subBuf += chunk.toString();
                if (subBuf.includes('\n')) {
                    // Send ACK
                    socket.write('{"ok":true}\n');

                    // Send data frames
                    for (const frame of dataFrames) {
                        socket.write(frame + '\n');
                    }

                    // Send control frames
                    for (const frame of controlFrames) {
                        socket.write(frame + '\n');
                    }

                    // Close after a small delay (simulates server lifecycle)
                    setTimeout(() => {
                        socket.end();
                    }, 300);
                }
            });
        });

        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            resolve({ server, port });
        });
    });
}

// ── Test 1: onBatch Buffer contents, count, bytes ──────────────────────────

async function testBatchDelivery() {
    console.log('\n--- Test: onBatch delivery ---');

    const dataFrames = [
        '{"id":1,"value":42.5}',
        '{"id":2,"value":99.1}',
        '{"id":3,"value":0.0}',
    ];

    const { server, port } = await createMockServer(dataFrames, []);

    const consumer = new NativeIpcConsumer();
    check('initial state is disconnected', consumer.state === 'disconnected', consumer.state);
    check('initial shedReadings is 0', consumer.shedReadings === 0);

    const batches = [];
    const stateChanges = [];

    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            check('timed out waiting for batches', false, `got ${batches.length} batches`);
            finish();
        }, TIMEOUT_MS);

        function finish() {
            clearTimeout(timer);
            consumer.stop();
            server.close();

            let totalMessages = 0;
            let totalBytes = 0;

            for (const b of batches) {
                totalMessages += b.count;
                totalBytes += b.bytes;

                check('batch data is a Buffer', Buffer.isBuffer(b.data));

                // Parse and validate the JSON array
                const parsed = JSON.parse(b.data.toString('utf8'));
                check('batch payload is a JSON array', Array.isArray(parsed));
            }

            check('total messages = 3', totalMessages === 3, `got ${totalMessages}`);
            check('total bytes > 0', totalBytes > 0, `got ${totalBytes}`);

            // Verify raw byte count matches the sum of individual frame sizes
            const expectedRawBytes = dataFrames.reduce((s, f) => s + Buffer.byteLength(f), 0);
            check(
                'byte count matches raw frame sizes',
                totalBytes === expectedRawBytes,
                `expected ${expectedRawBytes}, got ${totalBytes}`
            );

            // State transitions should include connected
            check('saw connecting state', stateChanges.includes('connecting'));
            check('saw connected state', stateChanges.includes('connected'));

            check('state getter works after stop', typeof consumer.state === 'string');

            resolve();
        }

        consumer.start(
            {
                endpointName: 'test-batch',
                socketAddr: `127.0.0.1:${port}`,
                delimiter: '\n',
                protocol: 'opcua',
                bufferTimeMs: 0,
                bufferSize: 0,
                maxMessagesPerFlush: 100,
                maxBatchBytes: 0,
                maxBacklog: 0,
            },
            // onBatch
            (data, count, bytes) => {
                batches.push({ data, count, bytes });
                if (batches.reduce((s, b) => s + b.count, 0) >= 3) {
                    setTimeout(finish, 100);
                }
            },
            // onControl
            (_controlJson) => {},
            // onStateChange
            (state) => {
                stateChanges.push(state);
            }
        );
    });
}

// ── Test 2: onControl routing ──────────────────────────────────────────────

async function testControlRouting() {
    console.log('\n--- Test: onControl routing ---');

    const dataFrames = ['{"data":1}'];
    const controlFrames = ['{"__control":true,"cmd":"flush"}'];

    const { server, port } = await createMockServer(dataFrames, controlFrames);

    const consumer = new NativeIpcConsumer();
    const receivedBatches = [];
    const receivedControls = [];

    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            check('timed out waiting for data', false);
            finish();
        }, TIMEOUT_MS);

        function finish() {
            clearTimeout(timer);
            consumer.stop();
            server.close();

            const totalDataMessages = receivedBatches.reduce((s, b) => s + b.count, 0);
            check('data messages = 1', totalDataMessages === 1, `got ${totalDataMessages}`);

            check('received 1 control frame', receivedControls.length === 1, `got ${receivedControls.length}`);

            if (receivedControls.length > 0) {
                const ctrlStr = receivedControls[0].toString('utf8');
                check('control frame contains __control', ctrlStr.includes('__control'));
                check('control frame contains cmd', ctrlStr.includes('flush'));
            }

            resolve();
        }

        // Allow time for all frames to be received and processed
        let batchReceived = false;
        let controlReceived = false;

        function checkDone() {
            if (batchReceived && controlReceived) {
                setTimeout(finish, 100);
            }
        }

        consumer.start(
            {
                endpointName: 'test-control',
                socketAddr: `127.0.0.1:${port}`,
                delimiter: '\n',
                protocol: 'test',
                bufferTimeMs: 0,
                bufferSize: 0,
                maxMessagesPerFlush: 100,
                maxBatchBytes: 0,
                maxBacklog: 0,
            },
            (data, count, bytes) => {
                receivedBatches.push({ data, count, bytes });
                batchReceived = true;
                checkDone();
            },
            (controlJson) => {
                receivedControls.push(controlJson);
                controlReceived = true;
                checkDone();
            },
            (_state) => {}
        );
    });
}

// ── Test 3: onStateChange lifecycle ────────────────────────────────────────

async function testStateLifecycle() {
    console.log('\n--- Test: onStateChange lifecycle ---');

    const { server, port } = await createMockServer(['{"ok":1}'], []);

    const consumer = new NativeIpcConsumer();
    const states = [];

    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            finish();
        }, 3000);

        function finish() {
            clearTimeout(timer);
            consumer.stop();
            server.close();

            check('state transitions non-empty', states.length > 0, `got ${states.length}`);

            if (states.length > 0) {
                check('first state is "connecting"', states[0] === 'connecting', states[0]);
            }

            check('saw "connected"', states.includes('connected'));

            // After server closes, should see disconnected
            check(
                'saw "disconnected" at end',
                states.includes('disconnected'),
                states.join(' → ')
            );

            // All state strings should be valid
            const validStates = new Set(['connecting', 'connected', 'disconnected', 'reconnecting']);
            const allValid = states.every((s) => validStates.has(s));
            check('all state strings are valid', allValid, states.join(', '));

            resolve();
        }

        consumer.start(
            {
                endpointName: 'test-state',
                socketAddr: `127.0.0.1:${port}`,
                delimiter: '\n',
                protocol: 'test',
                bufferTimeMs: 0,
                bufferSize: 0,
                maxMessagesPerFlush: 100,
                maxBatchBytes: 0,
                maxBacklog: 0,
            },
            (_data, _count, _bytes) => {},
            (_controlJson) => {},
            (state) => {
                states.push(state);
            }
        );
    });
}

// ── Test 4: stop() behavior ────────────────────────────────────────────────

async function testStopBehavior() {
    console.log('\n--- Test: stop() behavior ---');

    const dataFrames = ['{"stop":1}', '{"stop":2}'];
    const { server, port } = await createMockServer(dataFrames, []);

    const consumer = new NativeIpcConsumer();
    let batchCount = 0;

    return new Promise((resolve) => {
        consumer.start(
            {
                endpointName: 'test-stop',
                socketAddr: `127.0.0.1:${port}`,
                delimiter: '\n',
                protocol: 'test',
                bufferTimeMs: 0,
                bufferSize: 0,
                maxMessagesPerFlush: 100,
                maxBatchBytes: 0,
                maxBacklog: 0,
            },
            (_data, count, _bytes) => {
                batchCount += count;
            },
            (_controlJson) => {},
            (_state) => {}
        );

        // Wait for data, then stop
        setTimeout(() => {
            consumer.stop();

            check('stop() completes synchronously', true);
            check('state after stop', typeof consumer.state === 'string');
            check('shedReadings after stop', typeof consumer.shedReadings === 'number');

            // Double stop should not throw
            try {
                consumer.stop();
                check('double stop does not throw', true);
            } catch (e) {
                check('double stop does not throw', false, String(e));
            }

            server.close();
            resolve();
        }, 1500);
    });
}

// ── Test 5: double start rejected ──────────────────────────────────────────

async function testDoubleStartRejected() {
    console.log('\n--- Test: double start rejected ---');

    const { server, port } = await createMockServer(['{"x":1}'], []);

    const consumer = new NativeIpcConsumer();

    const noop = () => {};
    consumer.start(
        {
            endpointName: 'test-double',
            socketAddr: `127.0.0.1:${port}`,
            delimiter: '\n',
            protocol: 'test',
            bufferTimeMs: 0,
            bufferSize: 0,
            maxMessagesPerFlush: 100,
            maxBatchBytes: 0,
            maxBacklog: 0,
        },
        noop, noop, noop
    );

    try {
        consumer.start(
            {
                endpointName: 'test-double-2',
                socketAddr: `127.0.0.1:${port}`,
                delimiter: '\n',
                protocol: 'test',
                bufferTimeMs: 0,
                bufferSize: 0,
                maxMessagesPerFlush: 100,
                maxBatchBytes: 0,
                maxBacklog: 0,
            },
            noop, noop, noop
        );
        check('double start throws', false, 'did not throw');
    } catch (e) {
        check('double start throws', true);
        check('error mentions "already started"', String(e).includes('already started'), String(e));
    }

    consumer.stop();
    server.close();
}

// ── Run all ────────────────────────────────────────────────────────────────

async function main() {
    console.log('IPC Consumer N-API Integration Smoke Test');
    console.log('=========================================');

    try {
        await testBatchDelivery();
        await testControlRouting();
        await testStateLifecycle();
        await testStopBehavior();
        await testDoubleStartRejected();
    } catch (e) {
        console.error('Unexpected error:', e);
        exitCode = 1;
    }

    console.log(`\n${checkCount} checks, ${exitCode === 0 ? 'ALL PASSED' : 'SOME FAILED'}`);
    process.exit(exitCode);
}

main();
