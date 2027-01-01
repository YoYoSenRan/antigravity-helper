import { METRIC_GAP } from '../ui/text.ts';
import { formatTokenCount, formatTps } from './context.ts';
import type { TextTranslator, UiLocale } from './i18n.ts';
import { cleanModelLabel } from './quota.ts';
import { parseProtobufTimestampMs } from './sidebar.ts';
import { extractSubagentRowStatsFromState, formatSubagentModelBadge } from './subagents.ts';

export type TurnProgressPhase = 'running' | 'waiting' | 'compacting' | 'error' | 'done';
export type ProgressStepState = 'running' | 'waiting' | 'error' | 'done';
export type PlanStepStatus = 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';
export type TurnWaitTimingKind = 'waiting' | 'compacting' | 'retrying' | 'mixed';

export interface ProgressStrings {
  sectionTitle: string;
  compactingTitle: string;
  compactingSubtitle: string;
  waitingTitle: string;
  waitingConfirmSubtitle: string;
  stoppingTitle: string;
  subagentRunningTitle: string;
  waitingSubagentLabel: string;
  subagentsRunningLabel: (count: number) => string;
  runningTitle: string;
  thinkingTitle: string;
  respondingTitle: string;
  canceledTitle: string;
  failedTitle: string;
  failedStepsSubtitle: (count: number) => string;
  doneTitle: string;
  initializingHint: string;
  retryingModel: (waitSec: number, suffix: string) => string;
  collapseSteps: string;
  expandAllSteps: (count: number) => string;
  roundLabel: (n: number) => string;
  roundReplyTag: string;
  roundReplyingTag: string;
  roundThoughtTag: string;
  roundsToolsBadge: (rounds: number, tools: number) => string;
  llmTimeLabel: string;
  toolTimeLabel: string;
  waitGenericLabel: string;
  cacheDropShort: (currPct: number, reasonText?: string, expected?: boolean) => string;
  cacheDropFlag: string;
  cacheDropReasons: Record<CacheDropReason, string>;
  cacheDropSingleJump: (roundNum: number, reasonText: string) => string;
  cacheDropMultiFlag: (count: number) => string;
  cacheDropCycleFlag: (idx: number, total: number, roundNum: number) => string;
  retryFlag: (count: number) => string;
  retryCycleFlag: (idx: number, total: number, roundNum: number) => string;
  backToBottomAction: string;
  parallelTag: (count: number) => string;
  compactedFlag: (count: number) => string;
  backgroundFlag: (count: number) => string;
  showArgsAction: string;
  showOutputAction: string;
  copyAction: string;
  copiedAction: string;
  pinHint: string;
  unpinAction: string;
}

const EN_PROGRESS_STRINGS: ProgressStrings = {
  sectionTitle: 'Task Progress',
  compactingTitle: 'Compacting',
  compactingSubtitle: 'Summarizing context…',
  waitingTitle: 'Awaiting approval',
  waitingConfirmSubtitle: 'Waiting for confirmation',
  stoppingTitle: 'Stopping',
  subagentRunningTitle: 'Subagent running',
  waitingSubagentLabel: 'Waiting for subagent',
  subagentsRunningLabel: (n) => (n === 1 ? '1 subagent' : `${n} subagents`),
  runningTitle: 'Running',
  thinkingTitle: 'Thinking',
  respondingTitle: 'Generating reply',
  canceledTitle: 'Stopped',
  failedTitle: 'Failed',
  failedStepsSubtitle: (n) => (n === 1 ? '1 step failed' : `${n} steps failed`),
  doneTitle: 'Completed',
  initializingHint: 'Initializing',
  retryingModel: (waitSec, suffix) =>
    waitSec > 0 ? `Retrying model in ${waitSec}s${suffix}` : `Retrying model${suffix}`,
  collapseSteps: 'Show fewer steps',
  expandAllSteps: (n) => `Show all ${n} steps`,
  roundLabel: (n) => `Round ${n}`,
  roundReplyTag: 'Reply',
  roundReplyingTag: 'Replying',
  roundThoughtTag: 'Thought',
  roundsToolsBadge: (rounds, tools) =>
    rounds > 0 && tools > 0
      ? `${rounds}R ${tools}T`
      : rounds > 0
        ? `${rounds}R`
        : String(tools),
  llmTimeLabel: 'Model',
  toolTimeLabel: 'Tools',
  waitGenericLabel: 'Wait',
  cacheDropShort: (currPct, reasonText, expected) =>
    expected
      ? `Cache ${currPct}%${reasonText ? `${METRIC_GAP}${reasonText}` : ''}`
      : `Cache ${currPct}% ↓${reasonText ? `${METRIC_GAP}${reasonText}` : ''}`,
  cacheDropFlag: 'Cache drop',
  cacheDropReasons: {
    compacted: 'Compacted',
    model_switched: 'Model switch',
    ttl_expired: 'Expired',
    retried: 'Retry',
    prefix_changed: 'Prefix',
    server_miss: 'Miss',
  },
  cacheDropSingleJump: (roundNum, reasonText) => `R${roundNum} Cache drop (${reasonText})`,
  cacheDropMultiFlag: (n) => `Cache drop ×${n}`,
  cacheDropCycleFlag: (idx, total, roundNum) => `Cache drop ${idx}/${total} R${roundNum}`,
  retryFlag: (n) => `Retry ×${n}`,
  retryCycleFlag: (idx, total, roundNum) => `Retry ${idx}/${total} R${roundNum}`,
  backToBottomAction: 'Back to bottom ↓',
  parallelTag: (n) => `Parallel ×${n}`,
  compactedFlag: (n) => `Compact ×${n}`,
  backgroundFlag: (n) => `Bg ${n}`,
  showArgsAction: 'Args',
  showOutputAction: 'Output',
  copyAction: 'Copy',
  copiedAction: 'Copied',
  pinHint: 'Click row to pin',
  unpinAction: 'Unpin ×',
};

const ZH_PROGRESS_STRINGS: ProgressStrings = {
  sectionTitle: '任务进度',
  compactingTitle: '正在压缩',
  compactingSubtitle: '整理上下文摘要…',
  waitingTitle: '等待审批',
  waitingConfirmSubtitle: '等待确认操作',
  stoppingTitle: '正在中止',
  subagentRunningTitle: '子智能体运行中',
  waitingSubagentLabel: '等待子代理',
  subagentsRunningLabel: (n) => `${n} 子代理运行中`,
  runningTitle: '执行中',
  thinkingTitle: '思考中',
  respondingTitle: '正在输出回复',
  canceledTitle: '已中止',
  failedTitle: '执行失败',
  failedStepsSubtitle: (n) => `${n} 个步骤失败`,
  doneTitle: '已完成',
  initializingHint: '正在初始化',
  retryingModel: (waitSec, suffix) =>
    waitSec > 0 ? `模型重试中 ${waitSec}s${suffix}` : `模型重试中${suffix}`,
  collapseSteps: '收起较早步骤',
  expandAllSteps: (n) => `展开全部 ${n} 条步骤`,
  roundLabel: (n) => `第 ${n} 轮`,
  roundReplyTag: '回复',
  roundReplyingTag: '回复中',
  roundThoughtTag: '思考',
  roundsToolsBadge: (rounds, tools) =>
    rounds > 0 && tools > 0
      ? `${rounds} 轮 ${tools} 工具`
      : rounds > 0
        ? `${rounds} 轮`
        : String(tools),
  llmTimeLabel: '模型',
  toolTimeLabel: '工具',
  waitGenericLabel: '等待',
  cacheDropShort: (currPct, reasonText, expected) =>
    expected
      ? `缓存 ${currPct}%${reasonText ? `${METRIC_GAP}${reasonText}` : ''}`
      : `缓存 ${currPct}% ↓${reasonText ? `${METRIC_GAP}${reasonText}` : ''}`,
  cacheDropFlag: '缓存骤降',
  cacheDropReasons: {
    compacted: '压缩重建',
    model_switched: '切模型',
    ttl_expired: '过期',
    retried: '重试',
    prefix_changed: '前缀变动',
    server_miss: '未命中',
  },
  cacheDropSingleJump: (roundNum, reasonText) => `第 ${roundNum} 轮缓存骤降（${reasonText}）`,
  cacheDropMultiFlag: (n) => `缓存骤降 ×${n}`,
  cacheDropCycleFlag: (idx, total, roundNum) => `缓存骤降 ${idx}/${total} 第 ${roundNum} 轮`,
  retryFlag: (n) => `重试 ×${n}`,
  retryCycleFlag: (idx, total, roundNum) => `重试 ${idx}/${total} 第 ${roundNum} 轮`,
  backToBottomAction: '回到底部 ↓',
  parallelTag: (n) => `并行 ×${n}`,
  compactedFlag: (n) => `压缩 ×${n}`,
  backgroundFlag: (n) => `后台 ${n}`,
  showArgsAction: '入参',
  showOutputAction: '输出',
  copyAction: '复制',
  copiedAction: '已复制',
  pinHint: '点击行可钉住',
  unpinAction: '取消钉住 ×',
};

export function getProgressStrings(locale: UiLocale): ProgressStrings {
  return locale === 'zh' ? ZH_PROGRESS_STRINGS : EN_PROGRESS_STRINGS;
}

export interface TurnProgressLiveSummary {
  status?: unknown;
  notFullyIdle?: unknown;
  killed?: unknown;
  hasRunningSubagents?: unknown;
  hasActiveSubagents?: unknown;
  waitingSteps?: unknown;
  backgroundTaskCount?: unknown;
  lastUserInputTime?: unknown;
  interrupted?: unknown;
}

export interface ExtractTurnProgressOptions {
  locale?: UiLocale;
  translator?: TextTranslator | null;
  liveSummary?: TurnProgressLiveSummary | null;
  includeTrace?: boolean;
}

export interface PlanStepItem {
  key: string;
  title: string;
  status: PlanStepStatus;
}

export interface PlanProgressSnapshot {
  items: PlanStepItem[];
  completedCount: number;
  totalCount: number;
  pct: number;
  activeTitle: string;
}

export interface ProgressStepPopoverData {
  toolName: string;
  startedAtMs: number | null;
  filePath: string;
  lineRange: string;
  diffAdded: number | null;
  diffRemoved: number | null;
  command: string;
  cwd: string;
  exitCode: number | null;
  outputLines: string[];
  errorCode: string;
  errorMessage: string;
  note: string;
}

export interface ProgressStepItem {
  id: string;
  label: string;
  detail: string;
  state: ProgressStepState;
  durationMs: number | null;
  popover: ProgressStepPopoverData;
  toolName?: string;
  roundId?: string | null;
}

export type CacheDropReason =
  | 'compacted'
  | 'model_switched'
  | 'ttl_expired'
  | 'retried'
  | 'prefix_changed'
  | 'server_miss';

export interface ProgressRoundCacheDrop {
  prevPct: number;
  currPct: number;
  reason: CacheDropReason;
  expected: boolean;
  prevCacheRead: number;
  currCacheRead: number;
  prevPrompt: number;
  currPrompt: number;
  recomputedInput: number;
  gapMs: number | null;
  prevModel?: string;
  currModel?: string;
}

export interface ProgressRoundItem {
  id: string;
  roundNumber: number;
  modelLabel: string;
  state: 'running' | 'done' | 'error';
  durationMs: number | null;
  ttftMs: number | null;
  genMs: number | null;
  tps: number | null;
  cacheHitPct: number | null;
  cacheDrop: ProgressRoundCacheDrop | null;
  retryCount: number;
  parallelCount: number;
  stepIds: string[];
  hasReplyText?: boolean;
  hasThinkingText?: boolean;
}

export interface ProgressSysEventItem {
  id: string;
  kind: 'checkpoint' | 'error';
  label: string;
  detail: string;
  state: 'running' | 'done' | 'error';
  durationMs: number | null;
  startedAtMs: number | null;
}

export type ProgressTraceEntry =
  | { kind: 'round'; id: string; round: ProgressRoundItem }
  | { kind: 'step'; id: string; step: ProgressStepItem }
  | { kind: 'sys'; id: string; event: ProgressSysEventItem };

export interface TurnTimingBreakdown {
  llmMs: number;
  toolMs: number;
  waitMs: number;
  waitKind: TurnWaitTimingKind;
}

export interface TurnUnderlyingSignals {
  cacheDrop: ProgressRoundCacheDrop | null;
  cacheDropRoundId: string | null;
  cacheDropRoundIds: string[];
  cacheDropRoundNumbers: number[];
  retryCount: number;
  retryRoundIds: string[];
  retryRoundNumbers: number[];
  compactionCount: number;
  backgroundCount: number;
  activeHook: string;
}

export interface ProgressDetailKpi {
  label: string;
  value: string;
  tone?: 'ok' | 'warn' | 'err';
}

export interface ProgressNodeDetail {
  id: string;
  kind: 'round' | 'step' | 'sys';
  title?: string;
  badge?: string;
  badgeTone?: 'ok' | 'warn' | 'err';
  toolName?: string;
  kpis?: ProgressDetailKpi[];
  summaryLines: string[];
  warnNote: string;
  warnEvidence?: string;
  warnTone?: 'warn' | 'muted';
  errorCode: string;
  errorMessage: string;
  timingMeta: string;
  outputText: string;
  argsJson: string;
  hasArgs: boolean;
  hasOutput: boolean;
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
  plan: PlanProgressSnapshot | null;
  roundCount: number;
  timeline: ProgressTraceEntry[];
  timing: TurnTimingBreakdown;
  signals: TurnUnderlyingSignals;
}

export interface SubagentProgressStepItem {
  id: string;
  label: string;
  toolName: string;
  state: ProgressStepState;
  durationMs: number | null;
}

export interface SubagentProgressSnapshot {
  cascadeId: string;
  phase: TurnProgressPhase;
  headline: string;
  roundCount: number;
  toolCount: number;
  failedCount: number;
  modelBadge: string;
  elapsedMs: number;
  llmMs: number;
  toolMs: number;
  waitMs: number;
  isActive: boolean;
  recentSteps: SubagentProgressStepItem[];
}

export interface TurnSubagentInvocation {
  cascadeId: string;
  title: string;
  startedAtMs: number | null;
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
const QUEUED_STATUS_NUM = 11;
const WAITING_STATUS_NUM = 9;
const DONE_STATUS_NUM = 3;
const DROPPED_STATUS_NUMS = new Set<number>([4, 5]);
const ERROR_STATUS_NUMS = new Set<number>([6, 7, 12]);

type CascadeRunStatusKind = 'unspecified' | 'idle' | 'running' | 'canceling' | 'busy';

function normalizeRunStatus(status: unknown): CascadeRunStatusKind {
  if (typeof status === 'number' || typeof status === 'bigint') {
    const n = Number(status);
    if (n === 1) return 'idle';
    if (n === 2) return 'running';
    if (n === 3) return 'canceling';
    if (n === 4) return 'busy';
    return 'unspecified';
  }
  if (typeof status === 'string') {
    const upper = status.trim().toUpperCase();
    if (!upper || upper.includes('UNSPECIFIED')) return 'unspecified';
    if (upper.includes('CANCEL')) return 'canceling';
    if (upper.includes('RUNNING')) return 'running';
    if (upper.includes('BUSY')) return 'busy';
    if (upper.includes('IDLE')) return 'idle';
  }
  return 'unspecified';
}

function isQueuedStepStatus(status: unknown): boolean {
  if (typeof status === 'number' || typeof status === 'bigint') {
    return Number(status) === QUEUED_STATUS_NUM;
  }
  if (typeof status === 'string') {
    return status.trim().toUpperCase().includes('QUEUED');
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function basenameFromNormalizedPath(normalized: string): string {
  if (!normalized) return '';
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function basenameOfPath(raw: string): string {
  return basenameFromNormalizedPath(normalizePathText(raw));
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

const REDUNDANT_PREFIX_VERBS: Readonly<Record<string, RegExp>> = /*#__PURE__*/ (() => {
  const out: Record<string, RegExp> = {};
  for (const row of 'ran,running:ran|run|running;edited,editing:edited|edit|editing;created,creating:created|create|creating;read,reading:read|reading;searched,searching:searched|search|searching;listed,listing:listed|list|listing'.split(';')) {
    const [keys, pat] = row.split(':');
    const re = new RegExp(`^(?:${pat})\\s+`, 'i');
    for (const k of keys.split(',')) out[k] = re;
  }
  return out;
})();

/**
 * Fallback Chinese translations & gerund normalization for English action verbs in progress labels.
 * Packed as a single SSOT table expanded once into exact lookup maps.
 */
const { verbZh: PROGRESS_ACTION_VERB_ZH, gerundBase: PROGRESS_ERROR_GERUND_TO_BASE } = /*#__PURE__*/ (() => {
  const specs =
    'analyze|分析;edit|编辑;read,-,reading|读取;view|查看;create|创建;write,wrote,writing|写入;run,ran,running|运行;' +
    'execute|执行;search|搜索;list|列出;find,found,finding|查找|已找到;explore|探索;delete|删除;remove|移除;' +
    'update|更新;check|检查;verify,verified,verifying|验证;inspect|检查;invoke|调用;call|调用;fetch|获取;' +
    'open|打开;browse|浏览;navigate|导航;build,built,building|构建;test|测试;install|安装;start|启动;' +
    'stop,stopped,stopping|停止;restart|重启;fix|修复;add|添加;copy,copied,copying|复制;move|移动;' +
    'rename|重命名;download|下载;upload|上传;query,queried,querying|查询;scan,scanned,scanning|扫描;' +
    'parse|解析;compare|对比;sample|采样;watch|监听;wait|等待;monitor|监控;sync|同步;push|推送;pull|拉取;' +
    'commit,committed,committing|提交;merge|合并;clone|克隆;publish|发布;release|发布;clean|清理;lint|检查;' +
    'format,formatted,formatting|格式化;compile|编译;extract|提取;generate|生成;validate|校验;audit|审计;' +
    'review|审查;trigger|触发;restore|恢复;reset,reset,resetting|重置;revert|回退;diff|比对;export|导出;' +
    'import|导入;save|保存;load|加载;refresh|刷新;kill|终止;cancel|取消;retry,retried,retrying|重试;' +
    'resume|恢复;pause|暂停;configure|配置;upgrade|升级;schedule|调度';
  const verbZh: Record<string, string> = {};
  const gerundBase: Record<string, string> = {};
  for (const row of specs.split(';')) {
    const [forms, zh, pastZh] = row.split('|');
    const [base, customPast, customIng] = forms.split(',');
    const stemE = base.endsWith('e') ? base.slice(0, -1) : base;
    const past = customPast === '-' ? '' : customPast || (base.endsWith('e') ? `${base}d` : `${base}ed`);
    const ing = customIng || `${stemE}ing`;
    verbZh[base] = zh;
    if (past) verbZh[past] = pastZh || `已${zh}`;
    verbZh[ing] = `正在${zh}`;
    gerundBase[ing] = base[0].toUpperCase() + base.slice(1);
  }
  return { verbZh, gerundBase };
})();

const CONTEXTUAL_PREFIX_BASE_COLLISIONS: Readonly<Record<string, string>> = {
  running: '运行中',
  view: '视图',
};

const PROGRESS_TOOL_LABELS_ZH: Readonly<Record<string, string>> = /*#__PURE__*/ (() => {
  const out: Record<string, string> = {};
  for (const row of (
    'read_file,view_file:读取;view_file_outline:查看大纲;view_code_item:查看代码;read_resource:读取资源;' +
    'edit_file,replace_file_content,multi_replace_file_content:编辑;write_file,write_to_file:写入;' +
    'delete_file:删除;list_dir:列出目录;list_resources:列出资源;grep_search:搜索;find_by_name:查找文件;' +
    'code_search:代码搜索;search_web:网页搜索;read_url_content:读取网页;run_command:运行命令;' +
    'command_status:检查命令;send_command_input:发送命令输入;invoke_subagent:调用子智能体;' +
    'define_subagent:定义子智能体;manage_subagents:管理子智能体;send_message:发送消息;' +
    'manage_task:管理任务;schedule:定时任务;run_workflow:运行工作流;ask_question:询问用户;' +
    'search_marketplace:搜索插件市场;list_plugin_accounts:查看插件账号;call_mcp_tool:调用 MCP 工具;' +
    'mcp_tool:MCP 工具;generic,tool call:工具调用'
  ).split(';')) {
    const [keys, label] = row.split(':');
    for (const k of keys.split(',')) out[k] = label;
  }
  return out;
})();

const FILE_VAL_KEYS = ['filePath', 'absolutePathUri', 'directoryPathUri'] as const;
const FILE_ARG_KEYS = ['Path', 'AbsolutePath', 'TargetFile', 'DirectoryPath'] as const;
const CMD_ARG_KEYS = ['CommandLine', 'commandLine', 'command'] as const;
const QUERY_VAL_KEYS = ['query', 'pattern'] as const;
const QUERY_ARG_KEYS = ['Query', 'query', 'Pattern'] as const;

function pickStr(rec: Record<string, unknown> | null | undefined, keys: readonly string[]): string {
  if (!rec) return '';
  for (let i = 0; i < keys.length; i += 1) {
    const s = readTrimmedString(rec[keys[i]!]);
    if (s) return s;
  }
  return '';
}

const LEADING_VERB_RE = /^([A-Za-z]+)\s+([\s\S]+)$/;

function toTitleCaseWord(word: string): string {
  if (!word) return word;
  return word[0].toUpperCase() + word.slice(1).toLowerCase();
}

function translateActionPrefix(
  prefix: string,
  translator: TextTranslator | null,
  hasBody: boolean
): string {
  if (!prefix || !translator) return prefix;
  const lower = prefix.toLowerCase();
  const translated = translator.translate(prefix)?.trim() ?? null;
  const exact =
    translator.lookupExact(prefix) ??
    translator.lookupExact(toTitleCaseWord(prefix)) ??
    (translated && translated.toLowerCase() !== lower ? translated : null);

  if (exact) {
    if (hasBody && CONTEXTUAL_PREFIX_BASE_COLLISIONS[lower] === exact) {
      return PROGRESS_ACTION_VERB_ZH[lower] ?? exact;
    }
    return exact;
  }

  return PROGRESS_ACTION_VERB_ZH[lower] ?? prefix;
}

function localizeSummaryText(text: string, translator: TextTranslator | null): string {
  if (!text || !translator) return text;
  const full = translator.translate(text)?.trim();
  if (full && full !== text) {
    return full;
  }
  const m = text.match(LEADING_VERB_RE);
  if (!m) return text;
  const verb = m[1];
  const rest = m[2].trim();
  const lower = verb.toLowerCase();
  if (!rest || !Object.prototype.hasOwnProperty.call(PROGRESS_ACTION_VERB_ZH, lower)) {
    return text;
  }
  const translatedVerb = translateActionPrefix(verb, translator, true);
  return translatedVerb && translatedVerb !== verb ? `${translatedVerb} ${rest}` : text;
}

function localizeToolName(
  name: string,
  translator: TextTranslator | null
): { text: string; localized: boolean } {
  if (!name || !translator) return { text: name, localized: false };
  const exact = translator.lookupExact(name);
  if (exact) return { text: exact, localized: true };
  const key = name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
  if (Object.prototype.hasOwnProperty.call(PROGRESS_TOOL_LABELS_ZH, key)) {
    return { text: PROGRESS_TOOL_LABELS_ZH[key], localized: true };
  }
  return { text: name, localized: false };
}

function partContainsToken(parts: readonly string[], token: string): boolean {
  const lower = token.toLowerCase();
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i].toLowerCase();
    if (
      p === lower ||
      p.endsWith(` ${lower}`) ||
      p.endsWith(`/${lower}`) ||
      p.endsWith(`:${lower}`) ||
      p.startsWith(`${lower}:`) ||
      p.startsWith(`${lower}#`) ||
      p.startsWith(`${lower} `) ||
      p.includes(`/${lower}:`) ||
      p.includes(`/${lower}#`) ||
      p.includes(` ${lower}:`) ||
      p.includes(` ${lower}#`) ||
      p.includes(` ${lower} `)
    ) {
      return true;
    }
  }
  return false;
}

function extractRenderInfoParts(
  val: Record<string, unknown> | null
): { prefix: string; body: string; rawTitle: string } | null {
  const result = val && isRecord(val.result) ? val.result : null;
  const renderInfo = result && isRecord(result.stepRenderInfo) ? result.stepRenderInfo : null;
  if (!renderInfo) return null;

  const partsOut: string[] = [];
  if (Array.isArray(renderInfo.titleParts)) {
    for (const partWrap of renderInfo.titleParts) {
      if (!isRecord(partWrap) || !isRecord(partWrap.part)) continue;
      const pCase = readTrimmedString(partWrap.part.case);
      const pVal = partWrap.part.value;
      if (pCase === 'text' && typeof pVal === 'string' && pVal.trim()) {
        const text = pVal.trim();
        if (!partContainsToken(partsOut, text)) {
          partsOut.push(text);
        }
      } else if ((pCase === 'file' || pCase === 'fileDiff') && isRecord(pVal)) {
        const uri = readTrimmedString(pVal.uri);
        const base = basenameOfPath(uri);
        if (base && !partContainsToken(partsOut, base)) {
          partsOut.push(base);
        }
      } else if (pCase === 'agent' && isRecord(pVal)) {
        const title = readTrimmedString(pVal.title);
        if (title && !partContainsToken(partsOut, title)) {
          partsOut.push(title);
        }
      }
    }
  }

  let body = partsOut.length > 0 ? partsOut.join(' ') : readTrimmedString(renderInfo.title);
  const prefix = readTrimmedString(renderInfo.titlePrefix);
  if (prefix && body) {
    const prefixLower = prefix.toLowerCase();
    const bodyLower = body.toLowerCase();
    if (bodyLower === prefixLower) {
      body = '';
    } else if (bodyLower.startsWith(`${prefixLower} `)) {
      body = body.slice(prefix.length).trim();
    } else {
      const verbRe = REDUNDANT_PREFIX_VERBS[prefixLower];
      if (verbRe && verbRe.test(body)) {
        body = body.replace(verbRe, '').trim();
      }
    }
    const rawTitle = body ? `${prefix} ${body}` : prefix;
    return { prefix, body, rawTitle };
  }

  const rawTitle = body || prefix;
  return rawTitle ? { prefix, body, rawTitle } : null;
}

const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const ERROR_CODE_PREFIX_RE = /^([A-Z][A-Z0-9_]{2,20})\s*[:\-]\s*(.+)$/;
const PROJECT_ROOT_SEGMENTS = new Set<string>([
  'src',
  'tests',
  'test',
  'packages',
  'apps',
  'app',
  'lib',
  'scripts',
  'docs',
]);

function normalizeErrorGerundWord(word: string): string {
  const mapped = PROGRESS_ERROR_GERUND_TO_BASE[word.toLowerCase()];
  if (!mapped) return word;
  return word[0] === word[0]?.toLowerCase() ? mapped.toLowerCase() : mapped;
}

function normalizeFailedLabelText(text: string): string {
  if (text.startsWith('正在') && text.length > 2) {
    return text.slice(2);
  }
  return text;
}

function formatRenderInfoTitle(
  info: { prefix: string; body: string; rawTitle: string },
  translator: TextTranslator | null,
  state?: ProgressStepState
): string {
  const effectivePrefix =
    state === 'error' && info.prefix ? normalizeErrorGerundWord(info.prefix) : info.prefix;
  const effectiveRawTitle =
    effectivePrefix && info.body
      ? `${effectivePrefix} ${info.body}`
      : effectivePrefix || info.body;

  if (!translator) return effectiveRawTitle;
  if (effectivePrefix) {
    const full = translator.translate(effectiveRawTitle)?.trim();
    if (full && full !== effectiveRawTitle) {
      return state === 'error' ? normalizeFailedLabelText(full) : full;
    }
    const displayPrefix = translateActionPrefix(effectivePrefix, translator, info.body.length > 0);
    const out = info.body ? `${displayPrefix} ${info.body}` : displayPrefix;
    return state === 'error' ? normalizeFailedLabelText(out) : out;
  }
  const out = localizeSummaryText(info.body, translator);
  return state === 'error' ? normalizeFailedLabelText(out) : out;
}

function localizeStepSummary(
  text: string,
  translator: TextTranslator | null,
  state?: ProgressStepState
): string {
  if (!text) return text;
  let source = text;
  if (state === 'error') {
    const m = source.match(LEADING_VERB_RE);
    if (m) {
      const normalized = normalizeErrorGerundWord(m[1]);
      if (normalized !== m[1]) {
        source = `${normalized} ${m[2]}`;
      }
    }
  }
  const localized = localizeSummaryText(source, translator);
  return state === 'error' ? normalizeFailedLabelText(localized) : localized;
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

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function normalizePathText(raw: string): string {
  let cleaned = raw.replace(/^file:\/\//i, '').replace(/^"|"$/g, '').trim();
  if (!cleaned) return '';
  if (cleaned.includes('%')) {
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // Keep original string on malformed URI escape.
    }
  }
  return cleaned.replace(/\\/g, '/').replace(/\/+$/g, '');
}

function formatCompactFilePath(raw: string): string {
  const normalized = normalizePathText(raw);
  if (!normalized) return '';
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 2) return parts.join('/');

  for (let i = 1; i < parts.length - 1; i += 1) {
    if (PROJECT_ROOT_SEGMENTS.has(parts[i])) {
      return parts.slice(i).join('/');
    }
  }

  return parts.length > 3 ? parts.slice(-3).join('/') : parts.join('/');
}

/**
 * Splits a compact file path into a muted directory prefix and highlighted filename.
 */
export function splitCompactFilePath(filePath: string): { dir: string; file: string } {
  const trimmed = filePath.trim();
  if (!trimmed) return { dir: '', file: '' };
  const slashIdx = trimmed.lastIndexOf('/');
  if (slashIdx < 0) return { dir: '', file: trimmed };
  return {
    dir: trimmed.slice(0, slashIdx + 1),
    file: trimmed.slice(slashIdx + 1),
  };
}

function readPositiveInt(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'bigint') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

function readNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'bigint') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

function formatLineRangeText(start: number | null, end: number | null): string {
  if (start === null) return '';
  if (end !== null && end > start) return `${start}–${end}`;
  if (end !== null && end === start) return String(start);
  return `${start}+`;
}

function extractTailOutputLines(raw: string, maxLines = 2): string[] {
  if (!raw) return [];
  const cleaned = raw.replace(ANSI_ESCAPE_RE, '');
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  return lines.slice(-maxLines).map((line) => truncateText(line, 140));
}

function extractStepPopoverData(
  step: Record<string, unknown>,
  args: Record<string, unknown> | null,
  startMs: number | null,
  state: ProgressStepState,
  label: string
): ProgressStepPopoverData {
  const stepCase = getStepCase(step);
  const val = getStepValue(step);
  const rawToolName = getToolName(step);
  const toolName = rawToolName || (stepCase && stepCase !== 'generic' ? stepCase : '');

  const result = val && isRecord(val.result) ? val.result : null;
  const renderInfo = result && isRecord(result.stepRenderInfo) ? result.stepRenderInfo : null;

  let rawFilePath = '';
  let startLine: number | null = null;
  let endLine: number | null = null;
  let diffAdded: number | null = null;
  let diffRemoved: number | null = null;
  let agentSubtitle = '';

  if (Array.isArray(renderInfo?.titleParts)) {
    for (const partWrap of renderInfo.titleParts) {
      if (!isRecord(partWrap) || !isRecord(partWrap.part)) continue;
      const pCase = readTrimmedString(partWrap.part.case);
      const pVal = partWrap.part.value;
      if ((pCase === 'file' || pCase === 'fileDiff') && isRecord(pVal)) {
        const uri = readTrimmedString(pVal.uri);
        if (uri && !rawFilePath) rawFilePath = uri;
        if (pCase === 'file') {
          startLine ??= readPositiveInt(pVal.startLine);
          endLine ??= readPositiveInt(pVal.endLine);
        } else if (isRecord(pVal.diffStats)) {
          diffAdded ??= readNonNegativeInt(pVal.diffStats.additions);
          diffRemoved ??= readNonNegativeInt(pVal.diffStats.deletions);
        }
      } else if (pCase === 'agent' && isRecord(pVal) && !agentSubtitle) {
        agentSubtitle = readTrimmedString(pVal.subtitle);
      }
    }
  }

  let command = '';
  let rawCwd = '';
  let exitCode: number | null = null;
  let rawOutput = '';
  let markdownNote = '';

  if (Array.isArray(renderInfo?.contentBlocks)) {
    for (const blockWrap of renderInfo.contentBlocks) {
      if (!isRecord(blockWrap) || !isRecord(blockWrap.block)) continue;
      const bCase = readTrimmedString(blockWrap.block.case);
      const bVal = blockWrap.block.value;
      if (bCase === 'terminal' && isRecord(bVal)) {
        if (!command) command = readTrimmedString(bVal.command);
        if (!rawCwd) rawCwd = readTrimmedString(bVal.cwd);
        if (exitCode === null && typeof bVal.exitCode === 'number' && Number.isFinite(bVal.exitCode)) {
          exitCode = Math.trunc(bVal.exitCode);
        }
        if (!rawOutput && typeof bVal.output === 'string') {
          rawOutput = bVal.output;
        }
      } else if (bCase === 'markdown' && typeof bVal === 'string' && !markdownNote) {
        markdownNote = firstLine(bVal).replace(/^#+\s*/, '').trim();
      } else if (bCase === 'agent' && isRecord(bVal) && !agentSubtitle) {
        agentSubtitle = readTrimmedString(bVal.subtitle);
      }
    }
  }

  if (!markdownNote && typeof renderInfo?.markdown === 'string') {
    markdownNote = firstLine(renderInfo.markdown).replace(/^#+\s*/, '').trim();
  }

  if (stepCase === 'runCommand' || rawToolName === 'run_command' || command) {
    command ||= readTrimmedString(val?.commandLine) || pickStr(args, CMD_ARG_KEYS);
    rawCwd ||= readTrimmedString(val?.cwd) || pickStr(args, ['Cwd', 'cwd']);
    if (exitCode === null && typeof val?.exitCode === 'number' && Number.isFinite(val.exitCode)) {
      exitCode = Math.trunc(val.exitCode);
    }
    if (!rawOutput) {
      const combined = val && isRecord(val.combinedOutput) ? val.combinedOutput : null;
      rawOutput =
        (typeof combined?.full === 'string' ? combined.full : '') ||
        (typeof val?.output === 'string' ? val.output : '');
    }
  }

  rawFilePath ||= pickStr(val, FILE_VAL_KEYS) || pickStr(args, FILE_ARG_KEYS);
  startLine ??= readPositiveInt(val?.startLine ?? args?.StartLine ?? args?.startLine);
  endLine ??= readPositiveInt(val?.endLine ?? args?.EndLine ?? args?.endLine);

  const { code: errorCode, message: errorMessage } = extractStepErrorParts(step, 240, true);

  let note = '';
  if (state === 'waiting') {
    const req = isRecord(step.requestedInteraction) ? step.requestedInteraction : null;
    const interaction = req && isRecord(req.interaction) ? req.interaction : null;
    if (interaction?.case === 'permission' && isRecord(interaction.value)) {
      note = readTrimmedString(interaction.value.actionDescription);
    }
    note ||= pickStr(args, ['Description', 'description']);
  } else if (!errorMessage && !command && !rawFilePath) {
    const candidate =
      pickStr(val, QUERY_VAL_KEYS) ||
      pickStr(args, [...QUERY_ARG_KEYS, 'Url', 'url']) ||
      agentSubtitle ||
      markdownNote;
    if (candidate && candidate !== label) note = candidate;
  }

  const normalizedCommand = command ? truncateText(command.replace(/\s*\r?\n\s*/g, ' '), 260) : '';
  const compactCwd = rawCwd ? basenameOfPath(rawCwd) : '';
  const outputLines = extractTailOutputLines(rawOutput, 2);

  return {
    toolName,
    startedAtMs: startMs,
    filePath: formatCompactFilePath(rawFilePath),
    lineRange: formatLineRangeText(startLine, endLine),
    diffAdded,
    diffRemoved,
    command: normalizedCommand,
    cwd: compactCwd,
    exitCode,
    outputLines,
    errorCode,
    errorMessage,
    note: note ? truncateText(note.replace(/\s+/g, ' '), 200) : '',
  };
}

function extractStepLabel(
  step: Record<string, unknown>,
  translator: TextTranslator | null,
  state?: ProgressStepState,
  parsedArgs?: Record<string, unknown> | null
): { label: string; detail: string } {
  const meta = isRecord(step.metadata) ? step.metadata : null;
  const taskDetails = isRecord(step.taskDetails) ? step.taskDetails : null;
  const stepCase = getStepCase(step);
  const val = getStepValue(step);
  const toolName = getToolName(step);

  const summary = readTrimmedString(meta?.toolSummary);
  if (isUsefulSummary(summary)) {
    const label = localizeStepSummary(summary, translator, state);
    return { label, detail: toolName && toolName !== summary ? `${label} (${toolName})` : label };
  }

  const action = readTrimmedString(meta?.toolAction);
  if (isUsefulSummary(action)) {
    const label = localizeStepSummary(action, translator, state);
    return { label, detail: toolName && toolName !== action ? `${label} (${toolName})` : label };
  }

  const taskTitle = readTrimmedString(taskDetails?.title);
  const taskId = readTrimmedString(taskDetails?.id);
  if (
    taskTitle &&
    taskTitle !== 'Task ""' &&
    taskTitle !== `Task "${taskId}"` &&
    isUsefulSummary(taskTitle)
  ) {
    const label = localizeStepSummary(taskTitle, translator, state);
    return { label, detail: label };
  }

  const renderInfo = extractRenderInfoParts(val);
  if (renderInfo && isUsefulSummary(renderInfo.rawTitle)) {
    const label = formatRenderInfoTitle(renderInfo, translator, state);
    return {
      label,
      detail: toolName && !label.includes(toolName) ? `${label} (${toolName})` : label,
    };
  }

  const args = parsedArgs !== undefined ? parsedArgs : parseToolArgs(step);

  if (stepCase === 'runCommand' || toolName === 'run_command') {
    const cmd = firstLine(readTrimmedString(val?.commandLine) || pickStr(args, ['CommandLine', 'commandLine']));
    if (cmd) {
      if (translator) {
        const prefix = translateActionPrefix('Run', translator, true);
        return { label: `${prefix} ${cmd}`, detail: cmd };
      }
      return { label: cmd, detail: cmd };
    }
    const fallback = localizeToolName('run_command', translator).text;
    return { label: fallback, detail: fallback };
  }

  const filePath = pickStr(val, FILE_VAL_KEYS) || pickStr(args, FILE_ARG_KEYS);
  if (filePath) {
    const normalizedPath = normalizePathText(filePath);
    const base = basenameFromNormalizedPath(normalizedPath);
    if (base) {
      const rawPrefix = toolName || stepCase;
      const loc = rawPrefix ? localizeToolName(rawPrefix, translator) : { text: '', localized: false };
      const label = loc.text ? (loc.localized ? `${loc.text} ${base}` : `${loc.text}: ${base}`) : base;
      const detail = loc.text ? `${loc.text}: ${normalizedPath}` : normalizedPath;
      return { label, detail };
    }
  }

  const query = pickStr(val, QUERY_VAL_KEYS) || pickStr(args, QUERY_ARG_KEYS);
  if (query) {
    const rawPrefix = toolName || stepCase;
    const loc = rawPrefix ? localizeToolName(rawPrefix, translator) : { text: '', localized: false };
    const label = loc.text ? (loc.localized ? `${loc.text} ${query}` : `${loc.text}: ${query}`) : query;
    return { label, detail: label };
  }

  if (toolName) {
    const loc = localizeToolName(toolName, translator);
    return { label: loc.text, detail: loc.localized ? `${loc.text} (${toolName})` : toolName };
  }
  if (stepCase) {
    const loc = localizeToolName(stepCase, translator);
    return { label: loc.text, detail: loc.localized ? `${loc.text} (${stepCase})` : stepCase };
  }
  const fallback = localizeToolName('Tool call', translator).text;
  return { label: fallback, detail: fallback };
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
  nowMs: number,
  fallbackStartMs: number | null = null
): number {
  if (turnSteps.length === 0) {
    return isActive && fallbackStartMs !== null && nowMs > fallbackStartMs
      ? Math.max(0, nowMs - fallbackStartMs)
      : 0;
  }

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

  if (totalMs === 0 && isActive && fallbackStartMs !== null && nowMs > fallbackStartMs) {
    return Math.max(0, nowMs - fallbackStartMs);
  }

  return Math.max(0, totalMs);
}

function extractExecutionStatusHint(
  state: Record<string, unknown>,
  nowMs: number,
  translator: TextTranslator | null,
  strings: ProgressStrings
): string {
  const execStatus = isRecord(state.executionStatus) ? state.executionStatus : null;
  const inner = execStatus && isRecord(execStatus.status) ? execStatus.status : null;
  if (!inner) return '';

  const statusCase = readTrimmedString(inner.case);
  if (statusCase === 'initialization') {
    const raw = readTrimmedString(inner.value);
    return raw ? localizeSummaryText(raw, translator) : strings.initializingHint;
  }
  if (statusCase === 'modelRequest') {
    const val = isRecord(inner.value) ? inner.value : null;
    const attempt = val ? Number(val.attempt) || 0 : 0;
    const maxAttempts = val ? Number(val.maxAttempts) || 0 : 0;
    const retryAtMs = val ? parseProtobufTimestampMs(val.retryAt) : null;
    const waitSec = retryAtMs !== null ? Math.max(0, Math.ceil((retryAtMs - nowMs) / 1000)) : 0;
    const suffix = attempt > 0 && maxAttempts > 0 ? ` (${attempt}/${maxAttempts})` : '';
    return strings.retryingModel(waitSec, suffix);
  }
  return '';
}

function extractTurnFallbackStartMs(
  state: Record<string, unknown>,
  lastUserStep: Record<string, unknown> | null,
  liveSummary: TurnProgressLiveSummary | null
): number | null {
  const fromUserStep = lastUserStep ? extractStepStartMs(lastUserStep) : null;
  if (fromUserStep !== null) return fromUserStep;

  if (Array.isArray(state.turns) && state.turns.length > 0) {
    for (let i = state.turns.length - 1; i >= 0; i -= 1) {
      const turn = state.turns[i];
      if (!isRecord(turn)) continue;
      const startMs = parseProtobufTimestampMs(turn.startTimeMs ?? turn.startTime);
      if (startMs !== null) return startMs;
    }
  }

  return liveSummary ? parseProtobufTimestampMs(liveSummary.lastUserInputTime) : null;
}

function extractSummaryWaitingLabel(
  liveSummary: TurnProgressLiveSummary | null,
  translator: TextTranslator | null
): string {
  if (!liveSummary || !Array.isArray(liveSummary.waitingSteps) || liveSummary.waitingSteps.length === 0) {
    return '';
  }
  for (let i = 0; i < liveSummary.waitingSteps.length; i += 1) {
    const entry = liveSummary.waitingSteps[i];
    if (!isRecord(entry)) continue;
    const step = isRecord(entry.step) ? entry.step : entry;
    const label = extractStepLabel(step, translator).label;
    if (label && label !== '工具调用' && label !== 'Tool call') {
      return label;
    }
  }
  return '';
}

function findCurrentTurnUserIdx(validSteps: readonly Record<string, unknown>[]): number {
  let queuedFallbackIdx = -1;
  let hasResponseAfter = false;

  for (let i = validSteps.length - 1; i >= 0; i -= 1) {
    const step = validSteps[i];
    const stepCase = getStepCase(step);
    const statusKind = normalizeStatusCode(step.status);
    if (statusKind === 'dropped') continue;

    if (stepCase === 'userInput') {
      if (isQueuedStepStatus(step.status) && !hasResponseAfter) {
        if (queuedFallbackIdx < 0) queuedFallbackIdx = i;
        continue;
      }
      return i;
    }
    hasResponseAfter = true;
  }

  return queuedFallbackIdx;
}

function extractLatestFocusSubtitle(
  state: Record<string, unknown>,
  turnSteps: readonly Record<string, unknown>[],
  translator: TextTranslator | null
): string {
  const directFocus = readTrimmedString(state.activeFocus);
  if (directFocus) return localizeSummaryText(directFocus, translator);

  for (let i = turnSteps.length - 1; i >= 0; i -= 1) {
    const step = turnSteps[i];
    if (getToolName(step) !== 'update_focus') continue;
    const val = getStepValue(step);
    const info = extractRenderInfoParts(val);
    if (info) return formatRenderInfoTitle(info, translator);
    const args = parseToolArgs(step);
    const focusArg = readTrimmedString(args?.focus);
    if (focusArg) return localizeSummaryText(focusArg, translator);
  }
  return '';
}

function isPlannerStreamingReply(
  turnSteps: readonly Record<string, unknown>[],
  isExplicitlyFullyIdle: boolean
): boolean {
  if (isExplicitlyFullyIdle) return false;
  for (let i = turnSteps.length - 1; i >= 0; i -= 1) {
    const step = turnSteps[i];
    if (getStepCase(step) !== 'plannerResponse') continue;
    const statusKind = normalizeStatusCode(step.status);
    if (statusKind !== 'active' && statusKind !== 'waiting') return false;
    const val = getStepValue(step);
    return Boolean(readTrimmedString(val?.response) || readTrimmedString(val?.modifiedResponse));
  }
  return false;
}

/**
 * Host pre-invocation `context_summary` hook runs briefly at the start of every turn even when
 * no compaction occurs; mirror Antigravity's own 5s `startedAt` gate before treating it as compacting.
 */
export const CONTEXT_SUMMARY_COMPACTING_MIN_MS = 5_000;

/**
 * Returns milliseconds remaining before an active `context_summary` hook qualifies as compacting:
 * `0` once elapsed >= 5s (actively compacting), `> 0` during the pre-invocation grace window,
 * or `null` when no timed `context_summary` hook is active.
 */
export function getContextSummaryHookRemainingMs(
  state: Record<string, unknown> | null | undefined,
  nowMs = Date.now()
): number | null {
  if (!isRecord(state)) return null;
  const activeHook = isRecord(state.activeHook) ? state.activeHook : null;
  if (activeHook?.hookName !== 'context_summary') return null;
  const startedAtMs = parseProtobufTimestampMs(activeHook.startedAt);
  if (startedAtMs === null) return null;
  return Math.max(0, startedAtMs + CONTEXT_SUMMARY_COMPACTING_MIN_MS - nowMs);
}

function isStateCompacting(
  state: Record<string, unknown>,
  turnSteps: readonly Record<string, unknown>[],
  allowStepFallback = true,
  nowMs = Date.now()
): boolean {
  if (getContextSummaryHookRemainingMs(state, nowMs) === 0) return true;
  if (!allowStepFallback) return false;
  const last = turnSteps[turnSteps.length - 1];
  if (!last) return false;
  if (getStepCase(last) === 'checkpoint') {
    const val = getStepValue(last);
    if (val?.intentOnly === true) return false;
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

/**
 * Formats a step start timestamp as local HH:MM:SS.
 */
export function formatProgressClockTime(epochMs: number | null): string {
  if (epochMs === null || !Number.isFinite(epochMs) || epochMs <= 0) return '';
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

const VALID_PLAN_STATUSES = new Set<PlanStepStatus>([
  'pending',
  'in_progress',
  'done',
  'skipped',
  'failed',
]);

const PLAN_MD_MARKER_MAP: Readonly<Record<string, PlanStepStatus>> = {
  ' ': 'pending',
  '>': 'in_progress',
  x: 'done',
  X: 'done',
  '-': 'skipped',
  '!': 'failed',
};

const PLAN_MD_LINE_RE = /^\s*[-*]\s+\[([ >xX\-!])\]\s+(.+?)\s*$/;

function parsePlanStepArray(raw: unknown): Array<{ title: string; status: PlanStepStatus }> | null {
  let candidate = raw;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (isRecord(candidate) && 'steps' in candidate) {
    return parsePlanStepArray(candidate.steps);
  }
  if (!Array.isArray(candidate)) return null;

  const out: Array<{ title: string; status: PlanStepStatus }> = [];
  for (let i = 0; i < candidate.length; i += 1) {
    const entry = candidate[i];
    if (!isRecord(entry)) continue;
    const title = readTrimmedString(entry.title);
    if (!title) continue;
    const rawStatus = readTrimmedString(entry.status);
    const status: PlanStepStatus = VALID_PLAN_STATUSES.has(rawStatus as PlanStepStatus)
      ? (rawStatus as PlanStepStatus)
      : 'pending';
    out.push({ title, status });
  }
  return out.length > 0 ? out : null;
}

function parsePlanMarkdown(markdown: unknown): Array<{ title: string; status: PlanStepStatus }> | null {
  if (typeof markdown !== 'string' || !markdown.trim()) return null;
  const out: Array<{ title: string; status: PlanStepStatus }> = [];
  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const match = PLAN_MD_LINE_RE.exec(lines[i]);
    if (!match) continue;
    const title = match[2].trim();
    if (!title) continue;
    const status = PLAN_MD_MARKER_MAP[match[1]] ?? 'pending';
    out.push({ title, status });
  }
  return out.length > 0 ? out : null;
}

function parseUpdateStepsRecord(
  step: Record<string, unknown>
): Array<{ title: string; status: PlanStepStatus }> | null {
  if (getToolName(step) !== 'update_steps' || step.error) return null;
  const val = getStepValue(step);
  const result = val && isRecord(val.result) ? val.result : null;
  const renderInfo = result && isRecord(result.stepRenderInfo) ? result.stepRenderInfo : null;
  const fromMarkdown =
    parsePlanMarkdown(renderInfo?.markdown) ??
    parsePlanMarkdown(result?.markdown) ??
    parsePlanMarkdown(val?.markdown);

  const statusKind = normalizeStatusCode(step.status);
  if (statusKind === 'dropped') {
    return fromMarkdown;
  }
  if (statusKind === 'error') {
    return null;
  }
  if (fromMarkdown) return fromMarkdown;

  if (getStepCase(step) === 'generic' && val && isRecord(val.args)) {
    const fromArgs = parsePlanStepArray(val.args.steps);
    if (fromArgs) return fromArgs;
  }

  const meta = isRecord(step.metadata) ? step.metadata : null;
  const toolCall = meta && isRecord(meta.toolCall) ? meta.toolCall : null;
  return parsePlanStepArray(toolCall?.argumentsJson);
}

/**
 * Extracts the latest native `update_steps` checklist from the current turn's trajectory steps.
 * Mirrors Antigravity's own checklist parser (markdown fallback + generic args + argumentsJson).
 */
export function extractPlanProgress(
  turnSteps: readonly Record<string, unknown>[]
): PlanProgressSnapshot | null {
  let latest: Array<{ title: string; status: PlanStepStatus }> | null = null;
  for (let i = 0; i < turnSteps.length; i += 1) {
    const parsed = parseUpdateStepsRecord(turnSteps[i]);
    if (parsed) {
      latest = parsed;
    }
  }
  if (!latest || latest.length === 0) return null;

  const seenKeys = new Set<string>();
  const items: PlanStepItem[] = [];
  let completedCount = 0;
  let activeTitle = '';

  for (let i = 0; i < latest.length; i += 1) {
    const entry = latest[i];
    const baseKey = entry.title.toLowerCase().replace(/\s+/g, ' ');
    let key = baseKey;
    for (let suffix = 2; seenKeys.has(key); suffix += 1) {
      key = `${baseKey}#${suffix}`;
    }
    seenKeys.add(key);

    if (entry.status === 'done' || entry.status === 'skipped') {
      completedCount += 1;
    } else if (!activeTitle && entry.status === 'in_progress') {
      activeTitle = entry.title;
    }

    items.push({ key, title: entry.title, status: entry.status });
  }

  const totalCount = items.length;
  const pct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return {
    items,
    completedCount,
    totalCount,
    pct,
    activeTitle,
  };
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

const CACHE_DROP_MIN_PROMPT = 20_000;
const CACHE_DROP_MIN_PREV_RATE = 0.5;
const CACHE_DROP_MIN_DELTA = 0.25;
const CACHE_DROP_TTL_GAP_MS = 5 * 60_000;
const CACHE_DROP_DILUTION_KEEP_RATIO = 0.85;
const CACHE_DROP_SHRINK_RATIO = 0.7;
const MODEL_EFFORT_TAIL_RE =
  /(?:\s*\((?:minimal|low|medium|high|extra\s+high|extra|max)\)|\s+(?:minimal|low|medium|high|extra\s+high|extra|max))$/i;
const MIN_ROUND_RATE_MS = 1_000;
const MAX_SANE_ROUND_TPS = 5_000;
const PARALLEL_GAP_MS = 1_500;
const MAX_DETAIL_OUTPUT_LINES = 14;
const MAX_DETAIL_OUTPUT_CHARS = 1_600;
const MAX_DETAIL_ARGS_CHARS = 2_400;
const MAX_DETAIL_ARGS_SOURCE_CHARS = 65_536;

function extractStepErrorParts(
  step: Record<string, unknown>,
  maxLen: number,
  singleLine: boolean
): { code: string; message: string } {
  const val = getStepValue(step);
  const errObj = isRecord(step.error) ? step.error : val && isRecord(val.error) ? val.error : null;
  if (!errObj) return { code: '', message: '' };
  const rawFull = readTrimmedString(errObj.fullError);
  const raw =
    readTrimmedString(errObj.userErrorMessage) ||
    readTrimmedString(errObj.shortError) ||
    (singleLine ? firstLine(rawFull) : rawFull) ||
    readTrimmedString(errObj.message);
  let code = '';
  let message = '';
  if (raw) {
    const clean = raw.replace(ANSI_ESCAPE_RE, '').trim();
    const m = firstLine(clean).match(ERROR_CODE_PREFIX_RE);
    if (m) {
      code = m[1];
      const body = singleLine ? m[2].trim() : clean.slice(clean.indexOf(m[2])).trim();
      message = truncateText(singleLine ? body.replace(/\s+/g, ' ') : body, maxLen);
    } else {
      message = truncateText(singleLine ? clean.replace(/\s+/g, ' ') : clean, maxLen);
    }
  }
  if (!code) {
    const rc = errObj.errorCode;
    const cs =
      typeof rc === 'string' && rc.trim()
        ? rc.trim()
        : typeof rc === 'number' && Number.isFinite(rc) && rc > 0
          ? String(Math.trunc(rc))
          : '';
    if (cs && !message.includes(cs)) code = cs;
  }
  return { code, message };
}

function resolveStepNodeId(step: Record<string, unknown>, prefix: string, turnIdx: number): string {
  const meta = isRecord(step.metadata) ? step.metadata : null;
  const srcInfo =
    meta && isRecord(meta.sourceTrajectoryStepInfo) ? meta.sourceTrajectoryStepInfo : null;
  const idx = srcInfo?.stepIndex;
  if (idx !== undefined && idx !== null) return `${prefix}-${String(idx)}`;
  return prefix === 'step' ? `idx-${turnIdx}` : `${prefix}-idx-${turnIdx}`;
}

function sumMergedIntervalMs(intervals: [number, number][]): number {
  if (intervals.length === 0) return 0;
  if (intervals.length === 1) return Math.max(0, intervals[0][1] - intervals[0][0]);
  intervals.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [s, e] = intervals[0];
  for (let i = 1; i < intervals.length; i += 1) {
    const [ns, ne] = intervals[i];
    if (ns <= e) {
      if (ne > e) e = ne;
    } else {
      total += Math.max(0, e - s);
      s = ns;
      e = ne;
    }
  }
  return total + Math.max(0, e - s);
}

function hasParallelToolOverlap(windows: readonly [number, number][]): boolean {
  for (let i = 1; i < windows.length; i += 1) {
    if (windows[i][0] < windows[i - 1][1] || Math.abs(windows[i][0] - windows[i - 1][0]) <= PARALLEL_GAP_MS) {
      return true;
    }
  }
  return false;
}

function parseUsageInt(value: unknown): number {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n >= 0 ? n : 0;
  }
  return readNonNegativeInt(value) ?? 0;
}

function extractRetryCountFromMeta(meta: Record<string, unknown> | null): number {
  return meta && Array.isArray(meta.retryInfos) && meta.retryInfos.length > 1
    ? meta.retryInfos.length - 1
    : 0;
}

function hasConflictingRetryOut(
  meta: Record<string, unknown> | null,
  usage: Record<string, unknown>
): boolean {
  if (!meta || !Array.isArray(meta.retryInfos) || meta.retryInfos.length <= 1) return false;
  const attempts = meta.retryInfos.filter(
    (info): info is { usage: Record<string, unknown> } => isRecord(info) && isRecord(info.usage)
  );
  if (attempts.length <= 1) return false;
  const targetOut = parseUsageInt(usage.outputTokens);
  return attempts.some((info) => parseUsageInt(info.usage.outputTokens) !== targetOut);
}

interface CacheTrackState {
  prev: {
    prompt: number;
    cacheRead: number;
    rate: number;
    modelKey: string;
    modelName: string;
    endMs: number | null;
  } | null;
  sawCheckpoint: boolean;
  sawSystemMsg: boolean;
}

function normalizeCacheModelName(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return '';
  return trimmed.replace(MODEL_EFFORT_TAIL_RE, '').trim() || trimmed;
}

function recordInterRoundStep(track: CacheTrackState, step: Record<string, unknown>, stepCase: string): void {
  if (stepCase === 'checkpoint') {
    const val = getStepValue(step);
    if (val?.intentOnly !== true) track.sawCheckpoint = true;
    return;
  }
  if (
    stepCase === 'systemMessage' ||
    stepCase === 'ephemeralMessage' ||
    (stepCase !== 'userInput' && stepCase !== 'plannerResponse' && stepCase !== 'errorMessage' && !isToolStep(step))
  ) {
    track.sawSystemMsg = true;
  }
}

function extractRoundFromPlannerStep(
  step: Record<string, unknown>,
  turnIdx: number,
  roundNumber: number,
  nowMs: number,
  isIdle: boolean,
  track: CacheTrackState
) {
  const meta = isRecord(step.metadata) ? step.metadata : null;
  const usage = meta && isRecord(meta.modelUsage) ? meta.modelUsage : null;
  const statusKind = normalizeStatusCode(step.status);
  const hasError = Boolean(step.error) || statusKind === 'error';
  const isRunning = !isIdle && (statusKind === 'active' || statusKind === 'waiting');
  const state: ProgressRoundItem['state'] = isRunning ? 'running' : hasError ? 'error' : 'done';

  const created = parseProtobufTimestampMs(meta?.createdAt);
  const viewable = parseProtobufTimestampMs(meta?.viewableAt);
  const finished =
    parseProtobufTimestampMs(meta?.finishedGeneratingAt) ??
    parseProtobufTimestampMs(meta?.completedAt);

  const ttftMs = created !== null && viewable !== null && viewable >= created ? viewable - created : null;
  const genEnd = isRunning ? nowMs : finished;
  const genMs = viewable !== null && genEnd !== null && genEnd > viewable ? genEnd - viewable : null;
  const endMs = isRunning ? nowMs : (finished ?? viewable ?? created);
  const durationMs =
    created !== null && endMs !== null && endMs >= created
      ? endMs - created
      : ttftMs !== null || genMs !== null
        ? (ttftMs ?? 0) + (genMs ?? 0)
        : null;

  const input = usage ? parseUsageInt(usage.inputTokens) : 0;
  const cRead = usage ? parseUsageInt(usage.cacheReadTokens) : 0;
  const cWrite = usage ? parseUsageInt(usage.cacheWriteTokens) : 0;
  const thinkOut = usage ? parseUsageInt(usage.thinkingOutputTokens) : 0;
  const respOut = usage ? parseUsageInt(usage.responseOutputTokens) : 0;
  const rawOut = usage ? parseUsageInt(usage.outputTokens) : 0;
  const output = rawOut > 0 ? rawOut : respOut + thinkOut;

  const retryCount = extractRetryCountFromMeta(meta);
  const rawModel = readTrimmedString(meta?.modelLabel) || readTrimmedString(meta?.generatorModel);
  const modelLabel = rawModel ? cleanModelLabel(rawModel) || rawModel : '';
  const modelName = normalizeCacheModelName(modelLabel);
  const modelKey = modelName.toLowerCase();

  const prompt = input + cRead + cWrite;
  const rate = prompt > 0 ? cRead / prompt : null;
  const cacheHitPct = rate !== null ? Math.round(rate * 100) : null;

  let cacheDrop: ProgressRoundCacheDrop | null = null;
  let cacheDiluted: { prevCacheRead: number; currCacheRead: number; addedPrompt: number } | null = null;
  const prev = track.prev;
  if (
    prev &&
    rate !== null &&
    prev.prompt >= CACHE_DROP_MIN_PROMPT &&
    prev.rate >= CACHE_DROP_MIN_PREV_RATE &&
    (prompt >= CACHE_DROP_MIN_PROMPT || track.sawCheckpoint) &&
    prev.rate - rate >= CACHE_DROP_MIN_DELTA
  ) {
    if (prev.cacheRead > 0 && cRead >= prev.cacheRead * CACHE_DROP_DILUTION_KEEP_RATIO && prompt > prev.prompt) {
      cacheDiluted = {
        prevCacheRead: prev.cacheRead,
        currCacheRead: cRead,
        addedPrompt: prompt - prev.prompt,
      };
    } else {
      const gapMs = prev.endMs !== null && created !== null && created >= prev.endMs ? created - prev.endMs : null;
      let reason: CacheDropReason = 'server_miss';
      let expected = false;
      if (track.sawCheckpoint || prompt < prev.prompt * CACHE_DROP_SHRINK_RATIO) {
        reason = 'compacted';
        expected = true;
      } else if (prev.modelKey && modelKey && prev.modelKey !== modelKey) {
        reason = 'model_switched';
        expected = true;
      } else if (gapMs !== null && gapMs >= CACHE_DROP_TTL_GAP_MS) {
        reason = 'ttl_expired';
      } else if (retryCount > 0) {
        reason = 'retried';
      } else if (track.sawSystemMsg || (cRead > 0 && prev.cacheRead > 0 && cRead < prev.cacheRead * 0.5)) {
        reason = 'prefix_changed';
      }
      cacheDrop = {
        prevPct: Math.round(prev.rate * 100),
        currPct: Math.round(rate * 100),
        reason,
        expected,
        prevCacheRead: prev.cacheRead,
        currCacheRead: cRead,
        prevPrompt: prev.prompt,
        currPrompt: prompt,
        recomputedInput: input + cWrite,
        gapMs,
        ...(reason === 'model_switched' ? { prevModel: prev.modelName, currModel: modelName } : {}),
      };
    }
  }
  if (rate !== null && prompt > 0) {
    track.prev = { prompt, cacheRead: cRead, rate, modelKey, modelName, endMs };
    track.sawCheckpoint = false;
    track.sawSystemMsg = false;
  }

  let tps: number | null = null;
  if (usage && output > 0 && genMs !== null && genMs >= MIN_ROUND_RATE_MS && !hasConflictingRetryOut(meta, usage)) {
    const r = output / (genMs / 1000);
    if (Number.isFinite(r) && r > 0 && r <= MAX_SANE_ROUND_TPS) tps = r;
  }

  const val = getStepValue(step);
  const hasReplyText = Boolean(
    readTrimmedString(val?.modifiedResponse) || readTrimmedString(val?.response)
  );
  const hasThinkingText = Boolean(readTrimmedString(val?.thinking));

  const round: ProgressRoundItem = {
    id: resolveStepNodeId(step, 'round', turnIdx),
    roundNumber,
    modelLabel,
    state,
    durationMs,
    ttftMs,
    genMs,
    tps,
    cacheHitPct,
    cacheDrop,
    retryCount,
    parallelCount: 0,
    stepIds: [],
    ...(hasReplyText ? { hasReplyText: true } : {}),
    ...(hasThinkingText ? { hasThinkingText: true } : {}),
  };

  return {
    round,
    cacheDiluted,
    tokens: { input, cRead, cWrite, thinkOut, output },
    hasIntrinsicData: Boolean(usage || isRunning || retryCount > 0 || hasError || (durationMs ?? 0) > 0),
    interval: created !== null && endMs !== null && endMs > created ? ([created, endMs] as [number, number]) : null,
  };
}

function extractActiveHookName(rawState: Record<string, unknown>, isIdle: boolean): string {
  if (isIdle) return '';
  const active = isRecord(rawState.activeHook) ? readTrimmedString(rawState.activeHook.hookName) : '';
  if (active) return active;
  return isRecord(rawState.stepHooks) ? (Object.keys(rawState.stepHooks)[0] ?? '') : '';
}

function extractModelRetryAttempt(rawState: Record<string, unknown>): number {
  const exec = isRecord(rawState.executionStatus) && isRecord(rawState.executionStatus.status)
    ? rawState.executionStatus.status
    : null;
  if (!exec || readTrimmedString(exec.case) !== 'modelRequest' || !isRecord(exec.value)) return 0;
  const attempt = Number(exec.value.attempt) || 0;
  return attempt > 1 ? attempt - 1 : 0;
}

function formatBoundedArgsJson(step: Record<string, unknown>): string {
  const val = getStepValue(step);
  if (val && isRecord(val.args) && Object.keys(val.args).length > 0) {
    try {
      return truncateText(JSON.stringify(val.args, null, 2), MAX_DETAIL_ARGS_CHARS);
    } catch {
      return '';
    }
  }
  const meta = isRecord(step.metadata) ? step.metadata : null;
  const raw = readTrimmedString(meta && isRecord(meta.toolCall) ? meta.toolCall.argumentsJson : '');
  if (!raw) return '';
  if (raw.length > MAX_DETAIL_ARGS_SOURCE_CHARS) return truncateText(raw, MAX_DETAIL_ARGS_CHARS);
  try {
    const parsed = JSON.parse(raw);
    if (isRecord(parsed) && Object.keys(parsed).length === 0) return '';
    return truncateText(JSON.stringify(parsed, null, 2), MAX_DETAIL_ARGS_CHARS);
  } catch {
    return truncateText(raw, MAX_DETAIL_ARGS_CHARS);
  }
}

function sliceCurrentTurnSteps(rawState: Record<string, unknown>): {
  validSteps: Record<string, unknown>[];
  lastUserStep: Record<string, unknown> | null;
  turnSteps: Record<string, unknown>[];
} {
  const trajSlice = isRecord(rawState.trajectorySlice) ? rawState.trajectorySlice : null;
  const rawSteps = Array.isArray(trajSlice?.stepsInSlice) ? trajSlice.stepsInSlice : [];
  const validSteps: Record<string, unknown>[] = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    if (isRecord(rawSteps[i])) validSteps.push(rawSteps[i] as Record<string, unknown>);
  }
  const lastUserIdx = findCurrentTurnUserIdx(validSteps);
  return {
    validSteps,
    lastUserStep: lastUserIdx >= 0 ? validSteps[lastUserIdx] : null,
    turnSteps: lastUserIdx >= 0 ? validSteps.slice(lastUserIdx + 1) : validSteps,
  };
}

/**
 * Lazily extracts full underlying detail (metrics, formatted JSON args, multi-line output,
 * retry/error diagnostics) for a single expanded node only when the user opens it.
 */
export function extractProgressNodeDetail(
  rawState: unknown,
  nodeId: string,
  opts?: { locale?: UiLocale; nowMs?: number; translator?: TextTranslator | null; roundNumber?: number }
): ProgressNodeDetail | null {
  if (!nodeId || !isRecord(rawState)) return null;
  const isZh = (opts?.locale ?? 'en') === 'zh';
  const t = (zh: string, en: string) => (isZh ? zh : en);
  const nowMs = opts?.nowMs ?? Date.now();
  const { turnSteps } = sliceCurrentTurnSteps(rawState);
  if (turnSteps.length === 0) return null;

  const loopStatus = normalizeRunStatus(rawState.executorLoopStatus);
  const topStatus = normalizeRunStatus(rawState.status);
  const isIdle = (loopStatus !== 'unspecified' ? loopStatus : topStatus) === 'idle' && rawState.fullyIdle === true;

  const cacheTrack: CacheTrackState = { prev: null, sawCheckpoint: false, sawSystemMsg: false };
  let roundCounter = 0;

  for (let i = 0; i < turnSteps.length; i += 1) {
    const step = turnSteps[i];
    const stepCase = getStepCase(step);
    const statusKind = normalizeStatusCode(step.status);
    if (statusKind === 'dropped') continue;

    if (stepCase === 'plannerResponse') {
      const id = resolveStepNodeId(step, 'round', i);
      const parsed = extractRoundFromPlannerStep(step, i, roundCounter + 1, nowMs, isIdle, cacheTrack);
      if (parsed.hasIntrinsicData) {
        roundCounter += 1;
      }
      if (id !== nodeId) continue;
      const effectiveRoundNum =
        typeof opts?.roundNumber === 'number' && opts.roundNumber > 0
          ? opts.roundNumber
          : parsed.hasIntrinsicData
            ? roundCounter
            : roundCounter + 1;
      parsed.round.roundNumber = effectiveRoundNum;

      const { round: r, tokens: tk, cacheDiluted } = parsed;
      const l1: string[] = [];
      if (r.ttftMs !== null) l1.push(`${t('首字延迟', 'TTFT')} ${formatProgressStepDuration(r.ttftMs)}`);
      if (r.genMs !== null) l1.push(`${t('生成', 'Gen')} ${formatProgressStepDuration(r.genMs)}`);
      if (r.tps !== null) l1.push(`${formatTps(r.tps)} tok/s`);
      if (r.modelLabel) l1.push(r.modelLabel);

      const l2: string[] = [];
      if (tk.input > 0) l2.push(`${t('输入', 'In')} ${formatTokenCount(tk.input)}`);
      if (tk.cRead > 0) l2.push(`${t('缓存读取', 'Cache read')} ${formatTokenCount(tk.cRead)}`);
      if (tk.cWrite > 0) l2.push(`${t('缓存写入', 'Cache write')} ${formatTokenCount(tk.cWrite)}`);
      if (tk.thinkOut > 0) l2.push(`${t('思考', 'Think')} ${formatTokenCount(tk.thinkOut)}`);
      if (tk.output > 0) l2.push(`${t('输出', 'Out')} ${formatTokenCount(tk.output)}`);

      const warns: string[] = [];
      let warnEvidence = '';
      let warnTone: 'warn' | 'muted' = 'warn';
      const crLbl = t('缓存读取', 'Cache read');
      const recLbl = t('重算输入', 'Recomputed');
      const gapLbl = t('间隔', 'Gap');
      if (r.cacheDrop) {
        const d = r.cacheDrop;
        const pctSpan = `${d.prevPct}% → ${d.currPct}%`;
        const gapStr = formatProgressStepDuration(d.gapMs);
        warnTone = d.expected ? 'muted' : 'warn';
        if (d.reason === 'compacted') {
          warns.push(t(`上下文压缩重建：缓存命中 ${pctSpan}`, `Context compacted: cache hit ${pctSpan}`));
          warnEvidence = `${t('总上下文', 'Prompt')} ${formatTokenCount(d.prevPrompt)} → ${formatTokenCount(d.currPrompt)}${METRIC_GAP}${crLbl} ${formatTokenCount(d.prevCacheRead)} → ${formatTokenCount(d.currCacheRead)}`;
        } else if (d.reason === 'model_switched') {
          const pair = d.prevModel && d.currModel ? `${d.prevModel} → ${d.currModel}` : '';
          warns.push(
            t(
              `切换模型${pair ? `（${pair}）` : ''}：缓存重建 ${pctSpan}`,
              `Model switched${pair ? ` (${pair})` : ''}: cache rebuilt ${pctSpan}`
            )
          );
          const ev: string[] = [];
          if (d.recomputedInput > 0) ev.push(`${recLbl} ${formatTokenCount(d.recomputedInput)}`);
          if (gapStr) ev.push(`${gapLbl} ${gapStr}`);
          warnEvidence = ev.join(METRIC_GAP);
        } else {
          if (d.reason === 'ttl_expired') {
            warns.push(t(`间隔 ${gapStr} 缓存过期：缓存命中 ${pctSpan}`, `Cache expired after ${gapStr}: hit ${pctSpan}`));
          } else if (d.reason === 'retried') {
            warns.push(t(`请求重试后未命中：缓存命中 ${pctSpan}`, `Cache miss after retry: hit ${pctSpan}`));
          } else if (d.reason === 'prefix_changed') {
            warns.push(t(`前缀变动：缓存命中 ${pctSpan}`, `Prefix changed: cache hit ${pctSpan}`));
          } else {
            warns.push(t(`服务端未命中：缓存命中 ${pctSpan}`, `Server cache miss: hit ${pctSpan}`));
          }
          const ev: string[] = [`${crLbl} ${formatTokenCount(d.prevCacheRead)} → ${formatTokenCount(d.currCacheRead)}`];
          if (d.recomputedInput > 0) ev.push(`${recLbl} ${formatTokenCount(d.recomputedInput)}`);
          if (d.reason !== 'ttl_expired' && gapStr) {
            ev.push(`${gapLbl} ${gapStr}${d.reason === 'server_miss' ? t('（无压缩/切模型）', ' (no compact/model switch)') : ''}`);
          } else if (d.reason === 'server_miss') {
            ev.push(t('无压缩/切模型', 'No compact/model switch'));
          }
          warnEvidence = ev.join(METRIC_GAP);
        }
      } else if (cacheDiluted) {
        warnTone = 'muted';
        warns.push(t('前缀未失效（新增输入拉低占比）', 'Prefix intact (added input diluted hit rate)'));
        warnEvidence = `${crLbl} ${formatTokenCount(cacheDiluted.prevCacheRead)} → ${formatTokenCount(cacheDiluted.currCacheRead)}${METRIC_GAP}${t('新增输入', 'Added')} +${formatTokenCount(cacheDiluted.addedPrompt)}`;
      }
      if (r.retryCount > 0) {
        warnTone = 'warn';
        warns.push(t(`底层模型请求静默重试 ${r.retryCount} 次`, `Retried model request ${r.retryCount} time${r.retryCount > 1 ? 's' : ''}`));
      }
      const err = extractStepErrorParts(step, 480, false);
      const val = getStepValue(step);
      const meta = isRecord(step.metadata) ? step.metadata : null;
      const hasCalls = Array.isArray(val?.toolCalls) && val.toolCalls.length > 0;
      const kpis: ProgressDetailKpi[] = [];
      if (r.ttftMs !== null) kpis.push({ label: t('首字延迟', 'TTFT'), value: formatProgressStepDuration(r.ttftMs) });
      if (r.tps !== null) kpis.push({ label: t('生成速度', 'Speed'), value: `${formatTps(r.tps)} tok/s` });
      if (r.cacheHitPct !== null) {
        kpis.push({
          label: t('缓存命中', 'Cache'),
          value: `${r.cacheHitPct}%`,
          tone: r.cacheDrop ? (r.cacheDrop.expected ? undefined : 'warn') : r.cacheHitPct >= 80 ? 'ok' : undefined,
        });
      }
      const roundMeta: string[] = [];
      const rClk = formatProgressClockTime(parseProtobufTimestampMs(meta?.createdAt));
      if (rClk) roundMeta.push(rClk);
      if (r.durationMs !== null) roundMeta.push(`${t('总耗时', 'Total')} ${formatProgressStepDuration(r.durationMs)}`);
      if (r.genMs !== null) roundMeta.push(`${t('生成', 'Gen')} ${formatProgressStepDuration(r.genMs)}`);
      const title = r.hasReplyText && !hasCalls
        ? t(`第 ${r.roundNumber} 轮 · 回复`, `Round ${r.roundNumber} · Reply`)
        : t(`第 ${r.roundNumber} 轮模型请求`, `Round ${r.roundNumber}`);
      return {
        id,
        kind: 'round',
        title,
        badge: r.modelLabel || undefined,
        kpis: kpis.length > 0 ? kpis : undefined,
        summaryLines: [l1.join(METRIC_GAP), l2.join(METRIC_GAP)].filter(Boolean),
        warnNote: warns.join(METRIC_GAP),
        warnEvidence,
        warnTone: warns.length > 0 ? warnTone : undefined,
        errorCode: err.code,
        errorMessage: err.message,
        timingMeta: roundMeta.join(METRIC_GAP),
        outputText: '',
        argsJson: '',
        hasArgs: false,
        hasOutput: false,
      };
    }

    recordInterRoundStep(cacheTrack, step, stepCase);

    if (stepCase === 'checkpoint' || stepCase === 'errorMessage') {
      const id = resolveStepNodeId(step, 'sys', i);
      if (id !== nodeId) continue;
      const meta = isRecord(step.metadata) ? step.metadata : null;
      const startMs = parseProtobufTimestampMs(meta?.createdAt);
      const endMs = !isIdle && (statusKind === 'active' || statusKind === 'waiting') ? nowMs : extractStepEndMs(step);
      const durMs = startMs !== null && endMs !== null ? Math.max(0, endMs - startMs) : null;
      const err = extractStepErrorParts(step, 480, false);
      const val = getStepValue(step);
      const note = readTrimmedString(val?.message) || readTrimmedString(val?.summary) || err.message;
      const parts: string[] = [];
      const srcIdx = meta && isRecord(meta.sourceTrajectoryStepInfo) ? meta.sourceTrajectoryStepInfo.stepIndex : null;
      if (srcIdx !== undefined && srcIdx !== null) parts.push(`#${String(srcIdx)}`);
      if (durMs !== null) parts.push(formatProgressStepDuration(durMs));
      const clk = formatProgressClockTime(startMs);
      if (clk) parts.push(clk);
      const metaStr = parts.join(METRIC_GAP);
      return {
        id,
        kind: 'sys',
        title: stepCase === 'checkpoint' ? t('上下文压缩', 'Context compacted') : t('系统错误', 'System error'),
        badge: stepCase === 'errorMessage' ? (err.code || t('错误', 'Error')) : t('检查点', 'Checkpoint'),
        badgeTone: stepCase === 'errorMessage' ? 'err' : undefined,
        summaryLines: metaStr ? [metaStr] : [],
        warnNote: '',
        errorCode: err.code,
        errorMessage: stepCase === 'errorMessage' ? err.message : '',
        timingMeta: metaStr,
        outputText: note ? truncateText(note.replace(ANSI_ESCAPE_RE, ''), 1_200) : '',
        argsJson: '',
        hasArgs: false,
        hasOutput: Boolean(note),
      };
    }

    if (!isToolStep(step)) continue;
    const id = resolveStepNodeId(step, 'step', i);
    if (id !== nodeId) continue;

    const meta = isRecord(step.metadata) ? step.metadata : null;
    const val = getStepValue(step);
    const result = val && isRecord(val.result) ? val.result : null;
    const renderInfo = result && isRecord(result.stepRenderInfo) ? result.stepRenderInfo : null;
    const state: ProgressStepState =
      !isIdle && statusKind === 'waiting'
        ? 'waiting'
        : !isIdle && statusKind === 'active'
          ? 'running'
          : Boolean(step.error) || statusKind === 'error'
            ? 'error'
            : 'done';

    const created = parseProtobufTimestampMs(meta?.createdAt);
    const started =
      parseProtobufTimestampMs(meta?.startedAt) ?? parseProtobufTimestampMs(meta?.finishedGeneratingAt);
    const end = state === 'running' || state === 'waiting' ? nowMs : extractStepEndMs(step);
    const qMs = created !== null && started !== null && started - created >= 100 ? started - created : null;
    const eStart = started ?? created;
    const eMs = eStart !== null && end !== null && end >= eStart ? end - eStart : null;
    const movedBg = Boolean(
      isRecord(step.taskDetails) && parseProtobufTimestampMs(step.taskDetails.movedToBackgroundAt) !== null
    );

    const parsedArgs = parseToolArgs(step);
    const pop = extractStepPopoverData(step, parsedArgs, created, state, '');
    const err = extractStepErrorParts(step, 480, false);
    const stepTitle = extractStepLabel(step, opts?.translator ?? null, state, parsedArgs).label;

    let rawOut = '';
    if (Array.isArray(renderInfo?.contentBlocks)) {
      for (const bw of renderInfo.contentBlocks) {
        if (!isRecord(bw) || !isRecord(bw.block)) continue;
        const bc = readTrimmedString(bw.block.case);
        const bv = bw.block.value;
        if (bc === 'terminal' && isRecord(bv) && typeof bv.output === 'string' && !rawOut) rawOut = bv.output;
        else if (bc === 'markdown' && typeof bv === 'string' && !rawOut) rawOut = bv;
      }
    }
    if (!rawOut) {
      const comb = val && isRecord(val.combinedOutput) ? val.combinedOutput : null;
      rawOut =
        (typeof comb?.full === 'string' ? comb.full : '') ||
        (typeof val?.output === 'string' ? val.output : '') ||
        (typeof renderInfo?.markdown === 'string' ? renderInfo.markdown : '');
    }

    const outChunks: string[] = [];
    if (pop.command) outChunks.push(`$ ${pop.command}`);
    else if (pop.filePath) outChunks.push(pop.lineRange ? `${pop.filePath}:${pop.lineRange}` : pop.filePath);
    if (rawOut) {
      const cleaned = rawOut.replace(ANSI_ESCAPE_RE, '').trim();
      if (cleaned) {
        const lines = cleaned.split(/\r?\n/);
        outChunks.push(
          truncateText((lines.length > MAX_DETAIL_OUTPUT_LINES ? lines.slice(-MAX_DETAIL_OUTPUT_LINES) : lines).join('\n').trim(), MAX_DETAIL_OUTPUT_CHARS)
        );
      }
    } else if (pop.note && state !== 'waiting') {
      outChunks.push(pop.note);
    }
    const outputText = outChunks.join('\n').trim();
    const argsJson = formatBoundedArgsJson(step);

    const tParts: string[] = [];
    if (pop.exitCode !== null) tParts.push(`exit ${pop.exitCode}`);
    if ((pop.diffAdded ?? 0) > 0 || (pop.diffRemoved ?? 0) > 0) {
      tParts.push(
        [pop.diffAdded ? `+${pop.diffAdded}` : '', pop.diffRemoved ? `−${pop.diffRemoved}` : '']
          .filter(Boolean)
          .join(' ')
      );
    }
    if (qMs !== null) tParts.push(`${t('排队', 'Queue')} ${formatProgressStepDuration(qMs)}`);
    if (eMs !== null) tParts.push(`${t('执行', 'Exec')} ${formatProgressStepDuration(eMs)}`);
    const stepClk = formatProgressClockTime(created);
    if (stepClk) tParts.push(stepClk);
    if (movedBg) tParts.push(t('已转后台', 'Backgrounded'));
    if (pop.cwd) tParts.push(pop.cwd);

    const [badge, badgeTone]: [string, 'ok' | 'warn' | 'err' | undefined] =
      pop.exitCode !== null
        ? [`exit ${pop.exitCode}`, pop.exitCode === 0 ? 'ok' : 'err']
        : state === 'error'
          ? [t('失败', 'Failed'), 'err']
          : state === 'waiting'
            ? [t('等待审批', 'Waiting'), 'warn']
            : state === 'running'
              ? [t('执行中', 'Running'), undefined]
              : [t('成功', 'Done'), 'ok'];

    return {
      id,
      kind: 'step',
      title: stepTitle,
      badge,
      badgeTone,
      toolName: pop.toolName && pop.toolName !== 'generic' ? pop.toolName : undefined,
      summaryLines: [],
      warnNote: state === 'waiting' ? pop.note : '',
      errorCode: err.code || pop.errorCode,
      errorMessage: err.message || pop.errorMessage,
      timingMeta: tParts.join(METRIC_GAP),
      outputText,
      argsJson,
      hasArgs: argsJson.length > 0,
      hasOutput: outputText.length > 0,
    };
  }
  return null;
}

/**
 * Extracts a current/latest-turn Task Progress snapshot from an in-memory host AgentState object.
 * Aligns active/idle status with host CascadeRunStatus, executorLoopStatus, executionStatus,
 * and optional Redux trajectory summary signals; returns null when an idle turn has no tools or plan.
 */
export function extractTurnProgressSnapshot(
  rawState: unknown,
  nowMs: number = Date.now(),
  opts?: ExtractTurnProgressOptions
): TurnProgressSnapshot | null {
  if (!isRecord(rawState)) return null;
  const translator = opts?.translator ?? null;
  const locale: UiLocale = opts?.locale ?? (translator ? 'zh' : 'en');
  const isZh = locale === 'zh';
  const strings = getProgressStrings(locale);
  const liveSummary = opts?.liveSummary ?? null;
  const includeTrace = opts?.includeTrace !== false;

  const loopStatus = normalizeRunStatus(rawState.executorLoopStatus);
  const topStatus = normalizeRunStatus(rawState.status);
  const effectiveRunStatus = loopStatus !== 'unspecified' ? loopStatus : topStatus;
  const hasExplicitRunStatus = effectiveRunStatus !== 'unspecified';
  const isRunCanceling = effectiveRunStatus === 'canceling' || topStatus === 'canceling';
  const isRunBusyOrRunning =
    effectiveRunStatus === 'running' ||
    effectiveRunStatus === 'busy' ||
    topStatus === 'running' ||
    topStatus === 'busy';

  const summaryKilled = Boolean(liveSummary?.killed);
  const summaryHasRunningSubagents =
    !summaryKilled && Boolean(liveSummary?.hasRunningSubagents || liveSummary?.hasActiveSubagents);
  const summaryWaitingCount =
    !summaryKilled && Array.isArray(liveSummary?.waitingSteps) ? liveSummary.waitingSteps.length : 0;
  const summaryRunStatus = !summaryKilled ? normalizeRunStatus(liveSummary?.status) : 'unspecified';
  const summaryIsCanceling = !summaryKilled && summaryRunStatus === 'canceling';
  const summaryIsWorking =
    !summaryKilled &&
    (summaryRunStatus === 'running' || summaryRunStatus === 'busy' || summaryRunStatus === 'canceling');

  const isCanceling = isRunCanceling || (!hasExplicitRunStatus && summaryIsCanceling);
  const hasActiveStepHooks = isRecord(rawState.stepHooks) && Object.keys(rawState.stepHooks).length > 0;
  const executionHint = extractExecutionStatusHint(rawState, nowMs, translator, strings);
  const isRunActive =
    isRunBusyOrRunning ||
    isCanceling ||
    (!hasExplicitRunStatus && summaryIsWorking) ||
    hasActiveStepHooks ||
    Boolean(executionHint);
  const isExplicitlyFullyIdle =
    hasExplicitRunStatus &&
    effectiveRunStatus === 'idle' &&
    !isRunActive &&
    rawState.fullyIdle === true &&
    !summaryHasRunningSubagents &&
    summaryWaitingCount === 0;

  const { lastUserStep, turnSteps } = sliceCurrentTurnSteps(rawState);

  const compacting = isStateCompacting(rawState, turnSteps, !isExplicitlyFullyIdle, nowMs);
  const steps: ProgressStepItem[] = [];
  const timeline: ProgressTraceEntry[] = [];
  const llmIntervals: [number, number][] = [];
  const toolIntervals: [number, number][] = [];
  const waitIntervals: [number, number][] = [];
  let hasWaitingInterval = false;
  let hasCompactingInterval = false;

  let failedCount = 0;
  let waitingStepLabel = '';
  let runningStepLabel = '';
  let roundCount = 0;
  let retryCountTotal = extractModelRetryAttempt(rawState);
  let compactionCount = 0;
  let movedBgCount = 0;
  let sysEventCount = 0;
  let latestCacheDrop: ProgressRoundCacheDrop | null = null;
  let latestCacheDropRoundId: string | null = null;
  const cacheDropRoundIds: string[] = [];
  const cacheDropRoundNumbers: number[] = [];
  const retryRoundIds: string[] = [];
  const retryRoundNumbers: number[] = [];
  const cacheTrack: CacheTrackState = { prev: null, sawCheckpoint: false, sawSystemMsg: false };

  let pendingRound: {
    round: ProgressRoundItem;
    interval: [number, number] | null;
    committed: boolean;
    timelineIdx: number;
    hasIgnoredMetaTool: boolean;
    toolWindows: [number, number][];
  } | null = null;

  const finalizePendingRound = () => {
    if (!pendingRound) return;
    if (pendingRound.committed) {
      const r = pendingRound.round;
      if (hasParallelToolOverlap(pendingRound.toolWindows)) {
        r.parallelCount = r.stepIds.length;
      }
      const isSilentMetaOnlyRound =
        pendingRound.hasIgnoredMetaTool &&
        r.stepIds.length === 0 &&
        !r.hasReplyText &&
        r.state === 'done' &&
        !r.cacheDrop &&
        r.retryCount === 0;
      if (
        isSilentMetaOnlyRound &&
        pendingRound.timelineIdx >= 0 &&
        timeline[pendingRound.timelineIdx]?.id === r.id
      ) {
        timeline.splice(pendingRound.timelineIdx, 1);
        roundCount = Math.max(0, roundCount - 1);
      }
    }
    pendingRound = null;
  };

  const commitPendingRound = () => {
    if (!pendingRound || pendingRound.committed) return;
    pendingRound.committed = true;
    roundCount += 1;
    pendingRound.round.roundNumber = roundCount;
    if (pendingRound.interval) llmIntervals.push(pendingRound.interval);
    const drop = pendingRound.round.cacheDrop;
    if (drop && !drop.expected) {
      latestCacheDrop = drop;
      latestCacheDropRoundId = pendingRound.round.id;
      cacheDropRoundIds.push(pendingRound.round.id);
      cacheDropRoundNumbers.push(pendingRound.round.roundNumber);
    }
    if (pendingRound.round.retryCount > 0) {
      retryCountTotal += pendingRound.round.retryCount;
      retryRoundIds.push(pendingRound.round.id);
      retryRoundNumbers.push(pendingRound.round.roundNumber);
    }
    pendingRound.timelineIdx = timeline.length;
    timeline.push({ kind: 'round', id: pendingRound.round.id, round: pendingRound.round });
  };

  for (let i = 0; i < turnSteps.length; i += 1) {
    const step = turnSteps[i];
    const stepCase = getStepCase(step);
    const statusKind = normalizeStatusCode(step.status);
    if (statusKind === 'dropped') continue;

    if (includeTrace && stepCase === 'plannerResponse') {
      finalizePendingRound();
      const parsed = extractRoundFromPlannerStep(
        step,
        i,
        roundCount + 1,
        nowMs,
        isExplicitlyFullyIdle,
        cacheTrack
      );
      pendingRound = {
        round: parsed.round,
        interval: parsed.interval,
        committed: false,
        timelineIdx: -1,
        hasIgnoredMetaTool: false,
        toolWindows: [],
      };
      if (parsed.hasIntrinsicData) commitPendingRound();
      continue;
    }

    if (includeTrace) recordInterRoundStep(cacheTrack, step, stepCase);

    if (includeTrace && stepCase === 'checkpoint') {
      const val = getStepValue(step);
      if (val?.intentOnly === true) continue;
      finalizePendingRound();
      compactionCount += 1;
      sysEventCount += 1;
      const cpRunning = !isExplicitlyFullyIdle && (statusKind === 'active' || statusKind === 'waiting');
      const cpStart = extractStepStartMs(step);
      const cpEnd = cpRunning ? nowMs : extractStepEndMs(step);
      const cpDur = cpStart !== null && cpEnd !== null ? Math.max(0, cpEnd - cpStart) : null;
      if (cpStart !== null && cpEnd !== null && cpEnd > cpStart) {
        waitIntervals.push([cpStart, cpEnd]);
        hasCompactingInterval = true;
      }
      const id = resolveStepNodeId(step, 'sys', i);
      const cpLabel = cpRunning
        ? isZh
          ? '正在压缩上下文'
          : 'Compacting context'
        : isZh
          ? '上下文压缩'
          : 'Context compacted';
      timeline.push({
        kind: 'sys',
        id,
        event: {
          id,
          kind: 'checkpoint',
          label: cpLabel,
          detail: cpRunning ? strings.compactingSubtitle : cpLabel,
          state: cpRunning ? 'running' : 'done',
          durationMs: cpDur,
          startedAtMs: cpStart,
        },
      });
      continue;
    }

    if (includeTrace && stepCase === 'errorMessage') {
      finalizePendingRound();
      sysEventCount += 1;
      const err = extractStepErrorParts(step, 480, true);
      const id = resolveStepNodeId(step, 'sys', i);
      const fallback = isZh ? '系统异常' : 'System error';
      timeline.push({
        kind: 'sys',
        id,
        event: {
          id,
          kind: 'error',
          label: err.message ? truncateText(err.message, 80) : fallback,
          detail: err.message || fallback,
          state: 'error',
          durationMs: null,
          startedAtMs: extractStepStartMs(step),
        },
      });
      continue;
    }

    const metaToolName = getToolName(step);
    if (metaToolName && IGNORED_META_TOOLS.has(metaToolName)) {
      if (pendingRound) pendingRound.hasIgnoredMetaTool = true;
      continue;
    }

    if (!isToolStep(step)) continue;

    const hasError = Boolean(step.error) || statusKind === 'error';
    const state: ProgressStepState =
      !isExplicitlyFullyIdle && statusKind === 'waiting'
        ? 'waiting'
        : !isExplicitlyFullyIdle && statusKind === 'active'
          ? 'running'
          : hasError
            ? 'error'
            : 'done';
    if (state === 'error') failedCount += 1;

    const parsedArgs = parseToolArgs(step);
    const { label, detail } = extractStepLabel(step, translator, state, parsedArgs);
    if (state === 'waiting') waitingStepLabel = label;
    if (state === 'running') runningStepLabel = label;

    const startMs = extractStepStartMs(step);
    const meta = isRecord(step.metadata) ? step.metadata : null;
    const startedAtMs =
      parseProtobufTimestampMs(meta?.startedAt) ?? parseProtobufTimestampMs(meta?.finishedGeneratingAt);
    const endMs = state === 'running' || state === 'waiting' ? nowMs : extractStepEndMs(step);
    const durationMs = startMs !== null && endMs !== null ? Math.max(0, endMs - startMs) : null;
    if (isRecord(step.taskDetails) && parseProtobufTimestampMs(step.taskDetails.movedToBackgroundAt) !== null) {
      movedBgCount += 1;
    }

    const id = resolveStepNodeId(step, 'step', i);
    const popover = extractStepPopoverData(step, parsedArgs, startMs, state, label);

    let roundId: string | null = null;
    if (includeTrace && pendingRound) {
      commitPendingRound();
      roundId = pendingRound.round.id;
      pendingRound.round.stepIds.push(id);
      if (startMs !== null && endMs !== null) {
        pendingRound.toolWindows.push([startMs, Math.max(startMs, endMs)]);
      }
    }

    const stepItem: ProgressStepItem = {
      id,
      label,
      detail,
      state,
      durationMs,
      popover,
      toolName: popover.toolName,
      roundId,
    };
    steps.push(stepItem);

    if (includeTrace) {
      timeline.push({ kind: 'step', id, step: stepItem });
      if (startMs !== null && endMs !== null && endMs > startMs) {
        if (state === 'waiting') {
          waitIntervals.push([startMs, endMs]);
          hasWaitingInterval = true;
        } else {
          const effStart = startedAtMs !== null && startedAtMs < endMs ? startedAtMs : startMs;
          toolIntervals.push([effStart, endMs]);
        }
      }
    }
  }

  finalizePendingRound();
  const plan = extractPlanProgress(turnSteps);

  let hasAnyWaiting = false;
  let hasAnyRunning = false;
  let lastTurnStep: Record<string, unknown> | null = null;
  for (let i = 0; i < turnSteps.length; i += 1) {
    const step = turnSteps[i];
    const stepCase = getStepCase(step);
    const kind = normalizeStatusCode(step.status);
    if (stepCase === 'userInput' || kind === 'dropped') continue;
    lastTurnStep = step;
    if (isExplicitlyFullyIdle) continue;
    if (isRecord(step.taskDetails) && parseProtobufTimestampMs(step.taskDetails.movedToBackgroundAt) !== null) {
      continue;
    }
    if (kind === 'waiting') hasAnyWaiting = true;
    else if (kind === 'active') hasAnyRunning = true;
  }

  const hasWaiting = hasAnyWaiting || summaryWaitingCount > 0;
  const hasRunning = hasAnyRunning || isRunActive || summaryHasRunningSubagents;

  if (steps.length === 0 && sysEventCount === 0 && !compacting && !plan && !hasWaiting && !hasRunning) {
    return null;
  }

  const lastStepCase = lastTurnStep ? getStepCase(lastTurnStep) : '';
  const lastStepKind = lastTurnStep ? normalizeStatusCode(lastTurnStep.status) : 'unknown';
  const lastTurnErrored =
    lastStepCase === 'errorMessage' || lastStepKind === 'error' || Boolean(lastTurnStep?.error);

  const phase: TurnProgressPhase = compacting
    ? 'compacting'
    : hasWaiting
      ? 'waiting'
      : hasRunning
        ? 'running'
        : lastTurnErrored
          ? 'error'
          : 'done';

  const isActive = phase === 'running' || phase === 'waiting' || phase === 'compacting';
  const elapsedMs = computeTurnElapsedMs(
    turnSteps,
    isActive,
    nowMs,
    extractTurnFallbackStartMs(rawState, lastUserStep, liveSummary)
  );

  let statusTitle: string;
  let subtitle = '';
  if (phase === 'compacting') {
    statusTitle = strings.compactingTitle;
    subtitle = strings.compactingSubtitle;
  } else if (phase === 'waiting') {
    statusTitle = strings.waitingTitle;
    subtitle =
      waitingStepLabel || extractSummaryWaitingLabel(liveSummary, translator) || strings.waitingConfirmSubtitle;
  } else if (phase === 'running') {
    const focus = extractLatestFocusSubtitle(rawState, turnSteps, translator);
    const streamingReply =
      !runningStepLabel && isPlannerStreamingReply(turnSteps, isExplicitlyFullyIdle);
    let latestStepLabel = '';
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const lbl = steps[i].label;
      if (lbl && lbl !== '工具调用' && lbl !== 'Tool call') {
        latestStepLabel = lbl;
        break;
      }
    }
    if (isCanceling) {
      statusTitle = strings.stoppingTitle;
      subtitle = runningStepLabel || latestStepLabel;
    } else if (executionHint) {
      statusTitle = executionHint;
      subtitle = plan?.activeTitle || runningStepLabel || latestStepLabel;
    } else if (streamingReply) {
      statusTitle = strings.respondingTitle;
      subtitle = plan?.activeTitle || focus;
    } else if (plan?.activeTitle) {
      statusTitle = plan.activeTitle;
      const liveDetail =
        runningStepLabel || focus || (summaryHasRunningSubagents ? strings.subagentRunningTitle : '');
      subtitle = liveDetail && liveDetail !== statusTitle ? liveDetail : '';
    } else if (focus) {
      statusTitle = strings.runningTitle;
      subtitle = focus;
    } else if (runningStepLabel) {
      statusTitle = strings.runningTitle;
      subtitle = runningStepLabel;
    } else if (summaryHasRunningSubagents) {
      statusTitle = strings.subagentRunningTitle;
      subtitle = latestStepLabel;
    } else if (latestStepLabel) {
      statusTitle = strings.runningTitle;
      subtitle = latestStepLabel;
    } else {
      statusTitle = strings.thinkingTitle;
    }
  } else if (phase === 'error') {
    const execMeta = isRecord(rawState.executorMetadata) ? rawState.executorMetadata : null;
    const isCanceled =
      isCanceledOrInterruptedStatus(lastTurnStep?.status) ||
      Number(execMeta?.terminationReason) === 2 ||
      Boolean(liveSummary?.interrupted);
    statusTitle = isCanceled ? strings.canceledTitle : strings.failedTitle;
    subtitle = failedCount > 0 ? strings.failedStepsSubtitle(failedCount) : '';
  } else {
    statusTitle = strings.doneTitle;
    const doneFocus = extractLatestFocusSubtitle(rawState, turnSteps, translator);
    let donePlanTitle = '';
    if (plan) {
      for (let i = plan.items.length - 1; i >= 0; i -= 1) {
        if (plan.items[i].status === 'done') {
          donePlanTitle = plan.items[i].title;
          break;
        }
      }
    }
    subtitle = doneFocus || donePlanTitle;
  }

  const rawBgCmds = Array.isArray(rawState.backgroundCommands) ? rawState.backgroundCommands.length : 0;
  const summaryBgCnt =
    !summaryKilled && typeof liveSummary?.backgroundTaskCount === 'number'
      ? Math.max(0, Math.trunc(liveSummary.backgroundTaskCount))
      : 0;

  return {
    phase,
    statusTitle,
    subtitle,
    toolCount: steps.length,
    failedCount,
    elapsedMs,
    isActive,
    steps,
    plan,
    roundCount,
    timeline,
    timing: {
      llmMs: sumMergedIntervalMs(llmIntervals),
      toolMs: sumMergedIntervalMs(toolIntervals),
      waitMs: sumMergedIntervalMs(waitIntervals),
      waitKind:
        hasWaitingInterval && hasCompactingInterval
          ? 'mixed'
          : hasCompactingInterval
            ? 'compacting'
            : 'waiting',
    },
    signals: {
      cacheDrop: latestCacheDrop,
      cacheDropRoundId: latestCacheDropRoundId,
      cacheDropRoundIds,
      cacheDropRoundNumbers,
      retryCount: retryCountTotal,
      retryRoundIds,
      retryRoundNumbers,
      compactionCount,
      backgroundCount: Math.max(rawBgCmds, summaryBgCnt, movedBgCount),
      activeHook: extractActiveHookName(rawState, isExplicitlyFullyIdle),
    },
  };
}

const NOOP_ZH_TRANSLATOR: TextTranslator = {
  lookupExact: () => null,
  translate: (text: string) => text,
};

const SUBAGENT_UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Extracts subagent invocations launched during the current turn (used to keep recently completed
 * subagent cards and human-readable role titles aligned with the parent turn).
 */
export function extractTurnSubagentInvocations(rawState: unknown): TurnSubagentInvocation[] {
  if (!isRecord(rawState)) return [];
  const { turnSteps } = sliceCurrentTurnSteps(rawState);

  const out: TurnSubagentInvocation[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < turnSteps.length; i += 1) {
    const step = turnSteps[i];
    if (getToolName(step) !== 'invoke_subagent') continue;
    const val = getStepValue(step);
    const args = parseToolArgs(step);
    const result = val && isRecord(val.result) ? val.result : null;

    let cid =
      readTrimmedString(result?.conversationId) ||
      readTrimmedString(result?.cascadeId) ||
      readTrimmedString(val?.conversationId) ||
      readTrimmedString(val?.cascadeId);
    if (!cid && result) {
      const outText =
        readTrimmedString(result.output) ||
        readTrimmedString(result.response) ||
        readTrimmedString(result.text);
      const m = outText.match(SUBAGENT_UUID_RE);
      if (m) cid = m[0];
    }
    if (!cid) {
      const renderInfo = result && isRecord(result.stepRenderInfo) ? result.stepRenderInfo : null;
      if (Array.isArray(renderInfo?.titleParts)) {
        for (const pw of renderInfo.titleParts) {
          if (!isRecord(pw) || !isRecord(pw.part) || pw.part.case !== 'agent' || !isRecord(pw.part.value)) {
            continue;
          }
          const agentCid =
            readTrimmedString(pw.part.value.cascadeId) ||
            readTrimmedString(pw.part.value.conversationId);
          if (agentCid) {
            cid = agentCid;
            break;
          }
        }
      }
    }
    if (!cid) continue;
    const normCid = cid.toLowerCase();
    if (seen.has(normCid)) continue;
    seen.add(normCid);

    const title =
      readTrimmedString(args?.Role) ||
      readTrimmedString(args?.role) ||
      readTrimmedString(args?.TypeName) ||
      readTrimmedString(args?.typeName) ||
      '';
    out.push({
      cascadeId: normCid,
      title,
      startedAtMs: extractStepStartMs(step),
    });
  }
  return out;
}

/**
 * Extracts a compact, display-ready subagent progress snapshot reusing the main turn progress
 * extractor so in-memory and daemon SQLite subagents follow one identical status contract.
 */
export function buildSubagentProgressSnapshot(
  cascadeId: string,
  rawState: unknown,
  nowMs = Date.now(),
  opts?: {
    locale?: UiLocale;
    translator?: TextTranslator | null;
    liveSummary?: TurnProgressLiveSummary | null;
    fallbackModelLabel?: string;
    maxRecentSteps?: number;
  }
): SubagentProgressSnapshot | null {
  const locale = opts?.locale ?? 'en';
  const strings = getProgressStrings(locale);
  const effectiveTranslator =
    opts?.translator ?? (locale === 'zh' ? NOOP_ZH_TRANSLATOR : null);
  const snap = extractTurnProgressSnapshot(rawState, nowMs, {
    locale,
    translator: effectiveTranslator,
    liveSummary: opts?.liveSummary ?? null,
    includeTrace: true,
  });
  if (!snap) return null;

  const rowStats = extractSubagentRowStatsFromState(rawState);
  const modelBadge =
    rowStats?.modelBadge ||
    (opts?.fallbackModelLabel ? formatSubagentModelBadge(opts.fallbackModelLabel) : '');

  let headline = snap.statusTitle;
  if (snap.phase === 'running' && snap.statusTitle === strings.runningTitle && snap.subtitle) {
    headline = snap.subtitle;
  } else if (
    snap.phase === 'waiting' &&
    snap.subtitle &&
    snap.subtitle !== strings.waitingConfirmSubtitle
  ) {
    const sep = locale === 'zh' ? '：' : ': ';
    headline = `${strings.waitingTitle}${sep}${snap.subtitle}`;
  } else if (snap.phase === 'error' && snap.subtitle) {
    const sep = locale === 'zh' ? '：' : ': ';
    headline = `${snap.statusTitle}${sep}${snap.subtitle}`;
  }

  const maxRecent = Math.max(1, Math.min(8, opts?.maxRecentSteps ?? 5));
  const recentSteps: SubagentProgressStepItem[] = snap.steps.slice(-maxRecent).map((st) => ({
    id: st.id,
    label: st.label,
    toolName: st.toolName ?? '',
    state: st.state,
    durationMs: st.durationMs,
  }));

  return {
    cascadeId,
    phase: snap.phase,
    headline,
    roundCount: snap.roundCount,
    toolCount: snap.toolCount,
    failedCount: snap.failedCount,
    modelBadge,
    elapsedMs: snap.elapsedMs,
    llmMs: snap.timing.llmMs,
    toolMs: snap.timing.toolMs,
    waitMs: snap.timing.waitMs,
    isActive: snap.isActive,
    recentSteps,
  };
}
