'use strict';

// The renderer never chooses its own authority, dispatch group or schema.
const profiles = ['readonly', 'summary', 'tasks', 'full'];
const page = {
  offset: { type: 'integer', minimum: 0, maximum: 10000000 },
  limit: { type: 'integer', minimum: 1, maximum: 128 },
};
const snapshots = [
  ['project_summary', 'Current MIDI project timing, track and note counts. No file identity, names, lyrics or media.', {}],
  ['list_tracks', 'Tracks in the current MIDI project. Zero-based track and MIDI channel numbers. Page size defaults to 64.', page],
  ['selection_notes', 'Current piano roll selection only. Zero-based track and note indices. End ticks are exclusive. Page size defaults to 64.', page],
  ['task_progress', 'Recent task categories, status and fractional progress without titles, IDs, paths or logs.', page],
].map(([name, description, properties]) => ({
  name, description,
  inputSchema: { type: 'object', properties, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}));

function catalog(profile, modules) {
  if (!profiles.includes(profile)) throw new Error('Unknown access profile');
  const entries = new Map();
  function add(group, spec) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(spec.name) || entries.has(spec.name) ||
        spec.inputSchema?.type !== 'object' || spec.inputSchema.additionalProperties !== false)
      throw new Error('Invalid tool declaration');
    // The group and annotations come exclusively from the bundled declarations.
    // Full-profile inspection tools may run while a write is in progress.
    entries.set(spec.name, { group, spec, readOnly: spec.annotations?.readOnlyHint === true });
  }
  for (const spec of snapshots) {
    if (profile === 'summary' && !['project_summary', 'list_tracks'].includes(spec.name)) continue;
    if (profile === 'tasks' && spec.name !== 'task_progress') continue;
    add('snapshot', spec);
  }
  if (profile === 'full') {
    const full = modules || {
      app: require('../shared/mcp-app.json'),
      editor: require('../shared/mcp-editor.json'),
    };
    for (const group of ['app', 'editor']) {
      for (const spec of full[group]) add(group, spec);
    }
  }
  return entries;
}

function record(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

const unsafeKey = /^(?:__proto__|constructor|prototype)$/i;
const sensitiveKey = /(?:password|passphrase|secret(?:key)?|credentials?|cookies?|apikey|accesskey|privatekey|authorization|token|url|uri|path|filename|directory|prompt|stack|logs?|raw|bytes|endpoint|clientid)$/i;
const privateText = /(?:[\x00-\x08\x0B\x0C\x0E-\x1F]|[a-z]:[\\/]|\\\\|(?:^|[\s"'(\[{:：=，；（])(?:\/|~[\\/])|(?:^|[\\/])\.\.[\\/]|(?:file|https?|data|javascript):|(?:bearer|api[_ -]?key|password|token|secret|authorization)\s*[:：= ]\s*\S|(?:^|\W)(?:sk-|gh[pousr]_|hf_)[a-z0-9_-]{8,}|-----BEGIN .*PRIVATE KEY)/i;

// Deliberately narrow JSON Schema vocabulary. Unknown fields, even in nested
// input objects, cannot cross this boundary. No remote references or coercion.
function validArgs(schema, value, depth = 0) {
  if (depth > 8 || !record(schema)) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (Object.hasOwn(schema, 'const') && schema.const !== value) return false;
  switch (schema.type) {
    case 'object': {
      if (!record(value)) return false;
      const fields = schema.properties || {};
      const keys = Object.keys(value);
      return keys.length <= 48 && (schema.required || []).every(k => Object.hasOwn(value, k)) &&
        keys.every(k => !unsafeKey.test(k) && Object.hasOwn(fields, k) && validArgs(fields[k], value[k], depth + 1));
    }
    case 'array':
      return Array.isArray(value) && value.length >= (schema.minItems ?? 0) &&
        value.length <= Math.min(schema.maxItems ?? 512, 512) && value.every(x => validArgs(schema.items, x, depth + 1));
    case 'boolean': return typeof value === 'boolean';
    case 'integer':
    case 'number':
      return (schema.type === 'integer' ? Number.isSafeInteger(value) : Number.isFinite(value)) &&
        value >= (schema.minimum ?? -Number.MAX_SAFE_INTEGER) && value <= (schema.maximum ?? Number.MAX_SAFE_INTEGER);
    case 'string':
      return typeof value === 'string' && !privateText.test(value) &&
        value.length <= Math.min(schema.maxLength ?? 4096, 4096) && value.length >= (schema.minLength ?? 0);
    default: return false;
  }
}

// Rebuild every snapshot on the trusted side. Do not pass through a whole
// project, track, task, error, identifier or any user-controlled text.
const int = (v, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(v) && v >= 0 && v <= max ? v : null;
const num = v => Number.isFinite(v) && v >= 0 ? v : null;
const kinds = new Set(['assistant', 'download', 'model', 'update', 'omr', 'transcribe', 'separate', 'cover',
  'export', 'render', 'convert', 'dialogue', 'sing', 'plugin', 'format', 'voicebank', 'soundfont',
  'tts', 'install', 'refine', 'diffsinger', 'rvc', 'gpt', 'separation', 'utau', 'ace', 'aceInstall']);
const statuses = new Set(['running', 'pending', 'queued', 'done', 'paused', 'error', 'canceled']);

function snapshot(name, data, args) {
  if (!record(data)) throw new Error('Unavailable');
  const revision = int(data.revision);
  const loaded = data.loaded === true;
  if (name === 'project_summary') return {
    loaded, revision, trackCount: int(data.trackCount), noteCount: int(data.noteCount),
    ticksPerQuarter: int(data.ticksPerQuarter), totalTicks: int(data.totalTicks),
    durationSeconds: num(data.durationSeconds), initialBpm: num(data.initialBpm),
    timeSignature: { numerator: int(data.timeSignature?.numerator), denominator: int(data.timeSignature?.denominator) },
    tempoChanges: int(data.tempoChanges), playing: data.playing === true, playheadSeconds: num(data.playheadSeconds),
  };
  const type = { list_tracks: 'tracks', selection_notes: 'notes', task_progress: 'tasks' }[name];
  if (!type || !Array.isArray(data[type])) throw new Error('Invalid snapshot');
  const offset = args.offset ?? 0;
  const total = int(data.total) ?? 0;
  const result = { offset, total, [type]: data[type].slice(0, args.limit ?? 64).map(row => {
    if (type === 'tracks') return {
      trackIndex: int(row.trackIndex), channel: int(row.channel, 15), program: int(row.program, 127),
      isDrum: row.isDrum === true, noteCount: int(row.noteCount),
    };
    if (type === 'notes') return {
      trackIndex: int(row.trackIndex), noteIndex: int(row.noteIndex), startTick: num(row.startTick),
      endTick: num(row.endTick), pitch: int(row.pitch, 127), velocity: int(row.velocity, 127),
    };
    return { kind: kinds.has(row.kind) ? row.kind : 'other',
      status: statuses.has(row.status) ? row.status : 'unknown', progress: Math.min(1, num(row.progress) || 0) };
  }) };
  const next = offset + result[type].length;
  if (next < total && next > offset) result.nextOffset = next;
  if (type !== 'tasks') Object.assign(result, { loaded, revision });
  if (type === 'notes') result.editorActive = data.editorActive === true;
  return result;
}

function publicResult(value, depth = 0) {
  if (depth > 8) throw new Error('Too deep');
  if (typeof value === 'boolean' || value === null || Number.isFinite(value)) return value;
  if (typeof value === 'string') return value.length > 512 || privateText.test(value) ? null : value;
  if (Array.isArray(value)) return value.slice(0, 512).map(v => publicResult(v, depth + 1));
  if (!record(value)) return null;
  const result = {};
  for (const [key, child] of Object.entries(value).slice(0, 48)) {
    if (unsafeKey.test(key) || !/^[a-z][a-z0-9_]{0,63}$/i.test(key) || sensitiveKey.test(key.replaceAll('_', ''))) continue;
    result[key] = publicResult(child, depth + 1);
  }
  return result;
}

function toolResult(tool, raw, args) {
  const value = tool.group === 'snapshot' ? snapshot(tool.spec.name, raw, args) : publicResult(raw);
  if (!record(value)) throw new Error('Invalid result');
  const body = JSON.stringify(value);
  if (Buffer.byteLength(body) > 48 * 1024) throw new Error('Response too large');
  return { content: [{ type: 'text', text: body }], structuredContent: value, isError: value.ok === false };
}

module.exports = { profiles, catalog, record, validArgs, toolResult };
