/* 导出用 H.264 编码配置选择（WebCodecs）。
 * 候选按 level 从高到低排：**codec 字符串里的 level 必须覆盖分辨率**，否则 isConfigSupported
 * 直接返回 false —— 实测 avc1.42002A（Level 4.2，上限约 1080p）在 2K/4K 上不支持，
 * 换成 Level 5.1（…33）之后 4K 也能交给硬件编码器。
 * 先试 prefer-hardware（GPU / NVENC），再退 no-preference；都不支持返回 null（走 MediaRecorder）。 */
const AVC_CANDIDATES = ['avc1.640034', 'avc1.640033', 'avc1.4D4033', 'avc1.420033', 'avc1.64002A', 'avc1.42002A'];
export async function pickVideoCodec(W, H, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) {
    for (const codec of AVC_CANDIDATES) {
      try {
        const cfg = { codec, width: W, height: H, bitrate, framerate: fps, hardwareAcceleration, latencyMode: 'quality', avc: { format: 'annexb' } };
        const r = await VideoEncoder.isConfigSupported(cfg);
        if (r && r.supported) {
          // 回填 avc.format：某些实现会把自定义字段从返回的 config 里抹掉，抹掉后输出不是 Annex B
          const conf = Object.assign({}, r.config, { avc: { format: 'annexb' } });
          return { config: conf, codec, hardware: (r.config && r.config.hardwareAcceleration) || hardwareAcceleration };
        }
      } catch (e) { /* 换下一个候选 */ }
    }
  }
  return null;
}

/** 等编码器把队列排空（背压）。dequeue 事件不保证送达，加超时兜底避免卡死。 */
export function waitEncoder(enc, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (done) return; done = true; try { enc.removeEventListener('dequeue', fin); } catch (e) {} resolve(); };
    try { enc.addEventListener('dequeue', fin); } catch (e) {}
    setTimeout(fin, timeoutMs || 300);
  });
}
