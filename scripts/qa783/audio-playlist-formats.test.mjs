import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import playlists from '../../main/audio-playlist-formats.js';

const {readAudioPlaylist: read, formatAudioPlaylist: encode, isAudioPlaylist} = playlists;

async function fixture(t) {
  const temp = await fs.realpath(tmpdir());
  const folder = await fs.mkdtemp(path.join(temp, 'fufu-audio-playlist-'));
  t.after(async () => {
    assert.equal(path.dirname(folder), temp);
    assert.match(path.basename(folder), /^fufu-audio-playlist-[\w-]+$/);
    assert.equal(await fs.realpath(folder), folder);
    await fs.rm(folder, {recursive:true, force:true});
  });
  const dir = path.join(folder, '我的歌单');
  const write = async (name, body = 'test fixture: manifest parsing only') => {
    const target = path.join(dir, name);
    assert.ok(path.relative(folder, target) && !path.relative(folder, target).startsWith('..'));
    await fs.mkdir(path.dirname(target), {recursive:true});
    await fs.writeFile(target, body, {flag:'wx'});
    return target;
  };
  const list = (name, rows) => write(name, rows.join('\r\n'));
  return {dir, folder, write, list};
}

test('M3U reads Unicode, BOM, EXTINF commas and preserves repeated entries in order', async t => {
  const {write, list} = await fixture(t);
  const first = await write('唱片/01 雪.flac'), second = await write('声部.wav');
  const file = await list('参考.m3u', ['\uFEFF#EXTM3U', '#PLAYLIST:春日', '#EXTINF:123.5,第一, 乐章',
    '#EXTART:弦乐', '#EXTALB:集锦', '"唱片\\01 雪.flac"', second, './唱片/01 雪.flac']);
  const r = await read(file);
  assert.deepEqual([r.format, r.name, r.skipped.length], ['m3u', '春日', 0]);
  assert.deepEqual(r.entries.map(x => x.path), [first, second, first]);
  assert.deepEqual(r.entries[0], {path:first, durationSec:123.5, title:'第一, 乐章', artist:'弦乐', album:'集锦'});
  assert.deepEqual(r.entries[1], {path:second});
  assert.deepEqual(r.entries[2], {path:first});
});

test('M3U8 rejects HLS and invalid UTF-8. Legacy Chinese / UTF-16 playlists decode without replacement characters', async t => {
  const {write, list} = await fixture(t);
  assert.ok(isAudioPlaylist('播放.M3U8') && isAudioPlaylist('a.CuE'));
  assert.ok(!isAudioPlaylist('a.cue.exe') && !isAudioPlaylist(null));
  const song = await write('测试.mp3');
  const legacy = Buffer.from([0xb2,0xe2,0xca,0xd4,0x2e,0x6d,0x70,0x33]);
  const m3u = await write('测试.m3u', legacy);
  assert.equal((await read(m3u)).entries[0].path, song);
  const utf16 = await write('旧.pls', Buffer.from('\ufeff[playlist]\rFile1=测试.mp3\r', 'utf16le'));
  assert.equal((await read(utf16)).entries[0].path, song);
  await assert.rejects(read(await write('坏.m3u8', legacy)), {code:'PLAYLIST_ENCODING'});
  await assert.rejects(read(await write('0.pls', 'abc\0def')), {code:'PLAYLIST_ENCODING'});
  await assert.rejects(read(await list('stream.m3u8', ['#EXTM3U', '#EXT-X-VERSION:3', '测试.mp3'])), {code:'HLS_PLAYLIST'});
});

test('PLS ignores declared allocation size, orders by numeric FileN and isolates unrelated sections', async t => {
  const {write, list} = await fixture(t);
  const one = await write('原声.m4a'), two = await write('x=y.mp3');
  const p = await list('本地.PLS', ['[Playlist]','NumberOfEntries=9999999999','Title10 = 曲=名','Length10=202',
    'File10 = "x=y.mp3"', 'Title1=独奏','file1=原声.m4a', 'File1=替换.mp3','Length1=-1','Title5=missing',
    'File2=x=y.mp3','[other]','File3=原声.m4a']);
  const {entries, skipped} = await read(p);
  assert.deepEqual(entries.map(x => x.path), [one,two,two]);
  assert.equal(entries[0].durationSec, undefined);
  assert.equal(entries[0].title, '独奏');
  assert.equal(entries[2].title, '曲=名');
  assert.equal(entries[2].durationSec, 202);
  assert.deepEqual(skipped, [{line:8, code:'DUPLICATE_INDEX'}, {line:10, code:'MISSING_FILE'}]);
});

test('CUE interprets exact CD frames, excludes synthetic gaps, resets per image and retains titles and performers', async t => {
  const {write, list} = await fixture(t);
  const a = await write('Disc A.flac'), b = await write('Disc B.wav');
  const cue = await list('两张.cue', ['PERFORMER "乐团"', 'TITLE "音乐会"', 'FILE "Disc A.flac" WAVE',
    ' TRACK 01 AUDIO', ' TITLE "序曲"', ' PREGAP 00:02:00', ' INDEX 01 00:00:10', ' INDEX 02 00:10:01',
    ' TRACK 02 AUDIO', ' TITLE "独奏"', ' PERFORMER "小提琴"', ' INDEX 00 03:02:73', ' INDEX 01 03:03:74',
    ' FILE Disc B.wav\tWAVE', 'TRACK 03 AUDIO', 'INDEX 01 00:00:00']);
  const r = await read(cue);
  const frame = (3 * 60 + 3) * 75 + 74;
  assert.equal(r.name, '音乐会');
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.entries.map(e => [e.trackNumber,e.album,e.artist,e.path,e.startFrame,e.endFrame]), [
    [1,'音乐会','乐团',a,10,frame], [2,'音乐会','小提琴',a,frame,undefined], [3,'音乐会','乐团',b,0,undefined],
  ]);
  const [first, second] = r.entries;
  assert.equal(first.title,'序曲');
  assert.equal(first.endSec, second.startSec);
  assert.equal(first.durationSec, (frame - 10) / 75);
  assert.equal(second.endSec, undefined);
  assert.equal(second.title,'独奏');
});

test('CUE skips a corrupt image instead of extending a slice or leaking its FILE into the next image', async t => {
  const {write, list} = await fixture(t);
  const local = await write('data.ape');
  const image = ['FILE "data.ape" WAVE', 'TRACK 1 AUDIO'];
  const cue = await list('隔离.cue', [
    ...image, 'INDEX 01 00:00:75',
    ...image, 'INDEX 01 00:60:01',
    ...image, 'INDEX 01 00:00:00', 'TRACK 02 AUDIO', 'INDEX 01 00:00:00',
    ...image, 'INDEX 01 00:00:02', 'TRACK 02 AUDIO', 'INDEX 01 00:00:01',
    ...image, 'INDEX 00 00:00:02',
    ...image, 'INDEX 01 00:00:00', 'INDEX 01 00:00:03',
    ...image, 'INDEX 01 00:00:00', 'TRACK 02 MODE1/2352', 'INDEX 01 00:30:03',
    'FILE broken', 'TRACK 1 AUDIO', 'INDEX 01 00:00:00',
    'FILE "https://example.invalid/data.ape" WAVE','TRACK 1 AUDIO','INDEX 01 00:00:00',
    ...image, 'INDEX 01 00:00:07']);
  const r = await read(cue);
  assert.deepEqual(r.entries.map(e => [e.path, e.startFrame]), [[local, 7]]);
  assert.equal(r.skipped.length, 9);
  assert.ok(r.skipped.slice(0, 8).every(x => x.code === 'INVALID_CUE'));
});

test('Only explicitly granted local audio references are considered, no networks, devices, recursion, sibling-prefix escapes or traversal', async t => {
  const {write, list} = await fixture(t);
  const a = await write('安全.opus'), b = await write('../我的歌单2/其它.opus');
  const invalid = [
    '../我的歌单2/其它.opus', '..\\我的歌单2\\其它.opus', 'file:///' + a, 'https://example.invalid/音乐.mp3',
    '\\\\example.invalid\\share\\x.mp3', '//example.invalid/share/x.mp3', '\\\\?\\C:\\fake.mp3', '\\\\.\\device\\fake.mp3',
    'C:relative.mp3','C:\\alternate.flac:ads.mp3','NUL.mp3','lpt1.flac','AUX.aiff','dir.\\x.opus','.. \\x.opus',
    'sub/../../x.opus', 'some\tpath.ogg', 'movie.exe', 'file.lnk', 'list.cue','list.m3u8','list.pls','missing.mp3',
  ];
  const file = await list('list.m3u8', ['#EXTM3U', '', b, '#EXTINF:20,禁止泄漏', ...invalid, '安全.opus']);
  const r = await read(file);
  assert.deepEqual(r.entries, [{path:a}]);
  assert.equal(r.skipped.length, invalid.length + 1);
  assert.deepEqual(r.skipped[0], {line:3, code:'OUTSIDE_ROOT'});
  assert.equal(r.skipped.at(-1).code,'ENOENT');
  const granted = await read(file, {roots:[path.dirname(b)]});
  assert.deepEqual(granted.entries.map(x => x.path), [b, a]);
  await assert.rejects(read('\\\\example.invalid\\list.m3u8'), {code:'UNSAFE_PATH'});
  await assert.rejects(read(file, {roots:['ftp://example.invalid']}), {code:'UNSAFE_PATH'});
  await assert.rejects(read(a), {code:'PLAYLIST_FORMAT'});
  await assert.rejects(read('list.m3u8'), {code:'UNSAFE_PATH'});
});

test('The manifest, intermediate directories and audio files cannot be symlinks, junctions, hardlinks or fake file directories', async t => {
  const {dir, write, list} = await fixture(t);
  const a = await write('sub/a.wv'), b = await write('b.mp3');
  await fs.symlink(path.dirname(a), path.join(dir,'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
  await fs.link(b, path.join(dir,'copy.mp3'));
  await fs.mkdir(path.join(dir, '文件夹.wav'));
  const file = await list('安全.m3u8', ['redirect/a.wv', 'b.mp3', 'copy.mp3', '文件夹.wav', 'sub/a.wv']);
  const data = await read(file);
  assert.deepEqual(data.entries, [{path:a}]);
  assert.deepEqual(data.skipped.map(x => x.code), ['LINK', 'NOT_REGULAR', 'NOT_REGULAR', 'NOT_REGULAR']);
  await write('sub/jump.pls', '[playlist]');
  await assert.rejects(read(path.join(dir,'redirect','jump.pls')), {code:'LINK'});
  const duplicate = path.join(dir,'copy.m3u8');
  await fs.link(file, duplicate);
  await assert.rejects(read(duplicate), {code:'NOT_REGULAR'});
});

for (const ext of ['m3u','m3u8','pls']) {
  test(ext + ' export roundtrip retains duplicate CUE slices and long local paths, no tag or line injection', async t => {
    const {dir,write} = await fixture(t);
    const long = await write(('入库长路径'.repeat(9) + '/').repeat(7) + '#第1首.m4b');
    const song = await write('#夜行.flac');
    const entries = [
      {path:song, title:'夜行，曲名\r\nFile3=../不可访问.mp3', durationSec:200,artist:'作曲者',album:'唱片'},
      {path:long, title:'A', startSec:1/75, endSec:7/75},
      {path:long, title:'B', startFrame:7},
    ];
    const file = path.join(dir, 'export.' + ext);
    const out = encode(file, entries);
    await assert.rejects(fs.lstat(file), {code:'ENOENT'});
    await fs.writeFile(file, out, {flag:'wx'});
    const r = await read(file);
    assert.deepEqual(r.skipped, []);
    assert.deepEqual(r.entries.map(x => x.path), [song,long,long]);
    assert.equal(r.entries[0].durationSec,200);
    assert.equal(r.entries[0].title, '夜行，曲名 File3=../不可访问.mp3');
    assert.equal(r.entries[0].artist,'作曲者');
    assert.equal(r.entries[0].album,'唱片');
    assert.equal(r.entries[1].startFrame,1);
    assert.equal(r.entries[1].endFrame,7);
    assert.equal(r.entries[2].startSec,7/75);
    assert.equal(r.entries[2].endSec,undefined);
    assert.throws(() => encode(file, [{path:song + '\r\nhacked.mp3'}]), {code:'UNSAFE_PATH'});
    assert.throws(() => encode(file, [{path:file}]), {code:'NOT_AUDIO'});
    assert.throws(() => encode(file, [{path:song,startSec:4,endSec:2}]), {code:'INVALID_INDEX'});
    assert.throws(() => encode(path.join(dir, 'export.cue'), entries), {code:'PLAYLIST_FORMAT'});
  });
}

test('Large playlists keep order, reject pathological bounds and honor cancellation', async t => {
  const {list, write} = await fixture(t);
  const s = await write('同一首.wav');
  const names = Array.from({length:10000}, (_, i) => '#EXTINF:2,第' + (i+1) + '项\n同一首.wav');
  const file = await list('many.m3u8', names);
  const r = await read(file);
  assert.equal(r.entries.length, 10000);
  assert.ok(r.entries.every((entry, i) => entry.path === s && entry.title === '第' + (i+1) + '项'));
  const signal = AbortSignal.abort();
  await assert.rejects(read(file,{signal}), {name:'AbortError'});
  const controller = new AbortController();
  const run = read(file,{signal:controller.signal});
  controller.abort();
  await assert.rejects(run, {name:'AbortError'});
  await assert.rejects(read(await write('limit.m3u', 'a'.repeat(32769))), {code:'PLAYLIST_LIMIT'});
  await assert.rejects(read(await write('flood.m3u', 'a.wav\n'.repeat(50001))), {code:'PLAYLIST_LIMIT'});
  const big = await write('too-big.cue');
  await fs.truncate(big, 16 * 1024 * 1024 + 1);
  await assert.rejects(read(big), {code:'PLAYLIST_LIMIT'});
});

// Opt in locally, e.g. FUFUMIDI_PLAYLIST_BENCH=1. These fixtures test manifest
// parsing and local file checks only, not media probing or audio decoding.
if (process.env.FUFUMIDI_PLAYLIST_BENCH === '1') {
  test('10,000 distinct local file references are read in order', async t => {
    const {monitorEventLoopDelay} = await import('node:perf_hooks');
    const {dir,list} = await fixture(t);
    await fs.mkdir(dir);
    const names = Array.from({length:10000}, (_, i) => '编号 ' + i + '.flac');
    for (let i = 0; i < names.length; i += 24) {
      await Promise.all(names.slice(i,i+24).map(name =>
        fs.writeFile(path.join(dir,name), 'test fixture', {flag:'wx'})));
    }
    const file = await list('全部.m3u8', names);
    const delays = monitorEventLoopDelay({resolution:5});
    const heap = process.memoryUsage().heapUsed, cpu = process.cpuUsage(), start = performance.now();
    delays.enable();
    const {entries,skipped} = await read(file).finally(() => delays.disable());
    t.diagnostic(JSON.stringify({
      elapsedMs:performance.now()-start, cpuMicroseconds:process.cpuUsage(cpu),
      heapDeltaMiB:(process.memoryUsage().heapUsed-heap)/1024/1024,
      eventLoopP95Ms:delays.percentile(95)/1e6, eventLoopMaxMs:delays.max/1e6,
    }));
    assert.deepEqual(skipped, []);
    assert.deepEqual(entries.map(e => path.basename(e.path)), names);
  });
}
