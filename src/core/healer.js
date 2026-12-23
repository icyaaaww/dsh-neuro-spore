/**
 * Self-Heal Wave, deterministic Code-Anchor invalidation, manual healing,
 * and surgical Lobotomy excision.
 */

import { cosineSimilarity } from './types.js';

const NEGATION_REPLACE_RE = /(不再使用|弃用|废弃|禁用|禁止使用|替换为|替换成|改为|改用|切换到|迁移到|替代|取代|推翻|instead of|replace[sd]?|migrat(?:e|ed|ing)\s+from|switch(?:ed)?\s+to|deprecat(?:e|ed)|do not use|don't use|no longer|ban(?:ned)?|forbid(?:den)?|drop(?:ped)?|remove[sd]?)/i;
const SCOPED_EXCEPTION_RE = /(仅在|只在|除了|特例|临时|热循环中|调试时|测试中|only\s+(?:in|for|when)|except\s+(?:in|for|when)|hot\s+loop|temporary|temporarily|workaround)/i;

function extractKeyValueParams(text) {
  const map = new Map();
  const s = String(text || '');
  // English key=val or key:val (numeric/bool/word)
  for (const m of s.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]{2,24})\s*[:=]\s*([a-zA-Z0-9_.-]+)/g)) {
    map.set(m[1].toLowerCase(), m[2].toLowerCase());
  }
  // Chinese numeric config patterns like "连接池设为 50" / "最大连接数 20" / "端口改为 8080"
  for (const m of s.matchAll(/(连接池|最大连接数|超时|端口|重试次数|池大小|pool|timeout|port|retries|limit|size)[^\d]{0,8}(\d+(?:\.\d+)?)/gi)) {
    map.set(m[1].toLowerCase(), m[2]);
  }
  return map;
}

function overlapCount(a = [], b = []) {
  if (!a.length || !b.length) return 0;
  const setB = new Set(b);
  let c = 0;
  for (const x of a) if (setB.has(x)) c++;
  return c;
}

/**
 * Heuristic zero-token contradiction detector with scoped-exception guardrail.
 * @param {object} newNode
 * @param {object} candidate
 * @returns {boolean}
 */
export function isHeuristicConflict(newNode, candidate) {
  if (!newNode || !candidate || newNode.id === candidate.id) return false;
  // Only auto-quarantine currently healthy nodes; already-stressed nodes stay visible until explicitly healed/excised
  if (candidate.status !== 'healthy') return false;

  // Authority guardrail: lower-tier episodic/semantic facts cannot silently quarantine an explicit axiom
  if (candidate.kind === 'axiom' && newNode.kind !== 'axiom') return false;

  // Same-turn guardrail: facts produced in the same turn should not self-quarantine each other
  if (newNode.sourceTurnId && candidate.sourceTurnId && newNode.sourceTurnId === candidate.sourceTurnId) {
    return false;
  }

  const newText = String(newNode.content || '');
  const oldText = String(candidate.content || '');
  if (newText.trim() === oldText.trim()) return false;

  // Guardrail: scoped exceptions ("only in hot loop") should not nuke global principles
  if (SCOPED_EXCEPTION_RE.test(newText) && !/不再|弃用|deprecated|no longer|迁移到|migrat/i.test(newText)) {
    return false;
  }

  const sharedEntities = overlapCount(newNode.entities, candidate.entities);
  const sharedAnchors = overlapCount(newNode.anchors, candidate.anchors);
  const sim = (newNode.embedding && candidate.embedding)
    ? cosineSimilarity(newNode.embedding, candidate.embedding)
    : 0;

  if (sharedEntities === 0 && sharedAnchors === 0 && sim < 0.42) {
    return false;
  }

  // Case A: Explicit replacement / negation mentioning an entity from the old node
  if (NEGATION_REPLACE_RE.test(newText)) {
    // Same-polarity agreement guardrail: two statements both deprecating/migrating the same entity agree
    if (NEGATION_REPLACE_RE.test(oldText)) {
      return false;
    }
    const oldEnts = candidate.entities || [];
    const newLower = newText.toLowerCase();
    const mentionsOldEntity = oldEnts.some((e) => e.length >= 2 && newLower.includes(e));
    if (mentionsOldEntity || sharedAnchors >= 1 || sharedEntities >= 1) {
      return true;
    }
  }

  // Case B: Parameter override on the same config key (e.g. pool_size=20 vs pool_size=50)
  const pNew = extractKeyValueParams(newText);
  const pOld = extractKeyValueParams(oldText);
  for (const [k, vNew] of pNew.entries()) {
    const vOld = pOld.get(k);
    if (vOld !== undefined && vOld !== vNew && (sharedEntities >= 1 || sharedAnchors >= 1 || sim >= 0.25)) {
      return true;
    }
  }

  return false;
}

/**
 * Find healthy/stressed nodes contradicted by newNode.
 */
export async function detectConflicts(store, branchId, newNode, conflictJudge = null) {
  const candidates = store.getNodes(branchId, { includeArchived: false, includeQuarantined: false });
  const conflicts = [];

  for (const cand of candidates) {
    if (cand.id === newNode.id) continue;
    const sharedEntities = overlapCount(newNode.entities, cand.entities);
    const sharedAnchors = overlapCount(newNode.anchors, cand.anchors);
    const sim = (newNode.embedding && cand.embedding)
      ? cosineSimilarity(newNode.embedding, cand.embedding)
      : 0;

    if (sharedEntities === 0 && sharedAnchors === 0 && sim < 0.35) continue;

    if (typeof conflictJudge === 'function') {
      try {
        const verdict = await conflictJudge(newNode, cand);
        if (verdict) {
          conflicts.push(cand);
          continue;
        }
      } catch {
        // fallback to heuristic judge
      }
    }

    if (isHeuristicConflict(newNode, cand)) {
      conflicts.push(cand);
    }
  }

  return conflicts;
}

/**
 * Broadcast a 2-hop `stressed` warning wave along downstream `derived_from` edges.
 * Edge convention: `child --derived_from--> parent` (downstream node derives from upstream root).
 */
export function broadcastStressedWave(store, branchId, rootIds, reasonPrefix, maxHops = 2, now = Date.now()) {
  const roots = new Set((rootIds || []).filter(Boolean));
  if (roots.size === 0) return [];

  const edges = store.getEdges(branchId);
  // Reverse adjacency: parent -> [children that are derived_from parent]
  const dependents = new Map();
  for (const e of edges) {
    if (e.relation !== 'derived_from') continue;
    let list = dependents.get(e.targetId);
    if (!list) {
      list = [];
      dependents.set(e.targetId, list);
    }
    list.push(e.sourceId);
  }

  const visited = new Set(roots);
  const queue = Array.from(roots).map((id) => ({ id, depth: 0 }));
  const stressedIds = [];

  while (queue.length > 0) {
    const { id, depth } = queue.shift();
    if (depth >= maxHops) continue;
    for (const childId of dependents.get(id) || []) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      const child = store.getNode(branchId, childId);
      if (!child || child.status === 'archived' || child.status === 'quarantined') continue;
      store.upsertNode(branchId, {
        ...child,
        status: 'stressed',
        confidence: Math.max(0.2, child.confidence * 0.7),
        stressReason: `${reasonPrefix}: ${id} (hop ${depth + 1})`,
        lastActivatedAt: now,
      });
      stressedIds.push(child.id);
      queue.push({ id: child.id, depth: depth + 1 });
    }
  }

  return stressedIds;
}

/**
 * Quarantine contradicted nodes, link `contradicts` / `supersedes`, and broadcast 2-hop Self-Heal Wave.
 */
export function propagateSelfHealWave(store, branchId, newNode, contradictedNodes, now = Date.now()) {
  // Prefer quarantining upstream roots: if node B is derived_from contradicted node A,
  // B should be marked `stressed` via the Self-Heal wave rather than blindly quarantined.
  const candSet = new Set((contradictedNodes || []).map((n) => n.id));
  const edges = store.getEdges(branchId);
  const derivedParents = new Map(); // childId -> parentId[]
  for (const e of edges) {
    if (e.relation !== 'derived_from') continue;
    let list = derivedParents.get(e.sourceId);
    if (!list) {
      list = [];
      derivedParents.set(e.sourceId, list);
    }
    list.push(e.targetId);
  }
  const hasContradictedAncestor = (nodeId) => {
    const seen = new Set([nodeId]);
    const q = [{ id: nodeId, depth: 0 }];
    while (q.length > 0) {
      const { id, depth } = q.shift();
      if (depth >= 2) continue;
      for (const pId of derivedParents.get(id) || []) {
        if (seen.has(pId)) continue;
        seen.add(pId);
        if (candSet.has(pId)) return true;
        q.push({ id: pId, depth: depth + 1 });
      }
    }
    return false;
  };

  const rootContradictions = (contradictedNodes || []).filter((n) => !hasContradictedAncestor(n.id));
  const quarantinedTargets = rootContradictions.length > 0 ? rootContradictions : (contradictedNodes || []);
  const quarantinedIds = [];

  for (const oldNode of quarantinedTargets) {
    store.upsertNode(branchId, {
      ...oldNode,
      status: 'quarantined',
      energy: Math.min(oldNode.energy, 0.05),
      stressReason: `已被新节点 ${newNode.id} 推翻`,
      lastActivatedAt: now,
    });
    store.upsertEdge(branchId, {
      sourceId: newNode.id,
      targetId: oldNode.id,
      relation: 'supersedes',
      weight: 1.0,
      lastFiredAt: now,
    });
    store.upsertEdge(branchId, {
      sourceId: newNode.id,
      targetId: oldNode.id,
      relation: 'contradicts',
      weight: 1.0,
      lastFiredAt: now,
    });
    quarantinedIds.push(oldNode.id);
  }

  const stressedIds = broadcastStressedWave(
    store,
    branchId,
    quarantinedIds,
    '上游认知已被推翻',
    2,
    now
  );

  return {
    rootNodeId: newNode.id,
    quarantinedIds,
    stressedIds,
  };
}

/**
 * Zero-token deterministic invalidation when a code anchor (file path / symbol / dependency) changes.
 */
export function invalidateCodeAnchor(store, branchId, anchor, reason = '关联代码锚点已变更', now = Date.now()) {
  const target = String(anchor || '').trim().replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase();
  if (!target) return { anchor: '', stressedIds: [] };

  const nodes = store.getNodes(branchId, { includeArchived: false, includeQuarantined: false });
  const directIds = [];
  for (const node of nodes) {
    const matched = (node.anchors || []).some((a) => a === target || a.endsWith(`/${target}`) || a.includes(target));
    if (matched) {
      store.upsertNode(branchId, {
        ...node,
        status: 'stressed',
        confidence: Math.max(0.25, node.confidence * 0.75),
        stressReason: `${reason}: ${target}`,
        lastActivatedAt: now,
      });
      directIds.push(node.id);
    }
  }

  const downstreamIds = broadcastStressedWave(store, branchId, directIds, `依赖代码锚点变更(${target})`, 1, now);
  return {
    anchor: target,
    directIds,
    downstreamIds,
    stressedIds: Array.from(new Set([...directIds, ...downstreamIds])),
  };
}

/**
 * Surgical Lobotomy: tombstones target node on current COW branch and marks
 * downstream `derived_from` dependents yellow (`stressed`).
 */
export function exciseNode(store, branchId, nodeId, now = Date.now()) {
  const existing = store.getNode(branchId, nodeId);
  if (!existing) {
    return { excised: false, excisedId: nodeId, stressedIds: [] };
  }

  const stressedIds = broadcastStressedWave(
    store,
    branchId,
    [nodeId],
    '依赖节点已被手动切除',
    2,
    now
  );

  store.tombstoneNode(branchId, nodeId);

  // Also tombstone edges incident to excised node on current branch overlay
  for (const e of store.getEdges(branchId)) {
    if (e.sourceId === nodeId || e.targetId === nodeId) {
      store.upsertEdge(branchId, { ...e, tombstone: true, lastFiredAt: now });
    }
  }

  return {
    excised: true,
    excisedId: nodeId,
    stressedIds,
  };
}
