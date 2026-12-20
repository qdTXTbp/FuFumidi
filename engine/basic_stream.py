"""Fixed-window ONNX adapter for the bundled Basic Pitch model.

The waveform is already decoded to a 22,050 Hz mono WAV. A model window
advances by 36,164 samples for 142 retained frames, not 86 frames/s.
Keep the sample clock throughout, even when the last window is partial.
"""
from bisect import bisect_left
import math

import numpy as np
import soundfile as sf

import pause_gate


def _activations(path, model, constants):
    size = constants.AUDIO_N_SAMPLES
    trim = 15
    pad = trim * constants.FFT_HOP
    stride = size - 2 * pad
    frames = constants.ANNOT_N_FRAMES - 2 * trim
    bins = {"note": constants.N_FREQ_BINS_NOTES, "onset": constants.N_FREQ_BINS_NOTES,
            "contour": constants.N_FREQ_BINS_CONTOURS}
    with sf.SoundFile(path) as src:
        if src.channels != 1 or src.samplerate != constants.AUDIO_SAMPLE_RATE:
            raise ValueError("Expected a decoded mono Basic Pitch WAV")
        samples = len(src)
        windows, tail = divmod(samples, stride)
        count = windows * frames + min(frames, (tail + constants.FFT_HOP - 1) // constants.FFT_HOP)
        # One sentinel for the end time of a note held to the end of file.
        output = {key: np.empty((count + 1, width), dtype=np.float32)
                  for key, width in bins.items()}
        window = np.zeros(size, dtype=np.float32)
        for start in range(0, samples, stride):
            pause_gate.wait()
            # Advance in place. Preserve the preceding and following context
            # without loading the complete waveform or concatenating tensors.
            if start:
                window[:2 * pad] = window[stride:]
            offset = 2 * pad if start else pad
            read = src.read(size - offset, dtype="float32", out=window[offset:])
            window[offset + len(read):] = 0
            result = model.predict(window.reshape(1, size, 1))
            first = start // stride * frames
            n = min(frames, count - first)
            for key, width in bins.items():
                data = result[key]
                if data.shape != (1, constants.ANNOT_N_FRAMES, width):
                    raise ValueError("Unexpected Basic Pitch output: " + key)
                output[key][first:first+n] = data[0, trim:trim+n]
        for data in output.values():
            data[count] = 0
        def time_at(frame):
            # Frames within a window advance by the FFT hop. The following
            # window starts on its original sample, not the rounded frame grid.
            block, offset = divmod(int(frame), frames)
            return min(samples, block * stride + offset * constants.FFT_HOP) / constants.AUDIO_SAMPLE_RATE
        return output, time_at


def _onsets(frames, raw):
    # The lesser of the one- and two-frame rises equals the rise above
    # the larger of the two previous frames. Reuse a single scratch matrix.
    if len(frames) <= 2:
        return raw
    inferred = np.zeros_like(frames)
    rise = inferred[2:]
    np.maximum(frames[:-2], frames[1:-1], out=rise)
    np.subtract(frames[2:], rise, out=rise)
    highest = rise.max()
    if highest <= 0:
        return raw
    np.multiply(rise, raw.max() / highest, out=rise)
    np.maximum(inferred, raw, out=inferred)
    return inferred


def _residual_notes(frames, events, threshold, minimum, offset, tolerance=11):
    """Recover sustained notes that lack an onset, strongest first.

    Suppression only removes energy. Rank eligible cells once, using row-major
    order to break ties, instead of scanning the entire song after each note.
    """
    energy = frames.copy()
    for start, end, pitch, _ in events:
        k = int(pitch) - offset
        energy[start:end, max(0, k-1):k+2] = 0
    flat = energy.reshape(-1)
    candidates = np.flatnonzero(flat > threshold)
    ranked = np.argsort(-flat[candidates], kind="stable")
    height, width = energy.shape

    def edge(center, key, step):
        # Don't consume the other pitches of a chord at its central frame.
        row = center + step
        quiet = 0
        while 0 < row < height - 1 and quiet < tolerance:
            quiet = quiet + 1 if energy[row, key] < threshold else 0
            row += step
        lo, hi = sorted((center + step, row))
        if step < 0:
            lo += 1
            hi += 1
        energy[lo:hi, max(key-1, 0):key+2] = 0
        return row - step * (quiet + 1)

    for idx in ranked:
        cell = int(candidates[idx])
        if flat[cell] == 0:
            continue
        row, key = divmod(cell, width)
        flat[cell] = 0
        right = edge(row, key, 1)
        left = edge(row, key, -1)
        if right - left > minimum:
            events.append((left, right, key + offset, frames[left:right, key].mean()))


def _filter_octaves(notes, raw_onsets, midi_offset):
    """Optional cleanup for weak upper octaves with the same attack.

    Keep strong octave doublings, independent attacks and longer releases.
    Preserve input ordering (which also determines bend track order).
    """
    by_pitch = {}
    for start, end, pitch, level in notes:
        by_pitch.setdefault(pitch, []).append((start, end, level))
    for lane in by_pitch.values():
        lane.sort()

    def shadow(start, end, pitch, level):
        lower = by_pitch.get(pitch - 12, ())
        i = bisect_left(lower, (start - 3,))
        while i < len(lower) and lower[i][0] <= start + 3:
            _, release, strength = lower[i]
            if end <= release + 3 and level < 0.72 * strength:
                # A quiet upper key can still have a distinct hammer attack.
                # Check model onsets, not inferred rises from the sustain.
                col = int(pitch) - midi_offset
                return raw_onsets[max(0, start - 3):start + 4, col].max() < .8
            i += 1
        return False

    return [n for n in notes if not shadow(*n)]


def decode(path, model, *, onset_threshold, frame_threshold, minimum_note_length,
           minimum_frequency, maximum_frequency, melodia_trick, multiple_pitch_bends,
           midi_tempo, suppress_octaves=False):
    from basic_pitch import constants as cfg, note_creation as notes

    result, time_at = _activations(path, model, cfg)
    frames, raw = result.pop("note"), result.pop("onset")
    if minimum_frequency or maximum_frequency:
        # Limit in MIDI space before inferring onsets. Negative Python slice
        # indices would otherwise mask the high end for sub-piano cutoffs.
        def index(hz):
            return 69 + 12 * math.log2(hz / 440) - notes.MIDI_OFFSET
        low = max(0, math.ceil(index(minimum_frequency))) if minimum_frequency else 0
        high = max(0, math.floor(index(maximum_frequency)) + 1) if maximum_frequency else frames.shape[1]
        for data in (frames, raw):
            data[:, :low] = 0
            data[:, high:] = 0
    events = []
    if len(frames) > 2:
        minimum = round(minimum_note_length * .001 * cfg.AUDIO_SAMPLE_RATE / cfg.FFT_HOP)
        events = notes.output_to_notes_polyphonic(
            frames, _onsets(frames, raw), onset_thresh=onset_threshold, frame_thresh=frame_threshold,
            min_note_len=minimum, infer_onsets=False,
            min_freq=None, max_freq=None, melodia_trick=False)
        if melodia_trick:
            _residual_notes(frames, events, max(0., frame_threshold), minimum, notes.MIDI_OFFSET)
    del frames
    if suppress_octaves:
        events = _filter_octaves(events, raw, notes.MIDI_OFFSET)
    # Remember only true local peaks. Inferred rises in a sustain are not
    # evidence of a new attack. Keep the exact window clock used by the MIDI.
    attacks = set()
    for start, _, pitch, _ in events:
        col = pitch - notes.MIDI_OFFSET
        if 0 < start < len(raw) - 1:
            peak = float(raw[start, col])
            if peak >= .8 and peak > raw[start - 1, col] and peak > raw[start + 1, col]:
                attacks.add((time_at(start), pitch))
    del raw
    bends = notes.get_pitch_bends(result.pop("contour"), events)
    timed = [(time_at(start), time_at(end), pitch, level, bend)
             for start, end, pitch, level, bend in bends]
    midi = notes.note_events_to_midi(timed, multiple_pitch_bends, midi_tempo)
    for track in midi.instruments:
        for note in track.notes:
            if (note.start, note.pitch) in attacks:
                note._basic_attack = True
    return None, midi, timed
