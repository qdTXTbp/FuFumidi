import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');

export default async function (app) {
  await app.completeFirstRun();
  const manifest = { id: 'catalog-fixture', name: 'Catalog Fixture', version: '1.0.0', author: 'Fixture Author', entry: 'index.js', commands: ['hello'] };
  const zip = new AdmZip();
  zip.addFile('plugin.json', Buffer.from(JSON.stringify(manifest)));
  zip.addFile('index.js', Buffer.from("module.exports = ctx => { if (!ctx.settings.get('preset')) ctx.settings.set('preset', 'hello'); ctx.commands.register('hello', () => ctx.settings.get('preset')); };"));
  let pkg = zip.toBuffer();
  let offline = false;
  const server = createServer((req, res) => {
    const channel = req.url.split('/').at(-1);
    if (req.url.includes('/manifest/')) {
      if (offline) { res.writeHead(503); res.end(); return; }
      const plugins = channel === 'stable' ? [{ slug: manifest.id, name: manifest.name, version: manifest.version, summary: 'MIDI fixture', category: 'midi', manifest }] : [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ channel, plugins }));
    } else if (req.url.includes('/download')) {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': pkg.length, 'X-Plugin-Version': manifest.version });
      res.end(pkg);
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = 'http://127.0.0.1:' + server.address().port;
    await app.eval('window.fuBridge.saveSettings({ plugin_platform_url: ' + JSON.stringify(url) + ' })');
    await app.navigate('#/resources?tab=plugins');
    await app.waitFor("!!document.querySelector('.pc .pc-tabs')");
    await app.waitFor("document.querySelector('.pc-card')?.innerText.includes('Catalog Fixture')");
    await app.eval(`(() => { const input = document.querySelector('.pc-filter input'); input.value = 'missing'; input.dispatchEvent(new Event('input')); })()`);
    await app.waitFor("!document.querySelector('.pc-card')");
    await app.eval(`(() => { const input = document.querySelector('.pc-filter input'); input.value = 'fixture author'; input.dispatchEvent(new Event('input')); })()`);
    await app.waitFor("!!document.querySelector('.pc-card')");
    offline = true;
    await app.click('.pc-actions button');
    await app.waitFor("!!document.querySelector('.pc-note[role=status]') && !!document.querySelector('.pc-card')");
    await app.click('.pc-card-foot button');
    await app.waitFor("!!document.querySelector('#pc-store-title')");
    await app.key('Escape');
    await app.waitFor("!document.querySelector('#pc-store-title')");
    await app.click('.pc-card-foot button');
    await app.click('[aria-labelledby="pc-store-title"] .pc-dlg-foot .primary');
    // The store dialog is still leaving while the installation review opens.
    await app.waitFor('!!document.querySelector("[aria-labelledby=pc-install-title] .pc-dlg-foot .primary:enabled")');
    await app.click('[aria-labelledby="pc-install-title"] .pc-dlg-foot .primary');
    await app.waitFor("document.querySelector('.pc-inst-list')?.innerText.includes('Catalog Fixture')");
    assert.equal(await app.eval("window.fuBridge.plugins.list().then(list => list.find(p => p.id === 'catalog-fixture').status)"), 'disabled');
    await app.eval("Array.from(document.querySelectorAll('.pc-inst')).find(el => el.innerText.includes('Catalog Fixture')).querySelector('input').click()");
    await app.waitFor("Array.from(document.querySelectorAll('.pc-inst')).some(el => el.innerText.includes('Catalog Fixture') && el.querySelector('.pc-badge.on'))");
    const result = await app.eval("window.fuBridge.plugins.invoke('catalog-fixture', 'hello', {})");
    assert.equal(result.result, 'hello');
    await app.screenshot('plugin-center-installed');
    offline = false;
    manifest.version = '2.0.0';
    zip.updateFile('plugin.json', Buffer.from(JSON.stringify(manifest)));
    zip.updateFile('index.js', Buffer.from("module.exports = ctx => { ctx.settings.set('preset', 'new'); ctx.commands.register('hello', () => ctx.settings.get('preset')); };"));
    pkg = zip.toBuffer();
    await app.click('[data-filter=update]');
    await app.click('.pc-update-source button');
    await app.waitFor("document.querySelector('.pc-upgrade')?.innerText.includes('2.0.0')");
    await app.screenshot('plugin-center-updates');
    await app.click('.pc-upgrade');
    await app.waitFor('!!document.querySelector("[aria-labelledby=pc-install-title] .pc-dlg-foot .primary:enabled")');
    await app.click('[aria-labelledby="pc-install-title"] .pc-dlg-foot .primary');
    await app.waitFor("document.querySelector('[data-plugin=catalog-fixture] .pc-ver')?.innerText.includes('2.0.0') && !document.querySelector('#pc-install-title')");
    const invoke = () => app.eval("window.fuBridge.plugins.invoke('catalog-fixture', 'hello', {})");
    assert.equal((await invoke()).result, 'new');
    await app.click('[data-plugin=catalog-fixture] .pc-local-details');
    await app.waitFor("!!document.querySelector('.pc-rollback')");
    await app.click('.pc-rollback');
    await app.waitFor("!!document.querySelector('.ed-modal-foot .primary')");
    await app.click('.ed-modal-foot .primary');
    await app.waitFor("document.querySelector('[data-plugin=catalog-fixture] .pc-ver')?.innerText.includes('1.0.0') && !!document.querySelector('[data-plugin=catalog-fixture] .pc-badge.on')");
    assert.equal((await invoke()).result, 'hello');
    await app.click('[data-filter=failed]');
    await app.waitFor("!document.querySelector('[data-plugin=catalog-fixture]')");
    await app.click('[data-filter=all]');
    await app.click('[data-plugin=catalog-fixture] .pc-switch');
    await app.waitFor("!document.querySelector('[data-plugin=catalog-fixture] .pc-badge.on')");
    await app.click('[data-filter=disabled]');
    await app.waitFor("!!document.querySelector('[data-plugin=catalog-fixture]')");
    const removed = await app.eval("window.fuBridge.plugins.uninstall('catalog-fixture', { keepSettings: false })");
    assert.equal(removed.ok, true);
    const after = await app.eval("window.fuBridge.getSettings()");
    assert.equal(after.plugin_platform_url, url);
    assert.equal(after.plugins?.['catalog-fixture'], undefined);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
