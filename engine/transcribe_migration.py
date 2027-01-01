"""7.8.6 model retirement. Executed at settings/CLI boundaries only."""
OLD_PRESET = "Basic Pitch · 最优"
REMOVED = frozenset(("basic", "basicpitch", "spotifybasicpitch"))
INCOMPATIBLE = frozenset((
    "onset_threshold", "frame_threshold", "minimum_note_length", "min_note_length",
    "minimum_frequency", "maximum_frequency", "max_freq", "min_freq", "no_melodia",
    "melodia_trick", "melodia", "suppress_octaves", "multiple_pitch_bends", "basic_device",
))


def legacy(value):
    return "".join(ch for ch in str(value or "").lower() if ch not in "_- ") in REMOVED


def normalize_model(params, log=None):
    p = dict(params)
    if legacy(p.get("model")):
        if log:
            log("[迁移] 旧通用模型已下线，改用 Dettato。旧模型的阈值、音域和弯音不再生效。")
        if p.get("basic_device") == "cpu":
            p["device"] = "cpu"
        p = {key: value for key, value in p.items() if key not in INCOMPATIBLE}
        p.update(model="dettato", dettato_parts="adaptive")
    if not p.get("model"):
        p["model"] = "dettato"
    return p


def migrate_presets(data):
    presets = data.get("presets") or {}
    for row in presets.values():
        if not isinstance(row, dict) or row.get("mode") != "universal":
            continue
        params = row.get("params")
        if isinstance(params, dict) and (legacy(params.get("model")) or not params.get("model")):
            row["previous_786"] = params
            row["params"] = normalize_model(dict(params, model=params.get("model") or "basic"))
    if data.get("hidden_builtins"):
        data["hidden_builtins"] = [v for v in data["hidden_builtins"] if v != OLD_PRESET]
    if OLD_PRESET not in presets:
        if data.get("last_used") == OLD_PRESET:
            data["last_used"] = "Dettato"
        if data.get("order"):
            data["order"] = list(dict.fromkeys("Dettato" if x == OLD_PRESET else x for x in data["order"]))
    bindings = data.get("model_preset") or {}
    for key in list(bindings):
        name = bindings[key]
        if legacy(key):
            data.setdefault("previous_bindings_786", {})[key] = bindings.pop(key)
            if name in presets and presets[name].get("previous_786") is not None:
                bindings.setdefault("dettato", name)
        elif name == OLD_PRESET and name not in presets:
            bindings.pop(key)
