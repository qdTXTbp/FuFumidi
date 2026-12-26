// Source snapshots are references to immutable editor versions, never to the
// transport. Conversion, video preview and export use the same zero-based song.
import {asSong,clock,ensure,rangeOf} from './document.js';
import {groupStems,selectRegion} from './selection.js';

export function snapshot(project,doc,region,muted=[]) {
  const index=project.versions.findIndex(v=>v.id===project.head);
  ensure(index>=0,'missing');
  const version=project.versions[index];
  const inputs=project.assets.filter(a=>!a.version||a.version===version.id)
    .filter(a=>a.sha256&&!['export','product'].includes(a.kind)).map(({id,kind,sha256})=>({id,kind,sha256}));
  return {id:project.id,version:version.id,sequence:index+1,sha256:version.sha256,
    name:project.name,doc,region:{...region},muted:[...muted],inputs};
}
export function withBars(source,first,last) {
  return {...source,region:rangeOf(source.doc,first,last)};
}
export function cutSong(doc,name=doc.name) {
  const song=asSong(doc);
  if (doc.length>0) {
    song.totalTicks=song.playbackTailStart=doc.length;
    song.totalSec=clock(doc).sec(doc.length);
  }
  song.name=name;
  return song;
}
export function renderSource(source) {
  const {doc,region,muted=[]}=source;
  ensure(doc&&region?.end>region.start,'range');
  const cut=selectRegion(doc,region,{muted,keepLength:true});
  // A muted note in the source editor stays muted in all formats, including XML.
  for(const tr of cut.tracks)tr.notes=tr.muted?[]:tr.notes.filter(n=>!n.muted);
  const name=[source.name,source.sequence?'v'+source.sequence:'',region.first+'-'+region.last].filter(Boolean).join(' · ');
  cut.name=name;
  const song=cutSong(cut,name),stems=groupStems(cut);
  const seconds=song.totalSec;
  ensure(seconds>0&&Number.isFinite(seconds),'range');
  return {source,cut,song,stems,seconds};
}
export function soloSong(song,index) {
  // Keeping setup tracks is important for pedals/programs on another shared channel.
  return {...song,tracks:song.tracks.map((tr,i)=>({...tr,index:i,notes:i===index?tr.notes:[]}))};
}
