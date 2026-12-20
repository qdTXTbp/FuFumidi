'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Full and delta app updates deliberately preserve the existing Python runtime.
// In 7.5.3 the pruner left pip's metadata and ensurepip wheel, but no pip module.
// Use the interpreter's own wheel in-memory for this command only. Never install
// into the application directory or modify a user-selected Python environment.
function pipCommand(python, resources = process.resourcesPath) {
  const normal = ['-m', 'pip'];
  if (!resources || typeof python !== 'string' || !path.isAbsolute(python)) return normal;
  const dir = path.dirname(python);
  if (!['python', 'python312'].some(name =>
    path.relative(path.join(resources, name, 'python.exe'), python) === '')) return normal;
  const pip = path.join(dir, 'Lib', 'site-packages', 'pip');
  if (['__init__.py', '__main__.py'].every(name => fs.existsSync(path.join(pip, name)))) return normal;
  if (!fs.existsSync(path.join(dir, 'Lib', 'ensurepip', '_bundled'))) return normal;

  return ['-I', '-B', '-X', 'utf8', '-c', [
    'import ensurepip, runpy, sys',
    'from pathlib import Path',
    'wheel = Path(ensurepip.__file__).parent / "_bundled" / ("pip-" + ensurepip.version() + "-py3-none-any.whl")',
    'if not wheel.is_file(): raise SystemExit("Missing bundled pip wheel: " + wheel.name)',
    'sys.path.insert(0, str(wheel))',
    'runpy.run_module("pip", run_name="__main__", alter_sys=True)',
  ].join('\n')];
}

module.exports = { pipCommand };
