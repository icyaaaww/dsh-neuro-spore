/**
 * Darkroom Scope HTTP + SSE server (zero runtime dependencies).
 * Provides live firing traces, graph snapshot, GNG lobe view, REM sleep, COW fork/discard,
 * and 1-click Lobotomy excision (`DELETE /api/nodes/:id`).
 */

import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = join(__dirname, 'public', 'index.html');

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

export function createScopeServer(engine, { host = '127.0.0.1', port = 3721 } = {}) {
  const sseClients = new Set();
  let server = null;
  let unsubscribeEngine = null;
  let actualPort = port;
  let url = `http://${host}:${port}`;

  const broadcastSse = (evt) => {
    const payload = `event: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const handleRequest = async (req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || `${host}:${actualPort}`}`);
    const pathname = parsedUrl.pathname;
    const method = req.method || 'GET';

    try {
      // Static HTML
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end(html);
        return;
      }

      // Live SSE stream
      if (method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      if (method === 'GET' && pathname === '/api/status') {
        const branch = parsedUrl.searchParams.get('branch') || 'main';
        sendJson(res, 200, engine.status(branch));
        return;
      }

      if (method === 'GET' && pathname === '/api/branches') {
        sendJson(res, 200, { branches: engine.store.listBranches() });
        return;
      }

      if (method === 'GET' && pathname === '/api/graph') {
        const branch = parsedUrl.searchParams.get('branch') || 'main';
        sendJson(res, 200, engine.getGraph(branch));
        return;
      }

      if (method === 'POST' && pathname === '/api/recall') {
        const body = await readJsonBody(req);
        const branchId = body.branch || 'main';
        const query = String(body.query || '').trim();
        if (!query) return sendJson(res, 400, { error: 'query is required' });
        const result = engine.recall({
          branchId,
          query,
          tokenBudget: Number(body.tokenBudget) > 0 ? Number(body.tokenBudget) : 750,
          persistTrace: true,
        });
        sendJson(res, 200, {
          branchId: result.branchId,
          query: result.query,
          promptText: result.promptText,
          tokensUsed: result.tokensUsed,
          latencyMs: result.latencyMs,
          trace: result.trace,
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/absorb') {
        const body = await readJsonBody(req);
        const content = String(body.content || body.facts || '').trim();
        if (!content) return sendJson(res, 400, { error: 'content is required' });
        const resAbsorb = await engine.absorb({
          branchId: body.branch || 'main',
          kind: ['episodic', 'semantic', 'axiom'].includes(body.kind) ? body.kind : 'episodic',
          content,
          derivedFrom: Array.isArray(body.derivedFrom) ? body.derivedFrom : [],
          anchors: Array.isArray(body.anchors) ? body.anchors : [],
        });
        sendJson(res, 200, resAbsorb);
        return;
      }

      if (method === 'POST' && pathname === '/api/heal') {
        const body = await readJsonBody(req);
        const nodeId = String(body.nodeId || '').trim();
        const correction = String(body.correction || '').trim();
        if (!nodeId || !correction) return sendJson(res, 400, { error: 'nodeId and correction are required' });
        const resHeal = await engine.heal({
          branchId: body.branch || 'main',
          nodeId,
          correction,
        });
        sendJson(res, 200, resHeal);
        return;
      }

      if (method === 'DELETE' && pathname.startsWith('/api/nodes/')) {
        const nodeId = decodeURIComponent(pathname.slice('/api/nodes/'.length));
        const branchId = parsedUrl.searchParams.get('branch') || 'main';
        if (!nodeId) return sendJson(res, 400, { error: 'node id required' });
        const excised = engine.exciseNode(branchId, nodeId);
        if (!excised.excised) return sendJson(res, 404, { error: `Node not found: ${nodeId}` });
        sendJson(res, 200, excised);
        return;
      }

      if (method === 'POST' && pathname === '/api/sleep') {
        const body = await readJsonBody(req);
        const sleepRes = await engine.sleep(body.branch || 'main');
        sendJson(res, 200, sleepRes);
        return;
      }

      if (method === 'POST' && pathname === '/api/fork') {
        const body = await readJsonBody(req);
        const fromBranch = body.fromBranch || 'main';
        const toBranch = String(body.toBranch || '').trim();
        if (!toBranch) return sendJson(res, 400, { error: 'toBranch is required' });
        const forked = engine.forkBranch(fromBranch, toBranch, body.label || '');
        sendJson(res, 200, forked);
        return;
      }

      if (method === 'POST' && pathname === '/api/discard') {
        const body = await readJsonBody(req);
        const branch = String(body.branch || '').trim();
        if (!branch) return sendJson(res, 400, { error: 'branch is required' });
        const discarded = engine.discardBranch(branch);
        sendJson(res, 200, discarded);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, { error: String(err?.message || err) });
    }
  };

  return {
    get host() { return host; },
    get port() { return actualPort; },
    get url() { return url; },

    start() {
      return new Promise((resolveStart, rejectStart) => {
        server = http.createServer((req, res) => { void handleRequest(req, res); });
        unsubscribeEngine = engine.on(broadcastSse);
        server.on('error', rejectStart);
        server.listen(port, host, () => {
          const addr = server.address();
          actualPort = typeof addr === 'object' && addr ? addr.port : port;
          url = `http://${host}:${actualPort}`;
          resolveStart({ url, host, port: actualPort });
        });
      });
    },

    stop() {
      return new Promise((resolveStop) => {
        if (unsubscribeEngine) {
          unsubscribeEngine();
          unsubscribeEngine = null;
        }
        for (const res of sseClients) {
          try { res.end(); } catch { /* ignore */ }
        }
        sseClients.clear();
        if (!server) return resolveStop();
        const s = server;
        server = null;
        if (typeof s.closeAllConnections === 'function') s.closeAllConnections();
        s.close(() => resolveStop());
      });
    },
  };
}
