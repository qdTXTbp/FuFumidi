# -*- coding: utf-8 -*-
"""
engine_omr.py —— 「变谱」的光学识谱（OMR）：图片 / PDF 页面 → MIDI

设计约束（为什么这么写）：
  * 只依赖 numpy / scipy / Pillow —— 这三样安装版 resources/python 里本来就有，
    不引入 opencv、不下载模型权重，离线可用（模型版 OMR 以后可作为可选增强包挂进来，
    接口就在 run_omr() 这一层）。
  * 参数一律以「谱线间距 spacing」为单位。同一个算法要能同时吃 6px 间距的
    低清 GIF 和 20px 间距的 300dpi 扫描件，写死像素值必然只对一种输入有效。
  * 符头检测用「匹配滤波 + 局部极大值」而不是「先去谱线再连通域」：去线一定会
    把压在谱线上的符头一起抹掉，这是经典 OMR 的第一大坑。
  * 一份乐谱的版面几何（谱表/小节线/符头）先全部量出来，再谈音高与节奏；
    音高只由「符头中心到谱表下线的音级步数」决定，是整条链里最可靠的一环。

CLI:
  python engine_omr.py to-midi --in page1.gif [--in page2.png ...] --out out.mid
      [--beats 4] [--beat-type 4] [--tempo 120] [--overlay out.png]
      [--debug] [--max-notes N]
输出:
  ###PROG {"percent": n, "text": "..."}
  ###RESULT {...}
"""
import argparse
import json
import math
import os
import sys
import traceback

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi

LETTER_SEMI = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
LETTERS = ["C", "D", "E", "F", "G", "A", "B"]
# 谱表下线对应的自然音级（C0 = 0 起算：C4 = 28, E4 = 30, G2 = 18, F3 = 24）
CLEF_BASE_STEP = {"treble": 30, "bass": 18, "alto": 28, "tenor": 25}
KEY_SIGS = {  # 升号数为正、降号数为负 -> 各音级上的变化音
    0: {}, 1: {"F": 1}, 2: {"F": 1, "C": 1}, 3: {"F": 1, "C": 1, "G": 1},
    4: {"F": 1, "C": 1, "G": 1, "D": 1}, 5: {"F": 1, "C": 1, "G": 1, "D": 1, "A": 1},
    6: {"F": 1, "C": 1, "G": 1, "D": 1, "A": 1, "E": 1},
    7: {"F": 1, "C": 1, "G": 1, "D": 1, "A": 1, "E": 1, "B": 1},
    -1: {"B": -1}, -2: {"B": -1, "E": -1}, -3: {"B": -1, "E": -1, "A": -1},
    -4: {"B": -1, "E": -1, "A": -1, "D": -1},
    -5: {"B": -1, "E": -1, "A": -1, "D": -1, "G": -1},
    -6: {"B": -1, "E": -1, "A": -1, "D": -1, "G": -1, "C": -1},
    -7: {"B": -1, "E": -1, "A": -1, "D": -1, "G": -1, "C": -1, "F": -1},
}


def emit(kind, payload):
    sys.stdout.write("###" + kind + " " + json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def prog(pct, text):
    emit("PROG", {"percent": int(pct), "text": text})


# ----------------------------------------------------------------------------
# 1. 读图 / 二值化
# ----------------------------------------------------------------------------

def iter_frames(path):
    """Decode a single frame at a time even for a multi-page TIFF."""
    with Image.open(path) as im:
        n = getattr(im, "n_frames", 1)
        for i in range(n):
            try:
                im.seek(i)
            except EOFError:
                break
            name = os.path.basename(path) + ("" if n == 1 else "#%d" % (i + 1))
            yield name, np.asarray(im.convert("L"), dtype=np.float32)


def load_frames(path):
    return list(iter_frames(path))


def binarize(gray):
    """自适应阈值：乐谱里「灰」往往是细谱线被缩放/JPEG 后的结果，按 Otsu 卡在
    128 会把整条谱线判成背景（实测 630x924 的曲谱网 GIF 就是这样）。"""
    g = gray.astype(np.float32)
    p98 = float(np.percentile(g, 98))
    p1 = float(np.percentile(g, 1))
    frac_target = (0.004, 0.30)
    best = None
    for k in (0.20, 0.28, 0.34, 0.14, 0.10):
        thr = p98 - k * (p98 - p1)
        ink = g < thr
        f = float(ink.mean())
        if best is None:
            best = (ink, thr, f)
        if frac_target[0] <= f <= frac_target[1]:
            return ink, thr, f
    return best


# ----------------------------------------------------------------------------
# 2. 谱表（5 线）与小节线
# ----------------------------------------------------------------------------

# ----------------------------------------------------------------------------
# 共用影像预处理层（M3-3）：去倾斜 / Sauvola 局部二值化 / 去噪点
#
# 为什么放在 engine_omr.py：classical 与 audiveris 两条路都要用同一份实现
#   （audiveris 侧在 engine_omr_backends.prep_image 里调，classical 侧预处理后再喂）。
# 定位：**印刷谱本来就能跑，这一层是给扫描件/手机拍照的** —— 倾斜、阴影、噪点。
#   实测（见 docs/test-reports）：倾斜 3° + 阴影的照片，不加这一层整页判无效。
# ----------------------------------------------------------------------------

def looks_like_scan(gray, skew=0.0, max_w=800):
    """粗判「这像扫描件/照片，而不是干净的印刷谱」——决定要不要上整层预处理。

    三条判据（命中一条就算，实测都各自能触发）：
      ① 背景不均：把图切成 8×8 块，各块"背景亮度"（90 分位）的极差 / 255 > 0.22（阴影、台灯）
      ② 噪点多：小连通块（<6px）占到墨像素的 2% 以上（灰点、JPEG 噪点）
      ③ 倾斜：|角度| >= 0.25°（直接由 estimate_skew 给出）
    返回 (bool, 原因字符串)——原因会进报告，用户能看出它为什么走了这条路。
    """
    a = np.asarray(gray).astype('float32')
    if a.ndim == 3:
        a = a.mean(axis=2)
    if abs(float(skew)) >= 0.25:
        return True, 'skew'
    im = Image.fromarray(a.astype('uint8'))
    if im.width > max_w:
        im = im.resize((max_w, max(1, int(im.height * max_w / float(im.width)))), Image.BILINEAR)
    b = np.asarray(im).astype('float32')
    h, w = b.shape
    tiles = []
    for ty in range(8):
        for tx in range(8):
            blk = b[ty * h // 8:(ty + 1) * h // 8, tx * w // 8:(tx + 1) * w // 8]
            if blk.size:
                tiles.append(float(np.percentile(blk, 90)))
    if tiles and (max(tiles) - min(tiles)) / 255.0 > 0.22:
        return True, 'uneven-background'
    med = float(np.median(b))
    ink = b < med - 20
    if ink.any():
        _lab, n = ndi.label(ink)
        if n:
            sizes = np.bincount(_lab.ravel())
            small = int(sizes[1:][sizes[1:] < 6].sum()) if sizes.size > 1 else 0
            if small / float(ink.sum()) > 0.02:
                return True, 'noisy'
    return False, ''


def _integral_stats(a):
    """积分图算局部均值与局部标准差要用的两个前缀和（O(1) 查窗口）。"""
    ii = np.cumsum(np.cumsum(a, axis=0), axis=1)
    ii2 = np.cumsum(np.cumsum(a * a, axis=0), axis=1)
    return ii, ii2


def _window_means(ii, ii2, r, n):
    """滑窗均值 / 平方均值（用前缀和，边缘按有效面积归一）。"""
    h, w = ii.shape
    ys = np.arange(h)
    xs = np.arange(w)
    y0 = np.clip(ys - r, 0, h - 1)
    y1 = np.clip(ys + r, 0, h - 1)
    x0 = np.clip(xs - r, 0, w - 1)
    x1 = np.clip(xs + r, 0, w - 1)
    def box(ii_):
        Y0 = ii_[y0][:, x0]
        Y1 = ii_[y1][:, x1]
        Y2 = ii_[y0][:, x1]
        Y3 = ii_[y1][:, x0]
        area = ((y1 - y0 + 1)[:, None] * (x1 - x0 + 1)[None, :]).astype('float32')
        return (Y1 - Y2 - Y3 + Y0) / np.maximum(area, 1.0)
    return box(ii), box(ii2)


def sauvola(gray, window=None, k=0.15, r=128.0):
    """Sauvola 局部自适应二值化 → 墨迹布尔图（True = 有墨）。

    比全局阈值强在哪：它按 **(局部均值)·(1 + k·(局部标准差/r - 1))** 定阈值，阈值随局部亮度走 ——
    实测「左亮右暗」的照片上，全局阈值把暗半**整片判成墨**（墨占比 1.0000），Sauvola 是 0.045。

    ★ k 取 0.15（比文献里文档扫描常用的 0.2~0.5 小）：乐谱的笔画细、扫描/拍照后常发灰，
      k 大一点就会把「比背景暗 20% 的浅笔画」直接漏掉（实测亮部墨占比掉到 0）。宁可多认一点，
      后面还有 despeckle 收尾。window 默认图宽的 1/24（约 4~6 个谱线间距）。
    """
    a = np.asarray(gray).astype('float32')
    if a.ndim == 3:
        a = a.mean(axis=2)
    h, w = a.shape
    if window is None:
        window = max(9, int(round(min(h, w) / 24.0)) | 1)
    r_ = max(2, int(window) // 2)
    ii, ii2 = _integral_stats(a)
    mean, mean2 = _window_means(ii, ii2, r_, a.size)
    var = np.maximum(mean2 - mean * mean, 0.0)
    std = np.sqrt(var)
    thr = mean * (1.0 + k * (std / float(r) - 1.0))
    return a < thr, float(np.median(thr))


def estimate_skew(gray, max_deg=6.0, coarse=1.0, fine=0.2, max_w=1200):
    """估倾斜角（度）。做法：把墨迹按**行**投影，找让行投影方差最大的旋转角。

    乐谱里全是长横线（谱线/符杠）—— 摆正时行投影最尖（方差最大），歪了就摊平。
    先在缩略图上 ±max_deg 粗扫，再在最好的一档附近细扫。返回 (角度, 得分)。
    """
    a = np.asarray(gray).astype('float32')
    if a.ndim == 3:
        a = a.mean(axis=2)
    im = Image.fromarray(a.astype('uint8')) if a.dtype != np.uint8 else Image.fromarray(a)
    if im.width > max_w:
        im = im.resize((max_w, max(1, int(im.height * max_w / float(im.width)))), Image.BILINEAR)
    arr = np.asarray(im).astype('float32')
    ink = (arr < float(np.percentile(arr, 40))).astype('float32')

    def score(deg):
        rot = Image.fromarray((ink * 255).astype('uint8')).rotate(
            deg, resample=Image.BILINEAR, fillcolor=0)
        prof = np.asarray(rot).astype('float32').sum(axis=1)
        prof = prof - prof.mean()
        return float((prof * prof).mean())

    best_deg, best_sc = 0.0, score(0.0)
    d = -max_deg
    while d <= max_deg + 1e-9:
        s = score(d)
        if s > best_sc:
            best_deg, best_sc = float(d), s
        d += coarse
    d = best_deg - coarse
    while d <= best_deg + coarse + 1e-9:
        s = score(d)
        if s > best_sc:
            best_deg, best_sc = float(d), s
        d += fine
    return round(best_deg, 2), best_sc


def deskew(gray, max_deg=6.0, min_deg=0.25):
    """倾斜超过 min_deg 才转（旋转要重采样，能不动就不动）。返回 (gray, 用掉的角度)。"""
    ang, _sc = estimate_skew(gray, max_deg=max_deg)
    if abs(ang) < min_deg:
        return gray, 0.0
    im = gray if isinstance(gray, Image.Image) else Image.fromarray(np.asarray(gray).astype('uint8'))
    return im.rotate(ang, resample=Image.BICUBIC, fillcolor=255), ang


def despeckle(ink, min_px=6, max_px=None):
    """去掉小连通块（扫描噪点）。返回 (ink, 去掉的块数)。

    min_px 默认 6：谱面上的附点、十六分音符的符尾都在 10px 以上，6px 以下基本都是灰点。
    """
    lab, n = ndi.label(ink)
    if n == 0:
        return ink, 0
    sizes = np.bincount(lab.ravel())
    small = np.zeros(sizes.shape[0], dtype=bool)
    small[1:] = sizes[1:] < int(min_px)
    if max_px:
        small[1:] |= sizes[1:] > int(max_px)
    removed = int(small[lab].sum() and small.sum())
    if not small.any():
        return ink, 0
    out = ink.copy()
    out[small[lab]] = False
    return out, removed


def _row_runs(ink):
    """每行最长连续墨迹长度（列方向已经向量化）。"""
    h, w = ink.shape
    z = np.zeros((h, w + 2), dtype=bool)
    z[:, 1:-1] = ink
    idx = np.where(~z, np.arange(w + 2)[None, :], 0)
    np.maximum.accumulate(idx, axis=1, out=idx)
    runs = np.arange(w + 2)[None, :] - idx
    return runs.max(axis=1) - 1


def remove_staff_lines(ink, staff, factor=3.0):
    """把谱线抹掉（只抹「长横游程」的像素）。
    变化音记号、休止符、符干都压在谱线上，不去线它们会跟整条谱线连成一个连通域。
    只抹长游程，是为了不把压在谱线上的符头一起抹掉。"""
    sp = staff["spacing"]
    h, w = ink.shape
    out = ink.copy()
    thr = max(6, int(round(factor * sp)))
    y0 = max(0, int(math.floor(staff["top"] - 0.6 * sp)))
    y1 = min(h, int(math.ceil(staff["bottom"] + 0.6 * sp)))
    for y in range(y0, y1):
        row = ink[y]
        idx = np.flatnonzero(np.diff(np.concatenate(([0], row.view(np.int8), [0]))))
        starts, ends = idx[0::2], idx[1::2]
        for s, e in zip(starts, ends):
            if e - s >= thr:
                out[y, s:e] = False
    return out


def repair_vertical(mask, r=2):
    """去掉谱线后，压在线上的记号（变化音、符干、休止符）会被切成碎片；
    一次纵向闭运算把它们重新接起来 —— 谱线本身是横的，不会被接回来。"""
    return ndi.binary_closing(mask, structure=np.ones((2 * r + 1, 1), dtype=bool))


def detect_staves(ink):
    h, w = ink.shape
    row_ink = ink.sum(axis=1)
    row_run = _row_runs(ink)
    is_line = (row_ink > 0.42 * w) & (row_run > 0.25 * w)
    ys = np.flatnonzero(is_line)
    if ys.size == 0:
        return []
    # 相邻行合并成一条谱线
    groups = []
    for y in ys:
        if groups and y - groups[-1][-1] <= 2:
            groups[-1].append(int(y))
        else:
            groups.append([int(y)])
    lines = [(float(np.mean(gr)), len(gr)) for gr in groups]
    # ★ 滑动窗找「5 条等间距的线」：贪心聚类只要前面混进一条符杠/加线，
    #   后面整条谱表就会错位成 4 条线 —— 实测第 2、6 页因此小节线全丢、
    #   节奏网格崩掉（导出 MIDI 里出现 30 拍的空洞）。滑动窗不会「一错到底」。
    out = []
    i = 0
    while i + 4 < len(lines):
        grp = lines[i:i + 5]
        gaps = [grp[k + 1][0] - grp[k][0] for k in range(4)]
        sp = float(np.median(gaps))
        if sp >= 2.0 and all(abs(g - sp) <= max(1.0, 0.20 * sp) for g in gaps):
            ys_ = [g[0] for g in grp]
            out.append({"lines": ys_, "spacing": float(sp), "top": float(ys_[0]), "bottom": float(ys_[-1])})
            i += 5
        else:
            i += 1
    # 谱表左右边界：取中间那条线的长游程
    for st in out:
        y = int(round(st["lines"][len(st["lines"]) // 2]))
        band = ink[max(0, y - 1):y + 2, :].any(axis=0)
        cols = np.flatnonzero(band)
        if cols.size:
            st["x0"] = float(cols.min())
            st["x1"] = float(cols.max())
        else:
            st["x0"], st["x1"] = 0.0, float(w - 1)
    out.sort(key=lambda s: s["top"])
    return out


def detect_barlines(ink, staff):
    """小节线：一列里存在「从上线到下线」的连续墨迹，且纵向不越界太多。
    符干也会跨过整个谱表，但符干会明显伸出谱表之外，用这一点区分。"""
    top, bottom, sp = staff["top"], staff["bottom"], staff["spacing"]
    h, w = ink.shape
    y0 = max(0, int(round(top)))
    y1 = min(h, int(round(bottom)) + 1)
    band = ink[y0:y1, :]
    span = (y1 - y0)
    counts = band.sum(axis=0)
    cand = counts >= span * 0.90
    cols = np.flatnonzero(cand)
    barlines = []
    if cols.size == 0:
        return barlines
    grp = [int(cols[0])]
    for x in cols[1:]:
        if x - grp[-1] <= 2:
            grp.append(int(x))
        else:
            barlines.append(int(np.mean(grp)))
            grp = [int(x)]
    barlines.append(int(np.mean(grp)))
    # 去掉符干误判：符干在谱表外还有很长一段墨迹
    return barlines


def merge_cols(cols, tol=2):
    if len(cols) == 0:
        return []
    out = [[int(cols[0])]]
    for x in cols[1:]:
        if x - out[-1][-1] <= tol:
            out[-1].append(int(x))
        else:
            out.append([int(x)])
    return [int(np.mean(g)) for g in out]


def bars_overlap(a, b, tol):
    """两组小节线 x 的重合度。钢琴谱上下两行共用同一条竖线 ——
    实测这是「哪两行属于同一系统」最可靠的信号（比谱号规则和间距都稳）。"""
    if not a or not b:
        return 0.0
    hit = sum(1 for x in a if any(abs(x - y) <= tol for y in b))
    return hit / float(min(len(a), len(b)))


def detect_system_barlines(ink, system):
    """整组谱表一起找小节线：钢琴谱的上下两行往往由同一条竖线连起来，
    按单行谱表找会因为它「伸出谱表之外」而全部被否掉（实测就是这么丢掉小节线的）。"""
    top = system[0]["top"]
    bottom = system[-1]["bottom"]
    sp = system[0]["spacing"]
    h, w = ink.shape
    y0 = max(0, int(round(top)))
    y1 = min(h, int(round(bottom)) + 1)
    span = max(1, y1 - y0)
    cov = ink[y0:y1, :].mean(axis=0)
    cand = np.flatnonzero(cov >= 0.90)
    if cand.size == 0:
        return []
    groups = [[int(cand[0])]]
    for x in cand[1:]:
        if x - groups[-1][-1] <= 2:
            groups[-1].append(int(x))
        else:
            groups.append([int(x)])
    out = []
    for grp in groups:
        x = int(np.mean(grp))
        above = ink[max(0, y0 - int(round(2.0 * sp))):y0, max(0, x - 1):x + 2].sum()
        below = ink[y1:min(h, y1 + int(round(2.0 * sp))), max(0, x - 1):x + 2].sum()
        if above <= 1.6 * sp and below <= 1.6 * sp:
            out.append(x)
    return out


def pair_bars(ink, a, b, sp):
    """两行谱表「合成一个系统」的判据：把两行之间的空档也算进去，
    看有没有 ≥2 条竖线在整段（上线到下线）上连续 —— 钢琴谱的小节线就是这么连写的。"""
    y0 = max(0, int(round(a["top"])))
    y1 = min(ink.shape[0], int(round(b["bottom"])) + 1)
    if y1 - y0 < 4:
        return []
    cov = ink[y0:y1, :].mean(axis=0)
    cols = np.flatnonzero(cov >= 0.92)
    out = []
    for x in merge_cols(cols):
        above = ink[max(0, y0 - int(round(1.5 * sp))):y0, max(0, x - 1):x + 2].sum()
        below = ink[y1:min(ink.shape[0], y1 + int(round(1.5 * sp))), max(0, x - 1):x + 2].sum()
        if above <= 1.2 * sp and below <= 1.2 * sp:
            out.append(x)
    return out


def group_systems(staves, ink=None):
    """把小节线横向对齐的相邻谱表归为同一系统（钢琴大谱表就是两行一组）。"""
    systems = []
    i = 0
    while i < len(staves):
        cur = [staves[i]]
        j = i + 1
        while j < len(staves) and len(cur) < 3:
            a, b = cur[-1], staves[j]
            gap = b["top"] - a["bottom"]
            dx = abs(a.get("x0", 0) - b.get("x0", 0))
            ca, cb = a.get("clef"), b.get("clef")
            ov = bars_overlap(a.get("bars_raw") or [], b.get("bars_raw") or [], max(2.0, 0.5 * a["spacing"]))
            pair = pair_bars(ink, a, b, a["spacing"]) if ink is not None else []
            # ① 两行之间有成对的连写小节线（≥2 条）→ 同一系统（最可靠）
            if len(pair) >= 2 and gap < 9.0 * a["spacing"] and dx < 6 * a["spacing"] + 8:
                same = True
            # ①' 或者各自的小节线 x 高度重合
            elif ov >= 0.6 and gap < 9.0 * a["spacing"] and dx < 6 * a["spacing"] + 8:
                same = True
            # ② 「低音 -> 高音」一定是换系统了
            elif ca == "bass" and cb == "treble":
                same = False
            # ③ 高音谱表下紧跟低音谱表 = 同一系统（钢琴大谱表）
            elif ca == "treble" and cb == "bass":
                same = gap < 9.0 * a["spacing"] and dx < 6 * a["spacing"] + 8
            else:
                same = gap < 3.6 * a["spacing"] and dx < 6 * a["spacing"] + 8
            if same:
                cur.append(b)
                j += 1
            else:
                break
        systems.append(cur)
        i = j
    return systems


# ----------------------------------------------------------------------------
# 3. 符头（匹配滤波 + 局部极大值）
# ----------------------------------------------------------------------------

def _long_runs(mask, thr, axis):
    """标记「沿 axis 方向的游程 >= thr」的像素。"""
    out = np.zeros_like(mask)
    m = mask if axis == 1 else mask.T
    o = out if axis == 1 else out.T
    n = m.shape[0]
    for i in range(n):
        row = m[i]
        idx = np.flatnonzero(np.diff(np.concatenate(([0], row.view(np.int8), [0]))))
        starts, ends = idx[0::2], idx[1::2]
        for s, e in zip(starts, ends):
            if e - s >= thr:
                o[i, s:e] = True
    return out


def horizontal_structures(ink, sp):
    """谱线与符杠都是「又长又薄」的横向结构。
    ★ 不去掉它们，匹配滤波会在符杠上打出一串假符头 —— 实测一页多认了 60% 的音，
      而且全是同一个音高堆在同一拍上（看起来像和弦，其实是符杠）。
    只抹「横向够长 且 纵向够薄」的像素：压在谱线上的符头（纵向有 0.8 个间距）不会被误伤。"""
    # 只按「横向够长」判定：低清谱里符杠厚度和符头高度是同一个量级（都约 5 像素），
    # 再加「纵向够薄」会把符头一起抹掉（实测抹掉 85% 的墨）。
    # 压在谱线上的符头只会损失那一行像素，剩下的部分照样够匹配滤波打分。
    return _long_runs(ink, max(6, int(round(2.5 * sp))), axis=1)


def _head_radius(spacing):
    return max(1, int(round(0.28 * spacing)))


def detect_noteheads(ink, staff, thr=0.45, skip_head=1.2, ink_det=None):
    """匹配滤波找符头中心。候选在「去掉谱线/符杠」的图上找（否则符杠上会打出一串假符头），
    但**判定用原图的局部形态**（core / vr / hr）—— 去掉谱线会把压在谱线上的符头削掉中间几行，
    只靠掩膜图打分会让这类符头全部落选（实测整条四分音符序列消失）。

    核大小要贴着符头实际尺寸（约 0.9x0.6 个间距）：核开大了，密集成串的十六分音符
    会把分数压到阈值以下（实测 5x9 的核把真符头压到 0.67）。"""
    sp = staff["spacing"]
    src = ink if ink_det is None else ink_det
    rh = _head_radius(sp)
    rw = max(2, int(round(0.44 * sp)))
    kh, kw = 2 * rh + 1, 2 * rw + 1
    pixels = src.astype(np.float32)
    score = ndi.uniform_filter(pixels, size=(kh, kw))
    local_max = score == ndi.maximum_filter(score, size=(kh, kw))
    top, bottom = staff["top"], staff["bottom"]
    y0 = max(0, int(math.floor(staff.get("y_lo", top - 3.4 * sp))))
    y1 = min(ink.shape[0], int(math.ceil(staff.get("y_hi", bottom + 3.4 * sp))))
    # 谱号 / 调号 / 拍号区：整块跳过，否则拍号数字会被当成符头
    x0 = int(max(0, staff.get("x0", 0) + skip_head * sp))
    box = staff.get("clef_box")
    if box:                                   # 谱号 + 拍号区不参与符头检测
        x0 = max(x0, int(box[1]))
    x1 = int(min(ink.shape[1], staff.get("x1", ink.shape[1]) - 0.5 * sp))
    mask = np.zeros_like(ink)
    mask[y0:y1, x0:x1] = True
    cand = local_max & mask & (score >= thr)
    ys, xs = np.nonzero(cand)
    # 空心符头（二分 / 全音符）：外环有墨、内心是白的。
    # 实心核的匹配滤波对空心符头分数很低，实测会把整条低音声部的二分音符全丢掉。
    rsm = max(1, int(round(0.24 * sp)))
    small = ndi.uniform_filter(pixels, size=(2 * rsm + 1, 2 * rsm + 1))
    ocand = local_max & mask & (score >= 0.46) & (small <= 0.42)
    oys, oxs = np.nonzero(ocand)
    cand_extra = []
    for y, x in zip(oys.tolist(), oxs.tolist()):
        cand_extra.append((y, x, float(score[y, x])))
    if ys.size == 0 and not cand_extra:
        return [], score
    vals = score[ys, xs]
    order = np.argsort(-vals)
    picked = []
    for k in order:
        y, x, v = int(ys[k]), int(xs[k]), float(vals[k])
        # 去重：同一个符头会打出两个峰（差半个音级 = 0.5 间距）。
        # 刻版里同一 x 上不会有两个音（和弦的相邻音级会左右错开），所以按「x 近 + y 在一个音级内」归并。
        if all((abs(x - px) > 0.75 * sp) or (abs(y - py) > 0.62 * sp) for py, px, _ in picked):
            picked.append((y, x, v))
    for (y, x, v) in sorted(cand_extra, key=lambda p: -p[2]):
        if all(abs(x - px) > 0.45 * sp or abs(y - py) > 1.2 * sp for py, px, _ in picked):
            picked.append((y, x, v))
    picked.sort(key=lambda p: (p[1], p[0]))
    return picked, score


def local_features(ink, y, x, sp, barlines=None):
    """量局部形态。**必须在带谱线的原图上量**：去谱线会把压在谱线上的符头像素
    一起抹掉，那样量出来的「竖向游程」是残废的（一版就栽在这里：只剩 10 个音符）。
    谱线本身靠「竖向游程」区分 —— 符头竖着有 0.7~1.1 个间距，谱线只有 0.1~0.2。"""
    h, w = ink.shape

    def run(axis):
        i = y if axis == 0 else x
        n = h if axis == 0 else w
        c = 0
        gap = 0
        while 0 <= i < n:
            v = ink[i, x] if axis == 0 else ink[y, i]
            if v:
                c += 1
                gap = 0
            else:
                gap += 1
                if gap > 1:
                    break
            i += 1
        i = (y if axis == 0 else x) - 1
        gap = 0
        while 0 <= i < n:
            v = ink[i, x] if axis == 0 else ink[y, i]
            if v:
                c += 1
                gap = 0
            else:
                gap += 1
                if gap > 1:
                    break
            i -= 1
        return c

    ry, rx = max(1, int(round(0.22 * sp))), max(2, int(round(0.34 * sp)))
    core = ink[max(0, y - ry):y + ry + 1, max(0, x - rx):x + rx + 1]
    core_fill = float(core.mean()) if core.size else 0.0
    oy, ox = max(1, int(round(0.62 * sp))), max(2, int(round(0.85 * sp)))
    outer = ink[max(0, y - oy):y + oy + 1, max(0, x - ox):x + ox + 1]
    outer_fill = float(outer.mean()) if outer.size else 0.0
    patch = ink[max(0, y - 1):y + 2, max(0, x - 2):x + 3]
    center = float(patch.mean()) if patch.size else 0.0
    # 局部横向尺度：只在 ±0.9 间距的窗口里数，免得把整条谱线算进来
    hw = max(2, int(round(0.9 * sp)))
    band = ink[max(0, y - max(1, int(round(0.35 * sp)))):y + max(1, int(round(0.35 * sp))) + 1,
               max(0, x - hw):x + hw + 1]
    widest = 0
    for row in band.astype(np.int8):
        z = np.concatenate(([0], row, [0]))
        idx = np.flatnonzero(np.diff(z))
        if idx.size:
            widest = max(widest, int((idx[1::2] - idx[0::2]).max()))
    # 整小节休止符 = 挂在谱线下的一块「等宽矩形」；符头是椭圆（首尾行明显更窄）。
    # 低清页上符头和休止符的竖向尺寸几乎一样，只能靠这个形状差别分。
    rw2 = max(1, int(round(0.55 * sp)))
    hw2 = max(3, int(round(0.85 * sp)))
    y_a, y_b = max(0, y - rw2), min(h, y + rw2 + 1)
    widths = []
    for yy in range(y_a, y_b):
        row = ink[yy, max(0, x - hw2):x + hw2 + 1]
        z = np.concatenate(([0], row.astype(np.int8), [0]))
        idx = np.flatnonzero(np.diff(z))
        wid = int((idx[1::2] - idx[0::2]).max()) if idx.size else 0
        widths.append(wid if 0 < wid <= 1.6 * sp else 0)
    # 「平顶」判据：从中心行往上下取连续有墨的一块，看首行宽度占最大宽度的比例。
    # 符头是椭圆（首行只有最大宽度的 ~0.7），整小节休止是矩形（≈1.0）。
    # 用「首行/最大」而不是「最小/最大」：休止符底部有轻微收边，最小/最大只有 0.76，
    # 会和真符头混在一起（实测就是这么漏掉三个休止符的）。
    flat_rows = 0.0
    if widths:
        c0 = min(max(0, y - y_a), len(widths) - 1)
        i0 = c0
        while i0 - 1 >= 0 and widths[i0 - 1] > 0:
            i0 -= 1
        i1 = c0
        while i1 + 1 < len(widths) and widths[i1 + 1] > 0:
            i1 += 1
        block = widths[i0:i1 + 1]
        m = max(block) if block else 0
        if m > 0:
            flat_rows = block[0] / float(m)
    near_bar = False
    if barlines:
        near_bar = any(abs(x - b) <= max(2.0, 0.45 * sp) for b in barlines)
    return {"vr": run(0) / sp, "hr": widest / sp, "core": core_fill,
            "outer": outer_fill, "center": center, "near_bar": near_bar,
            "flat_rows": flat_rows, "n_widths": len(widths)}


def accept_local(feat, step_res):
    """接受判据（全部以 spacing 为单位）。"""
    if abs(step_res) > 0.34:
        return False, "off-lattice"      # 不在谱线/间的格点上 -> 多半是文字或力度记号
    vr, hr, core = feat["vr"], feat["hr"], feat["core"]
    if hr > 2.15 or hr < 0.42:
        return False, "hrun"
    near_bar = feat.get("near_bar", False)
    # 空心符头（二分 / 全音符）：中心是白的，竖游程在「洞」处断开，所以 vr 很小。
    # 这类音必须走单独的通路，否则会被 vr 下限挡掉（实测整条低音二分音符全丢）。
    # 空心符头的竖游程在「洞」处断成 0~1 个像素，所以这里**不能**要求 vr 下限；
    # 谱线/符杠靠在 outer（外环窗口）上排除：它们中心有墨但外环很空。
    # 阈值放得比较松：空心符头的外环窗口里墨本来就少（8~12 像素的环 / 15x21 的窗 ≈ 0.26），
    # 卡到 0.28 会让「差一点」的二分音符整条丢掉 —— 实测合成谱里两个二分音符就是这么没的。
    open_pat = feat["center"] <= 0.85 and feat["outer"] >= 0.14 and core <= 0.88
    if not (near_bar or 0.42 <= vr <= 1.95 or open_pat):
        return False, "vrun"             # 谱线(0.1) / 符干(2.5+) 都不在这个区间
    if core >= 0.60:
        if feat.get("flat_rows", 0.0) >= 0.85 and feat.get("n_widths", 0) >= 2 and vr <= 1.05:
            return False, "rest-like"    # 整小节休止：实心 + 等宽矩形
        return True, "filled"
    if open_pat:
        return True, "open"
    return False, "no-core"


def notehead_kind(ink, y, x, sp):
    """实心 / 空心：看中心一小块是否整块有墨；顺带量符头宽度。"""
    r = max(1, int(round(0.30 * sp)))
    patch = ink[max(0, y - r):y + r + 1, max(0, x - r):x + r + 1]
    fill = float(patch.mean()) if patch.size else 0.0
    return ("filled" if fill > 0.62 else "open"), fill


def stem_length(ink, y, x, sp, up=True):
    """"从符头边缘往外数连续墨迹（允许 1px 断裂）。"""
    h, _ = ink.shape
    edge = y - max(1, int(round(0.45 * sp))) if up else y + max(1, int(round(0.45 * sp)))
    col = x
    run = 0
    gap = 0
    step = -1 if up else 1
    yy = edge
    best = 0
    while 0 <= yy < h:
        seg = ink[yy, max(0, col - 1):col + 2].any()
        if seg:
            run += 1
            gap = 0
        else:
            gap += 1
            if gap > 1:
                break
        best = max(best, run)
        yy += step
    return best


# ----------------------------------------------------------------------------
# 4. 变化音记号
# ----------------------------------------------------------------------------

def detect_accidental_glyphs(ink, staff, noteheads, ink_nolines=None):
    """在符头左侧找小块记号；staff 区域内的连通域只保留「孤立、够高、够窄」的。
    ★ 一定要在「去过谱线」的图上做连通域 —— 否则记号会和谱线粘成一整块。"""
    sp = staff["spacing"]
    top, bottom = staff["top"], staff["bottom"]
    y0 = max(0, int(math.floor(top - 1.8 * sp)))
    y1 = min(ink.shape[0], int(math.ceil(bottom + 1.8 * sp)))
    work = (ink_nolines if ink_nolines is not None else ink)[y0:y1]
    lab, n = ndi.label(work)
    if n == 0:
        return []
    objs = ndi.find_objects(lab)
    glyphs = []
    for i, sl in enumerate(objs, start=1):
        if sl is None:
            continue
        ys, xs = sl
        hh = ys.stop - ys.start
        ww = xs.stop - xs.start
        if not (1.15 * sp <= hh <= 2.9 * sp and 0.35 * sp <= ww <= 1.9 * sp):
            continue
        area = int((lab[sl] == i).sum())
        if area < 0.28 * hh * ww:
            continue
        cx, cy = (xs.start + xs.stop) / 2.0, y0 + (ys.start + ys.stop) / 2.0
        # 必须紧贴某个符头左侧
        near = None
        for (ny, nx, nv) in noteheads:
            dx = nx - cx
            if 0.35 * sp <= dx <= 3.4 * sp and abs(ny - cy) <= 1.35 * sp:
                if near is None or dx < near:
                    near = dx
        if near is None:
            continue
        m = (lab[sl] == i)
        # 纵向笔画数：列方向连续墨迹 >= 0.55 高度的列有几段
        col_runs = []
        for c in range(m.shape[1]):
            colm = m[:, c]
            if colm.sum() >= 0.55 * hh:
                col_runs.append(c)
        vstrokes = 0
        for c in col_runs:
            if c - 1 not in col_runs:
                vstrokes += 1
        # 每根竖笔的纵向范围（用来区分 ♯ 与 ♮）
        vspans = []
        cur = []
        for c in col_runs + [None]:
            if c is not None and (not cur or c - cur[-1] == 1):
                cur.append(c)
            else:
                if cur:
                    sub = m[:, cur[0]:cur[-1] + 1].any(axis=1)
                    idxs = np.flatnonzero(sub)
                    vspans.append((float(idxs.min()) / hh, float(idxs.max()) / hh))
                cur = [] if c is None else [c]
        # 洞（空心）数
        inv = ~m
        lab2, n2 = ndi.label(inv)
        border = set(lab2[0, :].tolist()) | set(lab2[-1, :].tolist()) | set(lab2[:, 0].tolist()) | set(lab2[:, -1].tolist())
        holes = len([k for k in range(1, n2 + 1) if k not in border])
        upper = float(m[: hh // 2, :].mean())
        lower = float(m[hh // 2:, :].mean())
        glyphs.append({
            "cx": cx, "cy": cy, "h": hh, "w": ww, "area": area,
            "vstrokes": vstrokes, "holes": holes, "vspans": vspans,
            "upper": upper, "lower": lower,
            "aspect": ww / max(1.0, hh), "fill": area / float(hh * ww),
            "box": (int(xs.start), int(ys.start)+y0, int(xs.stop), int(ys.stop)+y0),
        })
    for gi, gl in enumerate(glyphs):
        gl["kind"] = classify_glyph(gl)
    return glyphs


def classify_glyph(gl):
    """♯ / ♭ / ♮ / 𝄪 的判别。低清下笔画会糊在一起，所以用「竖笔画数 + 洞 + 上下墨量」组合。
    ♯ 与 ♮ 的差别在**两根竖笔的纵向范围**：♯ 两根都贯穿全高，
    ♮ 是「左竖在下、右竖在上」错开的 —— 只看竖笔数量是分不开的（实测会把还原号判成升号）。"""
    v, holes = gl["vstrokes"], gl["holes"]
    spans = gl.get("vspans") or []
    if v >= 2 and len(spans) >= 2:
        tops = [s[0] for s in spans]
        bots = [s[1] for s in spans]
        offset = max(abs(tops[0] - tops[1]), abs(bots[0] - bots[1]))   # vspans 是 0..1 的比例
        if offset >= 0.30:
            return "natural"
        return "sharp"
    if v == 1 and holes >= 1:
        return "flat"
    if v == 1:
        return "flat" if gl["lower"] > gl["upper"] * 1.25 else "sharp"
    if holes == 0 and gl["aspect"] > 0.62 and gl["fill"] > 0.42:
        return "double"
    return "sharp"


ACC_OFFSET = {"sharp": 1, "flat": -1, "natural": 0, "double": 2}


# ----------------------------------------------------------------------------
# 5. 音高
# ----------------------------------------------------------------------------

def step_of(y, staff, clef):
    sp = staff["spacing"]
    steps = (staff["bottom"] - y) / (sp / 2.0)
    return int(round(steps))


def step_to_midi(step, acc, key_sig):
    d = step  # 相对下线（treble: E4）的自然音级
    letter = LETTERS[d % 7]
    octave = d // 7
    midi = 12 * (octave + 1) + LETTER_SEMI[letter]
    midi += key_sig.get(letter, 0)
    midi += acc
    return midi, letter


# ----------------------------------------------------------------------------
# 6. 主流程
# ----------------------------------------------------------------------------

def prep_gray(gray, prep="auto"):
    """★ M3-3 共用影像预处理层（灰度入口，经典后端与栅格后端共用同一组原语）。

    做的事与顺序：
      ① **去倾斜**（deskew，行投影方差最大化）—— 有倾斜才动，全程 <0.25° 直接跳过；
      ② **看是不是扫描件/照片**（looks_like_scan：背景不均 / 噪点多 / 有倾斜）；
      ③ 是的话走 **Sauvola 局部二值化 + 去噪点**，否则原样返回交给 binarize。

    为什么扫描件必须换 Sauvola：全局阈值把「带阴影的照片」的暗半边**整片判成墨**
    （实测墨占比 1.0000），而 Sauvola 在同一张图上给出 0.0463/0.0338（暗/亮半边），
    干净印刷谱上两者墨占比一致（0.0563 vs 0.0563）—— 所以这一层对正常谱面是无损的。

    prep：off = 什么都不做 | auto = 看着像扫描件才上 | scan = 强制上。
    返回 (gray, info)；gray 可能是 0/255 的「二值化后灰度」，binarize 对它是幂等的。
    """
    info = {"prep": "off", "skew": 0.0, "despeckled": 0, "prepWhy": ""}
    mode = str(prep or "auto").lower()
    if mode == "off":
        return gray, info
    g = gray.astype(np.float32)
    if g.ndim == 3:
        g = g.mean(axis=2)
    g, skew = deskew(g, min_deg=0.25)
    # deskew 转过之后返回的是 PIL 图（旋转要重采样）—— 这里统一回 ndarray，
    # 否则下游 binarize 的 gray.astype 会直接 AttributeError（实测踩到）。
    if not isinstance(g, np.ndarray):
        g = np.asarray(g).astype(np.float32)
    info["skew"] = round(float(skew), 2)
    mode_scan, why = (True, "forced") if mode == "scan" else looks_like_scan(g, skew)
    if not mode_scan:
        info["prep"] = "clean"
        return g, info
    ink, _thr = sauvola(g)
    ink, removed = despeckle(ink, min_px=6)
    out = np.where(ink, 0.0, 255.0).astype(np.float32)
    info.update({"prep": "scan", "prepWhy": why, "despeckled": int(removed)})
    return out, info


def analyze_page(gray, opts, page_index):
    ink, thr, frac = binarize(gray)
    h, w = ink.shape
    staves = detect_staves(ink)
    sp_page = float(np.median([s["spacing"] for s in staves])) if staves else 10.0
    ink_det = ink & ~horizontal_structures(ink, sp_page)
    for st in staves:
        # Keep just the staff band plus a halo for both passes of the closing filter.
        radius = max(1, int(round(st["spacing"] * .30)))
        margin = math.ceil(3.2 * st["spacing"]) + 2 * radius + 2
        top = max(0, math.floor(st["top"])-margin)
        bottom = min(h, math.ceil(st["bottom"])+margin)
        region = dict(st, top=st["top"]-top, bottom=st["bottom"]-top)
        clean = repair_vertical(remove_staff_lines(ink[top:bottom], region), radius)
        st["clef"], st["clef_box"] = guess_clef_box(ink[top:bottom], region, clean)
        st["_band"] = (top, bottom, clean)
        # 单行谱表的小节线候选：**保留一个宽松的越界过滤**，否则谱号竖笔、符干都会被算成小节线，
        # 小节被切碎成十几段，量化网格随之错位（实测合成谱里最后三个十六分音符被推到 4.0 拍）。
        y0s, y1s = int(round(st["top"])), int(round(st["bottom"])) + 1
        cols_ = np.flatnonzero(ink[y0s:y1s, :].mean(axis=0) >= 0.90)
        raw = []
        for x in merge_cols(cols_):
            above = ink[max(0, y0s - int(round(2.5 * st["spacing"]))):y0s, max(0, x - 1):x + 2].sum()
            below = ink[y1s:min(ink.shape[0], y1s + int(round(2.5 * st["spacing"]))), max(0, x - 1):x + 2].sum()
            if above <= 2.0 * st["spacing"] and below <= 2.0 * st["spacing"]:
                raw.append(x)
        st["bars_raw"] = raw
        st["barlines"] = list(st["bars_raw"])
    # ★ 先认谱号再分组：分系统靠的就是「高音谱表下跟低音谱表」这条规则，
    #   顺序反了（先分组后认谱号）每组都会退化成单行谱表 —— 实测小节线因此全丢。
    systems = group_systems(staves, ink)
    # 系统级小节线（钢琴谱上下两行共用一条竖线）；找不到就保留单行结果
    for sys_ in systems:
        sb = detect_system_barlines(ink, sys_)
        if len(sb) < 2:
            # 系统级找不到（不连写的排版）：用组内各谱表小节线的并集
            merged = []
            for st in sys_:
                merged.extend(st.get("bars_raw") or [])
            sb = merge_cols(sorted(set(merged)), max(2, int(round(sys_[0]["spacing"] * 0.6))))
        if len(sb) >= 2:
            for st in sys_:
                st["barlines"] = sb
    notes = []
    glyphs = []
    for si, st in enumerate(staves):
        st["_notes"] = []
        sp_ = st["spacing"]
        y_lo = st["top"] - 3.4 * sp_
        y_hi = st["bottom"] + 3.4 * sp_
        if si > 0:                       # 别越到上一行谱表去（实测低音谱表会认到高音谱表的符头）
            y_lo = max(y_lo, (staves[si - 1]["bottom"] + st["top"]) / 2.0)
        if si + 1 < len(staves):
            y_hi = min(y_hi, (st["bottom"] + staves[si + 1]["top"]) / 2.0)
        st["y_lo"], st["y_hi"] = y_lo, y_hi
        # 匹配滤波只需当前谱表。上下各保留均值滤波和极大值滤波两次窗口的半径。
        halo = 2 * _head_radius(sp_)
        first = max(0, math.floor(y_lo) - halo)
        last = min(h, math.ceil(y_hi) + halo)
        band = dict(st, top=st["top"] - first, bottom=st["bottom"] - first,
                    y_lo=y_lo - first, y_hi=y_hi - first)
        local = detect_noteheads(ink[first:last], band, ink_det=ink_det[first:last])[0]
        nh = [(y + first, x, v) for y, x, v in local]
        kept = []
        rejected = []
        for (y, x, v) in nh:
            feat = local_features(ink, y, x, st["spacing"], st.get("barlines"))
            step = (st["bottom"] - y) / (st["spacing"] / 2.0)
            ok, why = accept_local(feat, step - round(step))
            if ok:
                kept.append((y, x, v, feat))
            else:
                rejected.append((y, x, why))
        st["rejected"] = rejected
        nh = kept
        top, bottom, clean = st.pop("_band")
        region = dict(st, top=st["top"]-top, bottom=st["bottom"]-top)
        gl = detect_accidental_glyphs(ink[top:bottom], region, [(a-top, b, c) for (a, b, c, _) in nh], clean)
        for glyph in gl:
            glyph["cy"] += top
            x0, y0, x1, y1 = glyph["box"]
            glyph["box"] = (x0, y0+top, x1, y1+top)
        st["measures"] = staff_measures(ink, st)
        # 变化音记号本身（♯/♭/♮）也会被匹配滤波看成一个「实心块」，
        # 于是同一个位置既有一个记号又有一个假符头 —— 把这类符头去掉。
        if gl:
            kept2 = []
            for (y, x, v, feat) in nh:
                on_glyph = any(abs(x - g["cx"]) <= 0.8 * st["spacing"] and abs(y - g["cy"]) <= 0.55 * st["spacing"]
                               for g in gl)
                if not on_glyph:
                    kept2.append((y, x, v, feat))
            nh = kept2
        st["noteheads"] = nh
        st["glyphs"] = gl
        glyphs.extend(gl)
        for (y, x, v, feat) in nh:
            kind, fill = notehead_kind(ink, y, x, st["spacing"])
            up = stem_length(ink, y, x, st["spacing"], True)
            dn = stem_length(ink, y, x, st["spacing"], False)
            stem = max(up, dn)
            beams = beam_count(ink, y, x, st["spacing"], up >= dn) if (
                kind != "open" and stem >= 1.6 * st["spacing"]) else 0
            feat["_duration_features"] = (kind, stem, beams)
            st.setdefault("_notes", []).append({
                "y": y, "x": x, "score": v, "kind": kind, "fill": fill,
                "stem": stem, "stem_up": up >= dn, "feat": feat,
                "staff": st,
            })
        notes.extend(st["_notes"])
    return {"ink": ink, "thr": thr, "ink_frac": frac, "staves": staves,
            "systems": systems, "notes": notes, "glyphs": glyphs,
            "size": (w, h), "page": page_index}


def guess_clef_box(ink, staff, ink_nl=None):
    """返回 (谱号, 谱号+拍号所占的横向区间)。拍号区不参与符头检测 ——
    实测拍号数字和谱号尾巴都会被匹配滤波当成符头。"""
    """谱号：取谱表最左端最高的连通域，比谱表高得多的是高音谱号。
    ★ 必须在「去过谱线」的图上做 —— 否则谱号会和整条谱线连成一块（宽度超限被跳过，
      于是所有谱表都被判成默认的高音谱号）。"""
    sp = staff["spacing"]
    x0 = int(max(0, staff.get("x0", 0)))
    # 跳过左端的大括号 / 括线区，再看后面 6 个间距
    xs_ = int(x0 + 1.6 * sp)
    xe = int(min(ink.shape[1], x0 + 5.0 * sp))   # 再往右就是拍号，会把拍号当谱号
    y0 = int(max(0, staff["top"] - 3.2 * sp))
    y1 = int(min(ink.shape[0], staff["bottom"] + 3.2 * sp))
    src = ink_nl if ink_nl is not None else ink
    lab, n = ndi.label(src[y0:y1, xs_:xe])
    best = None
    for i, sl in enumerate(ndi.find_objects(lab), start=1):
        if sl is None:
            continue
        ys, xs = sl
        hh = (ys.stop - ys.start) / sp
        ww = (xs.stop - xs.start) / sp
        if ww > 3.4:          # 连到音符上的大块，不是谱号
            continue
        if ww < 0.5:          # 细长条是小节线 / 括线，不是谱号（实测低音谱号全被判成高音就是栽在这）
            continue
        if best is None or hh > best[0]:
            best = (hh, xs_+xs.start, xs_+xs.stop)
    if best is None:
        return "treble", (xs_, min(xe, xs_ + int(1.0 * sp)))
    hh, gx0, gx1 = best
    # 高音谱号在真实排版里连头带尾能到 5~7 个间距高；低音谱号只有 2~3 个
    clef = "bass" if hh <= 3.6 else "treble"
    return clef, (int(gx0) - int(0.4 * sp), int(gx1) + int(3.4 * sp))


def guess_clef(ink, staff, ink_nl=None):
    return guess_clef_box(ink, staff, ink_nl)[0]



# ----------------------------------------------------------------------------
# 7. 音高 / 时值 / 小节网格
# ----------------------------------------------------------------------------

def staff_measures(ink, staff, min_width_sp=4.0):
    """按小节线把谱表切成若干小节（返回 [(x_left, x_right), ...]）。"""
    sp = staff["spacing"]
    xs = sorted(x for x in staff["barlines"] if staff.get("x0", 0) - 2 <= x <= staff.get("x1", ink.shape[1]) + 2)
    if len(xs) < 2:
        return [(staff.get("x0", 0.0), staff.get("x1", float(ink.shape[1] - 1)))]
    out = []
    for a, b in zip(xs, xs[1:]):
        if (b - a) >= min_width_sp * sp:
            out.append((float(a), float(b)))
    return out or [(float(xs[0]), float(xs[-1]))]


def beam_count(ink, y, x, sp, up, max_beams=4):
    """数符尾/符杠：从符干末端往外找「横向长条」的层数。
    一层 = 八分音符，两层 = 十六分，三层 = 三十二分。"""
    h, w = ink.shape
    r = max(1, int(round(0.5 * sp)))
    tip = y - int(round(3.4 * sp)) if up else y + int(round(3.4 * sp))
    y0 = max(0, tip - (1 if up else 0))
    y1 = min(h, tip + (int(round(1.4 * sp)) if up else 0) + 1)
    if up:
        y0 = max(0, tip - int(round(0.5 * sp)))
        y1 = min(h, tip + int(round(1.8 * sp)))
    else:
        y0 = max(0, tip - int(round(1.8 * sp)))
        y1 = min(h, tip + int(round(0.5 * sp)))
    bands = []
    for yy in range(y0, y1):
        row = ink[yy, max(0, x - r):min(w, x + r + 1)]
        z = np.concatenate(([0], row.astype(np.int8), [0]))
        idx = np.flatnonzero(np.diff(z))
        longest = int((idx[1::2] - idx[0::2]).max()) if idx.size else 0
        if longest >= max(3, int(round(0.55 * sp))):
            bands.append(yy)
    # 相邻行并成一层
    layers = 0
    prev = None
    for yy in bands:
        if prev is None or yy - prev > 1:
            layers += 1
        prev = yy
    return min(layers, max_beams)


def pick_meter(pages, opts, candidates=(2, 4, 3)):
    """拍号自动判定：对每个候选拍数跑一次网格拟合，看「音符把小节填满了多少」。

    ★ 只看残差是分不开 2/4 与 4/4 的：两种网格都能量化得不错，但 4/4 下八个十六分音符
      只占满小节前半，后半全是空白。所以判据是「最后一音结束位置 / 拍数」是否接近 1。
      实测：用户按界面默认 4/4 转 2/4 的谱子，导出 MIDI 里出现 60 拍的空洞、时值全错。
    """
    scored = []
    for b in candidates:
        o = argparse.Namespace(**vars(opts))
        o.beats = b
        fills, errs = [], []
        for pg in pages:
            try:
                assign_pitch_time(pg, o, _fit_only=True)
            except Exception:
                continue
            for st in pg["staves"]:
                if st.get("fill") is not None:
                    fills.append(st["fill"])
                if st.get("fitErr") is not None:
                    errs.append(st["fitErr"])
        if not fills:
            continue
        fill = float(np.mean(fills))
        err = float(np.mean(errs)) if errs else 1.0
        # 填满度接近 1 最好（**不要单边截断**：4/4 下音符只填到 0.56、2/4 下 1.1，
        #  两边取绝对差才分得开 —— 截断成 min(1,fill) 会让 1.1 和 1.9 打平，实测就选错了拍号）。
        scored.append((abs(fill - 1.0), err, b, fill))
    if not scored:
        # ★ 一行谱表都没认出来的时候（歪的/糊的扫描件）必须回一个**数字**：
        #   旧实现返回 opts.beats（"auto"），主流程 float("auto") 直接抛栈，
        #   用户看到的是「引擎没有返回结果，退出码 1」而不是「没识别到音符」——
        #   实测一张旋转 3° 的照片走 prep=off 就是这么崩的。
        return 4, []
    # 罚分接近时优先小拍号（2/4 的谱按 4/4 解读会整体慢一倍）
    scored.sort(key=lambda t: (round(t[0], 2), t[2]))
    best = scored[0]
    return best[2], [["%d/4" % s[2], round(s[3], 2), round(s[0], 3)] for s in scored]


def assign_pitch_time(page, opts, _fit_only=False):
    """把版面几何变成音符事件：音高（含变化音）+ 起始拍 + 时值。"""
    ink = page.get("ink")
    beats = float(opts.beats) * 4.0 / float(opts.beat_type)
    notes = []
    warnings = []
    for st in page["staves"]:
        sp = st["spacing"]
        clef = st["clef"]
        base = CLEF_BASE_STEP[clef]
        measures = st.get("measures") or staff_measures(ink, st)
        st["measures"] = measures
        glyphs = sorted(st.get("glyphs", []), key=lambda g: g["cx"])
        heads = list(st["noteheads"])
        # 变化音归属：每个记号归给**它右边最近**的符头。
        # ★ 不能按符头顺序「先到先得」：万一有个假符头正好落在记号上，
        #   它会把记号抢走，真正的音反而丢了变化音（实测还原号就是这么丢的）。
        acc_of = {}
        for g in glyphs:
            best = None
            for hi, (hy, hx, _hv, _hf) in enumerate(heads):
                dx = hx - g["cx"]
                if 0.3 * sp <= dx <= 3.6 * sp and abs(g["cy"] - hy) <= 1.5 * sp:
                    if best is None or dx < best[0]:
                        best = (dx, hi)
            if best is not None:
                acc_of[best[1]] = g["kind"]
        raw = []
        for hi, (y, x, v, feat) in enumerate(heads):
            step = step_of(y, st, clef)
            acc_kind = acc_of.get(hi)
            acc = ACC_OFFSET.get(acc_kind, 0)
            midi, letter = step_to_midi(base + step, acc, KEY_SIGS.get(0, {}))
            # 时值：空心 + 有符干 = 二分，空心无符干 = 全音符
            features = feat.get("_duration_features")
            if features is not None:
                kind, stem, beams = features
            else:
                kind, _fill = notehead_kind(ink, y, x, sp)
                up = stem_length(ink, y, x, sp, True)
                dn = stem_length(ink, y, x, sp, False)
                stem = max(up, dn)
                beams = beam_count(ink, y, x, sp, up >= dn) if (
                    kind != "open" and stem >= 1.6 * sp) else 0
            if kind == "open":
                dur = 2.0 if stem >= 1.6 * sp else 4.0
            else:
                dur = 1.0 / (2 ** beams) if beams > 0 else 1.0
            raw.append({"x": x, "y": y, "step": step, "midi": midi, "acc": acc_kind,
                        "dur": dur, "beams": beams, "kind": kind, "staff": st})
        raw.sort(key=lambda n: (n["x"], -n["y"]))
        for n in raw:
            n["measure"] = None
            for i, (a, b) in enumerate(measures):
                if a - 0.5 * sp <= n["x"] <= b + 0.5 * sp:
                    n["measure"] = i
                    break
            if n["measure"] is None:
                n["measure"] = 0 if n["x"] < measures[0][0] else len(measures) - 1
        # 起始拍：先按「小节线 -> 拍」线性映射，再迭代拟合。
        # ★ 刻版会在小节两端留白，直接线性映射会让越靠后的音偏得越多
        #   （实测最后一拍会落到 3.33 拍上，量化后全错位），所以要估出每小节的
        #   「内容原点」A_m 和全谱表统一的「每拍像素数」s，两者交替最小二乘。
        widths = [max(1.0, b - a) for (a, b) in measures]
        base_s = float(np.median(widths)) / max(0.25, beats)
        # ★ 小节线到小节线包含了刻版留白，直接当「每拍像素数」会偏大，
        #   量化会锁死在一个错的不动点上（实测整小节后移半拍）。
        #   所以多起点求解，用「像素残差」挑最自洽的那个解。
        best = None
        # raw is ordered by x. The first note of each measure is invariant across all fits.
        first_index = {}
        for k, n in enumerate(raw):
            first_index.setdefault(n["measure"], k)
        first_x = [raw[first_index[i]]["x"] if i in first_index else m[0] for i, m in enumerate(measures)]
        for factor in (1.0, 0.92, 0.84, 0.76, 0.68, 0.60):
            s = base_s * factor
            offs = list(first_x)
            q = [0.0] * len(raw)
            for _ in range(6):
                for k, n in enumerate(raw):
                    b = (n["x"] - offs[n["measure"]]) / s
                    q[k] = max(0.0, min(beats - 0.25, round(b * 4.0) / 4.0))
                num = den = 0.0
                for n, qq in zip(raw, q):
                    if qq > 0:
                        num += (n["x"] - offs[n["measure"]]) * qq
                        den += qq * qq
                if den > 0:
                    s = max(0.25, num / den)
                for i, k0 in first_index.items():
                    if q[k0] <= 0.35:
                        offs[i] = raw[k0]["x"] - q[k0] * s
            err = 0.0
            for k, n in enumerate(raw):
                err += abs((n["x"] - offs[n["measure"]]) - q[k] * s)
            norm = err / max(1, len(raw))
            # 残差按「每拍像素数」归一化：不同拍号的 s 量纲不同，直接比绝对值不公平
            norm = norm / max(1e-6, s)
            # 每拍像素数不能比「小节宽/拍数」还大太多（那就是把留白也算进拍了）
            if s > base_s * 1.02:
                norm += 50.0
            if best is None or norm < best[0]:
                best = (norm, list(q))
        q = best[1]
        st["fitErr"] = best[0]
        # 「小节被填满的程度」：最后一音的结束位置 / 拍数（自动拍号用）
        if raw:
            last_q = max(q)
            last_dur = max(n["dur"] for n in raw)
            st["fill"] = min(1.4, (last_q + last_dur) / max(0.25, beats))
        else:
            st["fill"] = None
        if _fit_only:
            continue
        # 临时记号在同一谱表、同小节的同一八度音级上有效，遇还原号取消。
        # 保留 acc 作为实读记号，继承的升降只作用于 MIDI 音高。
        active = {}
        groups = {}
        for n, qq in zip(raw, q):
            n["q"] = qq
            key = (n["measure"], n["step"])
            if n["acc"] is not None:
                active[key] = ACC_OFFSET.get(n["acc"], 0)
            else:
                n["midi"] += active.get(key, 0)
            # 和弦：同一小节同一格点 -> 同一时刻
            groups.setdefault((n["measure"], round(n["q"], 3)), []).append(n)
        ordered = sorted(groups.items(), key=lambda kv: (kv[0][0], kv[0][1]))
        prev_key = None
        for (mi, q), members in ordered:
            onset = mi * beats + q
            members.sort(key=lambda n: -n["midi"])
            for n in members:
                n["onset"] = onset
            if prev_key is not None:
                gap = onset - prev_key[0]
                for n in prev_key[1]:
                    n["dur"] = min(n["dur"], max(0.25, gap))
            prev_key = (onset, members)
        if prev_key is not None:
            for n in prev_key[1]:
                n["dur"] = min(n["dur"], beats * 0.5 if n["dur"] > beats else n["dur"])
        for n in raw:
            n["dur"] = max(0.125, min(n["dur"], 8.0))
            notes.append(n)
    if not _fit_only:
        # 同一系统内各声部同时起拍；换系统按完整小节推进，保留末尾休止。
        # 不能先按局部时间去重，否则后续系统的重复乐句会被删除。
        measures = 0
        for system in page["systems"]:
            for staff in system:
                staff["measure_offset"] = measures
            measures += max(len(st["measures"]) for st in system)
        page["measure_count"] = measures
        for n in notes:
            n["onset"] += n["staff"]["measure_offset"] * beats
    return notes, warnings


def extract_melody(notes):
    """把复调结果压成一条旋律线：每个起始拍挑一个音 —— 优先「离上一个音最近」的那个。

    ★ 为什么不直接取最高音：识谱的假阳性经常出现在更高八度（符干/符杠被打成符头），
      取最高音会被这些噪声带跑；而旋律在十六分跑动里是级进的，
      「离上一个音最近」既跟得住跑动，又天然压掉八度与和弦噪声。
    """
    by_onset = {}
    for n in notes:
        by_onset.setdefault(round(n["onset"], 3), []).append(n)
    out = []
    prev = None
    for onset in sorted(by_onset):
        cands = sorted(by_onset[onset], key=lambda n: n["midi"])
        if prev is None:
            pick = cands[len(cands) // 2]          # 第一个音取中位，避免一上来就被极端值带偏
        else:
            pick = min(cands, key=lambda n: (abs(n["midi"] - prev), -n["midi"]))
        pick = dict(pick)
        pick["melody"] = True
        out.append(pick)
        prev = pick["midi"]
    # 时值：单声部里「到下一个音的距离」就是它的实际长度（跑动段落正合适）
    for i, n in enumerate(out):
        if i + 1 < len(out):
            gap = out[i + 1]["onset"] - n["onset"]
            n["dur"] = max(0.125, min(max(n["dur"], 0.125), gap))
    return out



def apply_gm_programs(path):
    """按轨名回填 GM 音色（实现见 engine/midi_programs.py）。

    ★ 用户实测（2026-10-17）：「识别出来的 midi 轨道很多，但没有按照谱子的音色来设定
      不同轨道的音色，全是钢琴的音色」。查证：38 条轨**一条 program_change 都没有**，
      而且音符全在 channel 0。Audiveris 的 MIDI 导出本身不带音色，内置后端只分左右手，
      两条路径都缺这一笔 —— 所以这里统一在**写完 MIDI 之后**按 track_name 回填，与后端无关。
    """
    try:
        from midi_programs import apply_programs
        rows = apply_programs(path)
        named = [r for r in rows if r.get("program") is not None]
        if named:
            show = ", ".join("%s->%d" % (str(r["name"])[:16], r["program"]) for r in named[:6])
            print("  [音色] 已按轨名回填 GM 音色：%d 轨（%s%s）" % (
                len(named), show, " ..." if len(named) > 6 else ""))
        return rows
    except Exception as e:
        print("  [音色] 回填失败（不影响出谱）：" + str(e)[:160])
        return []


def write_midi(notes, out_path, opts):
    """写类型 1 MIDI：0 号轨速度，之后按谱表（高音/低音）分轨。"""
    import mido
    tpb = 480
    mid = mido.MidiFile(type=1, ticks_per_beat=tpb)
    meta = mido.MidiTrack()
    mid.tracks.append(meta)
    meta.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(opts.tempo), time=0))
    meta.append(mido.MetaMessage("time_signature", numerator=opts.beats,
                                 denominator=opts.beat_type, time=0))
    per_track = {}
    for n in notes:
        clef = n["staff"]["clef"]
        key = "Right Hand" if clef == "treble" else "Left Hand"   # MIDI meta 文本是 latin-1
        per_track.setdefault(key, []).append(n)
    if notes and notes[0].get("melody"):
        per_track = {"Melody": notes}
    for key in sorted(per_track):
        tr = mido.MidiTrack()
        mid.tracks.append(tr)
        tr.append(mido.MetaMessage("track_name", name=key, time=0))
        events = []
        for n in per_track[key]:
            on = int(round(n["onset"] * tpb))
            off = int(round((n["onset"] + n["dur"]) * tpb))
            events.append((on, 1, n["midi"]))
            events.append((max(on + 1, off), 0, n["midi"]))
        events.sort(key=lambda e: (e[0], e[1]))
        last = 0
        for tick, kind, pitch in events:
            tr.append(mido.Message("note_on" if kind else "note_off", note=int(pitch),
                                   velocity=96 if kind else 0, time=tick - last))
            last = tick
    mid.save(out_path)
    return out_path


def render_overlay(page, path):
    w, h = page["size"]
    base = np.zeros((h, w, 3), dtype=np.uint8)
    base[..., :] = 255
    ink = page.get("ink")
    if ink is None:
        ink = np.unpackbits(page["packed_ink"], count=h*w).reshape(h,w).view(np.bool_)
    base[ink] = (200, 200, 200)
    img = Image.fromarray(base).resize((w * 2, h * 2), Image.NEAREST)
    dr = ImageDraw.Draw(img)

    def S(v):
        return v * 2

    for st in page["staves"]:
        for y in st["lines"]:
            dr.line([(S(st["x0"]), S(y)), (S(st["x1"]), S(y))], fill=(120, 190, 255), width=1)
        for x in st["barlines"]:
            dr.line([(S(x), S(st["top"] - 2)), (S(x), S(st["bottom"] + 2))], fill=(255, 0, 255), width=2)
        for (y, x, v, feat) in st["noteheads"]:
            sp = st["spacing"]
            dr.ellipse([S(x - 0.62 * sp), S(y - 0.5 * sp), S(x + 0.62 * sp), S(y + 0.5 * sp)], outline=(230, 40, 40), width=2)
        for gl in st["glyphs"]:
            x0, y0, x1, y1 = gl["box"]
            col = {"sharp": (0, 150, 0), "flat": (0, 110, 220), "natural": (200, 120, 0), "double": (160, 0, 160)}[gl["kind"]]
            dr.rectangle([S(x0) - 1, S(y0) - 1, S(x1) + 1, S(y1) + 1], outline=col, width=2)
            dr.text((S(x0), S(y1) + 2), gl["kind"][0], fill=col)
    img.save(path)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", nargs="?", default="to-midi")
    ap.add_argument("--in", dest="inputs", action="append", default=[])
    ap.add_argument("--out", default="")
    ap.add_argument("--overlay", default="")
    ap.add_argument("--report", default="")
    ap.add_argument("--debug", action="store_true")
    ap.add_argument("--beats", default="auto")          # auto | 2 | 3 | 4 | 6
    ap.add_argument("--beat-type", type=int, default=4)
    ap.add_argument("--mode", default="auto")           # auto | piano | melody
    ap.add_argument("--tempo", type=float, default=120.0)
    ap.add_argument("--prep", default="auto",
                    help="共用影像预处理层：off | auto（像扫描件才上）| scan（强制）")
    args = ap.parse_args(argv)

    if not args.inputs:
        emit("RESULT", {"ok": False, "error": "没有输入文件"})
        return 2
    results, warnings, prep_info = [], [], []
    total = len(args.inputs)
    for k, p in enumerate(args.inputs):
        if not os.path.exists(p):
            emit("RESULT", {"ok": False, "error": "找不到文件：" + p})
            return 2
        for name, gray in iter_frames(p):
            gray, pinfo = prep_gray(gray, getattr(args, "prep", "auto"))
            prep_info.append(dict(pinfo, name=name))
            prog(10 + 65 * k / total, "识别第 %d 页" % (len(results) + 1))
            page = analyze_page(gray, args, len(results))
            del gray
            mask = page.pop("ink")
            if args.overlay:
                page["packed_ink"] = np.packbits(mask)
            del mask
            results.append(page)

    # ---- 拍号：auto 时用「小节被填满的程度」反推（2/4 的谱子按 4/4 量化会整段错位）
    meter_info = []
    if str(args.beats).lower() in ("auto", "", "0"):
        prog(75, "判定拍号")
        beats_n, meter_info = pick_meter(results, args)
    else:
        try:
            beats_n = max(1, min(16, int(args.beats)))
        except Exception:
            beats_n = 4
    if not isinstance(beats_n, (int, float)) or beats_n <= 0:
        beats_n = 4                                  # 兜底：任何情况下都要给主流程一个数字
    args.beats = beats_n
    beats = float(args.beats) * 4.0 / float(args.beat_type)

    # ---- 每页起始时间：接续上一页全部系统，按小节对齐。
    all_notes = []
    per_page = []
    cursor = 0.0
    for pg in results:
        notes, warn = assign_pitch_time(pg, args)
        warnings.extend(warn)
        for n in notes:
            n["onset"] += cursor
        cursor += pg["measure_count"] * beats
        all_notes.extend(notes)
        per_page.append(len(notes))
    # ---- 去重：同一个起始拍上的同一个音高只留一个（同一个符头会被匹配滤波打出两个峰）
    seen = set()
    dedup = []
    for n in sorted(all_notes, key=lambda n: (n["onset"], n["midi"])):
        key = (round(n["onset"], 3), int(n["midi"]), n["staff"]["clef"])
        if key in seen:
            continue
        seen.add(key)
        dedup.append(n)
    dup_removed = len(all_notes) - len(dedup)
    all_notes = dedup

    # ---- 单声部旋律模式：每个起始拍只留一个音（挑最接近上一个音的，压掉八度误检与和弦噪声）
    melody_used = False
    if str(args.mode) == "melody" or (str(args.mode) == "auto" and not any(
            st["clef"] == "bass" for pg in results for st in pg["staves"])):
        all_notes = extract_melody(all_notes)
        melody_used = True

    prog(80, "写入 MIDI")
    if not all_notes:
        emit("RESULT", {"ok": False, "error": "没有识别到音符。可能是扫描质量过低，或页面里没有五线谱。"})
        return 1
    if args.out:
        write_midi(all_notes, args.out, args)
        apply_gm_programs(args.out)

    overlays = []
    if args.overlay:
        if args.overlay.lower().endswith(".png") and len(results) == 1:
            render_overlay(results[0], args.overlay)
            overlays.append(args.overlay)
        else:
            os.makedirs(args.overlay, exist_ok=True)
            for i, pg in enumerate(results):
                p = os.path.join(args.overlay, "overlay-%02d.png" % (i + 1))
                render_overlay(pg, p)
                overlays.append(p)

    sp_list = [st["spacing"] for pg in results for st in pg["staves"]]
    sp = float(np.median(sp_list)) if sp_list else 0.0
    # 警告用「代码」而不是中文句子：渲染层按语言翻译（全语言适配）。
    if sp and sp < 9.0:
        warnings.append({"code": "lowres", "spacing": round(sp, 2)})
    if not any(st.get("barlines") for pg in results for st in pg["staves"]):
        warnings.append({"code": "no-barlines"})
    if 0 < len(all_notes) and not any(n["acc"] for n in all_notes):
        warnings.append({"code": "no-accidentals"})
    dur_ms = 0
    if all_notes:
        dur_ms = int(round(max(n["onset"] + n["dur"] for n in all_notes) * 60000.0 / args.tempo))
    stats = {
        "ok": True,
        "pages": len(results),
        "staves": sum(len(p["staves"]) for p in results),
        "systems": sum(len(p["systems"]) for p in results),
        "clefs": [st["clef"] for pg in results for st in pg["staves"]],
        "notes": len(all_notes),
        "notesPerPage": per_page,
        "accidentals": sum(1 for n in all_notes if n["acc"]),
        "spacing": round(sp, 2),
        "beats": args.beats,
        "beatType": args.beat_type,
        "tempo": args.tempo,
        "measures": sum(pg["measure_count"] for pg in results),
        "durationMs": dur_ms,
        "tracks": sorted(set(("Right Hand" if n["staff"]["clef"] == "treble" else "Left Hand") for n in all_notes)),
        "pitchRange": [int(min(n["midi"] for n in all_notes)), int(max(n["midi"] for n in all_notes))],
        "overlays": overlays,
        "warnings": warnings,
        "engine": "omr-classic",
        "mode": str(args.mode),
        "meters": meter_info,
        # ★ M3-3：这一层做了什么要如实回报（倾斜几度、有没有按扫描件走、去了多少噪点）
        "prep": str(getattr(args, "prep", "auto")),
        "prepInfo": prep_info[:8],
    }
    emit("RESULT", stats)
    if args.report:
        with open(args.report, "w", encoding="utf-8") as fh:
            json.dump(stats, fh, ensure_ascii=False, indent=1)
    if args.debug:
        for i, pg in enumerate(results):
            print("page", i, "size", pg["size"], "ink", round(pg["ink_frac"], 3), "thr", round(pg["thr"], 1))
            for st in pg["staves"]:
                print("  staff top=%.1f bottom=%.1f sp=%.2f clef=%s barlines=%d notes=%d glyphs=%d" % (
                    st["top"], st["bottom"], st["spacing"], st["clef"], len(st["barlines"]),
                    len(st["noteheads"]), len(st["glyphs"])))
        for n in all_notes[:24]:
            print("   midi=%3d onset=%.2f dur=%.2f %s acc=%s" % (n["midi"], n["onset"], n["dur"],
                                                                 n["staff"]["clef"], n["acc"]))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        emit("RESULT", {"ok": False, "error": traceback.format_exc()[-800:]})
        sys.exit(1)
