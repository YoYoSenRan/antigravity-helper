import type { TextTranslator } from './i18n.ts';
import { parseProtobufTimestampMs } from './sidebar.ts';

export type TurnProgressPhase = 'running' | 'waiting' | 'compacting' | 'error' | 'done';
export type ProgressStepState = 'running' | 'waiting' | 'error' | 'done';
export type PlanStepStatus = 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';

export interface ExtractTurnProgressOptions {
  translator?: TextTranslator | null;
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

function formatRenderInfoTitle(
  info: { prefix: string; body: string; rawTitle: string },
  translator: TextTranslator | null
): string {
  if (!translator) return info.rawTitle;
  if (info.prefix) {
    const full = translator.translate(info.rawTitle)?.trim();
    if (full && full !== info.rawTitle) return full;
    const displayPrefix = translateActionPrefix(info.prefix, translator, info.body.length > 0);
    return info.body ? `${displayPrefix} ${info.body}` : displayPrefix;
  }
  return localizeSummaryText(info.body, translator);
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

function extractStepLabel(
  step: Record<string, unknown>,
  translator: TextTranslator | null
): { label: string; detail: string } {
  const meta = isRecord(step.metadata) ? step.metadata : null;
  const taskDetails = isRecord(step.taskDetails) ? step.taskDetails : null;
  const stepCase = getStepCase(step);
  const val = getStepValue(step);
  const toolName = getToolName(step);

  const summary = readTrimmedString(meta?.toolSummary);
  if (isUsefulSummary(summary)) {
    const label = localizeSummaryText(summary, translator);
    return { label, detail: toolName && toolName !== summary ? `${label} (${toolName})` : label };
  }

  const action = readTrimmedString(meta?.toolAction);
  if (isUsefulSummary(action)) {
    const label = localizeSummaryText(action, translator);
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
    const label = localizeSummaryText(taskTitle, translator);
    return { label, detail: label };
  }

  const renderInfo = extractRenderInfoParts(val);
  if (renderInfo && isUsefulSummary(renderInfo.rawTitle)) {
    const label = formatRenderInfoTitle(renderInfo, translator);
    return {
      label,
      detail: toolName && !label.includes(toolName) ? `${label} (${toolName})` : label,
    };
  }

  const args = parseToolArgs(step);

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
 * Returns null when the latest turn has no tool calls and is not actively compacting.
 */
export function extractTurnProgressSnapshot(
  rawState: unknown,
  nowMs: number = Date.now(),
  opts?: ExtractTurnProgressOptions
): TurnProgressSnapshot | null {
  if (!isRecord(rawState)) return null;
  const translator = opts?.translator ?? null;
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

    const { label, detail } = extractStepLabel(step, translator);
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

  const plan = extractPlanProgress(turnSteps);

  if (steps.length === 0 && !compacting && !plan) {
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
    if (plan?.activeTitle) {
      statusTitle = plan.activeTitle;
      const liveDetail = runningStepLabel || extractLatestFocusSubtitle(rawState, turnSteps, translator);
      subtitle = liveDetail && liveDetail !== statusTitle ? liveDetail : '';
    } else {
      statusTitle = '执行中';
      subtitle = runningStepLabel || extractLatestFocusSubtitle(rawState, turnSteps, translator);
    }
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
    plan,
  };
}
