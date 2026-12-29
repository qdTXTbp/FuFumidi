export const palettes = {
  paper:{ base:'#f7f5ef', ink:'#202938', wash:'#157f9c', focus:'#007b9b' },
  night:{ base:'#101723', ink:'#e7edf7', wash:'#63bcfb', focus:'#6fd9f5' },
};

// Compose in a single logical design space. A thumbnail, a high-DPI preview
// and a video frame differ only in final scale, never in staff breaks.
export function projection(mode, pages, width, height, pixelRatio) {
  let w = 1, h = 1, staff = 1;
  for (const page of pages) {
    w = Math.max(w, page.width); h = Math.max(h, page.height);
    for (const bar of page.bars) staff = Math.max(staff, bar.bottom - bar.top);
  }
  const across = mode === 'horizontal';
  const s = across ? Math.min(width * 1.6 / w, height * 0.85 / h)
    : Math.min(width * 0.96 / w, height * 0.89 / (mode === 'vertical' ? staff + 600 : h));
  const cx = width / 2, cy = height * 0.485;
  function sheets(pos) {
    const page = pages[pos.page - 1];
    const x = across ? width * 0.36 - pos.panX * s : cx - page.width * s / 2;
    const y = mode === 'vertical' ? cy - pos.y * s : cy - page.height * s / 2;
    const slots = [{ page, x, y }];
    if (mode === 'page') return slots;
    const prev = pages[pos.page - 2], next = pages[pos.page];
    if (prev && (across ? x > 0 : y > 0)) {
      slots.push({ page:prev, x:across ? x - prev.width * s : cx - prev.width * s / 2, y:across ? cy - prev.height * s / 2 : y - prev.height * s });
    }
    if (next && (across ? x + page.width * s < width : y + page.height * s < height)) {
      slots.push({ page:next, x:across ? x + page.width * s : cx - next.width * s / 2, y:across ? cy - next.height * s / 2 : y + page.height * s });
    }
    return slots;
  }
  return { mode, width, height, scale:s, pixels:s * pixelRatio, sheets };
}

export function paint(ctx, width, height, plan, cache, colors, pos, seconds, pageCount) {
  const slots = plan.sheets(pos), current = slots[0];
  const canvases = slots.map(slot => cache.get(slot.page.number));
  if (canvases.some(canvas => !canvas)) return false;
  const { width:w, height:h, scale:s } = plan;
  const { bar } = pos;
  const left = current.x + bar.left * s, top = current.y + bar.top * s;
  const x = current.x + (plan.mode === 'horizontal' ? pos.panX : pos.x) * s;
  const bottom = current.y + bar.bottom * s;
  const scale = Math.min(w, h) / 1080;
  ctx.save();
  try {
    const factor = Math.min(width / w, height / h);
    ctx.globalAlpha = 1;
    ctx.fillStyle = colors.base;
    ctx.fillRect(0, 0, width, height);
    ctx.translate((width - w * factor) / 2, (height - h * factor) / 2);
    ctx.scale(factor, factor);
    ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
    ctx.fillStyle = colors.wash;
    ctx.globalAlpha = 0.085;
    ctx.fillRect(left, top, (bar.right - bar.left) * s, bottom - top);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    slots.forEach(({ page, x, y }, i) => {
      ctx.drawImage(canvases[i], x, y, page.width * s, page.height * s);
    });
    ctx.fillStyle = colors.focus;
    ctx.globalAlpha = 0.82;
    const line = Math.max(scale * 2, s * 15);
    ctx.fillRect(x - line / 2, top, line, bottom - top);
    ctx.beginPath();
    ctx.arc(x, top, 2 * line, 0, 2 * Math.PI);
    ctx.fill();
    for (const note of pos.active) {
      // A held head can belong to the outgoing sheet for a few more ticks.
      // Never project it onto an unrelated staff after a page turn.
      const sheet = note.page == null ? current : slots.find(slot => slot.page.number === note.page);
      if (!sheet) continue;
      const px = sheet.x + note.x * s, py = sheet.y + note.y * s;
      const pulse = Math.exp(-Math.max(0, seconds - note.start) * 12);
      ctx.fillStyle = colors.focus;
      ctx.globalAlpha = 0.17 + 0.13 * pulse;
      ctx.beginPath(); ctx.arc(px, py, (182 + 70 * pulse) * s, 0, 2 * Math.PI); ctx.fill();
      ctx.globalAlpha = 0.95;
      ctx.strokeStyle = colors.focus;
      ctx.lineWidth = Math.max(line, 22 * s);
      ctx.beginPath(); ctx.ellipse(px, py, s * 138, s * 112, -0.25, 0, 2 * Math.PI); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // ViewConvert owns the optional progress bar and bottom timecode.
    if (pageCount > 1 && plan.mode === 'page') {
      ctx.font = (20 * scale) + 'px system-ui, sans-serif';
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillStyle = colors.ink;
      ctx.fillText(pos.page + ' / ' + pageCount, w - 34 * scale, 28 * scale);
    }
  } finally {
    ctx.restore();
  }
  return true;
}
