import type { TextTranslator, UiLocale } from './i18n.ts';
import { parseProtobufTimestampMs } from './sidebar.ts';

export type TurnProgressPhase = 'running' | 'waiting' | 'compacting' | 'error' | 'done';
export type ProgressStepState = 'running' | 'waiting' | 'error' | 'done';
export type PlanStepStatus = 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';

export interface ProgressStrings {
  sectionTitle: string;
  compactingTitle: string;
  compactingSubtitle: string;
  waitingTitle: string;
  waitingConfirmSubtitle: string;
  stoppingTitle: string;
  subagentRunningTitle: string;
  runningTitle: string;
  thinkingTitle: string;
  canceledTitle: string;
  failedTitle: string;
  failedStepsSubtitle: (count: number) => string;
  doneTitle: string;
  initializingHint: string;
  retryingModel: (waitSec: number, suffix: string) => string;
  collapseSteps: string;
  expandAllSteps: (count: number) => string;
  footerTools: (total: number, failed: number) => string;
  footerElapsed: (clock: string) => string;
  stepStateRunning: string;
  stepStateWaiting: string;
  stepStateError: string;
}

const EN_PROGRESS_STRINGS: ProgressStrings = {
  sectionTitle: 'Task Progress',
  compactingTitle: 'Compacting',
  compactingSubtitle: 'Summarizing context…',
  waitingTitle: 'Awaiting approval',
  waitingConfirmSubtitle: 'Waiting for confirmation',
  stoppingTitle: 'Stopping',
  subagentRunningTitle: 'Subagent running',
  runningTitle: 'Running',
  thinkingTitle: 'Thinking',
  canceledTitle: 'Stopped',
  failedTitle: 'Failed',
  failedStepsSubtitle: (n) => (n === 1 ? '1 step failed' : `${n} steps failed`),
  doneTitle: 'Completed',
  initializingHint: 'Initializing',
  retryingModel: (waitSec, suffix) =>
    waitSec > 0 ? `Retrying model · ${waitSec}s${suffix}` : `Retrying model${suffix}`,
  collapseSteps: 'Show fewer steps',
  expandAllSteps: (n) => `Show all ${n} steps`,
  footerTools: (total, failed) =>
    failed > 0
      ? `${total} tool calls · ${failed} failed`
      : total === 1
        ? '1 tool call'
        : `${total} tool calls`,
  footerElapsed: (clock) => `Elapsed ${clock}`,
  stepStateRunning: 'Running',
  stepStateWaiting: 'Awaiting approval',
  stepStateError: 'Failed',
};

const ZH_PROGRESS_STRINGS: ProgressStrings = {
  sectionTitle: '任务进度',
  compactingTitle: '正在压缩',
  compactingSubtitle: '整理上下文摘要…',
  waitingTitle: '等待审批',
  waitingConfirmSubtitle: '等待确认操作',
  stoppingTitle: '正在中止',
  subagentRunningTitle: '子智能体运行中',
  runningTitle: '执行中',
  thinkingTitle: '思考中',
  canceledTitle: '已中止',
  failedTitle: '执行失败',
  failedStepsSubtitle: (n) => `${n} 个步骤失败`,
  doneTitle: '已完成',
  initializingHint: '正在初始化',
  retryingModel: (waitSec, suffix) =>
    waitSec > 0 ? `模型重试中 · ${waitSec}s${suffix}` : `模型重试中${suffix}`,
  collapseSteps: '收起较早步骤',
  expandAllSteps: (n) => `展开全部 ${n} 条步骤`,
  footerTools: (total, failed) =>
    failed > 0 ? `工具调用 ${total} · ${failed} 失败` : `工具调用 ${total}`,
  footerElapsed: (clock) => `用时 ${clock}`,
  stepStateRunning: '运行中',
  stepStateWaiting: '等待审批',
  stepStateError: '失败',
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

const REDUNDANT_PREFIX_VERBS: Readonly<Record<string, RegExp>> = {
  ran: /^(?:ran|run|running)\s+/i,
  running: /^(?:running|run)\s+/i,
  edited: /^(?:edited|edit|editing)\s+/i,
  editing: /^(?:editing|edit)\s+/i,
  created: /^(?:created|create|creating)\s+/i,
  creating: /^(?:creating|create)\s+/i,
  read: /^(?:read|reading)\s+/i,
  reading: /^(?:reading|read)\s+/i,
  searched: /^(?:searched|search|searching)\s+/i,
  searching: /^(?:searching|search)\s+/i,
  listed: /^(?:listed|list|listing)\s+/i,
  listing: /^(?:listing|list)\s+/i,
};

/**
 * Fallback Chinese translations for English action verbs in task progress labels.
 * Lookup always prefers the shared i18n dictionary (and user overrides) first; this table
 * only supplies verb forms missing from the global UI dictionary or disambiguates noun/badge
 * entries (such as "View" -> "视图" and "Running" -> "运行中") when used before a target object.
 */
const PROGRESS_ACTION_VERB_ZH: Readonly<Record<string, string>> = {
  analyze: '分析',
  analyzed: '已分析',
  analyzing: '正在分析',
  edit: '编辑',
  edited: '已编辑',
  editing: '正在编辑',
  read: '读取',
  reading: '正在读取',
  view: '查看',
  viewed: '已查看',
  viewing: '正在查看',
  create: '创建',
  created: '已创建',
  creating: '正在创建',
  write: '写入',
  wrote: '已写入',
  writing: '正在写入',
  run: '运行',
  ran: '已运行',
  running: '正在运行',
  execute: '执行',
  executed: '已执行',
  executing: '正在执行',
  search: '搜索',
  searched: '已搜索',
  searching: '正在搜索',
  list: '列出',
  listed: '已列出',
  listing: '正在列出',
  find: '查找',
  found: '已找到',
  finding: '正在查找',
  explore: '探索',
  explored: '已探索',
  exploring: '正在探索',
  delete: '删除',
  deleted: '已删除',
  deleting: '正在删除',
  remove: '移除',
  removed: '已移除',
  removing: '正在移除',
  update: '更新',
  updated: '已更新',
  updating: '正在更新',
  check: '检查',
  checked: '已检查',
  checking: '正在检查',
  verify: '验证',
  verified: '已验证',
  verifying: '正在验证',
  inspect: '检查',
  inspected: '已检查',
  inspecting: '正在检查',
  invoke: '调用',
  invoked: '已调用',
  invoking: '正在调用',
  call: '调用',
  called: '已调用',
  calling: '正在调用',
  fetch: '获取',
  fetched: '已获取',
  fetching: '正在获取',
  open: '打开',
  opened: '已打开',
  opening: '正在打开',
  browse: '浏览',
  browsed: '已浏览',
  browsing: '正在浏览',
  navigate: '导航',
  navigated: '已导航',
  navigating: '正在导航',
  build: '构建',
  built: '已构建',
  building: '正在构建',
  test: '测试',
  tested: '已测试',
  testing: '正在测试',
  install: '安装',
  installed: '已安装',
  installing: '正在安装',
  start: '启动',
  started: '已启动',
  starting: '正在启动',
  stop: '停止',
  stopped: '已停止',
  stopping: '正在停止',
  restart: '重启',
  restarted: '已重启',
  restarting: '正在重启',
  fix: '修复',
  fixed: '已修复',
  fixing: '正在修复',
  add: '添加',
  added: '已添加',
  adding: '正在添加',
  copy: '复制',
  copied: '已复制',
  copying: '正在复制',
  move: '移动',
  moved: '已移动',
  moving: '正在移动',
  rename: '重命名',
  renamed: '已重命名',
  renaming: '正在重命名',
  download: '下载',
  downloaded: '已下载',
  downloading: '正在下载',
  upload: '上传',
  uploaded: '已上传',
  uploading: '正在上传',
  query: '查询',
  queried: '已查询',
  querying: '正在查询',
  scan: '扫描',
  scanned: '已扫描',
  scanning: '正在扫描',
  parse: '解析',
  parsed: '已解析',
  parsing: '正在解析',
  compare: '对比',
  compared: '已对比',
  comparing: '正在对比',
  sample: '采样',
  sampled: '已采样',
  sampling: '正在采样',
};

const CONTEXTUAL_PREFIX_BASE_COLLISIONS: Readonly<Record<string, string>> = {
  running: '运行中',
  view: '视图',
};

const PROGRESS_TOOL_LABELS_ZH: Readonly<Record<string, string>> = {
  read_file: '读取',
  view_file: '读取',
  viewFile: '读取',
  view_file_outline: '查看大纲',
  viewFileOutline: '查看大纲',
  view_code_item: '查看代码',
  viewCodeItem: '查看代码',
  read_resource: '读取资源',
  readResource: '读取资源',
  edit_file: '编辑',
  editFile: '编辑',
  replace_file_content: '编辑',
  multi_replace_file_content: '编辑',
  write_file: '写入',
  write_to_file: '写入',
  writeFile: '写入',
  delete_file: '删除',
  deleteFile: '删除',
  list_dir: '列出目录',
  listDir: '列出目录',
  list_resources: '列出资源',
  listResources: '列出资源',
  grep_search: '搜索',
  grepSearch: '搜索',
  find_by_name: '查找文件',
  findByName: '查找文件',
  code_search: '代码搜索',
  codeSearch: '代码搜索',
  search_web: '网页搜索',
  searchWeb: '网页搜索',
  read_url_content: '读取网页',
  readUrlContent: '读取网页',
  run_command: '运行命令',
  runCommand: '运行命令',
  command_status: '检查命令',
  commandStatus: '检查命令',
  send_command_input: '发送命令输入',
  sendCommandInput: '发送命令输入',
  invoke_subagent: '调用子智能体',
  define_subagent: '定义子智能体',
  manage_subagents: '管理子智能体',
  send_message: '发送消息',
  manage_task: '管理任务',
  schedule: '定时任务',
  run_workflow: '运行工作流',
  ask_question: '询问用户',
  search_marketplace: '搜索插件市场',
  list_plugin_accounts: '查看插件账号',
  call_mcp_tool: '调用 MCP 工具',
  mcpTool: 'MCP 工具',
  generic: '工具调用',
  'Tool call': '工具调用',
};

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
  const exact =
    translator.lookupExact(prefix) ??
    translator.lookupExact(toTitleCaseWord(prefix)) ??
    translator.translate(prefix)?.trim() ??
    null;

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
  if (Object.prototype.hasOwnProperty.call(PROGRESS_TOOL_LABELS_ZH, name)) {
    return { text: PROGRESS_TOOL_LABELS_ZH[name], localized: true };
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

const PROGRESS_ERROR_GERUND_TO_BASE: Readonly<Record<string, string>> = {
  analyzing: 'Analyze',
  editing: 'Edit',
  reading: 'Read',
  viewing: 'View',
  creating: 'Create',
  writing: 'Write',
  running: 'Run',
  executing: 'Execute',
  searching: 'Search',
  listing: 'List',
  finding: 'Find',
  exploring: 'Explore',
  deleting: 'Delete',
  removing: 'Remove',
  updating: 'Update',
  checking: 'Check',
  verifying: 'Verify',
  inspecting: 'Inspect',
  invoking: 'Invoke',
  calling: 'Call',
  fetching: 'Fetch',
  opening: 'Open',
  browsing: 'Browse',
  navigating: 'Navigate',
  building: 'Build',
  testing: 'Test',
  installing: 'Install',
  starting: 'Start',
  stopping: 'Stop',
  restarting: 'Restart',
  fixing: 'Fix',
  adding: 'Add',
  copying: 'Copy',
  moving: 'Move',
  renaming: 'Rename',
  downloading: 'Download',
  uploading: 'Upload',
  querying: 'Query',
  scanning: 'Scan',
  parsing: 'Parse',
  comparing: 'Compare',
  sampling: 'Sample',
};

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
    command =
      command ||
      readTrimmedString(val?.commandLine) ||
      readTrimmedString(args?.CommandLine) ||
      readTrimmedString(args?.commandLine) ||
      readTrimmedString(args?.command);
    rawCwd =
      rawCwd ||
      readTrimmedString(val?.cwd) ||
      readTrimmedString(args?.Cwd) ||
      readTrimmedString(args?.cwd);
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

  if (!rawFilePath) {
    rawFilePath =
      readTrimmedString(val?.filePath) ||
      readTrimmedString(val?.absolutePathUri) ||
      readTrimmedString(val?.directoryPathUri) ||
      readTrimmedString(args?.Path) ||
      readTrimmedString(args?.AbsolutePath) ||
      readTrimmedString(args?.TargetFile) ||
      readTrimmedString(args?.DirectoryPath);
  }
  startLine ??= readPositiveInt(val?.startLine ?? args?.StartLine ?? args?.startLine);
  endLine ??= readPositiveInt(val?.endLine ?? args?.EndLine ?? args?.endLine);

  const errObj = isRecord(step.error)
    ? step.error
    : val && isRecord(val.error)
      ? val.error
      : null;

  let errorCode = '';
  let errorMessage = '';
  if (errObj) {
    const rawErrMsg =
      readTrimmedString(errObj.userErrorMessage) ||
      readTrimmedString(errObj.shortError) ||
      firstLine(readTrimmedString(errObj.fullError)) ||
      readTrimmedString(errObj.message);

    if (rawErrMsg) {
      const codeMatch = rawErrMsg.match(ERROR_CODE_PREFIX_RE);
      if (codeMatch) {
        errorCode = codeMatch[1];
        errorMessage = truncateText(codeMatch[2].trim(), 240);
      } else {
        errorMessage = truncateText(rawErrMsg.replace(/\s+/g, ' '), 240);
      }
    }

    if (!errorCode) {
      const rawCode = errObj.errorCode;
      if (typeof rawCode === 'string' && rawCode.trim()) {
        const trimmedCode = rawCode.trim();
        if (!errorMessage.includes(trimmedCode)) errorCode = trimmedCode;
      } else if (typeof rawCode === 'number' && Number.isFinite(rawCode) && rawCode > 0) {
        const codeStr = String(Math.trunc(rawCode));
        if (!errorMessage.includes(codeStr)) errorCode = codeStr;
      }
    }
  }

  let note = '';
  if (state === 'waiting') {
    const req = isRecord(step.requestedInteraction) ? step.requestedInteraction : null;
    const interaction = req && isRecord(req.interaction) ? req.interaction : null;
    if (interaction?.case === 'permission' && isRecord(interaction.value)) {
      note = readTrimmedString(interaction.value.actionDescription);
    }
    if (!note) {
      note = readTrimmedString(args?.Description) || readTrimmedString(args?.description);
    }
  } else if (!errorMessage && !command && !rawFilePath) {
    const candidate =
      readTrimmedString(val?.query) ||
      readTrimmedString(val?.pattern) ||
      readTrimmedString(args?.Query) ||
      readTrimmedString(args?.query) ||
      readTrimmedString(args?.Pattern) ||
      readTrimmedString(args?.Url) ||
      readTrimmedString(args?.url) ||
      agentSubtitle ||
      markdownNote;
    if (candidate && candidate !== label) {
      note = candidate;
    }
  }

  const normalizedCommand = command ? truncateText(command.replace(/\s*\r?\n\s*/g, ' '), 260) : '';
  const compactCwd = rawCwd ? basenameOfPath(normalizePathText(rawCwd)) : '';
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
    const cmd =
      firstLine(readTrimmedString(val?.commandLine)) ||
      firstLine(readTrimmedString(args?.CommandLine)) ||
      firstLine(readTrimmedString(args?.commandLine));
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
      const rawPrefix = toolName || stepCase;
      const loc = rawPrefix ? localizeToolName(rawPrefix, translator) : { text: '', localized: false };
      const label = loc.text ? (loc.localized ? `${loc.text} ${base}` : `${loc.text}: ${base}`) : base;
      const detail = loc.text ? `${loc.text}: ${filePath}` : filePath;
      return { label, detail };
    }
  }

  const query =
    readTrimmedString(val?.query) ||
    readTrimmedString(val?.pattern) ||
    readTrimmedString(args?.Query) ||
    readTrimmedString(args?.query) ||
    readTrimmedString(args?.Pattern);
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

function isStateCompacting(
  state: Record<string, unknown>,
  turnSteps: readonly Record<string, unknown>[],
  allowStepFallback = true
): boolean {
  const activeHook = isRecord(state.activeHook) ? state.activeHook : null;
  if (activeHook?.hookName === 'context_summary') return true;
  if (!allowStepFallback) return false;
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
  const strings = getProgressStrings(locale);
  const liveSummary = opts?.liveSummary ?? null;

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
    !summaryKilled &&
    Boolean(liveSummary?.hasRunningSubagents || liveSummary?.hasActiveSubagents);
  const summaryWaitingCount =
    !summaryKilled && Array.isArray(liveSummary?.waitingSteps)
      ? liveSummary.waitingSteps.length
      : 0;
  const summaryRunStatus = !summaryKilled ? normalizeRunStatus(liveSummary?.status) : 'unspecified';
  const summaryIsCanceling = !summaryKilled && summaryRunStatus === 'canceling';
  const summaryIsWorking =
    !summaryKilled &&
    (summaryRunStatus === 'running' ||
      summaryRunStatus === 'busy' ||
      summaryRunStatus === 'canceling');

  const isCanceling = isRunCanceling || (!hasExplicitRunStatus && summaryIsCanceling);
  const hasActiveStepHooks =
    isRecord(rawState.stepHooks) && Object.keys(rawState.stepHooks).length > 0;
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

  const trajSlice = isRecord(rawState.trajectorySlice) ? rawState.trajectorySlice : null;
  const rawSteps = Array.isArray(trajSlice?.stepsInSlice) ? trajSlice.stepsInSlice : [];

  const validSteps: Record<string, unknown>[] = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (isRecord(item)) validSteps.push(item);
  }

  const lastUserIdx = findCurrentTurnUserIdx(validSteps);
  const lastUserStep = lastUserIdx >= 0 ? validSteps[lastUserIdx] : null;
  const turnSteps = lastUserIdx >= 0 ? validSteps.slice(lastUserIdx + 1) : validSteps;

  const compacting = isStateCompacting(rawState, turnSteps, !isExplicitlyFullyIdle);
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
    if (!isExplicitlyFullyIdle && statusKind === 'waiting') {
      state = 'waiting';
    } else if (!isExplicitlyFullyIdle && statusKind === 'active') {
      state = 'running';
    } else if (hasError) {
      state = 'error';
      failedCount += 1;
    } else {
      state = 'done';
    }

    const parsedArgs = parseToolArgs(step);
    const { label, detail } = extractStepLabel(step, translator, state, parsedArgs);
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
    const popover = extractStepPopoverData(step, parsedArgs, startMs, state, label);

    steps.push({ id, label, detail, state, durationMs, popover });
  }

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
    const hasMovedBg = Boolean(
      isRecord(step.taskDetails) &&
        parseProtobufTimestampMs(step.taskDetails.movedToBackgroundAt) !== null
    );
    if (hasMovedBg) continue;
    if (kind === 'waiting') hasAnyWaiting = true;
    else if (kind === 'active') hasAnyRunning = true;
  }

  const hasWaiting = hasAnyWaiting || summaryWaitingCount > 0;
  const hasRunning = hasAnyRunning || isRunActive || summaryHasRunningSubagents;

  if (steps.length === 0 && !compacting && !plan && !hasWaiting && !hasRunning) {
    return null;
  }

  const lastStepCase = lastTurnStep ? getStepCase(lastTurnStep) : '';
  const lastStepKind = lastTurnStep ? normalizeStatusCode(lastTurnStep.status) : 'unknown';
  const lastTurnErrored =
    lastStepCase === 'errorMessage' ||
    lastStepKind === 'error' ||
    Boolean(lastTurnStep?.error);

  let phase: TurnProgressPhase;
  if (compacting) {
    phase = 'compacting';
  } else if (hasWaiting) {
    phase = 'waiting';
  } else if (hasRunning) {
    phase = 'running';
  } else if (lastTurnErrored) {
    phase = 'error';
  } else {
    phase = 'done';
  }

  const isActive = phase === 'running' || phase === 'waiting' || phase === 'compacting';
  const fallbackStartMs = extractTurnFallbackStartMs(rawState, lastUserStep, liveSummary);
  const elapsedMs = computeTurnElapsedMs(turnSteps, isActive, nowMs, fallbackStartMs);

  let statusTitle: string;
  let subtitle = '';
  if (phase === 'compacting') {
    statusTitle = strings.compactingTitle;
    subtitle = strings.compactingSubtitle;
  } else if (phase === 'waiting') {
    statusTitle = strings.waitingTitle;
    subtitle =
      waitingStepLabel ||
      extractSummaryWaitingLabel(liveSummary, translator) ||
      strings.waitingConfirmSubtitle;
  } else if (phase === 'running') {
    const focus = extractLatestFocusSubtitle(rawState, turnSteps, translator);
    if (isCanceling) {
      statusTitle = strings.stoppingTitle;
      subtitle = runningStepLabel;
    } else if (executionHint) {
      statusTitle = executionHint;
      subtitle = plan?.activeTitle || runningStepLabel;
    } else if (plan?.activeTitle) {
      statusTitle = plan.activeTitle;
      const liveDetail =
        runningStepLabel || focus || (summaryHasRunningSubagents ? strings.subagentRunningTitle : '');
      subtitle = liveDetail && liveDetail !== statusTitle ? liveDetail : '';
    } else if (runningStepLabel) {
      statusTitle = strings.runningTitle;
      subtitle = runningStepLabel;
    } else if (summaryHasRunningSubagents) {
      statusTitle = strings.subagentRunningTitle;
      subtitle = focus;
    } else if (focus) {
      statusTitle = strings.runningTitle;
      subtitle = focus;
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
    plan,
  };
}
