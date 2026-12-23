import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const UNPACKED_MANIFEST = 'D:\\dshh\\resources\\app\\dsh\\package.json';
const ASAR_MANIFEST = 'D:\\dshh\\resources\\app.asar\\dsh\\package.json';
const ELECTRON_EXE = 'D:\\dshh\\DeepSeek Harness.exe';

function detectLocalDsh() {
  if (process.env.DSH_TEST_PACKAGE && existsSync(process.env.DSH_TEST_PACKAGE)) {
    return { manifest: resolve(process.env.DSH_TEST_PACKAGE), needsElectron: false };
  }
  if (existsSync(UNPACKED_MANIFEST)) {
    return { manifest: UNPACKED_MANIFEST, needsElectron: false };
  }
  if (process.versions.electron && existsSync(ASAR_MANIFEST)) {
    return { manifest: ASAR_MANIFEST, needsElectron: false };
  }
  if (existsSync(ELECTRON_EXE)) {
    return { manifest: ASAR_MANIFEST, needsElectron: true };
  }
  return null;
}

const detected = detectLocalDsh();

async function loadDshHost(manifest) {
  const manifestPath = resolve(manifest);
  const req = createRequire(manifestPath);
  const version = JSON.parse(readFileSync(manifestPath, 'utf8')).version;
  const load = (pkgName) => import(pathToFileURL(req.resolve(`@deepseek-ai/${pkgName}`)).href);
  const tryLoad = async (pkgName) => {
    try { return await load(pkgName); } catch { return null; }
  };

  const sessionStoreMod = await tryLoad('dsh-session-store');
  const sessionMod = await load('dsh-session');
  const isV030 = Boolean(sessionStoreMod?.SessionStore && typeof sessionMod.SessionStore !== 'function');

  const mount = async (ctx, plugin, config) => {
    if (isV030) {
      const fiber = config === undefined ? ctx.plugin(plugin) : ctx.plugin(plugin, config);
      await fiber.await();
      return fiber;
    }
    if (typeof plugin === 'function' && plugin.prototype?.constructor === plugin) {
      return config === undefined ? new plugin(ctx) : new plugin(ctx, config);
    }
    if (typeof plugin?.apply === 'function') {
      return config === undefined ? plugin.apply(ctx) : plugin.apply(ctx, config);
    }
    const fiber = config === undefined ? ctx.plugin(plugin) : ctx.plugin(plugin, config);
    await (fiber.await ? fiber.await() : fiber.inertia);
    return fiber;
  };

  const mountSessionCore = async (ctx) => {
    if (isV030) {
      const { PersistedSessionDataService } = await load('dsh-session-data-persisted');
      await mount(ctx, PersistedSessionDataService);
      await mount(ctx, sessionStoreMod.SessionStore);
    } else {
      new sessionMod.SessionStore(ctx);
    }
    const { SessionProjectionRegistry } = await load('dsh-session-projection');
    await mount(ctx, SessionProjectionRegistry);
  };

  const mountTools = async (ctx) => {
    const toolsMod = await load('dsh-tools');
    const ToolsCtor = toolsMod.ToolsService ?? toolsMod.ToolRuntime;
    await mount(ctx, ToolsCtor);
    if (isV030) {
      const nativeRegistry = await load('dsh-tool-registry-native');
      await mount(ctx, nativeRegistry);
    }
    return ctx.get('tools');
  };

  const mountAgentLoop = async (ctx, { maxParallelToolCalls = 1 } = {}) => {
    const { AgentLoop } = await load('dsh-agent-loop');
    if (isV030) {
      await mount(ctx, AgentLoop, { maxParallelToolCalls });
    } else {
      new AgentLoop(ctx, { agents: [], maxParallelToolCalls: { get: () => maxParallelToolCalls } });
    }
  };

  const invokeTool = async (tools, { callId, name, args, agent, signal }) => {
    if (isV030) {
      const batch = await tools.execute({
        calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }],
        agent,
        signal,
      });
      return batch.results[0].result;
    }
    return tools.execute({ callId, name, arguments: args, agent, signal });
  };

  const settle = async () => {
    if (!isV030) await new Promise((done) => setImmediate(done));
  };

  return { version, isV030, load, mount, mountSessionCore, mountTools, mountAgentLoop, invokeTool, settle };
}

test('real local DSH host integration (dual 0.2.1 / 0.3.0 Cordis kernel)', {
  skip: !detected ? 'No local DSH installation found' : false,
  timeout: 60_000,
}, async () => {
  if (detected.needsElectron) {
    const nodeCmd = 'D:\\dshh\\resources\\runtime\\bin\\node.cmd';
    const childEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      DSH_DESKTOP_NODE_EXECUTABLE: ELECTRON_EXE,
    };
    delete childEnv.NODE_TEST_CONTEXT;
    const child = spawnSync(
      'cmd.exe',
      ['/c', nodeCmd, '--test', '--test-reporter=spec', __filename],
      {
        env: childEnv,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 55_000,
      }
    );
    assert.equal(child.status, 0, `Electron DSH host test failed:\nSTDOUT:\n${child.stdout}\nSTDERR:\n${child.stderr}`);
    assert.match(child.stdout, /pass\s+1/i);
    assert.doesNotMatch(child.stdout, /skipped\s+[1-9]/i);
    return;
  }

  const plugin = await import('../index.js');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const host = await loadDshHost(detected.manifest);
  const { load, version: hostVersion } = host;

  const { Context } = await load('cordis');
  const { AgentRegistry } = await load('dsh-agent');
  const { SystemPrompt } = await load('dsh-system-prompt');
  const { CommandRuntime } = await load('dsh-commands');
  const { LlmRuntime, LlmAdapter } = await load('dsh-llm');
  const { evaluatePluginCompatibility } = await load('dsh-app-boot');

  // 1. engines.dsh compatibility check
  assert.equal(evaluatePluginCompatibility(pkg, {}, hostVersion), undefined, `dsh-neuro-spore must be compatible with ${hostVersion}`);
  assert.equal(evaluatePluginCompatibility(pkg, {}, '0.2.1-rc.2'), undefined);
  assert.equal(evaluatePluginCompatibility(pkg, {}, '0.3.0-rc.2'), undefined);
  assert.notEqual(evaluatePluginCompatibility(pkg, {}, '0.2.0-rc.2'), undefined);

  const ctx = new Context();
  const dir = mkdtempSync(join(tmpdir(), 'dsh-neuro-spore-host-'));
  let parent;
  let handle;

  try {
    await host.mountSessionCore(ctx);
    await host.mount(ctx, SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false });
    const tools = await host.mountTools(ctx);
    await host.mount(ctx, CommandRuntime);
    const commands = ctx.get('commands');
    const systemPrompt = ctx.get('systemPrompt');

    const wrappedPlugin = {
      ...plugin,
      apply(context, config) {
        handle = plugin.apply(context, config);
        return handle;
      },
    };
    const fiber = ctx.plugin(wrappedPlugin, {
      database: ':memory:',
      profile: 'host-test',
      autoSleep: false,
    });
    await fiber.await();

    assert.ok(handle, 'plugin handle should be assigned');
    for (const toolName of ['spore_recall', 'spore_absorb', 'spore_heal', 'spore_fork']) {
      assert.ok(tools.get(toolName), `${toolName} must be registered`);
    }

    await host.mount(ctx, LlmRuntime);
    const llm = ctx.get('llm');
    class StubAdapter extends LlmAdapter {
      async *stream() {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: 'ok' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
    llm.registerAdapter(['fixture'], new StubAdapter());
    await host.mount(ctx, AgentRegistry);
    const agents = ctx.get('agents');
    await host.mountAgentLoop(ctx, { maxParallelToolCalls: 1 });
    await host.settle();

    parent = await agents.create({
      sessionId: 'neuro-spore-host-sess',
      meta: { cwd: dir },
      agentOptions: { provider: 'fixture', model: 'fixture' },
    });

    const runCmd = async (text) => {
      const res = await commands.execute(parent.agent, text, [], new AbortController().signal);
      return res.result;
    };

    // 2. /spore absorb + /spore status
    const addAx = await runCmd('/spore absorb 生产环境必须使用 PostgreSQL 16 --axiom --file src/db/pool.ts');
    assert.equal(addAx.kind, 'success');
    const addEp = await runCmd('/spore absorb 排查出 PostgreSQL 连接池最大数量应设为 20');
    assert.equal(addEp.kind, 'success');

    const statusRes = await runCmd('/spore status');
    assert.equal(statusRes.kind, 'success');
    assert.match(statusRes.text, /Nodes:\s*2/);
    assert.match(statusRes.text, /GNG Lobes:/);

    // 3. SystemPrompt includes frozen L0
    if (typeof systemPrompt?.render === 'function') {
      const rendered = systemPrompt.render({ agent: parent.agent });
      const text = typeof rendered === 'string' ? rendered : JSON.stringify(rendered);
      assert.match(text, /PostgreSQL 16/);
    } else if (typeof systemPrompt?.assemble === 'function') {
      const rendered = await systemPrompt.assemble({ agent: parent.agent });
      const text = typeof rendered === 'string' ? rendered : JSON.stringify(rendered);
      assert.match(text, /PostgreSQL 16/);
    }

    // 4. spore_recall through real tools.execute
    const recallResult = await host.invokeTool(tools, {
      callId: 'call-spore-1',
      name: 'spore_recall',
      args: { query: 'PostgreSQL 连接池' },
      agent: parent.agent,
      signal: new AbortController().signal,
    });
    const recallText = typeof recallResult === 'string' ? recallResult : JSON.stringify(recallResult);
    assert.match(recallText, /PostgreSQL/);

    // 5. COW fork & discard isolation
    const forkRes = await runCmd('/spore fork exp-host 宿主实验');
    assert.equal(forkRes.kind, 'success');
    assert.equal(handle.getBranch('neuro-spore-host-sess'), 'exp-host');
    await runCmd('/spore absorb 分支隔离节点 HOST_SPORE_999');
    assert.match((await runCmd('/spore recall HOST_SPORE_999')).text, /HOST_SPORE_999/);
    await runCmd('/spore discard exp-host');
    assert.equal(handle.getBranch('neuro-spore-host-sess'), 'main');
    assert.doesNotMatch((await runCmd('/spore recall HOST_SPORE_999')).text, /HOST_SPORE_999/);

    // 6. Clean dispose unregisters tools
    await fiber.dispose();
    await handle.stop();
    assert.equal(tools.get('spore_recall'), undefined, 'spore_recall must be removed after dispose');
  } finally {
    await parent?.dispose?.();
    await ctx.fiber.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
