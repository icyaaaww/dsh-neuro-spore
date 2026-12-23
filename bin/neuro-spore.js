#!/usr/bin/env node
/**
 * neuro-spore CLI:
 *   neuro-spore mcp [--db ./.neuro.spore] [--branch main]
 *   neuro-spore scope [--db ./.neuro.spore] [--host 127.0.0.1] [--port 3721]
 *   neuro-spore status [--db ./.neuro.spore] [--branch main]
 *   neuro-spore demo [--db ./.neuro.spore] [--port 3721] [--no-serve]
 */

import { NeuroSporeEngine } from '../src/core/engine.js';
import { startMcpStdioServer } from '../src/mcp/server.js';
import { createScopeServer } from '../src/scope/server.js';

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

function printHelp() {
  console.log([
    'Neuro-Spore CLI (v0.1.0)',
    '',
    'Usage:',
    '  neuro-spore mcp    [--db ./.neuro.spore] [--branch main]',
    '  neuro-spore scope  [--db ./.neuro.spore] [--host 127.0.0.1] [--port 3721]',
    '  neuro-spore status [--db ./.neuro.spore] [--branch main]',
    '  neuro-spore demo   [--db ./.neuro.spore] [--port 3721] [--no-serve]',
  ].join('\n'));
}

async function seedDemo(engine) {
  const nAuth = (await engine.absorb({
    branchId: 'main',
    kind: 'axiom',
    content: '认证服务必须使用 JWT RS256 签名，密钥文件位于 src/auth/jwt.ts',
    anchors: ['src/auth/jwt.ts'],
    confidence: 0.98,
  })).node;

  const nAxios = (await engine.absorb({
    branchId: 'main',
    kind: 'semantic',
    content: 'HTTP 客户端统一使用 axios 实例发起请求 src/http/client.ts',
    anchors: ['src/http/client.ts'],
    confidence: 0.92,
  })).node;

  await engine.absorb({
    branchId: 'main',
    kind: 'semantic',
    content: 'axios 拦截器统一注入 Authorization Bearer Header',
    derivedFrom: [nAxios.id],
    anchors: ['src/http/client.ts'],
    confidence: 0.88,
  });

  await engine.absorb({
    branchId: 'main',
    kind: 'semantic',
    content: '所有业务请求超时设为 timeout=5000 并依赖 axios 重试中间件',
    derivedFrom: [nAxios.id],
    anchors: ['src/http/client.ts'],
    confidence: 0.85,
  });

  const nOrder = (await engine.absorb({
    branchId: 'main',
    kind: 'episodic',
    content: 'OrderCheckout 扣减库存时出现超卖竞态异常 src/orders/checkout.ts',
    anchors: ['src/orders/checkout.ts'],
    confidence: 0.84,
  })).node;

  const nLock = (await engine.absorb({
    branchId: 'main',
    kind: 'semantic',
    content: 'RedisLockPool 分布式并发锁上限为 16，超时必须显式释放避免死锁',
    anchors: ['src/infra/redis-lock.ts'],
    confidence: 0.94,
  })).node;

  // Hebbian co-activation from joint debugging session
  engine.wireCoActivation('main', [nOrder.id, nLock.id], 0.85);
  engine.wireCoActivation('main', [nAuth.id, nOrder.id], 0.45);

  // Trigger refactor conflict Self-Heal Wave
  await engine.absorb({
    branchId: 'main',
    kind: 'axiom',
    content: '架构重构决定：不再使用 axios，全面迁移到原生 fetch API src/http/client.ts',
    anchors: ['src/http/client.ts'],
    confidence: 0.99,
  });

  // Trigger one live recall trace for Scope animation
  engine.recall({ branchId: 'main', query: 'OrderCheckout 超卖怎么排查', persistTrace: true });

  // Create COW experimental branch
  try {
    engine.forkBranch('main', 'exp-refactor', '实验分支：评估新缓存策略');
    await engine.absorb({
      branchId: 'exp-refactor',
      kind: 'episodic',
      content: '实验记录：尝试禁用 RedisLockPool 改用本地 Map 锁',
      detectConflict: false,
    });
  } catch {
    // branch already exists
  }
}

async function main() {
  const { flags, positional } = parseFlags(process.argv.slice(2));
  const cmd = positional[0] || 'help';
  const dbPath = typeof flags.db === 'string' ? flags.db : './.neuro.spore';
  const branch = typeof flags.branch === 'string' ? flags.branch : 'main';

  if (cmd === 'help' || flags.help) {
    printHelp();
    return;
  }

  if (cmd === 'mcp') {
    const server = startMcpStdioServer({ dbPath, defaultBranch: branch });
    process.on('SIGINT', async () => {
      await server.stop();
      process.exit(0);
    });
    process.on('SIGTERM', async () => {
      await server.stop();
      process.exit(0);
    });
    return;
  }

  if (cmd === 'status') {
    const engine = new NeuroSporeEngine({ dbPath });
    try {
      console.log(JSON.stringify(engine.status(branch), null, 2));
    } finally {
      engine.close();
    }
    return;
  }

  if (cmd === 'scope' || cmd === 'demo') {
    const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
    const port = flags.port !== undefined ? Number(flags.port) : 3721;
    const engine = new NeuroSporeEngine({ dbPath });
    if (cmd === 'demo') {
      await seedDemo(engine);
      const st = engine.status('main');
      console.log(`Seeded demo brain at ${dbPath}: ${st.total} nodes, ${st.lobeCount} GNG lobes, ${st.edgeCount} synapses, ${st.stressed} stressed.`);
      if (flags['no-serve']) {
        engine.close();
        return;
      }
    }
    const scope = createScopeServer(engine, { host, port });
    const info = await scope.start();
    console.log(`Neuro-Spore Darkroom Scope running at ${info.url} (db: ${dbPath})`);
    const shutdown = async () => {
      await scope.stop();
      engine.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err?.stack || err);
  process.exit(1);
});
