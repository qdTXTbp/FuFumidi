"""CPU-only 3-class percussion onset detector. 8 ms hops, 64 ms context per side."""
import os
for key in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
    os.environ[key] = "2"
os.environ["CUDA_VISIBLE_DEVICES"] = "-1"

import argparse
from pathlib import Path
import numpy as np
from drums import HOP, SR, WINDOW, GM, NAMES

ROOT = Path(__file__).resolve().parent
WEIGHTS = ROOT / "tiny-drum.npz"
HANN = np.hanning(WINDOW).astype(np.float32)
BANDS = np.array([0, 3, 5, 7, 10, 14, 19, 26, 35, 46, 60, 78, 101, 130, 166, 211])
OFFSETS = np.array([-6, -3, -1, 0, 1, 3, 6])
INPUT = (len(OFFSETS) + 1) * len(BANDS) + 1
HALO = 6 + WINDOW // (2 * HOP)


def features(x):
    """Low-band resolution for drums, wider upper bands for noise and cymbals."""
    count = (len(x) + HOP - 1) // HOP
    padded = np.pad(x, WINDOW // 2)
    frames = np.lib.stride_tricks.sliding_window_view(padded, WINDOW)[::HOP][:count]
    spectrum = np.fft.rfft(frames * HANN, axis=1)
    energy = np.add.reduceat(np.abs(spectrum) ** 2, BANDS, axis=1) / WINDOW ** 2
    db = (10 * np.log10(energy + 1e-12)).astype(np.float32)
    patch = db[(np.arange(count)[:, None] + OFFSETS).clip(0, count - 1)]
    peak = patch.max(axis=(1, 2))[:, None]
    contrast = np.maximum(-3, (patch.reshape(count, -1) - peak) / 20)
    flux = ((patch[:, 4] - patch[:, 2]) / 20).clip(-2, 2)
    return np.column_stack((contrast, flux, (peak + 33) / 30))


def forward(x, model):
    h = np.maximum(x @ model["w1"] + model["b1"], 0)
    score = h @ model["w2"] + model["b2"]
    return h, 1 / (1 + np.exp(-score.clip(-24, 24)))


def predict(x, model):
    # Chunk with context around both boundaries so adjacent chunks agree.
    n = (len(x) + HOP - 1) // HOP
    prob = np.empty((n, 3), np.float32)
    for idx in range(0, n, 512):
        start, stop = max(0, idx - HALO), min(n, idx + 512)
        f = features(x[start * HOP:(stop + HALO) * HOP])[idx - start:stop - start]
        prob[idx:stop] = forward((f - model["mean"]) / model["std"], model)[1]
    return prob


def detect(prob, thresholds):
    """Independent peak picking permits simultaneous notes on different drums."""
    if not len(prob):
        return []
    events = []
    for part, threshold in enumerate(thresholds):
        p = prob[:, part]
        middle = np.flatnonzero((p >= threshold) & (p > np.r_[-1, p[:-1]])
                                & (p >= np.r_[p[1:], -1]))
        suppressed = np.zeros(len(p), dtype=bool)
        for i in middle[np.argsort(-p[middle], kind="stable")]:
            if not suppressed[i]:
                events.append((int(i * HOP), part))
                suppressed[max(0, i - 5):i + 6] = True
    return sorted(events)


def export_midi(events, x, path):
    """Standard MIDI, channel 10. At 120 BPM with 500 PPQ, each tick is 1 ms."""
    import mido
    midi = mido.MidiFile(type=0, ticks_per_beat=500)
    track = midi.add_track()
    track.append(mido.MetaMessage("set_tempo", tempo=500000))
    edge = []
    for pos, part in events:
        tick = round(pos * 1000 / SR)
        area = x[max(0, pos - HOP):pos + HOP * 4]
        level = float(np.sqrt(np.mean(area ** 2)))
        velocity = int(np.clip(round(115 + 26 * np.log10(level + 1e-5)), 1, 127))
        edge.extend([(tick, GM[part], velocity), (tick + 32, GM[part], 0)])
    last = 0
    for tick, note, velocity in sorted(edge):
        track.append(mido.Message("note_on" if velocity else "note_off", channel=9,
                                  note=note, velocity=velocity, time=tick - last))
        last = tick
    with Path(path).open("xb") as out:
        midi.save(file=out)


def read_audio(path):
    import soundfile as sf
    x, rate = sf.read(path, dtype="float32", always_2d=True)
    x = x.mean(axis=1)
    if rate != SR:
        from scipy.signal import resample_poly
        x = resample_poly(x, SR, rate)
    if not len(x) or not np.isfinite(x).all():
        raise ValueError("Expected non-empty, finite audio")
    return x


def load_model(path=WEIGHTS):
    with np.load(path, allow_pickle=False) as saved:
        return dict(saved)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path, help="New MIDI file (will not overwrite)")
    args = parser.parse_args()
    song = read_audio(args.input)
    network = load_model()
    notes = detect(predict(song, network), network["thresholds"])
    export_midi(notes, song, args.output)
    print({name: sum(p == part for _, p in notes) for part, name in enumerate(NAMES)})
