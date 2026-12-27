# -*- coding: utf-8 -*-
r"""ONNX 会话与**张量缓存** —— 照搬
`OpenUtau.Core/Util/Onnx.cs`（`getInferenceSession` / `VerifyInputNames`）与
`OpenUtau.Core/DiffSinger/DiffSingerCache.cs`（:13-215）。

## ★ `VerifyInputNames`（`Onnx.cs:190-207`）是**双向严格比对**
模型有而我们没给 → 抛；我们给了而模型没有 → 也抛。上游靠它抓「声库 `dsconfig` 的
`use*Embed` 与 onnx 签名不匹配」。**必须保留** —— 否则错配会退化成 onnxruntime 的
`Invalid rank for input` 这类难以定位的形状错误。

## ★ 缓存的字节布局（照搬 `DiffSingerCache`）

**算键**（:22-32）：
```
BinaryWriter:
    Write(identifier)                       # ulong 小端 8 字节（模型字节的 XXH64）
    foreach (v in inputs.OrderBy(Name, InvariantCulture))   # ★ 按名字排序
        SerializeNamedOnnxValue(v)
hash = XXH64.DigestOf(全部字节);  filename = $"ds-{hash:x16}.tensorcache"
```

**写文件**（:72-83）：`Write("TENSORCACHE")` → `Write(int32 count)` → 逐个序列化。
**读文件**（:35-60）：先校验 header（不符 → 抛 `InvalidDataException`），
反序列化异常时 `Delete()` 并返回 None（**不抛给调用方**）。

**张量序列化**（:174-198）：
```
Write(name)      # BinaryWriter.Write(string) = 7-bit varint 长度 + UTF-8（不是 4 字节）
Write((int)dtype)# TensorElementType
Write(rank)      # int32
Write(每个 dim)  # int32
Write(size)      # int32
Write(原始字节)  # Buffer.BlockCopy（小端原样）
```
★ 字符串张量是**逐元素** `Write(string)`（:186-189），不走 BlockCopy。

★ `identifier` 是**模型字节的 hash**（`singer.acousticHash` / `vocoder.hash`），
  与输入张量**分开** → 换模型自动失效、输入不变时键不变。
"""

import os
import struct
import threading
from collections import OrderedDict
from typing import Dict, List, Optional, Sequence, Tuple

from . import RenderError

#: ★ 按 **device 字符串**缓存 —— 以前只存一个全局值，于是第一次用 auto 解析出 CUDA 之后，
#: 后面所有 cpu 请求都被悄悄当成 CUDA（--device cpu 形同虚设）。
_PROVIDERS: Dict[str, List[str]] = {}

#: `DiffSingerCache.cs:14`
FORMAT_HEADER = 'TENSORCACHE'

#: ★ ORT 的 `TensorElementType` 数值 == onnx `TensorProto.DataType`（ORT 按它实现）。
#:   这些值是**从 onnx 权威读出来的**，不是记忆 —— 写错会导致与上游缓存
#:   **互不兼容**且静默（两边都觉得自己对）。
_DTYPE = {
    'float32': 1, 'uint8': 2, 'int8': 3, 'uint16': 4, 'int16': 5,
    'int32': 6, 'int64': 7, 'bool': 9, 'float16': 10, 'float64': 11,
    'uint32': 12, 'uint64': 13,
}
_DTYPE_NAME = {v: k for k, v in _DTYPE.items()}


# ---------------------------------------------------------------- provider

def resolve_providers(device: str = 'auto') -> List[str]:
    """`auto/cuda/dml/cpu` → onnxruntime provider 列表（GPU 不可用时降级 CPU）。

    ★ 结果**去重保序** —— 重复列同一个 provider 会触发
      `UserWarning: Duplicate provider 'CPUExecutionProvider' encountered`
      （实测踩过 :105-106）。
    """
    key = str(device).lower()
    if key in _PROVIDERS:
        return list(_PROVIDERS[key])
    try:
        import onnxruntime as ort
    except ImportError:
        raise RenderError('缺少 onnxruntime，无法渲染')
    avail = set(ort.get_available_providers())
    cpu = 'CPUExecutionProvider'
    cuda, dml = 'CUDAExecutionProvider', 'DmlExecutionProvider'
    choices = {'auto': (cuda, dml), 'cuda': (cuda,), 'dml': (dml,), 'cpu': ()}
    gpu = next((ep for ep in choices.get(key, ()) if ep in avail), None)
    out = [gpu, cpu] if gpu else [cpu]
    _PROVIDERS[key] = out
    return list(out)


class RenderProviders(list):
    '''一次渲染共享的会话偏好与实际后端记录，诊断状态不写入全局会话。'''

    def __init__(self, device):
        super().__init__(resolve_providers(device))
        self.requested = str(device).lower()
        self.stages = {}
        self.cpu_only = set()
        self.lock = threading.Lock()

    def record(self, label, session):
        active = session.get_providers()
        if active:
            with self.lock:
                self.stages.setdefault(label, set()).add(active[0])

    def report(self):
        with self.lock:
            stages = {k: sorted(v) for k, v in self.stages.items()}
        active = sorted({ep for names in stages.values() for ep in names})
        reason = None
        if self.requested in ('cuda', 'dml') and self[0] == 'CPUExecutionProvider':
            reason = 'unavailable'
        elif self[0] != 'CPUExecutionProvider' and 'CPUExecutionProvider' in active:
            reason = 'runtime' if self.cpu_only else 'initialization'
        return {'requested': self.requested, 'provider': active[0] if len(active) == 1 else None,
                'providers': active, 'stages': stages, 'fallbackReason': reason}


# ---------------------------------------------------------------- 会话

#: 会话缓存容量 —— 一首歌同时用到最多 5 个模型（linguistic/dur/variance/acoustic/vocoder），
#: 留一倍余量给「换个声库再唱一遍」。
MAX_CACHED_SESSIONS = 8

#: `(realpath, size, mtime_ns, providers)` → InferenceSession，**LRU**（OrderedDict 头部最旧）
_SESSION_CACHE: 'OrderedDict[tuple, object]' = OrderedDict()
_SESSION_LOCK = threading.RLock()
_SESSION_STATS = {'hit': 0, 'miss': 0, 'evict': 0}

# ------------------------------------------------------------------ DirectML 串行区
#
# ★ 上游 799ba8de（PR #2494，2026-10-13 移植）：**Windows 的 DirectML 版 ONNX Runtime
#   在「会话创建 / Run / 释放」三者重叠时会原生杀进程**（0xC0000005，没有托管异常，
#   抓不到也记不下）。上游在 RTX 2070 + onnxruntime 1.23.0 + DirectML 1.15.4 上复现：
#   同一会话**并发 Run**、Run 期间建会话、Run 期间释放会话 —— 三种都在几秒内死。
#   上游明确写了「**只有创建并发是安全的**」，所以崩溃要的是**重叠**。
#
# ★ 本文件原先的注释写着「ORT 的 InferenceSession.Run 是线程安全的」—— 那条假设
#   **对 CPU provider 成立、对 DirectML 不成立**（正是 PR #2494 推翻的）。
#
# ★ 与 C# 的差异（决定移植范围）：C# 那边是 FreeMemory **显式 Dispose()** 掉原生会话，
#   于是「Run 期间被释放」是真会发生的；Python 里 run_session **持着局部引用**，
#   引用计数不会让它在调用中途被回收，而本包也没有任何显式释放。
#   所以这里**只**需要挡住「并发 Run」与「Run 期间建会话」这两条 —— 释放那条不成立。
_DML_LOCK = threading.RLock()
#: 一旦用过 DirectML 就**一直**加锁（上游 review 的修正）：只看当前 providers 的话，
#: 偏好切到 CPU 而 DML 会话还缓存着时，锁会退化成空操作，同样的崩溃只是藏在一次偏好切换后面。
#: 从没用过 DirectML 的进程依然走空操作 —— **纯 CPU 用户不付任何代价**。
_DML_EVER_USED = False


def _uses_dml(providers) -> bool:
    return any('Dml' in str(p) for p in (providers or ()))


class _DmlScope:
    """DirectML 串行区：用过 DML 就进锁，否则空操作。"""

    __slots__ = ('_held',)

    def __enter__(self):
        # ★ 是否持锁必须在**进入时定死**，退出时不能重读 _DML_EVER_USED：
        #   否则「进入时是 False、退出前被别的线程置 True」会去 release 一把
        #   从未 acquire 的 RLock，直接抛 RuntimeError。
        self._held = _DML_EVER_USED
        if self._held:
            _DML_LOCK.acquire()
        return self

    def __exit__(self, *exc):
        if self._held:
            _DML_LOCK.release()
        return False


def dml_scope(providers=None):
    """进入 DirectML 串行区；providers 非空时先记下「用过 DML」。

    锁序固定为 DmlLock -> SessionLock，与上游一致（make_session 里两层嵌套）。
    """
    global _DML_EVER_USED
    if providers is not None and _uses_dml(providers):
        _DML_EVER_USED = True
    return _DmlScope()


def dml_serialization_engaged() -> bool:
    """诊断用：DirectML 串行锁是否已启用。"""
    return _DML_EVER_USED


def _model_key(model_path: str, providers: Sequence[str]):
    """缓存键：**真实路径 + 文件大小 + mtime_ns + provider 列表**。

    ★ 带 size/mtime 是为了「同一个路径换了模型文件」自动失效；
      realpath 是为了同一个模型经不同路径（相对路径/symlink）访问时命中同一条。
    """
    real = os.path.realpath(model_path)
    st = os.stat(real)
    return (real, int(st.st_size), int(st.st_mtime_ns), tuple(providers))


def session_cache_enabled() -> bool:
    """`FUFUMIDI_DS_SESSION_CACHE=0` 可关掉（排查「换了模型却没生效」时用）。"""
    raw = os.environ.get('FUFUMIDI_DS_SESSION_CACHE', '1').strip().lower()
    return raw not in ('0', 'false', 'no', 'off')


def clear_session_cache() -> None:
    """清空会话缓存**并把统计归零**（测试与「声库被替换」路径用）。

    ★ 统计也要归零：跑整套测试时进程是共用的，别的用例建过的会话会留在计数里，
      只清缓存不清计数会让「建了一次就复用」这类断言看到 hit/miss 是上一轮的累计值。
    """
    from .phrase_preview import clear_preview_cache
    clear_preview_cache()
    with dml_scope(), _SESSION_LOCK:
        _SESSION_CACHE.clear()
        for k in _SESSION_STATS:
            _SESSION_STATS[k] = 0


def session_cache_info() -> Dict[str, int]:
    """缓存统计（诊断用：命中率 = hit / (hit + miss)）。"""
    with _SESSION_LOCK:
        info = dict(_SESSION_STATS)
        info['size'] = len(_SESSION_CACHE)
        return info


def verify_input_names(session, feeds: Dict[str, object]) -> None:
    """对应 `Onnx.VerifyInputNames`（:190-207）—— 双向严格比对，缺/多都抛。"""
    want = {i.name for i in session.get_inputs()}
    have = set(feeds)
    missing = sorted(want - have)
    unexpected = sorted(have - want)
    if missing or unexpected:
        if 'spk_embed' in missing or 'spk' in missing:
            raise RenderError(
                '多说话人模型缺少 spk_embed 输入，请检查声库配置中的 speakers、'
                '嵌入维度和对应的 .emb 文件。')
        raise RenderError(
            '模型输入不匹配 —— 缺少 %s / 多余 %s。'
            '请检查声库 dsconfig.yaml 的 use*Embed 开关是否与 onnx 签名一致。'
            % (missing or '无', unexpected or '无'))


def _make_session_uncached(model_path: str, providers: Sequence[str]):
    """真的去建会话（`Onnx.getInferenceSession` 的原样：失败且没指定 CPU 时退回 CPU）。"""
    import onnxruntime as ort
    if not os.path.isfile(model_path):
        raise RenderError('找不到模型：%s' % model_path)
    from engine_gpu import onnx_options, onnx_devices
    cpu = 'CPUExecutionProvider'
    preferred = providers[0] if providers else cpu
    # Keep multiple sessions resident without starting a large pool for each one.
    threads = max(1, min(4, os.cpu_count() or 1))
    try:
        return ort.InferenceSession(model_path, onnx_options(ort, preferred, threads),
                                    providers=onnx_devices(providers))
    except Exception:
        if preferred == cpu:
            raise
        return ort.InferenceSession(model_path, onnx_options(ort, cpu, threads), providers=[cpu])


def make_session(model_path: str, providers: Sequence[str]):
    """建立 `InferenceSession`（对应 `Onnx.getInferenceSession`）—— **带进程内会话缓存**。

    ★ 为什么必须缓存：建会话要把整个 onnx **重新解析计算图 + 分配权重**
      （acoustic 200MB+，实测一次 3~8 秒），而会话本身**无状态**
      （ORT 的 `InferenceSession.Run` 是线程安全的）。以前每句、每个模型都新建一次 ——
      一首 600+ 音符的歌，光建会话就是几分钟，表现为「整首一次渲染一直不出结果」
      （只好把歌切成 <=140 音符的小段绕开）。
      上游 C# 也是把 `InferenceSession` memo 在歌手对象上（`Onnx.cs:170-186`）。
    """
    if not session_cache_enabled():
        with dml_scope(providers):
            return _make_session_uncached(model_path, providers)
    key = _model_key(model_path, providers)
    # 锁序 DmlLock -> SessionLock（与上游一致）：建会话本身在 DML 下也会和 Run 撞
    with dml_scope(providers), _SESSION_LOCK:
        hit = _SESSION_CACHE.get(key)
        if hit is not None:
            _SESSION_CACHE.move_to_end(key)
            _SESSION_STATS['hit'] += 1
            return hit
        _SESSION_STATS['miss'] += 1
        # ★ 锁内建会话：并发时只解析一次模型 —— 重复解析既慢，又白占几 GB 内存
        sess = _make_session_uncached(model_path, providers)
        _SESSION_CACHE[key] = sess
        while len(_SESSION_CACHE) > max(1, int(MAX_CACHED_SESSIONS)):
            _SESSION_CACHE.popitem(last=False)
            _SESSION_STATS['evict'] += 1
        return sess


# ---------------------------------------------------------------- 字节流

def _write_string(buf: bytearray, s: str) -> None:
    """C# `BinaryWriter.Write(string)`：**7-bit varint 长度 + UTF-8**（不是 4 字节长度）。"""
    data = s.encode('utf-8')
    n = len(data)
    while n >= 0x80:
        buf.append((n & 0x7F) | 0x80)
        n >>= 7
    buf.append(n)
    buf.extend(data)


def _read_string(f) -> str:
    """C# `BinaryReader.ReadString()` 的 7-bit varint 长度 + UTF-8。"""
    n = 0
    shift = 0
    while True:
        b = f.read(1)
        if not b:
            raise EOFError('缓存文件意外结束（读字符串长度）')
        b = b[0]
        n |= (b & 0x7F) << shift
        if not (b & 0x80):
            break
        shift += 7
    return f.read(n).decode('utf-8')


def _serialize_value(buf: bytearray, name: str, arr) -> None:
    """对应 `SerializeNamedOnnxValue` + `SerializeTensor`（:87-198）。"""
    import numpy as np
    a = np.ascontiguousarray(arr)
    key = a.dtype.name
    if key not in _DTYPE:
        raise RenderError('tensorcache 不支持 dtype %r（%s）' % (key, name))
    _write_string(buf, name)
    buf.extend(struct.pack('<i', _DTYPE[key]))        # dtype
    buf.extend(struct.pack('<i', a.ndim))             # rank
    for d in a.shape:                                  # shape
        buf.extend(struct.pack('<i', int(d)))
    buf.extend(struct.pack('<i', int(a.size)))         # size
    buf.extend(a.tobytes(order='C'))                   # BlockCopy（小端原样）


def _deserialize_value(f):
    name = _read_string(f)
    (dtype,) = struct.unpack('<i', f.read(4))
    (rank,) = struct.unpack('<i', f.read(4))
    shape = [struct.unpack('<i', f.read(4))[0] for _ in range(rank)]
    (size,) = struct.unpack('<i', f.read(4))
    key = _DTYPE_NAME.get(dtype)
    if key is None:
        raise RenderError('tensorcache 未知 dtype=%d' % dtype)
    import numpy as np
    raw = f.read(size * np.dtype(key).itemsize)
    return name, np.frombuffer(raw, dtype=key).reshape(shape).copy()


# ---------------------------------------------------------------- 缓存

def compute_hash(identifier: int, feeds: Dict[str, object]) -> Tuple[int, str]:
    """对应构造函数的算键部分（:22-32）→ `(hash, filename)`。

    ★ `identifier` 是**模型字节的 XXH64**，与输入张量分开；
      输入按**名字**排序 → 喂入顺序不影响键。
    """
    from singing.openutau import xxhash
    buf = bytearray()
    buf.extend(struct.pack('<Q', int(identifier) & 0xFFFFFFFFFFFFFFFF))
    for name in sorted(feeds, key=lambda s: s):         # OrderBy(Name, InvariantCulture)
        _serialize_value(buf, name, feeds[name])
    h = xxhash.xxh64(bytes(buf), 0)
    return h, 'ds-%016x.tensorcache' % h


class TensorCache:
    """对应 `DiffSingerCache`（:13-215）。"""

    def __init__(self, identifier: int, feeds: Dict[str, object]):
        self.hash, self.filename = compute_hash(identifier, feeds)

    def _path(self, cache_dir: str) -> str:
        return os.path.join(cache_dir, self.filename)

    def load(self, cache_dir: Optional[str]):
        """对应 `Load()`（:35-60）。反序列化失败 → 删除并返回 None，不抛。"""
        if not cache_dir:
            return None
        path = self._path(cache_dir)
        if not os.path.isfile(path):
            return None
        try:
            with open(path, 'rb') as f:
                header = _read_string(f)
                if header != FORMAT_HEADER:
                    # 对应 :41-43 —— header 不符是**硬错误**
                    raise RenderError('tensorcache 文件头不符（%s）：%s'
                                      % (self.filename, path))
                (count,) = struct.unpack('<i', f.read(4))
                out = []
                for _ in range(count):
                    out.append(_deserialize_value(f))
                return [v for _, v in out]
        except Exception as e:                           # noqa: BLE001
            import sys
            sys.stderr.write('[diffsinger] tensorcache 反序列化失败，删除后重算：%s\n' % e)
            self.delete(cache_dir)
            return None

    def save(self, cache_dir: Optional[str], outputs: Sequence) -> None:
        """对应 `Save()`（:72-83）。"""
        if not cache_dir:
            return
        buf = bytearray()
        _write_string(buf, FORMAT_HEADER)
        buf.extend(struct.pack('<i', len(outputs)))
        for i, arr in enumerate(outputs):
            _serialize_value(buf, 'o%d' % i, arr)
        try:
            os.makedirs(cache_dir, exist_ok=True)
            with open(self._path(cache_dir), 'wb') as f:
                f.write(buf)
        except OSError as e:
            import sys
            sys.stderr.write('[diffsinger] tensorcache 写入失败（忽略）：%s\n' % e)

    def delete(self, cache_dir: Optional[str]) -> None:
        """对应 `Delete()`（:62-69）。"""
        if not cache_dir:
            return
        try:
            os.remove(self._path(cache_dir))
        except OSError:
            pass


def run_session(model_path: str, feeds: Dict[str, object], providers: Sequence[str],
                label: str, identifier: Optional[int] = None,
                cache_dir: Optional[str] = None, spk_factory=None, *,
                word_timing: Optional[Dict[str, object]] = None):
    """跑一次推理 → 输出列表；`identifier` 与 `cache_dir` 都给时走张量缓存。

    ★ 对应上游那几处调用点（`DiffSingerRenderer.cs:463/503`、
      `DiffSingerVariance.cs:174/269/279`、`DiffSingerBasePhonemizer.cs:429/467`、
      `DiffSingerPitch.cs:163`）—— 它们都传 `identifier`（模型 hash）。

    `spk_factory`：多说话人声库的嵌入工厂。**只在模型自己声明了 `spk_embed` 时才调用**
    —— 所以"要不要喂、喂成什么形状"由模型的签名决定，不由我们猜（`verify_input_names`
    本来就是双向严格比对，少喂一个就抛）。放在这一处而不是四个调用点，是为了不可能漏掉
    其中任何一跳。工厂返回 None 表示"这个声库没有说话人信息"，就照旧不喂。
    """
    plan = providers if isinstance(providers, RenderProviders) else None
    cpu = ['CPUExecutionProvider']
    selected = cpu if plan is not None and model_path in plan.cpu_only else providers
    session = None
    # Include speaker embeddings in the key. Without a factory, cache hits
    # can still skip model loading entirely.
    # ★ 多说话人：模型声明了 spk_embed 才加（上游 DiffSingerBasePhonemizer.cs:463）。
    #   放在这里 = 四处调用点（linguistic/dur/variance/acoustic）自动都覆盖到。
    needs_speaker = spk_factory is not None and 'spk_embed' not in feeds
    if needs_speaker or word_timing is not None:
        session = make_session(model_path, selected)
        try:
            _want = {i.name for i in session.get_inputs()}
        except Exception:
            _want = set()
        # Relative duration predictors reuse word boundaries from the linguistic
        # network. Standard predictors reject these inputs. Check the ONNX
        # signature before caching, without weakening strict input validation.
        if word_timing is not None:
            feeds = dict(feeds)
            for key in ('word_div', 'word_dur'):
                if key in _want and key in word_timing:
                    feeds.setdefault(key, word_timing[key])
        if needs_speaker and 'spk_embed' in _want:
            _t = spk_factory()
            if _t is not None:
                feeds = dict(feeds)
                feeds['spk_embed'] = _t
    if identifier is not None and cache_dir:
        cache = TensorCache(identifier, feeds)
        hit = cache.load(cache_dir)
        if hit is not None:
            return hit
    if session is None:
        session = make_session(model_path, selected)
    verify_input_names(session, feeds)
    try:
        with dml_scope(selected):
            try:
                outs = session.run(None, feeds)
            except Exception as exc:
                # Retry a GPU failure once, never an invalid input.
                message = str(exc).lower()
                if (plan is None or selected == cpu or session.get_providers()[0] == cpu[0] or
                        not any(k in message for k in ('cuda', 'cudnn', 'directml', 'dmlexecutionprovider',
                                                       'ep_fail', 'out of memory'))):
                    raise
                with plan.lock:
                    plan.cpu_only.add(model_path)
                session = make_session(model_path, cpu)
                outs = session.run(None, feeds)
            if plan is not None:
                plan.record(label, session)
    except Exception as e:                             # noqa: BLE001
        raise RenderError('%s 推理失败：%s' % (label, str(e)[:200]))
    if identifier is not None and cache_dir:
        cache.save(cache_dir, outs)
    return list(outs)
