// Visual concepts and renderer license credits are independent.
export const visualCreators = Object.freeze({ orchestra: '音跃Animato', neotrail: 'Maple-Kaede' });

export function visualCredit(mode, t) {
  if (mode === 'orchestra') return t('石阶创意提供者') + ' · ' + visualCreators.orchestra;
  if (mode === 'neotrail') return t('光尾创意提供者') + ' · ' + visualCreators.neotrail;
  return '';
}

export function paintClosingCredit(ctx, mode, t, width, height, remaining) {
  const label = visualCredit(mode, t);
  if (!label || !(remaining <= 3)) return;
  ctx.save();
  ctx.font = '600 ' + (width < 500 ? 11 : 14) + 'px "Segoe UI", "Microsoft YaHei", sans-serif';
  const w = Math.min(width - 24, ctx.measureText(label).width + 24);
  const x = (width - w) / 2, y = height - 86;
  ctx.globalAlpha = Math.min(1, (3 - remaining) * 4);
  ctx.fillStyle = 'rgba(12,15,24,0.80)';
  ctx.fillRect(x, y, w, 28);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'white';
  ctx.fillText(label, width / 2, y + 14, w - 18);
  ctx.restore();
}
