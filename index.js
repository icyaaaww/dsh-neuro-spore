/**
 * dsh-neuro-spore v0.1.0 — Real DSH Cordis Plugin Entry
 * Single-file `.neuro.spore` living memory engine (Node 24+ node:sqlite, zero runtime dependencies).
 * Compatible with DeepSeek Harness >=0.2.1-rc.2 <0.4.0-0.
 */

import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NeuroSporeEngine } from './src/core/engine.js';
import { estimateTokens } from './src/core/types.js';
import {
  extractEventText,
  extractTurnFacts,
  isRuntimeContextMessage,
  sanitizeText,
} from './src/plugin/extractor.js';

export const name = 'dsh-neuro-spore';
export const inject = ['tools', 'systemPrompt', 'commands'];

const DEFAULT_BRANCH = 'main';
const DEFAULT_TOKEN_BUDGET = 750;
const DEFAULT_L0_BUDGET_TOKENS = 360;
const DEFAULT_SLEEP_IDLE_MS = 15 * 60_000;
const DEFAULT_SLEEP_MIN_EPISODIC = 4;
const DEFAULT_SCOPE_HOST = '127.0.0.1';
const DEFAULT_SCOPE_PORT = 3721;
const RECENT_NODE_WINDOW = 18;

const HELP_TEXT = [
  '## /spore — 脑孢 Neuro-Spore 活体记忆引擎',
  '- `/spore` | `/spore status` — 查看当前分支节点、GNG 脑叶、突触、Avg ATP 与暗室地址',
  '- `/spore recall <query>` — GNG 定位 + 2 跳激活扩散召回',
  '- `/spore absorb <text> [--axiom] [--semantic] [--file <path>] [--from <id>]` — 吸收新记忆',
  '- `/spore heal <nodeId> <correction>` — 修复过时节点并广播 2 跳 `stressed` 警示波',
  '- `/spore lobotomy <nodeId>` — 外科切除错误节点并标黄下游依赖',
  '- `/spore sleep` — 触发后台 REM 做梦蒸馏（按 GNG 脑叶聚类提炼原则）',
  '- `/spore fork <newBranch> [label]` — O(1) COW 分叉平行脑孢分支并切换',
  '- `/spore discard <branch>` — O(1) 丢弃实验分支并回到父分支',
  '- `/spore scope [port|stop]` — 启动或停止暗室脑外科视口 (`localhost:3721`)',
  '- `/spore snapshot [path]` — 执行 WAL 安全的 `VACUUM INTO` 单文件快照备份',
].join('\n');

const TOOL_OUTPUT = {
  schema: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  render: (_args, value) => [{ type: 'text', text: value.text }],
};

function resolveDshHome() {
  return process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
}

/**
 * Resolve `.neuro.spore` SQLite path:
 * explicit `database` > `projectPath/.neuro.spore` > `~/.dsh/dsh-neuro-spore/<profile>/brain.neuro.spore`.
 */
export function resolveDbPath(rawConfig = {}) {
  if (typeof rawConfig.database === 'string' && rawConfig.database.trim()) {
    const dbPath = rawConfig.database.trim();
    if (dbPath !== ':memory:') mkdirSync(dirname(resolve(dbPath)), { recursive: true });
    return dbPath;
  }
  if (typeof rawConfig.projectPath === 'string' && rawConfig.projectPath.trim()) {
    const dbPath = join(resolve(rawConfig.projectPath.trim()), '.neuro.spore');
    mkdirSync(dirname(dbPath), { recursive: true });
    return dbPath;
  }
  const profileMatch = fileURLToPath(import.meta.url)
    .replaceAll('\\', '/')
    .match(/\/profiles\/([^/]+)\/node_modules\//);
  const profile = (typeof rawConfig.profile === 'string' && rawConfig.profile.trim())
    ? rawConfig.profile.trim()
    : (profileMatch?.[1] ?? 'default');
  const safeProfile = /^[a-zA-Z0-9_-]{1,80}$/.test(profile) ? profile : 'default';
  const dbPath = join(resolveDshHome(), 'dsh-neuro-spore', safeProfile, 'brain.neuro.spore');
  mkdirSync(dirname(dbPath), { recursive: true });
  return dbPath;
}

function getSessionId(agentOrSession) {
  if (!agentOrSession) return 'default';
  if (typeof agentOrSession === 'string') return agentOrSession;
  if (agentOrSession.session?.id !== undefined) return String(agentOrSession.session.id);
  if (agentOrSession.id !== undefined) return String(agentOrSession.id);
  return 'default';
}

function isSubagent(agentOrSession) {
  return agentOrSession?.session?.header?.origin === 'subagent'
    || agentOrSession?.header?.origin === 'subagent';
}

function parseAbsorbArgs(args) {
  let kind = 'episodic';
  const anchors = [];
  const derivedFrom = [];
  const words = [];

  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (tok === '--axiom') kind = 'axiom';
    else if (tok === '--semantic') kind = 'semantic';
    else if (tok === '--file' && args[i + 1]) anchors.push(args[++i]);
    else if (tok === '--from' && args[i + 1]) derivedFrom.push(args[++i]);
    else words.push(tok);
  }
  return {
    kind,
    anchors,
    derivedFrom,
    content: sanitizeText(words.join(' '), 320),
  };
}

function formatRecallBlock(result) {
  if (result?.promptText && result.promptText.trim()) {
    return result.promptText;
  }
  return 'No matching Neuro-Spore memories found.';
}

export function apply(ctx, rawConfig = {}) {
  const config = {
    database: resolveDbPath(rawConfig),
    defaultBranch: typeof rawConfig.defaultBranch === 'string' && rawConfig.defaultBranch.trim()
      ? rawConfig.defaultBranch.trim()
      : DEFAULT_BRANCH,
    tokenBudget: Number.isFinite(Number(rawConfig.tokenBudget)) && Number(rawConfig.tokenBudget) > 0
      ? Number(rawConfig.tokenBudget)
      : DEFAULT_TOKEN_BUDGET,
    l0BudgetTokens: Number.isFinite(Number(rawConfig.l0BudgetTokens)) && Number(rawConfig.l0BudgetTokens) > 0
      ? Number(rawConfig.l0BudgetTokens)
      : DEFAULT_L0_BUDGET_TOKENS,
    sleepIdleMs: Number.isFinite(Number(rawConfig.sleepIdleMs)) && Number(rawConfig.sleepIdleMs) > 0
      ? Number(rawConfig.sleepIdleMs)
      : DEFAULT_SLEEP_IDLE_MS,
    sleepMinEpisodic: Number.isFinite(Number(rawConfig.sleepMinEpisodic)) && Number(rawConfig.sleepMinEpisodic) > 0
      ? Number(rawConfig.sleepMinEpisodic)
      : DEFAULT_SLEEP_MIN_EPISODIC,
    scopeHost: typeof rawConfig.scopeHost === 'string' && rawConfig.scopeHost.trim()
      ? rawConfig.scopeHost.trim()
      : DEFAULT_SCOPE_HOST,
    scopePort: Number.isFinite(Number(rawConfig.scopePort)) && Number(rawConfig.scopePort) >= 0
      ? Number(rawConfig.scopePort)
      : DEFAULT_SCOPE_PORT,
    autoInjectRecall: rawConfig.autoInjectRecall !== false,
    autoExtract: rawConfig.autoExtract !== false,
    autoSleep: rawConfig.autoSleep !== false,
    decayOnDispose: Boolean(rawConfig.decayOnDispose),
    embedder: rawConfig.embedder ?? null,
    conflictJudge: rawConfig.conflictJudge ?? null,
    distiller: rawConfig.distiller ?? null,
    now: typeof rawConfig.now === 'function' ? rawConfig.now : undefined,
  };

  const engine = new NeuroSporeEngine({
    dbPath: config.database,
    embedder: config.embedder,
    conflictJudge: config.conflictJudge,
    distiller: config.distiller,
    ...(config.now ? { now: config.now } : {}),
  });

  // Per-session & per-branch runtime state
  const sessionBranches = new Map();
  const branchParents = new Map();
  const frozenL0 = new Map(); // `${sid}\0${branchId}` -> frozen string
  const latestRecallPrompt = new Map(); // sid -> compact prompt text (updated on pre-step < 25ms)
  const lastRecalledBySession = new Map(); // sid -> string[]
  const turnBuffers = new Map(); // sid -> event[]
  const explicitWriteInTurn = new Set(); // sid — suppresses redundant prompt-echo auto-extraction in same turn
  const recentNodesByBranch = new Map(); // branchId -> Array<{ id, entities, anchors, content }>
  const pendingEpisodicCount = new Map(); // branchId -> number
  const idleSleepTimers = new Map(); // branchId -> Timeout
  const pendingJobs = new Set();
  const disposers = [];

  let disposed = false;
  let disposePromise = null;
  let scopeServer = null;

  const getBranch = (sid) => sessionBranches.get(sid) ?? config.defaultBranch;

  const trackJob = (promise) => {
    const p = Promise.resolve(promise).catch(() => {});
    pendingJobs.add(p);
    p.finally(() => pendingJobs.delete(p));
    return p;
  };

  const rememberRecentNode = (branchId, node) => {
    if (!node?.id) return;
    let list = recentNodesByBranch.get(branchId);
    if (!list) {
      list = [];
      recentNodesByBranch.set(branchId, list);
    }
    const idx = list.findIndex((n) => n.id === node.id);
    if (idx !== -1) list.splice(idx, 1);
    list.push({
      id: node.id,
      entities: Array.isArray(node.entities) ? node.entities : [],
      anchors: Array.isArray(node.anchors) ? node.anchors : [],
      content: node.content || '',
    });
    if (list.length > RECENT_NODE_WINDOW) {
      list.splice(0, list.length - RECENT_NODE_WINDOW);
    }
  };

  const invalidateL0 = ({ sessionId = null, branchId = null } = {}) => {
    if (sessionId && branchId) {
      frozenL0.delete(`${sessionId}\0${branchId}`);
      return;
    }
    if (sessionId) {
      const prefix = `${sessionId}\0`;
      for (const k of frozenL0.keys()) if (k.startsWith(prefix)) frozenL0.delete(k);
      return;
    }
    if (branchId) {
      const suffix = `\0${branchId}`;
      for (const k of frozenL0.keys()) if (k.endsWith(suffix)) frozenL0.delete(k);
      return;
    }
    frozenL0.clear();
  };

  const buildFrozenL0 = (branchId) => {
    const nodes = engine.store.getNodes(branchId, { includeArchived: false, includeQuarantined: false });
    const axioms = [];
    const semantics = [];
    for (const n of nodes) {
      if (n.status !== 'healthy') continue;
      if (n.kind === 'axiom') axioms.push(n);
      else if (n.kind === 'semantic' && Number(n.energy) >= 0.35) semantics.push(n);
    }
    const cmp = (a, b) => (a.createdAt - b.createdAt) || String(a.id).localeCompare(String(b.id));
    axioms.sort(cmp);
    semantics.sort(cmp);
    if (axioms.length === 0 && semantics.length === 0) return '';

    const budget = config.l0BudgetTokens;
    const header = '## Neuro-Spore (Frozen L0)';
    let used = estimateTokens(header);
    const axiomLines = [];
    const semanticLines = [];

    for (const n of axioms) {
      const line = `- [${n.id}] ${sanitizeText(n.content, 220)}`;
      const secCost = axiomLines.length === 0 ? estimateTokens('### Axioms') : 0;
      const cost = estimateTokens(line) + 1;
      if (used + cost + secCost > budget && axiomLines.length > 0) break;
      used += cost + secCost;
      axiomLines.push(line);
    }
    for (const n of semantics) {
      const line = `- [${n.id}] ${sanitizeText(n.content, 200)}`;
      const secCost = semanticLines.length === 0 ? estimateTokens('### Semantic Principles') : 0;
      const cost = estimateTokens(line) + 1;
      if (used + cost + secCost > budget) break;
      used += cost + secCost;
      semanticLines.push(line);
    }

    const parts = [header];
    if (axiomLines.length > 0) parts.push(`### Axioms\n${axiomLines.join('\n')}`);
    if (semanticLines.length > 0) parts.push(`### Semantic Principles\n${semanticLines.join('\n')}`);
    return parts.join('\n\n');
  };

  const clearIdleSleep = (branchId) => {
    const timer = idleSleepTimers.get(branchId);
    if (timer) {
      clearTimeout(timer);
      idleSleepTimers.delete(branchId);
    }
  };

  const scheduleIdleSleep = (branchId) => {
    if (disposed || !config.autoSleep) return;
    clearIdleSleep(branchId);
    const timer = setTimeout(() => {
      idleSleepTimers.delete(branchId);
      if (disposed) return;
      if ((pendingEpisodicCount.get(branchId) ?? 0) < config.sleepMinEpisodic) return;
      trackJob((async () => {
        await engine.sleep(branchId);
        pendingEpisodicCount.set(branchId, 0);
        invalidateL0({ branchId });
      })());
    }, config.sleepIdleMs);
    if (typeof timer.unref === 'function') timer.unref();
    idleSleepTimers.set(branchId, timer);
  };

  const bufferEvent = (sid, event) => {
    if (!event || isRuntimeContextMessage(event)) return;
    let buf = turnBuffers.get(sid);
    if (!buf) {
      buf = [];
      turnBuffers.set(sid, buf);
    }
    if (buf.length < 120) buf.push(event);
  };

  const flushTurn = async (sid, { isTurnEnd = false } = {}) => {
    if (disposed || !config.autoExtract) return null;
    const events = turnBuffers.get(sid);
    const hadExplicitWrite = explicitWriteInTurn.has(sid);
    if (isTurnEnd) explicitWriteInTurn.delete(sid);
    if (!events || events.length === 0) return null;
    turnBuffers.set(sid, []);

    const branchId = getBranch(sid);
    const recentNodes = recentNodesByBranch.get(branchId) ?? [];
    const extracted = extractTurnFacts(events, { recentNodes });

    const createdIds = [];
    const healAlerts = [];
    let episodicAdded = 0;

    // Skip redundant auto-extraction when the agent explicitly called spore_absorb / spore_heal in this turn
    if (!hadExplicitWrite) {
      for (const fact of extracted.facts) {
        const res = await engine.absorb({
          branchId,
          kind: fact.kind,
          content: fact.content,
          anchors: fact.anchors,
          derivedFrom: fact.derivedFrom,
          confidence: fact.confidence,
        });
        if (res?.node) {
          createdIds.push(res.node.id);
          rememberRecentNode(branchId, res.node);
          if (fact.kind === 'episodic') episodicAdded++;
        }
        if (res?.healAlert) {
          healAlerts.push(res.healAlert);
          invalidateL0({ branchId });
        }
      }

      // Hebbian co-activation: facts absorbed together in the same turn wire mutual synapses
      if (createdIds.length >= 2) {
        engine.wireCoActivation(branchId, createdIds, 0.3);
      }
    }

    // Outcome-driven ATP feedback strictly on previously recalled nodes
    if (isTurnEnd) {
      const recalledIds = lastRecalledBySession.get(sid);
      if (recalledIds?.length && (extracted.outcome === 'positive' || extracted.outcome === 'negative')) {
        engine.feedback({ branchId, nodeIds: recalledIds, outcome: extracted.outcome });
      }
      lastRecalledBySession.delete(sid);
    }

    if (episodicAdded > 0) {
      pendingEpisodicCount.set(branchId, (pendingEpisodicCount.get(branchId) ?? 0) + episodicAdded);
      scheduleIdleSleep(branchId);
    }

    return { branchId, ingested: createdIds.length, outcome: extracted.outcome, healAlerts };
  };

  // ---- 1. System Prompt Sections (Frozen L0 + Hot Recall) -----------------
  const registerPrompt = typeof ctx.systemPrompt?.section === 'function'
    ? (opts) => ctx.systemPrompt.section(opts)
    : (opts) => ctx.systemPrompt.context(opts);

  disposers.push(registerPrompt({
    name: 'dsh-neuro-spore:l0',
    order: 935,
    interpolate: false,
    text: ({ agent }) => {
      if (disposed || !agent || isSubagent(agent)) return '';
      const sid = getSessionId(agent);
      const branchId = getBranch(sid);
      const key = `${sid}\0${branchId}`;
      if (frozenL0.has(key)) return frozenL0.get(key);
      const built = buildFrozenL0(branchId);
      frozenL0.set(key, built);
      return built;
    },
  }));

  if (config.autoInjectRecall) {
    disposers.push(registerPrompt({
      name: 'dsh-neuro-spore:recall',
      order: 938,
      interpolate: false,
      text: ({ agent }) => {
        if (disposed || !agent || isSubagent(agent)) return '';
        return latestRecallPrompt.get(getSessionId(agent)) ?? '';
      },
    }));
  }

  // ---- 2. Unified Agent Tools (matching MCP schema) -----------------------
  disposers.push(ctx.tools.register({
    name: 'spore_recall',
    description: '执行 GNG 脑叶定位 + 2 跳阻尼激活扩散召回，返回带置信度与 [已存疑·待核实源码] 警示的紧凑记忆块。',
    host: 'independent',
    isConcurrencySafe: () => true,
    output: TOOL_OUTPUT,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索问题或关键词' },
        branch: { type: 'string', description: '可选分支名（默认当前会话分支）' },
        tokenBudget: { type: 'number', description: '可选 token 预算（默认 750）' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      exec?.signal?.throwIfAborted();
      if (disposed) throw new Error('dsh-neuro-spore plugin is disposed');
      const query = String(args?.query ?? '').trim();
      if (!query) throw new Error('query must be a non-empty string');

      const sid = getSessionId(exec?.agent);
      const branchId = (typeof args?.branch === 'string' && args.branch.trim())
        ? args.branch.trim()
        : getBranch(sid);
      const tokenBudget = Number.isFinite(Number(args?.tokenBudget)) && Number(args.tokenBudget) > 0
        ? Number(args.tokenBudget)
        : config.tokenBudget;

      const result = engine.recall({ branchId, query, tokenBudget, persistTrace: true });
      const activeIds = (result.activated ?? []).map((a) => a.id).filter(Boolean);
      if (activeIds.length > 0) {
        const prev = lastRecalledBySession.get(sid) ?? [];
        lastRecalledBySession.set(sid, Array.from(new Set([...prev, ...activeIds])));
        for (const a of result.activated) if (a?.node) rememberRecentNode(branchId, a.node);
      }
      return { text: formatRecallBlock(result) };
    },
  }));

  disposers.push(ctx.tools.register({
    name: 'spore_absorb',
    description: '吸收新决策、约束或排错结论，自动更新 GNG 菌丝拓扑、赫布共现边并触发冲突自愈波。',
    host: 'independent',
    isConcurrencySafe: () => false,
    output: TOOL_OUTPUT,
    parameters: {
      type: 'object',
      properties: {
        facts: {
          type: 'array',
          items: { type: 'string' },
          description: '要吸收的事实文本列表（单条也请放入数组中）',
        },
        kind: { type: 'string', enum: ['episodic', 'semantic', 'axiom'], description: '记忆层级（默认 episodic）' },
        derived_from: { type: 'array', items: { type: 'string' }, description: '上游依赖节点 ID 列表' },
        anchors: { type: 'array', items: { type: 'string' }, description: '关联代码锚点（文件路径或符号名）' },
        branch: { type: 'string', description: '可选分支名' },
      },
      required: ['facts'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      exec?.signal?.throwIfAborted();
      if (disposed) throw new Error('dsh-neuro-spore plugin is disposed');
      const sid = getSessionId(exec?.agent);
      const branchId = (typeof args?.branch === 'string' && args.branch.trim())
        ? args.branch.trim()
        : getBranch(sid);
      const kind = ['episodic', 'semantic', 'axiom'].includes(args?.kind) ? args.kind : 'episodic';
      const items = (Array.isArray(args?.facts) ? args.facts : [args?.facts])
        .map((x) => sanitizeText(x, 320))
        .filter(Boolean);
      if (items.length === 0) throw new Error('facts must contain at least one non-empty string');

      const created = [];
      const alerts = [];
      for (const content of items) {
        const res = await engine.absorb({
          branchId,
          kind,
          content,
          derivedFrom: Array.isArray(args?.derived_from) ? args.derived_from : [],
          anchors: Array.isArray(args?.anchors) ? args.anchors : [],
        });
        created.push(res.node);
        rememberRecentNode(branchId, res.node);
        if (res.healAlert) alerts.push(res.healAlert);
      }
      if (created.length >= 2) {
        engine.wireCoActivation(branchId, created.map((n) => n.id), 0.32);
      }
      explicitWriteInTurn.add(sid);
      if (kind !== 'episodic' || alerts.length > 0) invalidateL0({ branchId });

      const summary = created.map((n) => `- \`${n.id}\` (${n.kind}): ${n.content}`).join('\n');
      const healText = alerts.length > 0
        ? `\n\nSelf-Heal Wave: quarantined ${alerts.reduce((s, a) => s + a.quarantinedIds.length, 0)}, stressed ${alerts.reduce((s, a) => s + a.stressedIds.length, 0)}`
        : '';
      return { text: `Absorbed ${created.length} node(s) on \`${branchId}\`:\n${summary}${healText}` };
    },
  }));

  disposers.push(ctx.tools.register({
    name: 'spore_heal',
    description: '手动或主动修正过时记忆节点，并沿 derived_from 依赖边广播 2 跳 stressed 警示波。',
    host: 'independent',
    isConcurrencySafe: () => false,
    output: TOOL_OUTPUT,
    parameters: {
      type: 'object',
      properties: {
        node_id: { type: 'string', description: '待修复的旧节点 ID' },
        correction: { type: 'string', description: '修正后的新认知' },
        branch: { type: 'string', description: '可选分支名' },
      },
      required: ['node_id', 'correction'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      exec?.signal?.throwIfAborted();
      if (disposed) throw new Error('dsh-neuro-spore plugin is disposed');
      const sid = getSessionId(exec?.agent);
      const branchId = (typeof args?.branch === 'string' && args.branch.trim())
        ? args.branch.trim()
        : getBranch(sid);
      const res = await engine.heal({
        branchId,
        nodeId: String(args.node_id).trim(),
        correction: String(args.correction).trim(),
      });
      rememberRecentNode(branchId, res.newNode);
      explicitWriteInTurn.add(sid);
      invalidateL0({ branchId });
      return {
        text: `Healed \`${args.node_id}\` -> \`${res.newNode.id}\` (quarantined: ${res.healAlert.quarantinedIds.length}, stressed: ${res.healAlert.stressedIds.length}).`,
      };
    },
  }));

  disposers.push(ctx.tools.register({
    name: 'spore_fork',
    description: 'O(1) COW 分叉平行记忆分支（可配合会话分叉或 Git 分支）。',
    host: 'independent',
    isConcurrencySafe: () => false,
    output: TOOL_OUTPUT,
    parameters: {
      type: 'object',
      properties: {
        from_branch: { type: 'string', description: '父分支名（默认当前分支）' },
        to_branch: { type: 'string', description: '新分支名' },
        label: { type: 'string', description: '可选标签' },
      },
      required: ['to_branch'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      exec?.signal?.throwIfAborted();
      if (disposed) throw new Error('dsh-neuro-spore plugin is disposed');
      const sid = getSessionId(exec?.agent);
      const parentBranch = (typeof args?.from_branch === 'string' && args.from_branch.trim())
        ? args.from_branch.trim()
        : getBranch(sid);
      const childBranch = String(args.to_branch).trim();
      const { branch } = engine.forkBranch(parentBranch, childBranch, String(args?.label ?? ''));
      branchParents.set(childBranch, parentBranch);
      sessionBranches.set(sid, childBranch);
      invalidateL0({ sessionId: sid });
      return { text: `Forked \`${branch.branch_id}\` from \`${parentBranch}\` (O(1) COW) and switched session to it.` };
    },
  }));

  // ---- 3. Real DSH Lifecycle Hooks ----------------------------------------
  if (typeof ctx.on === 'function') {
    // Hot path: read-only GNG + 2-hop recall (< 25ms, ZERO SQLite writes)
    disposers.push(ctx.on('agent/pre-step', async (payload, next) => {
      const decision = typeof next === 'function' ? await next() : undefined;
      if (disposed || decision?.kind === 'reject') return decision;
      const agent = payload?.agent;
      if (!agent || isSubagent(agent)) return decision;
      const sid = getSessionId(agent);
      if (!sessionBranches.has(sid)) sessionBranches.set(sid, config.defaultBranch);

      const messages = decision?.messages ?? payload?.messages ?? [];
      let latestUserQuery = '';
      for (const message of messages) {
        if (message?.role === 'user') {
          const ev = { type: 'user/message', data: { message } };
          // Do NOT buffer payload.messages here (DSH injects synthetic harness/policy user messages in pre-step)
          const txt = extractEventText(ev).trim();
          if (txt && !isRuntimeContextMessage(ev)) latestUserQuery = txt;
        }
      }

      if (latestUserQuery && config.autoInjectRecall) {
        const branchId = getBranch(sid);
        const recallRes = engine.recall({
          branchId,
          query: latestUserQuery,
          tokenBudget: config.tokenBudget,
          persistTrace: false, // keep pre-step 100% write-free & ultra-fast
        });
        latestRecallPrompt.set(sid, recallRes.promptText || '');
        const ids = (recallRes.activated ?? []).map((a) => a.id).filter(Boolean);
        if (ids.length > 0) {
          const prev = lastRecalledBySession.get(sid) ?? [];
          lastRecalledBySession.set(sid, Array.from(new Set([...prev, ...ids])));
        }
      }
      return decision;
    }));

    disposers.push(ctx.on('session/event', (session, event) => {
      if (disposed || !event || isSubagent(session)) return;
      const sid = getSessionId(session);
      if (!sessionBranches.has(sid)) sessionBranches.set(sid, config.defaultBranch);

      if (event.type === 'compaction/start' || event.type === 'compaction/prune') {
        trackJob(flushTurn(sid, { isTurnEnd: false }));
        return;
      }
      if (event.type === 'compaction/end') {
        invalidateL0({ sessionId: sid });
        return;
      }

      // Instant O(1) COW brain fork bound to DSH Session Fork
      if (event.type === 'session/fork' || event.type === 'branch/fork') {
        const parentBranch = getBranch(sid);
        const childBranch = event.data?.branchId ?? event.data?.newBranchId ?? event.data?.childId;
        const childSid = event.data?.childSessionId ?? event.data?.childId;
        if (typeof childBranch === 'string' && childBranch.trim() && childBranch !== parentBranch) {
          const cleanChild = childBranch.trim();
          engine.forkBranch(parentBranch, cleanChild, String(event.data?.label ?? `fork:${sid}`));
          branchParents.set(cleanChild, parentBranch);
          if (childSid) sessionBranches.set(String(childSid), cleanChild);
        }
        return;
      }

      bufferEvent(sid, event);
      if (event.type === 'turn/end') {
        trackJob(flushTurn(sid, { isTurnEnd: true }));
      }
    }));

    disposers.push(ctx.on('agent/disposed', ({ agent } = {}) => {
      if (disposed || !agent) return;
      const sid = getSessionId(agent);
      const branchId = getBranch(sid);
      trackJob((async () => {
        await flushTurn(sid, { isTurnEnd: false });
        if (config.decayOnDispose) engine.tickDecay(branchId);
      })());
      turnBuffers.delete(sid);
      explicitWriteInTurn.delete(sid);
      latestRecallPrompt.delete(sid);
      lastRecalledBySession.delete(sid);
      invalidateL0({ sessionId: sid });
    }));
  }

  // ---- 4. Darkroom Scope Server helpers -----------------------------------
  const startScope = async (portArg) => {
    const port = Number.isFinite(portArg) && portArg >= 0 ? portArg : config.scopePort;
    if (scopeServer) {
      if (portArg === undefined || scopeServer.port === port) {
        return { url: scopeServer.url, port: scopeServer.port, reused: true };
      }
      await scopeServer.stop();
      scopeServer = null;
    }
    const { createScopeServer } = await import('./src/scope/server.js');
    const server = createScopeServer(engine, { host: config.scopeHost, port });
    const info = await server.start();
    scopeServer = server;
    return { url: info.url, port: info.port, reused: false };
  };

  const stopScope = async () => {
    if (!scopeServer) return false;
    const current = scopeServer;
    scopeServer = null;
    await current.stop();
    return true;
  };

  // ---- 5. Unified /spore Slash Commands -----------------------------------
  disposers.push(ctx.commands.register({
    name: 'spore',
    description: 'Neuro-Spore 活体记忆控制面：status / recall / absorb / heal / lobotomy / sleep / fork / discard / scope / snapshot',
    input: { hint: 'status | recall <q> | absorb <text> | heal <id> <text> | lobotomy <id> | sleep | fork <branch> | discard <branch> | scope [port|stop] | snapshot [path]' },
    recordInput: false,
    handler: async ({ agent, rawInput, signal } = {}) => {
      try {
        signal?.throwIfAborted?.();
        if (disposed) return { kind: 'error', text: 'dsh-neuro-spore 已卸载。' };

        const sid = getSessionId(agent);
        const branchId = getBranch(sid);
        const trimmed = String(rawInput ?? '').trim();
        const [verb = 'status', ...args] = trimmed.split(/\s+/).filter(Boolean);

        if (verb === 'help') return { kind: 'success', text: HELP_TEXT };

        if (verb === 'status') {
          const st = engine.status(branchId);
          const branchNames = st.branches.map((b) => b.branch_id).filter(Boolean);
          return {
            kind: 'success',
            text: [
              `## Neuro-Spore Status (\`${st.branchId}\`)`,
              `- DB: \`${st.dbPath}\` (embedder: ${st.embedderMode})`,
              `- Nodes: ${st.total} (healthy: ${st.healthy}, stressed: ${st.stressed}, quarantined: ${st.quarantined}, archived: ${st.archived})`,
              `- GNG Lobes: ${st.lobeCount}`,
              `- Synapses: ${st.edgeCount}`,
              `- Avg ATP: ${st.avgEnergy.toFixed(4)}`,
              `- Branches: ${branchNames.join(', ') || st.branchId}`,
              `- Scope: ${scopeServer ? scopeServer.url : 'stopped (use /spore scope)'}`,
            ].join('\n'),
          };
        }

        if (verb === 'recall') {
          const query = args.join(' ').trim();
          if (!query) return { kind: 'error', text: '用法：/spore recall <query>' };
          const result = engine.recall({ branchId, query, tokenBudget: config.tokenBudget, persistTrace: true });
          const ids = (result.activated ?? []).map((a) => a.id).filter(Boolean);
          if (ids.length > 0) {
            const prev = lastRecalledBySession.get(sid) ?? [];
            lastRecalledBySession.set(sid, Array.from(new Set([...prev, ...ids])));
          }
          return {
            kind: 'success',
            text: `${formatRecallBlock(result)}\n\n_${result.tokensUsed} tokens · ${result.latencyMs}ms · lobes=${result.trace.activeLobes.length}_`,
          };
        }

        if (verb === 'absorb' || verb === 'add') {
          const parsed = parseAbsorbArgs(args);
          if (!parsed.content) return { kind: 'error', text: '用法：/spore absorb <text> [--axiom] [--semantic] [--file <path>] [--from <id>]' };
          const res = await engine.absorb({
            branchId,
            kind: parsed.kind,
            content: parsed.content,
            anchors: parsed.anchors,
            derivedFrom: parsed.derivedFrom,
            confidence: parsed.kind === 'axiom' ? 0.99 : 0.9,
          });
          rememberRecentNode(branchId, res.node);
          invalidateL0({ branchId });
          const healSuffix = res.healAlert
            ? `\n- Self-Heal Wave: quarantined ${res.healAlert.quarantinedIds.length}, stressed ${res.healAlert.stressedIds.length}`
            : '';
          return {
            kind: 'success',
            text: `Absorbed \`${res.node.id}\` (${res.node.kind}, branch=\`${branchId}\`, lobe=\`${res.node.lobeId ?? 'none'}\`): ${res.node.content}${healSuffix}`,
          };
        }

        if (verb === 'heal') {
          const [nodeId, ...corrParts] = args;
          const correction = corrParts.join(' ').trim();
          if (!nodeId || !correction) return { kind: 'error', text: '用法：/spore heal <nodeId> <correction>' };
          const res = await engine.heal({ branchId, nodeId: nodeId.trim(), correction });
          rememberRecentNode(branchId, res.newNode);
          invalidateL0({ branchId });
          return {
            kind: 'success',
            text: `Healed \`${nodeId}\` -> \`${res.newNode.id}\` (quarantined: ${res.healAlert.quarantinedIds.length}, stressed: ${res.healAlert.stressedIds.length}).`,
          };
        }

        if (verb === 'lobotomy') {
          const [nodeId] = args;
          if (!nodeId) return { kind: 'error', text: '用法：/spore lobotomy <nodeId>' };
          const res = engine.exciseNode(branchId, nodeId.trim());
          if (!res.excised) return { kind: 'error', text: `未找到节点 \`${nodeId}\`。` };
          invalidateL0({ branchId });
          return {
            kind: 'success',
            text: `Lobotomy excised \`${res.excisedId}\` (stressed downstream: ${res.stressedIds.length}).`,
          };
        }

        if (verb === 'sleep') {
          const before = engine.status(branchId);
          const result = await engine.sleep(branchId);
          const after = engine.status(branchId);
          pendingEpisodicCount.set(branchId, 0);
          clearIdleSleep(branchId);
          invalidateL0({ branchId });
          return {
            kind: 'success',
            text: [
              `## REM Sleep Complete (\`${branchId}\`)`,
              `- Clusters distilled: ${result.clusters.length}`,
              `- Semantic principles created: ${result.semanticNodes.length}`,
              `- Episodic logs cooled/archived: ${result.decayedIds.length}`,
              `- Before: total=${before.total}, healthy=${before.healthy}, avgATP=${before.avgEnergy.toFixed(4)}`,
              `- After:  total=${after.total}, healthy=${after.healthy}, avgATP=${after.avgEnergy.toFixed(4)}`,
            ].join('\n'),
          };
        }

        if (verb === 'fork') {
          const [newBranch, ...labelParts] = args;
          if (!newBranch) return { kind: 'error', text: '用法：/spore fork <newBranch> [label]' };
          const clean = newBranch.trim();
          const { branch } = engine.forkBranch(branchId, clean, labelParts.join(' ').trim());
          branchParents.set(clean, branchId);
          sessionBranches.set(sid, clean);
          invalidateL0({ sessionId: sid });
          latestRecallPrompt.delete(sid);
          return { kind: 'success', text: `Forked \`${branch.branch_id}\` from \`${branchId}\` (O(1) COW) and switched session to it.` };
        }

        if (verb === 'discard') {
          const [target] = args;
          if (!target) return { kind: 'error', text: '用法：/spore discard <branch>' };
          const clean = target.trim();
          if (clean === config.defaultBranch || clean === 'main') {
            return { kind: 'error', text: '不能丢弃主分支 `main`。' };
          }
          const parentBranch = branchParents.get(clean) ?? config.defaultBranch;
          engine.discardBranch(clean);
          branchParents.delete(clean);
          clearIdleSleep(clean);
          pendingEpisodicCount.delete(clean);
          recentNodesByBranch.delete(clean);
          for (const [s, b] of sessionBranches.entries()) {
            if (b === clean) {
              sessionBranches.set(s, parentBranch);
              invalidateL0({ sessionId: s });
              latestRecallPrompt.delete(s);
            }
          }
          invalidateL0({ branchId: clean });
          return { kind: 'success', text: `Discarded branch \`${clean}\` and reverted active sessions to \`${parentBranch}\`.` };
        }

        if (verb === 'scope') {
          const sub = args[0]?.trim().toLowerCase();
          if (sub === 'stop') {
            const stopped = await stopScope();
            return { kind: 'success', text: stopped ? 'Darkroom Scope stopped.' : 'Darkroom Scope is not running.' };
          }
          let reqPort;
          if (sub !== undefined && sub !== '') {
            reqPort = Number(sub);
            if (!Number.isInteger(reqPort) || reqPort < 0 || reqPort > 65535) {
              return { kind: 'error', text: '端口必须是 0-65535 的整数。' };
            }
          }
          const info = await startScope(reqPort);
          return {
            kind: 'success',
            text: info.reused ? `Darkroom Scope already running at ${info.url}` : `Darkroom Scope started at ${info.url}`,
          };
        }

        if (verb === 'snapshot') {
          if (config.database === ':memory:') {
            return { kind: 'error', text: '内存数据库不支持文件快照。' };
          }
          const dest = args[0]?.trim() || `${config.database}.${Date.now()}.bak`;
          const saved = engine.snapshot(dest);
          return { kind: 'success', text: `Snapshot saved safely via VACUUM INTO: \`${saved}\`` };
        }

        return { kind: 'error', text: `未知子命令 \`${verb}\`，使用 /spore help 查看用法。` };
      } catch (err) {
        return { kind: 'error', text: sanitizeText(err?.message ?? '命令执行失败', 400) };
      }
    },
  }));

  // ---- 6. Idempotent Disposal ---------------------------------------------
  const stop = async () => {
    if (disposePromise) return disposePromise;
    disposed = true;
    disposePromise = (async () => {
      for (const timer of idleSleepTimers.values()) clearTimeout(timer);
      idleSleepTimers.clear();
      for (const d of disposers.splice(0).reverse()) {
        if (typeof d === 'function') {
          try { d(); } catch { /* ignore */ }
        }
      }
      await Promise.allSettled([...pendingJobs]);
      await stopScope();
      engine.close();
    })();
    return disposePromise;
  };

  if (typeof ctx.on === 'function') {
    ctx.on('dispose', () => { void stop(); });
  }

  return Object.assign(stop, {
    engine,
    stop,
    config,
    getBranch,
    getLatestRecall: (sid) => latestRecallPrompt.get(sid) ?? '',
    getScopeServer: () => scopeServer,
    invalidateL0,
    flushTurn,
  });
}
