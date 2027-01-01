#!/usr/bin/env node
'use strict';
/** Minimal MCP server over stdio (JSON-RPC 2.0, newline-delimited). Zero dependencies. */
const { SevenMemory } = require('./memory');

const TOOLS = [
  { name: 'memory_remember', description: 'Store a durable memory. Same content is deduped; same slot supersedes the old fact (kept as history). Never store secrets.',
    inputSchema: { type: 'object', required: ['content'], properties: {
      content: { type: 'string' }, kind: { type: 'string', enum: ['fact', 'preference', 'event', 'decision', 'semantic', 'episodic', 'procedural'] },
      importance: { type: 'number', minimum: 0, maximum: 1 }, tags: { type: 'array', items: { type: 'string' } },
      entities: { type: 'array', items: { type: 'string' } }, slot: { type: 'string', description: 'topic::sub_topic conflict key' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  { name: 'memory_remember_episode', description: 'Append a raw session episode/log for later consolidation.',
    inputSchema: { type: 'object', required: ['content'], properties: { content: { type: 'string' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false } },
  { name: 'memory_search', description: 'Hybrid BM25+importance+recency search (Chinese supported). as_of queries what was true at a past time.',
    inputSchema: { type: 'object', required: ['query'], properties: {
      query: { type: 'string' }, limit: { type: 'number' }, kind: { type: 'string' }, as_of: { type: 'string' } } },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  { name: 'memory_context', description: 'Budgeted context pack (core + top memories) for prompt injection.',
    inputSchema: { type: 'object', properties: { max_chars: { type: 'number' }, query: { type: 'string' } } },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
  { name: 'memory_get', description: 'Get one memory by id.',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
    annotations: { readOnlyHint: true } },
  { name: 'memory_list', description: 'List memories by kind/status.',
    inputSchema: { type: 'object', properties: { kind: { type: 'string' }, status: { type: 'string' }, limit: { type: 'number' } } },
    annotations: { readOnlyHint: true } },
  { name: 'memory_update', description: 'Update content/importance/status of a memory (versioned).',
    inputSchema: { type: 'object', required: ['id'], properties: {
      id: { type: 'string' }, content: { type: 'string' }, importance: { type: 'number' }, status: { type: 'string' } } },
    annotations: { readOnlyHint: false, destructiveHint: false } },
  { name: 'memory_forget', description: 'Hard-delete a memory. Use dry_run first.',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, dry_run: { type: 'boolean' } } },
    annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: 'memory_consolidate', description: 'Dream: extract durable memories from episodes, archive stale low-value ones. dry_run previews.',
    inputSchema: { type: 'object', properties: { dry_run: { type: 'boolean' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } },
  { name: 'memory_stats', description: 'Counts by kind/status and store location.',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
];

function callTool(mem, name, args = {}) {
  switch (name) {
    case 'memory_remember': return mem.remember({ ...args, source: { type: 'mcp' } });
    case 'memory_remember_episode': return mem.rememberEpisode({ content: args.content, source: { type: 'mcp' } });
    case 'memory_search': return mem.search(args.query, { limit: args.limit || 10, kind: args.kind, asOf: args.as_of });
    case 'memory_context': return { context: mem.context({ maxChars: args.max_chars || 4000, query: args.query }) };
    case 'memory_get': return mem.get(args.id) || { error: 'not found' };
    case 'memory_list': return mem.list({ kind: args.kind, status: args.status || 'active', limit: args.limit || 50 });
    case 'memory_update': return mem.update(args.id, args);
    case 'memory_forget': return mem.forget(args.id, { dryRun: !!args.dry_run });
    case 'memory_consolidate': return mem.consolidate({ dryRun: !!args.dry_run });
    case 'memory_stats': return mem.stats();
    default: throw new Error(`unknown tool: ${name}`);
  }
}

function handle(mem, msg) {
  const { id, method, params } = msg;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  try {
    switch (method) {
      case 'initialize':
        return reply({ protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} }, serverInfo: { name: 'seven-memory', version: '2.1.0' } });
      case 'notifications/initialized': return null;
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: TOOLS });
      case 'tools/call': {
        const result = callTool(mem, params.name, params.arguments || {});
        return reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: false });
      }
      default: return id === undefined ? null : fail(-32601, `method not found: ${method}`);
    }
  } catch (err) {
    if (method === 'tools/call') {
      return reply({ content: [{ type: 'text', text: 'error: ' + err.message }], isError: true });
    }
    return id === undefined ? null : fail(-32603, err.message);
  }
}

function runMcp(mem = new SevenMemory()) {
  mem.init();
  process.stdout.on('error', () => process.exit(0)); // client closed the pipe
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      const res = handle(mem, msg);
      if (res) process.stdout.write(JSON.stringify(res) + '\n');
    }
  });
}
if (require.main === module) runMcp();
module.exports = { runMcp, handle, TOOLS, callTool };
