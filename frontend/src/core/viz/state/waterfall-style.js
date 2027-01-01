export const styles = [
  { id:'crystal', label:'水晶', colors:['#ebf4ff','#fb4663'] },
  { id:'ribbon', label:'流光', colors:['#46ddff','#8e92ff'] },
  { id:'dust', label:'星尘', colors:['#90bfff','#ffe1a7'] },
  { id:'aurora', label:'极光', colors:['#54efbf','#c493ff'] },
  { id:'ember', label:'火焰', colors:['#ffc855','#ff6540'] },
];
export const effectsDefaults = {
  waterfallStyle:'crystal', performanceTier:'auto', exportTier:'high',
  keyFill:100, keyShadow:65, keySpec:35, keySpill:45, afterglow:160, trailMs:240,
  columnWidth:78, manualVolume:75, manualVelocity:90, calm:false, fullRange:true, keyLight:true, keyAO:85, ivoryRoughness:38, ebonyRoughness:22, rings:true,
};

export function applyStyle(id, stage = true) {
  const style=styles.find(s=>s.id===id) || styles[0];
  return { waterfallStyle:style.id, handL:style.colors[0], handR:style.colors[1],
    colorMode:'duet', hueShift:0, lightAdj:0, satAdj:0, glow:stage?1:.5,
    particles:stage, beams:stage, gloss:true, hitLine:true, partScale:stage?1:.35,
    bloom:stage ? .55:.16, flash:stage ? .7:.25, trailMs:stage?240:60, calm:!stage };
}
