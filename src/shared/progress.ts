import { parseProtobufTimestampMs } from './sidebar.ts';

export type TurnProgressPhase = 'running' | 'waiting' | 'compacting' | 'error' | 'done';
export type ProgressStepState = 'running' | 'waiting' | 'error' | 'done';

export interface ProgressStepItem {
  id: string;
  label: string;
  detail: string;
  state: ProgressStepState;
  durationMs: number | null;
}

export interface TurnProgressSnapshot {
  phase: TurnProgressPhase;
  statusTitle: string;
  subtitle: string;
  toolCount: number;
  failedCount: number;
  elapsedMs: number;
  isActive: boolean;
  steps: ProgressStepItem[];
}

const NON_TOOL_STEP_CASES = new Set<string>([
  'userInput',
  'plannerResponse',
  'systemMessage',
  'ephemeralMessage',
  'errorMessage',
  'checkpoint',
]);

const IGNORED_META_TOOLS = new Set<string>(['update_focus', 'update_steps']);

const GENERIC_SUMMARY_RE = /^(?:running|run|execute|executing)?\s*(?:a\s*)?(?:shell\s*|bash\s*|terminal\s*)?command(?:s)?$/i;

const ACTIVE_STATUS_NUMS = new Set<number>([1, 2, 8, 9, 11]);
const WAITING_STATUS_NUM = 9;
const DONE_STATUS_NUM = 3;
const DROPPED_STATUS_NUMS = new Set<number>([4, 5]);
const ERROR_STATUS_NUMS = new Set<number>([6, 7, 12]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function basenameOfPath(raw: string): string {
  const cleaned = raw.replace(/^file:\/\//i, '').replace(/^"|"$/g, '').trim();
  if (!cleaned) return '';
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : cleaned;
}

function normalizeStatusCode(status: unknown): 'active' | 'waiting' | 'done' | 'error' | 'dropped' | 'unknown' {
  if (typeof status === 'number' || typeof status === 'bigint') {
    const n = Number(status);
    if (n === WAITING_STATUS_NUM) return 'waiting';
    if (ACTIVE_STATUS_NUMS.has(n)) return 'active';
    if (n === DONE_STATUS_NUM) return 'done';
    if (ERROR_STATUS_NUMS.has(n)) return 'error';
    if (DROPPED_STATUS_NUMS.has(n)) return 'dropped';
    return 'unknown';
  }
  if (typeof status === 'string') {
    const upper = status.trim().toUpperCase();
    if (!upper || upper === 'UNSPECIFIED') return 'unknown';
    if (upper.includes('WAITING')) return 'waiting';
    if (
      upper.includes('RUNNING') ||
      upper.includes('PENDING') ||
      upper.includes('GENERATING') ||
      upper.includes('QUEUED')
    ) {
      return 'active';
    }
    if (upper.includes('DONE') || upper.includes('COMPLET')) return 'done';
    if (upper.includes('ERROR') || upper.includes('CANCEL') || upper.includes('INTERRUPT')) {
      return 'error';
    }
    if (upper.includes('INVALID') || upper.includes('CLEARED')) return 'dropped';
  }
  return 'unknown';
}

function getStepCase(step: Record<string, unknown>): string {
  const inner = isRecord(step.step) ? step.step : null;
  return inner && typeof inner.case === 'string' ? inner.case : '';
}

function getStepValue(step: Record<string, unknown>): Record<string, unknown> | null {
  const inner = isRecord(step.step) ? step.step : null;
  return inner && isRecord(inner.value) ? inner.value : null;
}

function getToolName(step: Record<string, unknown>): string {
  const meta = isRecord(step.metadata) ? step.metadata : null;
  const toolCall = meta && isRecord(meta.toolCall) ? meta.toolCall : null;
  const fromCall = readTrimmedString(toolCall?.name);
  if (fromCall) return fromCall;

  const stepCase = getStepCase(step);
  const val = getStepValue(step);
  if (stepCase === 'mcpTool' && val) {
    const name = readTrimmedString(val.toolName) || readTrimmedString(val.name);
    if (name) return name;
  }
  return '';
}

function isUsefulSummary(text: string): boolean {
  if (!text) return false;
  if (GENERIC_SUMMARY_RE.test(text)) return false;
  return true;
}

function extractRenderInfoTitle(val: Record<string, unknown> | null): string {
  const result = val && isRecord(val.result) ? val.result : null;
  const renderInfo = result && isRecord(result.stepRenderInfo) ? result.stepRenderInfo : null;
  if (!renderInfo) return '';

  const partsOut: string[] = [];
  if (Array.isArray(renderInfo.titleParts)) {
    for (const partWrap of renderInfo.titleParts) {
      if (!isRecord(partWrap) || !isRecord(partWrap.part)) continue;
      const pCase = readTrimmedString(partWrap.part.case);
      const pVal = partWrap.part.value;
      if (pCase === 'text' && typeof pVal === 'string' && pVal.trim()) {
        partsOut.push(pVal.trim());
      } else if ((pCase === 'file' || pCase === 'fileDiff') && isRecord(pVal)) {
        const uri = readTrimmedString(pVal.uri);
        const base = basenameOfPath(uri);
        if (base) partsOut.push(base);
      } else if (pCase === 'agent' && isRecord(pVal)) {
        const title = readTrimmedString(pVal.title);
        if (title) partsOut.push(title);
      }
    }
  }

  const body = partsOut.length > 0 ? partsOut.join(' ') : readTrimmedString(renderInfo.title);
  const prefix = readTrimmedString(renderInfo.titlePrefix);
  if (prefix && body) return `${prefix} ${body}`;
  return body || prefix;
}

function parseToolArgs(step: Record<string, unknown>): Record<string, unknown> | null {
  const val = getStepValue(step);
  if (val && isRecord(val.args)) return val.args;
  const meta = isRecord(step.metadata) ? step.metadata : null;
  const toolCall = meta && isRecord(meta.toolCall) ? meta.toolCall : null;
  const rawJson = readTrimmedString(toolCall?.argumentsJson);
  if (!rawJson || rawJson.length > 65_536) return null;
  try {
    const parsed = JSON.parse(rawJson);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function firstLine(raw: string): string {
  const line = raw.split(/\r?\n/)[0] ?? '';
  return line.trim();
}

function extractStepLabel(step: Record<string, unknown>): { label: string; detail: string } {
  const meta = isRecord(step.metadata) ? step.metadata : null;
  const taskDetails = isRecord(step.taskDetails) ? step.taskDetails : null;
  const stepCase = getStepCase(step);
  const val = getStepValue(step);
  const toolName = getToolName(step);

  const summary = readTrimmedString(meta?.toolSummary);
  if (isUsefulSummary(summary)) {
    return { label: summary, detail: toolName && toolName !== summary ? `${summary} (${toolName})` : summary };
  }

  const action = readTrimmedString(meta?.toolAction);
  if (isUsefulSummary(action)) {
    return { label: action, detail: toolName && toolName !== action ? `${action} (${toolName})` : action };
  }

  const taskTitle = readTrimmedString(taskDetails?.title);
  const taskId = readTrimmedString(taskDetails?.id);
  if (
    taskTitle &&
    taskTitle !== 'Task ""' &&
    taskTitle !== `Task "${taskId}"` &&
    isUsefulSummary(taskTitle)
  ) {
    return { label: taskTitle, detail: taskTitle };
  }

  if (stepCase === 'generic') {
    const renderTitle = extractRenderInfoTitle(val);
    if (isUsefulSummary(renderTitle)) {
      return {
        label: renderTitle,
        detail: toolName && !renderTitle.includes(toolName) ? `${renderTitle} (${toolName})` : renderTitle,
      };
    }
  }

  const args = parseToolArgs(step);

  if (stepCase === 'runCommand' || toolName === 'run_command') {
    const cmd =
      firstLine(readTrimmedString(val?.commandLine)) ||
      firstLine(readTrimmedString(args?.CommandLine)) ||
      firstLine(readTrimmedString(args?.commandLine));
    if (cmd) return { label: cmd, detail: cmd };
    return { label: 'run_command', detail: 'run_command' };
  }

  const filePath =
    readTrimmedString(val?.filePath) ||
    readTrimmedString(val?.absolutePathUri) ||
    readTrimmedString(val?.directoryPathUri) ||
    readTrimmedString(args?.Path) ||
    readTrimmedString(args?.AbsolutePath) ||
    readTrimmedString(args?.TargetFile) ||
    readTrimmedString(args?.DirectoryPath);

  if (filePath) {
    const base = basenameOfPath(filePath);
    if (base) {
      const prefix = toolName || stepCase;
      const label = prefix ? `${prefix}: ${base}` : base;
      return { label, detail: prefix ? `${prefix}: ${filePath}` : filePath };
    }
  }

  const query =
    readTrimmedString(val?.query) ||
    readTrimmedString(val?.pattern) ||
    readTrimmedString(args?.Query) ||
    readTrimmedString(args?.query) ||
    readTrimmedString(args?.Pattern);
  if (query) {
    const prefix = toolName || stepCase;
    const label = prefix ? `${prefix}: ${query}` : query;
    return { label, detail: label };
  }

  if (toolName) return { label: toolName, detail: toolName };
  if (stepCase) return { label: stepCase, detail: stepCase };
  return { label: 'Tool call', detail: 'Tool call' };
}

function isToolStep(step: Record<string, unknown>): boolean {
  const stepCase = getStepCase(step);
  if (NON_TOOL_STEP_CASES.has(stepCase)) return false;

  const statusKind = normalizeStatusCode(step.status);
  if (statusKind === 'dropped') return false;

  const toolName = getToolName(step);
  if (toolName && IGNORED_META_TOOLS.has(toolName)) return false;

  if (toolName) return true;
  return stepCase.length > 0;
}

function extractStepStartMs(step: Record<string, unknown>): number | null {
  const meta = isRecord(step.metadata) ? step.metadata : null;
  return parseProtobufTimestampMs(meta?.createdAt);
}

function extractStepEndMs(step: Record<string, unknown>): number | null {
  const taskDetails = isRecord(step.taskDetails) ? step.taskDetails : null;
  const meta = isRecord(step.metadata) ? step.metadata : null;
  return (
    parseProtobufTimestampMs(taskDetails?.movedToBackgroundAt) ??
    parseProtobufTimestampMs(meta?.completedAt) ??
    parseProtobufTimestampMs(meta?.createdAt)
  );
}

function extractExecutionId(step: Record<string, unknown>): string {
  const meta = isRecord(step.metadata) ? step.metadata : null;
  return readTrimmedString(meta?.executionId);
}

/**
 * Computes total turn duration across executionId spans, matching Antigravity's native elapsed clock.
 */
function computeTurnElapsedMs(
  turnSteps: readonly Record<string, unknown>[],
  isActive: boolean,
  nowMs: number
): number {
  if (turnSteps.length === 0) return 0;

  let totalMs = 0;
  let groupStartIdx = 0;

  for (let i = 1; i <= turnSteps.length; i += 1) {
    const isBoundary =
      i === turnSteps.length ||
      extractExecutionId(turnSteps[i]) !== extractExecutionId(turnSteps[groupStartIdx]);
    if (!isBoundary) continue;

    const first = turnSteps[groupStartIdx];
    const last = turnSteps[i - 1];
    const startMs = extractStepStartMs(first);
    const rawEndMs = extractStepEndMs(last);
    const isLastGroup = i === turnSteps.length;
    const endMs =
      isLastGroup && isActive
        ? Math.max(nowMs, rawEndMs ?? startMs ?? nowMs)
        : rawEndMs;

    if (startMs !== null && endMs !== null && endMs > startMs) {
      totalMs += endMs - startMs;
    }
    groupStartIdx = i;
  }

  return Math.max(0, totalMs);
}

function extractLatestFocusSubtitle(
  state: Record<string, unknown>,
  turnSteps: readonly Record<string, unknown>[]
): string {
  const directFocus = readTrimmedString(state.activeFocus);
  if (directFocus) return directFocus;

  for (let i = turnSteps.length - 1; i >= 0; i -= 1) {
    const step = turnSteps[i];
    if (getToolName(step) !== 'update_focus') continue;
    const val = getStepValue(step);
    const title = extractRenderInfoTitle(val);
    if (title) return title;
    const args = parseToolArgs(step);
    const focusArg = readTrimmedString(args?.focus);
    if (focusArg) return focusArg;
  }
  return '';
}

function isStateCompacting(
  state: Record<string, unknown>,
  turnSteps: readonly Record<string, unknown>[]
): boolean {
  const activeHook = isRecord(state.activeHook) ? state.activeHook : null;
  if (activeHook?.hookName === 'context_summary') return true;
  const last = turnSteps[turnSteps.length - 1];
  if (!last) return false;
  if (getStepCase(last) === 'checkpoint') {
    const kind = normalizeStatusCode(last.status);
    if (kind === 'active' || kind === 'waiting') return true;
  }
  return false;
}

/**
 * Formats a single step duration concisely (e.g. 0.4s, 2.5s, 14s, 1m 18s).
 */
export function formatProgressStepDuration(durationMs: number | null): string {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) return '';
  const sec = durationMs / 1000;
  if (sec < 10) return `${sec.toFixed(1)}s`;
  const wholeSec = Math.round(sec);
  if (wholeSec < 60) return `${wholeSec}s`;
  const hours = Math.floor(wholeSec / 3600);
  const minutes = Math.floor((wholeSec % 3600) / 60);
  const remSec = wholeSec % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m ${remSec}s`;
}

/**
 * Formats total turn elapsed time as M:SS (expanding to H:MM:SS at >= 1 hour).
 */
export function formatProgressTurnClock(elapsedMs: number): string {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const totalSec = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`;
  }
  return `${minutes}:${ss}`;
}

function isCanceledOrInterruptedStatus(status: unknown): boolean {
  if (typeof status === 'number' || typeof status === 'bigint') {
    const n = Number(status);
    return n === 6 || n === 12;
  }
  if (typeof status === 'string') {
    const upper = status.trim().toUpperCase();
    return upper.includes('CANCEL') || upper.includes('INTERRUPT');
  }
  return false;
}

/**
 * Extracts a current/latest-turn Task Progress snapshot from an in-memory host AgentState object.
 * Returns null when the latest turn has no tool calls and is not actively compacting.
 */
export function extractTurnProgressSnapshot(
  rawState: unknown,
  nowMs: number = Date.now()
): TurnProgressSnapshot | null {
  if (!isRecord(rawState)) return null;
  const trajSlice = isRecord(rawState.trajectorySlice) ? rawState.trajectorySlice : null;
  const rawSteps = Array.isArray(trajSlice?.stepsInSlice) ? trajSlice.stepsInSlice : null;
  if (!rawSteps || rawSteps.length === 0) return null;

  const validSteps: Record<string, unknown>[] = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (isRecord(item)) validSteps.push(item);
  }
  if (validSteps.length === 0) return null;

  let lastUserIdx = -1;
  for (let i = validSteps.length - 1; i >= 0; i -= 1) {
    if (getStepCase(validSteps[i]) === 'userInput') {
      lastUserIdx = i;
      break;
    }
  }

  const turnSteps = lastUserIdx >= 0 ? validSteps.slice(lastUserIdx + 1) : validSteps;
  if (turnSteps.length === 0) return null;

  const compacting = isStateCompacting(rawState, turnSteps);
  const steps: ProgressStepItem[] = [];
  let failedCount = 0;
  let waitingStepLabel = '';
  let runningStepLabel = '';

  for (let i = 0; i < turnSteps.length; i += 1) {
    const step = turnSteps[i];
    if (!isToolStep(step)) continue;

    const statusKind = normalizeStatusCode(step.status);
    const hasError = Boolean(step.error) || statusKind === 'error';
    let state: ProgressStepState;
    if (statusKind === 'waiting') {
      state = 'waiting';
    } else if (statusKind === 'active') {
      state = 'running';
    } else if (hasError) {
      state = 'error';
      failedCount += 1;
    } else {
      state = 'done';
    }

    const { label, detail } = extractStepLabel(step);
    if (state === 'waiting') waitingStepLabel = label;
    if (state === 'running') runningStepLabel = label;

    const startMs = extractStepStartMs(step);
    const endMs =
      state === 'running' || state === 'waiting'
        ? nowMs
        : extractStepEndMs(step);
    const durationMs = startMs !== null && endMs !== null ? Math.max(0, endMs - startMs) : null;

    const meta = isRecord(step.metadata) ? step.metadata : null;
    const srcInfo = meta && isRecord(meta.sourceTrajectoryStepInfo) ? meta.sourceTrajectoryStepInfo : null;
    const stepIndex = srcInfo?.stepIndex;
    const id = stepIndex !== undefined && stepIndex !== null ? `step-${String(stepIndex)}` : `idx-${i}`;

    steps.push({ id, label, detail, state, durationMs });
  }

  if (steps.length === 0 && !compacting) {
    return null;
  }

  let hasAnyWaiting = false;
  let hasAnyRunning = false;
  for (let i = 0; i < turnSteps.length; i += 1) {
    const step = turnSteps[i];
    const hasMovedBg = Boolean(
      isRecord(step.taskDetails) &&
        parseProtobufTimestampMs(step.taskDetails.movedToBackgroundAt) !== null
    );
    if (hasMovedBg) continue;
    const kind = normalizeStatusCode(step.status);
    if (kind === 'waiting') hasAnyWaiting = true;
    else if (kind === 'active') hasAnyRunning = true;
  }

  const lastTurnStep = turnSteps[turnSteps.length - 1];
  const lastStepCase = lastTurnStep ? getStepCase(lastTurnStep) : '';
  const lastStepKind = lastTurnStep ? normalizeStatusCode(lastTurnStep.status) : 'unknown';
  const lastTurnErrored =
    lastStepCase === 'errorMessage' ||
    lastStepKind === 'error' ||
    Boolean(lastTurnStep?.error);

  let phase: TurnProgressPhase;
  if (compacting) {
    phase = 'compacting';
  } else if (hasAnyWaiting) {
    phase = 'waiting';
  } else if (hasAnyRunning) {
    phase = 'running';
  } else if (lastTurnErrored) {
    phase = 'error';
  } else {
    phase = 'done';
  }

  const isActive = phase === 'running' || phase === 'waiting' || phase === 'compacting';
  const elapsedMs = computeTurnElapsedMs(turnSteps, isActive, nowMs);

  let statusTitle: string;
  let subtitle = '';
  if (phase === 'compacting') {
    statusTitle = '正在压缩';
    subtitle = '整理上下文摘要…';
  } else if (phase === 'waiting') {
    statusTitle = '等待审批';
    subtitle = waitingStepLabel || '等待确认操作';
  } else if (phase === 'running') {
    statusTitle = '执行中';
    subtitle = runningStepLabel || extractLatestFocusSubtitle(rawState, turnSteps);
  } else if (phase === 'error') {
    statusTitle = isCanceledOrInterruptedStatus(lastTurnStep?.status) ? '已中止' : '执行失败';
    subtitle = failedCount > 0 ? `${failedCount} 个步骤失败` : '';
  } else {
    statusTitle = '已完成';
  }

  return {
    phase,
    statusTitle,
    subtitle,
    toolCount: steps.length,
    failedCount,
    elapsedMs,
    isActive,
    steps,
  };
}
