"""Check one isolated attack at the last MuScriptor block boundary.

The decoder reads five-second blocks. Its tie prelude can classify a new
attack at the very first frame as a continuation. Only re-check when a
quiet gap and the recording corroborate an otherwise empty final block.
"""
import math
import os
import tempfile


def _probe(source, offset, previous):
    import numpy as np
    import soundfile as sf

    with sf.SoundFile(source) as f:
        rate = f.samplerate
        duration = len(f) / rate
        # Stay in the unpadded source time base throughout this check.
        boundary = math.floor((duration + offset) / 5) * 5 - offset
        if boundary < 1 or duration - boundary < .10 or previous >= boundary - .18:
            return None
        center = round(boundary * rate)
        width = round(.08 * rate)
        f.seek(center - 3 * width)
        check = f.read(4 * width, dtype="float32", always_2d=True)
        if len(check) != 4 * width or not np.isfinite(check).all():
            return None
        power = np.mean(check ** 2, axis=1)
        floor = float(power[:2 * width].mean())
        onset = float(power[3 * width:].mean())
        if onset < max(1e-6, floor * 64):
            return None
        # Reject ongoing notes, even if their release was missing from MIDI.
        if power[2 * width:2 * width + width // 2].mean() > onset * .05:
            return None
        start = center - rate
        f.seek(start)
        audio = f.read(min(5 * rate, len(f) - start), dtype="float32", always_2d=True)
        return start / rate, boundary, duration, rate, audio


def guarded_tail(events, source, offset, infer, log=None):
    """Pass through the original stream, never rewriting or copying a song."""
    previous = 0.0
    highest = -1
    for event in events:
        if hasattr(event, "start_time"):
            previous = max(previous, event.start_time)
            highest = max(highest, getattr(event, "index", -1))
        elif hasattr(event, "end_time"):
            previous = max(previous, event.end_time)
        yield event
    if highest < 0:
        return
    try:
        sample = _probe(source, offset, previous)
        if not sample:
            return
        import soundfile as sf
        from dataclasses import replace
        start, boundary, duration, rate, audio = sample
        pairs = {}
        with tempfile.TemporaryDirectory(prefix="fu-ending-") as directory:
            clip = os.path.join(directory, "ending.wav")
            sf.write(clip, audio, rate, subtype="FLOAT")
            for end in infer(clip):
                on = getattr(end, "start_event", None)
                if on is None:
                    continue
                at = start + on.start_time
                stop = min(duration, start + end.end_time)
                if not (abs(at - boundary) <= .045 and at > previous and stop - at >= .03):
                    continue
                key = (on.instrument, on.pitch)
                if key in pairs:
                    continue
                # Copy to keep the local decoder's own note references intact.
                high = highest + len(pairs) + 1
                new = replace(on, start_time=at, index=high)
                pairs[key] = (new, replace(end, end_time=stop, start_event=new))
        if pairs and log:
            log("[复核] 尾段换窗确认 %d 个起音" % len(pairs))
    except (InterruptedError, KeyboardInterrupt):
        raise
    except Exception as exc:
        # Optional evidence must never invalidate the main transcription.
        if log:
            log("[复核] 尾段换窗未完成，保留主结果 · " + type(exc).__name__)
        return
    for pair in pairs.values():
        yield from pair
