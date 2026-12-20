import { ref } from 'vue';

// Both pages are kept alive, so selecting a scene on either page must also
// invalidate an already prepared frame on the other.
function readScene() {
  try {
    return JSON.parse(localStorage.getItem('fufumidi_viz') || '{}')?.aScene;
  } catch { return null; }
}
export const stoneScene = ref(readScene() === 'court' ? 'court' : 'classic');

export function selectStoneScene(scene) {
  stoneScene.value = scene === 'court' ? 'court' : 'classic';
  try {
    const prefs = JSON.parse(localStorage.getItem('fufumidi_viz') || '{}');
    localStorage.setItem('fufumidi_viz', JSON.stringify({...prefs,aScene:stoneScene.value}));
  } catch { /* A disabled store still permits switching for this session. */ }
}
