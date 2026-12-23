/**
 * Zero-config offline semantic embedder + optional Ollama / OpenAI HTTP / custom tier.
 * Guarantees <1ms synchronous local encoding with automatic fallback.
 */

import {
  EMBEDDING_DIM,
  extractCodeAnchors,
  extractEntities,
  normalizeVec,
  tokenize,
} from './types.js';

function fnv1a(str, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Deterministic 128-dim L2-normalized local semantic hash vector.
 * Combines word tokens, entities, code anchors, and character 3-grams.
 * @param {string} text
 * @param {number} [dim=EMBEDDING_DIM]
 * @returns {Float32Array}
 */
export function localHashEmbed(text, dim = EMBEDDING_DIM) {
  const vec = new Float32Array(dim);
  if (!text) return vec;
  const str = String(text).toLowerCase();

  const addFeature = (feat, weight) => {
    const h1 = fnv1a(feat, 0x811c9dc5);
    const h2 = fnv1a(feat, 0x9e3779b1);
    const idx1 = h1 % dim;
    const sign1 = (h1 & 0x80000000) === 0 ? 1 : -1;
    vec[idx1] += sign1 * weight;

    const idx2 = h2 % dim;
    const sign2 = (h2 & 0x40000000) === 0 ? 1 : -1;
    vec[idx2] += sign2 * weight * 0.5;
  };

  for (const tok of tokenize(str)) addFeature(`t:${tok}`, 1.2);
  for (const ent of extractEntities(text)) addFeature(`e:${ent}`, 2.1);
  for (const anc of extractCodeAnchors(text)) addFeature(`a:${anc}`, 2.4);

  // Character 3-grams capture morphological & CJK similarity robustly
  const compact = str.replace(/\s+/g, ' ').trim();
  const limit = Math.min(compact.length - 2, 160);
  for (let i = 0; i < limit; i++) {
    const tri = compact.slice(i, i + 3);
    if (tri.trim().length < 2) continue;
    addFeature(`g:${tri}`, 0.25);
  }

  return normalizeVec(vec);
}

/**
 * Create an embedder supporting:
 * - default offline `local-hash` (0 deps, <1ms, works air-gapped)
 * - optional `ollama` / `openai` compatible HTTP endpoint with graceful fallback
 * - optional custom function or `{ embed(text), embedSync?(text) }` object
 *
 * @param {object | Function | null} [options]
 */
export function createEmbedder(options = null) {
  if (typeof options === 'function') {
    return {
      mode: 'custom',
      dim: EMBEDDING_DIM,
      embedSync: (text) => localHashEmbed(text, EMBEDDING_DIM),
      async embed(text) {
        try {
          const out = await options(text);
          if (out && out.length > 0) return normalizeVec(out);
        } catch {
          // graceful fallback to local-hash
        }
        return localHashEmbed(text, EMBEDDING_DIM);
      },
    };
  }

  if (options && typeof options.embed === 'function') {
    return {
      mode: options.mode || 'custom',
      dim: Number(options.dim) || EMBEDDING_DIM,
      embedSync: typeof options.embedSync === 'function'
        ? (text) => normalizeVec(options.embedSync(text))
        : (text) => localHashEmbed(text, Number(options.dim) || EMBEDDING_DIM),
      async embed(text) {
        try {
          const out = await options.embed(text);
          if (out && out.length > 0) return normalizeVec(out);
        } catch {
          // fallback
        }
        return localHashEmbed(text, Number(options.dim) || EMBEDDING_DIM);
      },
    };
  }

  const opts = options && typeof options === 'object' ? options : {};
  const dim = Number(opts.dim) || EMBEDDING_DIM;
  const endpoint = typeof opts.endpoint === 'string' && opts.endpoint.trim()
    ? opts.endpoint.trim().replace(/\/+$/, '')
    : null;
  const model = typeof opts.model === 'string' && opts.model.trim()
    ? opts.model.trim()
    : 'bge-small-zh-v1.5';
  const apiKey = typeof opts.apiKey === 'string' ? opts.apiKey.trim() : '';
  const provider = opts.provider || (endpoint?.includes(':11434') ? 'ollama' : 'openai');
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 2500;

  if (!endpoint) {
    return {
      mode: 'local-hash',
      dim,
      embedSync: (text) => localHashEmbed(text, dim),
      async embed(text) {
        return localHashEmbed(text, dim);
      },
    };
  }

  return {
    mode: provider,
    dim,
    endpoint,
    model,
    embedSync: (text) => localHashEmbed(text, dim),
    async embed(text) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        if (provider === 'ollama') {
          const res = await fetch(`${endpoint}/api/embeddings`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ model, prompt: String(text) }),
            signal: controller.signal,
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          if (Array.isArray(data?.embedding) && data.embedding.length > 0) {
            return normalizeVec(data.embedding);
          }
        } else {
          const headers = { 'content-type': 'application/json' };
          if (apiKey) headers.authorization = `Bearer ${apiKey}`;
          const res = await fetch(`${endpoint}/v1/embeddings`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ model, input: String(text) }),
            signal: controller.signal,
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          const vec = data?.data?.[0]?.embedding;
          if (Array.isArray(vec) && vec.length > 0) {
            return normalizeVec(vec);
          }
        }
      } catch {
        // Zero-downtime fallback to offline local-hash
      } finally {
        clearTimeout(timer);
      }
      return localHashEmbed(text, dim);
    },
  };
}
