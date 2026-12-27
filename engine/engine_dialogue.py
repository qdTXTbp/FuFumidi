"""Private, local GPT-SoVITS Fabric worker. Spawned by main/dialogue.js.

No daemon, HTTP listener or external API. The parent owns all paths and
terminates this worker on cancellation, project shutdown or idle timeout.
"""
import contextlib
import json
import os
from pathlib import Path
import sys


def load_model(profile):
    """Use Fabric's safe loader and environment without changing its preferences."""
    base = Path.cwd()
    sys.path[:0] = [str(base), str(base / 'GPT_SoVITS')]
    from GPT_SoVITS.TTS_infer_pack import TTS as api
    import sv
    import torch

    cuda = profile["device"] == "cuda" and torch.cuda.is_available()
    params = {
        "version": profile["version"], "device": "cuda:0" if cuda else "cpu",
        "is_half": cuda, "t2s_weights_path": profile["gpt"],
        "vits_weights_path": profile["sovits"], "bert_base_path": profile["bert"],
        "cnhuhbert_base_path": profile["hubert"],
    }
    cfg = api.TTS_Config({"custom": params})
    version = profile["version"]
    if version not in cfg.default_configs:
        raise ValueError("unsupported version")
    cfg.configs_path = str(Path(profile["directory"]) / 'worker.yaml')
    cfg.save_configs = lambda *args, **kwargs: None
    cfg.default_configs[version]["vits_weights_path"] = profile["base"]
    if profile.get("speaker"):
        sv.sv_path = profile["speaker"]
    if profile.get("vocoder"):
        # Fabric constructs this filename from cwd. Redirect only that named
        # dependency to the verified resource, with its safe loader unchanged.
        original = api.safe_torch_load
        vocoder = profile["vocoder"]
        expected = base / "GPT_SoVITS" / "pretrained_models" / Path(vocoder).parent.name / "vocoder.pth"

        def load_asset(file, *args, **kwargs):
            if isinstance(file, (str, os.PathLike)) and Path(file) == expected:
                file = vocoder
            return original(file, *args, **kwargs)

        api.safe_torch_load = load_asset
    model = api.TTS(cfg)
    return model, ("cuda" if cuda else "cpu")


def synthesize(model, cfg, line, output):
    import numpy as np
    import soundfile as sf

    inputs = {
        "text": line, "text_lang": cfg["language"], "prompt_lang": cfg["promptLanguage"],
        "ref_audio_path": cfg["reference"], "prompt_text": cfg["prompt"],
        "speed_factor": cfg["speed"], "text_split_method": "cut5",
        "fragment_interval": 0.18, "batch_size": 1, "seed": cfg["seed"],
        "sample_steps": cfg["steps"], "parallel_infer": True,
        "return_fragment": False, "streaming_mode": False,
    }
    # Validate the entire generator before reporting success. Some upstream
    # failure paths yield silence before raising the actual exception.
    blocks = []
    rate = total = 0
    for sr, wave in model.run(inputs):
        if not (8000 <= sr <= 96000) or (rate and rate != sr):
            raise ValueError("sample rate")
        rate = int(sr)
        x = np.asarray(wave).squeeze()
        total += x.size
        if x.ndim != 1 or total > 300 * rate or not np.isfinite(x).all():
            raise ValueError("invalid signal")
        if x.dtype == np.int16:
            x = x.astype(np.float32) / 32768
        elif x.dtype.kind != "f":
            raise ValueError("invalid sample format")
        blocks.append(x)
    if not blocks or total < rate // 20:
        raise ValueError("no speech")
    samples = np.concatenate(blocks)
    peak = float(np.max(np.abs(samples)))
    if peak < 0.0001:
        raise ValueError("no speech")
    # Preserve loudness across the utterance. No per-segment normalisation.
    if peak > .98:
        samples = samples * (.98 / peak)
    fade = min(len(samples) // 2, round(rate * .002))
    ramp = np.linspace(0., 1., fade, dtype=np.float32)
    samples[:fade] *= ramp
    samples[-fade:] *= ramp[::-1]
    # Never replace an existing render.
    with output.open("xb") as handle:
        sf.write(handle, samples, rate, format="WAV", subtype="PCM_16")


def serve(reader, writer):
    def send(event, **fields):
        writer.write("@@FUFU " + json.dumps({"phase": event, **fields}, ensure_ascii=True) + "\n")
        writer.flush()

    phase = "engine"
    try:
        profile = json.loads(reader.readline())
        folder = Path(profile["directory"]).resolve(strict=True)
        model, device = load_model(profile)
        send("loaded", device=device)
        for raw in reader:
            phase = "synthesis"
            request = json.loads(raw)
            for index, item in enumerate(request["lines"]):
                name = item["name"]
                if Path(name).name != name or not name.endswith(".wav") or not name[:-4].isalnum():
                    raise ValueError("invalid destination")
                send("running", index=index)
                synthesize(model, request, item["text"], folder / name)
                send("ready", index=index)
            send("done")
    except (BrokenPipeError, EOFError):
        return 0
    except Exception as error:
        # Do not forward input prompts, filesystem paths or third-party logs.
        message = str(error).lower()
        if "out of memory" in message or isinstance(error, MemoryError):
            phase = "memory"
        elif "weights only" in message or "unpickl" in message:
            phase = "weights"
        elif isinstance(error, FileNotFoundError):
            phase = "missing"
        elif "no speech" in message:
            phase = "silence"
        send("error", code=phase)
        return 1
    return 0


if __name__ == "__main__":
    os.environ.update(TORCH_FORCE_WEIGHTS_ONLY_LOAD="1", HF_HUB_OFFLINE="1",
                      TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                      TOKENIZERS_PARALLELISM="false")
    pipe = sys.stdout
    with open(os.devnull, "w", encoding="utf-8") as sink:
        with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            raise SystemExit(serve(sys.stdin, pipe))
