import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { NeuroSporeEngine } from '../src/core/engine.js';
import { createScopeServer } from '../src/scope/server.js';

test('Darkroom Scope HTTP + SSE live trace + 1-click Lobotomy excision', async () => {
  const engine = new NeuroSporeEngine({ dbPath: ':memory:' });
  const scope = createScopeServer(engine, { host: '127.0.0.1', port: 0 });
  const { url } = await scope.start();

  try {
    // 1. Serves self-contained darkroom UI
    const htmlRes = await fetch(url);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /NEURO-SPORE/);

    // 2. Absorb root + derived node via API
    const rootRes = await fetch(`${url}/api/absorb`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'semantic', content: '错误接口规范：使用 legacy-rpc 协议' }),
    });
    const rootData = await rootRes.json();
    const rootId = rootData.node.id;

    const childRes = await fetch(`${url}/api/absorb`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'semantic',
        content: '序列化器依赖 legacy-rpc 报文格式',
        derivedFrom: [rootId],
      }),
    });
    const childData = await childRes.json();
    const childId = childData.node.id;

    // 3. Open SSE listener, wait for initial connected frame, and verify live firing event arrives on recall
    let sseReq;
    let sseClosing = false;
    let resolveConnected;
    let resolveReceived;
    let rejectSse;
    const sseConnected = new Promise((res) => { resolveConnected = res; });
    const sseReceived = new Promise((res, rej) => { resolveReceived = res; rejectSse = rej; });
    let sseBuf = '';
    sseReq = http.get(`${url}/api/events`, (res) => {
      resolveConnected();
      res.on('data', (chunk) => {
        sseBuf += chunk.toString('utf8');
        if (sseBuf.includes('event: firing')) {
          sseClosing = true;
          res.destroy();
          sseReq.destroy();
          resolveReceived(sseBuf);
        }
      });
    });
    sseReq.on('error', (err) => {
      if (!sseClosing) rejectSse(err);
    });
    await sseConnected;

    const recallRes = await fetch(`${url}/api/recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'legacy-rpc' }),
    });
    const recallData = await recallRes.json();
    assert.ok(recallData.trace.recalledIds.includes(rootId));
    const ssePayload = await sseReceived;
    assert.match(ssePayload, /event: firing/);

    // 4. 1-click Lobotomy excises rootId and turns childId yellow (stressed)
    const delRes = await fetch(`${url}/api/nodes/${encodeURIComponent(rootId)}?branch=main`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    const delData = await delRes.json();
    assert.equal(delData.excised, true);
    assert.ok(delData.stressedIds.includes(childId));

    const graphRes = await fetch(`${url}/api/graph?branch=main`);
    const graphData = await graphRes.json();
    const childNode = graphData.nodes.find((n) => n.id === childId);
    assert.equal(childNode.status, 'stressed');
  } finally {
    await scope.stop();
    engine.close();
  }
});
