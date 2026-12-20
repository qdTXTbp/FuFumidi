"""Offline wiring check for FuFumidi. Outputs four fixed notes, no model or network."""
import argparse
import json
import struct
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", required=True, type=Path)
    parser.add_argument("--outdir", required=True, type=Path)
    args = parser.parse_args()
    job = json.loads(args.job.read_text(encoding="utf-8"))
    if (job.get("format"), job.get("kind"), job.get("operation")) != (
        "fufumidi-ai-job/v1", "midi", "generate"
    ):
        parser.error("This demo only tests prompt-to-MIDI wiring")
    track = bytearray()
    for pitch in (60, 64, 67, 69):
        track.extend((0, 0x90, pitch, 88, 0x83, 0x60, 0x80, pitch, 0))
    track.extend((0, 0xFF, 0x2F, 0))
    midi = struct.pack(">4sIHHH4sI", b"MThd", 6, 0, 1, 480, b"MTrk", len(track)) + track
    result = {"provider": "offline-example", "model": "fixed-notes",
              "files": [{"kind": "midi", "name": "example.mid"}]}
    with (args.outdir / "example.mid").open("xb") as output:
        output.write(midi)
    with (args.outdir / "result.json").open("x", encoding="utf-8") as output:
        json.dump(result, output)


if __name__ == "__main__":
    main()
