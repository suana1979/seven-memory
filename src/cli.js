#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { SevenMemory } = require('./memory');

function parseArgs(argv) {
  const positional = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags[key] = argv[++i];
      else flags[key] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}
const HELP = `seven-memory — local-first long-term memory for agents (zero dependencies)

Usage: seven-memory <command> [args] [--dir <path>]

  init                          create .seven-memory/ store
  add <text> [--kind fact|preference|event|decision|semantic|episodic|procedural]
             [--importance 0..1] [--tags a,b] [--slot topic::sub] [--source name]
  search <query> [--limit N] [--kind K] [--as-of ISO]
  list [--kind K] [--status active|all|superseded|archived] [--limit N]
  get <id>                      show one memory
  update <id> [--content text] [--importance 0..1] [--status active|archived]
  forget <id> [--dry-run]       hard delete (only destructive op)
  episode <text>                append a raw session episode
  consolidate [--dry-run]       dream: extract durable memories, archive stale ones
  context [--max-chars N] [--query q]   budgeted prompt context pack
  core [--set <file|->]         show or set core memory block (<=4000 chars)
  stats                         counts by kind/status
  export [--out file]           export JSON
  import <file>                 import JSON (merge, deduped)
  mcp                           run MCP server on stdio
  doctor                        check store health

Store dir: --dir, else $SEVEN_MEMORY_DIR, else ./.seven-memory
`;
function main(argv = process.argv.slice(2)) {
  const { positional, flags } = parseArgs(argv);
  const cmd = positional[0];
  if (!cmd || cmd === 'help' || flags.help) { console.log(HELP); return 0; }
  const mem = new SevenMemory(flags.dir);
  const out = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  try {
    switch (cmd) {
      case 'init': out(mem.init()); break;
      case 'add': {
        const text = positional.slice(1).join(' ');
        if (!text) throw new Error('usage: seven-memory add <text>');
        out(mem.remember({ content: text, kind: flags.kind, importance: flags.importance,
          tags: flags.tags ? String(flags.tags).split(',') : [], slot: flags.slot,
          subject: flags.subject, predicate: flags.predicate, object: flags.object,
          source: { type: 'cli', name: flags.source || undefined },
          allowSensitive: !!flags['allow-sensitive'] }));
        break;
      }
      case 'search': out(mem.search(positional.slice(1).join(' '),
        { limit: Number(flags.limit) || 10, kind: flags.kind, asOf: flags['as-of'] })); break;
      case 'list': out(mem.list({ kind: flags.kind, status: flags.status || 'active',
        tag: flags.tag, limit: Number(flags.limit) || 50 })); break;
      case 'get': { const m = mem.get(positional[1]); if (!m) throw new Error('not found'); out(m); break; }
      case 'update': out(mem.update(positional[1], { content: flags.content,
        importance: flags.importance, status: flags.status })); break;
      case 'forget': out(mem.forget(positional[1], { dryRun: !!flags['dry-run'] })); break;
      case 'episode': out(mem.rememberEpisode({ content: positional.slice(1).join(' ') })); break;
      case 'consolidate': case 'dream': out(mem.consolidate({ dryRun: !!flags['dry-run'] })); break;
      case 'context': out(mem.context({ maxChars: Number(flags['max-chars']) || 4000, query: flags.query })); break;
      case 'core': {
        if (flags.set) {
          const text = flags.set === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(String(flags.set), 'utf8');
          out(mem.setCore(text));
        } else out(mem.getCore());
        break;
      }
      case 'stats': out(mem.stats()); break;
      case 'export': {
        const data = JSON.stringify(mem.exportAll(), null, 2);
        if (flags.out) { fs.writeFileSync(String(flags.out), data); out({ written: flags.out }); }
        else console.log(data);
        break;
      }
      case 'import': out(mem.importAll(JSON.parse(fs.readFileSync(positional[1], 'utf8')))); break;
      case 'doctor': {
        const s = mem.stats();
        out({ ok: true, node: process.version, ...s });
        break;
      }
      case 'mcp': require('./mcp').runMcp(mem); return 0;
      default: console.error(`unknown command: ${cmd}\n`); console.log(HELP); return 2;
    }
    mem.flushIndex();
    return 0;
  } catch (err) {
    console.error('error: ' + err.message);
    return 1;
  }
}
if (require.main === module) process.exitCode = main();
module.exports = { main, parseArgs };
