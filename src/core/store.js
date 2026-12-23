/**
 * SporeStore — Single-file `.neuro.spore` SQLite engine built on Node 24+ node:sqlite.
 * Features WAL mode, busy_timeout, FTS5 bilingual lexical index, O(1) Copy-on-Write
 * overlays for nodes, edges, GNG mycelium units/edges, and WAL-safe VACUUM INTO snapshots.
 */

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_HALF_LIFE,
  extractCodeAnchors,
  extractEntities,
  fromEmbeddingBlob,
  toEmbeddingBuffer,
  tokenize,
} from './types.js';

const SQLITE_INF_SENTINEL = 1e308;

function encodeHalfLife(val, kind) {
  if (kind === 'axiom' || !Number.isFinite(val)) return SQLITE_INF_SENTINEL;
  return Math.max(0.001, Number(val) || DEFAULT_HALF_LIFE[kind] || 24);
}

function decodeHalfLife(val, kind) {
  if (kind === 'axiom' || val === null || val === undefined || !Number.isFinite(val) || val >= 1e300) {
    return Infinity;
  }
  return val;
}

function parseJsonList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  const s = String(raw);
  if (s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // fall through
    }
  }
  return s.split(/\s+/).filter(Boolean);
}

function rowToNode(row) {
  if (!row) return null;
  return {
    id: row.id,
    branchId: row.branch_id,
    kind: row.kind,
    content: row.content,
    terms: parseJsonList(row.terms),
    entities: parseJsonList(row.entities),
    anchors: parseJsonList(row.anchors),
    lobeId: row.lobe_id ?? null,
    embedding: fromEmbeddingBlob(row.embedding),
    energy: Number(row.energy),
    halfLifeHours: decodeHalfLife(Number(row.half_life_hours), row.kind),
    confidence: Number(row.confidence),
    status: row.status,
    accessCount: Number(row.access_count || 0),
    sourceTurnId: row.source_turn_id ?? null,
    stressReason: row.stress_reason ?? null,
    tombstone: Boolean(row.tombstone),
    createdAt: Number(row.created_at),
    lastActivatedAt: Number(row.last_activated_at),
  };
}

function rowToEdge(row) {
  if (!row) return null;
  return {
    branchId: row.branch_id,
    sourceId: row.source_id,
    targetId: row.target_id,
    relation: row.relation,
    weight: Number(row.weight),
    tombstone: Boolean(row.tombstone),
    lastFiredAt: Number(row.last_fired_at),
  };
}

function rowToGngUnit(row) {
  if (!row) return null;
  return {
    branchId: row.branch_id,
    id: row.id,
    label: row.label,
    vector: fromEmbeddingBlob(row.vector) ?? new Float32Array(0),
    error: Number(row.error || 0),
    memberCount: Number(row.member_count || 0),
    tombstone: Boolean(row.tombstone),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function rowToGngEdge(row) {
  if (!row) return null;
  return {
    branchId: row.branch_id,
    sourceId: row.source_id,
    targetId: row.target_id,
    age: Number(row.age || 0),
    tombstone: Boolean(row.tombstone),
    updatedAt: Number(row.updated_at),
  };
}

function escapeFtsToken(tok) {
  return `"${String(tok).replace(/"/g, '""')}"`;
}

export class SporeStore {
  /**
   * @param {string} [dbPath=':memory:']
   * @param {() => number} [nowFn]
   */
  constructor(dbPath = ':memory:', nowFn = () => Date.now()) {
    this.dbPath = dbPath;
    this._now = nowFn;

    if (dbPath && dbPath !== ':memory:') {
      const dir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this._initSchema();
    this._prepareStatements();
  }

  _initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS branches (
        branch_id TEXT PRIMARY KEY,
        parent_branch_id TEXT,
        fork_timestamp INTEGER NOT NULL,
        label TEXT
      );

      CREATE TABLE IF NOT EXISTS nodes (
        branch_id TEXT NOT NULL,
        id TEXT NOT NULL,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        terms TEXT NOT NULL,
        entities TEXT NOT NULL,
        anchors TEXT NOT NULL DEFAULT '[]',
        lobe_id TEXT,
        embedding BLOB,
        energy REAL NOT NULL,
        half_life_hours REAL NOT NULL,
        confidence REAL NOT NULL,
        status TEXT NOT NULL,
        access_count INTEGER NOT NULL DEFAULT 0,
        source_turn_id TEXT,
        stress_reason TEXT,
        tombstone INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_activated_at INTEGER NOT NULL,
        PRIMARY KEY(branch_id, id)
      );

      CREATE TABLE IF NOT EXISTS edges (
        branch_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        weight REAL NOT NULL,
        tombstone INTEGER NOT NULL DEFAULT 0,
        last_fired_at INTEGER NOT NULL,
        PRIMARY KEY(branch_id, source_id, target_id, relation)
      );

      CREATE TABLE IF NOT EXISTS gng_units (
        branch_id TEXT NOT NULL,
        id TEXT NOT NULL,
        label TEXT NOT NULL,
        vector BLOB NOT NULL,
        error REAL NOT NULL DEFAULT 0,
        member_count INTEGER NOT NULL DEFAULT 0,
        tombstone INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(branch_id, id)
      );

      CREATE TABLE IF NOT EXISTS gng_edges (
        branch_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        age INTEGER NOT NULL DEFAULT 0,
        tombstone INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(branch_id, source_id, target_id)
      );

      CREATE TABLE IF NOT EXISTS firing_traces (
        id TEXT PRIMARY KEY,
        branch_id TEXT NOT NULL,
        query TEXT NOT NULL,
        latency_ms REAL NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_nodes_branch ON nodes(branch_id);
      CREATE INDEX IF NOT EXISTS idx_nodes_lobe ON nodes(branch_id, lobe_id);
      CREATE INDEX IF NOT EXISTS idx_edges_branch ON edges(branch_id);
      CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(branch_id, target_id, relation);
      CREATE INDEX IF NOT EXISTS idx_gng_units_branch ON gng_units(branch_id);
      CREATE INDEX IF NOT EXISTS idx_gng_edges_branch ON gng_edges(branch_id);
      CREATE INDEX IF NOT EXISTS idx_traces_branch ON firing_traces(branch_id, created_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
        branch_id UNINDEXED,
        node_id UNINDEXED,
        content,
        terms,
        entities,
        anchors,
        tokenize = 'unicode61'
      );
    `);

    const existingMain = this.db
      .prepare('SELECT branch_id FROM branches WHERE branch_id = ?')
      .get('main');
    if (!existingMain) {
      this.db
        .prepare('INSERT INTO branches (branch_id, parent_branch_id, fork_timestamp, label) VALUES (?, ?, ?, ?)')
        .run('main', null, this._now(), 'Main');
    }
  }

  _prepareStatements() {
    this._stmtGetBranch = this.db.prepare(
      'SELECT branch_id, parent_branch_id, fork_timestamp, label FROM branches WHERE branch_id = ?'
    );
    this._stmtListBranches = this.db.prepare(
      'SELECT branch_id, parent_branch_id, fork_timestamp, label FROM branches ORDER BY fork_timestamp ASC, branch_id ASC'
    );
    this._stmtInsertBranch = this.db.prepare(
      'INSERT INTO branches (branch_id, parent_branch_id, fork_timestamp, label) VALUES (?, ?, ?, ?)'
    );
    this._stmtGetNodesByBranch = this.db.prepare('SELECT * FROM nodes WHERE branch_id = ?');
    this._stmtGetNodeByBranchAndId = this.db.prepare('SELECT * FROM nodes WHERE branch_id = ? AND id = ?');
    this._stmtUpsertNode = this.db.prepare(`
      INSERT INTO nodes (
        branch_id, id, kind, content, terms, entities, anchors, lobe_id, embedding,
        energy, half_life_hours, confidence, status, access_count,
        source_turn_id, stress_reason, tombstone, created_at, last_activated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(branch_id, id) DO UPDATE SET
        kind = excluded.kind,
        content = excluded.content,
        terms = excluded.terms,
        entities = excluded.entities,
        anchors = excluded.anchors,
        lobe_id = excluded.lobe_id,
        embedding = excluded.embedding,
        energy = excluded.energy,
        half_life_hours = excluded.half_life_hours,
        confidence = excluded.confidence,
        status = excluded.status,
        access_count = excluded.access_count,
        source_turn_id = excluded.source_turn_id,
        stress_reason = excluded.stress_reason,
        tombstone = excluded.tombstone,
        created_at = excluded.created_at,
        last_activated_at = excluded.last_activated_at
    `);
    this._stmtDeleteFtsForNode = this.db.prepare(
      'DELETE FROM nodes_fts WHERE branch_id = ? AND node_id = ?'
    );
    this._stmtInsertFts = this.db.prepare(
      'INSERT INTO nodes_fts (branch_id, node_id, content, terms, entities, anchors) VALUES (?, ?, ?, ?, ?, ?)'
    );
    this._stmtGetEdgesByBranch = this.db.prepare('SELECT * FROM edges WHERE branch_id = ?');
    this._stmtUpsertEdge = this.db.prepare(`
      INSERT INTO edges (
        branch_id, source_id, target_id, relation, weight, tombstone, last_fired_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(branch_id, source_id, target_id, relation) DO UPDATE SET
        weight = excluded.weight,
        tombstone = excluded.tombstone,
        last_fired_at = excluded.last_fired_at
    `);
    this._stmtGetGngUnitsByBranch = this.db.prepare('SELECT * FROM gng_units WHERE branch_id = ?');
    this._stmtUpsertGngUnit = this.db.prepare(`
      INSERT INTO gng_units (
        branch_id, id, label, vector, error, member_count, tombstone, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(branch_id, id) DO UPDATE SET
        label = excluded.label,
        vector = excluded.vector,
        error = excluded.error,
        member_count = excluded.member_count,
        tombstone = excluded.tombstone,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at
    `);
    this._stmtGetGngEdgesByBranch = this.db.prepare('SELECT * FROM gng_edges WHERE branch_id = ?');
    this._stmtUpsertGngEdge = this.db.prepare(`
      INSERT INTO gng_edges (
        branch_id, source_id, target_id, age, tombstone, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(branch_id, source_id, target_id) DO UPDATE SET
        age = excluded.age,
        tombstone = excluded.tombstone,
        updated_at = excluded.updated_at
    `);
    this._stmtInsertTrace = this.db.prepare(`
      INSERT OR REPLACE INTO firing_traces (id, branch_id, query, latency_ms, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    this._stmtGetTraces = this.db.prepare(
      'SELECT * FROM firing_traces WHERE branch_id = ? ORDER BY created_at DESC LIMIT ?'
    );
  }

  hasBranch(branchId) {
    return Boolean(this._stmtGetBranch.get(branchId));
  }

  getAncestorChain(branchId) {
    const chain = [];
    const seen = new Set();
    let current = branchId;

    while (current) {
      if (seen.has(current)) break;
      seen.add(current);
      const row = this._stmtGetBranch.get(current);
      if (!row) {
        if (chain.length === 0) throw new Error(`Unknown branch: ${branchId}`);
        break;
      }
      chain.push(row.branch_id);
      current = row.parent_branch_id;
    }
    return chain;
  }

  listBranches() {
    return this._stmtListBranches.all().map((row) => ({
      branch_id: row.branch_id,
      parent_branch_id: row.parent_branch_id ?? null,
      fork_timestamp: Number(row.fork_timestamp),
      label: row.label ?? '',
    }));
  }

  /**
   * O(1) Copy-on-Write branch fork — writes a single row in `branches`.
   */
  forkBranch(parentBranchId, newBranchId, label = '', timestamp = this._now()) {
    if (!newBranchId || typeof newBranchId !== 'string') {
      throw new Error('newBranchId must be a non-empty string');
    }
    const cleanNew = newBranchId.trim();
    if (!cleanNew) throw new Error('newBranchId must be a non-empty string');
    if (!this._stmtGetBranch.get(parentBranchId)) {
      throw new Error(`Parent branch does not exist: ${parentBranchId}`);
    }
    if (this._stmtGetBranch.get(cleanNew)) {
      throw new Error(`Branch already exists: ${cleanNew}`);
    }
    this._stmtInsertBranch.run(cleanNew, parentBranchId, timestamp, label || cleanNew);
    return {
      branch_id: cleanNew,
      parent_branch_id: parentBranchId,
      fork_timestamp: timestamp,
      label: label || cleanNew,
    };
  }

  /**
   * O(1) COW branch discard — deletes only child overlay rows; parent stays untouched.
   */
  discardBranch(branchId) {
    if (branchId === 'main') {
      throw new Error("Cannot discard the 'main' branch");
    }
    if (!this._stmtGetBranch.get(branchId)) {
      throw new Error(`Branch does not exist: ${branchId}`);
    }

    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM nodes_fts WHERE branch_id = ?').run(branchId);
      const delNodes = this.db.prepare('DELETE FROM nodes WHERE branch_id = ?').run(branchId);
      const delEdges = this.db.prepare('DELETE FROM edges WHERE branch_id = ?').run(branchId);
      const delUnits = this.db.prepare('DELETE FROM gng_units WHERE branch_id = ?').run(branchId);
      this.db.prepare('DELETE FROM gng_edges WHERE branch_id = ?').run(branchId);
      this.db.prepare('DELETE FROM firing_traces WHERE branch_id = ?').run(branchId);
      this.db.prepare('DELETE FROM branches WHERE branch_id = ?').run(branchId);
      this.db.exec('COMMIT');
      return {
        deletedNodes: Number(delNodes.changes || 0),
        deletedEdges: Number(delEdges.changes || 0),
        deletedUnits: Number(delUnits.changes || 0),
      };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getNodes(branchId, { includeArchived = false, includeQuarantined = false } = {}) {
    const chain = this.getAncestorChain(branchId);
    const seen = new Set();
    const result = [];

    for (const bId of chain) {
      const rows = this._stmtGetNodesByBranch.all(bId);
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        if (row.tombstone) continue;
        if (!includeArchived && row.status === 'archived') continue;
        if (!includeQuarantined && row.status === 'quarantined') continue;
        result.push(rowToNode(row));
      }
    }
    return result;
  }

  getNode(branchId, id) {
    const chain = this.getAncestorChain(branchId);
    for (const bId of chain) {
      const row = this._stmtGetNodeByBranchAndId.get(bId, id);
      if (row) {
        if (row.tombstone) return null;
        return rowToNode(row);
      }
    }
    return null;
  }

  upsertNode(branchId, node) {
    if (!this._stmtGetBranch.get(branchId)) {
      throw new Error(`Unknown branch: ${branchId}`);
    }
    const now = this._now();
    const kind = node.kind || 'episodic';
    const content = String(node.content ?? '');
    const terms = Array.isArray(node.terms) && node.terms.length > 0 ? node.terms : tokenize(content);
    const entities = Array.isArray(node.entities) ? node.entities : extractEntities(content);
    const anchors = Array.isArray(node.anchors) ? node.anchors : extractCodeAnchors(content);
    const embeddingBuf = node.embedding ? toEmbeddingBuffer(node.embedding) : null;
    const halfLife = node.halfLifeHours ?? DEFAULT_HALF_LIFE[kind] ?? 24;
    const tombstone = node.tombstone ? 1 : 0;
    const createdAt = node.createdAt ?? now;
    const lastActivatedAt = node.lastActivatedAt ?? now;
    const status = node.status || 'healthy';

    this._stmtUpsertNode.run(
      branchId,
      node.id,
      kind,
      content,
      JSON.stringify(terms),
      JSON.stringify(entities),
      JSON.stringify(anchors),
      node.lobeId ?? null,
      embeddingBuf,
      Number(node.energy ?? 0.85),
      encodeHalfLife(halfLife, kind),
      Number(node.confidence ?? 0.85),
      status,
      Number(node.accessCount ?? 0),
      node.sourceTurnId ?? null,
      node.stressReason ?? null,
      tombstone,
      Number(createdAt),
      Number(lastActivatedAt)
    );

    this._stmtDeleteFtsForNode.run(branchId, node.id);
    if (!tombstone) {
      this._stmtInsertFts.run(
        branchId,
        node.id,
        content,
        terms.join(' '),
        entities.join(' '),
        anchors.join(' ')
      );
    }

    return this.getNode(branchId, node.id);
  }

  tombstoneNode(branchId, id) {
    if (!this._stmtGetBranch.get(branchId)) {
      throw new Error(`Unknown branch: ${branchId}`);
    }
    const existing = this.getNode(branchId, id);
    if (!existing) return false;

    this._stmtUpsertNode.run(
      branchId,
      id,
      existing.kind,
      existing.content,
      JSON.stringify(existing.terms),
      JSON.stringify(existing.entities),
      JSON.stringify(existing.anchors),
      existing.lobeId,
      existing.embedding ? toEmbeddingBuffer(existing.embedding) : null,
      0,
      encodeHalfLife(existing.halfLifeHours, existing.kind),
      existing.confidence,
      'archived',
      existing.accessCount,
      existing.sourceTurnId,
      existing.stressReason,
      1,
      existing.createdAt,
      this._now()
    );
    this._stmtDeleteFtsForNode.run(branchId, id);
    return true;
  }

  getEdges(branchId, { includeTombstoned = false } = {}) {
    const chain = this.getAncestorChain(branchId);
    const seen = new Set();
    const result = [];

    for (const bId of chain) {
      const rows = this._stmtGetEdgesByBranch.all(bId);
      for (const row of rows) {
        const key = `${row.source_id}\0${row.target_id}\0${row.relation}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (row.tombstone && !includeTombstoned) continue;
        result.push(rowToEdge(row));
      }
    }
    return result;
  }

  upsertEdge(branchId, edge) {
    if (!this._stmtGetBranch.get(branchId)) {
      throw new Error(`Unknown branch: ${branchId}`);
    }
    const weight = Math.max(0, Math.min(1, Number(edge.weight ?? 0.5)));
    const tombstone = edge.tombstone ? 1 : 0;
    const lastFiredAt = Number(edge.lastFiredAt ?? this._now());

    this._stmtUpsertEdge.run(
      branchId,
      edge.sourceId,
      edge.targetId,
      edge.relation,
      weight,
      tombstone,
      lastFiredAt
    );

    return {
      branchId,
      sourceId: edge.sourceId,
      targetId: edge.targetId,
      relation: edge.relation,
      weight,
      tombstone: Boolean(tombstone),
      lastFiredAt,
    };
  }

  // ---- GNG Mycelium Overlay ------------------------------------------------
  getGngUnits(branchId, { includeTombstoned = false } = {}) {
    const chain = this.getAncestorChain(branchId);
    const seen = new Set();
    const result = [];

    for (const bId of chain) {
      const rows = this._stmtGetGngUnitsByBranch.all(bId);
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        if (row.tombstone && !includeTombstoned) continue;
        result.push(rowToGngUnit(row));
      }
    }
    return result;
  }

  upsertGngUnit(branchId, unit) {
    if (!this._stmtGetBranch.get(branchId)) {
      throw new Error(`Unknown branch: ${branchId}`);
    }
    const now = this._now();
    const tombstone = unit.tombstone ? 1 : 0;
    this._stmtUpsertGngUnit.run(
      branchId,
      unit.id,
      String(unit.label || unit.id),
      toEmbeddingBuffer(unit.vector) ?? Buffer.alloc(0),
      Number(unit.error ?? 0),
      Number(unit.memberCount ?? 0),
      tombstone,
      Number(unit.createdAt ?? now),
      Number(unit.updatedAt ?? now)
    );
    return {
      branchId,
      id: unit.id,
      label: String(unit.label || unit.id),
      vector: unit.vector instanceof Float32Array ? unit.vector : Float32Array.from(unit.vector || []),
      error: Number(unit.error ?? 0),
      memberCount: Number(unit.memberCount ?? 0),
      tombstone: Boolean(tombstone),
      createdAt: Number(unit.createdAt ?? now),
      updatedAt: Number(unit.updatedAt ?? now),
    };
  }

  getGngEdges(branchId, { includeTombstoned = false } = {}) {
    const chain = this.getAncestorChain(branchId);
    const seen = new Set();
    const result = [];

    for (const bId of chain) {
      const rows = this._stmtGetGngEdgesByBranch.all(bId);
      for (const row of rows) {
        const key = `${row.source_id}\0${row.target_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (row.tombstone && !includeTombstoned) continue;
        result.push(rowToGngEdge(row));
      }
    }
    return result;
  }

  upsertGngEdge(branchId, edge) {
    if (!this._stmtGetBranch.get(branchId)) {
      throw new Error(`Unknown branch: ${branchId}`);
    }
    // Canonical undirected ordering
    const [a, b] = edge.sourceId <= edge.targetId
      ? [edge.sourceId, edge.targetId]
      : [edge.targetId, edge.sourceId];
    const tombstone = edge.tombstone ? 1 : 0;
    const updatedAt = Number(edge.updatedAt ?? this._now());
    this._stmtUpsertGngEdge.run(branchId, a, b, Number(edge.age ?? 0), tombstone, updatedAt);
    return { branchId, sourceId: a, targetId: b, age: Number(edge.age ?? 0), tombstone: Boolean(tombstone), updatedAt };
  }

  // ---- Firing Traces -------------------------------------------------------
  saveTrace(trace) {
    this._stmtInsertTrace.run(
      trace.id,
      trace.branchId,
      trace.query,
      Number(trace.latencyMs || 0),
      JSON.stringify(trace),
      Number(trace.createdAt || this._now())
    );
  }

  getTraces(branchId, limit = 20) {
    const rows = this._stmtGetTraces.all(branchId, Math.max(1, Number(limit) || 20));
    return rows.map((r) => {
      try {
        return JSON.parse(r.payload_json);
      } catch {
        return {
          id: r.id,
          branchId: r.branch_id,
          query: r.query,
          latencyMs: Number(r.latency_ms),
          createdAt: Number(r.created_at),
        };
      }
    });
  }

  // ---- FTS5 Lexical Search (COW-safe) --------------------------------------
  searchLexical(branchId, query, limit = 14) {
    const chain = this.getAncestorChain(branchId);
    const qTokens = Array.from(new Set([
      ...tokenize(query),
      ...extractEntities(query),
      ...extractCodeAnchors(query),
    ]));
    if (qTokens.length === 0) return [];

    // Validate hits against resolved winning branch overlay so shadowed/tombstoned/quarantined rows never leak
    const visibleNodes = this.getNodes(branchId, {
      includeArchived: false,
      includeQuarantined: false,
    });
    const visibleMap = new Map(visibleNodes.map((n) => [n.id, n]));
    if (visibleMap.size === 0) return [];

    const matchExpr = qTokens.map(escapeFtsToken).join(' OR ');
    const placeholders = chain.map(() => '?').join(', ');
    const sql = `
      SELECT branch_id, node_id, bm25(nodes_fts, 0.0, 0.0, 1.5, 1.0, 1.8, 2.2) AS rank
      FROM nodes_fts
      WHERE nodes_fts MATCH ? AND branch_id IN (${placeholders})
      ORDER BY rank ASC
      LIMIT ?
    `;

    let rows = [];
    try {
      rows = this.db.prepare(sql).all(matchExpr, ...chain, Math.max(limit * 4, 48));
    } catch {
      return [];
    }

    const bestByNode = new Map();
    for (const row of rows) {
      const node = visibleMap.get(row.node_id);
      if (!node) continue;
      if (node.branchId !== row.branch_id) continue;
      const score = Math.max(0.001, -Number(row.rank || 0));
      const prev = bestByNode.get(node.id);
      if (!prev || score > prev.score) {
        bestByNode.set(node.id, { id: node.id, score, node });
      }
    }

    return Array.from(bestByNode.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  /**
   * WAL-safe single-file snapshot using SQLite VACUUM INTO.
   * @param {string} destPath
   */
  snapshot(destPath) {
    if (!destPath || typeof destPath !== 'string') {
      throw new Error('destPath must be a non-empty string');
    }
    const resolved = path.resolve(destPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    if (fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
    const sqlitePath = resolved.replaceAll('\\', '/').replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${sqlitePath}'`);
    return resolved;
  }

  close() {
    if (this.db && this.db.isOpen) {
      this.db.close();
    }
  }
}
