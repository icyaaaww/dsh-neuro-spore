/**
 * Growing Neural Gas (GNG) mycelium topology per COW branch.
 * Unsupervised online clustering that grows functional brain lobes without manual tags.
 */

import { euclideanDistanceSq, makeId, normalizeVec } from './types.js';

function lerpNormalize(a, b, rate) {
  const len = Math.min(a.length, b.length);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = a[i] + rate * (b[i] - a[i]);
  }
  return normalizeVec(out);
}

function midpointNormalize(a, b) {
  const len = Math.min(a.length, b.length);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = 0.5 * (a[i] + b[i]);
  }
  return normalizeVec(out);
}

function buildLobeLabel(hints = [], fallbackId = 'core') {
  const uniq = [];
  for (const h of hints) {
    const clean = String(h || '').trim().toLowerCase().replace(/\s+/g, '-').slice(0, 20);
    if (clean && !uniq.includes(clean)) uniq.push(clean);
    if (uniq.length >= 2) break;
  }
  return uniq.length > 0 ? `lobe:${uniq.join('/')}` : `lobe:${fallbackId.slice(-4)}`;
}

export class GngTopology {
  /**
   * @param {import('./store.js').SporeStore} store
   * @param {object} [opts]
   */
  constructor(store, opts = {}) {
    this.store = store;
    this.maxUnits = Number(opts.maxUnits) || 24;
    this.maxAge = Number(opts.maxAge) || 25;
    this.splitInterval = Number(opts.splitInterval) || 6;
    this.epsB = Number(opts.epsB) || 0.22;
    this.epsN = Number(opts.epsN) || 0.06;
    this.alpha = Number(opts.alpha) || 0.5;
    this.beta = Number(opts.beta) || 0.995;
    this._obsCounts = new Map(); // branchId -> count
  }

  /**
   * Observe a new vector on branchId, updating GNG units, edges, aging, and splitting.
   * @param {string} branchId
   * @param {Float32Array} vector
   * @param {string[]} [hintTerms=[]]
   */
  observe(branchId, vector, hintTerms = []) {
    if (!vector || vector.length === 0) {
      return { lobeId: null, runnerUpId: null, distance: 0, unitCount: 0, splitCreated: false };
    }
    const x = normalizeVec(vector);
    const units = this.store.getGngUnits(branchId);
    const edges = this.store.getGngEdges(branchId);
    const now = this.store._now ? this.store._now() : Date.now();

    // Seed initial units when topology is empty (< 2 units)
    if (units.length === 0) {
      const id = makeId('lobe');
      this.store.upsertGngUnit(branchId, {
        id,
        label: buildLobeLabel(hintTerms, id),
        vector: x,
        error: 0,
        memberCount: 1,
        createdAt: now,
        updatedAt: now,
      });
      return { lobeId: id, runnerUpId: null, distance: 0, unitCount: 1, splitCreated: false };
    }

    if (units.length === 1) {
      const existing = units[0];
      const dist = euclideanDistanceSq(x, existing.vector);
      if (dist > 0.35) {
        const id = makeId('lobe');
        this.store.upsertGngUnit(branchId, {
          id,
          label: buildLobeLabel(hintTerms, id),
          vector: x,
          error: dist * 0.5,
          memberCount: 1,
          createdAt: now,
          updatedAt: now,
        });
        this.store.upsertGngEdge(branchId, { sourceId: existing.id, targetId: id, age: 0, updatedAt: now });
        return { lobeId: id, runnerUpId: existing.id, distance: dist, unitCount: 2, splitCreated: true };
      }
      const moved = lerpNormalize(existing.vector, x, this.epsB);
      this.store.upsertGngUnit(branchId, {
        ...existing,
        vector: moved,
        error: existing.error + dist,
        memberCount: existing.memberCount + 1,
        updatedAt: now,
      });
      return { lobeId: existing.id, runnerUpId: null, distance: dist, unitCount: 1, splitCreated: false };
    }

    // 1. Find winner s1 and runner-up s2
    const ranked = units
      .map((u) => ({ unit: u, dist: euclideanDistanceSq(x, u.vector) }))
      .sort((a, b) => a.dist - b.dist);
    const s1 = ranked[0].unit;
    const s2 = ranked[1].unit;
    const d1 = ranked[0].dist;

    // 2. Build adjacency for s1
    const adj = new Map(); // unitId -> edge[]
    for (const u of units) adj.set(u.id, []);
    for (const e of edges) {
      if (adj.has(e.sourceId)) adj.get(e.sourceId).push(e);
      if (adj.has(e.targetId)) adj.get(e.targetId).push(e);
    }

    // 3. Increment age of edges connected to s1 & prune old edges
    const unitMap = new Map(units.map((u) => [u.id, u]));
    const activeEdgePairs = new Set();
    for (const e of edges) {
      activeEdgePairs.add(`${e.sourceId}\0${e.targetId}`);
    }

    const s1NeighborIds = new Set();
    const deadNeighborCandidates = new Set();
    for (const e of adj.get(s1.id) || []) {
      const otherId = e.sourceId === s1.id ? e.targetId : e.sourceId;
      const newAge = e.age + 1;
      if (newAge > this.maxAge) {
        this.store.upsertGngEdge(branchId, { ...e, age: newAge, tombstone: true, updatedAt: now });
        deadNeighborCandidates.add(otherId);
      } else {
        this.store.upsertGngEdge(branchId, { ...e, age: newAge, tombstone: false, updatedAt: now });
        s1NeighborIds.add(otherId);
      }
    }

    // 4. Move winner s1 and its topological neighbors toward x
    s1.error += d1;
    s1.memberCount += 1;
    s1.vector = lerpNormalize(s1.vector, x, this.epsB);
    s1.updatedAt = now;
    this.store.upsertGngUnit(branchId, s1);

    for (const nId of s1NeighborIds) {
      const nu = unitMap.get(nId);
      if (!nu) continue;
      nu.vector = lerpNormalize(nu.vector, x, this.epsN);
      nu.updatedAt = now;
      this.store.upsertGngUnit(branchId, nu);
    }

    // 5. Connect or refresh edge (s1, s2) with age = 0
    this.store.upsertGngEdge(branchId, { sourceId: s1.id, targetId: s2.id, age: 0, tombstone: false, updatedAt: now });

    // 6. Remove isolated units created by edge pruning
    if (deadNeighborCandidates.size > 0) {
      const liveEdges = this.store.getGngEdges(branchId);
      const deg = new Map();
      for (const e of liveEdges) {
        deg.set(e.sourceId, (deg.get(e.sourceId) || 0) + 1);
        deg.set(e.targetId, (deg.get(e.targetId) || 0) + 1);
      }
      for (const candId of deadNeighborCandidates) {
        if ((deg.get(candId) || 0) === 0 && unitMap.has(candId)) {
          const dead = unitMap.get(candId);
          this.store.upsertGngUnit(branchId, { ...dead, tombstone: true, updatedAt: now });
          unitMap.delete(candId);
        }
      }
    }

    // 7. Periodic error-driven splitting to grow new functional lobes
    const obsCount = (this._obsCounts.get(branchId) || 0) + 1;
    this._obsCounts.set(branchId, obsCount);

    let splitCreated = false;
    if (obsCount % this.splitInterval === 0 && unitMap.size < this.maxUnits) {
      const liveUnits = Array.from(unitMap.values());
      const liveEdges = this.store.getGngEdges(branchId);
      let q = liveUnits[0];
      for (const u of liveUnits) {
        if (u.error > q.error) q = u;
      }

      // Highest-error neighbor f of q
      let f = null;
      for (const e of liveEdges) {
        const otherId = e.sourceId === q.id ? e.targetId : (e.targetId === q.id ? e.sourceId : null);
        if (!otherId) continue;
        const cand = unitMap.get(otherId);
        if (cand && (!f || cand.error > f.error)) f = cand;
      }

      if (q && f && q.error > 0.15) {
        const rId = makeId('lobe');
        const rVec = midpointNormalize(q.vector, f.vector);
        q.error *= this.alpha;
        f.error *= this.alpha;
        const rErr = 0.5 * (q.error + f.error);
        this.store.upsertGngUnit(branchId, { ...q, updatedAt: now });
        this.store.upsertGngUnit(branchId, { ...f, updatedAt: now });
        this.store.upsertGngUnit(branchId, {
          id: rId,
          label: buildLobeLabel(hintTerms, rId),
          vector: rVec,
          error: rErr,
          memberCount: 1,
          createdAt: now,
          updatedAt: now,
        });
        this.store.upsertGngEdge(branchId, { sourceId: q.id, targetId: f.id, age: 0, tombstone: true, updatedAt: now });
        this.store.upsertGngEdge(branchId, { sourceId: q.id, targetId: rId, age: 0, tombstone: false, updatedAt: now });
        this.store.upsertGngEdge(branchId, { sourceId: rId, targetId: f.id, age: 0, tombstone: false, updatedAt: now });
        splitCreated = true;
      }
    }

    // 8. Global error decay (keep writes light: decay winner and runner-up)
    const liveCount = this.store.getGngUnits(branchId).length;
    if (obsCount % 4 === 0) {
      for (const u of this.store.getGngUnits(branchId)) {
        if (u.error > 0.001) {
          this.store.upsertGngUnit(branchId, { ...u, error: u.error * this.beta, updatedAt: now });
        }
      }
    }

    return {
      lobeId: s1.id,
      runnerUpId: s2.id,
      distance: d1,
      unitCount: liveCount,
      splitCreated,
    };
  }

  /**
   * Locate closest GNG functional lobes + 1-hop neighbor lobes for a query vector.
   * @param {string} branchId
   * @param {Float32Array} vector
   * @param {number} [topK=2]
   */
  locateLobes(branchId, vector, topK = 2) {
    if (!vector || vector.length === 0) return [];
    const units = this.store.getGngUnits(branchId);
    if (units.length === 0) return [];
    const q = normalizeVec(vector);
    const edges = this.store.getGngEdges(branchId);

    const scored = units
      .map((u) => {
        const distSq = euclideanDistanceSq(q, u.vector);
        const score = Math.max(0, 1 - distSq * 0.5);
        return { unit: u, score };
      })
      .sort((a, b) => b.score - a.score);

    const result = new Map();
    for (const item of scored.slice(0, topK)) {
      result.set(item.unit.id, { id: item.unit.id, label: item.unit.label, score: item.score, hop: 0 });
    }

    // Include 1-hop topological neighbor lobes with damped score
    for (const e of edges) {
      const aHit = result.get(e.sourceId);
      const bHit = result.get(e.targetId);
      if (aHit && !bHit) {
        const nu = units.find((u) => u.id === e.targetId);
        if (nu) result.set(nu.id, { id: nu.id, label: nu.label, score: aHit.score * 0.55, hop: 1 });
      } else if (bHit && !aHit) {
        const nu = units.find((u) => u.id === e.sourceId);
        if (nu) result.set(nu.id, { id: nu.id, label: nu.label, score: bHit.score * 0.55, hop: 1 });
      }
    }

    return Array.from(result.values()).sort((a, b) => b.score - a.score);
  }

  /**
   * Recompute concise human-readable lobe labels from current member nodes.
   * @param {string} branchId
   * @param {Array<object>} nodes
   */
  relabelLobes(branchId, nodes) {
    const units = this.store.getGngUnits(branchId);
    if (units.length === 0) return;

    const termCountsByLobe = new Map();
    const memberCounts = new Map();

    for (const n of nodes) {
      if (!n.lobeId || n.status === 'archived' || n.status === 'quarantined') continue;
      memberCounts.set(n.lobeId, (memberCounts.get(n.lobeId) || 0) + 1);
      let freq = termCountsByLobe.get(n.lobeId);
      if (!freq) {
        freq = new Map();
        termCountsByLobe.set(n.lobeId, freq);
      }
      for (const e of n.entities || []) freq.set(e, (freq.get(e) || 0) + 2);
      for (const a of n.anchors || []) {
        const short = a.split('/').pop() || a;
        freq.set(short, (freq.get(short) || 0) + 2);
      }
    }

    const now = this.store._now ? this.store._now() : Date.now();
    for (const u of units) {
      const freq = termCountsByLobe.get(u.id);
      const count = memberCounts.get(u.id) || 0;
      if (!freq || freq.size === 0) continue;
      const top = Array.from(freq.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 2)
        .map(([k]) => k);
      const newLabel = buildLobeLabel(top, u.id);
      if (newLabel !== u.label || count !== u.memberCount) {
        this.store.upsertGngUnit(branchId, { ...u, label: newLabel, memberCount: count, updatedAt: now });
      }
    }
  }
}
