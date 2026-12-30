import { ref, shallowRef } from 'vue';
import { sceneSnapshot,scenePrefs } from '../core/viz/scenes/settings.js';

const sceneKey='fufumidi_scene_styles';
function readStyles(){
  try{return sceneSnapshot(JSON.parse(localStorage.getItem(sceneKey)));}
  catch{return sceneSnapshot();}
}
export const stageStyles=shallowRef(readStyles());
export function updateStyle(scene,patch){
  const value=scenePrefs(scene,{...stageStyles.value[scene],...patch});
  stageStyles.value={...stageStyles.value,[scene]:value};
  try{ localStorage.setItem(sceneKey,JSON.stringify(stageStyles.value)); }
  catch{ /* Keep using the in-memory preferences for a read-only profile. */ }
}
export function sharedSceneOptions(){
  let prefs;
  try{prefs=JSON.parse(localStorage.getItem('fufumidi_viz'));}
  catch{ /* Missing legacy settings are handled by stagePrefs. */ }
  return {...prefs,aScene:stoneScene.value,scenes:stageStyles.value};
}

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
