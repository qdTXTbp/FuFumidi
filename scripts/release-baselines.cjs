'use strict';
const semver = require('semver');

// Packaging and mirroring must demand the same signed delta even when both
// ZIP and manifest were accidentally omitted from a release.
module.exports = function requiredBaselines(version) {
  const { major, minor } = new semver.SemVer(version);
  return major === 7 && (minor === 1 || minor === 5) ? ['7.0.0'] : [];
};
