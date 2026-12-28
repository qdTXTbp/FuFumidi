"""Read-only holdouts. GeneralUser is opened here only, never by the trainer."""
from tiny_drum import ROOT, WEIGHTS, SR, NAMES, detect, predict, load_model
from drums import CLIP, example
from train import tally, TOLERANCE
import argparse
import hashlib
import json
import mmap
import platform
import struct
import numpy as np

BANK = ROOT.parents[1] / "renderer" / "vendor" / "soundfonts" / "GeneralUser.sf2"
BANK_HASH = "f45b6b4a68b6bf3d792fcbb6d7de24dc701a0f89c5900a21ef3aaece993b839a"
SYNTH_TEST = range(30000, 30064)
BANK_TEST = range(40000, 40064)


def bank_samples():
    """Isolated sample-level transfer check, not a full preset/SoundFont renderer."""
    from scipy.signal import resample_poly
    bank = [[], [], []]
    with BANK.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
        if hashlib.sha256(data).hexdigest() != BANK_HASH:
            raise ValueError("Evaluation requires the repository's GeneralUser GS 1.471 bank")
        # Pinning the file also pins the two SF2 chunk positions and sample names.
        pcm = data.find(b"sdta" + b"smpl") + 12
        table = data.rfind(b"shdr")
        count = struct.unpack_from("<I", data, table + 4)[0] // 46 - 1
        for idx in range(count):
            raw, start, end, _, _, rate = struct.unpack_from("<20s5I", data, table + 8 + idx * 46)
            name = raw.partition(b"\0")[0].decode("ascii", errors="replace").lower()
            if "kick" in name or "bass drum" in name:
                part = 0
            elif "snare" in name:
                part = 1
            elif "hi-hat" in name or "808 hat" in name or name == "ride bell" or (
                "cymbal" in name and "reverse" not in name
            ):
                part = 2
            else:
                continue
            raw_pcm = np.frombuffer(data, "<i2", end - start, pcm + 2 * start).astype(np.float32)
            audio = resample_poly(raw_pcm, SR, rate)
            bank[part].append(audio / max(1, np.max(np.abs(audio))))
    if not all(bank):
        raise ValueError("Expected all three percussion families")
    return bank


def isolated(bank):
    for part, sounds in enumerate(bank):
        for sound in sounds:
            pos = SR // 4
            yield np.pad(sound * .72, (pos, pos)), [(pos, part)]


def controls():
    yield np.zeros(CLIP, np.float32), []
    rng = np.random.default_rng(50000)
    for gain in [.002, .01, .08]:
        for _ in range(5):
            yield rng.standard_normal(CLIP, dtype=np.float32) * gain, []


def scores(counts):
    tp, fp, fn = map(int, counts)
    return {
        "tp": tp, "fp": fp, "fn": fn,
        "precision": round(tp / (tp + fp), 4) if tp + fp else None,
        "recall": round(tp / (tp + fn), 4) if tp + fn else None,
        "f1": round(2 * tp / (2 * tp + fp + fn), 4) if tp + fp + fn else None,
    }


def benchmark(model, examples):
    counts = np.zeros((3, 3), dtype=np.int64)
    offsets = []
    seconds = 0
    clips = 0
    for x, truth in examples:
        clips += 1
        seconds += len(x) / SR
        found = detect(predict(x, model), model["thresholds"])
        tally_clip, delta = tally(truth, found)
        counts += tally_clip
        offsets.extend(delta)
    return {
        "clips": clips, "seconds": round(seconds, 3),
        "overall": scores(counts.sum(axis=0)),
        "by_class": {name: scores(counts[i]) for i, name in enumerate(NAMES)},
        "median_abs_error_ms_matched": round(float(np.median(np.abs(offsets))), 3) if offsets else None,
    }


def evaluate(with_bank, baseline=False):
    path = WEIGHTS.with_name("baseline.npz") if baseline else WEIGHTS
    model = load_model(path)
    results = {}
    for name, held_tone, held_rhythm in [
        ("new_seeds", False, False), ("unseen_timbres", True, False),
        ("unseen_rhythm", False, True), ("both_unseen", True, True),
    ]:
        results[name] = benchmark(model, (example(seed, held_tone, held_rhythm) for seed in SYNTH_TEST))
    results["silence_and_noise"] = benchmark(model, controls())
    if not baseline:
        results["fresh_both"] = benchmark(model, (example(seed, True, True) for seed in range(60000, 60064)))
    report = {
        "python": platform.python_version(), "numpy": np.__version__,
        "weights_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "weights_bytes": path.stat().st_size,
        "trainable_parameters": sum(model[k].size for k in ("w1", "b1", "w2", "b2")),
        "thresholds": dict(zip(NAMES, map(lambda x: round(float(x), 2), model["thresholds"]))),
        "onset_tolerance_ms": TOLERANCE, "results": results,
    }
    if with_bank:
        import scipy
        bank = bank_samples()
        report["scipy"] = scipy.__version__
        report["generaluser_sha256"] = BANK_HASH
        report["sample_counts"] = dict(zip(NAMES, map(len, bank)))
        results["generaluser_isolated"] = benchmark(model, isolated(bank))
        results["generaluser_overlap"] = benchmark(
            model, (example(seed, held_rhythm=True, bank=bank) for seed in BANK_TEST)
        )
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--synthetic-only", action="store_true", help="No SoundFont or SciPy required")
    parser.add_argument("--baseline", action="store_true", help="Use the first training recipe's baseline.npz")
    parser.add_argument("--write-report", action="store_true", help="Update the local experiment metrics.json")
    args = parser.parse_args()
    report = evaluate(not args.synthetic_only, args.baseline)
    for name, row in report["results"].items():
        print(name, row["overall"], {k: v["f1"] for k, v in row["by_class"].items()})
    if args.write_report:
        report_name = "metrics-baseline.json" if args.baseline else "metrics.json"
        (ROOT / report_name).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
