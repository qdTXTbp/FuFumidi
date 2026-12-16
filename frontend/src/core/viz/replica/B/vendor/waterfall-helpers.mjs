/* Upstream JMBox-webui (MIT), waterfall.js exports and their dependencies extracted verbatim.
   See LICENSE-JMBox-WebUI.txt. No Three.js or DOM entry point needed for Neo Trail. */

export const palette = [
    '#f44336', '#ff9800', '#ffc107', '#ffeb3b',
    '#cddc39', '#8bc34a', '#4caf50', '#009688',
    '#00bcd4', '#9e9e9e', '#03a9f4', '#2196f3',
    '#3f51b5', '#673ab7', '#9c27b0', '#e91e63'
]


function timeToTick(time, tempoTrack, resolution) {
    if (!tempoTrack || tempoTrack.length === 0 || !resolution) {
        // default: assume 120 BPM
        return Math.round(time * 120 * resolution / 60);
    }
    // binary search on .time 
    let lo = 0, hi = tempoTrack.length - 1;
    while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (tempoTrack[mid].time <= time) {
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    const idx = Math.min(hi, tempoTrack.length - 1);
    if (idx < 0) return Math.round(time * 120 * resolution / 60);
    const ref = tempoTrack[idx];
    // tempo in BPM, ticks per beat = resolution
    const bps = ref.value / 60;
    const ticksPerSecond = bps * resolution;
    return ref.timing + Math.round((time - ref.time) * ticksPerSecond);
}

// ── Helper: convert tick to time (seconds) ──
function tickToTime(tick, tempoTrack, resolution) {
    if (!tempoTrack || tempoTrack.length === 0 || !resolution) {
        return tick / (120 * resolution / 60);
    }
    // binary search on .timing
    let lo = 0, hi = tempoTrack.length - 1;
    while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (tempoTrack[mid].timing <= tick) {
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    const idx = Math.min(hi, tempoTrack.length - 1);
    if (idx < 0) return tick / (120 * resolution / 60);
    const ref = tempoTrack[idx];
    const bps = ref.value / 60;
    const ticksPerSecond = bps * resolution;
    return ref.time + (tick - ref.timing) / ticksPerSecond;
}

// ── Build bar boundary segments from the time signature track ──
// Each segment describes a run of bars sharing one time signature:
//   { startTick, endTick, ticksPerBar, ticksPerBeat, sigNum, sigDen, firstBar }
// A time signature change always begins a new bar at its tick (a change may
// close the current bar early if it does not land on an existing barline).
function buildBarSegments(beatTrack, resolution) {
    const segments = [];
    const push = (startTick, sigNum, sigDen, firstBar) => {
        const last = segments[segments.length - 1];
        if (last && startTick === last.startTick) return; // signature applied to same bar start
        const ticksPerBeat = resolution * 4 / sigDen;
        segments.push({
            startTick,
            endTick: Infinity,
            ticksPerBar: sigNum * ticksPerBeat,
            ticksPerBeat,
            sigNum,
            sigDen,
            firstBar
        });
    };

    // Collect and sort signature events; if several share a tick, the last wins.
    let events = [];
    if (beatTrack && beatTrack.length > 0) {
        events = beatTrack
            .filter(e => e && e.value && e.value[0] > 0 && e.value[1] > 0)
            .map(e => ({ timing: Math.max(0, e.timing), value: e.value }))
            .sort((a, b) => a.timing - b.timing)
            .filter((e, i, arr) => i === arr.length - 1 || arr[i + 1].timing !== e.timing);
    }

    let cursor = 0;              // tick of the current bar start
    let barNum = 1;              // bar number at cursor
    let sigNum = 4, sigDen = 4;  // signature in effect at cursor

    for (const ev of events) {
        if (ev.timing <= cursor) {
            // Change at the current bar start: that bar adopts the new signature.
            sigNum = ev.value[0];
            sigDen = ev.value[1];
            continue;
        }
        const ticksPerBar = sigNum * resolution * 4 / sigDen;
        const delta = ev.timing - cursor;
        const barsElapsed = Math.floor(delta / ticksPerBar);
        const onBarline = delta % ticksPerBar === 0;
        push(cursor, sigNum, sigDen, barNum);
        // Advance to the bar that starts at the change tick. On a barline the
        // change governs the bar starting there; mid-bar it closes the current
        // (partial) bar and the next bar number starts at the change.
        barNum += barsElapsed + (onBarline ? 0 : 1);
        cursor = ev.timing;
        sigNum = ev.value[0];
        sigDen = ev.value[1];
    }

    push(cursor, sigNum, sigDen, barNum);
    for (let i = 0; i + 1 < segments.length; i++) {
        segments[i].endTick = segments[i + 1].startTick;
    }
    return segments;
}

// ── Find the bar segment in effect at a tick ──
function getSegmentAtTick(tick, barSegments) {
    let lo = 0, hi = barSegments.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (barSegments[mid].startTick <= tick) lo = mid + 1;
        else hi = mid - 1;
    }
    return barSegments[Math.min(hi, barSegments.length - 1)];
}

// ── Bar/beat info for a tick, honoring time signature changes ──
function getBarInfoAtTick(tick, barSegments, resolution) {
    const segments = barSegments || buildBarSegments(null, resolution);
    const seg = getSegmentAtTick(Math.max(0, tick), segments);
    const offset = Math.max(0, tick - seg.startTick);
    const barsInto = Math.floor(offset / seg.ticksPerBar);
    const barStart = seg.startTick + barsInto * seg.ticksPerBar;
    return {
        barStart,
        bar: seg.firstBar + barsInto,
        beat: Math.floor((tick - barStart) / seg.ticksPerBeat) + 1,
        tick: (tick - barStart) % seg.ticksPerBeat,
        seg
    };
}


function getBarSegments(midiData) {
    if (!midiData) return [];
    if (!midiData._barSegmentsCache) {
        const resolution = midiData.header ? midiData.header.resolution : 480;
        midiData._barSegmentsCache = buildBarSegments(midiData.beatTrack, resolution);
    }
    return midiData._barSegmentsCache;
}


export function collectBarLines(midiData, playTime, spanDuration, pastDuration = 0) {
    const lines = [];
    if (!midiData) return lines;

    const tempoTrack = midiData.tempoTrack;
    const resolution = midiData.header ? midiData.header.resolution : 480;
    const segments = getBarSegments(midiData);
    const visibleStartTick = Math.max(0, timeToTick(playTime - pastDuration, tempoTrack, resolution));
    const visibleEndTick = timeToTick(playTime + spanDuration, tempoTrack, resolution);

    // 从可见窗口起点所在的小节开始向后走；变拍号会让小节提前结束
    let info = getBarInfoAtTick(visibleStartTick, segments, resolution);
    let barTick = info.barStart;
    let barNum = info.bar;

    while (barTick <= visibleEndTick) {
        const seg = info.seg;
        const barEnd = Math.min(barTick + seg.ticksPerBar, seg.endTick);
        lines.push({ time: tickToTime(barTick, tempoTrack, resolution), kind: 'bar', number: barNum });

        if (seg.sigNum > 1) {
            for (let beat = 1; beat < seg.sigNum; beat++) {
                const beatTick = barTick + beat * seg.ticksPerBeat;
                if (beatTick >= barEnd) break;
                if (beatTick < visibleStartTick - 100 || beatTick > visibleEndTick + 100) continue;
                lines.push({ time: tickToTime(beatTick, tempoTrack, resolution), kind: 'beat' });
            }
        }

        barTick = barEnd;
        barNum++;
        if (barTick <= visibleEndTick) info = getBarInfoAtTick(barTick, segments, resolution);
    }
    return lines;
}

/**
 * 可见时间窗内的拍号/调号变更分隔线。
 * @param {number} pastDuration 窗口还要往前延伸多少秒
 * @returns {Array<{time: number, text: string}>}
 */
