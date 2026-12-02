export type ContextLevel = 'ok' | 'warn' | 'low';
export type ContextCategoryKey = 'chat' | 'tools' | 'skills' | 'system';

export interface ContextTokenItem {
  name: string;
  label: string;
  tokens: number;
}

export interface ContextCategoryBucket {
  key: ContextCategoryKey;
  label: string;
  tokens: number;
  items: ContextTokenItem[];
}

export interface ContextSnapshot {
  usedTokens: number;
  maxTokens: number;
  remainingTokens: number;
  pct: number;
  level: ContextLevel;
  compacted: boolean;
  categories: ContextCategoryBucket[];
}

interface RawCategoryMeta {
  key: ContextCategoryKey;
  label: string;
}

const CATEGORY_ORDER: readonly RawCategoryMeta[] = [
  { key: 'chat', label: '对话' },
  { key: 'tools', label: '工具/MCP' },
  { key: 'skills', label: '技能/代理' },
  { key: 'system', label: '系统/规则' },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseNonNegInt(value: unknown): number | null {
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

/**
 * Classifies context window usage percentage: >=85% low (critical), >=70% warn, else ok.
 */
export function classifyContextLevel(pct: number): ContextLevel {
  if (pct >= 85) return 'low';
  if (pct >= 70) return 'warn';
  return 'ok';
}

/**
 * Formats a token count concisely for UI readouts (e.g. 566, 12.0k, 188.9k, 512k, 1.05M).
 */
export function formatTokenCount(tokens: number): string {
  const n = Math.max(0, Math.round(Number(tokens) || 0));
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${m >= 10 ? m.toFixed(1) : m.toFixed(2).replace(/\.?0+$/, '')}M`;
  }
  if (n >= 100_000) {
    return `${Math.round(n / 1_000)}k`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${k % 1 === 0 ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return String(n);
}

function mapRawTokenGroup(name: string, type: unknown): { cat: ContextCategoryKey; label: string } {
  const lower = String(name || '').trim().toLowerCase();
  const typeNum = typeof type === 'number' ? type : -1;

  if (lower.includes('chat') || lower.includes('message') || typeNum === 7) {
    return { cat: 'chat', label: '对话消息' };
  }
  if (lower.includes('mcp') || typeNum === 4) {
    return { cat: 'tools', label: 'MCP 工具' };
  }
  if (lower.includes('tool') || typeNum === 2) {
    return { cat: 'tools', label: '内置工具' };
  }
  if (lower.includes('skill') || typeNum === 5) {
    return { cat: 'skills', label: 'Skills' };
  }
  if (lower.includes('subagent') || typeNum === 6) {
    return { cat: 'skills', label: '子代理' };
  }
  if (lower.includes('plugin') || typeNum === 9) {
    return { cat: 'skills', label: '插件描述' };
  }
  if (lower.includes('rule') || typeNum === 3) {
    return { cat: 'system', label: '用户规则' };
  }
  if (lower.includes('system') || typeNum === 1) {
    return { cat: 'system', label: '系统提示' };
  }
  return { cat: 'system', label: name.trim() || '其他' };
}

/**
 * Computes real non-thinking context tokens from a modelUsage record.
 */
export function computeModelUsageContextTokens(rawUsage: unknown): number | null {
  if (!isRecord(rawUsage)) return null;
  const input = parseNonNegInt(rawUsage.inputTokens);
  const read = parseNonNegInt(rawUsage.cacheReadTokens);
  const write = parseNonNegInt(rawUsage.cacheWriteTokens);
  if (input === null && read === null && write === null) return null;

  const output = parseNonNegInt(rawUsage.outputTokens);
  const visible = parseNonNegInt(rawUsage.responseOutputTokens);
  const thinking = parseNonNegInt(rawUsage.thinkingOutputTokens);
  const nonThinkingOutput =
    visible ?? (output !== null && thinking !== null ? Math.max(0, output - thinking) : output);

  return (input ?? 0) + (read ?? 0) + (write ?? 0) + (nonThinkingOutput ?? 0);
}

/**
 * Aggregates raw host tokenGroups into 4 calm visual categories while preserving exact item breakdowns.
 */
export function aggregateTokenGroups(rawGroups: unknown): ContextCategoryBucket[] {
  if (!Array.isArray(rawGroups) || rawGroups.length === 0) return [];
  const map = new Map<ContextCategoryKey, ContextCategoryBucket>();
  for (const meta of CATEGORY_ORDER) {
    map.set(meta.key, { key: meta.key, label: meta.label, tokens: 0, items: [] });
  }

  for (const item of rawGroups) {
    if (!isRecord(item)) continue;
    const tokens = parseNonNegInt(item.numTokens);
    if (tokens === null || tokens <= 0) continue;
    const rawName = typeof item.name === 'string' ? item.name : '';
    const mapped = mapRawTokenGroup(rawName, item.type);
    const bucket = map.get(mapped.cat);
    if (!bucket) continue;
    bucket.tokens += tokens;
    bucket.items.push({ name: rawName || mapped.label, label: mapped.label, tokens });
  }

  const out: ContextCategoryBucket[] = [];
  for (const meta of CATEGORY_ORDER) {
    const bucket = map.get(meta.key);
    if (bucket && bucket.tokens > 0) {
      bucket.items.sort((a, b) => b.tokens - a.tokens);
      out.push(bucket);
    }
  }
  return out;
}

/**
 * Parses host AgentState.contextWindowUsage (optionally calibrated with latest modelUsage) into ContextSnapshot.
 */
export function parseContextSnapshot(
  rawContextWindowUsage: unknown,
  latestModelUsage?: unknown
): ContextSnapshot | null {
  if (!isRecord(rawContextWindowUsage)) return null;
  const estUsed = parseNonNegInt(rawContextWindowUsage.estimatedTokensUsed);
  const maxTokens = parseNonNegInt(rawContextWindowUsage.maxContextTokens);
  if (estUsed === null || maxTokens === null || maxTokens <= 0) return null;

  const compacted = rawContextWindowUsage.estimatedAfterCompaction === true;
  const calibrated = !compacted ? computeModelUsageContextTokens(latestModelUsage) : null;
  const cappedCalibrated = calibrated !== null ? Math.min(calibrated, maxTokens) : null;
  const usedTokens =
    cappedCalibrated !== null ? Math.max(estUsed, cappedCalibrated) : estUsed;

  const remainingTokens = Math.max(0, maxTokens - usedTokens);
  const pct = Math.min(100, Math.round((usedTokens / maxTokens) * 100));
  const level = classifyContextLevel(pct);
  const categories = aggregateTokenGroups(rawContextWindowUsage.tokenGroups);

  return {
    usedTokens,
    maxTokens,
    remainingTokens,
    pct,
    level,
    compacted,
    categories,
  };
}
