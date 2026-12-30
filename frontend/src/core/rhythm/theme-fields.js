// Controls that share geometry must respect every affected layer's lock,
// even if the selected layer is different. Per-layer transforms stay separate.
const paths=['tracks','heads','tails'];
const fieldLayers={
  curve:paths,
  layout:[...paths,'caps','ring','grade'],
  color:['back',...paths,'caps','ring','grade'],
  shape:['heads'], hints:['heads'], size:['heads','tails'],
  tail:['tails'], hold:['tails'], holdColor:['tails'], chordLinks:['tails'],
  burst:['ring'], particles:['ring'], glow:['back','ring'], decay:['ring','grade'],
  guides:['tracks'], centerGuide:['tracks'], comboFx:['back'],back:['back'],
};
export function fieldLocked(theme,field) {
  const affected=fieldLayers[field];
  return !!affected&&theme.layers.some(layer=>layer.locked&&affected.includes(layer.key));
}

// A continuous native input can emit many input events followed by one change.
// Take the starting value before v-model mutates it, but do not create an undo
// point or truncate redo until an actual change has been committed.
export function themeFields(snapshot,checkpoint,restore) {
  let pending=null;
  const changed=()=>JSON.stringify(pending.before)!==JSON.stringify(snapshot());
  function finish(target) {
    if(!pending||target&&pending.target!==target)return false;
    const before=pending.before,dirty=changed();
    pending=null;
    if(dirty)checkpoint(before);
    return dirty;
  }
  function begin(target) {
    if(!target||pending?.target===target)return;
    finish();
    pending={target,before:snapshot()};
  }
  function cancel() {
    if(!pending)return false;
    const before=pending.before,dirty=changed();
    pending=null;
    if(dirty)restore(before);
    return dirty;
  }
  return {begin,finish,cancel,get initial(){return pending?.before;}};
}
