// Run the swarm regression tests. Without --e2e it runs only tests that do not
// launch a real Electron app, so it is safe inside `npm test`. With --e2e it
// runs exactly the Electron E2E tests (those calling launchApp / e2e/lib).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wantE2e = process.argv.includes('--e2e');
const dirs = ['test', 'frontend/tests'];
const all = [];
for (const dir of dirs) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) continue;
  for (const name of fs.readdirSync(abs)) {
    if (!/^swarm-.*\.test\.[cm]?js$/.test(name)) continue;
    const file = path.join(dir, name).replaceAll('\\', '/');
    const source = fs.readFileSync(path.join(abs, name), 'utf8');
    const isE2e = /launchApp\(|scripts[\\/]e2e[\\/]lib\.mjs/.test(source);
    if (isE2e !== wantE2e) continue;
    all.push(file);
  }
}
all.sort();
if (!all.length) {
  console.error('No swarm Node tests found.');
  process.exit(1);
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
console.log(`[test:swarm${wantE2e ? ':e2e' : ''}] ${all.length} files`);
// Electron instances share a desktop/GPU and can starve each other when files run
// concurrently; serial E2E keeps the timing assertions stable and failures attributable.
const testArgs = wantE2e ? ['--test', '--test-concurrency=1', ...all] : ['--test', ...all];
const r = spawnSync(process.execPath, testArgs, { cwd: root, stdio: 'inherit', env });
process.exit(r.status ?? 1);
