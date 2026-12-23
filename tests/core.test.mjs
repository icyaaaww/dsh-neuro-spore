import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NeuroSporeEngine } from '../src/core/engine.js';

test('GNG mycelium topology grows lobes and locates neighbors', async () => {
  const engine = new NeuroSporeEngine({ dbPath: ':memory:', gng: { splitInterval: 3 } });
  try {
    const samples = [
      'AuthService JWT RS256 签名验证 src/auth/jwt.ts',
      'AuthService 刷新令牌 Rotation 逻辑 src/auth/jwt.ts',
      'AuthService OAuth 回调状态校验 src/auth/oauth.ts',
      'PostgreSQL 连接池最大数量 pool_size=20 src/db/pool.ts',
      'PostgreSQL 慢查询索引优化 B-Tree src/db/index.ts',
      'PostgreSQL 事务隔离级别 Read Committed src/db/tx.ts',
      'RedisLockPool 分布式锁续期看门狗 src/cache/lock.ts',
      'RedisLockPool 并发上限 16 超时释放 src/cache/lock.ts',
      'Vite 前端打包分包策略 vite.config.ts',
      'React 状态管理 Zustand 切片设计 src/ui/store.ts',
    ];
    for (const s of samples) {
      await engine.absorb({ kind: 'semantic', content: s, detectConflict: false });
    }
    const st = engine.status('main');
    assert.ok(st.lobeCount >= 2, `expected >= 2 GNG lobes, got ${st.lobeCount}`);
    const recall = engine.recall({ branchId: 'main', query: 'JWT 令牌校验' });
    assert.ok(recall.trace.activeLobes.length >= 1, 'should report active GNG lobes');
    assert.ok(recall.latencyMs < 25, `recall too slow: ${recall.latencyMs}ms`);
  } finally {
    engine.close();
  }
});

test('Hebbian co-activation recalls zero-overlap implicit cross-module constraint', async () => {
  const engine = new NeuroSporeEngine({ dbPath: ':memory:' });
  try {
    const modA = (await engine.absorb({
      kind: 'episodic',
      content: 'OrderCheckout 扣减库存出现超卖问题',
      anchors: ['src/orders/checkout.ts'],
      detectConflict: false,
    })).node;
    const modB = (await engine.absorb({
      kind: 'semantic',
      content: 'RedisLockPool 并发上限 16 必须显式释放',
      anchors: ['src/infra/redis-lock.ts'],
      detectConflict: false,
    })).node;

    engine.wireCoActivation('main', [modA.id, modB.id], 0.9);

    const recall = engine.recall({ branchId: 'main', query: 'OrderCheckout 超卖排查' });
    const ids = recall.activated.map((a) => a.id);
    assert.ok(ids.includes(modA.id), 'seed module A must be recalled');
    assert.ok(ids.includes(modB.id), 'co-activated module B must be pulled via 2-hop spreading activation');
    assert.ok(recall.trace.hops.some((h) => h.relation === 'co_activated' && h.to === modB.id));
  } finally {
    engine.close();
  }
});

test('Self-Heal Wave quarantines contradicted node and stresses 2-hop derived_from chain', async () => {
  const engine = new NeuroSporeEngine({ dbPath: ':memory:' });
  try {
    const root = (await engine.absorb({
      kind: 'semantic',
      content: 'HTTP 请求统一使用 axios 客户端 src/http/client.ts',
      anchors: ['src/http/client.ts'],
    })).node;
    const hop1 = (await engine.absorb({
      kind: 'semantic',
      content: 'axios 拦截器统一注入 Bearer Token',
      derivedFrom: [root.id],
    })).node;
    const hop2 = (await engine.absorb({
      kind: 'semantic',
      content: '超时重试策略基于 axios-retry timeout=3000',
      derivedFrom: [hop1.id],
    })).node;

    // Scoped exception must NOT nuke global axios rule
    const scopedRes = await engine.absorb({
      kind: 'episodic',
      content: '仅在热循环中临时绕过 axios 改用原生连接',
    });
    assert.equal(scopedRes.healAlert, null, 'scoped exception should not trigger global Self-Heal');
    assert.equal(engine.store.getNode('main', root.id).status, 'healthy');

    // Real refactor decision MUST trigger Self-Heal Wave
    const refactorRes = await engine.absorb({
      kind: 'axiom',
      content: '重构决定：不再使用 axios，全面迁移到原生 fetch API src/http/client.ts',
      anchors: ['src/http/client.ts'],
    });
    assert.ok(refactorRes.healAlert, 'expected Self-Heal alert');
    assert.ok(refactorRes.healAlert.quarantinedIds.includes(root.id));
    assert.ok(refactorRes.healAlert.stressedIds.includes(hop1.id));
    assert.ok(refactorRes.healAlert.stressedIds.includes(hop2.id));
    assert.equal(engine.store.getNode('main', root.id).status, 'quarantined');
    assert.equal(engine.store.getNode('main', hop1.id).status, 'stressed');
    assert.equal(engine.store.getNode('main', hop2.id).status, 'stressed');

    // Authority guardrail: lower-tier episodic/semantic note cannot quarantine an explicit axiom
    const lowerNote = await engine.absorb({
      kind: 'semantic',
      content: '说明：不再使用 axios，全面迁移到原生 fetch API src/http/client.ts',
      anchors: ['src/http/client.ts'],
    });
    assert.equal(lowerNote.healAlert, null, 'same-polarity / lower-tier note must not quarantine axiom');
    assert.equal(engine.store.getNode('main', refactorRes.node.id).status, 'healthy');

    // Same-polarity agreement guardrail: agreeing axiom also does not quarantine existing axiom
    const agreeAx = await engine.absorb({
      kind: 'axiom',
      content: '再次确认：不再使用 axios，统一使用原生 fetch API src/http/client.ts',
      anchors: ['src/http/client.ts'],
    });
    assert.equal(agreeAx.healAlert, null, 'agreeing deprecation axiom must not quarantine existing axiom');
    assert.equal(engine.store.getNode('main', refactorRes.node.id).status, 'healthy');

    // Recall exposes stressed warnings without resurrecting quarantined root
    const recall = engine.recall({ branchId: 'main', query: 'HTTP 请求拦截器和重试' });
    assert.ok(!recall.activated.some((a) => a.id === root.id));
    assert.ok(recall.bands.stressed.length >= 1);
    assert.match(recall.promptText, /已存疑·待核实源码/);
  } finally {
    engine.close();
  }
});

test('Code-anchor invalidation & surgical Lobotomy excision propagate stressed warnings', async () => {
  const engine = new NeuroSporeEngine({ dbPath: ':memory:' });
  try {
    const base = (await engine.absorb({
      kind: 'semantic',
      content: 'JWT 校验逻辑位于 src/auth/jwt.ts',
      anchors: ['src/auth/jwt.ts'],
    })).node;
    const derived = (await engine.absorb({
      kind: 'semantic',
      content: '网关鉴权中间件依赖 JWT 校验结果',
      derivedFrom: [base.id],
    })).node;

    const inv = engine.invalidateAnchor('main', 'src/auth/jwt.ts', 'file modified');
    assert.ok(inv.directIds.includes(base.id));
    assert.ok(inv.downstreamIds.includes(derived.id));
    assert.equal(engine.store.getNode('main', derived.id).status, 'stressed');

    // Lobotomy excises base and keeps derived marked stressed
    const lob = engine.exciseNode('main', base.id);
    assert.equal(lob.excised, true);
    assert.ok(lob.stressedIds.includes(derived.id));
    assert.equal(engine.store.getNode('main', base.id), null);
    assert.match(engine.store.getNode('main', derived.id).stressReason, /手动切除/);
  } finally {
    engine.close();
  }
});

test('ATP exponential decay + REM sleep distillation keeps axioms and compresses episodes', async () => {
  let now = Date.parse('2026-12-23T00:00:00Z');
  const engine = new NeuroSporeEngine({ dbPath: ':memory:', now: () => now });
  try {
    const ax = (await engine.absorb({
      kind: 'axiom',
      content: '生产环境数据库铁律：严禁在主库执行无索引全表扫描',
    })).node;

    for (let i = 0; i < 4; i++) {
      await engine.absorb({
        kind: 'episodic',
        content: `PostgreSQL 查询优化踩坑 #${i}: 连接池超时导致延迟飙升`,
        detectConflict: false,
      });
    }

    // Advance 6 hours (episodes still active for REM distillation)
    now += 6 * 3_600_000;
    const sleepRes = await engine.sleep('main');
    assert.ok(sleepRes.semanticNodes.length >= 1, 'REM sleep should distill semantic principle');

    // Advance 120 hours: axiom remains ATP=1.0, raw episodes archive
    now += 120 * 3_600_000;
    engine.tickDecay('main');
    assert.equal(engine.store.getNode('main', ax.id).energy, 1);
    assert.equal(engine.store.getNode('main', ax.id).status, 'healthy');
  } finally {
    engine.close();
  }
});

test('O(1) COW fork, isolation, FTS5 non-leakage, discard, and WAL-safe VACUUM INTO snapshot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'neuro-spore-core-'));
  const dbPath = join(dir, 'brain.neuro.spore');
  const snapPath = join(dir, 'backup.neuro.spore');
  const engine = new NeuroSporeEngine({ dbPath });
  try {
    const parentNode = (await engine.absorb({
      kind: 'axiom',
      content: '主分支核心规范：使用 pnpm 管理 Monorepo',
    })).node;

    engine.forkBranch('main', 'exp-cow', 'COW isolation test');
    await engine.absorb({
      branchId: 'exp-cow',
      kind: 'episodic',
      content: '实验分支独有节点 SECRET_BRANCH_MARKER_42',
      detectConflict: false,
    });
    // Tombstone parent node ONLY inside child branch
    engine.exciseNode('exp-cow', parentNode.id);

    assert.equal(engine.store.getNode('exp-cow', parentNode.id), null);
    assert.ok(engine.store.getNode('main', parentNode.id), 'main branch must stay untouched');
    assert.ok(engine.recall({ branchId: 'exp-cow', query: 'SECRET_BRANCH_MARKER_42' }).activated.length >= 1);
    assert.equal(engine.recall({ branchId: 'main', query: 'SECRET_BRANCH_MARKER_42' }).activated.length, 0);

    engine.discardBranch('exp-cow');
    assert.throws(() => engine.store.getAncestorChain('exp-cow'));
    assert.ok(engine.store.getNode('main', parentNode.id));

    // WAL-safe snapshot test on Windows path
    const saved = engine.snapshot(snapPath);
    assert.ok(existsSync(saved));
    const checkDb = new DatabaseSync(saved);
    const count = checkDb.prepare('SELECT COUNT(*) AS c FROM nodes').get().c;
    checkDb.close();
    assert.ok(Number(count) >= 1);
  } finally {
    engine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
