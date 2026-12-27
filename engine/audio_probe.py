"""音频时长探测：不把整个文件读进内存（1.4GB 的 flac 解码进渲染进程会卡死界面）。

用法：python audio_probe.py <file> [<file>...]
输出：###RESULT {"ok": true, "seconds": 1234.5}（多文件时为 {"ok":true,"items":[...]}）
"""
import json
import os
import re
import subprocess
import sys

DUR = re.compile(r"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)")


def ffmpeg_exe():
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"


def probe(path):
    try:
        r = subprocess.run([ffmpeg_exe(), "-hide_banner", "-i", path], capture_output=True,
                           text=True, errors="ignore", timeout=120)
        m = DUR.search(r.stderr or "")
        if not m:
            return {"ok": False, "error": (r.stderr or "")[-200:]}
        sec = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
        result = {"ok": True, "seconds": sec}
        audio = re.search(r"Audio:[^\r\n]*?,\s*(\d+)\s*Hz,\s*([^,\r\n]+)", r.stderr or "")
        if audio:
            result["sampleRate"] = int(audio.group(1))
            layout = audio.group(2).strip().lower()
            channels = {"mono": 1, "stereo": 2, "quad": 4}.get(layout)
            numeric = re.match(r"(\d+)(?:\.(\d+))?", layout)
            if not channels and numeric:
                channels = int(numeric[1]) + int(numeric[2] or 0)
            if channels and 0 < channels <= 64:
                result["channels"] = channels
        return result
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)[:200]}


class PauseDetector:
    # 20 ms RMS, -40 dBFS. Keep only the longest 256 pauses, never the decoded file.
    def __init__(self):
        self.offset = 0
        self.since = None
        self.pauses = []
        self.tail = b''

    def flush(self):
        import heapq
        if self.since is not None and self.offset - self.since >= 18:
            item = (self.offset - self.since, -self.since)
            if len(self.pauses) < 256:
                heapq.heappush(self.pauses, item)
            else:
                heapq.heappushpop(self.pauses, item)
        self.since = None

    def push(self, chunk):
        import numpy as np
        data = self.tail + chunk
        size = len(data) // 320 * 320
        self.tail = data[size:]
        frames = np.frombuffer(data, dtype='<i2', count=size // 2).reshape(-1, 160).astype('float32')
        quiet = (frames * frames).mean(axis=1) <= (32768 * 0.01) ** 2
        for silent in quiet:
            if silent and self.since is None:
                self.since = self.offset
            elif not silent and self.since is not None:
                self.flush()
            self.offset += 1

    def result(self):
        self.flush()
        return sorted([[-start / 50, (length - start) / 50] for length, start in self.pauses])


def waveform(path, seconds, columns=960, analysis=None):
    """Stream a mono proxy in bounded chunks. Return at most one peak per column."""
    from array import array
    import hashlib
    digest = hashlib.sha256()
    pauses = PauseDetector()
    samples = max(1, round(seconds * 8000))
    peaks = [0] * columns
    cmd = [ffmpeg_exe(), '-nostdin', '-v', 'error', '-i', path, '-map', '0:a:0',
           '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1']
    index = 0
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        try:
            for block in iter(lambda: process.stdout.read(65536), b''):
                if analysis is not None:
                    digest.update(block)
                    pauses.push(block)
                values = array('h', block)
                if sys.byteorder == 'big':
                    values.byteswap()
                pos = 0
                while pos < len(values):
                    col = min(columns - 1, index * columns // samples)
                    boundary = ((col + 1) * samples + columns - 1) // columns
                    take = min(len(values) - pos, boundary - index) if col < columns - 1 else len(values) - pos
                    section = values[pos:pos + take]
                    peaks[col] = max(peaks[col], abs(min(section)), abs(max(section)))
                    index += take
                    pos += take
        finally:
            if process.poll() is None and not process.stdout.closed:
                process.stdout.close()
        if process.wait() != 0 or not index:
            raise ValueError('无法生成波形')
    if analysis is not None:
        analysis.update(fingerprint=digest.hexdigest(), pauses=pauses.result(), seconds=index / 8000)
    return [round(v / 32768, 4) for v in peaks]


def stem_wav(source, target):
    """只取第一条音轨。原采样率和声道，流式写入未占用的暂存路径。"""
    if os.path.lexists(target):
        raise FileExistsError(target)
    subprocess.run([ffmpeg_exe(), '-nostdin', '-v', 'error', '-xerror', '-n',
                    '-i', source, '-map', '0:a:0', '-map_metadata', '-1',
                    '-vn', '-c:a', 'pcm_f32le', '-f', 'wav', target],
                   check=True, timeout=1150, stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def preview_clip(source, target, start):
    """Bound the decode even for long video, multichannel and lossless sources."""
    if not 0 <= start <= 86400 or os.path.lexists(target) or not os.path.isfile(source):
        raise ValueError("无法生成试听")
    subprocess.run([ffmpeg_exe(), '-nostdin', '-v', 'error', '-n',
                    '-protocol_whitelist', 'file,pipe', '-ss', str(start), '-i', source,
                    '-map', '0:a:0', '-t', '15', '-map_metadata', '-1', '-vn',
                    '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', '-f', 'wav', target],
                   check=True, timeout=22, stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main():
    files = sys.argv[1:]
    if len(files) == 4 and files[0] == '--preview':
        try:
            preview_clip(files[1], files[2], float(files[3]))
            result = {'ok': True}
        except (OSError, ValueError, subprocess.SubprocessError):
            result = {'ok': False, 'error': '无法生成试听'}
        print('###RESULT ' + json.dumps(result))
        return
    if len(files) == 3 and files[0] == '--stem-wav':
        try:
            stem_wav(files[1], files[2])
            result = {'ok': True}
        except (OSError, subprocess.SubprocessError):
            result = {'ok': False, 'error': '伴奏解码失败，请检查源文件和磁盘空间'}
        print('###RESULT ' + json.dumps(result))
        return
    if len(files) == 2 and files[0] == '--waveform':
        result = probe(files[1])
        if result.get('ok'):
            try:
                result['peaks'] = waveform(files[1], result['seconds'], analysis=result)
            except (OSError, ValueError, ImportError) as error:
                result['error'] = str(error)[:200]
        print('###RESULT ' + json.dumps(result))
        return
    if not files:
        print("###RESULT " + json.dumps({"ok": False, "error": "缺少文件参数"}))
        return
    if len(files) == 1:
        print("###RESULT " + json.dumps(probe(files[0]), ensure_ascii=False))
        return
    print("###RESULT " + json.dumps({"ok": True, "items": [dict(probe(f), file=f) for f in files]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
