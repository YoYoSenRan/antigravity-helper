import type { UiLocale } from './i18n.ts';
import { parseProtobufTimestampMs } from './sidebar.ts';

export const ACTIVITY_MAX_PREVIEW_BATCH = 28;
export const ACTIVITY_MAX_PREVIEW_CHARS = 180;

export type ActivityStatus = 'waiting' | 'error' | 'running' | 'unread' | 'idle';
export type ActivityFlyoutTab = 'all' | 'urgent' | 'running' | 'unread';
export type ActivityOverlayFilter = 'all' | 'attention' | 'running';

export interface ActivityPreviewItem {
  text: string;
  hasError: boolean;
  sig: string;
}

export interface ActivityPreviewsRequest {
  cascadeIds: string[];
}

export interface ActivityPreviewsResponse {
  ok: boolean;
  previews: Record<string, ActivityPreviewItem>;
  error?: string;
}

export interface ActivityRawSummary {
  summary?: unknown;
  status?: unknown;
  notFullyIdle?: unknown;
  hasActivity?: unknown;
  hasRunningSubagents?: unknown;
  hasActiveChildren?: unknown;
  backgroundTaskCount?: unknown;
  waitingSteps?: unknown;
  openCardCount?: unknown;
  interrupted?: unknown;
  archived?: unknown;
  deleted?: unknown;
  source?: unknown;
  lastUserInputTime?: unknown;
  createdTime?: unknown;
  lastModifiedTime?: unknown;
  workspaces?: unknown;
  annotations?: {
    title?: unknown;
    pinned?: unknown;
    archived?: unknown;
    lastUserViewTime?: unknown;
    sideQuestionCascadeIds?: unknown;
    tags?: unknown;
  };
  trajectoryMetadata?: {
    parentConversationId?: unknown;
    rootConversationId?: unknown;
    nestingDepth?: unknown;
    projectId?: unknown;
    workspaces?: unknown;
    workspaceUris?: unknown;
  };
}

export interface ActivityConversationItem {
  id: string;
  title: string;
  projectId: string;
  projectLabel: string;
  status: ActivityStatus;
  waitingCount: number;
  backgroundTaskCount: number;
  hasRunningSubagents: boolean;
  isSelected: boolean;
  isPinned: boolean;
  recencyMs: number;
  modSec: number;
  runStartMs: number | null;
  completedDurationMs: number | null;
  previewText: string;
}

export interface ActivityCounts {
  all: number;
  urgent: number;
  running: number;
  unread: number;
}

export interface ActivityTimelineSections {
  priority: ActivityConversationItem[];
  today: ActivityConversationItem[];
  yesterday: ActivityConversationItem[];
  earlier: ActivityConversationItem[];
}

export interface ActivityStrings {
  title: string;
  timelineBtn: string;
  closeLabel: string;
  tabAll: string;
  tabUrgent: string;
  tabRunning: string;
  tabUnread: string;
  filterAll: string;
  filterAttention: string;
  filterRunning: string;
  groupUrgent: string;
  groupRunning: string;
  groupUnread: string;
  groupPriority: string;
  groupToday: string;
  groupYesterday: string;
  groupEarlier: string;
  statusWaiting: string;
  statusError: string;
  statusRunning: string;
  statusUnread: string;
  markRead: string;
  markUnread: string;
  markAllRead: string;
  showMore: (remaining: number) => string;
  itemCount: (n: number) => string;
  idleLabel: string;
  emptyTitle: string;
  emptyDesc: string;
  emptyFiltered: string;
  footerHint: string;
  pillTooltip: (shortcut: string) => string;
  fallbackWaitingMeta: string;
  fallbackErrorMeta: string;
  fallbackRunningMeta: string;
  fallbackSubagentMeta: string;
  fallbackBgTaskMeta: (n: number) => string;
  fallbackUnreadMeta: string;
  untitled: string;
  outsideProject: string;
  cliProject: string;
}

const STATUS_RANK: Readonly<Record<ActivityStatus, number>> = {
  waiting: 0,
  error: 1,
  running: 2,
  unread: 3,
  idle: 4,
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getActivityStrings(locale: UiLocale): ActivityStrings {
  if (locale === 'en') {
    return {
      title: 'Active Sessions',
      timelineBtn: 'Timeline',
      closeLabel: 'Back to projects (Esc)',
      tabAll: 'All',
      tabUrgent: 'Action',
      tabRunning: 'Running',
      tabUnread: 'Done',
      filterAll: 'All',
      filterAttention: 'Attention',
      filterRunning: 'Running',
      groupUrgent: 'Needs attention',
      groupRunning: 'Running',
      groupUnread: 'Completed unread',
      groupPriority: 'Priority',
      groupToday: 'Today',
      groupYesterday: 'Yesterday',
      groupEarlier: 'Earlier',
      statusWaiting: 'Waiting',
      statusError: 'Error',
      statusRunning: 'Running',
      statusUnread: 'Done',
      markRead: 'Read',
      markUnread: 'Unread',
      markAllRead: 'Mark all read',
      showMore: (n) => `Show ${n} more`,
      itemCount: (n) => (n > 0 ? `${n} active` : 'Idle'),
      idleLabel: 'Idle',
      emptyTitle: 'All caught up',
      emptyDesc: 'Waiting, running, and unread sessions will appear here.',
      emptyFiltered: 'No matching conversations',
      footerHint: 'Click to open / Hover done rows to mark read',
      pillTooltip: (sc) => `Hover for quick menu, click to toggle list (${sc})`,
      fallbackWaitingMeta: 'Waiting for your confirmation',
      fallbackErrorMeta: 'Stopped with an error',
      fallbackRunningMeta: 'Agent is working',
      fallbackSubagentMeta: 'Subagents running',
      fallbackBgTaskMeta: (n) => `${n} background task${n > 1 ? 's' : ''}`,
      fallbackUnreadMeta: 'Completed, not viewed yet',
      untitled: 'Untitled chat',
      outsideProject: 'Outside of project',
      cliProject: 'CLI project',
    };
  }
  return {
    title: '活跃会话',
    timelineBtn: '整栏时间线',
    closeLabel: '返回项目列表 (Esc)',
    tabAll: '全部',
    tabUrgent: '待处理',
    tabRunning: '运行中',
    tabUnread: '已完成',
    filterAll: '全部',
    filterAttention: '待办',
    filterRunning: '运行',
    groupUrgent: '需要处理',
    groupRunning: '正在运行',
    groupUnread: '已完成未读',
    groupPriority: '优先处理',
    groupToday: '今天',
    groupYesterday: '昨天',
    groupEarlier: '更早',
    statusWaiting: '待确认',
    statusError: '报错',
    statusRunning: '运行中',
    statusUnread: '已完成',
    markRead: '已读',
    markUnread: '未读',
    markAllRead: '全部已读',
    showMore: (n) => `展开其余 ${n} 条`,
    itemCount: (n) => (n > 0 ? `${n} 项` : '空闲'),
    idleLabel: '空闲',
    emptyTitle: '所有会话均已处理完毕',
    emptyDesc: '有任务等待确认、运行中或完成后会自动显示在这里',
    emptyFiltered: '当前筛选下没有会话',
    footerHint: '点击跳转 / 已完成项悬停可原地标已读',
    pillTooltip: (sc) => `悬停查看悬浮菜单，单击切换列表，再次单击恢复（快捷键 ${sc}）`,
    fallbackWaitingMeta: '等待你在对话中确认操作',
    fallbackErrorMeta: '上一步执行异常中断',
    fallbackRunningMeta: '正在生成回复或执行工具',
    fallbackSubagentMeta: '子代理正在后台运行',
    fallbackBgTaskMeta: (n) => `${n} 个后台任务运行中`,
    fallbackUnreadMeta: '任务已完成，尚未查看',
    untitled: '未命名对话',
    outsideProject: '项目外',
    cliProject: 'CLI 项目',
  };
}

/**
 * Matches Opt+Cmd+U on macOS and Ctrl+Alt+U on Windows/Linux (checks `code` first because macOS Option+U produces dead key `¨`).
 */
export function isToggleActivityShortcut(
  ev: {
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    code?: string;
    key?: string;
    getModifierState?: (key: string) => boolean;
  } | null | undefined,
  isMac: boolean
): boolean {
  if (!ev) return false;
  if (!isMac && ev.getModifierState?.('AltGraph')) return false;
  const modsOk = isMac
    ? Boolean(ev.metaKey && ev.altKey && !ev.ctrlKey && !ev.shiftKey)
    : Boolean(ev.ctrlKey && ev.altKey && !ev.metaKey && !ev.shiftKey);
  if (!modsOk) return false;
  if (ev.code === 'KeyU') return true;
  const k = String(ev.key || '').toLowerCase();
  return k === 'u' || k === '¨';
}

export function classifyActivityStatus(input: {
  hasWaiting: boolean;
  hasError: boolean;
  isRunning: boolean;
  isUnread: boolean;
}): ActivityStatus {
  if (input.hasWaiting) return 'waiting';
  if (input.hasError) return 'error';
  if (input.isRunning) return 'running';
  if (input.isUnread) return 'unread';
  return 'idle';
}

export function sortActivityItems(
  items: readonly ActivityConversationItem[]
): ActivityConversationItem[] {
  return items.slice().sort((a, b) => {
    const rankDiff = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (rankDiff !== 0) return rankDiff;
    return b.recencyMs - a.recencyMs;
  });
}

export function countActivityBuckets(
  items: readonly ActivityConversationItem[]
): ActivityCounts {
  let urgent = 0;
  let running = 0;
  let unread = 0;
  for (let i = 0; i < items.length; i += 1) {
    const st = items[i]!.status;
    if (st === 'waiting' || st === 'error') urgent += 1;
    else if (st === 'running') running += 1;
    else if (st === 'unread') unread += 1;
  }
  return {
    all: urgent + running + unread,
    urgent,
    running,
    unread,
  };
}

function startOfLocalDayMs(tsMs: number): number {
  const d = new Date(tsMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function groupActivityTimeline(
  items: readonly ActivityConversationItem[],
  nowMs = Date.now()
): ActivityTimelineSections {
  const sorted = sortActivityItems(items);
  const todayStart = startOfLocalDayMs(nowMs);
  const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;

  const priority: ActivityConversationItem[] = [];
  const today: ActivityConversationItem[] = [];
  const yesterday: ActivityConversationItem[] = [];
  const earlier: ActivityConversationItem[] = [];

  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i]!;
    if (item.status !== 'idle') {
      priority.push(item);
      continue;
    }
    if (item.recencyMs >= todayStart) {
      today.push(item);
    } else if (item.recencyMs >= yesterdayStart) {
      yesterday.push(item);
    } else {
      earlier.push(item);
    }
  }

  return { priority, today, yesterday, earlier };
}

function extractUriBasename(rawUri: string): string {
  let s = String(rawUri || '').trim();
  if (!s) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) {
    try {
      const u = new URL(s);
      s = decodeURIComponent(u.pathname || '');
    } catch {
      // Keep raw string when URI decoding fails.
    }
  }
  s = s.replace(/[\\/]+$/, '');
  if (!s) return '';
  const parts = s.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : '';
}

export function extractActivityWorkspaceLabel(
  summary: ActivityRawSummary | null | undefined,
  projectNameMap: Readonly<Record<string, string>>,
  locale: UiLocale
): string {
  const s = getActivityStrings(locale);
  if (!summary || typeof summary !== 'object') return s.outsideProject;

  const projectId =
    typeof summary.trajectoryMetadata?.projectId === 'string'
      ? summary.trajectoryMetadata.projectId.trim()
      : '';
  if (projectId && projectNameMap[projectId]) {
    return projectNameMap[projectId]!;
  }

  const candidates: string[] = [];
  const pushList = (arr: unknown): void => {
    if (!Array.isArray(arr)) return;
    for (let i = 0; i < arr.length; i += 1) {
      const entry = arr[i];
      if (typeof entry === 'string') {
        candidates.push(entry);
      } else if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        if (typeof rec.name === 'string') candidates.push(rec.name);
        if (typeof rec.workspaceFolderAbsoluteUri === 'string') {
          candidates.push(rec.workspaceFolderAbsoluteUri);
        }
        if (typeof rec.uri === 'string') candidates.push(rec.uri);
        if (typeof rec.path === 'string') candidates.push(rec.path);
      }
    }
  };
  pushList(summary.workspaces);
  pushList(summary.trajectoryMetadata?.workspaces);
  pushList(summary.trajectoryMetadata?.workspaceUris);

  for (let i = 0; i < candidates.length; i += 1) {
    const base = extractUriBasename(candidates[i]!) || candidates[i]!.trim();
    if (base) return base;
  }

  if (projectId === 'default-cli-project') return s.cliProject;
  if (projectId === 'outside-of-project' || !projectId) return s.outsideProject;
  if (!UUID_RE.test(projectId)) return projectId;
  return s.outsideProject;
}

export function formatRelativeAge(tsMs: number, nowMs: number, locale: UiLocale): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 60) return locale === 'en' ? 'now' : '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return locale === 'en' ? `${diffMin}m` : `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return locale === 'en' ? `${diffHr}h` : `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return locale === 'en' ? '1d' : '昨天';
  if (diffDay < 30) return locale === 'en' ? `${diffDay}d` : `${diffDay} 天前`;
  const diffMonth = Math.floor(diffDay / 30);
  return locale === 'en' ? `${diffMonth}mo` : `${diffMonth} 个月前`;
}

/**
 * Strips Markdown formatting into a clean single-line plain preview snippet.
 */
export function stripMarkdownPreview(raw: string, maxChars = ACTIVITY_MAX_PREVIEW_CHARS): string {
  let s = String(raw || '').replace(/\r\n?/g, '\n');
  if (!s.trim()) return '';

  const withoutFences = s.replace(/```[a-zA-Z0-9_+-]*\n?[\s\S]*?```/g, ' ');
  s =
    withoutFences.trim().length >= 8
      ? withoutFences
      : s.replace(/```[a-zA-Z0-9_+-]*\n?/g, ' ').replace(/```/g, ' ');

  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

  const lines = s.split('\n');
  const cleaned: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i]!.trim();
    if (!line) continue;
    if (/^(?:[-*_]\s*){3,}$/.test(line)) continue;
    if (/^\|?(?:\s*:?-+:?\s*\|)+\s*$/.test(line)) continue;
    line = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>+\s*/, '')
      .replace(/^(?:[-*+•]|\d+[.)])\s+/, '')
      .replace(/^\|+|\|+$/g, '')
      .replace(/\s*\|\s*/g, ' / ')
      .trim();
    if (line) cleaned.push(line);
  }
  s = cleaned.join(' ');

  s = s
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^>]*)?>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!s) return '';
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : ACTIVITY_MAX_PREVIEW_CHARS;
  const chars = Array.from(s);
  if (chars.length <= limit) return s;
  return `${chars.slice(0, limit).join('').trimEnd()}…`;
}

export function pruneTimestampMap(
  record: Readonly<Record<string, number>>,
  maxEntries = 200
): Record<string, number> {
  const keys = Object.keys(record);
  if (keys.length <= maxEntries) return { ...record };
  keys.sort((a, b) => Number(record[b] || 0) - Number(record[a] || 0));
  const out: Record<string, number> = {};
  for (let i = 0; i < maxEntries; i += 1) {
    const k = keys[i]!;
    out[k] = record[k]!;
  }
  return out;
}

export interface ExtractActivityInput {
  storeState: unknown;
  projectNameMap?: Readonly<Record<string, string>>;
  selectedCascadeId?: string;
  localReadTimes: Readonly<Record<string, number>>;
  manualUnreadMap: Readonly<Record<string, number>>;
  previews: ReadonlyMap<string, ActivityPreviewItem>;
  getSidebarTiming?: (cascadeId: string) => {
    runningStartMs: number | null;
    completedDurationMs: number | null;
  };
  locale: UiLocale;
}

export function extractActivityConversations(
  input: ExtractActivityInput
): { items: ActivityConversationItem[]; serverUnreadSnapshot: Map<string, boolean> } {
  const serverUnreadSnapshot = new Map<string, boolean>();
  const st =
    input.storeState && typeof input.storeState === 'object'
      ? (input.storeState as Record<string, unknown>)
      : null;
  if (!st) return { items: [], serverUnreadSnapshot };

  const ts =
    st.trajectorySummaries && typeof st.trajectorySummaries === 'object'
      ? (st.trajectorySummaries as Record<string, unknown>)
      : null;
  if (!ts) return { items: [], serverUnreadSnapshot };

  const rawSummaries = ts.summaries;
  const summaryMap: Record<string, ActivityRawSummary> =
    rawSummaries instanceof Map
      ? Object.fromEntries(rawSummaries.entries())
      : rawSummaries && typeof rawSummaries === 'object'
        ? (rawSummaries as Record<string, ActivityRawSummary>)
        : {};

  const idx = ts.indexes && typeof ts.indexes === 'object' ? (ts.indexes as Record<string, unknown>) : {};
  const topLevel =
    idx.topLevel && typeof idx.topLevel === 'object'
      ? Object.keys(idx.topLevel as Record<string, unknown>)
      : Object.keys(summaryMap);
  const activeMap = (idx.active && typeof idx.active === 'object' ? idx.active : {}) as Record<string, unknown>;
  const pinnedMap = (idx.pinned && typeof idx.pinned === 'object' ? idx.pinned : {}) as Record<string, unknown>;
  const archivedMap = (idx.archived && typeof idx.archived === 'object' ? idx.archived : {}) as Record<string, unknown>;
  const serverUnreadMap = (idx.serverUnread && typeof idx.serverUnread === 'object' ? idx.serverUnread : {}) as Record<string, unknown>;
  const waitingMap = (idx.hasWaitingSteps && typeof idx.hasWaitingSteps === 'object' ? idx.hasWaitingSteps : {}) as Record<string, unknown>;

  const convo = st.conversation && typeof st.conversation === 'object' ? (st.conversation as Record<string, unknown>) : null;
  const localViews = (convo?.localLastViewedTimes && typeof convo.localLastViewedTimes === 'object'
    ? convo.localLastViewedTimes
    : {}) as Record<string, unknown>;

  const projectNames: Record<string, string> = { ...(input.projectNameMap || {}) };
  const sidebarProjects = st.sidebarProjects && typeof st.sidebarProjects === 'object'
    ? (st.sidebarProjects as { projects?: unknown }).projects
    : null;
  if (Array.isArray(sidebarProjects)) {
    for (let i = 0; i < sidebarProjects.length; i += 1) {
      const p = sidebarProjects[i] as { id?: unknown; name?: unknown } | null;
      if (p && typeof p.id === 'string' && typeof p.name === 'string' && p.id && p.name && !projectNames[p.id]) {
        projectNames[p.id] = p.name;
      }
    }
  }

  // Collect side-question child IDs to skip them from main list.
  const sideQuestionIds = new Set<string>();
  for (const raw of Object.values(summaryMap)) {
    const sq = raw?.annotations?.sideQuestionCascadeIds;
    if (Array.isArray(sq)) {
      for (let i = 0; i < sq.length; i += 1) {
        if (typeof sq[i] === 'string' && sq[i]) sideQuestionIds.add(sq[i] as string);
      }
    }
  }

  const strings = getActivityStrings(input.locale);
  const items: ActivityConversationItem[] = [];

  for (let i = 0; i < topLevel.length; i += 1) {
    const id = topLevel[i]!;
    if (!id || sideQuestionIds.has(id)) continue;
    const raw = summaryMap[id];
    if (!raw || typeof raw !== 'object') continue;
    if (raw.archived === true || raw.deleted === true || raw.annotations?.archived === true || archivedMap[id]) {
      continue;
    }

    const meta = raw.trajectoryMetadata;
    if (
      (typeof meta?.parentConversationId === 'string' && meta.parentConversationId) ||
      Number(meta?.nestingDepth || 0) > 0 ||
      (typeof meta?.rootConversationId === 'string' && meta.rootConversationId && meta.rootConversationId !== id)
    ) {
      continue;
    }

    const srvUnread = Boolean(serverUnreadMap[id]);
    serverUnreadSnapshot.set(id, srvUnread);

    const modMs =
      parseProtobufTimestampMs(raw.lastModifiedTime) ??
      parseProtobufTimestampMs(raw.createdTime) ??
      0;
    const modSec = modMs > 0 ? modMs / 1000 : 0;
    const serverViewMs = parseProtobufTimestampMs(raw.annotations?.lastUserViewTime) ?? 0;
    const appLocalViewMs = parseProtobufTimestampMs(localViews[id]) ?? 0;
    const pluginReadSec = Number(input.localReadTimes[id] || 0);
    const effectiveViewSec = Math.max(serverViewMs / 1000, appLocalViewMs / 1000, pluginReadSec);

    const isSelected = Boolean(input.selectedCascadeId && id === input.selectedCascadeId);
    const manualUnread = Boolean(input.manualUnreadMap[id]);
    const locallyMarkedRead = pluginReadSec > 0 && (modSec <= 0 || pluginReadSec >= modSec + 0.5);
    const serverUnreadActive = srvUnread && !locallyMarkedRead;
    const timestampUnread = modSec > 0 && effectiveViewSec > 0 && modSec > effectiveViewSec + 1;
    const isUnread = manualUnread || (!isSelected && (serverUnreadActive || timestampUnread));

    const waitingCount = Array.isArray(raw.waitingSteps) ? raw.waitingSteps.length : 0;
    const openCardCount = Number(raw.openCardCount || 0);
    const hasWaiting = Boolean(waitingMap[id] || waitingCount > 0 || openCardCount > 0);

    const backgroundTaskCount = Math.max(0, Number(raw.backgroundTaskCount || 0) || 0);
    const hasRunningSubagents = Boolean(raw.hasRunningSubagents || raw.hasActiveChildren);
    const isMainRunning =
      raw.status === 2 ||
      raw.status === 'CASCADE_RUN_STATUS_RUNNING' ||
      raw.status === 'RUN_STATE_RUNNING';
    const isRunning = Boolean(isMainRunning || hasRunningSubagents || activeMap[id]);

    const previewRec = input.previews.get(id);
    // Only surface error alerts for unread/unacknowledged conversations so viewed history never sticks in urgent.
    const hasError = Boolean((raw.interrupted || previewRec?.hasError) && isUnread);
    const status = classifyActivityStatus({ hasWaiting, hasError, isRunning, isUnread });

    const timing = input.getSidebarTiming?.(id);
    const runStartMs =
      timing?.runningStartMs ??
      (isRunning
        ? (parseProtobufTimestampMs(raw.lastUserInputTime) ??
          parseProtobufTimestampMs(raw.lastModifiedTime) ??
          null)
        : null);

    const rawTitle = String(raw.annotations?.title || raw.summary || '').trim();
    const projectId = typeof meta?.projectId === 'string' ? meta.projectId.trim() : '';

    items.push({
      id,
      title: rawTitle || strings.untitled,
      projectId,
      projectLabel: extractActivityWorkspaceLabel(raw, projectNames, input.locale),
      status,
      waitingCount: Math.max(waitingCount, openCardCount),
      backgroundTaskCount,
      hasRunningSubagents,
      isSelected,
      isPinned: Boolean(pinnedMap[id] || raw.annotations?.pinned),
      recencyMs: modMs,
      modSec,
      runStartMs,
      completedDurationMs: timing?.completedDurationMs ?? null,
      previewText: previewRec?.text || '',
    });
  }

  return { items, serverUnreadSnapshot };
}
