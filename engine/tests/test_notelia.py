"""NOTELIA line conversion without model downloads or bundled weights."""
import sys
from pathlib import Path

import mido
import numpy as np
import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine_notelia as E  # noqa: E402


def test_ctc_blanks_repeats_and_confidence():
    vocab = ['<blank>', 'C4_4', 'r_4']
    logp = np.log([[.95, .04, .01], [.10, .80, .10], [.04, .94, .02],
                   [.97, .01, .02], [.10, .78, .12], [.05, .10, .85]])
    out = E.collapse(logp, vocab)
    assert [item[0] for item in out] == ['C4_4', 'C4_4', 'r_4']
    assert out[0][2] == pytest.approx(.94)
    assert all(0 < p < 1 for _, p, _ in out)
    for invalid in (np.zeros((9, 2)), np.full((4, 3), np.nan)):
        with pytest.raises(E.LineError):
            E.collapse(invalid, vocab)


def test_key_accidental_scope_and_octave():
    p = E.Part()
    p.read(['clefG2', 'k1', 't4/4', 'F4_4', 'acc=', 'F4_4', 'F4_4', 'F5_4', '|'])
    p.read(['F4_4', 'o8va', 'F4_4', 'oEnd', 'o8vb', 'F4_4', 'oEnd', 'o8va', 'F4_4', '|'])
    assert [n[0] for n in p.notes] == [66, 65, 65, 78, 66, 78, 54, 66]
    assert p.bars == 2 and not p.irregular
    p.read(['k-2', 'B3_4', 'E4_4', 'acc#', 'B3_4'])
    assert [n[0] for n in p.notes[-3:]] == [58, 63, 60]


def test_tie_across_lines_and_timing():
    p = E.Part()
    p.read(['t6/8', 'C4_4.', 'D4_4.', '~', '|'])
    p.read(['D4_8', 'r_8', 'C4_8t', 'C4_8t', 'C4_8t', 'r_4', '|', 'rM', '|'])
    assert p.notes == [[60, 0, 720], [62, 720, 1680], [60, 1920, 2080],
                       [60, 2080, 2240], [60, 2240, 2400]]
    assert p.tick == 4320
    assert p.bars == 3 and not p.irregular
    p.read(['D4_8', '~', 'r_8', 'D4_8', '|'])
    assert p.irregular == [4]
    assert p.notes[-1][1] == 4800


def test_written_key_meter_and_tail_are_preserved(tmp_path):
    p = E.Part(beats=6, beat_type=8, transpose=-2)
    p.read(['k2', 't2/4', 'D4_4.', 'r_4.', '|', 'rM', '|'])
    path = tmp_path / 'line.mid'
    p.save(path, 96)
    track = mido.MidiFile(path).tracks[0]
    meter = next(m for m in track if m.type == 'time_signature')
    assert (meter.numerator, meter.denominator) == (6, 8)
    assert next(m.key for m in track if m.type == 'key_signature') == 'C'
    assert next(m.note for m in track if m.type == 'note_on') == 60
    assert sum(m.time for m in track) == 2880


def test_two_close_staves_padded_but_separate():
    paper = np.full((160, 760), 255, dtype=np.uint8)
    for start in (8, 86):
        for dy in range(0, 41, 10):
            paper[start+dy:start+dy+2, 18:744] = 0
    crops = list(E.line_windows(paper))
    assert len(crops) == 2
    assert crops[0][1][-1] <= crops[1][1][1]
    for image, _, _ in crops:
        black = np.asarray(image) < 128
        assert black.sum(axis=1).astype(bool).sum() == 10
        assert not black[0].any() and not black[-1].any()
    assert list(E.line_windows(np.full((150, 900), 255, dtype=np.uint8))) == []


def test_input_is_grayscale_inverse_dynamic_width():
    class TinySession:
        def run(self, outputs, inputs):
            assert outputs == ['logp']
            img = inputs['img']
            assert img.shape == (1, 1, 128, 384) and img.dtype == np.float32
            assert img[0, 0, 10, 10] == 1 and img[0, 0, 10, -10] == 0
            return [np.log([[[.01, .99], [.89, .11]]])]
    paper = Image.new('L', (192, 64), 255)
    paper.paste(0, (0, 0, 96, 64))
    vocab = ['<blank>', 'D4_4']
    assert E.read_line(TinySession(), vocab, paper)[0][0] == 'D4_4'
    with pytest.raises(E.LineError):
        E.read_line(TinySession(), vocab, Image.new('L', (900, 8)))


def test_wrong_vocabulary_is_rejected_before_inference(tmp_path):
    pytest.importorskip('onnxruntime')
    (tmp_path / 'omrnet.onnx').write_bytes(b'')
    (tmp_path / 'omrnet_vocab.txt').write_text('bad\n', encoding='utf-8')
    with pytest.raises(E.LineError):
        E.load_model(tmp_path)


def test_scan_windows_fix_faint_small_staff_in_source_coordinates():
    scan = np.full((156, 270), 255, dtype=np.uint8)
    for start in (24, 88):
        for y in range(start, start + 15, 3):
            scan[y, 12:258] = 192
    scans = list(E.prepared_windows(scan, 1.6, 'auto'))
    assert len(scans) == 2
    for start, (image, box, staff) in zip((24, 88), scans):
        assert abs(staff[1] - start) <= 1
        assert box[0] <= 12 and box[2] >= 257 and box[1] < start < box[3] <= 156
        assert image.getextrema()[0] < 32


def test_blank_pages_skip_without_discarding_other_staves(tmp_path, monkeypatch):
    from types import SimpleNamespace
    monkeypatch.setattr(E, 'load_model', lambda folder: (None, []))
    monkeypatch.setattr(E, 'read_line', lambda *a: [('E4_4', .5, .96)])
    blank, music = tmp_path / 'blank.png', tmp_path / 'music.png'
    page = np.full((120, 720), 245, dtype=np.uint8)
    Image.fromarray(page).save(blank)
    for y in range(40, 81, 10):
        page[y:y+2, 16:693] = 0
    Image.fromarray(page).save(music)
    dest = tmp_path / 'score.mid'
    args = SimpleNamespace(inputs=[blank], notelia_dir='unused', tempo='auto', beats='auto',
                           prep='off', beat_type=4, line_margin=1.6, line_transpose=0, overlay=tmp_path)
    with pytest.raises(E.BlankPage, match='检测到空白页'):
        E.recognize(args, dest, lambda *_: None)
    assert not dest.exists()
    args.inputs = [music, blank, music]
    info = E.recognize(args, dest, lambda *_: None)
    assert info['notes'] == 2 and info['durationMs'] == 1000
    assert [n['page'] for n in info['lines']] == [1, 3]
    assert [n['notes'] for n in info['pageChecks']] == [1, 0, 1]
    assert info['pageChecks'][1]['issues'] == [{'code': 'empty-page'}]
    assert len(info['overlays']) == 3
    assert all(Path(p).is_file() for p in info['overlays'])
    # A damaged page with material on it must not masquerade as whitespace.
    page = np.full((420, 720), 245, dtype=np.uint8)
    page[25:40, 8:87] = 65
    Image.fromarray(page).save(music)
    args.inputs = [music]
    with pytest.raises(E.LineError, match='未识别到单声部'):
        E.recognize(args, dest, lambda *_: None)
