'use strict';

// Build only from reviewed Hub metadata. Run node scripts/build-rvc-voices.cjs
// <directory> [--check] with api-OWNER--REPO.json from the model info endpoint
// (?blobs=true). This step makes no requests and never opens a model file.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const repos = {
  'Moear/AzurLane-RVC-v2': '4d90fbd6f5d976bf2dd7a72ebea10d8e927e29c1',
  'Cinnamomo/rvc_models': '751fa73d636b7026a94702470f7722d57d0bee8b',
  'Richopera/Denia-rvc-v2': '198fa430daf909dad07836f54d5a447cb59daf44',
  'Richopera/nanpiao-rvc-v2': '570b8dbf427ea84f4f33a3c58f103a234a4cf537',
  'Richopera/phrolova-en-rvc-v2': '3e510a7c912d1421be0044ea1ddd576b55973db7',
  'Richopera/Yangyang-rvc-v2': '1ace90ca4bb85dd30c9b3a80b9e60da24c2e5b38',
  'mrmocciai/genshin-impact': 'c6637041394573ac90044237d35047888feb6ba9',
};
const richopera = {
  'Denia-rvc-v2': ['Denia', '达妮娅', '中文', '戈昕宇'],
  'nanpiao-rvc-v2': ['nanzhu', '男漂泊者', '中文', '马洋'],
  'phrolova-en-rvc-v2': ['PhrolovaEN', '弗洛洛', '英语', 'Rae Lim'],
  'Yangyang-rvc-v2': ['Yangyang', '秧秧', '中文', '虫虫'],
};
const games = {
  blue_archive: {family:'蔚蓝档案', characters:['akari','mimori','nonomi','rumi','suzumi','toki']},
  genshin_impact: {family:'原神', characters:['lisa','nilou','shenhe']},
};

// One documented 40 kHz voice per character. These are upstream path tokens,
// not fuzzy matches. Several index names differ from the checkpoint stem.
// Kaveh needs speaker 4; our RVC adapter uses speaker 0. Skip that voice,
// variants without a matching index and the two entries marked "unknown".
const mocci = [
  // checkpoint, display, optional index token, optional directory
  ['aether-v2','空'],
  ['amber-v2','安柏'],
  ['arle_rmvpe','阿蕾奇诺'],
  ['ayaka_400','神里绫华','ayaka_rmvpe'],
  ['beidou_rmvpe','北斗'],
  ['bennett-v2','班尼特','benett-v2'],
  ['candez','坎蒂丝','candez','candez-v2'],
  ['childe-v2','达达利亚'],
  ['chiori_rmvpe','千织'],
  ['clorinde','克洛琳德'],
  ['collei-v2','柯莱','collei'],
  ['dehya_rmvpe','迪希雅'],
  ['eula_rmvpe','优菈','eula-v2'],
  ['faruzan_rmvpe','珐露珊'],
  ['furina_rmvpe','芙宁娜'],
  ['ganyu-v2','甘雨','ganyu'],
  ['hutao-v2','胡桃','hutao'],
  ['jean-v2','琴'],
  ['kazuha-v2','枫原万叶','kazuha'],
  ['keqing-v2','刻晴'],
  ['kirara_rmvpe','绮良良'],
  ['kokomi-v2','珊瑚宫心海','kokomi'],
  ['kujou_sara','九条裟罗'],
  ['layla-v2','莱依拉'],
  ['lisa-v2','丽莎','lisa'],
  ['lumine-v2','荧','lumine-v2-new'],
  ['lynette_rmvpe','琳妮特'],
  ['lyney_rmvpe','林尼'],
  ['mavuika-rmvpe','玛薇卡','mavuika'],
  ['nahida-v2','纳西妲'],
  ['navia_rmvpe','娜维娅'],
  ['neuvillette','那维莱特'],
  ['nilou_rmvpe','妮露'],
  ['paimon_rmvpe','派蒙'],
  ['raiden-ei-rmvpe','雷电影','raiden-ei_rmvpe'],
  ['raiden-puppet-rmvpe','雷电将军','raiden-puppet_rmvpe'],
  ['shenhe_rmvpe','申鹤'],
  ['venti_rmvpe','温迪'],
  ['warderer-v2','流浪者','wanderer-v2'],
  ['wriothesley','莱欧斯利'],
  ['xiangling-v2','香菱','xianling-v2'],
  ['xiao-v2','魈','xiao'],
  ['xinyan-v2','辛焱','xinyan'],
  ['yae-v2','八重神子'],
  ['yanfei','烟绯','yanfei-v2'],
  ['yelan-v2','夜兰'],
  ['yoimiya-v2','宵宫'],
  ['zhongli_rmvpe','钟离'],
];

function buildGroup(snapshot, repo) {
  const revision = repos[repo];
  assert.ok(revision && snapshot.id === repo && snapshot.sha === revision,
    'Review repository, terms and revision before updating ' + repo);
  assert.ok(!snapshot.private && !snapshot.gated && !snapshot.disabled);
  const files = new Map(snapshot.siblings.map(row => [row.rfilename,row]));
  assert.equal(files.size,snapshot.siblings.length);
  function file(name, extension) {
    const row = files.get(name);
    assert.ok(row && name.endsWith(extension) &&
      name.split('/').every(part => /^[\p{L}0-9_-]+(?:\.(?:pth|index))?$/u.test(part)), name);
    assert.ok(Number.isSafeInteger(row.size) && row.size > 0 && row.size === row.lfs.size);
    assert.match(row.lfs.sha256,/^[0-9a-f]{64}$/);
    return {file:name,size:row.size,sha256:row.lfs.sha256};
  }
  function unique(prefix) {
    const matches = [...files.keys()].filter(name => name.startsWith(prefix) && name.endsWith('.pth'));
    assert.equal(matches.length,1,prefix);
    return matches[0];
  }
  const [author, name] = repo.split('/');
  const group = {repo,revision,voices:[]};
  function pair(id,character,family,lang,model,index) {
    group.voices.push({id,character,family,lang,model:file(model,'.pth'),index:file(index,'.index')});
  }
  if (author === 'Moear') {
    assert.ok(!snapshot.cardData?.license && files.has('README.md'));
    for (const entry of [...files.keys()].sort()) {
      if (!entry.endsWith('.pth')) continue;
      const role = entry.split('/')[0];
      assert.equal(entry,role+'/'+role+'.pth');
      const id = 'moear-al-'+Buffer.from(role).toString('hex');
      pair(id,role,'碧蓝航线','日语',entry,role+'/'+role+'.index');
    }
    assert.equal(group.voices.length,50);
  } else if (author === 'Cinnamomo') {
    assert.equal(snapshot.cardData.license,'cc-by-nc-sa-4.0');
    for (const [game, info] of Object.entries(games)) {
      for (const role of info.characters) {
        const prefix = game+'/'+role;
        pair('cinnamomo-'+role,role[0].toUpperCase()+role.slice(1),info.family,'未标语言',
          unique(prefix+'_e'),prefix+'_pitch.index');
      }
    }
  } else if (author === 'mrmocciai') {
    assert.equal(snapshot.cardData.license,'mit');
    assert.ok(files.has('LICENSE'));
    for (const [role, character, token=role, directory=role] of mocci) {
      const candidates = [...files.keys()].filter(key =>
        key.startsWith('model/'+directory+'/') && key.endsWith('.index'));
      assert.equal(candidates.length,1,role);
      const index = candidates[0];
      assert.equal(index.replace(/^model\/[^/]+\/added_IVF\d+_Flat_nprobe_1_/,''),token+'_v2.index');
      pair('mocci-'+role.replaceAll('_','-'),character,'原神','日语',
        'model/weights/'+role+'.pth',index);
    }
  } else {
    assert.equal(snapshot.cardData.license_name,'richopera-voice-model-license-v2.0');
    assert.ok(files.has('LICENSE.md'));
    const [role,character,lang,actor] = richopera[name];
    group.actor = actor;
    // All four upstream cards suggest trying 200e and 150e. Select a single
    // 200e take with the full, uncompressed retrieval index for that role.
    pair('richopera-'+role.toLowerCase(),character,'鸣潮',lang,
      unique(role+'_200e_'),role+'.index');
  }
  return group;
}

function generate(dir) {
  return Object.keys(repos).map(repo => {
    const input = path.join(dir,'api-'+repo.replace('/','--')+'.json');
    return buildGroup(JSON.parse(fs.readFileSync(input,'utf8').replace(/^\uFEFF/,'')),repo);
  });
}

if (require.main === module) {
  const result = generate(process.argv[2]);
  const target = path.join(__dirname,'../main/rvc-voices.json');
  if (process.argv.includes('--check')) assert.deepEqual(JSON.parse(fs.readFileSync(target,'utf8')),result);
  else fs.writeFileSync(target,JSON.stringify(result,null,2)+'\n');
}
module.exports = { buildGroup, generate, repos };
