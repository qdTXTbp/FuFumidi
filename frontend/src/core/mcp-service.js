import { readMcpSnapshot } from './mcp-snapshot.js';
import { uiIsBlocked } from './mcp-controls.js';

export function installMcpService(bridge, context) {
  const running = new Map();
  const unsubscribe = bridge.onRequest(async message => {
    const { id, op, group, name, args } = message;
    if (op === 'cancel') {
      running.get(id)?.abort();
      return;
    }
    if (op !== 'run' || running.has(id)) return;
    const controller = new AbortController();
    const { signal } = controller;
    running.set(id, controller);
    try {
      const ctx = { ...context(), clientId: message.clientId, signal };
      const editorBlocked = () => group === 'editor' && (!ctx.app || uiIsBlocked(ctx.app));
      const blocked = () => bridge.respond(id, { ok: false, code: 'user_interaction_required' });
      if (editorBlocked()) return blocked();
      const run = group === 'snapshot' ? readMcpSnapshot
        : group === 'editor' ? (await import('./mcp-editor.js')).runEditorTool
        : group === 'app' ? (await import('./mcp-app.js')).runAppTool : null;
      if (signal.aborted) return;
      // A modal may have opened while loading the lazy editor module.
      if (editorBlocked()) return blocked();
      const data = run ? await run(name, args, ctx) : null;
      if (!signal.aborted) bridge.respond(id, data ?? null);
    } catch {
      if (!signal.aborted) bridge.respond(id, null);
    } finally { running.delete(id); }
  });
  return () => {
    unsubscribe();
    for (const controller of running.values()) controller.abort();
    running.clear();
  };
}
