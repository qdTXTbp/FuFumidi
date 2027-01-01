"""Local, label-first transcription comparisons. No network or application state."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import secrets
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine"))
from eval_quality import instrument_report, load_midi, ONSET_TOL  # noqa: E402


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024*1024):
            h.update(chunk)
    return h.hexdigest()


def reference(file, audio, independent=False):
    truth = json.loads(file.read_text("utf-8"))
    if truth.get("source") != "synthetic-probes" and not independent:
        raise ValueError("Only use independent annotations and authorised local audio. Confirm --independent.")
    if not str(truth.get("license") or "").strip() or truth.get("sha256") != digest(audio):
        raise ValueError("Missing usage terms or incorrect source SHA256")
    if not truth.get("notes"):
        raise ValueError("No independent reference events")
    for n in truth["notes"]:
        for field, minimum, maximum in (("pitch",0,127), ("program",0,127), ("channel",0,15),
                                       ("velocity",1,127), ("bank",0,16383)):
            x = n.get(field, 0 if field=="bank" else None)
            if type(x) is not int or not minimum <= x <= maximum:
                raise ValueError("Invalid reference field " + field)
        if not 0 <= n["start"] < n["end"] < math.inf:
            raise ValueError("Invalid reference interval")
    for p in truth.get("pedal", []):
        if (not 0 <= p["time"] < math.inf or type(p.get("channel")) is not int or
                not 0 <= p["channel"] <= 15 or type(p["value"]) is not int or not 0 <= p["value"] <= 127):
            raise ValueError("Invalid pedal event")
    return truth


def score(file, audio, candidates, independent=False):
    truth = reference(file, audio, independent)
    report = {
        "reference": {k:truth[k] for k in ("split","license","source","sha256","dependencies") if k in truth},
        "referenceSha256":digest(file), "metricSha256":digest(ROOT/"engine"/"eval_quality.py"),
        "onsetToleranceSeconds":ONSET_TOL, "predictions":{}, "listenerResults":None,
    }
    for name, path in candidates:
        if not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", name) or name in report["predictions"]:
            raise ValueError("Each candidate needs a unique, plain label")
        if path.suffix.lower() not in (".mid", ".midi") or path.resolve()==audio.resolve():
            raise ValueError("Prediction must be a different, local MIDI file")
        midi = load_midi(path)
        report["predictions"][name] = {
            "sha256":digest(path), "metrics":instrument_report(truth,midi),
            "parts":sorted({(n["track"],n["channel"],n["bank"],n["program"]) for n in midi["notes"]}),
        }
    return report


def blind(candidates, directory):
    # Local, random identifiers. Keep the key outside the listener directory.
    # Remove text labels, not CC, port, tempo, bank, program or note events.
    import mido
    if len(candidates)<2:
        raise ValueError("Need at least two outputs to prepare a listening trial")
    directory.mkdir(parents=True,exist_ok=False)
    listener = directory/"listener"
    listener.mkdir()
    rows, mapping = [], {}
    order=list(candidates)
    secrets.SystemRandom().shuffle(order)
    for name, path in order:
        code=secrets.token_hex(6)
        seq=mido.MidiFile(path)
        for tr in seq.tracks:
            carry=0
            keep=[]
            for msg in tr:
                if msg.is_meta and msg.type in ("track_name","instrument_name","text","marker","cue_marker"):
                    carry+=msg.time
                else:
                    msg.time+=carry
                    carry=0
                    keep.append(msg)
            tr[:]=keep
        seq.save(str(listener/(code+".mid")))
        mapping[code] = name
        rows.append(dict(code=code, timbre=None, weakPart=None, missed=None, phantom=None, comment=None))
    (directory/"private-key.json").write_text(json.dumps(mapping,indent=2)+"\n","utf-8")
    (listener/"score.json").write_text(json.dumps({"sf2_sha256":None,"scores":rows},indent=2)+"\n","utf-8")


def main():
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--reference", type=Path, required=True)
    cli.add_argument("--audio", type=Path, required=True)
    cli.add_argument("--independent", action="store_true", help="I have rights to use the audio and the annotation is independent")
    cli.add_argument("--pred", action="append", required=True, metavar="ID=FILE.mid")
    cli.add_argument("--blind", type=Path, help="Prepare local listener copies in a new directory")
    cli.add_argument("--out", type=Path, required=True)
    args=cli.parse_args()
    candidates=[]
    for entry in args.pred:
        name, sep, path=entry.partition("=")
        if not sep or not path:
            cli.error("Expected --pred ID=FILE.mid")
        candidates.append((name,Path(path)))
    report=score(args.reference,args.audio,candidates,args.independent)
    with args.out.open("x", encoding="utf-8") as f:
        json.dump(report,f,ensure_ascii=False,allow_nan=False,indent=2)
        f.write("\n")
    if args.blind:
        blind(candidates,args.blind)


if __name__=="__main__":
    main()
