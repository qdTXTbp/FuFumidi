'use strict';

// One Windows build must back all three paths: legacy Kachina, full and delta.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const semver = require('semver');
const AdmZip = require('adm-zip');
const asar = require('@electron/asar');
const yaml = require('js-yaml');
const tx = require('../main/update-transaction');
const { verifyManifest } = require('../main/update_sign');

// Some worktrees mount a previous release for read-only delta comparisons.
function checkOutput(root, version) {
  if (semver.valid(version) !== version) throw Error('Invalid release version');
  const rel = path.join(root, 'release');
  for (const sub of ['', 'update', 'win-unpacked', 'publish-' + version,
    'update/staging-' + version, 'update/hashed-' + version]) {
    const stat = fs.lstatSync(path.join(rel, sub), { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) {
      throw Error('Expected local release directory, found linked or non-directory output: release/' + sub);
    }
  }
}

function readJson(file) {
  if (fs.statSync(file).size > 16384) throw Error('Oversized signing manifest');
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

async function signedPair(dir, version, name, manifestName, publicKeyB64) {
  const filePath = path.join(dir, name);
  const manifest = readJson(path.join(dir, manifestName));
  if (manifest.file !== name || manifest.version !== version || !Number.isSafeInteger(manifest.size) || manifest.size < 1) {
    throw Error('Wrong release file, version or size: ' + manifestName);
  }
  const result = await verifyManifest({ filePath, manifest, publicKeyB64 });
  if (!result.ok) throw Error('Update verification failed: ' + name + ' ' + result.error);
  return manifest.sha256;
}

function compareArchive(file, expected, version, base) {
  const zip = new AdmZip(file);
  const entries = zip.getEntries();
  const names = entries.map(e => e.entryName);
  const indices = entries.filter(e => e.entryName === tx.DELTA_INDEX);
  if (indices.length !== (base ? 1 : 0)) throw Error('Unexpected delta index: ' + path.basename(file));
  tx.validateFiles(names.filter(n => n !== tx.DELTA_INDEX), !base);
  const left = new Set(expected.keys());
  function accept(name, digest) {
    if (!left.delete(name) || expected.get(name).digest !== digest) throw Error('Mismatched update entry: ' + name);
  }
  if (base) {
    if (indices[0].header.size > 8 * 1024 * 1024) throw Error('Oversized delta index');
    const idx = JSON.parse(indices[0].getData().toString('utf8'));
    if (idx.baseVersion !== base || idx.version !== version || !idx.unchanged ||
        typeof idx.unchanged !== 'object' || Array.isArray(idx.unchanged)) throw Error('Wrong differential baseline');
    for (const [name, digest] of Object.entries(idx.unchanged)) accept(name, digest);
  }
  for (const entry of entries) {
    const name = entry.entryName;
    if (name === tx.DELTA_INDEX) continue;
    if (!left.has(name) || entry.isDirectory || entry.header.size !== expected.get(name).size) {
      throw Error('Unexpected update entry or size: ' + name);
    }
    accept(name, crypto.createHash('sha256').update(entry.getData()).digest('hex'));
  }
  if (left.size) throw Error('Missing update entries: ' + [...left].slice(0, 3).join(', '));
}

const requiredBaselines = require('./release-baselines.cjs');

function releaseBases(version, raw = '') {
  const bases = new Set(requiredBaselines(version));
  for (const item of raw.split(';').filter(s => s.trim())) {
    const i = item.indexOf('=');
    const base = item.slice(0, i);
    if (i < 1 || semver.valid(base) !== base || !semver.lt(base, version)) throw Error('Invalid update baseline');
    bases.add(base);
  }
  requiredBaselines.checkSelection(version, [...bases]);
  return [...bases];
}

async function transactions(dir, root, version, bases, publicKeyB64) {
  requiredBaselines.checkSelection(version, bases);
  const archive = path.join(root, 'resources', 'app.asar');
  const pkg = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'));
  if (semver.valid(version) !== version || pkg.version !== version) throw Error('Unpacked version mismatch');
  const files = tx.findFiles(root);
  tx.validateFiles(files);
  const expected = new Map(files.map(name => {
    const file = path.join(root, name);
    return [name, { size: fs.statSync(file).size, digest: tx.hashFile(file) }];
  }));
  const rows = [];
  for (const base of ['', ...bases]) {
    if (base && (semver.valid(base) !== base || !semver.lt(base, version))) throw Error('Invalid update baseline');
    const name = base ? 'FuFumidi.Update.from-' + base + '.zip' : tx.FILE;
    const manifest = base ? 'update-transaction-from-' + base + '.json' : tx.MANIFEST;
    const digest = await signedPair(dir, version, name, manifest, publicKeyB64);
    const supplement = pkg.name === 'fufumidi' ? require('./update-offline.cjs').entries(root, version, base) : [];
    compareArchive(path.join(dir, name), new Map([...expected, ...supplement]), version, base);
    rows.push({ name, digest }, { name: manifest, digest: tx.hashFile(path.join(dir, manifest)) });
  }
  return rows;
}

function installerName(folder, version) {
  if (semver.valid(version) !== version) throw Error('Invalid release version');
  const names = ['FuFumidi Setup ' + version + '.exe', 'FuFumidi-Setup-' + version + '.exe'];
  const present = names.filter(name => fs.existsSync(path.join(folder,name)) || fs.existsSync(path.join(folder,name + '.blockmap')));
  if (present.length !== 1) throw Error(present.length ? 'Ambiguous installer names: retain exactly one setup/blockmap pair' : 'Missing installer');
  for (const file of [present[0], present[0]+'.blockmap']) {
    if (!fs.lstatSync(path.join(folder,file),{throwIfNoEntry:false})?.isFile()) throw Error('Missing installer or blockmap: '+file);
  }
  return present[0];
}

function checkReleaseBases(version, raw = '') {
  const required = new Set(releaseBases(version,raw));
  const seen = new Set();
  for (const spec of raw.split(';').filter(s=>s.trim())) {
    const i = spec.indexOf('='), id = spec.slice(0,i), dir = spec.slice(i+1);
    if (!dir || seen.has(id)) throw Error('Missing or duplicate differential base: '+id);
    const base = path.join(dir,'resources','app.asar');
    if (JSON.parse(asar.extractFile(base,'package.json').toString('utf8')).version !== id)
      throw Error('Differential base version mismatch: '+id);
    tx.validateFiles(tx.findFiles(dir));
    seen.add(id);
    required.delete(id);
  }
  if (required.size) throw Error('Set FUFUMIDI_UPDATE_BASES for release: '+[...required].join(', '));
}

// These checks apply to the files actually shipped, independently of source
// checkout contents. A build without narration must contain no voice files.
const voiceFiles = 'ai analyze appearance arrange batch convert cover edit finale library lyrics mix omr pitch play plugins score singer transcribe update viz welcome'.split(' ').map(id=>id+'.ogg');
function checkClips(names, read) {
  if (names.length !== voiceFiles.length || !voiceFiles.every(file=>names.includes(file))) throw Error('Incomplete guide voice set');
  for (const file of voiceFiles) {
    const bytes = read(file);
    if (bytes.length <= 1024 || bytes.subarray(0,4).toString() !== 'OggS' || !bytes.includes('OpusHead'))
      throw Error('Invalid guide voice recording: '+file);
  }
}
function checkGuideVoice(archive, { withoutVoice = false, confirmed = false, publishing = false } = {}) {
  if (withoutVoice && confirmed) throw Error('Conflicting guide voice options');
  const entries = asar.listPackage(archive).map(n=>n.replace(/\\/g,'/').replace(/^\/+/,''));
  const prefix = 'renderer/dist/guide-voice/';
  const voices = entries.filter(name=>/(?:^|\/)guide-voice\/.+/i.test(name));
  const index = asar.extractFile(archive,path.normalize('renderer/dist/index.html')).toString('utf8');
  const silent = index.includes('<meta name="fufumidi-guide" content="text-only">');
  if (silent) {
    if (voices.length || confirmed) throw Error('Unexpected guide voice in text-only build');
    return;
  }
  if (withoutVoice) throw Error('Rebuild the renderer without guide voice before publishing');
  if (publishing && !confirmed) throw Error('Confirm guide voice distribution rights or rebuild without guide voice');
  checkClips(voices.map(n=>n.startsWith(prefix) ? n.slice(prefix.length) : n),
    file=>asar.extractFile(archive,path.normalize(prefix+file)));
}

async function checkInstaller(folder, version, setup) {
  const file = path.join(folder, setup);
  const filename = 'FuFumidi-Setup-' + version + '.exe';
  const info = yaml.load(fs.readFileSync(path.join(folder, 'latest.yml'), 'utf8'));
  const spec = info?.files?.find(row => row.url === filename);
  if (info?.version !== version || info.path !== filename || !spec ||
      !info.sha512 || spec.sha512 !== info.sha512 || spec.size !== fs.statSync(file).size) {
    throw Error('Installer does not match latest.yml');
  }
  // A stale blockmap can have the correct filename and even the same total length.
  // Validate the v2 NSIS offsets and each BLAKE2b-144 checksum in the SHA-512 pass.
  const { blake2b } = await import('@noble/hashes/blake2.js');
  const map = JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync(file + '.blockmap'),
    { maxOutputLength: 32 * 1024 * 1024 }).toString('utf8'));
  const part = map.files?.[0];
  if (map.version !== '2' || map.files?.length !== 1 || part?.name !== 'file' || part.offset !== 0 ||
      !Array.isArray(part.sizes) || !Array.isArray(part.checksums) || part.sizes.length !== part.checksums.length ||
      !part.sizes.every(n => Number.isSafeInteger(n) && n > 0 && n <= 1024 * 1024) ||
      part.sizes.reduce((sum, n) => sum + n, 0) !== spec.size) throw Error('Invalid installer blockmap');
  const sha = crypto.createHash('sha512');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    for (let i = 0; i < part.sizes.length; i++) {
      const size = part.sizes[i];
      const block = buffer.subarray(0, size);
      if (fs.readSync(fd, block, 0, size, null) !== size ||
          Buffer.from(blake2b(block, { dkLen: 18 })).toString('base64') !== part.checksums[i]) {
        throw Error('Installer blockmap checksum mismatch at chunk ' + i);
      }
      sha.update(block);
    }
  } finally { fs.closeSync(fd); }
  if (sha.digest('base64') !== info.sha512) throw Error('Installer does not match latest.yml');
}

// A pruned build can still contain pip-*.dist-info and the ensurepip wheel.
// Test the actual packaged CLI, without allowing a user installation to mask it.
function checkPackagedPip(root) {
  const dir = path.resolve(root, 'resources', 'python');
  const python = path.join(dir, 'python.exe');
  for (const name of ['python.exe', 'Lib/site-packages/pip/__init__.py', 'Lib/site-packages/pip/__main__.py']) {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size || path.relative(file, fs.realpathSync.native(file))) {
      throw Error('Missing or linked packaged pip runtime file: ' + name);
    }
  }
  const args = ['-I', '-B', '-m', 'pip', '--isolated', '--disable-pip-version-check', '--no-cache-dir'];
  const options = { cwd: dir, windowsHide: true, timeout: 60000, encoding: 'utf8',
    env: { ...process.env, PIP_CONFIG_FILE: require('node:os').devNull } };
  const version = execFileSync(python, [...args, '--version'], options).trim();
  if (!/^pip \d/.test(version)) throw Error('Invalid packaged pip version');
  // Exercise the installer and require working distribution metadata without
  // contacting an index or modifying the packaged runtime.
  execFileSync(python, [...args, 'install', '--dry-run', '--no-index', '--no-deps', '--no-input', 'pip'], options);
  return version;
}

// A reusable portable ZIP may come from an earlier build with the same version.
// Stream one entry at a time, including Python and resources outside the OTA set.
async function checkPortable(root, file) {
  const left = new Map();
  function visit(dir, prefix = '') {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name;
      const item = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(item, name + '/');
      else if (entry.isFile()) left.set(name, item);
      else throw Error('Unexpected linked or special file: ' + name);
    }
  }
  visit(root);
  const yauzl = require('yauzl');
  const { promisify } = require('node:util');
  // yauzl 2 uses fd-slicer in open(). Its stored-entry stream marks itself
  // destroyed before EOF, so async iteration on Node 24 may never settle.
  // Use native positional reads for both the central directory and data.
  const handle = await fs.promises.open(file, 'r');
  let zip;
  try {
    const reader = new yauzl.RandomAccessReader();
    reader.read = (buffer, offset, length, position, callback) =>
      fs.read(handle.fd, buffer, offset, length, position, callback);
    async function* range(start, end) {
      while (start < end) {
        const data = Buffer.allocUnsafe(Math.min(256 * 1024, end - start));
        const {bytesRead} = await handle.read(data, 0, data.length, start);
        if (!bytesRead) throw Error('Truncated portable file');
        start += bytesRead;
        yield data.subarray(0, bytesRead);
      }
    }
    // No entry stream owns the shared descriptor, even on cancellation.
    reader.createReadStream = ({ start, end }) =>
      require('node:stream').Readable.from(range(start, end), { objectMode:false });
    zip = await promisify(yauzl.fromRandomAccessReader)(reader, (await handle.stat()).size,
      { lazyEntries:true, autoClose:false });
    await new Promise((resolve, reject) => {
      zip.on('error', reject);
      zip.once('end', resolve);
      zip.on('entry', entry => {
        const name = entry.fileName;
        if (name.endsWith('/')) return zip.readEntry();
        const src = left.get(name);
        const check = async () => {
          if (!src || entry.uncompressedSize !== fs.statSync(src).size) {
            throw Error('Unexpected portable file or size: ' + name);
          }
          left.delete(name);
          const stream = await promisify(zip.openReadStream.bind(zip))(entry);
          const hash = crypto.createHash('sha256');
          for await (const part of stream) hash.update(part);
          if (hash.digest('hex') !== tx.hashFile(src)) throw Error('Portable content mismatch: ' + name);
          zip.readEntry();
        };
        check().catch(reject);
      });
      zip.readEntry();
    });
    if (left.size) throw Error('Missing portable entry: ' + left.keys().next().value);
  } finally { zip?.close(); await handle.close(); }
}

module.exports = { checkPackagedPip, installerName, checkReleaseBases, checkGuideVoice, checkClips, checkOutput, checkPortable, transactions, signedPair, releaseBases, checkInstaller };
