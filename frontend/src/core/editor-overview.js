// The readout and its flex siblings may move by a few CSS pixels on each
// beat. The overview is a rescalable density image; hit testing still uses
// the live element width. Use hysteresis so a size boundary cannot oscillate.
export function overviewWidth(width, cached, count) {
  return count >= 8192 && cached > 0 && Math.abs(width - cached) <= cached / 8 ? cached : width;
}

export function paintOverviewNotes(g, song, width, height, count, colorOf) {
  if (width <= 0 || height <= 0) return;
  const scale = width / Math.max(1, song.totalTicks);
  const row = n => Math.round(2 + (1 - Math.max(0, Math.min(1, (n.midi - 24) / 84))) * (height - 6));
  if (count < 8192) {
    for (const tr of song.tracks) {
      g.fillStyle = colorOf(tr);
      for (const n of tr.notes) g.fillRect(n.start * scale, row(n), Math.max(1, (n.end - n.start) * scale), 2);
    }
    return;
  }

  paintRuns(g, song, width, height, colorOf, row, 2, 1);
}

function paintRuns(g, song, width, height, colorOf, row, thickness, minLength) {
  const scale = width / Math.max(1, song.totalTicks);
  // A million events often share just a few thousand time/pitch pixels.
  // Preserve track paint order and full sustain lengths without queuing
  // a separate GPU command for every note, even at a tiny zoom level.
  const pixels = new Uint32Array(width * height);
  const palette = song.tracks.map(colorOf);
  for (let i = 0; i < song.tracks.length; i++) {
    for (const n of song.tracks[i].notes) {
      const x = Math.max(0, Math.floor(n.start * scale));
      const end = Math.min(width, Math.max(x + minLength, Math.ceil(n.end * scale)));
      const y = row(n);
      if (x >= width || n.end < 0 || y < 0 || y >= height) continue;
      for (let j = y; j < Math.min(height, y + thickness); j++) {
        const pos = j * width;
        if (end === x + 1) pixels[pos + x] = i + 1;
        else pixels.fill(i + 1, pos + x, pos + end);
      }
    }
  }
  for (let y = 0; y < height; y++) {
    const pos = y * width;
    for (let x = 0; x < width;) {
      const key = pixels[pos + x];
      let end = x + 1;
      while (end < width && pixels[pos + end] === key) end++;
      if (key) {
        g.fillStyle = palette[key - 1];
        g.fillRect(x, y, end - x, 1);
      }
      x = end;
    }
  }
}

// Song seconds already include transport speed. Clamp the viewport at both
// ends so the final 40% of a song never scrolls out into a blank canvas.
export function overviewWindow(song, seconds, width) {
  const total = song.totalTicks;
  const tick = Math.max(0, Math.min(total, song.secToTick(seconds) || 0));
  const span = total * 0.6;
  const from = Math.max(0, Math.min(total - span, tick - total * 0.15));
  return { tick, from, to: from + span, xOf: at => (at - from) / span * width };
}

// A display-only projection of the complete song. Each row is a MIDI pitch,
// each occupied pixel keeps the last track in the original paint order.
export function paintPitchOverview(g, song, width, lo, hi, rowH, colorOf) {
  const rows = hi - lo + 1;
  const surface = {
    set fillStyle(c) { g.fillStyle = c; },
    fillRect(x, row, w) {
      const inset = Math.min(1, rowH / 4);
      const y = row * rowH + inset;
      g.globalAlpha = 0.315;
      g.fillRect(x, y, w, rowH - 2 * inset);
      g.globalAlpha = 0.9;
      g.fillRect(x, y, w, Math.min(4, rowH * 0.5));
    },
  };
  paintRuns(surface, song, width, rows, colorOf, n => hi - n.midi, 1, 2);
  g.globalAlpha = 1;
}

