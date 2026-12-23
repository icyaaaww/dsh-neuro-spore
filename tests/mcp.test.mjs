import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { NeuroSporeEngine } from '../src/core/engine.js';
import { createMcpHandler, startMcpStdioServer } from '../src/mcp/server.js';

test('MCP JSON-RPC 2.0 protocol exposes 4 tools + dynamic branch resource', async () => {
  const engine = new NeuroSporeEngine({ dbPath: ':memory:' });
  const handler = createMcpHandler(engine);
  try {
    const init = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
    assert.equal(init.result.serverInfo.name, 'neuro-spore');

    const toolsRes = await handler.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = toolsRes.result.tools.map((t) => t.name);
    assert.deepEqual(names, ['spore_recall', 'spore_absorb', 'spore_heal', 'spore_fork']);

    const abs = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'spore_absorb',
        arguments: { facts: ['后端接口统一使用 Fastify 框架'], kind: 'axiom' },
      },
    });
    assert.match(abs.result.content[0].text, /Absorbed 1 node/);

    const rec = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'spore_recall', arguments: { query: 'Fastify' } },
    });
    assert.match(rec.result.content[0].text, /Fastify/);

    const resList = await handler.handleMessage({ jsonrpc: '2.0', id: 5, method: 'resources/list' });
    assert.equal(resList.result.resources[0].uri, 'spore://branch/current');

    const resRead = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'resources/read',
      params: { uri: 'spore://branch/current' },
    });
    const parsed = JSON.parse(resRead.result.contents[0].text);
    assert.equal(parsed.branch, 'main');
    assert.ok(parsed.axioms.length >= 1);

    const fk = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'spore_fork', arguments: { to_branch: 'feat-mcp' } },
    });
    assert.match(fk.result.content[0].text, /Forked feat-mcp/);
    assert.equal(handler.getActiveBranch(), 'feat-mcp');
  } finally {
    engine.close();
  }
});

test('Shared .neuro.spore file works across DSH engine and MCP stdio server', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neuro-spore-shared-'));
  const dbPath = join(dir, '.neuro.spore');
  const dshEngine = new NeuroSporeEngine({ dbPath });
  const input = new PassThrough();
  const output = new PassThrough();
  let mcp;
  try {
    // DSH writes backend constraint
    await dshEngine.absorb({
      branchId: 'main',
      kind: 'axiom',
      content: 'SHARED_BRAIN_RULE: 认证 Token 必须通过 HttpOnly Cookie 传递',
    });

    // Cursor / Claude Code connects to same .neuro.spore over MCP stdio
    mcp = startMcpStdioServer({ dbPath, input, output });
    const linePromise = new Promise((resolve) => {
      let buf = '';
      output.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const idx = buf.indexOf('\n');
        if (idx !== -1) resolve(JSON.parse(buf.slice(0, idx)));
      });
    });

    input.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: { name: 'spore_recall', arguments: { query: 'SHARED_BRAIN_RULE Cookie' } },
    })}\n`);

    const reply = await linePromise;
    assert.equal(reply.id, 99);
    assert.match(reply.result.content[0].text, /HttpOnly Cookie/);
  } finally {
    if (mcp) await mcp.stop();
    dshEngine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
