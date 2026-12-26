// Only the cleared selection and one dynamically imported module per album
// ship with the player. Library song identities remain content-based.
import { digest } from './score.js';

const payloads=new Map(),byId=new Map(),byKey=new Map();
export const LIBRARY=[];
let getBatch;
export function registerSelection(source,loader){
  if(LIBRARY.length||!Array.isArray(source))return;
  getBatch=loader;
  for(const {body,...item} of source){
    const entry=Object.freeze({...item,key:item.sha256+'.0'});
    if(body)payloads.set(item.id,body);
    LIBRARY.push(entry);
    byId.set(entry.id,entry);byKey.set(entry.key,entry);
  }
}
if(import.meta.env){
  const installed=import.meta.glob('./albums.js',{eager:true,import:'default'});
  const batches=import.meta.glob('./album-parts/batch-*.js',{import:'default'});
  registerSelection(installed['./albums.js'],id=>batches['./album-parts/batch-'+id+'.js']?.());
}
function copy(body){
  if(typeof body!=='string'||!body)throw Error('unknownSong');
  const binary=atob(body),bytes=new Uint8Array(binary.length);
  for(let i=0;i<bytes.length;i++)bytes[i]=binary.charCodeAt(i);
  return bytes;
}
export const builtInByKey=key=>byKey.get(key);
// First-page clips are also used in offline fixture checks.
export const officialMidi=id=>copy(payloads.get(id));
export async function readSelection(id){
  const row=byId.get(id);
  if(!row)throw Error('unknownSong');
  // A fresh typed array for each transfer. Worker postMessage can detach it.
  const bytes=row.batch?copy((await getBatch?.(row.batch))?.[id]):officialMidi(id);
  if(await digest(bytes)!==row.sha256)throw Error('badHash');
  return bytes;
}
