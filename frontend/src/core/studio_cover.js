// Portable covers are explicit snapshots, not live bindings to a previous song.
// The archive contains only asset IDs. Never restore input paths, permissions,
// runtime choices or output directories from the project document.
import { coverDraft } from './cover_profile.js';
import { coverStamps } from './cover_project.js';
import { versionSlots } from './cover_versions.js';
import { rememberEdit, reflectEdit } from './studio_history.js';

const sources = ['audio', 'preVocals', 'preInst'];
const assetId = /^cv_[0-9a-f]{32}$/;
const ext = /\.(wav|flac|m4a|aac|mp3|ogg|opus|aif|aiff|wma|mp4|webm|mka|caf|au|alac|ape|wv|m4b)$/i;
const label = s => typeof s === 'string' && !/[\\/:\x00-\x1f]/.test(s);
function check(ok) {
  if (!ok) throw Error('INVALID_STUDIO_COVER');
}
function mapDraft(raw, resolve) {
  const clean = coverDraft(raw);
  check(clean && label(clean.name) && label(clean.singerId) && label(clean.selectedSepId ?? ''));
  for (const k of sources) if (clean[k]) clean[k] = resolve(clean[k], k);
  const v = raw.versions;
  if (v == null) return clean;
  check(['full','preview'].includes(v.selected) && Number.isInteger(v.index));
  const result = { selected:v.selected, index:v.index };
  const seen = new Set();
  for (const part of ['full','preview']) {
    check(Array.isArray(v[part]) && v[part].length <= 12);
    result[part] = v[part].map(row => {
      const { start, seconds, singer, transpose, f0Method, linked } = row;
      check((part === 'full' ? start === null : Number.isFinite(start) && start >= 0 && start <= 86400)
        && Number.isFinite(seconds) && seconds >= 0 && seconds <= 86400
        && label(singer) && singer.length <= 255 && Number.isInteger(transpose) && Math.abs(transpose) <= 24
        && ['rmvpe','pm',''].includes(f0Method) && typeof linked === 'boolean');
      const take = { start, seconds, singer, transpose, f0Method, linked };
      for (const field of versionSlots) {
        if (row[field]) take[field] = resolve(row[field],field,row.stamps?.[field]);
      }
      check(take.out && !seen.has(take.out));
      seen.add(take.out);
      return take;
    });
  }
  check(result[v.selected][v.index]);
  clean.versions = result;
  return clean;
}

export async function captureCover(raw, bridge) {
  const files = new Map();
  const draft = mapDraft(raw,(srcPath,field,expected) => {
    check(typeof srcPath === 'string' && ext.test(srcPath) && (!['out','dry'].includes(field) || /\.wav$/i.test(srcPath)));
    if (!files.has(srcPath)) {
      const id = 'cv_' + crypto.randomUUID().replaceAll('-','');
      files.set(srcPath,{ id, srcPath, fileName:id + srcPath.match(ext)[0] });
    }
    const row = files.get(srcPath);
    if (expected) {
      check(!row.expected || expected === row.expected);
      row.expected = expected;
    }
    return row.id;
  });
  const stamps = new Map(JSON.parse(await coverStamps(bridge,[...files.keys()])));
  for (const file of files.values()) {
    const stamp = stamps.get(file.srcPath);
    check(stamp && (!file.expected || file.expected === stamp));
    file.expected = stamp;
  }
  return { draft, files:[...files.values()] };
}

export function embedCover(json, assets, cover) {
  if (!cover) return;
  check(json.studio && json.version === 2);
  const ids = new Set(Object.keys(json.assets).map(id=>id.toLowerCase()));
  for (const {id,srcPath,fileName,expected} of cover.files) {
    check(assetId.test(id) && !ids.has(id));
    ids.add(id);
    json.assets[id] = {name:fileName};
    assets.push({id,srcPath,fileName,...(expected ? {expected} : {})});
  }
  json.cover = {version:1, draft:JSON.parse(JSON.stringify(cover.draft))};
}

export function readCover(json,resolved) {
  if (json.cover == null) return null;
  check(json.version === 2 && json.studio && json.cover.version === 1);
  const files = new Map();
  const draft = mapDraft(json.cover.draft,(id,field) => {
    check(typeof id === 'string' && assetId.test(id) && Object.hasOwn(json.assets,id) && Object.hasOwn(resolved,id));
    const srcPath = resolved[id];
    check(typeof srcPath === 'string' && ext.test(srcPath) && (!['out','dry'].includes(field) || /\.wav$/i.test(srcPath)));
    check(!json.tracks.some(t=>t.audio?.asset===id));
    files.set(id,{id,srcPath,fileName:id + srcPath.match(ext)[0]});
    return id;
  });
  return {draft,files:[...files.values()]};
}

export async function restoreCover(cover, bridge) {
  const paths = new Map(cover.files.map(f=>[f.id,f.srcPath]));
  const stamps = new Map(JSON.parse(await coverStamps(bridge,[...paths.values()])));
  for (const f of cover.files) check(stamps.get(f.srcPath) && (!f.expected || f.expected===stamps.get(f.srcPath)));
  const draft = mapDraft(cover.draft,id=>paths.get(id));
  const inputs = [...new Set(sources.map(k=>draft[k]).filter(Boolean))];
  const rows = inputs.map(file=>[file,stamps.get(file)]);
  if (draft.versions) {
    draft.versions.source = rows.map(row=>row[1]);
    for (const row of [...draft.versions.full,...draft.versions.preview]) {
      row.stamps = Object.fromEntries(versionSlots.filter(k=>row[k]).map(k=>[k,stamps.get(row[k])]));
    }
  }
  return {draft, stamp:JSON.stringify(rows)};
}

export function setStudioCover(studio, next) {
  const prev = studio.cover ?? null;
  const apply = value => { studio.cover = value; studio.song.studioRev++; };
  apply(next);
  rememberEdit(studio.song, 'cover', () => { apply(prev); reflectEdit(studio.song,'cover','undo'); },
    () => { apply(next); reflectEdit(studio.song,'cover','redo'); });
}
