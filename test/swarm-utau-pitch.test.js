'use strict';
// Regression: OpenUtau CLASSIC continuous-note pitch shift + wavtool half-wave rectification DC.
// Root cause pinned here: engine_openutau.build_part used to create a single pitch point (0,0)
// for every note. UNote.Validate snapFirst then rewrote that point to (prevTone - tone) and
// RenderPhrase extended the single point flat to note end -> every adjacent note sang the
// previous pitch. OpenUtau's UProject.CreateNote() instead creates the default portamento
// points (-40ms, +40ms), so snapFirst only glides over 80ms at the boundary.
// Second defect: _assemble used `if (v > buf[j])` against a zero-initialised buffer, dropping
// every negative sample (half-wave rectification) -> -23..-26 dBFS DC. Now signed add (like
// upstream SampleSlot.Mix).
// Runs the real bundled Python + read-only real ChenZhe_Voice voicebank; skips when absent.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const ENGINE = path.join(REPO, 'engine');
const SCRIPT = path.join(ENGINE, 'engine_openutau.py');
const VOICEBANK = process.env.FUFUMIDI_TEST_UTAU_VOICEBANK
  || 'E:/Midi/FuFumidi/FuFumidiData/voicebanks/ChenZhe_Voice';

function findPython() {
  const candidates = [
    process.env.FUFUMIDI_TEST_PYTHON,
    'E:/Midi/FuFumidi/resources/python/python.exe',
    path.join(REPO, 'resources', 'python', 'python.exe'),
    'python',
  ].filter(Boolean);
  for (const c of candidates) {
    if (path.isAbsolute(c) && !fs.existsSync(c)) continue;
    const r = cp.spawnSync(c, ['-X', 'utf8', '-c', 'import numpy, wave; print(1)'], {
      encoding: 'utf8', timeout: 20000, windowsHide: true,
    });
    if (r.status === 0 && String(r.stdout).includes('1')) return c;
  }
  return null;
}
const PYTHON = findPython();
const HAS_VB = fs.existsSync(path.join(VOICEBANK, 'oto.ini'));
const SKIP = !PYTHON ? 'bundled Python with numpy not available'
  : !HAS_VB ? 'real UTAU voicebank not available: ' + VOICEBANK : null;

function runPy(args, timeout = 180000) {
  assert.ok(PYTHON, 'python missing');
  const r = cp.spawnSync(PYTHON, ['-X', 'utf8', ...args], {
    cwd: REPO, encoding: 'utf8', timeout, windowsHide: true,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error('python exited ' + r.status + '\nstdout:\n' + (r.stdout || '') + '\nstderr:\n' + (r.stderr || ''));
  }
  return String(r.stdout || '');
}

const MEASURE_SRC = "import sys, json, math, wave\nimport numpy as np\n\ndef load(p):\n    with wave.open(p, 'rb') as w:\n        n, sr, ch, sw = w.getnframes(), w.getframerate(), w.getnchannels(), w.getsampwidth()\n        raw = w.readframes(n)\n    x = np.frombuffer(raw, dtype='<i2').astype(np.float64) / 32768.0\n    if ch > 1: x = x.reshape(-1, ch).mean(axis=1)\n    return x, sr\n\ndef f0_autocorr(x, sr, lo=70, hi=1000):\n    x = x - np.mean(x)\n    if len(x) < 512 or np.sqrt(np.mean(x * x)) < 1e-5: return None\n    x = x * np.hanning(len(x))\n    nfft = 1 << int(np.ceil(np.log2(2 * len(x))))\n    f = np.fft.rfft(x, nfft); ac = np.fft.irfft(f * np.conj(f), nfft)[:len(x)]\n    if ac[0] <= 0: return None\n    ac = ac / ac[0]\n    a = max(1, int(sr / hi)); b = min(len(ac) - 1, int(sr / lo)); seg = ac[a:b]\n    cand = None; thr = float(np.max(seg)) * 0.85\n    for i in range(1, len(seg) - 1):\n        if seg[i] >= seg[i - 1] and seg[i] >= seg[i + 1] and seg[i] >= thr:\n            cand = i; break\n    if cand is None: cand = int(np.argmax(seg))\n    lag = a + cand\n    if 0 < lag < len(ac) - 1:\n        y0, y1, y2 = ac[lag - 1], ac[lag], ac[lag + 1]; den = y0 - 2 * y1 + y2\n        if abs(den) > 1e-12: lag = lag + 0.5 * (y0 - y2) / den\n    return sr / lag\n\nwav, notes_json, bpm = sys.argv[1], sys.argv[2], float(sys.argv[3])\nnotes = json.load(open(notes_json, encoding='utf-8'))\nx, sr = load(wav)\nrms = float(np.sqrt(np.mean(x * x))); peak = float(np.max(np.abs(x))); dc = float(np.mean(x))\nrow = {'duration_s': round(len(x) / sr, 4), 'peak': round(peak, 6),\n       'rms_dbfs': round(20 * math.log10(max(1e-12, rms)), 2),\n       'dc_offset': round(dc, 7), 'dc_dbfs': round(20 * math.log10(max(1e-12, abs(dc))), 2),\n       'clip_ge_0.999': int(np.sum(np.abs(x) >= 0.999)),\n       'neg_fraction': round(float(np.mean(x < 0)), 4), 'notes': []}\nfor nt in notes:\n    t0 = float(nt['startBeat']) * 60.0 / bpm\n    t1 = (float(nt['startBeat']) + float(nt['durBeat'])) * 60.0 / bpm\n    tgt = 440.0 * 2 ** ((float(nt['pitch']) - 69) / 12.0)\n    fs = []\n    for frac in (0.3, 0.5, 0.7):\n        c = t0 + (t1 - t0) * frac; a = int((c - 0.05) * sr)\n        v = f0_autocorr(x[max(0, a):max(0, a) + int(0.10 * sr)], sr)\n        if v: fs.append(v)\n    if fs:\n        med = float(np.median(fs)); cents = 1200 * math.log2(med / tgt)\n        row['notes'].append({'midi': nt['pitch'], 'median_hz': round(med, 1), 'cents_err': round(cents, 1), 'windows': len(fs)})\n    else:\n        row['notes'].append({'midi': nt['pitch'], 'median_hz': None, 'cents_err': None, 'windows': 0})\nrow['notes_ok'] = sum(1 for n in row['notes'] if n['cents_err'] is not None and abs(n['cents_err']) <= 50.0)\nprint('###JSON ' + json.dumps(row, ensure_ascii=False))";

function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fufumidi-utau-reg-'));
  try { return fn(dir); } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
}

function renderReal(notes, dir, name) {
  const notesPath = path.join(dir, name + '-notes.json');
  const outPath = path.join(dir, name + '.wav');
  fs.writeFileSync(notesPath, JSON.stringify(notes), 'utf8');
  const r = cp.spawnSync(PYTHON, ['-X', 'utf8', SCRIPT, 'render-track',
    '--voicebank', VOICEBANK, '--notes', '@' + notesPath, '--sample-note', 'C4',
    '--bpm', '120', '--renderer', 'CLASSIC', '--out', outPath], {
    cwd: REPO, encoding: 'utf8', timeout: 300000, windowsHide: true,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
  });
  if (r.error) throw r.error;
  let result = null;
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    if (line.startsWith('###RESULT ')) { try { result = JSON.parse(line.slice(10)); } catch (_) {} }
  }
  assert.ok(result, 'engine emitted ###RESULT (exit ' + r.status + '); stderr=' + (r.stderr || '').slice(-800));
  assert.equal(result.ok, true, 'render ok: ' + JSON.stringify(result.error || result.warnings));
  assert.ok(fs.existsSync(outPath), 'output wav exists: ' + outPath);
  return { notesPath, outPath, result };
}

function measure(wavPath, notesPath, dir) {
  const mPath = path.join(dir, 'measure.py');
  if (!fs.existsSync(mPath)) fs.writeFileSync(mPath, MEASURE_SRC, 'utf8');
  const out = runPy([mPath, wavPath, notesPath, '120']);
  const line = out.split(/\r?\n/).filter((l) => l.startsWith('###JSON ')).pop();
  assert.ok(line, 'measurement emitted JSON; got: ' + out.slice(-500));
  return JSON.parse(line.slice(8));
}

const CONTINUOUS = [
  { startBeat: 0, durBeat: 1, pitch: 60, lyric: 'a' },
  { startBeat: 1, durBeat: 1, pitch: 62, lyric: 'a' },
  { startBeat: 2, durBeat: 1, pitch: 64, lyric: 'a' },
  { startBeat: 3, durBeat: 1, pitch: 67, lyric: 'a' },
  { startBeat: 4, durBeat: 2, pitch: 72, lyric: 'a' },
];
const GAP = [
  { startBeat: 0, durBeat: 1, pitch: 60, lyric: 'a' },
  { startBeat: 2, durBeat: 1, pitch: 64, lyric: 'a' },
  { startBeat: 4, durBeat: 1, pitch: 67, lyric: 'a' },
  { startBeat: 6, durBeat: 1, pitch: 72, lyric: 'a' },
];

test('swarm-utau: continuous five notes [60,62,64,67,72] hit every target pitch window (real model)', { timeout: 360000 }, (t) => {
  if (SKIP) return t.skip(SKIP);
  withTmp((dir) => {
    const { outPath, notesPath, result } = renderReal(CONTINUOUS, dir, 'scale');
    assert.equal(result.note_count, 5, 'note count');
    assert.equal(result.phrase_count, 1, 'adjacent notes stay in one phrase');
    const m = measure(outPath, notesPath, dir);
    assert.equal(m.notes_ok, 5, 'all five target windows within 50 cents; got ' + JSON.stringify(m.notes));
    for (const n of m.notes) assert.ok(Math.abs(n.cents_err) <= 25, 'cents err ' + JSON.stringify(n));
    assert.ok(m.dc_dbfs < -70, 'DC below -70 dBFS, got ' + m.dc_dbfs + ' dBFS');
    assert.ok(m.peak < 0.999 && m['clip_ge_0.999'] === 0, 'no clipping, peak=' + m.peak);
    assert.ok(m.neg_fraction > 0.35, 'negative half preserved, neg_fraction=' + m.neg_fraction);
    assert.ok(m.duration_s >= 2.94 && m.duration_s <= 3.06, 'duration ~3.0s, got ' + m.duration_s);
  });
});

test('swarm-utau: 1-beat gap control still hits all four pitches and is DC-free (real model)', { timeout: 360000 }, (t) => {
  if (SKIP) return t.skip(SKIP);
  withTmp((dir) => {
    const { outPath, notesPath, result } = renderReal(GAP, dir, 'gap');
    assert.equal(result.phrase_count, 4, 'gap keeps four phrases');
    const m = measure(outPath, notesPath, dir);
    assert.equal(m.notes_ok, 4, 'all four target windows within 50 cents; got ' + JSON.stringify(m.notes));
    for (const n of m.notes) assert.ok(Math.abs(n.cents_err) <= 25, 'cents err ' + JSON.stringify(n));
    assert.ok(m.dc_dbfs < -70, 'DC below -70 dBFS, got ' + m.dc_dbfs + ' dBFS');
    assert.ok(m.peak < 0.999 && m['clip_ge_0.999'] === 0, 'no clipping, peak=' + m.peak);
    assert.ok(m.neg_fraction > 0.2, 'negative half preserved, neg_fraction=' + m.neg_fraction);
  });
});

test('swarm-utau: build_part default portamento + snapFirst yields target pitch at note centre', { timeout: 120000 }, (t) => {
  if (SKIP) return t.skip(SKIP);
  const code = [
    'import sys, json',
    'sys.path.insert(0, ' + JSON.stringify(ENGINE) + ')',
    'import engine_openutau as E',
    'E.setup_host(r' + JSON.stringify(path.join(os.tmpdir(), 'fufumidi-utau-unit-cache')) + ', ' + JSON.stringify(ENGINE) + ')',
    'singer = E.load_singer(' + JSON.stringify(VOICEBANK) + ')',
    'proj = E.build_project(120, None); tr = proj.tracks[0]; tr.singer_obj = singer',
    'from singing.openutau.classic import ClassicRenderer',
    'tr.renderer_settings.renderer = "CLASSIC"; tr.renderer_settings.renderer_obj = ClassicRenderer()',
    'tr.renderer_settings.resampler = "worldline"; tr.renderer_settings.wavtool = "convergence"',
    'notes = [{"startBeat": 0, "durBeat": 1, "pitch": 60, "lyric": "a"}, {"startBeat": 1, "durBeat": 1, "pitch": 62, "lyric": "a"}]',
    'part = E.build_part(proj, tr, notes, 480)',
    'built = [[(p.x, p.y) for p in n.pitch.data] for n in part.notes]',
    'E.run_phonemizer(proj, tr, part, singer, "auto")',
    'validated = [[(p.x, p.y) for p in n.pitch.data] for n in part.notes]',
    'from singing.openutau.render_phrase import RenderPhrase, PITCH_INTERVAL',
    'ph = RenderPhrase.from_part(proj, tr, part)[0]',
    'centres = []',
    'for n in ph.notes:',
    '    mid = (n.position + n.end) // 2',
    '    idx = int(round((mid - (ph.position - ph.leading)) / PITCH_INTERVAL))',
    '    centres.append(round(ph.pitches[idx] / 100.0, 2))',
    'print("###JSON " + json.dumps({"built": built, "validated": validated, "centres": centres}))'
  ].join('\n');
  const out = runPy(['-c', code]);
  const line = out.split(/\r?\n/).filter((l) => l.startsWith('###JSON ')).pop();
  assert.ok(line, 'probe emitted JSON: ' + out.slice(-500));
  const r = JSON.parse(line.slice(8));
  assert.deepEqual(r.built, [[[-40, 0], [40, 0]], [[-40, 0], [40, 0]]], 'default OpenUtau portamento points (-40ms, +40ms)');
  assert.deepEqual(r.validated, [[[-40, 0], [40, 0]], [[-40, -20], [40, 0]]], 'snapFirst only moves the first point of the adjacent note');
  assert.deepEqual(r.centres, [60, 62], 'note-centre pitches equal both targets');
});

test('swarm-utau: _assemble preserves negative samples and sums overlaps', { timeout: 60000 }, (t) => {
  if (!PYTHON) return t.skip('python missing');
  const code = [
    'import sys, json',
    'sys.path.insert(0, ' + JSON.stringify(ENGINE) + ')',
    'import engine_openutau as E',
    'class P:',
    '    def __init__(self, pos): self.position_ms = pos',
    'class R:',
    '    def __init__(self, s): self.leading_ms = 0.0; self.samples = s',
    'a = E._assemble([R([1.0, -1.0]), R([0.25, -0.25])], [P(0.0), P(1000.0 / 44100.0)])',
    'b = E._assemble([R([1.0, -1.0]), R([0.25, -0.5])], [P(0.0), P(3000.0 / 44100.0)])',
    'print("###JSON " + json.dumps({"overlap": a, "separate": b}))'
  ].join('\n');
  const out = runPy(['-c', code]);
  const line = out.split(/\r?\n/).filter((l) => l.startsWith('###JSON ')).pop();
  assert.ok(line, 'assemble probe emitted JSON');
  const r = JSON.parse(line.slice(8));
  assert.deepEqual(r.overlap.map((v) => Math.round(v * 1000) / 1000), [1, -0.75, -0.25], 'overlap adds signed samples, negatives preserved');
  assert.deepEqual(r.separate.map((v) => Math.round(v * 1000) / 1000), [1, -1, 0, 0.25, -0.5], 'separated phrases keep signed samples');
});

test('swarm-utau: pitch_cents -> UNote.tuning, pitch_curve cents/pos use ms and 0.1-semitone units', { timeout: 60000 }, (t) => {
  if (!PYTHON) return t.skip('python missing');
  const code = [
    'import sys, json',
    'sys.path.insert(0, ' + JSON.stringify(ENGINE) + ')',
    'import engine_openutau as E',
    'proj = E.build_project(120, None); tr = proj.tracks[0]',
    'n1 = E.build_part(proj, tr, [{"startBeat":0,"durBeat":1,"pitch":60,"lyric":"a","pitch_cents":100}], 480).notes[0]',
    'n2 = E.build_part(proj, tr, [{"startBeat":0,"durBeat":1,"pitch":60,"lyric":"a","pitch_curve":[{"pos":0,"cents":0},{"pos":1,"cents":100}]}], 480).notes[0]',
    'print("###JSON " + json.dumps({"tuning": n1.tuning, "adj": n1.adjusted_tone, "curve": [(p.x, p.y) for p in n2.pitch.data]}))'
  ].join('\n');
  const out = runPy(['-c', code]);
  const line = out.split(/\r?\n/).filter((l) => l.startsWith('###JSON ')).pop();
  assert.ok(line, 'unit probe emitted JSON');
  const r = JSON.parse(line.slice(8));
  assert.equal(r.tuning, 100, 'pitch_cents=100 => tuning=100 (one semitone)');
  assert.equal(r.adj, 61, 'adjusted_tone reflects +1 semitone');
  assert.deepEqual(r.curve, [[0, 0], [500, 10]], 'pitch_curve spans note ms (500), 100 cents => y=10 (0.1 semitone)');
});