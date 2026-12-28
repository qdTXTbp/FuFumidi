// The desktop bridge is the only source of configuration. Never merge the
// current process environment, AI-provider settings or other client servers.
function validString(value) {
  return typeof value === 'string' && !/[\u0000-\u001f\u007f]/.test(value);
}

export function formatMcpConfig(config, format = 'json') {
  const input = typeof config === 'string' ? JSON.parse(config) : config;
  const source = input?.mcpServers?.fufumidi;
  if (!source || !validString(source.command) || !source.command.trim() ||
      !Array.isArray(source.args) || !source.args.every(validString) ||
      (source.env !== undefined && (!source.env || typeof source.env !== 'object' || Array.isArray(source.env)))) {
    throw new TypeError('Invalid desktop MCP configuration');
  }
  const env = Object.entries(source.env ?? {});
  if (env.some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || !validString(value))) {
    throw new TypeError('Invalid desktop MCP environment');
  }
  const server = { command: source.command, args: source.args };
  if (env.length) server.env = Object.fromEntries(env);
  if (format === 'codex') {
    // TOML basic strings and string arrays accept JSON escaping for the
    // permitted path characters. The argv is never joined into a shell command.
    const lines = ['[mcp_servers.fufumidi]', 'command = ' + JSON.stringify(server.command),
      'args = ' + JSON.stringify(server.args)];
    if (env.length) {
      lines.push('', '[mcp_servers.fufumidi.env]', ...env.map(([k, v]) => k + ' = ' + JSON.stringify(v)));
    }
    return lines.join('\n');
  }
  if (format === 'vscode') return JSON.stringify({ servers: { fufumidi: { type: 'stdio', ...server } } }, null, 2);
  if (format === 'json') return JSON.stringify({ mcpServers: { fufumidi: server } }, null, 2);
  throw new TypeError('Unknown MCP configuration format');
}
