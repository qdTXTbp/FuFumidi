import test from 'node:test';
import assert from 'node:assert/strict';
import { reactive } from 'vue';
import { WORKSPACE_TABS } from '../src/core/workspace_tabs.js';
import { createWorkMode, canExitWorkMode, createProjectSeek } from '../src/components/editor/work_mode.js';

test('work mode belongs to the current window and restores the ordinary shell outside the six editors', () => {
  const route = reactive({ path:'/views', query:{} });
  const ui = reactive({ immersive:false });
  const mode = createWorkMode(route,ui);
  assert.equal(mode.active.value,false);
  mode.toggle();
  for (const tab of WORKSPACE_TABS) {
    route.query = {tab:tab.id};
    assert.equal(mode.active.value,true,tab.id);
  }
  for (const path of ['/home','/resources','/rhythm','/music']) {
    route.path = path;
    assert.equal(mode.active.value,false,path);
  }
  route.path = '/views';
  ui.immersive = true;
  assert.equal(mode.active.value,false);
  ui.immersive = false;
  assert.equal(mode.active.value,true);
  assert.equal(createWorkMode(route,ui).active.value,false);
  mode.leave();
  assert.equal(mode.active.value,false);
  assert.deepEqual(ui,{immersive:false});
});

test('Escape yields to input, editors, modal surfaces, keyboard capture and fullscreen', () => {
  const exit = (event={},app={},doc={}) => canExitWorkMode(
    {key:'Escape', ...event}, {ui:{},...app}, {querySelectorAll:()=>[], ...doc});
  assert.ok(exit());
  for (const key of ['defaultPrevented','isComposing','repeat','ctrlKey','altKey','metaKey','shiftKey']) {
    assert.ok(!exit({[key]:true}),key);
  }
  for (const tagName of ['INPUT','TEXTAREA','SELECT']) assert.ok(!exit({target:{tagName}}));
  assert.ok(!exit({target:{isContentEditable:true}}));
  assert.ok(!exit({target:{closest:()=>({})}}));
  for (const state of [{dialog:{}},{importPick:{}},{ui:{paletteOpen:true}},{ui:{immersive:true}}]) {
    assert.ok(!exit({},state));
  }
  assert.ok(!exit({}, {}, {fullscreenElement:{}}));
  assert.ok(!exit({}, {}, {documentElement:{dataset:{fullscreen:'true'}}}));
  const layer = rects => ({querySelectorAll:()=>[{getClientRects:()=>rects}]});
  assert.ok(!exit({}, {}, layer([{}])));
  assert.ok(exit({}, {}, layer([])));
});

test('work mode scrubber previews elapsed time, commits once, and leaves local vocal auditions alone', () => {
  const seeks = [];
  const app = reactive({ curSec:10, totalSec:100, progress:0.2, seekRatio:r=>seeks.push(r) });
  const drag = createProjectSeek(app);
  assert.equal(drag.ratio.value,.1);
  drag.begin();
  drag.input(.25);
  app.curSec = 11;
  drag.input(.7);
  assert.equal(drag.seconds.value,70);
  assert.equal(drag.ratio.value,.7);
  assert.deepEqual(seeks,[]);
  drag.finish();
  drag.finish();
  assert.deepEqual(seeks,[.7]);
  drag.begin();
  drag.input(.5);
  drag.cancel();
  drag.finish();
  assert.equal(drag.seconds.value,11);
  assert.deepEqual(seeks,[.7]);
  drag.input(-1);
  drag.input(.6);
  drag.input(2);
  assert.deepEqual(seeks,[.7,0,.6,1]);
});
