/**
 * Core constants, bilingual tokenizer, entity & code-anchor extractors,
 * token estimator, and Float32Array vector helpers for Neuro-Spore.
 */

export const EMBEDDING_DIM = 128;

export const DEFAULT_HALF_LIFE = Object.freeze({
  episodic: 24,
  semantic: 24 * 14,
  axiom: Infinity,
});

export const NODE_KINDS = Object.freeze(['episodic', 'semantic', 'axiom']);
export const NODE_STATUSES = Object.freeze(['healthy', 'stressed', 'quarantined', 'archived']);
export const EDGE_RELATIONS = Object.freeze([
  'derived_from',
  'co_activated',
  'anchor_shared',
  'contradicts',
  'supersedes',
  'gng_member',
]);

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'have',
  'has', 'had', 'are', 'was', 'were', 'been', 'will', 'would', 'should', 'could',
  'can', 'may', 'might', 'not', 'but', 'all', 'any', 'our', 'out', 'use', 'using',
  'used', 'when', 'where', 'what', 'which', 'who', 'how', 'why', 'then', 'than',
  'also', 'only', 'just', 'more', 'most', 'very', 'about', 'after', 'before',
  'over', 'under', 'between', 'such', 'there', 'their', 'they', 'them', 'its',
  'one', 'two', 'new', 'old', 'now', 'get', 'set', 'add', 'run', 'make', 'made',
  'need', 'must', 'like', 'some', 'each', 'via', 'per',
  '的', '了', '和', '是', '在', '就', '都', '而', '及', '与', '着', '或', '一个',
  '没有', '我们', '你们', '他们', '可以', '需要', '进行', '通过', '如果', '因为',
  '所以', '但是', '然后', '这个', '那个', '已经', '目前', '还是', '应该', '必须',
  '不要', '不能', '使用', '把', '被', '让', '给', '对', '到', '从', '于', '中',
]);

/**
 * Rough bilingual token estimator: CJK ~1.5 chars/token, ASCII ~4 chars/token.
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text) {
  if (!text) return 0;
  const s = String(text);
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff)
      || (code >= 0x3000 && code <= 0x303f)
      || (code >= 0xff00 && code <= 0xffef)
      || (code >= 0x3400 && code <= 0x4dbf)
    ) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.max(1, Math.ceil(cjk / 1.5 + other / 4));
}

/**
 * Bilingual tokenizer producing normalized lowercase English words + CJK bigrams/unigrams.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  if (!text) return [];
  const raw = String(text).toLowerCase();
  const tokens = [];
  const seen = new Set();

  const push = (tok) => {
    const clean = tok.trim();
    if (!clean || clean.length < 2 || STOPWORDS.has(clean)) return;
    if (!seen.has(clean)) {
      seen.add(clean);
      tokens.push(clean);
    }
  };

  // ASCII words / identifiers / versions (e.g. pg16, node24, redis_pool, v2.1)
  const asciiMatches = raw.match(/[a-z0-9][a-z0-9._/-]{1,48}/g);
  if (asciiMatches) {
    for (const m of asciiMatches) {
      const trimmed = m.replace(/^[._/-]+|[._/-]+$/g, '');
      push(trimmed);
      if (trimmed.includes('_') || trimmed.includes('-') || trimmed.includes('/') || trimmed.includes('.')) {
        for (const part of trimmed.split(/[._/-]+/)) {
          push(part);
        }
      }
      // Split camel-free letter/digit boundaries like "pg16" -> "pg"
      const alphaPart = trimmed.replace(/\d+$/g, '');
      if (alphaPart.length >= 2 && alphaPart !== trimmed) push(alphaPart);
    }
  }

  // CJK runs -> overlapping bigrams + short terms
  const cjkRuns = raw.match(/[\u4e00-\u9fff]{2,}/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length <= 4) {
        push(run);
      }
      for (let i = 0; i < run.length - 1; i++) {
        push(run.slice(i, i + 2));
      }
      if (run.length >= 3) {
        for (let i = 0; i < run.length - 2; i++) {
          const tri = run.slice(i, i + 3);
          if (!STOPWORDS.has(tri)) push(tri);
        }
      }
    }
  }

  return tokens.slice(0, 64);
}

/**
 * Extract salient technical entities (CamelCase, snake_case, tech names, quoted terms, CJK noun chunks).
 * @param {string} text
 * @returns {string[]}
 */
export function extractEntities(text) {
  if (!text) return [];
  const s = String(text);
  const out = new Set();

  const add = (val) => {
    const clean = String(val ?? '').trim().replace(/^[`'"]+|[`'"]+$/g, '');
    if (!clean || clean.length < 2 || clean.length > 48) return;
    const lower = clean.toLowerCase();
    if (STOPWORDS.has(lower)) return;
    out.add(lower);
  };

  // Backtick or quoted identifiers
  for (const m of s.matchAll(/`([^`\n]{2,48})`/g)) add(m[1]);
  // CamelCase identifiers (e.g. OrderCheckout, RedisLockPool, AuthService)
  for (const m of s.matchAll(/\b([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+)\b/g)) add(m[1]);
  // UPPER_SNAKE_CASE or snake_case constants/identifiers
  for (const m of s.matchAll(/\b([A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+)\b/g)) add(m[1]);
  // Package / scoped names like @deepseek-ai/cordis or zod
  for (const m of s.matchAll(/(?:@[a-z0-9_-]+\/)?[a-z0-9_-]+\.[a-z0-9_-]+/gi)) {
    const token = m[0];
    if (!/^\d+\.\d+$/.test(token)) add(token);
  }
  // Tech nouns / capitalized proper terms
  for (const m of s.matchAll(/\b(PostgreSQL|Postgres|MySQL|SQLite|Redis|MongoDB|Kafka|RabbitMQ|Axios|Fetch|Zod|Joi|Prisma|Drizzle|TypeORM|Sequelize|Docker|Kubernetes|Nginx|GraphQL|REST|gRPC|JWT|OAuth|TLS|SSL|Node|Deno|Bun|React|Vue|Next|Vite|Webpack|Cordis|DSH|MCP|FTS5|GNG|ONNX|Ollama|Zod|Pino|Winston|Jest|Vitest|Playwright|Tailwind|TypeScript|JavaScript|Python|Rust|Go)\b/gi)) {
    add(m[1]);
  }
  // Key-value config names like pool_size=20 or maxPool=50
  for (const m of s.matchAll(/\b([a-zA-Z_][a-zA-Z0-9_]{2,24})\s*[:=]\s*[^\s,;，；。]+/g)) {
    add(m[1]);
  }
  // High-signal CJK tech phrases (2-4 chars before common markers)
  for (const m of s.matchAll(/(连接池|事务隔离|并发锁|分布式锁|鉴权|中间件|缓存|索引|分表|限流|熔断|重试|超时|日志|校验|路由|会话|分支|序列化|迁移|重构|依赖|架构|规范|约束|原则|报错|死锁|内存泄漏|竞态)/g)) {
    add(m[1]);
  }

  return Array.from(out).slice(0, 24);
}

/**
 * Extract deterministic code anchors: file paths, symbol references, dependency names.
 * @param {string} text
 * @returns {string[]}
 */
export function extractCodeAnchors(text) {
  if (!text) return [];
  const s = String(text);
  const anchors = new Set();

  const normalize = (a) => a.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/[),;:。，；]+$/, '').toLowerCase();

  // File paths like src/auth.ts, packages/core/index.js, package.json, cordis.patch.yml
  for (const m of s.matchAll(/(?:^|[\s(`'"])((?:\.\/)?(?:[a-zA-Z0-9_.-]+\/)+[a-zA-Z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|ya?ml|sql|py|go|rs|md|css|html|toml|env))(?=$|[\s)`'",:;。，；#])/gm)) {
    anchors.add(normalize(m[1]));
  }
  // Standalone well-known root config files
  for (const m of s.matchAll(/\b(package\.json|tsconfig\.json|cordis\.patch\.yml|Cargo\.toml|pyproject\.toml|docker-compose\.ya?ml|Dockerfile)\b/gi)) {
    anchors.add(normalize(m[1]));
  }
  // Symbol refs like AuthService.verify or RedisLockPool.acquire
  for (const m of s.matchAll(/\b([A-Z][A-Za-z0-9_]*\.[a-zA-Z_][A-Za-z0-9_]*)\b/g)) {
    anchors.add(normalize(m[1]));
  }
  // Explicit file:... anchor tags
  for (const m of s.matchAll(/\bfile:([a-zA-Z0-9_./\\-]+)/gi)) {
    anchors.add(normalize(m[1]));
  }

  return Array.from(anchors).slice(0, 16);
}

/**
 * Normalize a vector to unit L2 length (returns a new Float32Array).
 * @param {Float32Array | number[]} vec
 * @returns {Float32Array}
 */
export function normalizeVec(vec) {
  const out = vec instanceof Float32Array ? Float32Array.from(vec) : Float32Array.from(vec || []);
  let normSq = 0;
  for (let i = 0; i < out.length; i++) normSq += out[i] * out[i];
  if (normSq > 1e-12) {
    const inv = 1 / Math.sqrt(normSq);
    for (let i = 0; i < out.length; i++) out[i] *= inv;
  }
  return out;
}

/**
 * Serialize Float32Array/number[] embedding into a Buffer for SQLite BLOB storage.
 * @param {Float32Array | number[] | null} vec
 * @returns {Buffer | null}
 */
export function toEmbeddingBuffer(vec) {
  if (!vec || vec.length === 0) return null;
  const f32 = vec instanceof Float32Array ? vec : Float32Array.from(vec);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

/**
 * Deserialize SQLite BLOB into Float32Array.
 * @param {Uint8Array | Buffer | ArrayBuffer | null} blob
 * @returns {Float32Array | null}
 */
export function fromEmbeddingBlob(blob) {
  if (!blob) return null;
  if (blob instanceof Float32Array) return blob;
  const view = blob instanceof ArrayBuffer
    ? new Uint8Array(blob)
    : new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength);
  if (view.byteLength === 0 || view.byteLength % 4 !== 0) return null;
  const aligned = new Uint8Array(view.byteLength);
  aligned.set(view);
  return new Float32Array(aligned.buffer);
}

/**
 * Cosine similarity between two vectors.
 * @param {Float32Array | number[] | null} a
 * @param {Float32Array | number[] | null} b
 * @returns {number}
 */
export function cosineSimilarity(a, b) {
  if (!a || !b || a.length === 0 || b.length === 0) return 0;
  const len = Math.min(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 1e-12 ? dot / denom : 0;
}

/**
 * Squared Euclidean distance between two vectors.
 * @param {Float32Array | number[]} a
 * @param {Float32Array | number[]} b
 * @returns {number}
 */
export function euclideanDistanceSq(a, b) {
  if (!a || !b) return Infinity;
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return sum;
}

/**
 * Build a concise unique ID with prefix.
 * @param {string} [prefix='sp']
 * @returns {string}
 */
let _seq = 0;
export function makeId(prefix = 'sp') {
  _seq = (_seq + 1) % 0xfffff;
  const ts = Date.now().toString(36);
  const rnd = Math.floor(Math.random() * 0xffff).toString(36).padStart(3, '0');
  const seq = _seq.toString(36);
  return `${prefix}_${ts}_${seq}${rnd}`;
}
