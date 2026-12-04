import {
  formatContextPct,
  parseContextSnapshot,
  type ContextLevel,
} from './context.ts';
import { cleanModelLabel } from './quota.ts';
import type { ConversationTelemetrySnapshot } from './telemetry.ts';

export interface SubagentRowStats {
  contextPctText: string;
  contextLevel: ContextLevel;
  modelBadge: string;
  modelFull: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Compacts a model display name or ID into a concise single-word pill for 318px Overview subagent rows.
 */
export function formatSubagentModelBadge(rawLabel: string, rawModelId = ''): string {
  const cleaned = cleanModelLabel(rawLabel || rawModelId);
  const combined = `${cleaned} ${rawModelId}`.toLowerCase();
  if (!combined.trim()) return '';

  if (/\bflash[\s-]*lite\b/i.test(combined)) return 'Lite';
  if (/\bflash\b/i.test(combined)) return 'Flash';
  if (/\bgemini\b.*\bpro\b/i.test(combined) || /\bpro\b/i.test(cleaned)) return 'Pro';
  if (/\bopus\b/i.test(combined)) return 'Opus';
  if (/\bsonnet\b/i.test(combined)) return 'Sonnet';
  if (/\bhaiku\b/i.test(combined)) return 'Haiku';
  if (/\bgpt\b/i.test(combined)) return 'GPT';
  if (/\bo[134]\b/i.test(combined)) {
    const m = combined.match(/\b(o[134](?:-mini)?)\b/i);
    if (m) return m[1];
  }

  const stripped = cleaned.replace(/\([^)]*\)/g, '').trim();
  if (!stripped) return '';
  const tokens = stripped.split(/\s+/).filter(Boolean);
  if (tokens.length === 1) return tokens[0].slice(0, 10);
  const last = tokens[tokens.length - 1];
  return last.length <= 10 ? last : stripped.slice(0, 10);
}

function extractModelFromStepsOrState(
  state: Record<string, unknown>,
  steps: readonly unknown[]
): { modelLabel: string; modelId: string } {
  let stepModelLabel = '';
  let stepModelId = '';
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (!isRecord(step) || !isRecord(step.metadata) || !isRecord(step.metadata.modelUsage)) continue;
    const meta = step.metadata;
    if (!stepModelLabel && typeof meta.modelLabel === 'string' && meta.modelLabel.trim()) {
      stepModelLabel = meta.modelLabel.trim();
    }
    if (!stepModelId && typeof meta.generatorModel === 'string' && meta.generatorModel.trim()) {
      stepModelId = meta.generatorModel.trim();
    }
    if (stepModelLabel && stepModelId) break;
  }
  if (stepModelLabel || stepModelId) {
    return { modelLabel: stepModelLabel, modelId: stepModelId };
  }

  const direct =
    (typeof state.selectedModelLabel === 'string' && state.selectedModelLabel.trim()) ||
    (typeof state.modelLabel === 'string' && state.modelLabel.trim()) ||
    (typeof state.modelId === 'string' && state.modelId.trim()) ||
    '';
  if (direct) return { modelLabel: direct, modelId: direct };

  const cfg = isRecord(state.modelConfig) ? state.modelConfig : null;
  const fromCfg =
    (typeof cfg?.displayName === 'string' && cfg.displayName.trim()) ||
    (typeof cfg?.model === 'string' && cfg.model.trim()) ||
    '';
  return { modelLabel: fromCfg, modelId: fromCfg };
}

/**
 * Extracts single-line context percentage & compact model badge from an in-memory subagent AgentState.
 */
export function extractSubagentRowStatsFromState(rawState: unknown): SubagentRowStats | null {
  if (!isRecord(rawState)) return null;

  const trajSlice = isRecord(rawState.trajectorySlice) ? rawState.trajectorySlice : null;
  const steps = Array.isArray(trajSlice?.stepsInSlice) ? trajSlice.stepsInSlice : [];

  let latestUsage: unknown = undefined;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (isRecord(step) && isRecord(step.metadata) && step.metadata.modelUsage) {
      latestUsage = step.metadata.modelUsage;
      break;
    }
  }

  const ctx = parseContextSnapshot(rawState.contextWindowUsage, latestUsage);
  const contextPctText = ctx ? formatContextPct(ctx.pctExact ?? ctx.pct) : '';
  const contextLevel: ContextLevel = ctx ? ctx.level : 'ok';

  const { modelLabel, modelId } = extractModelFromStepsOrState(rawState, steps);
  const modelFull = cleanModelLabel(modelLabel || modelId);
  const modelBadge = formatSubagentModelBadge(modelLabel, modelId);

  if (!contextPctText && !modelBadge) return null;
  return {
    contextPctText,
    contextLevel,
    modelBadge,
    modelFull,
  };
}

/**
 * Fallback stats extraction from local daemon SQLite telemetry when a subagent is not mounted in memory.
 */
export function extractSubagentRowStatsFromTelemetry(
  snapshot: ConversationTelemetrySnapshot | null | undefined
): SubagentRowStats | null {
  if (!snapshot) return null;
  const modelFull = cleanModelLabel(snapshot.modelLabel || snapshot.modelId);
  const modelBadge = formatSubagentModelBadge(snapshot.modelLabel, snapshot.modelId);
  if (!modelBadge) return null;
  return {
    contextPctText: '',
    contextLevel: 'ok',
    modelBadge,
    modelFull,
  };
}
