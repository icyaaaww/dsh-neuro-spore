/**
 * NeuroSporeEngine — Framework-agnostic orchestrator for single-file `.neuro.spore` living memory.
 * Combines SporeStore (SQLite COW + FTS5), GngTopology (mycelium lobes), Hebbian co-activation,
 * 2-hop damped spreading activation, Self-Heal wave, code-anchor invalidation, REM sleep,
 * Lobotomy excision, and live event streaming for Darkroom Scope.
 */

import { SporeStore } from './store.js';
import { GngTopology } from './gng.js';
import { createEmbedder } from './embedder.js';
import {
  applyOutcomeFeedback,
  spreadingRecall,
  tickDecay,
  wireCoActivation,
} from './metabolism.js';
import {
  detectConflicts,
  exciseNode,
  invalidateCodeAnchor,
  propagateSelfHealWave,
} from './healer.js';
import { runRemSleep } from './sleep.js';
import {
  DEFAULT_HALF_LIFE,
  extractCodeAnchors,
  extractEntities,
  makeId,
  tokenize,
} from './types.js';

const MAX_MEM_TRACES = 60;

export class NeuroSporeEngine {
  /**
   * @param {object} [opts]
   */
  constructor(opts = {}) {
    this.dbPath = opts.dbPath || ':memory:';
    this._now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    this.store = new SporeStore(this.dbPath, this._now);
    this.embedder = createEmbedder(opts.embedder ?? null);
    this.gng = new GngTopology(this.store, opts.gng ?? {});
    this.conflictJudge = typeof opts.conflictJudge === 'function' ? opts.conflictJudge : null;
    this.distiller = typeof opts.distiller === 'function' ? opts.distiller : null;
    this._listeners = new Set();
    this._traceRing = []; // in-memory fast ring buffer for live Scope UI
  }

  on(listener) {
    if (typeof listener !== 'function') return () => {};
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit(type, payload) {
    const evt = { type, timestamp: this._now(), payload };
    for (const fn of this._listeners) {
      try {
        fn(evt);
      } catch {
        // never let a subscriber crash the core engine
      }
    }
  }

  /**
   * Absorb a new memory node, update GNG mycelium lobe topology, wire derived/anchor/co-activation edges,
   * and trigger the 2-hop Self-Heal wave if conflicts are detected.
   */
  async absorb({
    branchId = 'main',
    id = undefined,
    kind = 'episodic',
    content,
    derivedFrom = [],
    coActivatedWith = [],
    anchors = [],
    entities = [],
    confidence = 0.85,
    energy = undefined,
    sourceTurnId = null,
    detectConflict = true,
  } = {}) {
    const cleanContent = String(content ?? '').trim();
    if (!cleanContent) throw new Error('content must be a non-empty string');

    const now = this._now();
    const nodeId = id || makeId(kind === 'axiom' ? 'axm' : (kind === 'semantic' ? 'sem' : 'epi'));
    const terms = tokenize(cleanContent);
    const mergedEntities = Array.from(new Set([...extractEntities(cleanContent), ...(entities || [])])).slice(0, 24);
    const mergedAnchors = Array.from(new Set([
      ...extractCodeAnchors(cleanContent),
      ...(anchors || []).map((a) => String(a).trim().replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase()).filter(Boolean),
    ])).slice(0, 16);

    const embedding = await this.embedder.embed(cleanContent);
    const gngRes = this.gng.observe(branchId, embedding, [...mergedEntities, ...mergedAnchors.map((a) => a.split('/').pop())]);

    const node = this.store.upsertNode(branchId, {
      id: nodeId,
      kind,
      content: cleanContent,
      terms,
      entities: mergedEntities,
      anchors: mergedAnchors,
      lobeId: gngRes.lobeId,
      embedding,
      energy: energy ?? (kind === 'axiom' ? 1.0 : (kind === 'semantic' ? 0.92 : 0.85)),
      halfLifeHours: DEFAULT_HALF_LIFE[kind] ?? 24,
      confidence: Math.max(0.05, Math.min(0.99, Number(confidence) || 0.85)),
      status: 'healthy',
      sourceTurnId,
      createdAt: now,
      lastActivatedAt: now,
    });

    // Wire explicit derived_from provenance edges
    for (const parentId of derivedFrom || []) {
      if (!parentId || parentId === node.id) continue;
      if (this.store.getNode(branchId, parentId)) {
        this.store.upsertEdge(branchId, {
          sourceId: node.id,
          targetId: parentId,
          relation: 'derived_from',
          weight: 0.9,
          lastFiredAt: now,
        });
      }
    }

    // Wire deterministic shared code-anchor edges (0 Token)
    if (mergedAnchors.length > 0) {
      const anchorSet = new Set(mergedAnchors);
      const peers = this.store.getNodes(branchId, { includeArchived: false, includeQuarantined: false });
      for (const peer of peers) {
        if (peer.id === node.id) continue;
        if ((peer.anchors || []).some((a) => anchorSet.has(a))) {
          this.store.upsertEdge(branchId, {
            sourceId: node.id,
            targetId: peer.id,
            relation: 'anchor_shared',
            weight: 0.72,
            lastFiredAt: now,
          });
        }
      }
    }

    // Wire Hebbian co-activation synapses
    if (Array.isArray(coActivatedWith) && coActivatedWith.length > 0) {
      wireCoActivation(this.store, branchId, [node.id, ...coActivatedWith], now);
    }

    // Conflict detection & 2-hop Self-Heal wave
    let healAlert = null;
    if (detectConflict) {
      const conflicts = await detectConflicts(this.store, branchId, node, this.conflictJudge);
      if (conflicts.length > 0) {
        healAlert = propagateSelfHealWave(this.store, branchId, node, conflicts, now);
        this._emit('heal', { branchId, ...healAlert });
      }
    }

    // Periodically refresh readable lobe labels
    if (gngRes.splitCreated || mergedEntities.length > 0) {
      const activeNodes = this.store.getNodes(branchId, { includeArchived: false, includeQuarantined: false });
      this.gng.relabelLobes(branchId, activeNodes);
    }

    this._emit('absorb', { branchId, node, gng: gngRes, healAlert });
    return { node, gng: gngRes, healAlert };
  }

  /** Alias for compatibility. */
  async ingest(params) {
    return this.absorb(params);
  }

  /**
   * Synchronous/fast 2-hop spreading activation recall (< 25ms).
   * Set `persistTrace: false` on hot paths (like DSH `agent/pre-step`) to do ZERO SQLite writes.
   */
  recall({
    branchId = 'main',
    query = '',
    tokenBudget = 750,
    topK = 5,
    persistTrace = true,
  } = {}) {
    const result = spreadingRecall(this.store, this.gng, this.embedder, {
      branchId,
      query,
      tokenBudget,
      topK,
      now: this._now(),
    });

    this._traceRing.unshift(result.trace);
    if (this._traceRing.length > MAX_MEM_TRACES) {
      this._traceRing.length = MAX_MEM_TRACES;
    }

    if (persistTrace && result.trace.seeds.length > 0) {
      try {
        this.store.saveTrace(result.trace);
      } catch {
        // non-fatal
      }
    }

    this._emit('firing', result.trace);
    return result;
  }

  /**
   * Manually or agent-driven heal of an outdated node: quarantines old node,
   * writes replacement correction, and broadcasts 2-hop stressed warning wave.
   */
  async heal({
    branchId = 'main',
    nodeId,
    correction,
    kind = undefined,
  } = {}) {
    const oldNode = this.store.getNode(branchId, nodeId);
    if (!oldNode) {
      throw new Error(`Node not found on branch '${branchId}': ${nodeId}`);
    }
    const cleanCorrection = String(correction ?? '').trim();
    if (!cleanCorrection) throw new Error('correction must be a non-empty string');

    const now = this._now();
    const { node: newNode } = await this.absorb({
      branchId,
      kind: kind || oldNode.kind,
      content: cleanCorrection,
      anchors: oldNode.anchors,
      entities: oldNode.entities,
      confidence: Math.max(0.9, oldNode.confidence),
      detectConflict: false,
    });

    const healAlert = propagateSelfHealWave(this.store, branchId, newNode, [oldNode], now);
    this._emit('heal', { branchId, ...healAlert, replacement: newNode });
    return { newNode, healAlert };
  }

  /**
   * Surgical Lobotomy: excise a node on current branch and mark downstream dependents yellow (stressed).
   */
  exciseNode(branchId = 'main', nodeId) {
    const res = exciseNode(this.store, branchId, nodeId, this._now());
    if (res.excised) {
      this._emit('lobotomy', { branchId, ...res });
    }
    return res;
  }

  /**
   * Deterministic code-anchor invalidation (0 Token).
   */
  invalidateAnchor(branchId = 'main', anchor, reason) {
    const res = invalidateCodeAnchor(this.store, branchId, anchor, reason, this._now());
    this._emit('anchor_invalidated', { branchId, ...res });
    return res;
  }

  /**
   * Wire Hebbian co-activation among nodes appearing in the same session/turn.
   */
  wireCoActivation(branchId = 'main', nodeIds = [], strength = 0.28) {
    return wireCoActivation(this.store, branchId, nodeIds, this._now(), strength);
  }

  feedback({ branchId = 'main', nodeIds = [], outcome = 'neutral' } = {}) {
    return applyOutcomeFeedback(this.store, branchId, nodeIds, outcome, this._now());
  }

  tickDecay(branchId = 'main', opts = {}) {
    return tickDecay(this.store, branchId, this._now(), opts);
  }

  async sleep(branchId = 'main', opts = {}) {
    const res = await runRemSleep(this.store, this.gng, this.embedder, branchId, {
      now: this._now(),
      distiller: this.distiller,
      ...opts,
    });
    this._emit('sleep', res);
    return res;
  }

  forkBranch(parentBranchId = 'main', newBranchId, label = '') {
    const branch = this.store.forkBranch(parentBranchId, newBranchId, label, this._now());
    this._emit('fork', { parentBranchId, branch });
    return { branch };
  }

  discardBranch(branchId) {
    const res = this.store.discardBranch(branchId);
    this._emit('discard', { branchId, ...res });
    return res;
  }

  snapshot(destPath) {
    return this.store.snapshot(destPath);
  }

  status(branchId = 'main') {
    const all = this.store.getNodes(branchId, { includeArchived: true, includeQuarantined: true });
    const active = all.filter((n) => n.status === 'healthy' || n.status === 'stressed');
    const healthy = all.filter((n) => n.status === 'healthy').length;
    const stressed = all.filter((n) => n.status === 'stressed').length;
    const quarantined = all.filter((n) => n.status === 'quarantined').length;
    const archived = all.filter((n) => n.status === 'archived').length;
    const avgEnergy = active.length > 0
      ? active.reduce((s, n) => s + n.energy, 0) / active.length
      : 0;
    const edges = this.store.getEdges(branchId);
    const lobes = this.store.getGngUnits(branchId);
    const branches = this.store.listBranches();

    return {
      branchId,
      dbPath: this.dbPath,
      embedderMode: this.embedder.mode,
      total: all.length,
      active: active.length,
      healthy,
      stressed,
      quarantined,
      archived,
      avgEnergy,
      edgeCount: edges.length,
      lobeCount: lobes.length,
      branches,
    };
  }

  getGraph(branchId = 'main') {
    const nodes = this.store.getNodes(branchId, { includeArchived: false, includeQuarantined: true })
      .map((n) => ({
        id: n.id,
        branchId: n.branchId,
        kind: n.kind,
        content: n.content,
        entities: n.entities,
        anchors: n.anchors,
        lobeId: n.lobeId,
        energy: n.energy,
        confidence: n.confidence,
        status: n.status,
        stressReason: n.stressReason,
        accessCount: n.accessCount,
        createdAt: n.createdAt,
        lastActivatedAt: n.lastActivatedAt,
      }));
    const nodeIds = new Set(nodes.map((n) => n.id));
    const edges = this.store.getEdges(branchId)
      .filter((e) => nodeIds.has(e.sourceId) && nodeIds.has(e.targetId));
    const gngUnits = this.store.getGngUnits(branchId).map((u) => ({
      id: u.id,
      label: u.label,
      error: u.error,
      memberCount: u.memberCount,
    }));
    const gngEdges = this.store.getGngEdges(branchId);
    return {
      branchId,
      status: this.status(branchId),
      nodes,
      edges,
      gngUnits,
      gngEdges,
      recentTraces: this.getTraces(branchId, 16),
    };
  }

  getTraces(branchId = 'main', limit = 16) {
    const fromMem = this._traceRing.filter((t) => !branchId || t.branchId === branchId);
    if (fromMem.length >= limit) return fromMem.slice(0, limit);
    const seen = new Set(fromMem.map((t) => t.id));
    const fromDb = this.store.getTraces(branchId, limit);
    for (const t of fromDb) {
      if (!seen.has(t.id)) fromMem.push(t);
      if (fromMem.length >= limit) break;
    }
    return fromMem.slice(0, limit);
  }

  close() {
    this._listeners.clear();
    this.store.close();
  }
}
