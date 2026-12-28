// E2E：从旧地址进入编排，检查两首曲目的撤销互不影响。
import { dropMidi, expectArrangement, pressControl } from '../workbench-ui.mjs';
import { encodeMidi } from '../../../frontend/src/core/midi.js';

const MIDI_A = Array.from(encodeMidi([{ name: 'TabsUndo A', ch: 0, program: 0, notes: [{ start: 0, end: 4800, midi: 60, vel: 100, ch: 0 }], ccs: [], events: [] }], { division: 480 }));
const MIDI_B = Array.from(encodeMidi([{ name: 'TabsUndo B', ch: 0, program: 0, notes: [{ start: 0, end: 4800, midi: 67, vel: 100, ch: 0 }], ccs: [], events: [] }], { division: 480 }));

export default async function (app) {
  await app.completeFirstRun();
  await dropMidi(app,'tabs-undo-a',MIDI_A);
  await dropMidi(app,'tabs-undo-b',MIDI_B);
  await app.navigate('#/arrange');
  await expectArrangement(app);
  const choose = async id => {
    const selector = '.song-tab[title^="tabs-undo-'+id+'"]';
    await pressControl(app,selector);
    await app.waitFor(`document.querySelector('${selector}.on')`);
    await expectArrangement(app);
  };
  const marker = () => pressControl(app,'.arr-toolbar button[title="加标记"]');
  const undo = () => pressControl(app,'[data-guide=arrange-undo]');
  const check = async (total, redo) => {
    await app.waitFor(`document.querySelector('.arr-stat')?.innerText.includes('${total} 标记') &&
      document.querySelector('[data-guide=arrange-undo]:${total ? 'enabled':'disabled'}') &&
      document.querySelector('[data-guide=arrange-redo]:${redo ? 'enabled':'disabled'}')`,
    { message:'标记 '+total+' 个，可重做 '+redo });
  };
  await choose('a');
  await check(0,false);
  await marker();
  await check(1,false);
  await choose('b');
  await check(0,false);
  await marker();
  await check(1,false);
  await undo();
  await check(0,true);
  await choose('a');
  await check(1,false);
  await undo();
  await check(0,true);
  await app.screenshot('arrange-tabs-undo');
  app.assert(true,'两个曲目的撤销记录互不干扰');
}
