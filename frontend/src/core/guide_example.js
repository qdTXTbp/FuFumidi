import { morning } from './guide_lessons.js';
import { fromMidi, rangeOf } from './creation/document.js';
import { addNote } from './creation/review.js';

// CreationRoll uses this local document rather than the real project store.
// No history, imports, downloads, device change, save or connection to a user file.
export function exampleScore(){
  return {
    doc:fromMidi(morning()), track:'', focus:'', muted:[], startBar:1, endBar:0,
    playhead:0, zoom:.75, panel:'review', changed:false,
    get timeline(){return this.doc;},
    get region(){return rangeOf(this.doc,this.startBar,this.endBar);},
    edit(fn,_label,operation){
      const next=fn(this.doc);
      if(!next||next===this.doc)return;
      this.doc=next;
      if(operation==='review'||operation==='add')this.changed=true;
    },
    insert({start,midi}){
      const track=this.track||this.doc.tracks[0].id;
      this.edit(doc=>addNote(doc,track,{midi,start,end:start+doc.tpb/2,vel:84}),'','add');
    },
  };
}
