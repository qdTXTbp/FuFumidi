import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { computed } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import { createRouter, createMemoryHistory } from 'vue-router';

const source = readFileSync(new URL('../src/components/ModelCatalogLinks.vue', import.meta.url), 'utf8');
const { descriptor, errors } = parse(source, { filename: 'ModelCatalogLinks.vue' });
assert.deepEqual(errors, []);
const script = compileScript(descriptor, { id: 'model-catalog-links' }).content
  .replace(/^import .+$/gm, '').replace('export default', 'const component =');

async function mount(group, from) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['/resources', '/transcode', '/transcribe'].map(path => ({ path, component: {} })),
  });
  await router.push(from);
  const component = runInNewContext(script + '\ncomponent', {
    computed, Icon: {}, t: text => text, useRouter: () => router,
  });
  return { router, ...component.setup({ group }, { expose() {} }) };
}

for (const [from, group, categories] of [
  ['/transcode?tab=score&source=private', 'omr', ['omr']],
  ['/transcode?tab=transcribe', 'transcribe', ['transcribe']],
  ['/transcribe', 'audio', ['separate', 'other']],
]) {
  test('model links: ' + group + ' goes to its catalog and Back restores the original route', async () => {
    const { router, links, open } = await mount(group, from);
    assert.deepEqual(Array.from(links.value, link => link.id), categories);
    for (const category of categories) {
      await open(category);
      assert.equal(router.currentRoute.value.fullPath, '/resources?tab=model&m=' + category);
      const restored = new Promise(resolve => {
        const stop = router.afterEach(to => { stop(); resolve(to.fullPath); });
      });
      router.back();
      assert.equal(await restored, from);
    }
  });
}

test('model links reject arbitrary destinations without a desktop bridge or external navigation', async () => {
  const { router, links, open } = await mount('unknown', '/transcribe');
  assert.equal(links.value.length, 0);
  await open('https://invalid.example/');
  await open('plugins');
  assert.equal(router.currentRoute.value.fullPath, '/transcribe');
  const known = await mount('omr', '/transcode?tab=score');
  await known.open('gpt');
  assert.equal(known.router.currentRoute.value.fullPath, '/transcode?tab=score');
});
