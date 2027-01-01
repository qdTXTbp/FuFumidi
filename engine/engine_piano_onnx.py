"""CPU CRNN transcription. Fixed ten second input, overlapped visual/acoustic seams."""

import math
from pathlib import Path

import transcribe_runtime as runtime

# ONNX output name -> regression decoder name
_OUTPUTS = {
    "reg_onset": "reg_onset_output", "reg_offset": "reg_offset_output",
    "frame": "frame_output", "velocity": "velocity_output",
    "pedal_onset": "reg_pedal_onset_output", "pedal_offset": "reg_pedal_offset_output",
    "pedal_frame": "pedal_frame_output",
}
_SR, _WINDOW, _STEP = 16000, 160000, 80000


def _model():
    return Path(runtime.models_dir()) / "piano_onnx" / "piano_crnn.onnx"


def available():
    return bool(runtime.models_dir() and _model().is_file() and _model().stat().st_size == 154206740)


def _forward(session, signal, on_window):
    """Retain a single prediction per 10 ms, covering the entire unpadded source."""
    import numpy as np
    total = len(signal)
    if total < 1:
        raise ValueError("音频为空")
    count = 1 + max(0, math.ceil((total - _WINDOW) / _STEP))
    frames = math.ceil(total / 160)
    result = {key: np.empty((frames, 1 if "pedal" in key else 88), dtype=np.float32)
              for key in _OUTPUTS.values()}
    for i in range(count):
        on_window(i, count)
        block = signal[i * _STEP:i * _STEP + _WINDOW]
        if len(block) < _WINDOW:
            block = np.pad(block, (0, _WINDOW - len(block)))
        values = session.run(list(_OUTPUTS), {"audio": np.asarray(block, dtype=np.float32)[None, :]})
        lo = 250 if i else 0
        hi = min(1000 if i == count - 1 else 750, frames - 500 * i)
        for name, value in zip(_OUTPUTS.values(), values, strict=True):
            result[name][500*i + lo:500*i + hi] = value[0, lo:hi]
    return result


def _threshold(params, name, default):
    n = float(params.get(name, default))
    return max(.01, min(.99, n)) if math.isfinite(n) else default


def transcribe_piano_onnx(audio_path, output_midi, params=None, log_cb=None, num_threads=None):
    if not available():
        raise RuntimeError("缺少 Piano CRNN ONNX，请在模型管理中下载")
    import onnxruntime as ort
    import audio_chain
    import pause_gate
    from audio_io import load_audio_float32
    from engine_pt import polish_piano, _sane_min_note_ms, _redirect_stdout
    from engine_perf import report_execution, execution_stage
    from piano_transcription_inference.utilities import RegressionPostProcessor, write_events_to_midi

    params = params or {}
    report_execution("Piano CRNN ONNX", "cpu")
    runtime.install_pause(log_cb)
    runtime.emit_progress(log_cb, percent=3, label="解码音频")
    with execution_stage("decode", "cpu"):
        signal = load_audio_float32(audio_path, _SR)
        audio_chain.process_array_inplace(signal, _SR, params, log_cb,
                                          strong_runner=audio_chain.make_strong_runner(log_cb))
    with execution_stage("load", "cpu"):
        options = ort.SessionOptions()
        options.intra_op_num_threads = min(8, max(1, int(num_threads or 4)))
        options.inter_op_num_threads = 1
        session = ort.InferenceSession(str(_model()), sess_options=options, providers=["CPUExecutionProvider"])

    def progress(i, n):
        pause_gate.wait()
        runtime.emit_progress(log_cb, i, n, 12 + 78 * i / n, "钢琴与踏板")

    with execution_stage("infer", "cpu"):
        outputs = _forward(session, signal, progress)
    del signal, session
    pause_gate.wait()
    runtime.emit_progress(log_cb, percent=92, label="整理音符")
    decoder = RegressionPostProcessor(
        100, classes_num=88, onset_threshold=_threshold(params, "onset_threshold", .3),
        offset_threshold=_threshold(params, "release_threshold", .3),
        frame_threshold=_threshold(params, "frame_threshold", .1),
        pedal_offset_threshold=_threshold(params, "pedal_release", .2))
    with _redirect_stdout(), execution_stage("review", "cpu"):
        notes, pedals = decoder.output_dict_to_midi_events(outputs)
        notes, pedals = polish_piano(notes, pedals, _sane_min_note_ms(params.get("min_note_ms", 60), log_cb),
                                      params.get("merge_gap_ms", 0), params.get("include_pedal", True), params)
    with _redirect_stdout(), execution_stage("write", "cpu"):
            write_events_to_midi(start_time=0, note_events=notes, pedal_events=pedals, midi_path=output_midi)
    return len(notes)
