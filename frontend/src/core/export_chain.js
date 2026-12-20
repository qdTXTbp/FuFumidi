import { normalizePluginNode, applyPluginChain } from './plugin_node.js';
import { t } from './i18n.js';

const BLOCK = 1024 * 1024;
export const MAX_EXPORT_NODES = 24;

export function validVstParams(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 64) return false;
  return Object.entries(value).every(([key,v]) => key.length && key.length <= 96 &&
    !/[\u0000-\u001f]/.test(key) && Number.isFinite(v) && v >= 0 && v <= 1);
}
export function normalizeExportChain(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0,MAX_EXPORT_NODES).map(n => {
    if (n?.type !== 'vst3') return normalizePluginNode(n);
    if (typeof n.path !== 'string' || !/\.vst3$/i.test(n.path) || n.path.length > 4096) return null;
    return { type:'vst3',id:String(n.id || 'vst3'),path:n.path,enabled:n.enabled !== false,
      params:validVstParams(n.params) ? {...n.params} : {} };
  }).filter(Boolean);
}

async function processVst3(channels, sampleRate, node, plugin) {
  if (!plugin?.renderBuffer) throw new Error(t('桌面版才支持 VST3 离线渲染'));
  const request = async payload => {
    const response = await plugin.renderBuffer(payload);
    if (!response?.ok) throw new Error(response?.error || t('VST3 渲染失败：'));
    return response;
  };
  const frames = channels[0].length;
  const {id} = await request({op:'begin',plugin:node.path,sampleRate,frames,channels:channels.length,params:node.params});
  const total = frames * channels.length * 4;
  const planes = channels.map(c => new Uint8Array(c.buffer,c.byteOffset,c.byteLength));
  // Blocks can straddle the L/R boundary. Slice each block into its own
  // backing buffer so IPC does not clone entire AudioBuffer planes.
  function copy(offset,bytes,reading) {
    let at = 0;
    while (at < bytes.length) {
      const plane = planes[Math.floor(offset / (frames * 4))];
      const start = offset % (frames * 4);
      const n = Math.min(bytes.length - at,plane.length - start);
      if (reading) plane.set(bytes.subarray(at,at+n),start);
      else bytes.set(plane.subarray(start,start+n),at);
      offset += n;
      at += n;
    }
  }
  try {
    for (let offset = 0; offset < total; offset += BLOCK) {
      const data = new Uint8Array(Math.min(BLOCK,total-offset));
      copy(offset,data,false);
      await request({op:'write',id,offset,data});
    }
    await request({op:'process',id});
    for (let offset = 0; offset < total; offset += BLOCK) {
      const {data} = await request({op:'read',id,offset});
      if (!(data instanceof Uint8Array) || data.length !== Math.min(BLOCK,total-offset))
        throw new Error(t('音频回读不一致'));
      copy(offset,data,true);
    }
  } finally {
    await request({op:'end',id});
  }
}

export async function runExportChain(channels,sampleRate,raw,plugin) {
  if (!channels.length || channels.some(c => !(c instanceof Float32Array) || c.length !== channels[0].length))
    throw new Error(t('音频回读不一致'));
  const nodes = normalizeExportChain(raw);
  for (const [i,node] of nodes.entries()) {
    if (!node.enabled) continue;
    try {
      if (node.type === 'vst3') await processVst3(channels,sampleRate,node,plugin);
      else applyPluginChain(channels,sampleRate,[node],{clamp:false});
    } catch (e) {
      const name = node.type === 'vst3' ? node.path.split(/[\\/]/).pop() : node.type;
      throw new Error('#' + (i+1) + ' ' + name + ' · ' + (e.message || e));
    }
  }
  return channels;
}
