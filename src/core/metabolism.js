/**
 * Metabolic dynamics: ATP exponential decay, Hebbian co-activation wiring,
 * 2-hop damped spreading activation with firing traces, and strict token budget packing.
 */

import { cosineSimilarity, estimateTokens, extractCodeAnchors, extractEntities, makeId } from './types.js';

const ARCHIVE_ENERGY_THRESHOLD = 0.12;
const HOP1_DECAY = 0.64;
const HOP2_DECAY = 0.36;
const STRESSED_SCORE_PENALTY = 0.72;

const RELATION_GAIN = Object.freeze({
  derived_from: 1.0,
  co_activated: 0.95,
  anchor_shared: 0.85,
  supersedes: 0.5,
  gng_member: 0.45,
  contradicts: 0.0,
});

/**
 * Exponential ATP decay across active nodes on branchId (axioms never decay).
 * Also gently cools stale `co_activated` edges.
 */
export function tickDecay(store, branchId, now = Date.now(), opts = {}) {
  const archiveThreshold = Number(opts.archiveThreshold ?? ARCHIVE_ENERGY_THRESHOLD);
  const nodes = store.getNodes(branchId, { includeArchived: false, includeQuarantined: false });
  const archivedIds = [];
  let updated = 0;

  for (const node of nodes) {
    if (node.kind === 'axiom' || !Number.isFinite(node.halfLifeHours)) continue;
    const elapsedHours = Math.max(0, (now - node.lastActivatedAt) / 3_600_000);
    if (elapsedHours <= 0.0001) continue;

    const factor = Math.pow(0.5, elapsedHours / node.halfLifeHours);
    const nextEnergy = Math.max(0, Math.min(1, node.energy * factor));
    const shouldArchive = nextEnergy < archiveThreshold;
    const nextStatus = shouldArchive ? 'archived' : node.status;

    if (Math.abs(nextEnergy - node.energy) > 1e-4 || shouldArchive) {
      store.upsertNode(branchId, {
        ...node,
        energy: nextEnergy,
        status: nextStatus,
      });
      updated++;
      if (shouldArchive) archivedIds.push(node.id);
    }
  }

  // Gently decay weak old co_activated edges (> 7 days)
  const edges = store.getEdges(branchId);
  for (const edge of edges) {
    if (edge.relation !== 'co_activated') continue;
    const elapsedDays = Math.max(0, (now - edge.lastFiredAt) / 86_400_000);
    if (elapsedDays < 1) continue;
    const nextWeight = edge.weight * Math.pow(0.5, elapsedDays / 14);
    if (nextWeight < 0.08) {
      store.upsertEdge(branchId, { ...edge, weight: 0, tombstone: true, lastFiredAt: now });
    } else if (Math.abs(nextWeight - edge.weight) > 0.02) {
      store.upsertEdge(branchId, { ...edge, weight: nextWeight });
    }
  }

  return { updated, archivedIds };
}

/**
 * Hebbian co-activation ("neurons that fire together, wire together").
 * Creates or strengthens bidirectional `co_activated` synapses among nodes sharing a turn/session.
 */
export function wireCoActivation(store, branchId, nodeIds, now = Date.now(), strength = 0.28) {
  const uniq = Array.from(new Set((nodeIds || []).filter(Boolean)));
  if (uniq.length < 2) return 0;

  const existingMap = new Map();
  for (const e of store.getEdges(branchId)) {
    if (e.relation === 'co_activated') {
      existingMap.set(`${e.sourceId}\0${e.targetId}`, e);
    }
  }

  let wired = 0;
  for (let i = 0; i < uniq.length; i++) {
    for (let j = i + 1; j < uniq.length; j++) {
      const a = uniq[i];
      const b = uniq[j];
      for (const [src, dst] of [[a, b], [b, a]]) {
        const key = `${src}\0${dst}`;
        const prev = existingMap.get(key);
        const oldW = prev ? prev.weight : 0.15;
        const newW = Math.min(1, oldW + strength * (1 - oldW));
        store.upsertEdge(branchId, {
          sourceId: src,
          targetId: dst,
          relation: 'co_activated',
          weight: newW,
          tombstone: false,
          lastFiredAt: now,
        });
        wired++;
      }
    }
  }
  return wired;
}

/**
 * Format compact 3-band recall prompt strictly within tokenBudget (sweet spot: 600–800 tokens).
 */
export function packThreeBandContext(ranked, tokenBudget = 750) {
  const budget = Math.max(120, Number(tokenBudget) || 750);
  const bands = { semantic: [], episodic: [], stressed: [] };
  const header = '## Neuro-Spore Active Memory';
  let used = estimateTokens(header);

  const sectionHeaders = {
    semantic: '### Axioms & Principles',
    episodic: '### Relevant Experience',
    stressed: '### Stressed [已存疑·待核实源码]',
  };

  for (const item of ranked) {
    const n = item.node;
    const bandKey = n.status === 'stressed'
      ? 'stressed'
      : (n.kind === 'axiom' || n.kind === 'semantic' ? 'semantic' : 'episodic');

    const confPct = Math.round(Math.max(0, Math.min(1, n.confidence)) * 100);
    const hopTag = item.hop > 0 ? ` hop:${item.hop}` : '';
    const line = bandKey === 'stressed'
      ? `- [已存疑·待核实源码 | ${n.id}${hopTag}] ${n.content}${n.stressReason ? ` (${n.stressReason})` : ''}`
      : `- [${n.kind} ${confPct}% | ${n.id}${hopTag}] ${n.content}`;

    const sectionCost = bands[bandKey].length === 0 ? estimateTokens(sectionHeaders[bandKey]) + 1 : 0;
    const lineCost = estimateTokens(line) + 1;
    if (used + sectionCost + lineCost > budget && (bands.semantic.length + bands.episodic.length + bands.stressed.length) > 0) {
      continue;
    }
    used += sectionCost + lineCost;
    bands[bandKey].push(n);
  }

  const sections = [];
  if (bands.semantic.length > 0) {
    const lines = bands.semantic.map((n) => {
      const confPct = Math.round(Math.max(0, Math.min(1, n.confidence)) * 100);
      return `- [${n.kind} ${confPct}% | ${n.id}] ${n.content}`;
    });
    sections.push(`${sectionHeaders.semantic}\n${lines.join('\n')}`);
  }
  if (bands.episodic.length > 0) {
    const lines = bands.episodic.map((n) => {
      const confPct = Math.round(Math.max(0, Math.min(1, n.confidence)) * 100);
      return `- [${n.kind} ${confPct}% | ${n.id}] ${n.content}`;
    });
    sections.push(`${sectionHeaders.episodic}\n${lines.join('\n')}`);
  }
  if (bands.stressed.length > 0) {
    const lines = bands.stressed.map((n) => (
      `- [已存疑·待核实源码 | ${n.id}] ${n.content}${n.stressReason ? ` (${n.stressReason})` : ''}`
    ));
    sections.push(`${sectionHeaders.stressed}\n${lines.join('\n')}`);
  }

  const promptText = sections.length > 0 ? `${header}\n\n${sections.join('\n\n')}` : '';
  return {
    bands,
    promptText,
    tokensUsed: promptText ? estimateTokens(promptText) : 0,
  };
}

/**
 * GNG lobe lookup + 2-hop damped spreading activation recall.
 * Strictly read-only on memory tables so hot-path latency stays well under 25ms.
 */
export function spreadingRecall(store, gng, embedder, {
  branchId = 'main',
  query = '',
  tokenBudget = 750,
  topK = 5,
  now = Date.now(),
} = {}) {
  const t0 = performance.now();
  const cleanQuery = String(query ?? '').trim();
  const visibleNodes = store.getNodes(branchId, { includeArchived: false, includeQuarantined: false });
  const nodeMap = new Map(visibleNodes.map((n) => [n.id, n]));

  if (!cleanQuery || visibleNodes.length === 0) {
    const latencyMs = Number((performance.now() - t0).toFixed(3));
    const trace = {
      id: makeId('tr'),
      branchId,
      query: cleanQuery,
      latencyMs,
      seeds: [],
      hops: [],
      activeLobes: [],
      recalledIds: [],
      createdAt: now,
    };
    return {
      branchId,
      query: cleanQuery,
      activated: [],
      bands: { semantic: [], episodic: [], stressed: [] },
      promptText: '',
      tokensUsed: 0,
      latencyMs,
      trace,
    };
  }

  const qVec = embedder.embedSync(cleanQuery);
  const qEntities = new Set(extractEntities(cleanQuery));
  const qAnchors = new Set(extractCodeAnchors(cleanQuery));

  // 1. Macro GNG functional lobe lookup
  const activeLobes = gng ? gng.locateLobes(branchId, qVec, 2) : [];
  const lobeScoreMap = new Map(activeLobes.map((l) => [l.id, l.score]));

  // 2. Hybrid lexical (FTS5 BM25) + vector cosine + anchor + GNG lobe seed scoring
  const lexicalHits = store.searchLexical(branchId, cleanQuery, Math.max(topK * 4, 16));
  const maxLex = lexicalHits.reduce((m, h) => Math.max(m, h.score), 0.001);
  const lexMap = new Map(lexicalHits.map((h) => [h.id, h.score / maxLex]));

  const seedScores = new Map();
  for (const node of visibleNodes) {
    const lex = lexMap.get(node.id) || 0;
    const vecSim = node.embedding ? Math.max(0, cosineSimilarity(qVec, node.embedding)) : 0;

    let entityBoost = 0;
    for (const e of node.entities || []) {
      if (qEntities.has(e)) entityBoost = Math.min(0.45, entityBoost + 0.25);
    }
    let anchorBoost = 0;
    for (const a of node.anchors || []) {
      if (qAnchors.has(a)) anchorBoost = Math.min(0.6, anchorBoost + 0.35);
    }
    const lobeBoost = node.lobeId && lobeScoreMap.has(node.lobeId)
      ? lobeScoreMap.get(node.lobeId) * 0.14
      : 0;

    // Require meaningful signal from lexical, strong vector, entity, or anchor overlap
    const raw = lex * 0.55 + (vecSim > 0.28 ? vecSim * 0.42 : vecSim * 0.15) + entityBoost + anchorBoost + lobeBoost;
    if (raw > 0.16) {
      const energyFactor = 0.55 + 0.45 * Math.max(0, Math.min(1, node.energy));
      seedScores.set(node.id, raw * energyFactor);
    }
  }

  const seeds = Array.from(seedScores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, topK)
    .map(([id, score]) => ({ id, score: Number(score.toFixed(4)) }));

  // 3. Build undirected/directed adjacency from visible edges
  const edges = store.getEdges(branchId);
  const adj = new Map();
  const pushAdj = (from, to, relation, weight) => {
    if (!nodeMap.has(from) || !nodeMap.has(to)) return;
    if (RELATION_GAIN[relation] <= 0) return;
    let list = adj.get(from);
    if (!list) {
      list = [];
      adj.set(from, list);
    }
    list.push({ to, relation, weight });
  };
  for (const e of edges) {
    pushAdj(e.sourceId, e.targetId, e.relation, e.weight);
    // Reverse propagation allows pulling upstream premises or co-activated peers
    if (e.relation === 'derived_from' || e.relation === 'co_activated' || e.relation === 'anchor_shared') {
      pushAdj(e.targetId, e.sourceId, e.relation, e.weight * 0.9);
    }
  }

  // 4. 2-hop damped spreading activation
  const totalScore = new Map();
  const bestHop = new Map();
  const hopTrace = [];

  for (const s of seeds) {
    totalScore.set(s.id, s.score);
    bestHop.set(s.id, 0);
  }

  // Hop 1
  const frontier1 = new Map();
  for (const s of seeds) {
    for (const link of adj.get(s.id) || []) {
      const gain = RELATION_GAIN[link.relation] ?? 0.5;
      const delta = s.score * HOP1_DECAY * link.weight * gain;
      if (delta < 0.04) continue;
      const prev = totalScore.get(link.to) || 0;
      totalScore.set(link.to, prev + delta);
      if (!bestHop.has(link.to)) bestHop.set(link.to, 1);
      frontier1.set(link.to, Math.max(frontier1.get(link.to) || 0, delta));
      hopTrace.push({
        hop: 1,
        from: s.id,
        to: link.to,
        relation: link.relation,
        weight: Number(link.weight.toFixed(3)),
        delta: Number(delta.toFixed(4)),
      });
    }
  }

  // Hop 2
  const seedSet = new Set(seeds.map((s) => s.id));
  for (const [midId, midStrength] of frontier1.entries()) {
    for (const link of adj.get(midId) || []) {
      if (seedSet.has(link.to)) continue;
      const gain = RELATION_GAIN[link.relation] ?? 0.5;
      const delta = midStrength * HOP2_DECAY * link.weight * gain;
      if (delta < 0.03) continue;
      const prev = totalScore.get(link.to) || 0;
      totalScore.set(link.to, prev + delta);
      if (!bestHop.has(link.to)) bestHop.set(link.to, 2);
      hopTrace.push({
        hop: 2,
        from: midId,
        to: link.to,
        relation: link.relation,
        weight: Number(link.weight.toFixed(3)),
        delta: Number(delta.toFixed(4)),
      });
    }
  }

  // 5. Final ranking with gentle penalty on stressed nodes (kept visible with warning!)
  const ranked = Array.from(totalScore.entries())
    .map(([id, rawScore]) => {
      const node = nodeMap.get(id);
      const statusFactor = node.status === 'stressed' ? STRESSED_SCORE_PENALTY : 1.0;
      const kindBonus = node.kind === 'axiom' ? 1.12 : (node.kind === 'semantic' ? 1.05 : 1.0);
      return {
        id,
        score: Number((rawScore * statusFactor * kindBonus).toFixed(4)),
        hop: bestHop.get(id) ?? 0,
        node,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(topK * 3, 14));

  const packed = packThreeBandContext(ranked, tokenBudget);
  const latencyMs = Number((performance.now() - t0).toFixed(3));
  const recalledIds = [
    ...packed.bands.semantic.map((n) => n.id),
    ...packed.bands.episodic.map((n) => n.id),
    ...packed.bands.stressed.map((n) => n.id),
  ];

  const trace = {
    id: makeId('tr'),
    branchId,
    query: cleanQuery,
    latencyMs,
    seeds,
    hops: hopTrace.sort((a, b) => b.delta - a.delta).slice(0, 32),
    activeLobes: activeLobes.map((l) => ({ id: l.id, label: l.label, score: Number(l.score.toFixed(3)) })),
    recalledIds,
    createdAt: now,
  };

  return {
    branchId,
    query: cleanQuery,
    activated: ranked,
    bands: packed.bands,
    promptText: packed.promptText,
    tokensUsed: packed.tokensUsed,
    latencyMs,
    trace,
  };
}

/**
 * Outcome-driven ATP feedback on previously recalled nodes (no self-reinforcing echo chamber!).
 */
export function applyOutcomeFeedback(store, branchId, nodeIds, outcome, now = Date.now()) {
  const uniq = Array.from(new Set((nodeIds || []).filter(Boolean)));
  const updated = [];
  for (const id of uniq) {
    const node = store.getNode(branchId, id);
    if (!node || node.status === 'archived' || node.status === 'quarantined') continue;
    let nextEnergy = node.energy;
    let nextConf = node.confidence;
    if (outcome === 'positive') {
      nextEnergy = Math.min(1, node.energy + 0.14);
      nextConf = Math.min(0.99, node.confidence + 0.03);
    } else if (outcome === 'negative') {
      if (node.kind !== 'axiom') nextEnergy = Math.max(0.05, node.energy * 0.72);
      nextConf = Math.max(0.15, node.confidence - 0.1);
    } else {
      continue;
    }
    const saved = store.upsertNode(branchId, {
      ...node,
      energy: nextEnergy,
      confidence: nextConf,
      accessCount: node.accessCount + 1,
      lastActivatedAt: now,
    });
    updated.push(saved.id);
  }
  return updated;
}
