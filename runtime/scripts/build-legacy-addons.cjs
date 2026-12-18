// Structural migration helper. Builds the SAME five legacy addon packages.
// Default: stage in their new runtime directories.
// Optional: --legacy-layout stages binaries into the original modules/ paths
// expected by the existing TypeScript loaders. This intentionally overwrites
// previous addon binaries there; keep a backup before opting in.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const allowed = new Set(['--debug', '--legacy-layout']);
if (args.some(arg => !allowed.has(arg))) {
  throw new Error('Usage: node scripts/build-legacy-addons.cjs [--debug] [--legacy-layout]');
}
const debug = args.includes('--debug');
const legacy = args.includes('--legacy-layout');
const profile = debug ? 'debug' : 'release';
const platform = process.platform;
if (!['win32', 'linux', 'darwin'].includes(platform)) {
  throw new Error('Unsupported platform: ' + platform);
}
const packages = [
  ['ipc', 'crates/ingestion/ipc', 'modules/ipc', 'ipc'],
  ['opcua-subscriber', 'crates/adapters/opcua', 'modules/adapters/opcua', 'opcua'],
  ['publish', 'crates/node-bridge/legacy-publish', 'modules/publish', 'publish'],
  ['mqtt-publish', 'crates/publishing/destinations/mqtt', 'modules/publish/mqtt', 'mqtt-publish'],
  ['anomaly', 'crates/processing/anomaly', 'modules/anomaly', 'anomaly'],
];
const cargoArgs = ['build', '--locked', ...(!debug ? ['--release'] : []),
  ...packages.flatMap(([name]) => ['-p', name])];
const cargo = spawnSync('cargo', cargoArgs, {cwd: root, stdio: 'inherit', env: {...process.env, CARGO_TARGET_DIR: path.join(root, 'target')}});
if (cargo.error) throw cargo.error;
if (cargo.status !== 0) process.exit(cargo.status || 1);
function libraryName(packageName) {
  const name = packageName.replace(/-/g, '_');
  return platform === 'win32' ? name + '.dll' :
    'lib' + name + (platform === 'darwin' ? '.dylib' : '.so');
}
const copies = packages.map(([pkg, newDir, oldDir, addon]) => {
  const from = path.join(root, 'target', profile, libraryName(pkg));
  const dir = legacy ? path.join(root, '..', oldDir) : path.join(root, newDir);
  const to = path.join(dir, addon + '.node');
  if (!fs.existsSync(from)) throw new Error('Missing build output: ' + from);
  return {from, dir, to};
});
for (const {from, dir, to} of copies) {
  fs.mkdirSync(dir, {recursive: true});
  fs.copyFileSync(from, to);
  console.log('Staged', to);
}
