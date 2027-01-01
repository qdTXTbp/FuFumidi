"""Ownership of overlapping Dettato windows. No generated notes or pitch changes."""
from bisect import bisect_left
from collections import defaultdict
from copy import copy
from dataclasses import dataclass, field

import numpy as np


@dataclass
class Voice:
    template: object
    notes: list = field(default_factory=list)
    overlap: list = field(default_factory=list)
    # Keep only the last core's owned rows at the boundary, by reference.
    tails: list = field(default_factory=list)
    center: float = 0
    level: float = 0


def _by_pitch(rows):
    notes = defaultdict(list)
    for row in rows:
        notes[int(row[2])].append(row)
    return {p: ([r[0] for r in group], group) for p, group in notes.items()}


def _pairs(left, right, tolerance, clipped=None):
    """One-to-one nearest attacks, considering *both* sides of the seam.

    Looking only at the two owned halves incorrectly removes the second attack
    of a quick repetition. A ring already sounding at the left context edge
    may instead match an older sustain that crosses the entire overlap.
    """
    matches = []
    index = _by_pitch(left)
    for b in right:
        if int(b[2]) not in index:
            continue
        starts, group = index[int(b[2])]
        low = bisect_left(starts, b[0] - tolerance)
        if clipped is not None and b[0] <= clipped + .075:
            low = 0
        for ix in range(low, len(starts)):
            a = group[ix]
            if a[0] > b[0] + tolerance:
                break
            delta = abs(a[0] - b[0])
            if min(a[1], b[1]) <= max(a[0], b[0]):
                continue
            if delta > tolerance and not (clipped is not None and
                    a[0] < clipped and min(a[1], b[1]) > clipped + .15):
                continue
            cost = min(.09, delta) + .004 * min(1., abs(a[1]-b[1])) + .00004*abs(a[3]-b[3])
            matches.append((cost, a, b))
    used_a, used_b = set(), set()
    for cost, a, b in sorted(matches, key=lambda m: m[0]):
        if id(a) not in used_a and id(b) not in used_b:
            used_a.add(id(a))
            used_b.add(id(b))
            yield a, b, cost


def _affinity(voice, rows, start, left, center, level, drum):
    connected = 0.
    if voice.overlap:
        incoming = [r for r in rows if r[0] < start+4.1]
        for a,b,cost in _pairs(voice.overlap, incoming, .022 if drum else .065,
                               None if drum else left):
            connected += 1 - min(.85, cost*7)
    # Observed overlapping notes take precedence over timbre/range features.
    return 8*connected - abs(voice.center-center)/24 - abs(voice.level-level)/256


class Stitcher:
    def __init__(self, seconds):
        self.seconds = seconds
        self.voices = defaultdict(list)
        self.info = {}

    def add(self, result, left, start, end):
        self.info = result.info
        groups = defaultdict(list)
        for track in result.tracks:
            rows = np.asarray(track.notes, dtype=np.float64).reshape(-1,4).copy()
            if not len(rows):
                continue
            rows[:, :2] += left
            rows[:, 0] = np.maximum(rows[:, 0], left)
            rows[:, 1] = np.minimum(rows[:, 1], self.seconds)
            rows = rows[np.isfinite(rows).all(axis=1) & (rows[:, 1] > rows[:, 0])]
            if not len(rows):
                continue
            center, level = np.median(rows[:, 2:], axis=0)
            groups[(bool(track.is_drum), int(track.program))].append(
                (track, sorted(rows, key=lambda r:r[0]), center, level))

        for key, voices in self.voices.items():
            if key not in groups:
                for voice in voices:
                    voice.tails = []
                    voice.overlap = []
        for key, incoming in groups.items():
            voices = self.voices[key]
            # The model's ordering can change between inferences. Assign using
            # actual overlap, once per voice. Empty/no-longer-active slots are
            # reusable when a part comes back after a rest.
            edges = [(_affinity(v, rows, start, left, center, level, key[0]), i,j)
                     for i,(_,rows,center,level) in enumerate(incoming)
                     for j,v in enumerate(voices)]
            match, occupied = {}, set()
            for _,i,j in sorted(edges, key=lambda edge:-edge[0]):
                if i not in match and j not in occupied:
                    match[i] = voices[j]
                    occupied.add(j)
            for j,v in enumerate(voices):
                if j not in occupied:
                    v.tails, v.overlap = [], []
            for i,(track,rows,center,level) in enumerate(incoming):
                voice = match.get(i)
                if voice is None:
                    template = copy(track)
                    template.notes = np.empty((0,4), dtype=np.float64)
                    voice = Voice(template)
                    voices.append(voice)
                voice.center, voice.level = center, level
                self._merge(voice, rows, left, start, end, key[0])

    @staticmethod
    def _merge(v, rows, left, start, end, drum):
        taken = set()
        own = {id(row) for row in v.tails}
        if v.overlap:
            near = [r for r in rows if r[0] <= start+.1]
            for a,b,_ in _pairs(v.overlap,near,.018 if drum else .045,None if drum else left):
                if id(a) in own:
                    # A clipped sustain may traverse any number of cores.
                    # Preserve separate repeated attacks present on both sides.
                    if not drum:
                        a[1] = max(a[1],b[1])
                    taken.add(id(b))
                elif b[0] < start <= a[0] < end:
                    # The second detector put a real attack just before the
                    # seam. Neither half owns it. Keep the observed first one.
                    v.notes.append(a)
                    taken.add(id(b))
        new = [r for r in rows if start <= r[0] < end and id(r) not in taken]
        v.notes.extend(new)
        v.tails = [r for r in v.tails if r[1] >= end-4.1]
        v.tails.extend(r for r in new if r[1] >= end-4.1)
        v.overlap = v.tails + [r for r in rows if r[0] >= end]

    def finish(self, result_type, source):
        tracks = []
        for voices in self.voices.values():
            for voice in voices:
                if not voice.notes:
                    continue
                voice.template.notes = np.asarray(sorted(voice.notes,key=lambda n:(n[0],n[2])),
                                                  dtype=np.float64)
                tracks.append(voice.template)
        return result_type(str(source),self.seconds,tracks,self.info)
