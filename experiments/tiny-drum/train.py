"""Rebuild tiny-drum.npz from a deterministic synthetic training split."""
from tiny_drum import HOP, INPUT, SR, WEIGHTS, forward, features, detect, predict
from drums import CLIP, NAMES, example, background
import argparse
import numpy as np

TRAIN = range(10000, 10256)
NEGATIVE = range(11000, 11032)
DEV = range(20000, 20032)
EPOCHS = 22
BATCH = 256
WIDTH = 48
TOLERANCE = 32  # milliseconds


def tally(truth, found, tolerance=TOLERANCE):
    """One-to-one ordered event matching, independently for each instrument."""
    table = np.zeros((3, 3), dtype=np.int64)
    offsets = []
    for p in range(3):
        ref = [t for t, k in truth if k == p]
        est = [t for t, k in found if k == p]
        i = j = tp = 0
        while i < len(ref) and j < len(est):
            d = est[j] - ref[i]
            if abs(d) * 1000 <= tolerance * SR:
                offsets.append(d * 1000 / SR)
                tp += 1
                i += 1
                j += 1
            elif d < 0:
                j += 1
            else:
                i += 1
        table[p] = tp, len(est) - tp, len(ref) - tp
    return table, offsets


def training_set(augment):
    n = CLIP // HOP
    count_clips = len(TRAIN) + (len(NEGATIVE) if augment else 0)
    x = np.empty((count_clips * n, INPUT), np.float32)
    y = np.zeros((len(x), 3), np.float32)
    count = 0
    for i, seed in enumerate(TRAIN):
        audio, truth = example(seed, augment=augment)
        x[i * n:(i + 1) * n] = features(audio)
        for pos, p in truth:
            idx = round(pos / HOP)
            y[i * n + idx - 2:i * n + idx + 3, p] = [.12, .72, 1, .72, .12]
            count += 1
    if augment:
        for i, seed in enumerate(NEGATIVE, len(TRAIN)):
            x[i * n:(i + 1) * n] = features(background(seed))
    print(f"{count} training events, {len(x)} frames", flush=True)
    return x, y


def train(augment=True):
    rng = np.random.default_rng(782)
    x, y = training_set(augment)
    mean = x.mean(axis=0)
    x -= mean
    std = np.maximum(x.std(axis=0), .15)
    x /= std
    params = {
        "w1": rng.normal(0, np.sqrt(2 / INPUT), (INPUT, WIDTH)).astype(np.float32),
        "b1": np.zeros(WIDTH, np.float32),
        "w2": rng.normal(0, .1, (WIDTH, 3)).astype(np.float32),
        "b2": np.full(3, -2.5, np.float32),
    }
    m = {k: np.zeros_like(a) for k, a in params.items()}
    v = {k: np.zeros_like(a) for k, a in params.items()}
    step = 0
    for epoch in range(EPOCHS):
        rate = .003 * (.14 + .86 * (1 - epoch / EPOCHS))
        for idx in rng.permutation(len(x)).reshape(-1, BATCH):
            xb, yb = x[idx], y[idx]
            hidden, pred = forward(xb, params)
            # Weighted binary cross entropy for sparse, overlapping hits.
            dz = (pred - yb) * (1 + 6 * yb) / BATCH
            dh = (dz @ params["w2"].T) * (hidden > 0)
            grads = {"w1": xb.T @ dh, "b1": dh.sum(axis=0),
                     "w2": hidden.T @ dz, "b2": dz.sum(axis=0)}
            step += 1
            for name, g in grads.items():
                m[name] = .9 * m[name] + .1 * g
                v[name] = .999 * v[name] + .001 * g ** 2
                scale = rate * np.sqrt(1 - .999 ** step) / (1 - .9 ** step)
                params[name] -= scale * m[name] / (np.sqrt(v[name]) + 1e-8)
    params.update(mean=mean, std=std)
    return params


def choose_thresholds(model):
    # Thresholds are picked exclusively on the independent in-family dev set.
    grid = np.arange(10, 86, 5, dtype=np.float32) / 100
    totals = np.zeros((len(grid), 3, 3), np.int64)
    for seed in DEV:
        x, truth = example(seed)
        scores = predict(x, model)
        for idx, cutoff in enumerate(grid):
            totals[idx] += tally(truth, detect(scores, [cutoff] * 3))[0]
    tp, fp, fn = totals.transpose(2, 0, 1)
    f1 = 2 * tp / np.maximum(1, 2 * tp + fp + fn)
    return grid[f1.argmax(axis=0)]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", action="store_true", help="Rebuild the first, unaugmented baseline")
    args = parser.parse_args()
    output = WEIGHTS.with_name("baseline.npz") if args.baseline else WEIGHTS
    model = train(augment=not args.baseline)
    model["thresholds"] = choose_thresholds(model)
    np.savez_compressed(output, **model)
    print("Thresholds", dict(zip(NAMES, model["thresholds"])))
    print("Trainable parameters", sum(model[k].size for k in ("w1", "b1", "w2", "b2")))
    print("Saved", output.name, output.stat().st_size, "bytes")
