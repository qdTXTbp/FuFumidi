'use strict';
// L69/L70 Python-side device truth and cover cache invalidation (no model download, no inference).
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');
const ENGINE = path.join(REPO, 'engine');

function findPython() {
  const candidates = [
    process.env.FUFUMIDI_TEST_PYTHON,
    path.join(REPO, 'release', 'win-unpacked', 'resources', 'python', 'python.exe'),
    path.join(REPO, 'dist', 'win-unpacked', 'resources', 'python', 'python.exe'),
    'E:/Midi/FuFumidi/resources/python/python.exe',
    'python3',
    'python',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) continue;
    const r = cp.spawnSync(candidate, ['-X', 'utf8', '-c', 'import numpy, soundfile; print("ok")'], {
      encoding: 'utf8', timeout: 20000, windowsHide: true,
    });
    if (r.status === 0 && String(r.stdout).includes('ok')) return candidate;
  }
  return null;
}
const PYTHON = findPython();

function runPy(script, timeout = 60000) {
  assert.ok(PYTHON, 'no Python with numpy+soundfile found');
  const r = cp.spawnSync(PYTHON, ['-X', 'utf8', '-c', script], {
    cwd: REPO,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error('python exited ' + r.status + '\nstdout:\n' + (r.stdout || '') + '\nstderr:\n' + (r.stderr || ''));
  }
  const lines = String(r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  assert.ok(lines.length, 'python produced no JSON output; stderr=' + (r.stderr || ''));
  return JSON.parse(lines[lines.length - 1]);
}

function pyHeader() {
  return [
    'import os, sys, json, io, types, contextlib, tempfile, shutil, wave, struct',
    'ENGINE = ' + JSON.stringify(ENGINE),
    'sys.path.insert(0, ENGINE)',
  ].join('\n');
}

test('L69 MuScriptor execution comes from actual device; GPU failure records CPU + fallback exactly once', (t) => {
  if (!PYTHON) return t.skip('Python with numpy+soundfile not available');
  const script = pyHeader() + '\n' + [
    'import engine_perf',
    'sys.modules["muscriptor"] = types.SimpleNamespace(TranscriptionModel=object)',
    'import engine_muscriptor as ms',
    'ms._require_package = lambda: True',
    'ms._detect_grid = lambda *a, **k: None',
    'ms._transcribe_kwargs = lambda *a, **k: {}',
    'ms._midi_note_count_bytes = lambda d: 1',
    'ms._count_notes = lambda p: 1',
    'ms._duration_stats = lambda p: None',
    'ms._pause_gate_mod.gate_stream = lambda it: it',
    'import audio_io',
    'audio_io.prepare_for_muscriptor = lambda p: (p, False)',
    'audio_io.add_lead_in = lambda wav, sec: (None, 0.0)',
    'audio_io.remove_temp = lambda p: None',
    'sys.modules["transcribe_runtime"] = types.SimpleNamespace(release_memory=lambda *a, **k: None)',
    'sys.modules["torch"] = types.SimpleNamespace(cuda=types.SimpleNamespace(is_available=lambda: False, empty_cache=lambda: None))',
    'class Model:',
    '    def __init__(self, actual_dev, fail):',
    '        self._device = types.SimpleNamespace(type=actual_dev)',
    '        self.fail = fail',
    '    def transcribe(self, path, **kw):',
    '        if self.fail: raise RuntimeError("CUDA out of memory")',
    '        return iter([])',
    '    def events_to_midi_bytes(self, events, beat_grid=None):',
    '        return b"NOTE"',
    'root = tempfile.mkdtemp(prefix="fufumidi-swarm-ms-")',
    'try:',
    '    audio = os.path.join(root, "a.wav")',
    '    open(audio, "wb").write(b"x")',
    '    out = os.path.join(root, "out.mid")',
    '    results = []',
    '    def scenario(name, models, requested="cuda"):',
    '        seq = list(models)',
    '        loads = []',
    '        def fake_load(size, device, log_cb):',
    '            loads.append(device)',
    '            actual, fail = seq.pop(0)',
    '            return Model(actual, fail)',
    '        ms._load_model = fake_load',
    '        engine_perf.reset_execution()',
    '        n = ms.transcribe_muscriptor(audio, out, params={"model_size": "medium", "device": requested}, log_cb=None, perf_mode="quality")',
    '        results.append({"name": name, "n": n, "loads": loads, "execution": engine_perf.execution_result().get("execution")})',
    '    scenario("gpu_actual", [("cuda", False)])',
    '    scenario("requested_gpu_actual_cpu", [("cpu", False)])',
    '    scenario("gpu_oom_fallback", [("cuda", True), ("cpu", False)])',
    '    print(json.dumps({"results": results}))',
    'finally:',
    '    shutil.rmtree(root, ignore_errors=True)',
  ].join('\n');
  const out = runPy(script);
  const byName = Object.fromEntries(out.results.map((r) => [r.name, r]));
  assert.equal(byName.gpu_actual.n, 1);
  assert.deepEqual(byName.gpu_actual.loads, ['cuda']);
  assert.deepEqual(byName.gpu_actual.execution, { engine: 'MuScriptor', device: 'cuda', fallback: null });

  assert.deepEqual(byName.requested_gpu_actual_cpu.loads, ['cuda']);
  assert.deepEqual(byName.requested_gpu_actual_cpu.execution, { engine: 'MuScriptor', device: 'cpu', fallback: null },
    'requested cuda but actual CPU model must be reported as CPU, never requested cuda');

  assert.deepEqual(byName.gpu_oom_fallback.loads, ['cuda', 'cpu'], 'GPU OOM retries CPU exactly once');
  assert.deepEqual(byName.gpu_oom_fallback.execution, { engine: 'MuScriptor', device: 'cpu', fallback: 'GPU_MEMORY' });
});

test('L70 RVC resolve_device returns actual device, requested device and GPU->CPU fallback reason', (t) => {
  if (!PYTHON) return t.skip('Python with numpy+soundfile not available');
  const script = pyHeader() + '\n' + [
    'import importlib.util',
    'spec = importlib.util.spec_from_file_location("rvc_adapter_swarm", os.path.join(ENGINE, "rvc", "adapter.py"))',
    'adapter = importlib.util.module_from_spec(spec); spec.loader.exec_module(adapter)',
    'class Dev:',
    '    def __init__(self, s): self.s, self.type = s, s.split(":")[0]',
    '    def __str__(self): return self.s',
    'os.environ.pop("FUFUMIDI_DISABLE_GPU", None)',
    'os.environ.pop("FUFUMIDI_GPU_KINDS", None)',
    'def set_torch(avail, mem_gb=8.0, cap=(8, 6), raises=False):',
    '    props = types.SimpleNamespace(total_memory=int(mem_gb * (1024 ** 3)))',
    '    def avail_fn():',
    '        if raises: raise RuntimeError("CUDA init failed")',
    '        return avail',
    '    cuda = types.SimpleNamespace(is_available=avail_fn, device_count=lambda: 1, get_device_properties=lambda i: props, get_device_capability=lambda i: cap)',
    '    sys.modules["torch"] = types.SimpleNamespace(device=Dev, float32="fp32", float16="fp16", cuda=cuda)',
    'cases = [',
    '    ("cuda_gpu", "cuda", True, 8.0, (8, 6), False),',
    '    ("auto_gpu", "auto", True, 8.0, (8, 6), False),',
    '    ("cuda_unavailable", "cuda", False, 8.0, (8, 6), False),',
    '    ("auto_unavailable", "auto", False, 8.0, (8, 6), False),',
    '    ("explicit_cpu", "cpu", True, 8.0, (8, 6), False),',
    '    ("cuda_low_vram", "cuda", True, 3.0, (8, 6), False),',
    '    ("cuda_pascal_sm61", "cuda", True, 8.0, (6, 1), False),',
    '    ("cuda_upper", " CUDA ", True, 8.0, (8, 6), False),',
    '    ("crazy_value", "weird", False, 8.0, (8, 6), False),',
    '    ("cuda_raises", "cuda", True, 8.0, (8, 6), True),',
    ']',
    'out = []',
    'for name, pref, avail, mem, cap, raises in cases:',
    '    set_torch(avail, mem, cap, raises)',
    '    dev, half, gb, requested, fallback = adapter.resolve_device(pref)',
    '    out.append({"name": name, "device": str(dev), "is_half": half, "requested": requested, "fallback": fallback})',
    'print(json.dumps({"out": out}))',
  ].join('\n');
  const out = runByPython(script);
  const m = Object.fromEntries(out.out.map((r) => [r.name, r]));
  assert.deepEqual([m.cuda_gpu.device, m.cuda_gpu.is_half, m.cuda_gpu.requested, m.cuda_gpu.fallback], ['cuda:0', true, 'cuda', null]);
  assert.deepEqual([m.auto_gpu.device, m.auto_gpu.is_half, m.auto_gpu.requested, m.auto_gpu.fallback], ['cuda:0', true, 'auto', null]);
  assert.deepEqual([m.cuda_unavailable.device, m.cuda_unavailable.is_half, m.cuda_unavailable.requested, m.cuda_unavailable.fallback], ['cpu', false, 'cuda', 'GPU_INIT']);
  assert.deepEqual([m.auto_unavailable.device, m.auto_unavailable.is_half, m.auto_unavailable.requested, m.auto_unavailable.fallback], ['cpu', false, 'auto', null]);
  assert.deepEqual([m.explicit_cpu.device, m.explicit_cpu.is_half, m.explicit_cpu.requested, m.explicit_cpu.fallback], ['cpu', false, 'cpu', null]);
  assert.deepEqual([m.cuda_low_vram.device, m.cuda_low_vram.is_half, m.cuda_low_vram.requested, m.cuda_low_vram.fallback], ['cpu', false, 'cuda', 'GPU_INIT']);
  assert.deepEqual([m.cuda_pascal_sm61.device, m.cuda_pascal_sm61.is_half, m.cuda_pascal_sm61.requested, m.cuda_pascal_sm61.fallback], ['cuda:0', false, 'cuda', null]);
  assert.deepEqual([m.cuda_upper.device, m.cuda_upper.is_half, m.cuda_upper.requested, m.cuda_upper.fallback], ['cuda:0', true, 'cuda', null]);
  assert.deepEqual([m.crazy_value.device, m.crazy_value.is_half, m.crazy_value.requested, m.crazy_value.fallback], ['cpu', false, 'auto', null]);
  assert.deepEqual([m.cuda_raises.device, m.cuda_raises.is_half, m.cuda_raises.requested, m.cuda_raises.fallback], ['cpu', false, 'cuda', 'GPU_INIT']);
});

function runByPython(script) { return runPy(script); }

test('L70 cover cache: replacing input with same size and same timestamp invalidates RVC cache (content hash) and cached info keeps original device evidence', (t) => {
  if (!PYTHON) return t.skip('Python with numpy+soundfile not available');
  const script = pyHeader() + '\n' + [
    'import engine_cover as ec',
    'root = tempfile.mkdtemp(prefix="fufumidi-swarm-cover-")',
    'try:',
    '    voc = os.path.join(root, "voc.wav")',
    '    def write_wav(p, val):',
    '        with wave.open(p, "wb") as w:',
    '            w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)',
    '            w.writeframes(b"".join(struct.pack("<h", val if i % 2 == 0 else -val) for i in range(1600)))',
    '    write_wav(voc, 1000)',
    '    st = os.stat(voc); atime, mtime, size0 = st.st_atime_ns, st.st_mtime_ns, st.st_size',
    '    sig_before = ec._audio_sig(voc)',
    '    modeldir = os.path.join(root, "model"); os.makedirs(modeldir)',
    '    open(os.path.join(modeldir, "model.pth"), "wb").write(b"model-bytes")',
    '    ec.resolve_rvc_model = lambda mid: (modeldir, {"name": "swarm", "engine": "rvc"})',
    '    calls = []',
    '    def fake_run_rvc(voc_path, model_dir, dry, p, device, log):',
    '        calls.append({"device": device, "voc": voc_path})',
    '        write_wav(dry, 2000 + len(calls))',
    '        return {"ok": True, "out": dry, "sr": 16000, "seconds": 0.1, "version": "v2", "if_f0": 0, "parts": 1,',
    '                "device": "cpu" if len(calls) == 1 else "cuda", "fp16": False, "requested_device": "cuda", "fallback": "GPU_INIT" if len(calls) == 1 else None}',
    '    ec._run_rvc = fake_run_rvc',
    '    outdir = os.path.join(root, "out"); os.makedirs(outdir)',
    '    params = {"transpose": 0, "f0_method": "rmvpe"}',
    '    with contextlib.redirect_stdout(io.StringIO()):',
    '        dry1, res1 = ec.do_rvc(voc, outdir, "singer", device="cuda", log=lambda *a: None, resume=True, params=params)',
    '        recovered, retry = ec.do_rvc(voc, outdir, "singer", device="cuda", log=lambda *a: None, resume=True, params=params)',
    '        assert len(calls) == 2 and retry["device"] == "cuda" and not retry.get("reused"), "transient GPU fallback must be retried"',
    '        dry2, res2 = ec.do_rvc(voc, outdir, "singer", device="cuda", log=lambda *a: None, resume=True, params=params)',
    '    assert len(calls) == 2 and res2.get("reused") is True, "successful retry must be reusable"',
    '    assert res2.get("device") == "cuda" and res2.get("requested_device") == "cuda" and res2.get("fallback") is None',
    '    write_wav(voc, 1200)',
    '    os.utime(voc, ns=(atime, mtime))',
    '    st2 = os.stat(voc)',
    '    assert st2.st_size == size0 and st2.st_mtime_ns == mtime, "replacement must keep size and timestamp"',
    '    sig_after = ec._audio_sig(voc)',
    '    assert sig_after != sig_before, "same-size same-mtime replacement must change audio signature"',
    '    with contextlib.redirect_stdout(io.StringIO()):',
    '        dry3, res3 = ec.do_rvc(voc, outdir, "singer", device="cuda", log=lambda *a: None, resume=True, params=params)',
    '    assert len(calls) == 3 and not res3.get("reused"), "replaced input must recompute RVC"',
    '    print(json.dumps({"ok": True, "calls": len(calls), "size": size0, "mtime_preserved": True,',
    '                      "reused_unchanged": res2.get("reused"), "reused_after_replace": bool(res3.get("reused")),',
    '                      "res1": {"device": res1.get("device"), "requested_device": res1.get("requested_device"), "fallback": res1.get("fallback")},',
    '                      "res2": {"device": res2.get("device"), "requested_device": res2.get("requested_device"), "fallback": res2.get("fallback")}}))',
    'finally:',
    '    shutil.rmtree(root, ignore_errors=True)',
  ].join('\n');
  const out = runPy(script);
  assert.equal(out.ok, true);
  assert.equal(out.calls, 3);
  assert.equal(out.mtime_preserved, true);
  assert.equal(out.reused_unchanged, true);
  assert.equal(out.reused_after_replace, false);
  assert.deepEqual(out.res1, { device: 'cpu', requested_device: 'cuda', fallback: 'GPU_INIT' });
  assert.deepEqual(out.res2, { device: 'cuda', requested_device: 'cuda', fallback: null });
});
