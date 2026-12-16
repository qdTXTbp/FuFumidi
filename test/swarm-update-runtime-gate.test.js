'use strict';

// Swarm coverage for validation checklist line 29: runtime compatibility gate
// (missing manifest, API/ABI mismatch, missing Python DLL) and its wiring into
// verifyStartup. Real full-installer/Python upgrade still requires a VM run.
// Run with: env -u ELECTRON_RUN_AS_NODE node --test test/swarm-update-runtime-gate.test.js

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Transaction = require('../main/update-transaction.js');
const { createDbService } = require('../main/db.js');

const MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, '../runtime-requirements.json'), 'utf8'));

function runtimeFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-swarm-runtime-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const appDir = path.join(root, 'app');
  const py = path.join(root, 'resources', 'python');
  const dataRoot = path.join(root, 'FuFumidiData');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(py, { recursive: true });
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(path.join(appDir, 'runtime-requirements.json'), JSON.stringify(MANIFEST));
  fs.writeFileSync(path.join(py, 'python.exe'), 'stub python');
  fs.writeFileSync(path.join(py, 'python312.dll'), 'stub dll');
  return { root, appDir, py, dataRoot };
}

test('L29 runtime gate accepts the shipped cp312 manifest and rejects bad manifests', (t) => {
  const f = runtimeFixture(t);
  assert.equal(Transaction.checkRuntimeRequirements(f.root, f.appDir).python.abi, 'cp312');

  fs.rmSync(path.join(f.appDir, 'runtime-requirements.json'));
  assert.throws(() => Transaction.checkRuntimeRequirements(f.root, f.appDir), /Missing runtime requirements manifest/);

  fs.writeFileSync(path.join(f.appDir, 'runtime-requirements.json'), '{bad json');
  assert.throws(() => Transaction.checkRuntimeRequirements(f.root, f.appDir), /Missing runtime requirements manifest/);

  fs.writeFileSync(path.join(f.appDir, 'runtime-requirements.json'), JSON.stringify({ runtimeApi: 2, python: MANIFEST.python }));
  assert.throws(() => Transaction.checkRuntimeRequirements(f.root, f.appDir), /Unsupported runtime requirements manifest/);

  fs.writeFileSync(path.join(f.appDir, 'runtime-requirements.json'), JSON.stringify({ runtimeApi: 1, python: { version: '3.12', abi: 'cp311', dll: 'python312.dll' } }));
  assert.throws(() => Transaction.checkRuntimeRequirements(f.root, f.appDir), /Invalid Python runtime requirement/);

  fs.writeFileSync(path.join(f.appDir, 'runtime-requirements.json'), JSON.stringify({ runtimeApi: 1, python: { version: '3.12', abi: 'cp312', dll: 'not-a-python.dll' } }));
  assert.throws(() => Transaction.checkRuntimeRequirements(f.root, f.appDir), /Invalid Python runtime requirement/);

  fs.writeFileSync(path.join(f.appDir, 'runtime-requirements.json'), JSON.stringify({ runtimeApi: 1, python: { version: '3.12', abi: 'cp312', dll: 'python314.dll' } }));
  assert.throws(() => Transaction.checkRuntimeRequirements(f.root, f.appDir), /Invalid Python runtime requirement/, 'ABI and DLL name must agree');

  fs.writeFileSync(path.join(f.appDir, 'runtime-requirements.json'), JSON.stringify({ runtimeApi: 1, python: { version: '3.12', abi: 'cp312' } }));
  assert.throws(() => Transaction.checkRuntimeRequirements(f.root, f.appDir), /Invalid Python runtime requirement/, 'DLL is mandatory');

  fs.writeFileSync(path.join(f.appDir, 'runtime-requirements.json'), JSON.stringify({ runtimeApi: 1, python: { version: '3.12', abi: 'cp312', dll: 'python312.dll' } }));
  assert.equal(Transaction.checkRuntimeRequirements(f.root, f.appDir).python.dll, 'python312.dll');
});

test('L29 bundled runtime must contain both python.exe and the declared DLL', (t) => {
  const f = runtimeFixture(t);
  fs.rmSync(path.join(f.py, 'python312.dll'));
  assert.throws(() => Transaction.checkRuntimeRequirements(f.root, f.appDir), /full installer/);
  fs.writeFileSync(path.join(f.py, 'python312.dll'), 'stub dll');
  fs.rmSync(path.join(f.py, 'python.exe'));
  assert.throws(() => Transaction.checkRuntimeRequirements(f.root, f.appDir), /full installer/);

  fs.writeFileSync(path.join(f.py, 'python.exe'), 'stub python');
  fs.writeFileSync(path.join(f.appDir, 'runtime-requirements.json'), JSON.stringify({ runtimeApi: 1, python: { version: '3.13', abi: 'cp313', dll: 'python313.dll' } }));
  // The gate is a presence/ABI-name check: declaring 3.13 and shipping a
  // python313.dll satisfies it, but an old 3.12-only runtime does not.
  assert.throws(() => Transaction.checkRuntimeRequirements(f.root, f.appDir), /full installer/);
  fs.writeFileSync(path.join(f.py, 'python313.dll'), 'stub dll 313');
  assert.equal(Transaction.checkRuntimeRequirements(f.root, f.appDir).python.abi, 'cp313');
});

async function verifyWith(t, f, token = 'swarm-runtime-token') {
  const work = fs.mkdtempSync(path.join(f.root, '.fufumidi-update-'));
  fs.writeFileSync(path.join(work, 'transaction.json'), JSON.stringify({
    token, version: '7.0.0', dataRoot: f.dataRoot, database: null, previousDbMode: 'sqlite',
  }));
  const previousToken = process.env.FUFUMIDI_UPDATE_TOKEN;
  const previousWork = process.env.FUFUMIDI_UPDATE_WORK;
  const realExecPath = process.execPath;
  process.env.FUFUMIDI_UPDATE_TOKEN = token;
  process.env.FUFUMIDI_UPDATE_WORK = work;
  process.execPath = path.join(f.root, 'FuFumidi.exe');
  const db = createDbService({ app: { getPath: () => f.dataRoot }, path, fs });
  const app = { getVersion: () => '7.0.0', getAppPath: () => f.appDir };
  try {
    return await Transaction.verifyStartup({ app, dataRoot: f.dataRoot, db });
  } finally {
    await db.close().catch(() => {});
    if (previousToken === undefined) delete process.env.FUFUMIDI_UPDATE_TOKEN; else process.env.FUFUMIDI_UPDATE_TOKEN = previousToken;
    if (previousWork === undefined) delete process.env.FUFUMIDI_UPDATE_WORK; else process.env.FUFUMIDI_UPDATE_WORK = previousWork;
    process.execPath = realExecPath;
  }
}

test('L29 verifyStartup accepts matching runtime and rejects a missing manifest before ready', async (t) => {
  const f = runtimeFixture(t);
  const ok = await verifyWith(t, f);
  assert.equal(ok.token, 'swarm-runtime-token');

  fs.rmSync(path.join(f.appDir, 'runtime-requirements.json'));
  await assert.rejects(verifyWith(t, f), /Missing runtime requirements manifest/);
});

test('L29 verifyStartup rejects a 3.13/cp313 manifest when only the 3.12 runtime files exist', async (t) => {
  const f = runtimeFixture(t);
  fs.writeFileSync(path.join(f.appDir, 'runtime-requirements.json'), JSON.stringify({
    runtimeApi: 1, python: { version: '3.13', abi: 'cp313', dll: 'python313.dll' },
  }));
  await assert.rejects(verifyWith(t, f), /full installer/);
});

test('L29 verifyStartup rejects a runtime missing python312.dll (rollback-triggering startup failure)', async (t) => {
  const f = runtimeFixture(t);
  fs.rmSync(path.join(f.py, 'python312.dll'));
  await assert.rejects(verifyWith(t, f), /full installer/);
});

// KNOWN LIMITATION (pinned so it cannot be mistaken for a runtime version probe):
// the gate validates manifest shape, ABI/DLL name agreement and file presence.
// It never runs python.exe, so an executable that does not actually match the
// declared 3.13/cp313 still passes once python313.dll exists. A real upgrade
// remains a VM/full-installer acceptance item; this test only records the boundary.
test('L29 gate checks file presence and ABI names, not the executed python.exe version', (t) => {
  const f = runtimeFixture(t);
  fs.writeFileSync(path.join(f.py, 'python.exe'), 'stub; not a real Python 3.13 binary');
  fs.writeFileSync(path.join(f.py, 'python313.dll'), 'stub dll 313');
  fs.writeFileSync(path.join(f.appDir, 'runtime-requirements.json'), JSON.stringify({
    runtimeApi: 1, python: { version: '3.13', abi: 'cp313', dll: 'python313.dll' },
  }));
  assert.equal(Transaction.checkRuntimeRequirements(f.root, f.appDir).python.abi, 'cp313');

  // `version` is not cross-checked against `abi`/`dll`; the manifest still only
  // rejects when the declared DLL/ABI pair is malformed or the file is absent.
  fs.writeFileSync(path.join(f.appDir, 'runtime-requirements.json'), JSON.stringify({
    runtimeApi: 1, python: { version: '3.12', abi: 'cp313', dll: 'python313.dll' },
  }));
  assert.equal(Transaction.checkRuntimeRequirements(f.root, f.appDir).python.version, '3.12');
});
