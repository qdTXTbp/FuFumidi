'use strict';
// Source check for a clean checkout, or byte verification against an unpacked ASAR.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.join(__dirname, '..', 'engine');
const files = [
  'engine_cover.py', 'engine_rvc.py', 'cover_segments.py', 'cover_mix.py',
  'rvc/adapter.py', 'rvc/audio_stream.py', 'rvc/resources.py', 'rvc/optional.py',
  'rvc/compat/configs/__init__.py', 'rvc/compat/configs/config.py',
  'rvc/vendor/rvc/LICENSE.upstream', 'rvc/vendor/rvc/tools/cuda_graph.py',
  ...['hubert', 'rmvpe', 'vc/pipeline', 'vc/utils', 'module/models',
    'module/modules', 'module/commons', 'module/attentions', 'module/transforms']
    .map(name => 'rvc/vendor/rvc/infer/' + name + '.py'),
];

function checkRvcBundle(engine = root) {
  for (const name of files) {
    const source = fs.readFileSync(path.join(root, name));
    if (!source.length || !source.equals(fs.readFileSync(path.join(engine, name)))) {
      throw new Error('RVC package differs from source: ' + name);
    }
    if (name.endsWith('/cuda_graph.py') &&
        crypto.createHash('sha256').update(source).digest('hex') !==
        'e3b4ce4fc8a33a3a921e70f78ce6965440c770d79d3ce71fb9f215db3a2db1a2') {
      throw new Error('RVC CUDA graph module differs from pinned upstream');
    }
  }
  return files.length;
}
if (require.main === module) console.log('RVC files verified:', checkRvcBundle(process.argv[2]));
module.exports = { checkRvcBundle };
