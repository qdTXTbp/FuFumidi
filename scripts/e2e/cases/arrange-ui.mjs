// E2E：从编辑切到编排，检查时间线、校对、标记和区间。
import { dropMidi, expectArrangement, pressControl } from '../workbench-ui.mjs';
import { encodeMidi } from '../../../frontend/src/core/midi.js';

const MIDI = Array.from(encodeMidi([
  { name: '钢琴', ch: 0, program: 0, notes: [{ start: 0, end: 1920, midi: 60, vel: 100, ch: 0 }], ccs: [], events: [] },
  { name: '弦乐', ch: 1, program: 48, notes: [{ start: 960, end: 2880, midi: 72, vel: 90, ch: 1 }], ccs: [], events: [] },
], { division: 480 }));

export default async function (app) {
  await app.completeFirstRun();
  await dropMidi(app, 'e2e-arrange', MIDI);
  const click = selector => pressControl(app, selector);
  await app.navigate('#/views?tab=edit');
  await click('[data-editor-panel=arrange]');
  await expectArrangement(app);
  await app.waitFor('document.querySelector("[data-guide=arrange-canvas] canvas")?.offsetWidth && document.querySelector("[data-guide=review-step]:enabled")', {message:'编排画布可见且可切换校对'});
  await click('[data-guide=review-step]');
  await app.waitFor('document.querySelector("[data-guide=review-step][aria-pressed=true]") && !document.querySelector("[data-guide=arrange-canvas]")?.offsetWidth');
  await click('[data-guide=arrange-step]');
  await app.waitFor('document.querySelector("[data-guide=arrange-step][aria-pressed=true]") && document.querySelector("[data-guide=arrange-canvas]")?.offsetWidth');
  const count = (label, value) => app.waitFor(`document.querySelector('.arr-stat')?.innerText.includes('${value} ${label}')`, {message:label+' 数量为 '+value});
  const toolbar = title => click('.arr-toolbar button[title="'+title+'"]');
  await count('片段', 2);
  await toolbar('加标记');
  await count('标记', 1);
  await toolbar('加标记');
  await count('标记', 2);
  await toolbar('加区间');
  await count('区间', 1);
  await toolbar('全览');
  const rect = await app.eval('document.querySelector("[data-guide=arrange-canvas] canvas").getBoundingClientRect().toJSON()');
  const mouse = (type, dx, buttons) => app.send('Input.dispatchMouseEvent', {
    type, x:rect.left+dx, y:rect.top+10, button:'left', buttons, clickCount:1,
  });
  const end = Math.min(420,rect.width-20);
  app.assert(end>220,'标尺有足够空间创建区间');
  await mouse('mousePressed',180,1);
  await mouse('mouseMoved',(end+180)/2,1);
  await mouse('mouseMoved',end,1);
  await mouse('mouseReleased',end,0);
  await count('区间', 2);
  await click('[data-guide=arrange-undo]');
  await count('区间', 1);
  await click('[data-guide=arrange-redo]');
  await count('区间', 2);
  await app.screenshot('arrange-view');
  await click('[data-editor-panel=roll]');
  await app.waitFor('document.querySelector(".edit-view")?.offsetWidth && !location.hash.includes("panel=arrange")');
  await click('[data-editor-panel=arrange]');
  await expectArrangement(app);
  await count('标记', 2);
  await count('区间', 2);
  app.assert(true,'切换钢琴卷帘和编排后保留标记和区间');
}
