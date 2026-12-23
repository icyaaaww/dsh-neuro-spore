export type NodeKind = 'episodic' | 'semantic' | 'axiom';
export type NodeStatus = 'healthy' | 'stressed' | 'quarantined' | 'archived';
export type EdgeRelation =
  | 'derived_from'
  | 'co_activated'
  | 'anchor_shared'
  | 'contradicts'
  | 'supersedes'
  | 'gng_member';

export interface SporeNode {
  id: string;
  branchId: string;
  kind: NodeKind;
  content: string;
  terms: string[];
  entities: string[];
  anchors: string[];
  lobeId: string | null;
  embedding: Float32Array | null;
  energy: number;
  halfLifeHours: number;
  confidence: number;
  status: NodeStatus;
  accessCount: number;
  sourceTurnId: string | null;
  stressReason: string | null;
  tombstone: boolean;
  createdAt: number;
  lastActivatedAt: number;
}

export interface SporeEdge {
  branchId: string;
  sourceId: string;
  targetId: string;
  relation: EdgeRelation;
  weight: number;
  tombstone: boolean;
  lastFiredAt: number;
}

export interface SporeBranch {
  branch_id: string;
  parent_branch_id: string | null;
  fork_timestamp: number;
  label: string;
}

export interface GngUnit {
  id: string;
  branchId: string;
  label: string;
  vector: Float32Array;
  error: number;
  memberCount: number;
  tombstone: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface GngEdge {
  branchId: string;
  sourceId: string;
  targetId: string;
  age: number;
  tombstone: boolean;
  updatedAt: number;
}

export interface FiringTrace {
  id: string;
  branchId: string;
  query: string;
  latencyMs: number;
  seeds: Array<{ id: string; score: number }>;
  hops: Array<{
    hop: number;
    from: string;
    to: string;
    relation: EdgeRelation;
    weight: number;
    delta: number;
  }>;
  activeLobes: Array<{ id: string; label: string; score: number }>;
  recalledIds: string[];
  createdAt: number;
}

export interface RecallResult {
  branchId: string;
  query: string;
  activated: Array<{ id: string; score: number; hop: number; node: SporeNode }>;
  bands: {
    semantic: SporeNode[];
    episodic: SporeNode[];
    stressed: SporeNode[];
  };
  promptText: string;
  tokensUsed: number;
  latencyMs: number;
  trace: FiringTrace;
}

export interface NeuroSporePluginConfig {
  database?: string;
  projectPath?: string;
  profile?: string;
  defaultBranch?: string;
  tokenBudget?: number;
  l0BudgetTokens?: number;
  autoInjectRecall?: boolean;
  autoExtract?: boolean;
  autoSleep?: boolean;
  decayOnDispose?: boolean;
  sleepIdleMs?: number;
  sleepMinEpisodic?: number;
  scopeHost?: string;
  scopePort?: number;
  embedder?: unknown;
  conflictJudge?: (newNode: SporeNode, candidate: SporeNode) => Promise<boolean> | boolean;
  distiller?: (cluster: SporeNode[], lobeLabel: string) => Promise<string> | string;
  now?: () => number;
}

export const name: 'dsh-neuro-spore';
export const inject: readonly ['tools', 'systemPrompt', 'commands'];
export function resolveDbPath(rawConfig?: NeuroSporePluginConfig): string;
export function apply(ctx: unknown, rawConfig?: NeuroSporePluginConfig): (() => Promise<void>) & Record<string, unknown>;
