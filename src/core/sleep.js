/**
 * Background REM sleep distillation: groups active episodic fragments by GNG lobe
 * (fallback: entity overlap), distills each cluster into 1 dense semantic principle,
 * wires `derived_from` provenance edges, and cools raw episodic logs.
 */

import { extractCodeAnchors, extractEntities, makeId, tokenize } from './types.js';
import { tickDecay } from './metabolism.js';

function defaultExtractiveDistill(cluster, lobeLabel) {
  const cleanLabel = String(lobeLabel || 'project').replace(/^lobe:/, '');
  const sorted = [...cluster].sort((a, b) => (b.confidence * b.energy) - (a.confidence * a.energy));
  const snippets = [];
  const seen = new Set();

  for (const n of sorted) {
    const compact = String(n.content || '').replace(/\s+/g, ' ').trim().slice(0, 72);
    const key = compact.toLowerCase();
    if (!compact || seen.has(key)) continue;
    seen.add(key);
    snippets.push(compact);
    if (snippets.length >= 3) break;
  }

  return `[${cleanLabel}] 核心经验 (${cluster.length}条蒸馏): ${snippets.join('；')}`;
}

function buildClusters(episodics, minClusterSize) {
  // Primary: group by GNG lobeId
  const byLobe = new Map();
  const orphans = [];

  for (const n of episodics) {
    if (n.lobeId) {
      let arr = byLobe.get(n.lobeId);
      if (!arr) {
        arr = [];
        byLobe.set(n.lobeId, arr);
      }
      arr.push(n);
    } else {
      orphans.push(n);
    }
  }

  const clusters = [];
  for (const [lobeId, items] of byLobe.entries()) {
    if (items.length >= minClusterSize) {
      clusters.push({ lobeId, items });
    } else {
      orphans.push(...items);
    }
  }

  // Fallback: cluster remaining orphans by shared entity
  const visited = new Set();
  for (let i = 0; i < orphans.length; i++) {
    if (visited.has(orphans[i].id)) continue;
    const base = orphans[i];
    const baseEnts = new Set(base.entities || []);
    const group = [base];
    visited.add(base.id);
    for (let j = i + 1; j < orphans.length; j++) {
      if (visited.has(orphans[j].id)) continue;
      const cand = orphans[j];
      const shares = (cand.entities || []).some((e) => baseEnts.has(e));
      if (shares) {
        group.push(cand);
        visited.add(cand.id);
      }
    }
    if (group.length >= minClusterSize) {
      clusters.push({ lobeId: null, items: group });
    }
  }

  return clusters;
}

/**
 * Execute one REM sleep cycle on branchId.
 */
export async function runRemSleep(store, gng, embedder, branchId, opts = {}) {
  const now = opts.now ?? Date.now();
  const minClusterSize = Number(opts.minClusterSize) || 2;
  const distiller = typeof opts.distiller === 'function' ? opts.distiller : null;

  // 1. Apply ATP decay first
  const decayResult = tickDecay(store, branchId, now);

  // 2. Collect healthy episodic fragments
  const allNodes = store.getNodes(branchId, { includeArchived: false, includeQuarantined: false });
  const episodics = allNodes.filter((n) => n.kind === 'episodic' && n.status === 'healthy');
  const lobeMap = new Map((store.getGngUnits(branchId) || []).map((u) => [u.id, u.label]));

  const clusters = buildClusters(episodics, minClusterSize);
  const semanticNodes = [];
  const cooledIds = [];

  for (const cluster of clusters) {
    const lobeLabel = cluster.lobeId ? (lobeMap.get(cluster.lobeId) || cluster.lobeId) : 'general';
    let distilledText = '';
    if (distiller) {
      try {
        distilledText = String(await distiller(cluster.items, lobeLabel) || '').trim();
      } catch {
        distilledText = '';
      }
    }
    if (!distilledText) {
      distilledText = defaultExtractiveDistill(cluster.items, lobeLabel);
    }

    const emb = await embedder.embed(distilledText);
    const mergedEntities = Array.from(new Set([
      ...extractEntities(distilledText),
      ...cluster.items.flatMap((n) => n.entities || []),
    ])).slice(0, 20);
    const mergedAnchors = Array.from(new Set([
      ...extractCodeAnchors(distilledText),
      ...cluster.items.flatMap((n) => n.anchors || []),
    ])).slice(0, 14);

    const semId = makeId('sem');
    const avgConf = cluster.items.reduce((s, n) => s + n.confidence, 0) / cluster.items.length;
    const saved = store.upsertNode(branchId, {
      id: semId,
      kind: 'semantic',
      content: distilledText,
      terms: tokenize(distilledText),
      entities: mergedEntities,
      anchors: mergedAnchors,
      lobeId: cluster.lobeId,
      embedding: emb,
      energy: 0.92,
      confidence: Math.min(0.95, avgConf + 0.05),
      status: 'healthy',
      createdAt: now,
      lastActivatedAt: now,
    });
    semanticNodes.push(saved);

    // Link distilled semantic principle derived_from each source episode and cool raw logs
    for (const ep of cluster.items) {
      store.upsertEdge(branchId, {
        sourceId: semId,
        targetId: ep.id,
        relation: 'derived_from',
        weight: 0.85,
        lastFiredAt: now,
      });
      const cooledEnergy = ep.energy * 0.28;
      store.upsertNode(branchId, {
        ...ep,
        energy: cooledEnergy,
        status: cooledEnergy < 0.14 ? 'archived' : ep.status,
        halfLifeHours: Math.min(ep.halfLifeHours, 6),
        lastActivatedAt: now,
      });
      cooledIds.push(ep.id);
    }
  }

  // Refresh GNG lobe labels
  if (gng) {
    const refreshedNodes = store.getNodes(branchId, { includeArchived: false, includeQuarantined: false });
    gng.relabelLobes(branchId, refreshedNodes);
  }

  return {
    branchId,
    clusters: clusters.map((c) => ({ lobeId: c.lobeId, size: c.items.length, ids: c.items.map((n) => n.id) })),
    semanticNodes,
    decayedIds: Array.from(new Set([...decayResult.archivedIds, ...cooledIds])),
    archivedByDecay: decayResult.archivedIds,
  };
}
