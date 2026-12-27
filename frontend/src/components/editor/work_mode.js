import { computed, ref } from 'vue';
import { isEditableTarget } from '../../core/transport_keys.js';

export const workModeKey = Symbol('studioWorkMode');

// A single root instance survives KeepAlive navigation for this window.
export function createWorkMode(route, ui) {
  const enabled = ref(false);
  const active = computed(() => enabled.value && route.path === '/views' && !ui.immersive);
  return {
    active,
    toggle() { enabled.value = !enabled.value; },
    leave() { enabled.value = false; },
  };
}

export function canExitWorkMode(event, state, doc) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing ||
      event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
      doc.fullscreenElement || doc.documentElement?.dataset?.fullscreen === 'true' ||
      state.dialog || state.importPick || state.ui.immersive ||
      Object.entries(state.ui).some(([k,v]) => k.endsWith('Open') && v)) return false;
  if (isEditableTarget(event.target) ||
      event.target?.closest?.('[role="textbox"],[role="combobox"],[role="spinbutton"],[role="menu"]')) return false;
  const layers = '.overlay,.ed-modal-mask,.mx-overlay,.ctx-mask,.tk-menu-mask,[role="dialog"],[aria-modal="true"],dialog[open],[role="menu"],[data-shortcut-recording="true"]';
  return !Array.from(doc.querySelectorAll(layers)).some(el => el.getClientRects().length);
}

// Keep playback running through a drag. Seek once on release to avoid
// restarting the synth at every pointer event. Keyboard changes are immediate.
export function createProjectSeek(app) {
  const draft = ref(null);
  const clamp = value => Math.max(0, Math.min(1, Number(value) || 0));
  const ratio = computed(() => draft.value ?? clamp(app.totalSec > 0 ? app.curSec / app.totalSec : app.progress));
  const seconds = computed(() => draft.value === null ? app.curSec : draft.value * app.totalSec);
  function cancel() { draft.value = null; }
  return {
    ratio, seconds, cancel,
    begin() { draft.value = ratio.value; },
    input(value) {
      if (draft.value === null) app.seekRatio(clamp(value));
      else draft.value = clamp(value);
    },
    finish() {
      if (draft.value === null) return;
      const destination = draft.value;
      cancel();
      app.seekRatio(destination);
    },
  };
}
