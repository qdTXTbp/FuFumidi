'use strict';

// Use the same unpacked Electron build as the Windows installer.
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const asar = require('@electron/asar');
const Transaction = require('../main/update-transaction');
const { signManifest, verifyManifest } = require('../main/update_sign');

// Fail at build time when the transaction startup gate would later roll back a
// perfectly valid package because its requirements or bundled Python were omitted.
function checkVersion(archive,version) {
  const pkg = JSON.parse(asar.extractFile(archive,'package.json').toString('utf8'));
  if (!require('semver').valid(version) || pkg.version !== version) {
    throw Error('Update version does not match app.asar: '+version+' / '+pkg.version);
  }
  return pkg;
}

function assertRuntimeRequirements(root,version) {
  const req = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'runtime-requirements.json'), 'utf8'));
  if (!req || req.runtimeApi !== 1) throw new Error('Unsupported runtime-requirements.json');
  const archive = path.join(root, 'resources', 'app.asar');
  if (!fs.existsSync(archive)) throw new Error('Missing app.asar in update source');
  const entries = asar.listPackage(archive).map((name) => name.replace(/\\/g, '/').replace(/^\/+/, ''));
  if (!entries.includes('runtime-requirements.json')) throw new Error('app.asar is missing runtime-requirements.json');
  const pkg = checkVersion(archive,version);
  const bundled = JSON.parse(asar.extractFile(archive,'runtime-requirements.json').toString('utf8'));
  if (!require('node:util').isDeepStrictEqual(bundled,req)) {
    throw Error('Bundled runtime-requirements.json differs from the current build');
  }
  if (pkg.name === 'fufumidi') {
    require('./check-asar-version.js').verifyVersion(archive,version);
    require('./check-rvc-bundle.cjs').checkRvcBundle(archive+'.unpacked/engine');
    require('./check-windows-artwork.cjs').verify(root,path.join(root,'FuFumidi.update.exe'),version);
  }
  if (req.python?.dll) {
    const py = path.join(root, 'resources', 'python');
    if (!fs.existsSync(path.join(py, 'python.exe')) || !fs.existsSync(path.join(py, String(req.python.dll)))) {
      throw new Error('Unpacked Python runtime does not match runtime-requirements.json');
    }
  }
  return pkg;
}

async function main() {
  const [root, output, version, ...bases] = process.argv.slice(2);
  if (!root || !output || !version) throw new Error('Expected: unpacked-dir output-dir version [base-version=base-dir]');
  const pkg = assertRuntimeRequirements(root,version);
  const files = Transaction.findFiles(root).sort();
  Transaction.validateFiles(files);
  // A development-only unsigned full bundle may be built without a baseline.
  if (bases.length || process.env.FUFUMIDI_UPDATE_KEY) {
    require('./release-baselines.cjs').checkSelection(version, bases.map(spec => spec.split('=', 1)[0]));
  }
  // Validate all bases before replacing a previous zip or signature.
  const checkedBases = new Map();
  for (const base of bases) {
    const split = base.indexOf('=');
    const baseVersion = base.slice(0, split);
    const baseRoot = base.slice(split + 1);
    if (split < 0 || !require('semver').valid(baseVersion) || !fs.statSync(baseRoot).isDirectory()) {
      throw new Error('Invalid differential base: ' + base);
    }
    Transaction.validateFiles(Transaction.findFiles(baseRoot));
    if (checkedBases.has(baseVersion) || !require('semver').lt(baseVersion,version)) {
      throw Error('Expected a unique, older differential base: '+baseVersion);
    }
    checkVersion(path.join(baseRoot,'resources','app.asar'),baseVersion);
    checkedBases.set(baseVersion,baseRoot);
  }
  fs.mkdirSync(output, { recursive: true });
  const keyPath = process.env.FUFUMIDI_UPDATE_KEY;
  const privateKeyPem = keyPath && fs.readFileSync(keyPath, 'utf8');
  async function writePackage(name, manifestName, selected, index) {
    const zip = new AdmZip();
    if (pkg.name === 'fufumidi') {
      const bridge = require('./update-offline.cjs').entries(root, version, index?.baseVersion);
      Transaction.validateFiles([...selected, ...bridge.keys()], false);
      for (const [entry, source] of bridge) zip.addLocalFile(source.file, path.posix.dirname(entry));
    }
    for (const file of selected) {
      const folder = path.posix.dirname(file);
      zip.addLocalFile(path.join(root, file), folder === '.' ? '' : folder);
    }
    if (index) zip.addFile(Transaction.DELTA_INDEX, Buffer.from(JSON.stringify(index)));
    const filePath = path.join(output, name);
    zip.writeZip(filePath);
    const manifestPath = path.join(output, manifestName);
    fs.rmSync(manifestPath, { force: true });
    if (!privateKeyPem) return;
    const manifest = await signManifest({ filePath, version, privateKeyPem });
    const verified = await verifyManifest({ filePath, manifest });
    if (!verified.ok) throw new Error('Update signing key does not match the application public key: ' + verified.error);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  }
  await writePackage(Transaction.FILE, Transaction.MANIFEST, files);
  for (const [baseVersion,baseRoot] of checkedBases) {
    const changed = [];
    const unchanged = {};
    for (const file of files) {
      const old = path.join(baseRoot, file);
      const nextHash = Transaction.hashFile(path.join(root, file));
      if (fs.existsSync(old) && Transaction.hashFile(old) === nextHash) unchanged[file] = nextHash;
      else changed.push(file);
    }
    await writePackage('FuFumidi.Update.from-' + baseVersion + '.zip',
      'update-transaction-from-' + baseVersion + '.json', changed, { baseVersion, version, unchanged });
  }
  if (!privateKeyPem) console.log('Update bundles are unsigned. Use the full installer for this build.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
