'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const root = path.join(__dirname, '..');
const custom = read(path.join(root, 'build/nsis-custom.nsh'));
const nsis = path.join(path.dirname(require.resolve('app-builder-lib/package.json')), 'templates/nsis');
const template = file => read(path.join(nsis, file));

function ordered(source, parts) {
  let cursor = 0;
  for (const part of parts) {
    const next = source.indexOf(part, cursor);
    assert.ok(next >= 0, 'Missing or out-of-order NSIS instruction ' + part);
    cursor = next + part.length;
  }
}

test('builder still invokes both upgrade hooks before writing the uninstall key', () => {
  ordered(template('installer.nsi'), ['!insertmacro initMultiUser', '!insertmacro customInit',
    '!include "installUtil.nsh"', '!include "installSection.nsh"']);
  ordered(template('installSection.nsh'), ['!insertmacro uninstallOldVersion SHELL_CONTEXT',
    '!insertmacro handleUninstallResult SHELL_CONTEXT', '$installMode == "all"',
    '!insertmacro uninstallOldVersion HKEY_CURRENT_USER', '!insertmacro handleUninstallResult HKEY_CURRENT_USER',
    '!insertmacro installApplicationFiles', '!insertmacro registryAddInstallInfo']);
  ordered(template('include/installUtil.nsh'), ['!insertmacro customUnInstallCheck\n',
    '!insertmacro customUnInstallCheckCurrentUser', 'Function uninstallOldVersion',
    '"${UNINSTALL_REGISTRY_KEY}" UninstallString']);
  assert.match(template('include/installer.nsh'), /WriteRegStr SHELL_CONTEXT "\$\{UNINSTALL_REGISTRY_KEY\}" UninstallString/);
});

test('opening and cancelling setup requires no persistent registry changes', () => {
  assert.doesNotMatch(custom, /^\s*(?:DeleteReg|WriteReg)/im);
  ordered(custom, ['!macro customInit', '!define FU_REGISTRY_KEY "${UNINSTALL_REGISTRY_KEY}"',
    '!define /redef UNINSTALL_REGISTRY_KEY "$FuUninstallKey"', '!undef UNINSTALL_REGISTRY_KEY_2',
    'InPlace-$PLUGINSDIR', '!macro customUnInstallCheck', '$installMode != "all"',
    'StrCpy $FuUninstallKey "${FU_REGISTRY_KEY}"', '!macro customUnInstallCheckCurrentUser',
    'StrCpy $FuUninstallKey "${FU_REGISTRY_KEY}"']);
});

test('uninstall only removes named program files and requires opt-in for data', () => {
  assert.doesNotMatch(custom, /^\s*RMDir\s+\/r/im);
  const names = Array.from(custom.matchAll(/^\s*Delete "\$INSTDIR\\(.+)"/gm), m => m[1]);
  for (const required of ['FuFumidi.exe', 'FuFumidi.update.exe', 'Uninstall FuFumidi.exe']) {
    assert.ok(names.includes(required));
  }
  for (const name of names) assert.doesNotMatch(name, /[\\/$*?]|FuFumidiData/i);
  ordered(custom, ['StrCpy $FU_KEEP_DATA "1"', 'ReadINIStr', 'Function un.fuRemoveTree',
    'GetFileAttributesW', '& 0x410', 'ClearErrors\n  FindFirst', 'GetFileAttributesW', '& 0x410',
    '!macro customRemoveFiles', '${If} ${isUpdated}', '${Else}', 'Delete "$INSTDIR\\FuFumidi.exe"',
    '${If} $FU_KEEP_DATA == "0"', 'Push "$INSTDIR\\FuFumidiData"', 'Call un.fuRemoveTree', '${EndIf}']);
});
