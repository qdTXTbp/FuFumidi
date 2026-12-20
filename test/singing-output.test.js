'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let root;
for (const [name, exports] of Object.entries({
  paths: { tempDir: () => root, diffsingerRoot: () => root, voicebanksDir: () => root },
  settings: { readSettings: () => ({ utau_engine: 'openutau' }) },
  log: { write() {} },
})) {
  const file = require.resolve('../main/' + name);
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
const { registerUtauIpc } = require('../main/utau');
const { registerDiffsingerIpc } = require('../main/diffsinger');
const { registerProjectIpc } = require('../main/project');
const { publishStem } = require('../main/singing-output');

const wav = Buffer.from('524946462800000057415645666d7420100000000100010044ac0000885801000200100064617461040000000100ffff', 'hex');
function setup(t, request, spawnEngine) {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sing-ipc-'));
  const folder = root;
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const routes = new Map();
  const env = {
    ipcMain: { handle: (k, fn) => routes.set(k, fn) }, fs, os, path, net: {},
    app: { getVersion: () => 'test' }, BrowserWindow: { fromWebContents: () => null },
    readSettings: () => ({}), spawnEngine,
    createEngineSession: request ? () => ({ request, kill() {} }) : undefined,
  };
  registerUtauIpc(env);
  registerDiffsingerIpc(env);
  registerProjectIpc(env);
  return (key, cfg) => routes.get(key)({}, { voicebank: folder, notes: [{pitch: 60}],
    tempoMap: [{beat:0,bpm:120}, {beat:1,bpm:78}], ...cfg });
}
function render(args) {
  const out = args[args.indexOf('--out') + 1];
  const tempo = args[args.indexOf('--tempo-map') + 1].slice(1);
  assert.equal(JSON.parse(fs.readFileSync(tempo))[1].bpm, 78);
  fs.writeFileSync(out, wav);
  return { ok:true, out, duration_ms:1, phoneme_timing:[{symbol:'a'}] };
}
for (const key of ['utau:renderTrack', 'diffsinger:render']) {
  test(key + ' concurrent requests keep intermediates separate and never overwrite', async t => {
    const requests = new Set();
    const call = setup(t, async args => {
      for (const flag of ['--out', '--notes', '--tempo-map']) requests.add(args[args.indexOf(flag)+1]);
      return render(args);
    });
    const outPath = path.join(root, '合唱.wav');
    fs.writeFileSync(outPath, 'prior');
    const results = await Promise.all([call(key, { outPath }), call(key, { outPath }), call(key)]);
    assert.equal(requests.size, 9);
    assert.ok(results.every(r => r.ok), JSON.stringify(results));
    assert.equal(fs.readFileSync(outPath, 'utf8'), 'prior');
    assert.notEqual(results[0].savedTo, results[1].savedTo);
    for (const result of results.slice(0,2)) {
      assert.equal(result.bytes, undefined);
      assert.deepEqual(fs.readFileSync(result.savedTo), wav);
    }
    assert.deepEqual(results[2].bytes, wav);
    assert.equal(results[2].phonemeTiming[0].symbol, 'a');
    for (const file of requests) assert.ok(!fs.existsSync(file.replace(/^@/, '')));
  });

  test(key + ' session crash falls back without reusing a partial output', {timeout: 3000}, async t => {
    const scripts = [];
    const call = setup(t, args => { render(args); throw Error('session stopped'); }, (args, opts) => {
      scripts.push(opts.script);
      assert.equal(fs.existsSync(args[args.indexOf('--out')+1]), false);
      if (opts.script === 'engine_openutau.py') return opts.onDone(1, {err:'retry'});
      assert.ok(!args.includes('--renderer'));
      opts.onDone(0, { result:render(args) });
    });
    const result = await call(key);
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.bytes, wav);
    assert.deepEqual(scripts, key.startsWith('utau') ? ['engine_openutau.py','engine_utau.py'] : ['engine_diffsinger.py']);
  });

  test(key + ' refuses unrelated paths, corrupt WAVs and write failures', async t => {
    let mode = 'unrelated';
    const call = setup(t, async args => {
      const r = render(args);
      if (mode === 'unrelated') r.out = prior;
      if (mode === 'corrupt') fs.truncateSync(r.out, wav.length - 1);
      return r;
    });
    const prior = path.join(root, 'prior.wav');
    fs.writeFileSync(prior, wav);
    assert.equal((await call(key, {outPath:prior})).ok, false);
    mode = 'corrupt';
    assert.equal((await call(key, {outPath:prior})).ok, false);
    mode = 'write';
    assert.equal((await call(key, {outPath:path.join(prior, 'track.wav')})).ok, false);
    assert.deepEqual(fs.readFileSync(prior), wav);
    assert.deepEqual(fs.readdirSync(root).sort(), ['fufumidi','prior.wav']);
  });
}

test('backing WAV is copied and compressed media goes through the decoder', async t => {
  let calls = 0;
  const call = setup(t, null, (args, opts) => {
    assert.equal(opts.script, 'audio_probe.py');
    assert.equal(args[0], '--stem-wav');
    calls++;
    fs.writeFileSync(args[2], wav);
    opts.onDone(0, {result:{ok:true}});
  });
  for (const ext of ['wav', 'flac']) {
    const src = path.join(root, 'source.'+ext);
    fs.writeFileSync(src, ext === 'wav' ? wav : 'compressed');
    const r = await call('project:copyAsset', {src,dest:path.join(root,'audio.wav')});
    assert.ok(r.ok, r.error);
    assert.deepEqual(fs.readFileSync(r.savedTo), wav);
  }
  assert.equal(calls, 1);
});

test('failed staged write leaves no partial output', async t => {
  setup(t);
  const dest = path.join(root,'out.wav');
  await assert.rejects(publishStem(dest, async tmp => {
    fs.writeFileSync(tmp, 'partial');
    throw Error('no space');
  }), /no space/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('voicebank IPC checks only local absolute root markers and distinguishes engines', async t => {
  const call = setup(t);
  const check = items => call('sing:checkVoicebanks', {items});
  const vb = {dir:root,engine:'utau'};
  const items = [vb,{...vb,engine:'diffsinger'}, {...vb,dir:'relative'}, {...vb,dir:'//host/share'},
    {...vb,dir:path.join(root,'gone')}];
  assert.deepEqual((await check(items)).map(x => x.status),['invalid','invalid','unchecked','unchecked','missing']);
  fs.writeFileSync(path.join(root,'character.txt'),'bank');
  assert.equal((await check(items))[0].status,'ready');
  fs.writeFileSync(path.join(root,'dsconfig.yaml'),'speakers: []');
  const both = await check(items);
  assert.equal(both[0].status,'mismatch');
  assert.equal(both[1].status,'ready');
  fs.appendFileSync(path.join(root,'dsconfig.yaml'),'\n');
  assert.notEqual((await check(items))[1].stamp,both[1].stamp);
  await assert.rejects(check(Array(65).fill(vb)));
});

for (const mode of ['success','failure','throw']) {
  test('voicebank probe isolates long lyrics and cleans up on '+mode, async t => {
    const lyrics = Array(4200).fill('中文歌词').concat('--voicebank','--help');
    let file, actual, command;
    const call = setup(t,null,(args,opts) => {
      command = args;
      file = args[args.indexOf('--lyrics-json')+1];
      actual = JSON.parse(fs.readFileSync(file,'utf8'));
      if (mode === 'throw') throw new Error('spawn failed');
      if (mode === 'failure') opts.onError('engine failed');
      else opts.onDone(0,{result:{ok:true}});
    });
    const result = await call('sing:probeVoicebank',{lyrics});
    assert.equal(result.ok,mode === 'success');
    assert.deepEqual(actual,lyrics);
    assert.equal(command.includes('--help'),false);
    assert.equal(fs.existsSync(file),false);
  });
}
