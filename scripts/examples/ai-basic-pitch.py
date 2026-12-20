"""Offline transcription adapter for FuFumidi's fufumidi-ai-job/v1 protocol.

Uses the ONNX weights installed with basic-pitch. No shell, prompt execution,
downloads or network services. Point a Python environment with basic-pitch and
onnxruntime at this script. See docs/ai-workflows-710.md for a command example.
"""
import argparse
import json
from pathlib import Path


def transcribe(audio, output, args):
    from basic_pitch import ICASSP_2022_MODEL_PATH
    from basic_pitch.inference import predict

    package_model = Path(ICASSP_2022_MODEL_PATH)
    candidates = [package_model, package_model.with_name("nmp.onnx")]
    model = next((p for p in candidates if p.suffix == ".onnx" and p.is_file()), None)
    if model is None:
        raise RuntimeError("Install the basic-pitch ONNX weights before running this adapter")
    _, midi, _ = predict(
        str(audio), model, midi_tempo=args.tempo,
        onset_threshold=args.onset, frame_threshold=args.frame,
    )
    if not any(track.notes for track in midi.instruments):
        raise ValueError("No notes detected")
    midi.write(str(output))
    return "Basic Pitch", model.name


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", type=Path, required=True)
    parser.add_argument("--outdir", type=Path, required=True)
    parser.add_argument("--tempo", type=float, default=120)
    parser.add_argument("--onset", type=float, default=0.5)
    parser.add_argument("--frame", type=float, default=0.3)
    args = parser.parse_args()
    if not (20 <= args.tempo <= 400 and 0 < args.onset <= 1 and 0 < args.frame <= 1):
        parser.error("Invalid tempo or detection threshold")
    job = json.loads(args.job.read_text(encoding="utf-8"))
    if (job.get("format") != "fufumidi-ai-job/v1" or job.get("operation") != "transcribe"
            or job.get("kind") != "midi" or job.get("input", {}).get("type") != "audio"):
        parser.error("This adapter accepts audio transcription jobs only")
    source = Path(job["input"]["path"]).resolve(strict=True)
    if (source.parent != args.job.resolve().parent or not source.is_file()
            or source.stat().st_size != job["input"]["bytes"]):
        parser.error("Expected the private audio copy alongside job.json")
    output = args.outdir / "transcription.mid"
    provider, model = transcribe(source, output, args)
    result = {"provider": provider, "model": model,
              "files": [{"kind": "midi", "name": output.name}]}
    (args.outdir / "result.json").write_text(json.dumps(result), encoding="utf-8")


if __name__ == "__main__":
    main()
