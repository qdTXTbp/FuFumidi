'use strict';

const { record, validArgs, toolResult } = require('./mcp-tools');
const MODERN = '2026-07-28';
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const PREFIX = 'io.modelcontextprotocol/';
const complete = { resultType: 'complete' };
const cache = { ttlMs: 0, cacheScope: 'private' };
const capabilities = { tools: {} };
const validId = value => Number.isSafeInteger(value) || (typeof value === 'string' && value.length <= 128);

function fail(id, code, message, data) {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data && { data }) } };
}

function createSession({ tools, version, dispatch, send, disconnect }) {
  let legacy = 'new';
  let closed = false;
  const pending = new Map();
  const writes = new Set();
  const serverInfo = { name: 'fufumidi', title: 'FuFumidi', version };
  const meta = { [PREFIX + 'serverInfo']: serverInfo };
  const sendError = (id, code, message, data) => send(fail(id, code, message, data));

  async function handle(message) {
    if (closed) return;
    if (!record(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string')
      return sendError(null, -32600, 'Invalid Request');
    const { method, id } = message;
    const params = message.params === undefined ? {} : message.params;
    if (!Object.hasOwn(message, 'id')) {
      if (method === 'notifications/initialized' && legacy === 'initializing') legacy = 'ready';
      if (method === 'notifications/cancelled') pending.get(params?.requestId)?.abort();
      return;
    }
    if (!validId(id)) return sendError(null, -32600, 'Invalid Request');
    if (pending.has(id) || writes.has(id)) return sendError(id, -32600, 'Duplicate request ID');
    const invalid = () => sendError(id, -32602, 'Invalid params');
    if (!record(params)) return invalid();
    const metadata = params._meta;
    const modern = metadata?.[PREFIX + 'protocolVersion'] !== undefined || method === 'server/discover';
    const result = data => send({ jsonrpc: '2.0', id, result: modern ? { ...complete, _meta: meta, ...data } : data });
    if (modern) {
      const requested = metadata?.[PREFIX + 'protocolVersion'];
      const client = metadata?.[PREFIX + 'clientInfo'];
      if (typeof requested !== 'string' || requested.length > 32 || !record(client) ||
          typeof client.name !== 'string' || typeof client.version !== 'string' ||
          !record(metadata?.[PREFIX + 'clientCapabilities'])) return invalid();
      if (requested !== MODERN) return sendError(id, -32022, 'Unsupported protocol version', {
        requested, supported: [MODERN],
      });
      if (method === 'server/discover') return result({ supportedVersions: [MODERN], capabilities, ...cache });
    } else if (method === 'initialize') {
      if (legacy !== 'new' || !record(params.clientInfo) || !record(params.capabilities) ||
          typeof params.protocolVersion !== 'string') return invalid();
      legacy = 'initializing';
      const protocolVersion = LEGACY.includes(params.protocolVersion) ? params.protocolVersion : LEGACY[0];
      return result({ protocolVersion, capabilities, serverInfo });
    } else if (method !== 'ping' && legacy !== 'ready') return invalid();

    if (method === 'ping') return result({});
    if (method === 'tools/list') {
      if (params.cursor != null && params.cursor !== '') return invalid();
      return result({ tools: [...tools.values()].map(tool => tool.spec), ...(modern && cache) });
    }
    if (method !== 'tools/call') return sendError(id, -32601, 'Method not found');
    const tool = tools.get(params.name);
    const args = params.arguments === undefined ? {} : params.arguments;
    if (!tool || !validArgs(tool.spec.inputSchema, args)) return invalid();
    if (pending.size >= 4) return sendError(id, -32603, 'Too many pending calls');
    // Replaying a full-control call on this stream must never repeat a mutation.
    if (!tool.readOnly) {
      if (writes.size >= 4096) return disconnect();
      writes.add(id);
    }
    const controller = new AbortController();
    pending.set(id, controller);
    try {
      const raw = await dispatch(tool, args, controller.signal);
      if (!closed && !controller.signal.aborted) result(toolResult(tool, raw, args));
    } catch (err) {
      if (closed || controller.signal.aborted) return;
      const code = ['BUSY', 'TIMEOUT', 'UNAVAILABLE'].includes(err?.code) ? err.code : 'UNAVAILABLE';
      result({ isError: true, content: [{ type: 'text', text: code }] });
    } finally { pending.delete(id); }
  }

  return {
    receive(line) {
      let message;
      try { message = JSON.parse(line); }
      catch { return sendError(null, -32700, 'Parse error'); }
      void handle(message).catch(() => disconnect());
    },
    close() {
      closed = true;
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    },
  };
}

module.exports = { createSession };
