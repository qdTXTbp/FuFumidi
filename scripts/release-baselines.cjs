'use strict';
const fs = require('node:fs');
const path = require('node:path');
const semver = require('semver');

const pinFile = path.join(__dirname, 'release-previous.json');
function targetVersion(version) {
  const {major, minor, patch} = new semver.SemVer(version);
  return [major, minor, patch].join('.');
}

// Keep the actual previous stable tag, even when patch numbers or whole minors
// were skipped. Never derive a predecessor by subtracting one from the target.
function previousStable(version, pin = JSON.parse(fs.readFileSync(pinFile, 'utf8'))) {
  const target = targetVersion(version);
  if (!pin || pin.target !== target || !pin.version || semver.valid(pin.version) !== pin.version ||
      semver.prerelease(pin.version) || !semver.lt(pin.version, target) ||
      !/^[a-f0-9]{64}$/.test(pin.installerSHA256)) {
    throw Error('Invalid previous stable release for ' + target + '. Run node scripts/release-baselines.cjs --refresh');
  }
  return pin;
}

function pinFromRelease(version, release) {
  const tag = release?.tag_name || '';
  const base = tag.slice(1);
  const installers = release?.assets?.filter(a => a.name === 'FuFumidi-Setup-' + base + '.exe');
  if (!tag.startsWith('v') || release.draft !== false || release.prerelease !== false ||
      installers?.length !== 1 || installers[0].state !== 'uploaded' ||
      !/^sha256:[a-f0-9]{64}$/.test(installers[0].digest)) {
    throw Error('Missing published stable Windows installer or digest');
  }
  return previousStable(version, {
    target: targetVersion(version), version: base, installerSHA256: installers[0].digest.slice(7),
  });
}

function singleBase(version) {
  return semver.gte(targetVersion(version), '7.6.0');
}

function requiredBaselines(version) {
  if (singleBase(version)) return [previousStable(version).version];
  // Retain reproducible checks for releases already published under the old policy.
  const { major, minor, patch } = new semver.SemVer(version);
  if (major === 7 && minor === 5 && patch > 0) return ['7.0.0', '7.5.0'];
  return major === 7 && [1, 5].includes(minor) ? ['7.0.0'] : [];
}

function checkSelection(version, bases) {
  if (!singleBase(version)) return;
  const prior = previousStable(version).version;
  if (bases.length !== 1 || bases[0] !== prior) {
    throw Error('Expected only the previous stable differential baseline ' + prior);
  }
}

async function refresh() {
  if (process.argv[2] !== '--refresh') throw Error('Expected --refresh');
  const res = await fetch('https://api.github.com/repos/qdTXTbp/FuFumidi/releases/latest', {
    redirect: 'error', signal: AbortSignal.timeout(20000), headers: {'User-Agent': 'FuFumidi-release'},
  });
  if (!res.ok) throw Error('GitHub release lookup failed: ' + res.status);
  const pin = pinFromRelease(require('../package.json').version, await res.json());
  fs.writeFileSync(pinFile, JSON.stringify(pin, null, 2) + '\n');
  console.log('Pinned previous stable release ' + pin.version + ' for ' + pin.target);
}

if (require.main === module) refresh().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = Object.assign(requiredBaselines, { previousStable, pinFromRelease, checkSelection });
