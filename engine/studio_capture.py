"""A dedicated PortAudio input process. The audio callback only fills a bounded PCM queue."""
from collections import deque
import argparse
import base64
import json
import os
from pathlib import Path
import sys
import threading
import time
import wave


def emit(kind, **fields):
    print("###" + kind, json.dumps(fields, ensure_ascii=True), flush=True)


def inputs(sd):
    rows = []
    hosts = sd.query_hostapis()
    for i, dev in enumerate(sd.query_devices()):
        api = hosts[dev["hostapi"]]["name"]
        if not dev["max_input_channels"] or api not in ("Windows WASAPI", "ASIO"):
            continue
        rows.append(dict(device=i, name=dev["name"], api=api,
                         channels=int(dev["max_input_channels"]), rate=int(dev["default_samplerate"])))
    return rows


def capture(sd, args):
    dev = next((d for d in inputs(sd) if d["device"] == args.device), None)
    if not dev or dev["name"] != args.name or dev["api"] != args.api or dev["channels"] < args.channels:
        raise ValueError("CAPTURE_DEVICE_CHANGED")
    target = Path(args.dest)
    if not target.is_absolute() or target.suffix.lower() != ".wav" or target.exists():
        raise ValueError("CAPTURE_DEST_EXISTS")
    cfg = dict(device=args.device, channels=args.channels, dtype="int16", samplerate=args.rate)
    if dev["api"] == "Windows WASAPI":
        cfg["extra_settings"] = sd.WasapiSettings(exclusive=args.exclusive)
    sd.check_input_settings(**cfg)
    stride = args.channels * 2
    frames_per_block = args.block
    available = deque(memoryview(bytearray(frames_per_block * stride)) for _ in range(128))
    filled = deque()
    stopping = threading.Event()
    lost = 0

    def read_commands():
        try:
            # Do not hold the buffered stdin lock during automatic shutdown.
            pending = b""
            while True:
                chunk = os.read(sys.stdin.fileno(), 256)
                if not chunk:
                    break
                *lines, pending = (pending + chunk).split(b"\n")
                if any(line.strip() == b"stop" for line in lines) or len(pending) > 1024:
                    break
        except OSError:
            pass
        finally:
            stopping.set()

    def collect(indata, frames, timing, status):
        nonlocal lost
        if status.input_overflow:
            lost += 1
        if frames != frames_per_block or not available:
            lost += 1
            return
        buf = available.popleft()
        buf[:] = indata
        filled.append(buf)

    threading.Thread(target=read_commands, daemon=True).start()
    count = 0
    next_event = 0.0
    limit = min(args.rate * 1800, (250 * 1024 * 1024) // stride)
    failure = ""
    peak = 0
    # Refuse overwrite even if another application created the destination since the dialog.
    with sd.RawInputStream(blocksize=args.block, latency="low", callback=collect, **cfg) as stream:
        if stopping.is_set():
            return dict(ok=False, canceled=True)
        with target.open("xb") as output, wave.open(output, "wb") as wav:
            wav.setparams((args.channels, 2, args.rate, 0, "NONE", "not compressed"))
            last = time.monotonic()
            try:
                while count < limit and not stopping.is_set():
                    if not filled:
                        if not stream.active or time.monotonic() - last > 3:
                            failure = "CAPTURE_INTERRUPTED"
                            break
                        time.sleep(.002)
                        continue
                    buf = filled.popleft()
                    wav.writeframesraw(buf)
                    count += frames_per_block
                    pcm = buf.cast("h")
                    peak = max(peak, max(pcm), -min(pcm))
                    available.append(buf)
                    last = time.monotonic()
                    if last >= next_event:
                        wav.writeframes(b"")
                        output.flush()
                        emit("PROG", frames=count, rate=args.rate, peak=peak / 32768,
                             dropped=lost, latencyMs=round(stream.latency * 1000, 2))
                        peak = 0
                        next_event = last + .1
            finally:
                try:
                    stream.stop()
                except Exception:
                    failure = "CAPTURE_INTERRUPTED"
                while filled and count < limit:
                    wav.writeframesraw(filled.popleft())
                    count += frames_per_block
    return dict(ok=count > 0, frames=count, rate=args.rate, full=count >= limit,
                dropped=lost, warning=failure, error="" if count else "CAPTURE_NO_FRAMES")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--list", action="store_true")
    parser.add_argument("--api", choices=["Windows WASAPI", "ASIO"])
    parser.add_argument("--device", type=int)
    parser.add_argument("--name64")
    parser.add_argument("--dest")
    parser.add_argument("--channels", type=int, choices=[1, 2])
    parser.add_argument("--rate", type=int, choices=[44100, 48000, 96000, 192000])
    parser.add_argument("--block", type=int, choices=[64, 128, 256, 512, 1024])
    parser.add_argument("--exclusive", action="store_true")
    args = parser.parse_args()
    if os.name != "nt":
        raise RuntimeError("CAPTURE_WINDOWS_ONLY")
    # Upgrades preserve the Python environment. Prefer the signed, unpacked capture
    # backend so an older environment does not need to be modified in place.
    backend = Path(__file__).resolve().parent / "vendor_capture"
    if backend.is_dir() and "SD_ENABLE_ASIO" not in os.environ:
        sys.path.insert(0, str(backend))
    import sounddevice as sd
    if args.list:
        return dict(ok=True, inputs=inputs(sd))
    args.name = base64.b64decode(args.name64).decode("utf8")
    return capture(sd, args)


if __name__ == "__main__":
    try:
        emit("RESULT", **main())
    except ImportError:
        emit("RESULT", ok=False, error="CAPTURE_UNAVAILABLE")
    except Exception as exc:
        emit("RESULT", ok=False, error=str(exc)[:300])
