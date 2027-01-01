#!/usr/bin/env node
'use strict';
/**
 * seven-memory benchmark — reproducible, zero-dependency.
 * Usage: node bench/benchmark.js [--scales 1000,10000,50000,100000] [--label baseline] [--out bench/results.json]
 *
 * Method:
 *  - Corpus is generated with a fixed seed (mulberry32) and written directly as
 *    memories.jsonl (simulating an existing store), because building 100k via
 *    remember() would measure corpus construction, not steady-state behaviour.
 *  - Write latency/throughput is then sampled with real remember() calls
 *    against the pre-built store at each scale.
 *  - Cold load + RSS are measured in a fresh child process.
 *  - Search/context/list/stats/MCP are measured warm in-process.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { SevenMemory } = require('../src/memory');
const { handle } = require('../src/mcp');

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ZH = ['价值投资', '长期记忆', '智能体', '财报分析', '安全边际', '复利', '读书笔记', '模型复测', '免费额度', '核查出处', '市场先生', '护城河', '现金流', '估值', '耐心', '认知', '播客', '晨报', '书房', '茶'];
const EN = ['agent', 'memory', 'retrieval', 'embedding', 'benchmark', 'latency', 'cache', 'index', 'consolidation', 'ranking', 'token', 'context', 'workflow', 'pipeline', 'storage', 'search', 'vector', 'graph', 'episode', 'dream'];
const PEOPLE = ['主公', '苏瓦那', '幸福小貂蝉', '刘备', '价投诸葛亮', 'AI赵子龙'];
const KINDS = ['fact', 'preference', 'event', 'decision', 'semantic', 'episodic', 'procedural'];
const TAGS = ['投资', 'AI', '读书', '日常', '项目', 'research', 'ops', 'note'];

function genCorpus(n, seed = 42) {
  const rnd = mulberry32(seed);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const rows = [];
  const base = Date.parse('2026-01-01T00:00:00Z');
  for (let i = 0; i < n; i++) {
    const zh = rnd() < 0.55;
    const content = zh
      ? `${pick(PEOPLE)}在第${i}次讨论中提到${pick(ZH)}与${pick(ZH)}，结论是先核查${pick(ZH)}再决定，编号${i}。`
      : `Note ${i}: the ${pick(EN)} ${pick(EN)} pipeline improved ${pick(EN)} quality; follow up on ${pick(EN)} next week.`;
    const kind = pick(KINDS);
    const at = new Date(base + Math.floor(rnd() * 330) * 86400000).toISOString();
    const slot = rnd() < 0.1 ? `topic${Math.floor(rnd() * 500)}::sub${Math.floor(rnd() * 20)}` : null;
    rows.push({
      id: 'mem_bench' + i.toString(36).padStart(6, '0'), version: 1, kind, content,
      subject: null, predicate: null, object: null, slot,
      entities: [pick(PEOPLE), pick(EN)], tags: [pick(TAGS), pick(TAGS)],
      importance: Math.round(rnd() * 100) / 100, confidence: 1, source: { type: 'bench' },
      validAt: at, invalidAt: null, createdAt: at, updatedAt: at, expiredAt: null,
      supersedes: [], conflictsWith: [], status: 'active', accessCount: 0, lastAccessedAt: null,
      contentHash: crypto.createHash('sha256')
        .update(content.trim().replace(/\s+/g, ' ').toLowerCase() + '|' + kind).digest('hex'),
    });
  }
  // planted needle for correctness check
  rows.push({
    id: 'mem_needle0001', version: 1, kind: 'fact',
    content: '紫金山天文台的望远镜编号是 ZJ-8848，这是唯一标记。',
    subject: null, predicate: null, object: null, slot: 'needle::telescope',
    entities: ['紫金山天文台'], tags: ['needle'], importance: 0.9, confidence: 1,
    source: { type: 'bench' }, validAt: '2026-06-01T00:00:00Z', invalidAt: null,
    createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z', expiredAt: null,
    supersedes: [], conflictsWith: [], status: 'active', accessCount: 0, lastAccessedAt: null,
    contentHash: 'needle-hash',
  });
  return rows;
}

function pct(sorted, p) { return sorted[Math.min(sorted.length - 1, Math.floor(p / 100 * sorted.length))]; }
function statsOf(times) {
  const s = [...times].sort((a, b) => a - b);
  return { n: s.length, p50: +pct(s, 50).toFixed(2), p95: +pct(s, 95).toFixed(2),
    p99: +pct(s, 99).toFixed(2), max: +s[s.length - 1].toFixed(2),
    mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2) };
}
function timeIt(fn, iters) {
  const times = [];
  for (let i = 0; i < iters; i++) {
    const t0 = process.hrtime.bigint();
    fn(i);
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  return statsOf(times);
}

function coldLoad(dir) {
  const script = `
    const { SevenMemory } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'memory.js'))});
    const t0 = process.hrtime.bigint();
    const mem = new SevenMemory(${JSON.stringify(dir)});
    const s = mem.stats();
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const mu = process.memoryUsage();
    console.log(JSON.stringify({ ms, total: s.total, rssMB: mu.rss / 1048576, heapMB: mu.heapUsed / 1048576 }));
  `;
  return JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }));
}

function benchScale(n, itersOverride) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `seven-bench-${n}-`));
  const mem = new SevenMemory(dir); mem.init();
  const rows = genCorpus(n);
  fs.writeFileSync(mem.files.memories, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const diskMB = fs.statSync(mem.files.memories).size / 1048576;

  const cold = coldLoad(dir);

  // warm instance
  const m = new SevenMemory(dir);
  m.stats(); // warm caches if any
  const iters = itersOverride || (n <= 1000 ? 50 : n <= 10000 ? 30 : n <= 50000 ? 10 : 3);

  const tFirst = process.hrtime.bigint();
  m.search('价值投资 安全边际', { limit: 10 }); // first search (index build, if any)
  const firstSearchMs = +(Number(process.hrtime.bigint() - tFirst) / 1e6).toFixed(1);
  const searchZh = timeIt(() => m.search('价值投资 安全边际', { limit: 10 }), iters);
  const searchEn = timeIt(() => m.search('agent memory retrieval', { limit: 10 }), iters);
  const searchEntity = timeIt(() => m.search('幸福小貂蝉', { limit: 10 }), iters);
  const context = timeIt(() => m.context({ maxChars: 4000, query: '长期记忆' }), Math.min(iters, 15));
  const list = timeIt(() => m.list({ limit: 50 }), iters);
  const statsT = timeIt(() => m.stats(), iters);
  const mcpSearch = timeIt(() => handle(m, { jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'memory_search', arguments: { query: '价值投资' } } }), Math.min(iters, 15));

  // correctness at scale
  const needle = m.search('紫金山天文台 望远镜', { limit: 5 });
  const needleTop1 = !!(needle[0] && needle[0].memory.id === 'mem_needle0001');
  const dup = m.remember({ content: rows[10].content, kind: rows[10].kind });
  const conflict = m.remember({ content: '紫金山天文台的望远镜编号改成 ZJ-9900。', kind: 'fact', slot: 'needle::telescope' });
  const conflictOk = conflict.superseded.includes('mem_needle0001')
    && m.get('mem_needle0001').status === 'superseded';
  fs.appendFileSync(m.files.memories, '{broken json line\n');
  const corruptOk = m.list({ limit: 1 }).length === 1;

  // write latency sampled against the pre-built store
  const writeIters = n >= 50000 ? 20 : 50;
  const write = timeIt((i) => m.remember({
    content: `基准写入样本 ${n}-${i}：性能测试条目 ${Date.now()}-${i}`, kind: 'event',
    tags: ['bench-write'], importance: 0.3,
  }), writeIters);
  const writePerSec = +(1000 / write.mean).toFixed(1);

  // consolidate: 100 episodes, each with one durable line
  for (let i = 0; i < 100; i++) {
    m.rememberEpisode({ content: `闲聊 ${i}\n- 记住：巩固基准事实 ${n}-${i} 号` });
  }
  const t0 = process.hrtime.bigint();
  const cons = m.consolidate();
  const consolidateMs = +(Number(process.hrtime.bigint() - t0) / 1e6).toFixed(1);

  const mu = process.memoryUsage();
  const result = {
    scale: n, diskMB: +diskMB.toFixed(2),
    coldLoadMs: +cold.ms.toFixed(1), coldRssMB: +cold.rssMB.toFixed(1), coldHeapMB: +cold.heapMB.toFixed(1),
    write, writePerSec, firstSearchMs, searchZh, searchEn, searchEntity, context, list, stats: statsT, mcpSearch,
    consolidateMs, consolidateExtracted: cons.extracted,
    rssMB: +(mu.rss / 1048576).toFixed(1), heapMB: +(mu.heapUsed / 1048576).toFixed(1),
    correctness: { needleTop1, dedupOk: dup.deduped === true, conflictOk, corruptOk },
  };
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

function main() {
  const args = process.argv.slice(2);
  const get = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const scales = get('--scales', '1000,10000,50000,100000').split(',').map(Number);
  const label = get('--label', 'run');
  const out = get('--out', null);
  const env = { node: process.version, platform: `${os.platform()} ${os.arch()}`,
    cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, totalMemGB: +(os.totalmem() / 1073741824).toFixed(1),
    date: new Date().toISOString() };
  console.log(`# seven-memory benchmark (${label})`, JSON.stringify(env));
  const results = [];
  for (const n of scales) {
    const t0 = Date.now();
    const r = benchScale(n, Number(get('--iters', 0)) || undefined);
    r.wallSec = +((Date.now() - t0) / 1000).toFixed(1);
    results.push(r);
    console.log(`\n## scale=${n} disk=${r.diskMB}MB coldLoad=${r.coldLoadMs}ms coldRSS=${r.coldRssMB}MB`);
    console.log(`write mean=${r.write.mean}ms p95=${r.write.p95}ms (${r.writePerSec}/s)`);
    console.log(`firstSearch=${r.firstSearchMs}ms searchZh p50=${r.searchZh.p50} p95=${r.searchZh.p95} p99=${r.searchZh.p99}ms`);
    console.log(`searchEn p50=${r.searchEn.p50} p95=${r.searchEn.p95} p99=${r.searchEn.p99}ms`);
    console.log(`searchEntity p50=${r.searchEntity.p50} p95=${r.searchEntity.p95}ms`);
    console.log(`context p95=${r.context.p95}ms list p95=${r.list.p95}ms stats p95=${r.stats.p95}ms mcpSearch p95=${r.mcpSearch.p95}ms`);
    console.log(`consolidate(100 episodes)=${r.consolidateMs}ms extracted=${r.consolidateExtracted}`);
    console.log(`rss=${r.rssMB}MB heap=${r.heapMB}MB correctness=${JSON.stringify(r.correctness)} wall=${r.wallSec}s`);
  }
  if (out) fs.writeFileSync(out, JSON.stringify({ label, env, results }, null, 2));
}
if (require.main === module) main();
module.exports = { genCorpus, benchScale };
