"""Local FFmpeg media probe, trims, codecs and validated transcodes."""
import base64
import functools
import math
from pathlib import Path
import re
import subprocess
import tempfile

from format_base import AUDIO, VIDEO, MIB, check, number, option, progress, require_space, ConversionError

# Readers for local, self-contained media only. Do not open manifests, remote
# sub-resources, devices, image sequences or arbitrary protocol chains.
DEMUX = ("wav,flac,mp3,aac,ogg,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,aiff,"
         "ape,ac3,eac3,amr,au,caf,dts,dsf,flv,mpeg,mpegts,mpegvideo,opus,tta,wv,w64,"
         "srt,ass,webvtt")
ACODECS = dict(wav="pcm_s16le", flac="flac", mp3="libmp3lame", aac="aac", m4a="aac",
               ogg="libvorbis", opus="libopus")
VCODECS = dict(mp4="libx264", mkv="libx264", mov="libx264", webm="libvpx-vp9", avi="mpeg4", gif="gif")
HW = ("h264_nvenc", "h264_qsv", "h264_amf")
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)


@functools.lru_cache(maxsize=1)
def ffmpeg():
    from imageio_ffmpeg import get_ffmpeg_exe
    path = get_ffmpeg_exe()
    check(Path(path).is_file(), "ffmpegMissing")
    return str(Path(path).resolve())


def _base():
    return [ffmpeg(), "-nostdin", "-hide_banner", "-loglevel", "error", "-nostats",
            "-filter_threads", "2", "-filter_complex_threads", "2"]


def _input(file, before=()):
    return ["-protocol_whitelist", "file,pipe", "-format_whitelist", DEMUX,
            "-threads", "2", *before, "-i", str(file)]


def _run(args, timeout=35):
    return subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, creationflags=FLAGS, timeout=timeout, check=False)


@functools.lru_cache(maxsize=1)
def capabilities():
    result = _run([ffmpeg(), "-hide_banner", "-encoders"])
    encoders = set(re.findall(r"^\s*[VAS]\S{5}\s+([a-zA-Z0-9_-]+)\s", result.stdout.decode("utf-8", "replace"), re.M))
    return {"audio": [ext for ext, key in ACODECS.items() if key in encoders],
            "video": [ext for ext, key in VCODECS.items() if key in encoders],
            "hardware": [key for key in HW if key in encoders]}


def _stamp(text):
    match = re.search(r"Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)", text)
    return int(match[1])*3600 + int(match[2])*60 + float(match[3]) if match else 0


def media(file, poster=False):
    result = _run([ffmpeg(), "-hide_banner", "-nostdin", *_input(file)])
    text = result.stderr.decode("utf-8", "replace")
    duration = _stamp(text)
    tracks, visuals, captions = [], [], []
    # Metadata is intentionally omitted. Only measured numeric properties and
    # short codec identifiers are forwarded to the UI.
    for line in text.splitlines():
        stream = re.match(r"\s*Stream #0:\d+(?:\[.*?\])?(?:\([^)]*\))?: (Audio|Video|Subtitle): ([\w.-]+)", line)
        if not stream:
            continue
        info = {"codec": stream[2]}
        if stream[1] == "Audio":
            rate = re.search(r"(\d+) Hz", line)
            ch = re.search(r"Hz, ([^, (]+)", line)
            info.update(rate=int(rate[1]) if rate else 0, channels=(ch[1] if ch else "")[:20])
            tracks.append(info)
        elif stream[1] == "Video" and "attached pic" not in line:
            wh = re.search(r"(\d{1,5})x(\d{1,5})(?:[, \[]|$)", line)
            fps = re.search(r"([\d.]+) fps", line)
            info.update(width=int(wh[1]) if wh else 0, height=int(wh[2]) if wh else 0,
                        fps=float(fps[1]) if fps else 0)
            check(info["width"]*info["height"] <= 64_000_000, "pixelLimit")
            visuals.append(info)
        elif stream[1] == "Subtitle":
            captions.append(info)
    check(tracks or visuals, "noMedia")
    check(len(tracks)+len(visuals)+len(captions) <= 128, "tooMany")
    caps = capabilities()
    formats = (caps["video"] if visuals else []) + (caps["audio"] if tracks else [])
    data = {"kind": "video" if visuals else "audio", "duration": duration,
            "audio": tracks, "video": visuals, "subs": captions,
            "formats": formats, "cover": "attached pic" in text, "hardware": caps["hardware"]}
    if poster:
        try:
            if visuals:
                cmd = [*_input(file, ["-ss", str(min(.5, duration / 3))]), "-map", "0:V:0", "-an",
                       "-vf", "scale=720:400:force_original_aspect_ratio=decrease"]
            else:
                cmd = [*_input(file, ["-t", "24"]), "-filter_complex",
                       "[0:a:0]aformat=channel_layouts=mono,showwavespic=s=760x220:colors=0x70aaeb:scale=sqrt"]
            thumb = _run([*_base(), *cmd, "-frames:v", "1", "-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "pipe:1"], 14)
            if thumb.stdout.startswith(b"\xff\xd8") and len(thumb.stdout) <= MIB:
                data["preview"] = base64.b64encode(thumb.stdout).decode("ascii")
        except (OSError, subprocess.TimeoutExpired):
            pass
    return data


def _transcode(args, duration, callback):
    with tempfile.TemporaryFile() as log:
        cmd = [*_base(), "-progress", "pipe:1", *args]
        process = subprocess.Popen(cmd, stdout=subprocess.PIPE, stdin=subprocess.DEVNULL, stderr=log, creationflags=FLAGS)
        last = 0
        try:
            for line in process.stdout:
                if line.startswith(b"out_time_us=") and duration:
                    value = line.split(b"=", 1)[1].strip()
                    if value.isdigit():
                        now = min(.99, int(value)/1e6/duration)
                        if now > last+.004:
                            callback(now)
                            last = now
            code = process.wait()
        finally:
            process.stdout.close()
            if process.poll() is None:
                process.kill()
                process.wait()
        if code:
            log.seek(max(0, log.tell()-800))
            raise ConversionError("encode", log.read().decode("utf-8", "replace").strip()[-380:])


def audio_settings(fmt, p):
    codec = ACODECS[fmt]
    depth = option(p.get("depth"), (16, 24, 32), 16)
    rate = option(p.get("rate"), (0, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 192000), 0)
    channels = option(p.get("channels"), (0, 1, 2), 0)
    filters = []
    if p.get("denoise"):
        filters.append("afftdn=nf=-25:tn=1")
    lufs = p.get("loudness")
    if lufs:
        filters.append("loudnorm=I=%s:TP=-1.5:LRA=11" % number(lufs, -36, -5))
        rate = rate or 48000
    if fmt == "wav":
        codec = {16: "pcm_s16le", 24: "pcm_s24le", 32: "pcm_f32le"}[depth]
    opts = ["-c:a", codec]
    if fmt == "flac":
        opts += ["-sample_fmt", "s16" if depth == 16 else "s32", "-compression_level", "6"]
    if fmt not in ("wav", "flac"):
        bits = number(p.get("bitrate"), 32, 512, 192, integer=True)
        if fmt == "mp3":
            bits = min(320, bits)
            if rate and rate > 48000:
                rate = 48000
        if fmt == "ogg":
            # VBR avoids libvorbis rejecting high bitrates on low-rate mono.
            opts += ["-q:a", str(min(10, max(0, (bits-64)/25)))]
        else:
            opts += ["-b:a", str(bits)+"k"]
        if fmt == "opus":
            rate = rate if rate in (8000, 16000, 24000, 48000) else 48000
    if filters:
        opts += ["-af", ",".join(filters)]
    if rate:
        opts += ["-ar", str(rate)]
    if channels:
        opts += ["-ac", str(channels)]
    return opts


def video_settings(fmt, p, duration, hardware=None):
    filters = []
    rotate = option(p.get("rotate"), (0, 90, 180, 270), 0)
    if rotate:
        filters.append({90:"transpose=1", 180:"hflip,vflip", 270:"transpose=2"}[rotate])
    crop = p.get("crop")
    if crop:
        check(isinstance(crop, list) and len(crop) == 4, "invalid")
        x, y, w, h = [number(v, 0, 16384, integer=True) for v in crop]
        check(w >= 2 and h >= 2, "range")
        filters.append("crop=%s:%s:%s:%s" % (w, h, x, y))
    width = number(p.get("width"), 0, 7680, integer=True)
    height = number(p.get("height"), 0, 4320, integer=True)
    if width or height:
        check((width or 4) >= 2 and (height or 4) >= 2, "range")
        if width and height:
            filters.append("scale=%d:%d:force_original_aspect_ratio=decrease" % (width, height))
        else:
            filters.append("scale=%d:%d" % (width or -2, height or -2))
    if fmt == "gif":
        filters = ["fps=%d" % number(p.get("fps") or 15, 1, 50, integer=True), *filters]
        if not width and not height:
            filters.append("scale='min(iw,720)':-2")
        return ["-vf", ",".join(filters)+",split[a][b];[a]palettegen[p];[b][p]paletteuse", "-loop", "0", "-an"]
    filters.append("pad=ceil(iw/2)*2:ceil(ih/2)*2")
    fps = number(p.get("fps"), 0, 120, integer=True)
    if fps:
        filters.append("fps="+str(fps))
    codec = hardware or VCODECS[fmt]
    args = ["-vf", ",".join(filters), "-c:v", codec, "-pix_fmt", "yuv420p"]
    target = number(p.get("targetMB"), 0, 102400)
    crf = number(p.get("crf"), 14, 40, 22, integer=True)
    if target:
        check(duration > 0, "range")
        vb = int(target*MIB*8*.97/duration/1000) - (0 if p.get("mute") else int(p.get("bitrate") or 192))
        check(64 <= vb <= 300000, "sizeTarget")
        args += ["-b:v", str(vb)+"k", "-maxrate", str(vb*2)+"k", "-bufsize", str(vb*3)+"k"]
    elif codec == "h264_nvenc":
        args += ["-cq", str(crf)]
    elif hardware:
        args += ["-global_quality", str(crf)]
    elif codec == "mpeg4":
        args += ["-q:v", str(max(2, round((crf-10)/3)))]
    else:
        args += ["-crf", str(crf)]
        if fmt == "webm":
            args += ["-b:v", "0", "-row-mt", "1", "-deadline", "good", "-cpu-used", "4"]
    if codec == "libx264":
        args += ["-preset", "veryfast"]
    return args


def _plan(inputs, infos, output, p, start, duration, hardware):
    fmt = output.suffix[1:]
    video = fmt in VIDEO or fmt == "gif"
    meta = infos[0]
    join = p.get("operation") == "join"
    mux = p.get("operation") == "mux"
    subtitle = p.get("operation") == "subtitle"
    remux = p.get("operation") == "copy"
    check(fmt in meta["formats"], "unsupported")
    check(not join or 1 < len(inputs) <= 32, "multiple")
    check(not mux or len(inputs) == 2 and video and infos[1]["audio"], "multiple")
    check(not subtitle or len(inputs) == 2 and inputs[1].suffix.lower() in (".srt", ".vtt", ".ass"), "subtitle")
    check(not (mux or subtitle) or fmt in ("mp4","mkv","mov","webm"), "unsupported")
    check(not remux or fmt in VIDEO and not start and not p.get("end") and not p.get("split"), "copyRange")
    check(not join or not start and not p.get("end") and not p.get("split"), "joinRange")
    if fmt == "gif":
        check(0 < duration <= 90, "gifRange")
    audio = not video or (fmt != "gif" and not p.get("mute") and (len(meta["audio"]) or mux))
    vi = number(p.get("videoTrack"), 0, max(0, len(meta["video"])-1), integer=True)
    ai = number(p.get("audioTrack"), 0, max(0, len(meta["audio"])-1), integer=True)
    sub = number(p.get("subtitleTrack"), -1, len(meta["subs"])-1, -1, integer=True)
    check(not subtitle or sub < 0, "subtitle")
    args = []
    for src in inputs:
        args += _input(src, ["-ss", str(start)] if start else [])
    join_at = len(args)
    if join:
        check(fmt != "gif", "unsupported")
        streams = []
        for i, info in enumerate(infos):
            if video:
                check(info["video"] and vi < len(info["video"]), "incompatible")
                wh = meta["video"][vi]
                w, h = wh["width"]//2*2, wh["height"]//2*2
                check(w and h, "incompatible")
                streams.append("[%d:V:%d]scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts=PTS-STARTPTS[v%d]" %
                               (i,vi,w,h,w,h,i))
            if audio:
                check(info["audio"] and ai < len(info["audio"]), "incompatible")
                streams.append("[%d:a:%d]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS[a%d]" % (i,ai,i))
        pair = "".join(("[v%d]" % i if video else "")+("[a%d]" % i if audio else "") for i in range(len(inputs)))
        streams.append(pair+"concat=n=%d:v=%d:a=%d" % (len(inputs),bool(video),bool(audio)) +
                       ("[joinedV]" if video else "") + ("[joinedA]" if audio else ""))
    else:
        if video:
            args += ["-map", "0:V:"+str(vi)]
        if audio:
            args += ["-map", "1:a:0" if mux else "0:a:"+str(ai)]
        if not video and meta["cover"] and fmt in ("mp3","flac","m4a") and p.get("metadata", True):
            args += ["-map", "0:v:0?", "-c:v", "copy", "-disposition:v:0", "attached_pic"]
        if video and (subtitle or sub >= 0):
            check(fmt in ("mp4","mkv","mov","webm"), "subtitle")
            args += ["-map", "1:s:0" if subtitle else "0:s:"+str(sub),
                     "-c:s", "webvtt" if fmt == "webm" else "srt" if fmt == "mkv" else "mov_text"]
    if duration and not remux and (p.get("end") or p.get("split") or mux):
        args += ["-t", "%.6f" % duration]
    codecs = []
    if remux:
        codecs += ["-c:v", "copy", "-c:a", "copy"]
    else:
        if video:
            codecs += video_settings(fmt, p, duration, hardware)
        if audio:
            audio_fmt = ("opus" if fmt == "webm" else "mp3" if fmt == "avi" else "aac") if video else fmt
            codecs += audio_settings(audio_fmt, p)
    if join:
        for flag, letter, enabled in [("-vf","V",video),("-af","A",audio)]:
            if enabled:
                if flag in codecs:
                    idx = codecs.index(flag)
                    streams.append("[joined%s]%s[out%s]" % (letter, codecs[idx+1], letter))
                    del codecs[idx:idx+2]
                    args += ["-map", "[out%s]" % letter]
                else:
                    args += ["-map", "[joined%s]" % letter]
        args = args[:join_at] + ["-filter_complex", ";".join(streams)] + args[join_at:]
    args += codecs
    if fmt in ("mp4","m4a","mov"):
        args += ["-movflags", "+faststart"]
    args += ["-map_metadata", "0" if p.get("metadata", True) else "-1", "-map_chapters", "-1",
             "-threads", "2", "-n", str(output)]
    return args, bool(audio)


def _verify_av(output, expected, audio):
    check(output.is_file() and output.stat().st_size > 3, "verify")
    if output.suffix == ".gif":
        from PIL import Image
        with Image.open(output) as gif:
            check(gif.format == "GIF" and gif.n_frames > 0, "verify")
            gif.seek(gif.n_frames-1)
            gif.load()
        return
    info = media(output)
    video = output.suffix[1:] in VIDEO
    check(bool(info["video"]) == video and len(info["audio"]) == int(audio), "verify")
    if expected and info["duration"]:
        # Elementary AAC duration is estimated from the stream bitrate.
        tolerance = max(.45, expected*(.15 if output.suffix == ".aac" else .015))
        check(abs(expected-info["duration"]) <= tolerance, "duration")
    # Decode samples from both ends. Fast copy is still required to be readable.
    for end in (False, True) if info["duration"] > 2 else (False,):
        cmd = [*_base(), "-xerror", *_input(output, ["-ss", str(max(0, info["duration"]-1.0))] if end else []),
               "-t", "0.25", "-f", "null", "-"]
        check(_run(cmd).returncode == 0, "verify")


def convert(inputs, output_dir, fmt, params):
    p = dict(params)
    op = p.get("operation", "convert")
    check(op in ("convert","copy","join","mux","subtitle"), "invalid")
    check(len(inputs) > 0 and (len(inputs)==1 or op in ("join","mux","subtitle")), "invalid")
    infos = [media(file) for file in (inputs[:1] if op=="subtitle" else inputs)]
    total = sum(x["duration"] for x in infos) if op == "join" else infos[0]["duration"]
    start = number(p.get("start"), 0, 86400*7)
    end = number(p.get("end"), 0, 86400*7) or total
    check((not total or start < total and end <= total+.08) and (not end or start < end), "range")
    duration = (end - start) if end else 0
    split = number(p.get("split"), 0, 86400)
    check(not split or split >= .2 and duration > 0, "range")
    count = max(1, math.ceil(duration/split - 1e-7)) if split else 1
    check(count <= 256, "tooMany")
    hardware = option(p.get("hardware"), (*HW,"cpu"), "cpu")
    if hardware == "cpu" or fmt not in ("mp4", "mkv", "mov") or op == "copy":
        hardware = None
    require_space(output_dir, int(max(sum(f.stat().st_size for f in inputs) * .1,
                                      duration*192000*8 if fmt in ("wav","flac") else 0,
                                      number(p.get("targetMB"),0,102400)*MIB)))
    paths, warnings = [], []
    for i in range(count):
        pos = start + i*split
        seconds = min(split, end-pos) if split else duration
        out = output_dir/("output-%03d.%s" % (i+1,fmt))
        def show(frac):
            progress((i+frac*.94)/count)
        try:
            args, audio = _plan(inputs,infos,out,p,pos,seconds,hardware)
            _transcode(args,seconds,show)
            _verify_av(out,seconds,audio)
        except ConversionError as err:
            if not hardware or err.code not in ("encode","verify","duration"):
                raise
            warnings.append("cpuRetry")
            hardware = None
            out.unlink(missing_ok=True)  # Private staging directory, never the destination.
            args, audio = _plan(inputs,infos,out,p,pos,seconds,None)
            _transcode(args,seconds,show)
            _verify_av(out,seconds,audio)
        if p.get("targetMB") and abs(out.stat().st_size/p["targetMB"]/MIB-1) > .20:
            warnings.append("sizeEstimate")
        paths.append((out, "-%03d" % (i+1) if count > 1 else ""))
        progress((i+1)/count)
    return paths, warnings
