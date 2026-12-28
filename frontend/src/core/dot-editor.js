// A kept-alive piano roll owns its selection and undo stack. Do not reuse the
// last selected range when another song or another editor is in front.
import { nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, shallowRef, toRaw } from 'vue';

const current = shallowRef(null);

export function useDotEditor(source) {
  const attach = () => { current.value = source; };
  const detach = () => { if (current.value === source) current.value = null; };
  onMounted(attach);
  onActivated(attach);
  onDeactivated(detach);
  onBeforeUnmount(detach);
}

function active(song) {
  const source = current.value;
  return song && source?.active.value && source.canvas.value && toRaw(source.song.value) === toRaw(song)
    ? source : null;
}

// Read-only consumers never receive the canvas or a history callback.
export function hasDotEditor(song) { return !!active(song); }

export function readEditorSelection(song) {
  const source = active(song);
  if (!source) return null;
  // Selection is a Set maintained by the canvas outside of Vue.
  void source.version.value;
  return { trackIndex: source.trackIndex.value, notes: source.canvas.value.selRef() };
}

export function editorForDot(song) {
  const source = active(song);
  if (!source) return null;
  const canvas = source.canvas.value;
  return {
    canvas,
    version: source.version.value,
    busy: canvas.previewing() || source.busy(),
    ...readEditorSelection(song),
  };
}

export async function selectEditorNotes(song, indices, notes, signal) {
  const source = active(song);
  if (!source || signal?.aborted || source.busy() || source.canvas.value.previewing()) return false;
  const canvas = source.canvas.value;
  if (indices.length) {
    const [primary, ...other] = indices;
    source.trackIndex.value = primary;
    source.editTracks.value = other;
    // EditorCanvas clears the old selection in its track watcher.
    await nextTick();
  }
  if (active(song) !== source || source.canvas.value !== canvas || signal?.aborted) return false;
  canvas.selectNotes(notes);
  if (notes.length) canvas.focusSelection();
  return canvas.selCount() === notes.length;
}
