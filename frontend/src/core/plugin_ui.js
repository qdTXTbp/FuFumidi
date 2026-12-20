// Both the worker and its sandboxed panel can issue plain-text notices.
// The sender identity is supplied by the host, never by the message body.
export function showPluginNotice(app, id, payload) {
  if (!id || typeof payload?.text !== 'string') return;
  const text = payload.text.trim().slice(0, 300);
  if (!text) return;
  const type = ['ok', 'bad', 'warn', 'err'].includes(payload.type) ? payload.type : 'info';
  app.toast('[' + id + '] ' + text, type);
}
