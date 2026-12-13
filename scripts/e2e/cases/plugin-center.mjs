import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');

export default async function (app) {
  const manifest = { id: 'catalog-fixture', name: 'Catalog Fixture', version: '1.0.0', author: 'Fixture Author', entry: 'index.js', commands: ['hello'] };
  const zip = new AdmZip();
  zip.addFile('plugin.json', Buffer.from(JSON.stringify(manifest)));
  zip.addFile('index.js', Buffer.from("module.exports = (ctx) => ctx.commands.register('hello', () => 'hello');"));
  const pkg = zip.toBuffer();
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
    await app.navigate('#/plugins');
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
    await app.click('.pc-dlg-foot .primary');
    await app.waitFor("!!document.querySelector('#pc-install-title')");
    await app.click('.pc-dlg-foot .primary');
    await app.waitFor("document.querySelector('.pc-inst-list')?.innerText.includes('Catalog Fixture')");
    assert.equal(await app.eval("window.fuBridge.plugins.list().then(list => list.find(p => p.id === 'catalog-fixture').status)"), 'disabled');
    await app.eval("Array.from(document.querySelectorAll('.pc-inst')).find(el => el.innerText.includes('Catalog Fixture')).querySelector('input').click()");
    await app.waitFor("Array.from(document.querySelectorAll('.pc-inst')).some(el => el.innerText.includes('Catalog Fixture') && el.querySelector('.pc-badge.on'))");
    const result = await app.eval("window.fuBridge.plugins.invoke('catalog-fixture', 'hello', {})");
    assert.equal(result.result, 'hello');
    await app.screenshot('plugin-center-installed');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
