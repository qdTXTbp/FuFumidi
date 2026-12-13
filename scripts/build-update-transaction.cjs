'use strict';

// Use the same unpacked Electron build as the Windows installer.
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const Transaction = require('../main/update-transaction');
const { signManifest, verifyManifest } = require('../main/update_sign');

async function main() {
  const [root, output, version, ...bases] = process.argv.slice(2);
  if (!root || !output || !version) throw new Error('Expected: unpacked-dir output-dir version [base-version=base-dir]');
  const files = Transaction.findFiles(root).sort();
  Transaction.validateFiles(files);
  fs.mkdirSync(output, { recursive: true });
  const keyPath = process.env.FUFUMIDI_UPDATE_KEY;
  const privateKeyPem = keyPath && fs.readFileSync(keyPath, 'utf8');
  async function writePackage(name, manifestName, selected, index) {
    const zip = new AdmZip();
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
  for (const base of bases) {
    const split = base.indexOf('=');
    const baseVersion = base.slice(0, split);
    const baseRoot = base.slice(split + 1);
    if (split < 0 || !require('semver').valid(baseVersion) || !fs.statSync(baseRoot).isDirectory()) {
      throw new Error('Invalid differential base: ' + base);
    }
    Transaction.validateFiles(Transaction.findFiles(baseRoot));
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
