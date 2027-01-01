'use strict';
/**
 * seven-memory core: local-first, zero-dependency long-term memory for agents.
 * Design borrowed (not copied) from community practice:
 *  - Graphiti: bi-temporal validity, close old facts instead of deleting
 *  - mem0 v3: ADD-only writes, resolve conflicts at read/supersede time
 *  - Letta: core memory block with a size limit
 *  - LangMem: semantic / episodic / procedural kinds
 *  - basic-memory / mcp-memory-service: local files + MCP, consolidation
 * Storage: append-only JSONL (memories/episodes/audit) + core.md + MEMORY.md index.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const KINDS = ['core', 'semantic', 'episodic', 'procedural', 'fact', 'preference', 'event', 'decision'];
const STATUSES = ['active', 'superseded', 'archived', 'quarantined'];
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/, /\bghp_[A-Za-z0-9]{20,}\b/, /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\b(?:api[_-]?key|secret|password|passwd|token)\s*[:=]\s*\S{8,}/i,
];

function nowISO() { return new Date().toISOString(); }
function uid() { return 'mem_' + crypto.randomBytes(8).toString('hex'); }
function normalizeText(s) { return String(s).trim().replace(/\s+/g, ' ').toLowerCase(); }
function contentHash(content, kind, slot) {
  return crypto.createHash('sha256').update(normalizeText(content) + '|' + kind).digest('hex'); // slot excluded: same fact dedups even if slot omitted
}
function assertSafeId(id) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(id))) throw new Error(`Invalid memory id: ${id}`);
  return String(id);
}
function detectSecret(text) { return SECRET_PATTERNS.some((re) => re.test(String(text))); }

/** Tokenize mixed Chinese/English: Intl.Segmenter + CJK bigrams + ASCII words. */
let _segmenter = null;
function segmenter() {
  if (_segmenter === null) {
    try { _segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' }); }
    catch { _segmenter = false; }
  }
  return _segmenter || null;
}

const _tokenCache = new Map(); // short strings (entities/tags) repeat across docs
function tokenize(text) {
  const raw = String(text || '');
  if (raw.length <= 64) {
    const hit = _tokenCache.get(raw);
    if (hit) return hit;
    const out = tokenizeUncached(raw);
    if (_tokenCache.size >= 10000) _tokenCache.clear();
    _tokenCache.set(raw, out);
    return out;
  }
  return tokenizeUncached(raw);
}
function tokenizeUncached(text) {
  const s = String(text || '').toLowerCase();
  const tokens = [];
  for (const m of s.matchAll(/[a-z0-9][a-z0-9_.-]*/g)) tokens.push(m[0]);
  const cjk = s.replace(/[^\u4e00-\u9fff\u3400-\u4dbf]/g, ' ');
  const seg = segmenter();
  for (const run of cjk.split(/\s+/)) {
    if (!run) continue;
    if (seg) {
      try {
        for (const part of seg.segment(run)) if (part.isWordLike && part.segment.length > 1) tokens.push(part.segment);
      } catch { /* fall through to bigrams */ }
    }
    for (let i = 0; i + 1 < run.length; i++) tokens.push(run.slice(i, i + 2));
    if (run.length === 1) tokens.push(run);
  }
  return tokens;
}

function atomicWrite(file, data) {
  const tmp = file + '.tmp-' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(tmp, data);
  const fd = fs.openSync(tmp, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
function appendLine(file, obj, { fsync = true } = {}) {
  const fd = fs.openSync(file, 'a');
  try { fs.writeSync(fd, JSON.stringify(obj) + '\n'); if (fsync) fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function appendLines(file, objs) {
  if (!objs.length) return;
  const fd = fs.openSync(file, 'a');
  try {
    fs.writeSync(fd, objs.map((o) => JSON.stringify(o)).join('\n') + '\n');
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}
function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip corrupt line, keep the rest */ }
  }
  return rows;
}

class SevenMemory {
  constructor(dir) {
    this.dir = path.resolve(dir || process.env.SEVEN_MEMORY_DIR || path.join(process.cwd(), '.seven-memory'));
    this.files = {
      memories: path.join(this.dir, 'memories.jsonl'),
      episodes: path.join(this.dir, 'episodes.jsonl'),
      audit: path.join(this.dir, 'audit.jsonl'),
      core: path.join(this.dir, 'core.md'),
      index: path.join(this.dir, 'MEMORY.md'),
    };
    this._cache = null; // { size, mtimeMs, byId, byHash, bySlot } — invalidated by file stat
    this._index = null; // inverted index — built lazily on first search
    this._sortedCache = null;
    this._indexWriteTimer = null;
    this._lastIndexWrite = 0;
  }

  init() {
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of [this.files.memories, this.files.episodes, this.files.audit]) {
      if (!fs.existsSync(f)) fs.writeFileSync(f, '');
    }
    if (!fs.existsSync(this.files.core)) fs.writeFileSync(this.files.core, '# Core Memory\n\n');
    this._writeIndex();
    return { dir: this.dir, files: this.files };
  }
  _ensure() { if (!fs.existsSync(this.files.memories)) this.init(); }
  _audit(action, detail) { try { appendLine(this.files.audit, { at: nowISO(), action, ...detail }, { fsync: false }); } catch { /* audit never breaks writes */ } }

  /**
   * Latest version of every memory, keyed by id.
   * Cached in memory; the cache is keyed on the file's size+mtime, so edits
   * made by another process are picked up on the next call, while our own
   * appends update the cache incrementally (no full re-parse per operation).
   */
  _load() {
    this._ensure();
    let st = null;
    try { st = fs.statSync(this.files.memories); } catch { /* recreated by _ensure */ }
    if (this._cache && st && this._cache.size === st.size && this._cache.mtimeMs === st.mtimeMs) {
      return this._cache.byId;
    }
    const byId = new Map();
    for (const row of readJsonl(this.files.memories)) {
      if (!row || !row.id) continue;
      const prev = byId.get(row.id);
      if (!prev || (row.version || 1) >= (prev.version || 1)) byId.set(row.id, row);
    }
    const byHash = new Map(); const bySlot = new Map();
    for (const m of byId.values()) {
      if (m.status !== 'active') continue;
      if (m.contentHash && !byHash.has(m.contentHash)) byHash.set(m.contentHash, m);
      if (m.slot) {
        if (!bySlot.has(m.slot)) bySlot.set(m.slot, new Set());
        bySlot.get(m.slot).add(m.id);
      }
    }
    this._cache = { size: st ? st.size : -1, mtimeMs: st ? st.mtimeMs : -1, byId, byHash, bySlot };
    this._index = null; // derived from byId; rebuild lazily
    this._sortedCache = null;
    return byId;
  }

  _cacheApply(mem) {
    const c = this._cache;
    if (!c) return;
    const prev = c.byId.get(mem.id);
    if (prev && prev.status === 'active') {
      if (prev.contentHash && c.byHash.get(prev.contentHash) === prev) c.byHash.delete(prev.contentHash);
      if (prev.slot && c.bySlot.has(prev.slot)) c.bySlot.get(prev.slot).delete(prev.id);
    }
    c.byId.set(mem.id, mem);
    if (mem.status === 'active') {
      if (mem.contentHash && !c.byHash.has(mem.contentHash)) c.byHash.set(mem.contentHash, mem);
      if (mem.slot) {
        if (!c.bySlot.has(mem.slot)) c.bySlot.set(mem.slot, new Set());
        c.bySlot.get(mem.slot).add(mem.id);
      }
    }
    if (this._index) this._indexDoc(mem);
    this._sortedCache = null;
  }
  _cacheRefreshStat() {
    if (!this._cache) return;
    try {
      const st = fs.statSync(this.files.memories);
      this._cache.size = st.size; this._cache.mtimeMs = st.mtimeMs;
    } catch { this._cache = null; this._index = null; this._sortedCache = null; }
  }
  _appendVersion(mem) {
    appendLine(this.files.memories, mem);
    this._cacheApply(mem);
    this._cacheRefreshStat();
  }
  _appendVersions(mems) {
    appendLines(this.files.memories, mems);
    for (const m of mems) this._cacheApply(m);
    this._cacheRefreshStat();
  }

  /** Weighted tokens for one memory (content x1, entities/tags x3, spo x2). */
  _docTokens(m) {
    const weighted = [];
    const push = (text, w) => { const t = tokenize(text); for (let i = 0; i < w; i++) weighted.push(...t); };
    push(m.content, 1); push((m.entities || []).join(' '), 3); push((m.tags || []).join(' '), 3);
    push([m.subject, m.predicate, m.object].filter(Boolean).join(' '), 2);
    return weighted;
  }
  _indexDoc(m) {
    const idx = this._index;
    this._unindexDoc(m.id);
    const tf = new Map();
    for (const t of this._docTokens(m)) tf.set(t, (tf.get(t) || 0) + 1);
    let len = 0; for (const v of tf.values()) len += v;
    idx.docTf.set(m.id, tf);
    idx.docLen.set(m.id, len);
    idx.docMeta.set(m.id, { status: m.status, kind: m.kind, importance: m.importance ?? 0.5,
      ts: Date.parse(m.updatedAt || m.createdAt) || 0, validAt: m.validAt, invalidAt: m.invalidAt });
    const active = m.status === 'active';
    if (active) { idx.activeCount++; idx.activeLen += len; }
    for (const [t, f] of tf) {
      if (!idx.postings.has(t)) idx.postings.set(t, new Map());
      idx.postings.get(t).set(m.id, f);
      if (active) idx.dfActive.set(t, (idx.dfActive.get(t) || 0) + 1);
    }
  }
  _unindexDoc(id) {
    const idx = this._index;
    const tf = idx.docTf.get(id);
    if (!tf) return;
    const meta = idx.docMeta.get(id);
    const active = meta && meta.status === 'active';
    if (active) { idx.activeCount--; idx.activeLen -= idx.docLen.get(id) || 0; }
    for (const t of tf.keys()) {
      const p = idx.postings.get(t);
      if (p) { p.delete(id); if (!p.size) idx.postings.delete(t); }
      if (active) {
        const d = (idx.dfActive.get(t) || 1) - 1;
        if (d <= 0) idx.dfActive.delete(t); else idx.dfActive.set(t, d);
      }
    }
    idx.docTf.delete(id);
    idx.docLen.delete(id);
    idx.docMeta.delete(id);
  }
  _ensureIndex(byId) {
    if (this._index) return this._index;
    this._index = { postings: new Map(), docLen: new Map(), docTf: new Map(), docMeta: new Map(),
      dfActive: new Map(), activeCount: 0, activeLen: 0 };
    for (const m of byId.values()) this._indexDoc(m);
    return this._index;
  }

  remember(input = {}) {
    this._ensure();
    const content = String(input.content || '').trim();
    if (!content) throw new Error('content is required');
    const kind = input.kind || input.type || 'semantic';
    if (!KINDS.includes(kind)) throw new Error(`kind must be one of ${KINDS.join(', ')}`);
    if (!input.allowSensitive && detectSecret(content)) {
      throw new Error('Refusing to store what looks like a secret/credential. Pass allowSensitive:true only if you are sure.');
    }
    const slot = input.slot || (input.subject && input.predicate ? `${input.subject}::${input.predicate}` : null);
    const hash = contentHash(content, kind, slot);
    const byId = this._load();
    // Idempotent dedup: same normalized content+kind already active (hash index).
    const dup = this._cache.byHash.get(hash);
    if (dup && dup.status === 'active') {
      return { memory: dup, deduped: true, superseded: [] };
    }
    const at = nowISO();
    const mem = {
      id: uid(), version: 1, kind, content,
      subject: input.subject || null, predicate: input.predicate || null, object: input.object || null,
      slot, entities: input.entities || [], tags: input.tags || [],
      importance: clamp01(input.importance, 0.5), confidence: clamp01(input.confidence, 1),
      source: input.source || { type: 'manual' },
      validAt: input.validAt || at, invalidAt: null, createdAt: at, updatedAt: at, expiredAt: null,
      supersedes: [], conflictsWith: [], status: 'active',
      accessCount: 0, lastAccessedAt: null, contentHash: hash,
    };
    // Conflict: same slot (or subject+predicate) with different content -> supersede old, keep trace.
    const superseded = [];
    if (slot) {
      for (const id of [...(this._cache.bySlot.get(slot) || [])]) {
        const m = byId.get(id);
        if (m && m.status === 'active' && m.slot === slot && m.contentHash !== hash) {
          const closed = { ...m, version: (m.version || 1) + 1, status: 'superseded',
            invalidAt: mem.validAt, expiredAt: at, updatedAt: at, supersededBy: mem.id };
          this._appendVersion(closed);
          mem.supersedes.push(m.id);
          superseded.push(m.id);
        }
      }
    }
    this._appendVersion(mem);
    this._audit('remember', { id: mem.id, kind, superseded });
    this._writeIndex();
    return { memory: mem, deduped: false, superseded };
  }

  get(id) {
    const m = this._load().get(assertSafeId(id));
    return m || null;
  }

  list({ kind, status = 'active', tag, limit = 50, offset = 0 } = {}) {
    const byId = this._load();
    if (!this._sortedCache) {
      this._sortedCache = [...byId.values()]
        .sort((a, b) => b.importance - a.importance || String(b.updatedAt).localeCompare(String(a.updatedAt)));
    }
    let rows = this._sortedCache;
    if (status !== 'all') rows = rows.filter((m) => m.status === status);
    if (kind) rows = rows.filter((m) => m.kind === kind);
    if (tag) rows = rows.filter((m) => (m.tags || []).includes(tag));
    return rows.slice(offset, offset + limit);
  }

  update(id, patch = {}) {
    const cur = this.get(id);
    if (!cur) throw new Error(`memory not found: ${id}`);
    const next = { ...cur, version: (cur.version || 1) + 1, updatedAt: nowISO() };
    for (const k of ['content', 'kind', 'tags', 'entities', 'subject', 'predicate', 'object', 'slot']) {
      if (patch[k] !== undefined) next[k] = patch[k];
    }
    if (patch.importance !== undefined) next.importance = clamp01(patch.importance, cur.importance);
    if (patch.status !== undefined) {
      if (!STATUSES.includes(patch.status)) throw new Error(`status must be one of ${STATUSES.join(', ')}`);
      next.status = patch.status;
    }
    if (next.content !== cur.content) {
      if (!patch.allowSensitive && detectSecret(next.content)) throw new Error('Refusing to store what looks like a secret/credential.');
      next.contentHash = contentHash(next.content, next.kind, next.slot);
    }
    this._appendVersion(next);
    this._audit('update', { id });
    this._writeIndex();
    return next;
  }

  /** Hard delete (the only one). dryRun reports without deleting. */
  forget(id, { dryRun = false } = {}) {
    assertSafeId(id);
    const cur = this.get(id);
    if (!cur) return { deleted: false, reason: 'not found' };
    if (dryRun) return { deleted: false, dryRun: true, memory: cur };
    const rows = readJsonl(this.files.memories).filter((r) => r.id !== id);
    atomicWrite(this.files.memories, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
    this._cache = null; this._index = null; this._sortedCache = null;
    this._audit('forget', { id });
    this._writeIndex();
    return { deleted: true, id };
  }

  /** BM25 + importance + recency hybrid search. Chinese via segmenter+bigrams.
   *  Uses a lazily-built inverted index: only documents containing a query
   *  token are scored. Scores are identical to the previous full-scan version.
   *
   *  Side effect: this function intentionally increments each searched memory's
   *  accessCount and sets lastAccessedAt to track usage. */
  search(query, { limit = 10, kind, status = 'active', asOf, minScore = 0 } = {}) {
    const qTokens = [...new Set(tokenize(query))];
    if (!qTokens.length) return [];
    const byId = this._load();
    const idx = this._ensureIndex(byId);
    const passes = (m) => {
      if (asOf) { if (!(m.validAt <= asOf && (!m.invalidAt || m.invalidAt > asOf))) return false; }
      else if (status !== 'all' && m.status !== status) return false;
      if (kind && m.kind !== kind) return false;
      return true;
    };
    const fastPath = !asOf && status === 'active' && !kind;
    let N, avgLen;
    const df = new Map();
    const candidates = new Set();
    if (fastPath) {
      N = idx.activeCount || 1;
      avgLen = idx.activeLen / N || 1;
      for (const t of qTokens) {
        df.set(t, idx.dfActive.get(t) || 0);
        const posting = idx.postings.get(t);
        if (posting) for (const id of posting.keys()) {
          const meta = idx.docMeta.get(id);
          if (meta && meta.status === 'active') candidates.add(id);
        }
      }
    } else {
      let lenSum = 0; N = 0;
      for (const m of byId.values()) {
        if (!passes(m)) continue;
        N++; lenSum += idx.docLen.get(m.id) || 0;
      }
      N = N || 1;
      avgLen = lenSum / N || 1;
      for (const t of qTokens) {
        const posting = idx.postings.get(t);
        let count = 0;
        if (posting) {
          for (const id of posting.keys()) {
            const m = byId.get(id);
            if (m && passes(m)) { count++; candidates.add(id); }
          }
        }
        df.set(t, count);
      }
    }
    const k1 = 1.5, b = 0.75, now = Date.now();
    const scored = [];
    for (const id of candidates) {
      const m = byId.get(id);
      const tf = idx.docTf.get(id);
      const docLen = idx.docLen.get(id) || 0;
      let bm25 = 0;
      for (const t of qTokens) {
        const f = tf.get(t) || 0; if (!f) continue;
        const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
        bm25 += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * docLen / avgLen));
      }
      if (bm25 <= 0) continue;
      const meta = idx.docMeta.get(id);
      const ageDays = Math.max(0, (now - (meta ? meta.ts : 0)) / 86400000);
      const recency = Math.exp(-ageDays / 180);
      const score = bm25 * (0.7 + 0.6 * (m.importance ?? 0.5)) * (0.85 + 0.3 * recency);
      if (score >= minScore) {
        scored.push({ memory: m, score: Number(score.toFixed(4)), bm25: Number(bm25.toFixed(4)) });
      }
    }
    scored.sort((a, b2) => b2.score - a.score);
    const top = scored.slice(0, limit);
    this._appendVersions(top.map((r) => ({ ...r.memory, version: (r.memory.version || 1) + 1,
      accessCount: (r.memory.accessCount || 0) + 1, lastAccessedAt: nowISO() })));
    return top;
  }

  rememberEpisode({ content, source, at } = {}) {
    this._ensure();
    if (!String(content || '').trim()) throw new Error('episode content is required');
    const ep = { id: 'ep_' + crypto.randomBytes(8).toString('hex'), content: String(content),
      source: source || { type: 'session' }, at: at || nowISO(), consolidated: false };
    appendLine(this.files.episodes, ep);
    this._audit('episode', { id: ep.id });
    return ep;
  }

  /**
   * Dream/consolidation (deterministic, no LLM needed):
   * 1) extract durable lines from unconsolidated episodes
   *    (bullets, or lines marked 记住/偏好/决定/事实/remember/prefer/decided)
   * 2) archive stale low-value memories (old + low importance + never accessed)
   * dryRun reports the plan without writing.
   */
  consolidate({ dryRun = false, archiveAfterDays = 365, archiveBelowImportance = 0.2 } = {}) {
    this._ensure();
    const episodes = readJsonl(this.files.episodes);
    const extracted = [];
    const marker = /(记住|偏好|决定|事实|重要|remember|prefer|decided|note:)/i;
    for (const ep of episodes) {
      if (ep.consolidated) continue;
      for (const rawLine of String(ep.content).split('\n')) {
        const line = rawLine.replace(/^[-*•\d.)\s]+/, '').trim();
        if (line.length < 4) continue;
        if (/^[-*•]/.test(rawLine.trim()) || marker.test(line)) {
          extracted.push({ content: line, episodeId: ep.id });
        }
      }
    }
    const byId = this._load();
    const cutoff = Date.now() - archiveAfterDays * 86400000;
    const toArchive = [...byId.values()].filter((m) => m.status === 'active'
      && (m.importance ?? 0.5) < archiveBelowImportance && !(m.accessCount > 0)
      && Date.parse(m.updatedAt || m.createdAt) < cutoff);
    const report = { dryRun, episodesScanned: episodes.filter((e) => !e.consolidated).length,
      extracted: extracted.length, archived: toArchive.length, memories: [], archivedIds: toArchive.map((m) => m.id) };
    if (dryRun) return report;
    for (const e of extracted) {
      const r = this.remember({ content: e.content, kind: 'semantic', importance: 0.6,
        source: { type: 'consolidation', episodeId: e.episodeId } });
      if (!r.deduped) report.memories.push(r.memory.id);
    }
    this._appendVersions(toArchive.map((m) => ({ ...m, version: (m.version || 1) + 1,
      status: 'archived', updatedAt: nowISO() })));
    const done = episodes.map((e) => ({ ...e, consolidated: true }));
    atomicWrite(this.files.episodes, done.map((e) => JSON.stringify(e)).join('\n') + (done.length ? '\n' : ''));
    this._audit('consolidate', { extracted: report.extracted, archived: report.archived });
    this._writeIndex();
    return report;
  }

  getCore() { this._ensure(); return fs.existsSync(this.files.core) ? fs.readFileSync(this.files.core, 'utf8') : ''; }
  setCore(text, { maxChars = 4000 } = {}) {
    this._ensure();
    if (String(text).length > maxChars) throw new Error(`core memory exceeds ${maxChars} chars (${String(text).length}); trim it first`);
    atomicWrite(this.files.core, String(text));
    this._audit('core', { chars: String(text).length });
    return { chars: String(text).length, maxChars };
  }

  /** Budgeted context pack for prompt injection: core + top memories. */
  context({ maxChars = 4000, query } = {}) {
    const parts = [];
    const core = this.getCore().trim();
    if (core) parts.push(core);
    const rows = query ? this.search(query, { limit: 20 }).map((r) => r.memory)
      : this.list({ limit: 20 });
    const lines = rows.map((m) => `- [${m.kind}] ${m.content}`);
    let out = parts.join('\n\n');
    for (const line of lines) {
      const candidate = (out ? out + '\n' : '') + (out.includes('## Memories') ? '' : '## Memories\n') + line;
      if (candidate.length > maxChars) break;
      out = candidate;
    }
    return out.slice(0, maxChars);
  }

  stats() {
    const byId = this._load();
    const byKind = {}, byStatus = {};
    for (const m of byId.values()) {
      byKind[m.kind] = (byKind[m.kind] || 0) + 1;
      byStatus[m.status] = (byStatus[m.status] || 0) + 1;
    }
    return { dir: this.dir, total: byId.size, byKind, byStatus,
      episodes: readJsonl(this.files.episodes).length,
      coreChars: this.getCore().length };
  }

  exportAll() {
    return { exportedAt: nowISO(), version: 2, core: this.getCore(),
      memories: [...this._load().values()], episodes: readJsonl(this.files.episodes) };
  }
  importAll(data, { mode = 'merge' } = {}) {
    this._ensure();
    if (!data || !Array.isArray(data.memories)) throw new Error('invalid export file: memories array required');
    let added = 0, skipped = 0;
    for (const m of data.memories) {
      if (!m || !m.content) { skipped++; continue; }
      const r = this.remember({ content: m.content, kind: KINDS.includes(m.kind) ? m.kind : 'semantic',
        importance: m.importance, tags: m.tags, entities: m.entities, slot: m.slot,
        subject: m.subject, predicate: m.predicate, object: m.object,
        source: { type: 'import' }, validAt: m.validAt, allowSensitive: true });
      if (r.deduped) skipped++; else added++;
    }
    if (mode === 'replace-core' && typeof data.core === 'string') this.setCore(data.core, { maxChars: 100000 });
    return { added, skipped };
  }

  /** Force a pending MEMORY.md index write (CLI calls this before exit). */
  flushIndex() {
    if (this._indexWriteTimer) { clearTimeout(this._indexWriteTimer); this._indexWriteTimer = null; }
    this._writeIndexNow();
  }
  _writeIndex() {
    const now = Date.now();
    if (now - this._lastIndexWrite < 1000) {
      if (!this._indexWriteTimer) {
        this._indexWriteTimer = setTimeout(() => {
          this._indexWriteTimer = null; this._writeIndexNow();
        }, 1000 - (now - this._lastIndexWrite));
        if (this._indexWriteTimer.unref) this._indexWriteTimer.unref();
      }
      return;
    }
    this._writeIndexNow();
  }
  _writeIndexNow() {
    this._lastIndexWrite = Date.now();
    try {
      const top = [];
      let threshold = -Infinity;
      for (const m of this._load().values()) {
        if (m.status !== 'active' || m.importance < threshold) continue;
        top.push(m);
        if (top.length >= 400) {
          top.sort((a, b) => b.importance - a.importance);
          top.length = 200;
          threshold = top[top.length - 1].importance;
        }
      }
      const rows = top.sort((a, b) => b.importance - a.importance).slice(0, 200);
      const lines = ['# MEMORY', '', `> seven-memory index, generated ${nowISO()}. Edit memories via CLI/MCP, not here.`, ''];
      for (const m of rows) lines.push(`- [${m.kind}] ${m.content}  <!-- ${m.id} imp=${m.importance} -->`);
      atomicWrite(this.files.index, lines.join('\n') + '\n');
    } catch { /* index is derived; never break writes */ }
  }
}
function clamp01(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : dflt;
}

module.exports = { SevenMemory, tokenize, detectSecret, KINDS, STATUSES };
