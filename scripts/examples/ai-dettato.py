"""Offline Dettato adapter. Add FuFumidi engine/ to PYTHONPATH."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'engine'))


def transcribe(audio, output, args):
    from engine import transcribe as convert
    convert(str(audio), str(output), mode="universal", params={"model": "dettato", "auto_bpm": True})
    return "Dettato", "2.0.1"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", type=Path, required=True)
    parser.add_argument("--outdir", type=Path, required=True)
    args = parser.parse_args()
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
