'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateRuntime } = require('../scripts/check-electron-runtime.cjs');
const expected = '38.8.6';
const stale = '37.10.3';
const details = [{ fixedInfo: {
  fileVersionMS: (38 << 16) | 8, fileVersionLS: 6 << 16,
  productVersionMS: (38 << 16) | 8, productVersionLS: 6 << 16,
} }];

test('Windows Electron version matches the lockfile, YAML, marker and binary', () => {
  assert.equal(validateRuntime(expected, expected, expected, details), expected);
});
test('a stale local distribution or builder pin blocks packaging', () => {
  assert.throws(() => validateRuntime(expected, expected, stale, details), /mismatch/);
  assert.throws(() => validateRuntime(expected, stale, expected, details), /mismatch/);
});
test('a copied version marker cannot hide an incompatible executable', () => {
  assert.throws(() => validateRuntime(expected, expected, expected, []), /no version/);
  assert.throws(() => validateRuntime(stale, stale, stale, details), /electron.exe/);
});
