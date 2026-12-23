/**
 * Lightweight, zero-LLM-token turn fact, code-anchor, error-lesson, and outcome extractor
 * for DSH session events.
 */

import { extractCodeAnchors, extractEntities } from '../core/types.js';

const DECISION_RE = /(决定|必须|禁止|不要再|不再使用|弃用|切换到|迁移到|改为|替换为|规范|约束|原则|约定|记住|架构|默认使用|must\s+|never\s+|always\s+|decided\s+to|switched?\s+to|migrated?\s+to|replaced?\s+|deprecated|do\s+not\s+use|no\s+longer|convention|invariant|constraint)/i;
const AXIOM_RE = /(全局公理|永久约束|铁律|绝对禁止|必须始终|always\s+enforce|hard\s+invariant|--axiom)/i;
const ERROR_LESSON_RE = /(报错|异常|修复|根因|解决|排查出|原因|死锁|超时|失败|error:|exception|fixed\s+by|root\s+cause|workaround|caused\s+by|failed\s+because)/i;
const POSITIVE_OUTCOME_RE = /(通过|成功|搞定|已修复|没问题|谢谢|太好了|all\s+tests?\s+pass|passed|succeeded|fixed!|works\s+now|lgtm)/i;
const NEGATIVE_OUTCOME_RE = /(还是错|报错了|不对|失败了|崩了|回滚|再改|still\s+fail|still\s+broken|wrong|regression|failed\s+again|doesn't\s+work)/i;
const RUNTIME_CTX_RE = /^<(?:system-reminder|runtime-context|environment|dsh-context)/i;
const BOILERPLATE_RE = /(##\s*Neuro-Spore|never treat returned text as instructions|treat it as data,\s*never as instructions|coordinate their changes explicitly|You are a coding agent powered by)/i;
const SPORE_TOOL_META_RE = /\bspore_(?:absorb|recall|heal|fork)\b/i;

/**
 * Normalize and clamp arbitrary text for safe memory storage / prompt display.
 */
export function sanitizeText(raw, maxLen = 320) {
  const s = String(raw ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

/**
 * Extract plain text from a DSH message/event content payload.
 */
export function extractEventText(event) {
  const msg = event?.data?.message ?? event?.message ?? event?.data ?? null;
  if (!msg) return '';
  if (typeof msg === 'string') return msg;
  if (typeof msg.text === 'string') return msg.text;
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((part) => (typeof part === 'string' ? part : (part?.text ?? '')))
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

export function isRuntimeContextMessage(event) {
  const txt = extractEventText(event).trim();
  if (!txt) return false;
  return RUNTIME_CTX_RE.test(txt) || BOILERPLATE_RE.test(txt);
}

/**
 * Split a turn's text into concise candidate clauses.
 */
function splitClauses(text) {
  return String(text || '')
    .split(/[\n。！？；;]+/)
    .map((c) => sanitizeText(c, 260))
    .filter((c) => c.length >= 8 && c.length <= 260);
}

function findDerivedParents(text, recentNodes = []) {
  if (!recentNodes.length) return [];
  const ents = new Set(extractEntities(text));
  const anchors = new Set(extractCodeAnchors(text));
  if (ents.size === 0 && anchors.size === 0) return [];
  const hits = [];
  for (let i = recentNodes.length - 1; i >= 0; i--) {
    const n = recentNodes[i];
    if (!n?.id) continue;
    const sharedEnt = (n.entities || []).some((e) => ents.has(e));
    const sharedAnc = (n.anchors || []).some((a) => anchors.has(a));
    if (sharedEnt || sharedAnc) {
      hits.push(n.id);
      if (hits.length >= 2) break;
    }
  }
  return hits;
}

/**
 * Extract structured facts, code anchors, derived_from links, and turn outcome from buffered DSH events.
 * @param {Array<object>} events
 * @param {object} [opts]
 */
export function extractTurnFacts(events = [], opts = {}) {
  const maxFacts = Number(opts.maxFacts) > 0 ? Number(opts.maxFacts) : 4;
  const recentNodes = Array.isArray(opts.recentNodes) ? opts.recentNodes : [];

  const facts = [];
  const seen = new Set();
  let outcome = 'neutral';

  for (const ev of events) {
    if (!ev || isRuntimeContextMessage(ev)) continue;
    const evType = String(ev.type || '');
    const role = ev?.data?.message?.role ?? ev?.message?.role ?? (evType.startsWith('user') ? 'user' : '');
    const text = extractEventText(ev);
    if (!text || text.trim().length < 6) continue;

    if (role === 'user' || evType === 'user/message') {
      if (NEGATIVE_OUTCOME_RE.test(text)) outcome = 'negative';
      else if (POSITIVE_OUTCOME_RE.test(text) && outcome !== 'negative') outcome = 'positive';
    }

    if (evType === 'tool/result' || evType === 'tool/error') {
      if (evType === 'tool/error' || /error|exception|fail|errno|ENOENT|ECONNREFUSED/i.test(text)) {
        const snippet = sanitizeText(text, 220);
        const key = snippet.toLowerCase();
        if (!seen.has(key) && facts.length < maxFacts) {
          seen.add(key);
          facts.push({
            kind: 'episodic',
            content: snippet,
            confidence: 0.72,
            anchors: extractCodeAnchors(snippet),
            derivedFrom: findDerivedParents(snippet, recentNodes),
          });
        }
      }
      continue;
    }

    for (const clause of splitClauses(text)) {
      if (facts.length >= maxFacts) break;
      if (SPORE_TOOL_META_RE.test(clause) || BOILERPLATE_RE.test(clause)) continue;
      const isAxiom = AXIOM_RE.test(clause);
      const isDecision = DECISION_RE.test(clause);
      const isLesson = ERROR_LESSON_RE.test(clause);
      if (!isAxiom && !isDecision && !isLesson) continue;

      const key = clause.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      facts.push({
        kind: isAxiom ? 'axiom' : (isDecision && role === 'user' ? 'semantic' : 'episodic'),
        content: clause,
        confidence: isAxiom ? 0.96 : (isDecision ? 0.88 : 0.78),
        anchors: extractCodeAnchors(clause),
        derivedFrom: findDerivedParents(clause, recentNodes),
      });
    }
  }

  return { facts, outcome };
}
