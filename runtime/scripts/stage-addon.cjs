// Run after cargo build -p iotistica-runtime-node-bridge [--release].
const fs = require('node:fs');
const path = require('node:path');

const names = {
  linux: 'libiotistica_runtime_node_bridge.so',
  darwin: 'libiotistica_runtime_node_bridge.dylib',
  win32: 'iotistica_runtime_node_bridge.dll',
};
const name = names[process.platform];
if (!name) throw new Error('Unsupported addon platform: ' + process.platform);
const root = path.resolve(__dirname, '..');
const profile = process.argv.includes('--release') ? 'release' : 'debug';
const source = path.join(root, 'target', profile, name);
const dest = path.join(root, 'crates', 'node-bridge', 'runtime.node');
fs.copyFileSync(source, dest);
console.log('Staged native addon:', dest);
