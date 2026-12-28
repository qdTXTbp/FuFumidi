"""Original random drum pulses; no recordings or MIDI files used for fitting."""
import numpy as np

SR = 16_000
HOP = 128
WINDOW = 512
NAMES = ("kick", "snare", "cymbal")
GM = (36, 38, 42)
CLIP = 320 * HOP
T = np.arange(SR, dtype=np.float32) / SR


def pulse(rng, part, held=False):
    """Synthesise one 16 kHz hit. Held-out variants use separate envelopes."""
    u = rng.uniform
    t = T[:SR // 2] if part != 2 else T
    noise = rng.standard_normal(len(t), dtype=np.float32)
    tau = 2 * np.pi
    if part == 0:
        f, sweep, lag = u(39, 88), u(52, 220), u(.007, .031)
        if held:
            # Linear pitch slide with a second, slightly detuned membrane.
            z = np.minimum(t, lag * 2)
            phase = tau * (f * t + sweep * z * (1 - z / (4 * lag)))
            body = np.sin(phase) + .22 * np.sin(1.92 * phase)
        else:
            phase = tau * (f * t + sweep * lag * (1 - np.exp(-t / lag)))
            body = np.tanh(u(.75, 2.4) * np.sin(phase + u(0, 3)))
        hit = body * np.exp(-t / u(.038, .135))
        hit += u(.01, .28) * noise * np.exp(-t / u(.001, .008))
    elif part == 1:
        f = u(137, 289)
        shell = np.sin(tau * f * t + u(0, 2)) + .38 * np.sin(tau * f * 1.55 * t)
        if held:
            shell += .5 * np.sin(tau * (f * t + 1 - np.exp(-t / .02)))
            noise = (noise + np.roll(noise, 2)) * (.8 + .2 * np.cos(tau * 88 * t))
        else:
            noise += u(-.57, .87) * np.roll(noise, 1)
        hit = shell * np.exp(-t / u(.012, .074))
        hit += u(.21, 1.11) * noise * np.exp(-t / u(.029, .118))
    else:
        # High-pass noise and inharmonic ringing. Several envelopes cover
        # short closed hats and longer open/cymbal attacks under one label.
        edge = noise - np.roll(noise, 1)
        if held:
            ring = np.sign(np.sin(tau * u(2860, 6350) * t))
            edge = edge + .53 * np.roll(edge, 3) + .4 * ring
        else:
            edge -= u(.02, .97) * np.roll(edge, 1)
            edge += u(.01, .62) * np.sin(tau * u(3350, 7710) * t)
        hit = edge * np.exp(-t / rng.choice([u(.012, .06), u(.09, .31)]))
    hit *= 1 - np.exp(-t / u(.00008, .0014))
    return hit / max(1e-6, np.max(np.abs(hit)))


def metallic(rng):
    """Training augmentation: change the spectral colour and tail of a cymbal."""
    u = rng.uniform
    spectrum = np.fft.rfft(rng.standard_normal(SR))
    f = np.fft.rfftfreq(SR, 1 / SR)
    width, resonance = u(380, 1850), u(2100, 6900)
    profile = (f / (u(1100, 2400) + f)) ** u(1.5, 3.6)
    profile *= .27 + np.exp(-.5 * ((f - resonance) / width) ** 2)
    hit = np.fft.irfft(spectrum * profile)
    hit *= (1 - np.exp(-T / u(.0002, .006))) * np.exp(-T / u(.025, .38))
    return (hit / max(1e-6, np.max(np.abs(hit)))).astype(np.float32)


def background(seed):
    """Unlabelled noise, independent of the evaluation silence/noise sequences."""
    rng = np.random.default_rng(seed)
    x = rng.standard_normal(CLIP, dtype=np.float32)
    x[1:] += rng.uniform(-.95, .95) * x[:-1]
    return x * rng.uniform(.001, .115)


def schedule(rng, held):
    """No imported phrases. Training is aperiodic. Test uses swung subdivisions."""
    pos = rng.integers(800, 2440)
    period = rng.uniform(.089, .162)
    step = 0
    events = []
    while pos < CLIP - 1280:
        if not held or rng.random() > .13:
            parts = [int(rng.integers(3))]
            if rng.random() < .29:
                parts.append((parts[0] + int(rng.integers(1, 3))) % 3)
            events.extend((int(pos), p) for p in sorted(parts))
        if held:
            gap = period * ((2 / 3) if step % 2 else (4 / 3)) + rng.uniform(-.004, .004)
        else:
            gap = rng.uniform(.064, .216)
        pos += round(gap * SR)
        step += 1
    return events


def example(seed, held_tone=False, held_rhythm=False, bank=None, augment=False):
    # Independent generators keep the labels, gain and noise paired between
    # alternate timbres, even when synthesis consumes different random draws.
    seq, kit, mix = [np.random.default_rng(s) for s in np.random.SeedSequence(seed).spawn(3)]
    events = schedule(seq, held_rhythm)
    if bank is None:
        samples = [pulse(kit, p, held_tone) for p in range(3)]
        if augment and kit.random() < .55:
            samples[2] = metallic(kit)
    else:
        samples = [notes[kit.integers(len(notes))] for notes in bank]
    x = mix.standard_normal(CLIP, dtype=np.float32) * mix.uniform(.0001, .005)
    for pos, part in events:
        hit = samples[part][:CLIP - pos]
        x[pos:pos + len(hit)] += hit * mix.uniform(.3, 1)
    # A quiet reflection and gain variation approximate room and input changes.
    delay = mix.integers(150, 690)
    x[delay:] += mix.uniform(0, .14) * x[:-delay]
    x *= mix.uniform(.18, .98) / max(1e-6, np.max(np.abs(x)))
    return x, events
