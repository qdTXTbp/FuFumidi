import test from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import { readScore, decodeXml } from '../src/core/score-container.js';
import { parseMusicXMLToSong, validateScoreMidi } from '../src/core/musicxml.js';
import { parseMidi } from '../src/core/midi.js';

const note = '<note><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><staff>2</staff><lyric><text>试</text></lyric></note>';
const at = '<attributes><divisions>1</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>';
const intro='<part-list><score-part id="P1"><part-name>Keys</part-name></score-part></part-list>';
function sample(timewise=false){
  const tag=timewise?'score-timewise':'score-partwise';
  const part=body=>'<part id="P1">'+body+'</part>';
  const bars=[at+note,'',note].map((body,i)=>'<measure number="'+(i+1)+'">'+(timewise?part(body):body)+'</measure>').join('');
  return '<'+tag+' xmlns="urn:test" version="4.0">'+intro+(timewise?bars:part(bars))+'</'+tag+'>';
}
test('X01 · BOM, UTF-16, legacy declarations, corrupt/contradictory XML',()=>{
  const body='<?xml version="1.0" encoding="UTF-16"?>'+sample();
  const bytes=Buffer.from('\ufeff'+body,'utf16le');
  assert.equal(decodeXml(bytes).xml,body);
  assert.equal(decodeXml(bytes.swap16()).xml,body);
  assert.equal(decodeXml(Buffer.from('\ufeff'+sample())).xml,sample());
  assert.throws(()=>decodeXml(Buffer.from('\ufeff'+body)),/mismatch/);
  assert.throws(()=>decodeXml(Buffer.from([255,255,0])),/invalid/);
  assert.throws(()=>decodeXml(Buffer.from('<!DOCTYPE x [<!ENTITY y "test">]>')),/DTD/);
  for(const [enc,b,expected] of [['GB18030',[0xd6,0xd0],'中'],['Shift_JIS',[0x82,0xa0],'あ']]){
    const data=Buffer.concat([Buffer.from('<?xml version="1.0" encoding="'+enc+'"?>'),Buffer.from(b)]);
    assert.ok(decodeXml(data).xml.endsWith(expected));
  }
});
test('X02 · namespace + timewise preserving empty bar, lyrics, staff, and real MIDI round trip',()=>{
  const results=[sample(),sample(true)].map(xml=>{
    const song=parseMusicXMLToSong(xml,'test.mid');
    const midi=parseMidi(validateScoreMidi(song));
    const notes=midi.tracks.flatMap(tr=>tr.notes);
    assert.equal(notes.length,2);
    assert.equal(notes[1].start,4*song.tpb);
    assert.equal(notes[1].staff,2);
    assert.ok(midi.tracks.some(tr=>tr.events.some(e=>e.type==='lyric'&&e.text==='试')));
    return notes.map(n=>[n.start,n.end,n.midi]);
  });
  assert.deepEqual(...results);
  for(const bad of ['<opus/>','<x/>','<score-timewise><measure>'])assert.throws(()=>parseMusicXMLToSong(bad,'bad.mid'));
});
test('X03 · MXL selects declared nested score, rejects ambiguous, corrupt, unsafe and oversized archives',async()=>{
  const zip=new AdmZip();
  zip.addFile('谱/乐曲.musicxml',Buffer.from(sample()));
  assert.equal((await readScore(zip.toBuffer())).warnings.length,1);
  zip.addFile('unrelated.xml',Buffer.from('<other/>'));
  await assert.rejects(readScore(zip.toBuffer()),/ambiguous/);
  zip.addFile('META-INF/container.xml',Buffer.from('<container><rootfiles><rootfile full-path="unrelated.xml" media-type="application/pdf"/><rootfile full-path="谱/乐曲.musicxml"/></rootfiles></container>'));
  const data=zip.toBuffer();
  assert.equal((await readScore(data)).xml,sample());
  await assert.rejects(readScore(data.subarray(0,data.length-2)));
  const unsafe=Buffer.from(data.toString('latin1').replaceAll('unrelated.xml','../unsafe.xml'),'latin1');
  await assert.rejects(readScore(unsafe),/path/);
  const encrypted=Buffer.from(data);encrypted[6]|=1;
  await assert.rejects(readScore(encrypted),/encrypted/);
  const huge=Buffer.from(data);huge.writeUInt32LE(0x70000000,huge.indexOf(Buffer.from('PK\x01\x02'))+24);
  await assert.rejects(readScore(huge),/limit/);
});
