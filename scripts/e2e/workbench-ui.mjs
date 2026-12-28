import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Drive Chromium's input pipeline so hidden or covered controls fail the test.
async function hitPoint(app, selector) {
  const point = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.disabled || !el.getClientRects().length) return null;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  })()`;
  await app.waitFor(`document.querySelector(${JSON.stringify(selector)})?.offsetWidth`, { message:'控件可见 ' + selector });
  if (!(await app.eval(point))) {
    const { root } = await app.send('DOM.getDocument', {depth:0});
    const { nodeId } = await app.send('DOM.querySelector', {nodeId:root.nodeId, selector});
    await app.send('DOM.scrollIntoViewIfNeeded', { nodeId });
  }
  await app.waitFor(point, { message:'控件可操作 ' + selector });
  return app.eval(point);
}

export async function pressControl(app, selector) {
  const point = await hitPoint(app, selector);
  await app.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...point});
  await app.send('Input.dispatchMouseEvent', {type:'mousePressed', button:'left', buttons:1, clickCount:1, ...point});
  await app.send('Input.dispatchMouseEvent', {type:'mouseReleased', button:'left', buttons:0, clickCount:1, ...point});
}

// Drop the fixture on the same library target as a file from Explorer, then
// confirm its playlist. No app-side import API or knowledge of store IDs.
export async function dropMidi(app, name, bytes) {
  const target = await hitPoint(app, '[data-guide=sidebar-import]');
  const directory = await mkdtemp(join(tmpdir(), 'fufumidi-arrange-'));
  const file = join(directory, name + '.mid');
  try {
    await writeFile(file, Uint8Array.from(bytes));
    const data = { items:[], files:[file], dragOperationsMask:1 };
    for (const type of ['dragEnter','dragOver','drop']) {
      await app.send('Input.dispatchDragEvent', { type, ...target, data });
    }
    await pressControl(app, '.ed-modal-mask[aria-label="导入到歌单"] button.primary');
    await app.waitFor(`document.querySelector('.song-tab.on[title^="${name}"]')`, { timeout:20000, message:'导入并打开 ' + name });
  } finally {
    await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  }
}

export async function expectArrangement(app) {
  await app.waitFor(`location.hash.startsWith('#/views?') && location.hash.includes('tab=edit') && location.hash.includes('panel=arrange') &&
    document.querySelector('.studio-heading .gp-tab.on[data-view=edit]') &&
    document.querySelector('[data-editor-panel=arrange][aria-pressed=true]') &&
    document.querySelector('.arrange-page [data-guide=arrange-step]')?.offsetWidth`,
  { timeout:25000, message:'编排位于编辑标签内' });
}
