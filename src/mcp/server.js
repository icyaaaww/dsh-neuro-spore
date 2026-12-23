/**
 * Zero-dependency MCP stdio JSON-RPC 2.0 server for Neuro-Spore.
 * Exposes 4 tools (`spore_recall`, `spore_absorb`, `spore_heal`, `spore_fork`)
 * and 1 dynamic resource (`spore://branch/current`) backed by a shared `.neuro.spore` SQLite file.
 *
 * CRITICAL: stdout carries strictly newline-delimited JSON-RPC messages. Never log to stdout.
 */

import readline from 'node:readline';
import { NeuroSporeEngine } from '../core/engine.js';

const SERVER_INFO = {
  name: 'neuro-spore',
  version: '0.1.0',
};

const TOOL_DEFS = [
  {
    name: 'spore_recall',
    description: 'Run GNG mycelium lobe lookup + 2-hop spreading activation recall from the project .neuro.spore brain.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Query or keywords to recall' },
        branch: { type: 'string', description: 'Optional COW branch name' },
        tokenBudget: { type: 'number', description: 'Optional token budget (default 750)' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'spore_absorb',
    description: 'Absorb new facts, decisions, or debugging lessons; updates GNG topology, Hebbian links, and triggers Self-Heal wave on conflict.',
    inputSchema: {
      type: 'object',
      properties: {
        facts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of fact strings to absorb (put a single fact in a 1-element array)',
        },
        kind: { type: 'string', enum: ['episodic', 'semantic', 'axiom'] },
        derived_from: { type: 'array', items: { type: 'string' } },
        anchors: { type: 'array', items: { type: 'string' } },
        branch: { type: 'string' },
      },
      required: ['facts'],
      additionalProperties: false,
    },
  },
  {
    name: 'spore_heal',
    description: 'Heal an outdated memory node and broadcast a 2-hop stressed warning wave along derived_from edges.',
    inputSchema: {
      type: 'object',
      properties: {
        node_id: { type: 'string', description: 'ID of outdated node' },
        correction: { type: 'string', description: 'Corrected principle/fact' },
        branch: { type: 'string' },
      },
      required: ['node_id', 'correction'],
      additionalProperties: false,
    },
  },
  {
    name: 'spore_fork',
    description: 'O(1) Copy-on-Write branch fork in the shared .neuro.spore brain (pairs cleanly with Git branches).',
    inputSchema: {
      type: 'object',
      properties: {
        from_branch: { type: 'string', description: 'Parent branch (default active branch)' },
        to_branch: { type: 'string', description: 'New child branch name' },
        label: { type: 'string' },
      },
      required: ['to_branch'],
      additionalProperties: false,
    },
  },
];

const RESOURCE_URI = 'spore://branch/current';

/**
 * Create a pure JSON-RPC request handler bound to a NeuroSporeEngine.
 * Useful both for stdio transport and direct unit testing.
 */
export function createMcpHandler(engine, { defaultBranch = 'main' } = {}) {
  let activeBranch = defaultBranch;

  const buildResourceContent = () => {
    const status = engine.status(activeBranch);
    const nodes = engine.store.getNodes(activeBranch, { includeArchived: false, includeQuarantined: false });
    const axioms = nodes.filter((n) => n.kind === 'axiom' && n.status === 'healthy');
    const semantics = nodes.filter((n) => n.kind === 'semantic' && n.status === 'healthy');
    const stressed = nodes.filter((n) => n.status === 'stressed');
    return JSON.stringify({
      branch: activeBranch,
      status,
      axioms: axioms.map((n) => ({ id: n.id, content: n.content })),
      semantics: semantics.slice(0, 12).map((n) => ({ id: n.id, content: n.content, confidence: n.confidence })),
      stressed: stressed.slice(0, 10).map((n) => ({ id: n.id, content: n.content, reason: n.stressReason })),
    }, null, 2);
  };

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const { id, method, params } = msg;
    const hasId = id !== undefined && id !== null;

    const ok = (result) => (hasId ? { jsonrpc: '2.0', id, result } : null);
    const err = (code, message) => (hasId ? { jsonrpc: '2.0', id, error: { code, message } } : null);

    try {
      if (method === 'initialize') {
        const protocolVersion = typeof params?.protocolVersion === 'string'
          ? params.protocolVersion
          : '2024-11-05';
        return ok({
          protocolVersion,
          capabilities: {
            tools: {},
            resources: {},
          },
          serverInfo: SERVER_INFO,
        });
      }
      if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
        return null;
      }
      if (method === 'ping') {
        return ok({});
      }
      if (method === 'tools/list') {
        return ok({ tools: TOOL_DEFS });
      }
      if (method === 'resources/list') {
        return ok({
          resources: [{
            uri: RESOURCE_URI,
            name: 'Current Neuro-Spore Branch',
            description: 'Live status, active axioms, distilled semantic principles, and stressed warnings for the current branch.',
            mimeType: 'application/json',
          }],
        });
      }
      if (method === 'resources/read') {
        const uri = params?.uri;
        if (uri !== RESOURCE_URI) return err(-32002, `Resource not found: ${uri}`);
        return ok({
          contents: [{
            uri: RESOURCE_URI,
            mimeType: 'application/json',
            text: buildResourceContent(),
          }],
        });
      }
      if (method === 'tools/call') {
        const toolName = params?.name;
        const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        const branchId = (typeof args.branch === 'string' && args.branch.trim())
          ? args.branch.trim()
          : activeBranch;

        if (toolName === 'spore_recall') {
          const query = String(args.query ?? '').trim();
          if (!query) return err(-32602, 'query must be a non-empty string');
          const result = engine.recall({
            branchId,
            query,
            tokenBudget: Number(args.tokenBudget) > 0 ? Number(args.tokenBudget) : 750,
            persistTrace: true,
          });
          const text = result.promptText || 'No matching Neuro-Spore memories found.';
          return ok({
            content: [{ type: 'text', text }],
            isError: false,
          });
        }

        if (toolName === 'spore_absorb') {
          const rawFacts = Array.isArray(args.facts) ? args.facts : [args.facts];
          const items = rawFacts.map((s) => String(s ?? '').trim()).filter(Boolean);
          if (items.length === 0) return err(-32602, 'facts must contain at least one non-empty string');
          const kind = ['episodic', 'semantic', 'axiom'].includes(args.kind) ? args.kind : 'episodic';
          const created = [];
          const alerts = [];
          for (const content of items) {
            const res = await engine.absorb({
              branchId,
              kind,
              content,
              derivedFrom: Array.isArray(args.derived_from) ? args.derived_from : [],
              anchors: Array.isArray(args.anchors) ? args.anchors : [],
            });
            created.push(res.node);
            if (res.healAlert) alerts.push(res.healAlert);
          }
          if (created.length >= 2) {
            engine.wireCoActivation(branchId, created.map((n) => n.id), 0.32);
          }
          const lines = created.map((n) => `- ${n.id} (${n.kind}): ${n.content}`);
          if (alerts.length > 0) {
            lines.push(`Self-Heal Wave: quarantined ${alerts.reduce((s, a) => s + a.quarantinedIds.length, 0)}, stressed ${alerts.reduce((s, a) => s + a.stressedIds.length, 0)}`);
          }
          return ok({
            content: [{ type: 'text', text: `Absorbed ${created.length} node(s) on ${branchId}:\n${lines.join('\n')}` }],
            isError: false,
          });
        }

        if (toolName === 'spore_heal') {
          const nodeId = String(args.node_id ?? '').trim();
          const correction = String(args.correction ?? '').trim();
          if (!nodeId || !correction) return err(-32602, 'node_id and correction are required');
          const res = await engine.heal({ branchId, nodeId, correction });
          return ok({
            content: [{
              type: 'text',
              text: `Healed ${nodeId} -> ${res.newNode.id} (quarantined: ${res.healAlert.quarantinedIds.length}, stressed: ${res.healAlert.stressedIds.length})`,
            }],
            isError: false,
          });
        }

        if (toolName === 'spore_fork') {
          const parentBranch = (typeof args.from_branch === 'string' && args.from_branch.trim())
            ? args.from_branch.trim()
            : activeBranch;
          const childBranch = String(args.to_branch ?? '').trim();
          if (!childBranch) return err(-32602, 'to_branch is required');
          const { branch } = engine.forkBranch(parentBranch, childBranch, String(args.label ?? ''));
          activeBranch = branch.branch_id;
          return ok({
            content: [{
              type: 'text',
              text: `Forked ${branch.branch_id} from ${parentBranch} (O(1) COW) and set active branch.`,
            }],
            isError: false,
          });
        }

        return err(-32601, `Unknown tool: ${toolName}`);
      }

      if (!hasId) return null;
      return err(-32601, `Method not found: ${method}`);
    } catch (e) {
      return err(-32000, String(e?.message || e));
    }
  }

  return {
    handleMessage,
    getActiveBranch: () => activeBranch,
    setActiveBranch: (b) => { activeBranch = b; },
  };
}

/**
 * Start stdio JSON-RPC 2.0 MCP server backed by `dbPath`.
 */
export function startMcpStdioServer({
  dbPath = './.neuro.spore',
  defaultBranch = 'main',
  embedder = null,
  input = process.stdin,
  output = process.stdout,
} = {}) {
  const engine = new NeuroSporeEngine({ dbPath, embedder });
  const handler = createMcpHandler(engine, { defaultBranch });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });

  const writeJson = (obj) => {
    output.write(`${JSON.stringify(obj)}\n`);
  };

  let chain = Promise.resolve();
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        writeJson({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      const res = await handler.handleMessage(msg);
      if (res) writeJson(res);
    }).catch((e) => {
      process.stderr.write(`[neuro-spore mcp] ${e?.message || e}\n`);
    });
  });

  const stop = async () => {
    rl.close();
    await chain;
    engine.close();
  };

  rl.on('close', () => {
    engine.close();
  });

  return { engine, handler, stop };
}
