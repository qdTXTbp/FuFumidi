import { t } from './i18n.js';
export const isScoreName = name => /\.(musicxml|xml|mxl)$/i.test(name);
export async function readScoreFile(bridge, path) {
  const result = await bridge.readScoreFile?.(path);
  if (result?.error) throw new Error(result.error);
  const source = result?.bytes ?? await bridge.readBinary(path);
  if (!source) throw new Error(t('无法读取 MusicXML 文件'));
  return new Uint8Array(source);
}
export async function importScoreBytes(input, fileName, signal, progress = () => {}) {
  if (input.byteLength > 96*1024*1024) throw new Error('MusicXML > 96 MiB');
  signal?.throwIfAborted();
  const name = fileName.replace(/^.*[\\/]/,'').replace(/\.[^.]+$/, '')+'.mid';
  const worker = new Worker(new URL('./score-import.worker.js',import.meta.url), {type:'module'});
  const bytes = new Uint8Array(input);
  let cancel, timeout;
  try {
    const result = await new Promise((resolve,reject)=>{
      cancel = () => reject(new DOMException(t('已取消'), 'AbortError'));
      signal?.addEventListener('abort',cancel,{once:true});
      timeout = setTimeout(()=>reject(new Error(t('解析超时，请拆分乐谱后重试'))),120000);
      worker.onerror = e => reject(new Error(e.message || t('MusicXML 解析失败')));
      worker.onmessage = ({data}) => {
        if (data.error) reject(new Error(data.error));
        else if (data.bytes) resolve(data);
        else progress(data.progress);
      };
      worker.postMessage({bytes,name},[bytes.buffer]);
    });
    if (result.info.warnings.length && !window.confirm(t('以下项目需要复核，继续导入？')+'\n'+result.info.warnings.join('\n'))) {
      throw new DOMException(t('已取消'),'AbortError');
    }
    return {name, ...result};
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort',cancel);
    worker.terminate();
  }
}
