// Reproduce the header jump with the real workbench, route and KeepAlive.
export default async function (app) {
  await app.navigate('#/views?tab=edit');
  const click = async selector => {
    const query = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await app.waitFor('!!' + query);
    await app.eval(query + '.click()');
  };
  await app.waitFor('!!document.querySelector(".studio-host .studio-bar")');
  await app.eval('Promise.all(document.getAnimations().filter(a=>a.effect?.target?.classList?.contains("studio-host")).map(a=>a.finished.catch(()=>{}))).then(()=>true)');
  const geometry = '[".studio-host .group-tabs",".studio-host .studio-bar"].map(s=>Math.round(document.querySelector(s).getBoundingClientRect().top)).join(",")';
  const before = await app.eval(geometry);
  for (const [tab,body] of [['singer','.sing-page'],['cover','.cv-wrap'],['singer','.sing-page'],['edit','.edit-view']]) {
    await click('.studio-host .gp-tab[data-view='+tab+']');
    await app.waitFor('!!document.querySelector(".studio-host '+body+'") && location.hash.includes("views?tab='+tab+'")');
    await app.waitFor('!!document.querySelector(".studio-host .gp-tab.on[data-view='+tab+']")');
    app.assert(await app.eval(geometry) === before, 'Fixed tab and project bars: '+tab);
    if (tab === 'singer') {
      await click('[data-guide=sing-tab-banks]');
      await app.waitFor('location.hash.includes("singTab=banks") && !!document.querySelector(".studio-host .sing-page")');
      await click('[data-guide=sing-tab-editor]');
      await app.waitFor('location.hash.endsWith("views?tab=singer")');
    }
  }
  await app.navigate('#/transcode?tab=singer');
  await click('.group-body [data-guide=sing-tab-maker]');
  await app.waitFor('location.hash.includes("transcode?tab=singer") && location.hash.includes("singTab=maker")');
  await app.navigate('#/singer?tab=banks');
  await app.waitFor('!!document.querySelector(".app-main > .sing-page .sn-tab.on[data-guide=sing-tab-banks]")');
}
