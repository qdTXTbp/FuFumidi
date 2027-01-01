export const presets={
  correct:['off','light','strict'], arrange:['off','chamber','acoustic','electric'],
  model:['dettato','piano_pt','miros','muscriptor','yourmt3','transkun','transkun_v2_aug','aria','hft'],
};
export const isRecord=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
export const records=value=>Array.isArray(value)?value.filter(isRecord):[];
function savedPreset(input,key){
  const steps=Array.isArray(input?.steps)?input.steps:[];
  return steps.find(s=>isRecord(s)&&s.type===key)?.preset??input?.[key];
}
// Checkpoints from a retired transcription model cannot describe new audio
// results. MIDI-only recipes skip transcription, so their progress still applies.
export const changedModel=(input,config)=>!!config.asset&&savedPreset(input,'model')!==config.model;
export function settingsForRecipe(input){
  const pick=(key,fallback)=>{
    const value=savedPreset(input,key);
    return presets[key].includes(value)?value:fallback;
  };
  return {correct:pick('correct','light'),arrange:pick('arrange','off'),model:pick('model','dettato'),
    asset:typeof input?.asset==='string'?input.asset:'',budget:[64,128,256].includes(input?.budget)?input.budget:128};
}

export function workbenchSettings(config) {
  const steps=['model','correct','arrange'].map(type=>({type,preset:config[type]}));
  return {name:'workbench',...config,steps};
}
