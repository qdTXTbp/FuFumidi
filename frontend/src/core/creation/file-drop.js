// During dragover Chromium protects files and paths. Only count file items
// when available. The drop handler still validates the actual list and paths.
export function isFileDrag(transfer, single = false) {
  if (!transfer?.types?.includes('Files')) return false;
  if (!single) return true;
  const exposed = transfer.files?.length || Array.from(transfer.items || []).filter(item => item.kind === 'file').length;
  return exposed <= 1;
}

// A drag from another application has no drag source in this window. On
// cancellation Chromium can omit both dragleave and dragend. Retire only
// the visual offer when dragover stops. A real drop still validates files
// and owns the queue snapshot captured when the drag started.
const offers = new WeakMap();
export function watchFileOffer(event, clear) {
  const zone=event.currentTarget;
  const view=zone?.ownerDocument?.defaultView;
  if(!view)return;
  const previous=offers.get(view);
  if(previous?.zone===zone)return previous.renew();
  previous?.end();
  const controller=new AbortController();
  const options={capture:true,signal:controller.signal};
  let timeout;
  function end(e) {
    if(controller.signal.aborted)return;
    if(e?.type==='blur'&&e.target!==view)return;
    if(e?.type==='keydown'&&e.key!=='Escape')return;
    view.clearTimeout(timeout);
    controller.abort();
    offers.delete(view);
    if(e?.type!=='drop'||!zone.contains(e.target))clear();
  }
  function renew(){
    view.clearTimeout(timeout);
    timeout=view.setTimeout(end,1600);
  }
  for(const type of ['keydown','blur','dragend','pointerdown','pagehide','drop'])view.addEventListener(type,end,options);
  offers.set(view,{zone,end,renew});
  renew();
}

export function leftDropZone(event) {
  const next = event.relatedTarget;
  return !next?.nodeType || !event.currentTarget.contains(next);
}
