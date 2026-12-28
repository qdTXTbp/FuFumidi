import test from 'node:test';
import assert from 'node:assert/strict';
import { levelOf } from '../src/core/rhythm/difficulty.js';
import { songId, recentSongs, catalogueLinks, filterSongs, highlights, neighbours, playlistGroups,
  personalBests, previewBands, sleeveCaption, libraryCover, membershipChanges } from '../src/core/rhythm/library.js';
import { sleeveScene, sleeveColors, paintSleeve } from '../src/core/rhythm/library-art.js';
import { performanceBackground, publicBackground } from '../src/core/rhythm/theme.js';

test('stage uses the track palette without overwriting personal or chart media', () => {
  assert.equal(performanceBackground().type, 'sleeve');
  assert.equal(performanceBackground(undefined, [{role:'sample'}]).type, 'sleeve');
  for (const role of ['backdrop', 'video']) {
    const assets = [{role:'sample'}, {role}];
    assert.equal(performanceBackground(null, assets).type, 'author');
    for (const type of ['sleeve','image','color','gradient','video','light','stone','author']) {
      const choice = {type, mask: .61, motion: .22, frozen: true};
      assert.equal(performanceBackground(choice, assets).type, type);
      assert.deepEqual(performanceBackground(choice, assets), publicBackground(choice));
    }
  }
});

const a={id:'a',name:'First song'};
const b={id:'b',name:'Second song'};
const c={id:'c',name:'Third song'};
const d={id:'d',name:'Audio',kind:'audio'};

test('Playlist indexing preserves playlist order, MIDI order and shared memberships without duplicating imports',()=>{
  const archive={key:'midi.0',libraryId:'b',libraryIds:['b','a','missing']};
  const detached={key:'detached.0',libraryId:'missing'};
  const lists=[
    {id:'B',name:'B',songIds:['d','b','removed','a','b']},
    {id:'A',name:'A',songIds:['a','d']},
    {id:'C',name:'C',songIds:['d']}
  ];
  const {groups,loose,players,copies,local}=playlistGroups([c,a,b,d],lists,[archive,detached]);
  assert.deepEqual(groups.map(g=>[g.id,g.items.map(songId)]),[['pl:B',['b','a']],['pl:A',['a']],['pl:C',[]]]);
  assert.equal(groups[1].items[0],a);
  assert.deepEqual(loose,[c]);
  assert.deepEqual(local,[detached]);
  assert.equal(copies.get('b'),archive);
  assert.equal(copies.get('a'),archive);
  assert.deepEqual([...players.keys()],['c','a','b']);
  assert.deepEqual(lists[0].songIds,['d','b','removed','a','b']);
  assert.deepEqual(playlistGroups([],[],[]).groups,[]);
});

test('Editing membership preserves concurrent additions, deletions, and non-MIDI entries',()=>{
  const original=new Set(['a','b','disappeared','keptElsewhere']);
  const edited=new Set(['b','c','new','keptElsewhere','invalid']);
  const valid=new Set(['a','b','c','new','keptElsewhere']);
  const ids=['d','a','b','disappeared','new','addedElsewhere'];
  assert.deepEqual(membershipChanges(ids,original,edited,valid),{removed:['a'],added:['c']});
  assert.deepEqual(membershipChanges([],new Set(),new Set(['c','b','a']),valid),{added:['c','b','a'],removed:[]});
});

test('A catalogue ID takes priority over the MIDI fingerprint in favorites, search and play dates',()=>{
  const item={id:'selection-01',key:'midi.0',title:'First song',style:'Moon'};
  const playing=recentSongs([
    {official:item.id,musicKey:item.key,at:13,category:'ranked'},
    {official:item.id,at:11,category:'free'},
    {musicKey:'a',at:29,category:'free'},
    {musicKey:'b',at:40,category:'preview'},
    {musicKey:'c',at:40,category:'external'}
  ]);
  const all=[c,item,b,a];
  assert.equal(songId(item),'selection-01');
  assert.deepEqual([...playing],[[item.id,13],['a',29]]);
  assert.deepEqual(filterSongs(all,{order:'order',playing}),all);
  assert.deepEqual(filterSongs(all,{playing,recent:true}),[a,item]);
  assert.deepEqual(filterSongs(all,{playing,starred:true,favorites:new Set([item.id,'b']),term:'mOoN'}),[item]);
  assert.deepEqual(filterSongs(all,{playing,order:'name'}),[item,a,b,c]);
  assert.deepEqual(all,[c,item,b,a]);
});

test('Recommendations pin the selected track and the arc wraps without repeating short lists',()=>{
  assert.deepEqual(highlights([],null,5),[]);
  assert.deepEqual(highlights([a,b],b,12),[b,a]);
  const rows=Array.from({length:19},(_,i)=>({id:String(i)}));
  const rotation=new Set(Array.from({length:9},(_,i)=>highlights(rows,rows[0],i)).flat());
  assert.equal(rotation.size,19);
  assert.deepEqual(neighbours([a],a),[]);
  assert.deepEqual(neighbours([a,b],a),[{item:b,offset:1}]);
  assert.deepEqual(neighbours([a,b,c],a),[{item:c,offset:-1},{item:b,offset:1}]);
  assert.deepEqual(neighbours(rows,rows[0]).map(x=>x.item.id),['17','18','1','2','3','4']);
  assert.deepEqual(neighbours(rows,rows.at(-1)).map(x=>x.item.id),['16','17','0','1','2','3']);
  assert.deepEqual(neighbours(rows,a),[]);
});

test('Best accuracy keeps raw MIDI apart from level 15 and excludes assistance and nonmatching performances',()=>{
  const option={musicKey:'track.0',official:'selection-03',mode:'fall',lanes:6,normalize:levelOf};
  const score=(level,accuracy,more={})=>({level,accuracy,category:'free',musicKey:option.musicKey,official:option.official,mode:option.mode,lanes:6,...more});
  const records=[
    score('original',84),score('7',95,{rawNotes:true}),score('15',78),
    score('hard',71),score('9',89,{category:'ranked'}),score('9',84),
    score('adaptive',98),score('6',99,{adaptive:true}),
    score('9',96,{noMiss:true}),score('9',99,{veil:true}),score('9',100,{noteMode:'hard'}),
    score('9',100,{category:'preview'}),score('9',99,{category:'external'}),
    score('9',98,{mode:'story'}),score('9',97,{lanes:4}),
    score('9',96,{official:'other'}),score('9',95,{musicKey:'other.0'}),
    score('9',94,{board:'h/9/rhythm/1/exact/bonus'})
  ];
  const map=personalBests(records,option);
  assert.deepEqual([...map].map(([k,s])=>[k,s.accuracy]),[['original',95],['15',78],['9',89]]);
  assert.equal(personalBests(records,{...option,musicKey:''}).size,0);
  assert.equal(personalBests(records,{...option,noteMode:'hard'}).get('9').accuracy,100);
  assert.equal(personalBests(records,{...option,veil:true}).get('9').accuracy,99);
  assert.equal(personalBests(records,{...option,noMiss:true}).get('9').accuracy,96);
});

test('Song covers use local images only and each of the 19 selected songs has its own solid color',()=>{
  const embedded='data:image/webp;base64,YWJj';
  assert.equal(libraryCover(embedded),embedded);
  for(const unsafe of ['file:///test.png','https://test.invalid/a.jpg','data:image/svg+xml;base64,YWJj',null,{}])assert.equal(libraryCover(unsafe),'');
  const scenes='night beam tide sail glass reed sky citrus storm radio night rain reed beam sail sky storm tide glass'.split(' ');
  const covers=scenes.map((scene,i)=>sleeveScene({scene,id:'selection-'+String(i+1).padStart(2,'0')}));
  assert.equal(new Set(covers).size,19);
  for(const scene of covers)assert.ok(sleeveColors(scene).every(Boolean));
  assert.equal(sleeveScene(a),sleeveScene({...a,name:'renamed'}));
});

test('Library duplicates resolve to the MIDI playlist without renaming tracks or relying on names',()=>{
  const item={id:'selection-19',title:'Shared title',entry:{fp:'|168|fedc'},musicKey:'verified.0'};
  const other={id:'song-1',title:'Shared title',entry:{fp:'|190|ffff'},musicKey:'other.0'};
  const playlist={id:'p1',title:'Renamed',entry:{meta:{fp:'Earlier name|168|FEDC'}}};
  const local={id:'other.0',title:'Imported'};
  const links=catalogueLinks([item,other],new Map([[playlist.id,playlist]]),[local]);
  assert.equal(links.aliases.get('selection-19'),playlist);
  assert.equal(links.aliases.get('song-1'),local);
  assert.equal(links.originals.get('p1'),item);
  assert.ok(!playlist.musicKey);
  const verified={...playlist,musicKey:'another.0'};
  const corrected=catalogueLinks([item],new Map([[verified.id,verified]]),[]);
  assert.equal(corrected.aliases.size,0);
  const exact={...playlist,musicKey:'verified.0',entry:{}};
  assert.equal(catalogueLinks([item],new Map([[exact.id,exact]]),[]).aliases.get(item.id),exact);
});

test('Large collections filter by artist and title while preserving the given order',()=>{
  const rows=Array.from({length:1923},(_,n)=>({id:'song-'+n,title:'Piece '+n,artist:n%100?'Piano':'Composer'}));
  const filtered=filterSongs(rows,{term:'comPosER',order:'order'});
  assert.equal(filtered.length,20);
  assert.equal(filtered.at(-1),rows.at(1900));
  assert.equal(filterSongs(rows,{term:'Piece 1922',order:'order'})[0],rows.at(-1));
});

test('Four difficulty cards preserve exact levels, per-record grades and shared cumulative rewards',()=>{
  const records=new Map([
    ['6',{score:12,completion:70}],['7',{score:14,completion:95}],
    ['original',{score:900,completion:100}],['12',{score:120,completion:81}],
  ]);
  const normal=previewBands(records,6,false,0);
  assert.deepEqual(normal.map(b=>b.level),[2,6,9,12]);
  assert.deepEqual(normal.map(b=>b.reward),[20,40,60,0]);
  assert.equal(normal[1].rating,1);
  assert.equal(normal[1].caption,'声动梁尘');
  const active=previewBands(records,15,false,60);
  assert.deepEqual(active.map(b=>b.reward),[0,0,60,0]);
  assert.equal(active[1].level,7);
  assert.equal(active[3].record,undefined);
  const raw=previewBands(records,15,true,120,{1:6});
  assert.equal(raw[3].rating,3);
  assert.equal(raw[1].level,6);
  assert.ok(raw.every(b=>!b.reward));
  assert.deepEqual(active.flatMap(b=>Array.from({length:b.max-b.min+1},(_,n)=>b.min+n)),
    Array.from({length:15},(_,n)=>n+1));
});

test('Large playlist covers cycle through all colors without adjacent repeats',()=>{
  const scenes=Array.from({length:1923},(_,n)=>sleeveScene({id:'song-'+n,batch:1,i:n+19,scene:'sky'}));
  assert.equal(new Set(scenes.slice(0,20)).size,20);
  for(let i=1;i<scenes.length;i++)assert.notEqual(scenes[i],scenes[i-1]);
});

test('Sleeves use one flat base across the thumbnail and the wide hero',()=>{
  const scenes=Array.from({length:20},(_,n)=>sleeveScene({id:'song-'+n,batch:2,i:n+19}));
  assert.equal(new Set(scenes.map(key=>sleeveColors(key)[0])).size,20);
  const noop=()=>{};
  for (const scene of scenes) for (const [w,h] of [[88,88],[860,400]]) {
    const ground=[];
    const ctx={
      save:noop,restore:noop,translate:noop,scale:noop,rotate:noop,beginPath:noop,closePath:noop,
      arc:noop,lineTo:noop,moveTo:noop,fill:noop,stroke:noop,
      fillRect(...bounds){ground.push([this.fillStyle,...bounds]);}
    };
    paintSleeve(ctx,w,h,scene,'song-'+scene);
    const [color]=sleeveColors(scene);
    assert.deepEqual(ground,[[color,0,0,w,h]]);
    const [r,g,b]=color.slice(1).match(/../g).map(hex=>parseInt(hex,16)/255)
      .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    assert.ok(1.05/(.2126*r+.7152*g+.0722*b+.05)>=4.5);
  }
});
test('Sleeve captions separate explicit credits without editing the original title',()=>{
  const title="Let's Go, Crimson Knight! 真红骑士，出发！";
  const item={title:title+'_陈致逸_HOYO-MiX',style:'MIDI'};
  assert.deepEqual(sleeveCaption(item),{title,credit:'陈致逸 & HOYO-MiX'});
  assert.equal(item.title,title+'_陈致逸_HOYO-MiX');
  assert.deepEqual(sleeveCaption({title:title+' - 陈致逸 _ HOYO-MiX'}),{title,credit:'陈致逸 & HOYO-MiX'});
  assert.equal(sleeveCaption({title:'HOYO-MiX - '+title}).title,title);
  assert.equal(sleeveCaption({title:'城市 - 练习_第2版'}).title,'城市 - 练习_第2版');
  assert.equal(sleeveCaption({title:'A_B',artist:'B'}).title,'A');
  assert.deepEqual(sleeveCaption({title,artist:'甲',style:'唱片 · 甲'}),{title,credit:'甲'});
});
