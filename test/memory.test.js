'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SevenMemory, tokenize } = require('../src/memory');
const { handle, TOOLS } = require('../src/mcp');

function tmpMem() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seven-memory-'));
  const mem = new SevenMemory(dir); mem.init(); return mem;
}

test('remember + get + list + stats', () => {
  const mem = tmpMem();
  const { memory } = mem.remember({ content: '主公是价值投资者', kind: 'fact', importance: 0.9, tags: ['投资'] });
  assert.ok(memory.id.startsWith('mem_'));
  assert.equal(mem.get(memory.id).content, '主公是价值投资者');
  assert.equal(mem.list({ kind: 'fact' }).length, 1);
  assert.equal(mem.stats().total, 1);
});

test('dedup: same content does not pile up', () => {
  const mem = tmpMem();
  mem.remember({ content: '喜欢喝茶', kind: 'preference' });
  const again = mem.remember({ content: ' 喜欢喝茶 ', kind: 'preference' });
  assert.equal(again.deduped, true);
  assert.equal(mem.stats().total, 1);
});

test('conflict: new fact supersedes old, history kept, as_of works', () => {
  const mem = tmpMem();
  const old = mem.remember({ content: '住在北京', kind: 'fact', slot: 'profile::city', validAt: '2026-01-01T00:00:00Z' }).memory;
  const r = mem.remember({ content: '住在上海', kind: 'fact', slot: 'profile::city', validAt: '2026-06-01T00:00:00Z' });
  assert.deepEqual(r.superseded, [old.id]);
  assert.equal(mem.get(old.id).status, 'superseded');
  assert.equal(mem.get(old.id).supersededBy, r.memory.id);
  assert.equal(mem.search('住在', { limit: 5 })[0].memory.content, '住在上海');
  const past = mem.search('住在', { asOf: '2026-03-01T00:00:00Z' });
  assert.equal(past[0].memory.content, '住在北京');
});

test('Chinese + English hybrid search ranks relevant first', () => {
  const mem = tmpMem();
  mem.remember({ content: '智能体长期记忆系统用混合检索', kind: 'fact', importance: 0.8 });
  mem.remember({ content: '今天天气不错适合散步', kind: 'event' });
  mem.remember({ content: 'The agent uses BM25 ranking for memory search', kind: 'fact' });
  assert.match(mem.search('长期记忆')[0].memory.content, /长期记忆/);
  assert.match(mem.search('BM25 memory')[0].memory.content, /BM25/);
  assert.ok(tokenize('智能体 memory').length >= 2);
});

test('update is versioned; forget dry-run then hard delete', () => {
  const mem = tmpMem();
  const m = mem.remember({ content: '旧内容', kind: 'fact' }).memory;
  const u = mem.update(m.id, { content: '新内容', importance: 0.7 });
  assert.equal(u.version, 2); assert.equal(mem.get(m.id).content, '新内容');
  assert.equal(mem.forget(m.id, { dryRun: true }).deleted, false);
  assert.equal(mem.forget(m.id).deleted, true);
  assert.equal(mem.get(m.id), null);
});

test('secret rejection and id path-traversal guard', () => {
  const mem = tmpMem();
  assert.throws(() => mem.remember({ content: 'api_key = sk-1234567890abcdefghij' }), /secret/);
  assert.throws(() => mem.get('../../etc/passwd'), /Invalid memory id/);
  assert.throws(() => mem.forget('../x'), /Invalid memory id/);
});

test('episode + consolidate extracts durable lines, dry-run writes nothing', () => {
  const mem = tmpMem();
  mem.rememberEpisode({ content: '闲聊一句\n- 记住：主公只测免费模型\n偏好：汇报用表格' });
  const dry = mem.consolidate({ dryRun: true });
  assert.equal(dry.extracted, 2); assert.equal(mem.stats().total, 0);
  const real = mem.consolidate();
  assert.equal(real.memories.length, 2);
  assert.ok(mem.search('免费模型').length >= 1);
  assert.equal(mem.consolidate().extracted, 0); // idempotent
});

test('core block limit + budgeted context', () => {
  const mem = tmpMem();
  mem.setCore('# Core\n主公是价值投资者。');
  assert.throws(() => mem.setCore('x'.repeat(4001)), /exceeds/);
  mem.remember({ content: '认知和善意的复利', kind: 'fact', importance: 1 });
  const ctx = mem.context({ maxChars: 200 });
  assert.ok(ctx.length <= 200); assert.match(ctx, /价值投资者/); assert.match(ctx, /复利/);
});

test('export/import round-trip with dedup', () => {
  const a = tmpMem(); a.remember({ content: '导出测试记忆', kind: 'fact' });
  const b = tmpMem();
  assert.deepEqual(b.importAll(a.exportAll()), { added: 1, skipped: 0 });
  assert.deepEqual(b.importAll(a.exportAll()), { added: 0, skipped: 1 });
});

test('corrupt JSONL line does not break loading', () => {
  const mem = tmpMem();
  mem.remember({ content: '完好记忆', kind: 'fact' });
  fs.appendFileSync(mem.files.memories, '{broken json\n');
  assert.equal(mem.list().length, 1);
});

test('MCP handle: initialize, tools/list, tools/call search', () => {
  const mem = tmpMem();
  const init = handle(mem, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.serverInfo.name, 'seven-memory');
  const list = handle(mem, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(list.result.tools.length, TOOLS.length);
  handle(mem, { jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'memory_remember', arguments: { content: 'MCP 写入的记忆', kind: 'fact' } } });
  const found = handle(mem, { jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: { name: 'memory_search', arguments: { query: 'MCP 记忆' } } });
  assert.match(found.result.content[0].text, /MCP 写入的记忆/);
});

test('cache picks up external appends; index follows updates', () => {
  const mem = tmpMem();
  mem.remember({ content: '缓存测试记忆 alpha', kind: 'fact' });
  assert.equal(mem.search('alpha').length, 1);
  const ext = { id: 'mem_external01', version: 1, kind: 'fact', content: '外部写入 xyzzy',
    entities: [], tags: [], importance: 0.5, status: 'active', slot: null,
    validAt: '2026-01-01T00:00:00Z', invalidAt: null, createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z', contentHash: 'external-hash' };
  fs.appendFileSync(mem.files.memories, JSON.stringify(ext) + '\n');
  assert.equal(mem.search('xyzzy').length, 1);
  assert.equal(mem.stats().total, 2);
  const m = mem.list({ kind: 'fact' }).find((r) => r.content.includes('alpha'));
  mem.update(m.id, { content: '缓存测试记忆 beta' });
  assert.equal(mem.search('alpha').length, 0);
  assert.equal(mem.search('beta').length, 1);
});

test('search increments accessCount and sets lastAccessedAt', () => {
  const mem = tmpMem();
  const m = mem.remember({ content: 'access tracking test', kind: 'fact' }).memory;
  // Initially accessCount should be 0 and lastAccessedAt should be null
  assert.equal(mem.get(m.id).accessCount, 0);
  assert.equal(mem.get(m.id).lastAccessedAt, null);
  // Search should increment accessCount and set lastAccessedAt
  mem.search('access tracking');
  const after = mem.get(m.id);
  assert.equal(after.accessCount, 1, 'accessCount should be incremented to 1');
  assert.ok(after.lastAccessedAt, 'lastAccessedAt should be set to an ISO string');
  // Search again should increment again
  mem.search('access tracking');
  const after2 = mem.get(m.id);
  assert.equal(after2.accessCount, 2, 'accessCount should be incremented to 2 on second search');
  assert.ok(after2.lastAccessedAt, 'lastAccessedAt should be updated on each search');
});
