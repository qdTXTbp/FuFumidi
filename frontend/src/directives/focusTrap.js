// Trap Tab in the innermost visible dialog, including fixed-position controls.
// An outer panel must not steal focus from a new modal during a transition.
const selector = 'button,input,select,textarea,a[href],[tabindex],[contenteditable="true"]';
const active = [];
function eligible(node) {
  if(!node?.isConnected||node.tabIndex<0||node.matches(':disabled')||
    node.closest('[inert],[hidden],[aria-hidden="true"]')||!node.getClientRects().length)return false;
  return getComputedStyle(node).visibility==='visible';
}
const controls=el=>Array.from(el.querySelectorAll(selector)).filter(eligible);
const focus=el=>el?.focus({preventScroll:true});

export const vFocusTrap = {
  mounted(el) {
    if (!el || el.dataset.focusTrap === '1') return;
    el.dataset.focusTrap = '1';
    const doc=el.ownerDocument;
    const prev=doc.activeElement;
    active.push(el);
    const onKey = e => {
      if(el.getAttribute('aria-modal')==='false'||e.key!=='Tab'||e.defaultPrevented||e.isComposing||active.at(-1)!==el)return;
      const els=controls(el);
      const current=els.indexOf(doc.activeElement);
      if(current<0||current===(e.shiftKey?0:els.length-1)){
        e.preventDefault();
        focus(e.shiftKey?els.at(-1):els[0]);
      }
    };
    el.addEventListener('keydown',onKey);
    const raf=requestAnimationFrame(()=>{
      if(!el.isConnected||active.at(-1)!==el||el.contains(doc.activeElement))return;
      const items=controls(el);
      const start=items.find(x=>x.hasAttribute('autofocus'))||items[0];
      if(start)focus(start);
      else if(el.tabIndex<0){el.tabIndex=-1;focus(el);}
    });
    el._focusTrapCleanup=()=>{
      cancelAnimationFrame(raf);
      el.removeEventListener('keydown',onKey);
      delete el.dataset.focusTrap;
      const index=active.indexOf(el);
      if(index<0)return;
      active.splice(index,1);
      if(index!==active.length)return;
      // Preserve an explicitly chosen destination, e.g. after changing pages.
      if(doc.activeElement!==doc.body&&doc.activeElement?.isConnected&&!el.contains(doc.activeElement))return;
      if(eligible(prev))focus(prev);
      else if(active.length)focus(controls(active.at(-1))[0]);
    };
  },
  unmounted(el) {
    el._focusTrapCleanup?.();
    delete el._focusTrapCleanup;
  }
};
