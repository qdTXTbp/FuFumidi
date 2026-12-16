'use strict';
// Plugin API contract shared by the main-process host, worker sandbox and installer.
// Legacy manifests without apiVersion keep the pre-7.0 capability behaviour.
const PLUGIN_API_VERSION = 1;
const CAPABILITY_ALIASES = Object.freeze({
  commands: ['commands'],
  events: ['events'],
  engine: ['engine', 'engine.run'],
  settings: ['settings'],
  ui: ['ui'],
  app: ['app'],
});
const LEGACY_OPTIONAL = ['events', 'settings', 'ui', 'app'];

function permissionList(manifest) {
  return manifest && Array.isArray(manifest.permissions) ? manifest.permissions.map(String) : null;
}

/** null = legacy manifest (no apiVersion), 0 = invalid, >0 = declared API. */
function apiVersionOf(manifest) {
  const raw = manifest ? manifest.apiVersion : undefined;
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number') return Number.isInteger(raw) && raw > 0 ? raw : 0;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return n > 0 ? n : 0;
  }
  return 0;
}

function apiCompatible(manifest) {
  const v = apiVersionOf(manifest);
  return v === null || v === PLUGIN_API_VERSION;
}

function capabilitiesFor(manifest) {
  const list = permissionList(manifest);
  const caps = new Set(['commands', 'log']);
  const version = apiVersionOf(manifest);
  if (version === null) {
    for (const cap of LEGACY_OPTIONAL) caps.add(cap);
    if (!list || CAPABILITY_ALIASES.engine.some((name) => list.includes(name))) caps.add('engine');
    return caps;
  }
  if (!apiCompatible(manifest)) return caps; // caller refuses to load incompatible API
  for (const [cap, aliases] of Object.entries(CAPABILITY_ALIASES)) {
    if (aliases.some((name) => list && list.includes(name))) caps.add(cap);
  }
  return caps;
}

function hasCapability(manifest, capability) {
  return capabilitiesFor(manifest).has(capability);
}

function apiSummary(manifest) {
  const version = apiVersionOf(manifest);
  return { apiVersion: version, legacyApi: version === null, apiCompatible: apiCompatible(manifest) };
}

module.exports = { PLUGIN_API_VERSION, CAPABILITY_ALIASES, apiVersionOf, apiCompatible, capabilitiesFor, hasCapability, apiSummary };

