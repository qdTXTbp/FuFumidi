// One-shot transfer across cached tabs. Never persist absolute paths or blobs in a URL.
const transfers = new Map();
export function sendConversion(tab, value) { transfers.set(tab, value); }
export function takeConversion(tab) {
  const value = transfers.get(tab);
  transfers.delete(tab);
  return value || null;
}

export async function stageBlob(bridge, file) {
  const ext = file.name.split('.').pop().toLowerCase();
  const type = {mp4:'video/mp4',webm:'video/webm',png:'image/png',jpg:'image/jpeg',webp:'image/webp'}[ext];
  if (!type || !file.size || file.size > 256*1024*1024) throw Error('tooLarge');
  const parts=[];
  let offset=0;
  while (offset < file.size) {
    const next=await bridge.media(file.id,offset);
    if (!next.ok || !next.bytes?.length || next.size !== file.size) throw Error(next.error || 'changed');
    parts.push(next.bytes);
    offset+=next.bytes.length;
  }
  if(offset !== file.size)throw Error('changed');
  return new Blob(parts,{type});
}
