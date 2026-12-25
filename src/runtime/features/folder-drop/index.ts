import { resolveUiLocale, type ThemeConfig } from '../../../shared/core/config.ts';
import type { ProjectDirInspectItem } from '../../../shared/features/file-menu.ts';
import { getReactFiber, SELECTORS } from '../../host/adapter.ts';
import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { callDaemon, isDaemonRpcAvailable } from '../../host/rpc.ts';

export const FOLDER_DROP_OVERLAY_ID = 'agt-folder-drop-overlay';
export const FOLDER_DROP_TOAST_ID = 'agt-folder-drop-toast';

const HIT_NEW_CLASS = 'agt-fd-hit-new';
const HIT_DUP_CLASS = 'agt-fd-hit-dup';
const MAX_FIBER_DEPTH = 260;
const MAX_BATCH_DROP = 20;
const TOAST_MS = 3800;
const HIGHLIGHT_MS = 2600;

interface HostProjectResource {
  type?: {
    case?: string;
    value?: unknown;
  };
}

export interface HostProjectRecord {
  id?: string;
  name?: string;
  archived?: boolean;
  projectResources?: {
    resources?: HostProjectResource[];
  };
  [key: string]: unknown;
}

export interface HostProjectEntry {
  project?: HostProjectRecord;
}

interface HostProjectService {
  projectsStateProvider?: { getState?: () => unknown };
  resolveFolder?: (uri: string) => Promise<{ type?: number; uri?: string } | null | undefined>;
  workspaceProjectId?: (uri: string) => string | null | undefined;
  createProject?: (project: Record<string, unknown>) => Promise<unknown>;
  updateProject?: (project: Record<string, unknown>) => Promise<unknown>;
}

export interface HostStorageService {
  get?: (key: string) => unknown;
  store?: (key: string, value: string) => unknown;
}

interface HostStore {
  getState?: () => Record<string, unknown> | null | undefined;
}

interface HostRouter {
  navigate?: (opts: { to: string; search?: Record<string, string> }) => unknown;
  buildLocation?: unknown;
}

interface FiberLike {
  return?: FiberLike | null;
  memoizedProps?: {
    value?: Record<string, unknown> & {
      core?: {
        projectManagementService?: HostProjectService;
        storageService?: HostStorageService;
      };
      store?: HostStore;
    };
  };
}

interface ElectronFileBridge {
  getPathForFile?: (file: File) => string;
}

export interface MountFolderDropOptions {
  generation?: number;
}

/**
 * Returns true only when a drag carries external OS files or file URI lists, ignoring HTML link/image drags.
 */
export function hasExternalFileDrag(dt: DataTransfer | null | undefined): boolean {
  if (!dt?.types) return false;
  const types = Array.from(dt.types);
  if (types.includes('text/html')) return false;
  return types.includes('Files') || types.includes('text/uri-list');
}

/**
 * Extracts local paths from an OS drag DataTransfer, supporting multi-file drops and URI lists.
 */
export function extractDroppedPaths(
  dt: DataTransfer | null | undefined,
  nativeBridge?: ElectronFileBridge | null
): string[] {
  if (!dt) return [];
  const bridge =
    nativeBridge !== undefined
      ? nativeBridge
      : ((typeof window !== 'undefined'
          ? (window as unknown as { electronNative?: ElectronFileBridge }).electronNative
          : null) ?? null);
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string): void => {
    const s = raw.trim();
    if (!s || seen.has(s) || out.length >= MAX_BATCH_DROP) return;
    seen.add(s);
    out.push(s);
  };

  if (dt.files && dt.files.length > 0) {
    for (const file of Array.from(dt.files)) {
      try {
        const p = bridge?.getPathForFile?.(file) || (file as File & { path?: string }).path || '';
        if (p) push(p);
      } catch {
        // Ignore inaccessible file handle.
      }
    }
  }
  if (out.length > 0) return out;

  const rawText = (dt.getData?.('text/uri-list') || dt.getData?.('text/plain') || '').trim();
  if (!rawText) return out;
  for (const line of rawText.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    if (/^file:\/\//i.test(s) || s.startsWith('/') || /^[A-Za-z]:[\\/]/.test(s)) {
      push(s);
    }
  }
  return out;
}

/**
 * Normalizes a local folder URI for duplicate comparison across trailing slashes and encoding.
 */
export function normalizeProjectUriKey(rawUri: string, caseSensitive = false): string {
  let text = String(rawUri || '').trim();
  if (!text) return '';
  try {
    text = decodeURIComponent(text);
  } catch {
    // Keep raw string when URI has malformed percent sequences.
  }
  text = text.replace(/\\/g, '/').replace(/\/+$/, '');
  return caseSensitive ? text : text.toLowerCase();
}

/**
 * Extracts all local folder URIs attached to a host project entry (`folderUri` and `gitFolder`).
 */
export function extractProjectFolderUris(project: HostProjectRecord | null | undefined): string[] {
  const resources = project?.projectResources?.resources;
  if (!Array.isArray(resources)) return [];
  const uris: string[] = [];
  for (const res of resources) {
    const c = res?.type?.case;
    const v = res?.type?.value;
    if (c === 'folderUri' && typeof v === 'string' && v) {
      uris.push(v);
    } else if (c === 'gitFolder' && v && typeof v === 'object') {
      const u = (v as { folderUri?: unknown }).folderUri;
      if (typeof u === 'string' && u) uris.push(u);
    }
  }
  return uris;
}

/**
 * Finds an existing host project whose attached resources include the target local folder URI.
 */
export function findMatchingHostProject(
  entries: readonly HostProjectEntry[],
  targetFileUri: string,
  caseSensitive = false
): { id: string; name: string; archived: boolean; project: HostProjectRecord } | null {
  const key = normalizeProjectUriKey(targetFileUri, caseSensitive);
  if (!key) return null;
  for (const entry of entries) {
    const proj = entry?.project;
    if (!proj?.id) continue;
    const uris = extractProjectFolderUris(proj);
    if (uris.some((u) => normalizeProjectUriKey(u, caseSensitive) === key)) {
      return {
        id: proj.id,
        name: String(proj.name || ''),
        archived: Boolean(proj.archived),
        project: proj,
      };
    }
  }
  return null;
}

/**
 * Disambiguates a new project display name against existing project labels using parent folder.
 */
export function resolveUniqueProjectName(
  baseName: string,
  dirPath: string,
  existingNames: ReadonlySet<string>
): string {
  const clean = baseName.trim() || 'workspace';
  const has = (candidate: string): boolean => existingNames.has(candidate.toLowerCase());
  if (!has(clean)) return clean;

  const segs = dirPath.replace(/\\/g, '/').split('/').filter(Boolean);
  if (segs.length >= 2) {
    const withParent = `${segs[segs.length - 2]}/${clean}`;
    if (!has(withParent)) return withParent;
  }
  for (let i = 2; i < 100; i += 1) {
    const numbered = `${clean} (${i})`;
    if (!has(numbered)) return numbered;
  }
  return clean;
}

/**
 * Builds a plain MessageInitShape Project object (without $typeName) so Antigravity's
 * protobuf-es create() hydrates all schema defaults (e.g. map fields) before RPC serialization.
 */
export function buildNativeProjectPayload(input: {
  id: string;
  name: string;
  fileUri: string;
  isGit: boolean;
}): Record<string, unknown> {
  const resource = input.isGit
    ? {
        type: {
          case: 'gitFolder',
          value: {
            folderUri: input.fileUri,
            defaultBranch: '',
            allowWrite: false,
          },
        },
      }
    : {
        type: {
          case: 'folderUri',
          value: input.fileUri,
        },
      };

  return {
    id: input.id,
    name: input.name,
    projectResources: {
      resources: [resource],
    },
    isWorkspaceOnly: false,
    settings: {
      fileAccessPolicy: 0,
      internetPolicy: 0,
      autoExecutionPolicy: 0,
    },
  };
}

function parseStoredStringList(raw: unknown): string[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * Appends project IDs to Antigravity's native `pinnedProjectIds` storage key (and expands the
 * Pinned section if collapsed) so newly created 0-conversation projects appear immediately under
 * the redesigned sidebar.
 */
export function appendPinnedProjectIds(
  storage: HostStorageService | null | undefined,
  projectIds: readonly string[]
): boolean {
  if (!storage || typeof storage.store !== 'function') return false;
  const targets = projectIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
  if (targets.length === 0) return false;

  try {
    const existing = parseStoredStringList(storage.get?.('pinnedProjectIds'));
    const seen = new Set(existing);
    let changed = false;
    for (const id of targets) {
      if (!seen.has(id)) {
        seen.add(id);
        existing.push(id);
        changed = true;
      }
    }
    if (changed) {
      storage.store('pinnedProjectIds', JSON.stringify(existing));
    }

    const collapsed = parseStoredStringList(storage.get?.('sidebar_collapsed_section_headers'));
    if (collapsed.includes('pinned')) {
      storage.store(
        'sidebar_collapsed_section_headers',
        JSON.stringify(collapsed.filter((k) => k !== 'pinned'))
      );
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Counts non-archived conversations belonging to `projectId` from Redux `trajectorySummaries`.
 * Returns null when trajectory summaries are unavailable in the store snapshot.
 */
export function countProjectConversations(
  storeState: Record<string, unknown> | null | undefined,
  projectId: string
): number | null {
  if (!storeState || !projectId) return null;
  const raw = storeState.trajectorySummaries;
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const map =
    rec.summaries && typeof rec.summaries === 'object' && !Array.isArray(rec.summaries)
      ? (rec.summaries as Record<string, unknown>)
      : rec;
  let count = 0;
  for (const val of Object.values(map)) {
    if (!val || typeof val !== 'object') continue;
    const item = val as {
      trajectoryMetadata?: { projectId?: unknown };
      annotations?: { archived?: unknown };
    };
    if (item.annotations?.archived === true) continue;
    if (item.trajectoryMetadata?.projectId === projectId) count += 1;
  }
  return count;
}

function findHostHandles(): {
  pms: HostProjectService | null;
  storage: HostStorageService | null;
  store: HostStore | null;
  router: HostRouter | null;
} {
  let pms: HostProjectService | null = null;
  let storage: HostStorageService | null = null;
  let store: HostStore | null = null;
  let router: HostRouter | null = null;
  const seeds = [
    document.querySelector(SELECTORS.sidebarList),
    document.querySelector(SELECTORS.conversationView),
  ];
  for (const el of seeds) {
    if (!el) continue;
    let f = getReactFiber(el) as FiberLike | null;
    if (!f) continue;
    for (let i = 0; f && i < MAX_FIBER_DEPTH; i += 1, f = f.return ?? null) {
      const v = f.memoizedProps?.value;
      if (!v || typeof v !== 'object') continue;
      if (!pms && v.core?.projectManagementService) pms = v.core.projectManagementService;
      if (!storage && v.core?.storageService) storage = v.core.storageService;
      if (!store && typeof v.store?.getState === 'function') store = v.store;
      if (!router && typeof v.navigate === 'function' && typeof v.buildLocation === 'function') {
        router = v as unknown as HostRouter;
      }
      if (pms && storage && store && router) return { pms, storage, store, router };
    }
  }
  return { pms, storage, store, router };
}

function getSafeProjectId(pms: HostProjectService, fileUri: string, usedIds: ReadonlySet<string>): string {
  try {
    const raw = pms.workspaceProjectId?.(fileUri);
    if (
      typeof raw === 'string' &&
      raw.trim() &&
      !raw.includes('..') &&
      !raw.startsWith('/') &&
      !usedIds.has(raw)
    ) {
      return raw;
    }
  } catch {
    // Fall back to random UUID.
  }
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `agt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function findProjectRowEl(projectId: string, projectName: string): HTMLElement | null {
  const containers = document.querySelectorAll<HTMLElement>('[data-testid="project-header-container"]');
  if (projectId) {
    const needle = `project=${encodeURIComponent(projectId)}`;
    for (const c of containers) {
      const link = c.querySelector<HTMLAnchorElement>('a[href*="project="]');
      const href = link?.getAttribute('href') || '';
      if (href.includes(needle) || href.includes(`project=${projectId}`)) return c;
    }
  }
  const target = projectName.trim().toLowerCase();
  if (!target) return null;
  for (const c of containers) {
    const btn = c.querySelector<HTMLElement>('[data-testid="project-header"]');
    const lbl = (btn?.getAttribute('data-project-label') || btn?.textContent || '').trim().toLowerCase();
    if (lbl === target) return c;
  }
  return null;
}

const FOLDER_ICON_SVG =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 7a2 2 0 0 1 2-2h4.2l2 2.4H19a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>' +
  '<path d="M12 11v5M9.5 13.5h5"/></svg>';

/**
 * Mounts drag-and-drop local folder project creation on the left sidebar with a soft frosted overlay.
 */
export function mountFolderDrop(
  config: ThemeConfig,
  opts: MountFolderDropOptions = {}
): () => void {
  if (!config.sidebar.folderDrop || typeof document === 'undefined') return () => {};
  const zh = resolveUiLocale(config) === 'zh';
  const myGen = opts.generation;
  const isStale = (): boolean =>
    myGen !== undefined &&
    globalThis.__AGT_SHELL__ !== undefined &&
    globalThis.__AGT_SHELL__.generation !== myGen;
  const caseSensitive =
    typeof navigator !== 'undefined' &&
    !/mac|win/i.test(`${navigator.userAgent || ''} ${navigator.platform || ''}`);

  let disposed = false;
  let dragDepth = 0;
  let internalDrag = false;
  let inFlight = false;
  let boundZone: HTMLElement | null = null;
  let boundSidebar: HTMLElement | null = null;
  let overlayEl: HTMLDivElement | null = null;
  let overlayTitleEl: HTMLDivElement | null = null;
  let toastEl: HTMLDivElement | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let locateTimer: ReturnType<typeof setTimeout> | null = null;
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;
  let highlightedEl: HTMLElement | null = null;

  const t = (zhText: string, enText: string): string => (zh ? zhText : enText);

  const ensureOverlay = (): HTMLDivElement => {
    if (overlayEl && overlayEl.isConnected) return overlayEl;
    const el = document.createElement('div');
    el.id = FOLDER_DROP_OVERLAY_ID;
    el.setAttribute('data-agt-i18n-ignore', 'true');
    el.innerHTML =
      `<div class="agt-fd-icon">${FOLDER_ICON_SVG}</div>` +
      `<div class="agt-fd-title"></div>` +
      `<div class="agt-fd-sub">${t('拖入文件自动取所在目录，已存在自动定位', 'Files use their parent folder, duplicates highlight')}</div>`;
    overlayTitleEl = el.querySelector<HTMLDivElement>('.agt-fd-title');
    document.body.appendChild(el);
    overlayEl = el;
    return el;
  };

  const isModalBlockingSidebar = (): boolean => {
    const modals = document.querySelectorAll<HTMLElement>(
      '[data-testid="settings-sidebar"], [role="dialog"][aria-modal="true"]'
    );
    for (const m of modals) {
      const r = m.getBoundingClientRect();
      if (r.width > 40 && r.height > 40) return true;
    }
    return false;
  };

  const positionBox = (el: HTMLElement, mode: 'overlay' | 'toast'): boolean => {
    const sb = boundSidebar?.isConnected
      ? boundSidebar
      : document.querySelector<HTMLElement>(SELECTORS.sidebarList);
    if (!sb) return false;
    const r = sb.getBoundingClientRect();
    if (r.width < 80 || r.height < 80) return false;
    if (mode === 'overlay') {
      el.style.left = `${Math.round(r.left + 6)}px`;
      el.style.top = `${Math.round(r.top + 4)}px`;
      el.style.width = `${Math.round(r.width - 12)}px`;
      el.style.height = `${Math.round(r.height - 8)}px`;
    } else {
      el.style.left = `${Math.round(r.left + 8)}px`;
      el.style.width = `${Math.round(Math.max(180, r.width - 16))}px`;
      el.style.bottom = `${Math.round(Math.max(10, window.innerHeight - r.bottom + 8))}px`;
    }
    return true;
  };

  const setOverlayVisible = (show: boolean, itemCount = 1): void => {
    if (!show) {
      dragDepth = 0;
      overlayEl?.classList.remove('is-show');
      return;
    }
    if (isModalBlockingSidebar()) {
      dragDepth = 0;
      overlayEl?.classList.remove('is-show');
      return;
    }
    const el = ensureOverlay();
    if (!positionBox(el, 'overlay')) {
      dragDepth = 0;
      el.classList.remove('is-show');
      return;
    }
    const capped = Math.min(itemCount, MAX_BATCH_DROP);
    if (overlayTitleEl) {
      overlayTitleEl.textContent =
        capped > 1
          ? t(`松开批量添加 ${capped} 个项目`, `Drop to add ${capped} projects`)
          : t('松开添加为项目', 'Drop to add project');
    }
    el.classList.add('is-show');
  };

  const openProject = (projectId: string, projectName: string): void => {
    const { router } = findHostHandles();
    if (router?.navigate && projectId) {
      try {
        router.navigate({ to: '/', search: { project: projectId } });
        return;
      } catch {
        // Fall through to link click.
      }
    }
    const row = findProjectRowEl(projectId, projectName);
    const link = row?.querySelector<HTMLAnchorElement>('a[href*="project="]');
    if (link) {
      link.click();
      return;
    }
    row?.querySelector<HTMLButtonElement>('[data-testid="project-header"]')?.click();
  };

  const showToast = (
    message: string | { before: string; projectName: string; after: string },
    tone: 'ok' | 'warn' | 'err',
    action?: { label: string; projectId: string; projectName: string }
  ): void => {
    if (disposed || isStale()) return;
    if (!toastEl || !toastEl.isConnected) {
      toastEl = document.createElement('div');
      toastEl.id = FOLDER_DROP_TOAST_ID;
      toastEl.setAttribute('data-agt-i18n-ignore', 'true');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = '';
    const left = document.createElement('div');
    left.className = 'agt-fd-t-msg';
    const dot = document.createElement('span');
    dot.className = `agt-fd-dot is-${tone}`;
    const txt = document.createElement('span');
    txt.className = 'agt-fd-t-txt';
    if (typeof message === 'string') {
      txt.textContent = message;
    } else {
      if (message.before) txt.appendChild(document.createTextNode(message.before));
      const nameSpan = document.createElement('span');
      nameSpan.className = 'agt-fd-t-name';
      nameSpan.textContent = message.projectName;
      txt.appendChild(nameSpan);
      if (message.after) txt.appendChild(document.createTextNode(message.after));
    }
    left.append(dot, txt);
    toastEl.appendChild(left);

    if (action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'agt-fd-t-btn';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        toastEl?.classList.remove('is-show');
        openProject(action.projectId, action.projectName);
      });
      toastEl.appendChild(btn);
    }

    if (!positionBox(toastEl, 'toast')) {
      toastEl.style.left = '12px';
      toastEl.style.width = '240px';
      toastEl.style.bottom = '12px';
    }
    toastEl.classList.add('is-show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl?.classList.remove('is-show');
    }, TOAST_MS);
  };

  const clearHighlight = (): void => {
    if (locateTimer) {
      clearTimeout(locateTimer);
      locateTimer = null;
    }
    if (highlightTimer) {
      clearTimeout(highlightTimer);
      highlightTimer = null;
    }
    if (highlightedEl) {
      highlightedEl.classList.remove(HIT_NEW_CLASS, HIT_DUP_CLASS);
      highlightedEl = null;
    }
  };

  const highlightProjectRow = (
    projectId: string,
    projectName: string,
    kind: 'new' | 'dup',
    scrollTopForPinned = false
  ): void => {
    clearHighlight();
    let tries = 0;
    let scrolledTop = false;
    const attempt = (): void => {
      if (disposed || isStale()) return;
      const row = findProjectRowEl(projectId, projectName);
      if (row) {
        try {
          row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } catch {
          // Ignore scroll error in detached test DOM.
        }
        const cls = kind === 'new' ? HIT_NEW_CLASS : HIT_DUP_CLASS;
        row.classList.remove(HIT_NEW_CLASS, HIT_DUP_CLASS);
        void row.offsetWidth;
        row.classList.add(cls);
        highlightedEl = row;
        highlightTimer = setTimeout(() => {
          row.classList.remove(HIT_NEW_CLASS, HIT_DUP_CLASS);
          if (highlightedEl === row) highlightedEl = null;
        }, HIGHLIGHT_MS);
        return;
      }
      if (scrollTopForPinned && !scrolledTop && boundSidebar?.isConnected && boundSidebar.scrollTop > 0) {
        scrolledTop = true;
        boundSidebar.scrollTop = 0;
      }
      tries += 1;
      if (tries < 8) {
        locateTimer = setTimeout(attempt, 160);
      }
    };
    locateTimer = setTimeout(attempt, 80);
  };

  const triggerManualFallback = async (first: ProjectDirInspectItem): Promise<void> => {
    try {
      await navigator.clipboard?.writeText?.(first.dirPath || first.rawPath);
    } catch {
      // Ignore clipboard rejection.
    }
    const addBtn = document.querySelector<HTMLElement>('[data-testid="sidebar-add-project-button"]');
    if (addBtn) {
      try {
        if (typeof PointerEvent === 'function') {
          addBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
        }
        addBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      } catch {
        // Fall through to click.
      }
      addBtn.click();
    }
    showToast(
      t(`路径已复制，请在弹窗中完成添加`, `Path copied, finish adding in the dialog`),
      'warn'
    );
  };

  const processDrop = async (paths: string[], truncatedCount = 0): Promise<void> => {
    if (disposed || isStale()) return;
    if (inFlight) {
      showToast(t('正在添加上一个项目，请稍候', 'Still adding previous project, please wait'), 'warn');
      return;
    }
    if (paths.length === 0) {
      showToast(t('仅支持拖入本机文件夹或文件', 'Only local folders or files are supported'), 'warn');
      return;
    }
    if (!isDaemonRpcAvailable()) {
      showToast(t('本地助手服务未连接，暂时无法添加', 'Helper daemon offline'), 'err');
      return;
    }
    inFlight = true;
    try {
      const inspected = await callDaemon('file.inspectDirs', { paths });
      if (disposed || isStale()) return;
      const valid = (inspected?.items || []).filter(
        (it): it is ProjectDirInspectItem & { dirPath: string; name: string; fileUri: string } =>
          Boolean(it.ok && it.dirPath && it.name && it.fileUri)
      );
      if (valid.length === 0) {
        showToast(t('仅支持拖入本机有效文件夹或文件', 'Drop a valid local folder or file'), 'warn');
        return;
      }

      const { pms, storage, store } = findHostHandles();
      if (!pms || typeof pms.createProject !== 'function') {
        await triggerManualFallback(valid[0]!);
        return;
      }

      const rawState = pms.projectsStateProvider?.getState?.();
      const entries: HostProjectEntry[] = Array.isArray(rawState)
        ? [...(rawState as HostProjectEntry[])]
        : [];
      const storeState = store?.getState?.() ?? null;
      const existingNames = new Set<string>();
      const usedIds = new Set<string>();
      for (const e of entries) {
        if (e?.project?.name) existingNames.add(String(e.project.name).toLowerCase());
        if (e?.project?.id) usedIds.add(String(e.project.id));
      }

      const added: Array<{ id: string; name: string; fromFile: boolean }> = [];
      const dups: Array<{ id: string; name: string; unarchived: boolean; pinnedNow: boolean }> = [];
      const pinIds: string[] = [];
      let failed = 0;

      const recordExistingHit = async (
        hit: { id: string; name: string; archived: boolean; project: HostProjectRecord },
        fallbackName: string
      ): Promise<void> => {
        let unarchived = false;
        if (hit.archived && typeof pms.updateProject === 'function') {
          try {
            const { $typeName: _drop, ...plainProject } = hit.project;
            await pms.updateProject({ ...plainProject, archived: false });
            unarchived = true;
          } catch {
            // Keep existing project handle even if unarchive fails.
          }
        }
        const dupName = hit.name || fallbackName;
        const convCount = countProjectConversations(storeState, hit.id);
        const isEmptyProject = convCount !== null ? convCount === 0 : !findProjectRowEl(hit.id, dupName);
        if (isEmptyProject) pinIds.push(hit.id);
        dups.push({ id: hit.id, name: dupName, unarchived, pinnedNow: isEmptyProject });
      };

      for (const item of valid) {
        const hit = findMatchingHostProject(entries, item.fileUri, caseSensitive);
        if (hit) {
          await recordExistingHit(hit, item.name);
          continue;
        }

        let isGit = false;
        let finalUri = item.fileUri;
        if (typeof pms.resolveFolder === 'function') {
          try {
            const resolved = await pms.resolveFolder(item.fileUri);
            if (resolved?.type === 1) isGit = true;
            if (typeof resolved?.uri === 'string' && resolved.uri) finalUri = resolved.uri;
          } catch {
            // Fall back to plain folderUri.
          }
        }

        // Re-check against existing projects after host URI canonicalization (e.g. symlink realpath).
        if (normalizeProjectUriKey(finalUri, caseSensitive) !== normalizeProjectUriKey(item.fileUri, caseSensitive)) {
          const resolvedHit = findMatchingHostProject(entries, finalUri, caseSensitive);
          if (resolvedHit) {
            await recordExistingHit(resolvedHit, item.name);
            continue;
          }
        }

        const id = getSafeProjectId(pms, finalUri, usedIds);
        const name = resolveUniqueProjectName(item.name, item.dirPath, existingNames);
        try {
          await pms.createProject(buildNativeProjectPayload({ id, name, fileUri: finalUri, isGit }));
          try {
            storage?.store?.('lastCreatedProjectId', id);
          } catch {
            // Optional metadata sync.
          }
          usedIds.add(id);
          existingNames.add(name.toLowerCase());
          entries.push({
            project: {
              id,
              name,
              archived: false,
              projectResources: {
                resources: [{ type: { case: 'folderUri', value: finalUri } }],
              },
            },
          });
          pinIds.push(id);
          added.push({ id, name, fromFile: Boolean(item.fromFile) });
        } catch (err) {
          console.warn('[antigravity-helper] folder-drop createProject failed:', err);
          failed += 1;
        }
      }

      if (disposed || isStale()) return;

      if (added.length === 0 && dups.length === 0) {
        await triggerManualFallback(valid[0]!);
        return;
      }

      const pinnedOk = pinIds.length > 0 && appendPinnedProjectIds(storage, pinIds);
      const capSuffix =
        truncatedCount > 0
          ? t(`（单次最多 ${MAX_BATCH_DROP} 个）`, ` (max ${MAX_BATCH_DROP} per drop)`)
          : '';

      if (valid.length === 1 && truncatedCount === 0) {
        if (added.length === 1) {
          const one = added[0]!;
          highlightProjectRow(one.id, one.name, 'new', pinnedOk);
          showToast(
            one.fromFile
              ? {
                  before: pinnedOk ? t('已取目录添加并置顶「', 'Added & pinned "') : t('已取所在目录添加「', 'Added parent "'),
                  projectName: one.name,
                  after: t('」', '"'),
                }
              : {
                  before: pinnedOk ? t('已添加并置顶「', 'Added & pinned "') : t('已添加项目「', 'Added "'),
                  projectName: one.name,
                  after: t('」', '"'),
                },
            'ok',
            { label: t('立即打开', 'Open'), projectId: one.id, projectName: one.name }
          );
          return;
        }
        const dup = dups[0]!;
        const shouldScrollTop = Boolean(dup.pinnedNow && pinnedOk);
        highlightProjectRow(dup.id, dup.name, dup.unarchived || shouldScrollTop ? 'new' : 'dup', shouldScrollTop);
        showToast(
          dup.unarchived
            ? { before: t('已恢复归档项目「', 'Restored "'), projectName: dup.name, after: t('」', '"') }
            : shouldScrollTop
              ? { before: t('项目「', '"'), projectName: dup.name, after: t('」已存在，已置顶显示', '" pinned to sidebar') }
              : { before: t('项目「', '"'), projectName: dup.name, after: t('」已存在，已定位', '" already exists') },
          dup.unarchived ? 'ok' : 'warn',
          { label: t('打开', 'Open'), projectId: dup.id, projectName: dup.name }
        );
        return;
      }

      const focusItem = added[0] ?? dups[0];
      if (focusItem) {
        highlightProjectRow(focusItem.id, focusItem.name, added.length > 0 ? 'new' : 'dup', pinnedOk);
      }
      if (added.length > 0 && dups.length === 0 && failed === 0) {
        showToast(
          (pinnedOk
            ? t(`已批量添加并置顶 ${added.length} 个项目`, `Added & pinned ${added.length} projects`)
            : t(`已批量添加 ${added.length} 个项目`, `Added ${added.length} projects`)) + capSuffix,
          'ok'
        );
      } else if (added.length > 0) {
        showToast(
          t(
            `已添加 ${added.length} 个，跳过 ${dups.length + failed} 个`,
            `Added ${added.length}, skipped ${dups.length + failed}`
          ) + capSuffix,
          'ok'
        );
      } else {
        showToast(
          t(`拖入的 ${dups.length} 个项目均已存在`, `All ${dups.length} projects already exist`) + capSuffix,
          'warn'
        );
      }
    } catch {
      showToast(t('添加项目失败，请重试', 'Failed to add project'), 'err');
    } finally {
      inFlight = false;
    }
  };

  const onEnter = (e: DragEvent): void => {
    if (internalDrag || !hasExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    dragDepth += 1;
    const count = e.dataTransfer?.items?.length || e.dataTransfer?.files?.length || 1;
    setOverlayVisible(true, count);
  };

  const onOver = (e: DragEvent): void => {
    if (internalDrag || !hasExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    if (!overlayEl?.classList.contains('is-show')) {
      const count = e.dataTransfer?.items?.length || e.dataTransfer?.files?.length || 1;
      setOverlayVisible(true, count);
    }
  };

  const onLeave = (e: DragEvent): void => {
    if (dragDepth <= 0) return;
    if (e.relatedTarget === null || !boundZone?.contains(e.relatedTarget as Node)) {
      setOverlayVisible(false);
      return;
    }
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) setOverlayVisible(false);
  };

  const onDrop = (e: DragEvent): void => {
    if (internalDrag || !hasExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    setOverlayVisible(false);
    const rawCount = e.dataTransfer?.files?.length || 0;
    const paths = extractDroppedPaths(e.dataTransfer);
    const truncated = rawCount > MAX_BATCH_DROP ? rawCount - paths.length : 0;
    void processDrop(paths, truncated);
  };

  const onWinDragStart = (): void => {
    internalDrag = true;
    setOverlayVisible(false);
  };

  const onWinDismiss = (): void => {
    internalDrag = false;
    if (dragDepth > 0 || overlayEl?.classList.contains('is-show')) {
      setOverlayVisible(false);
    }
  };

  const onWinDrop = (): void => {
    if (dragDepth > 0 || overlayEl?.classList.contains('is-show')) {
      setOverlayVisible(false);
    }
    if (internalDrag) {
      queueMicrotask(() => {
        internalDrag = false;
      });
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') onWinDismiss();
  };

  const unbindZone = (): void => {
    if (!boundZone) return;
    boundZone.removeEventListener('dragenter', onEnter, true);
    boundZone.removeEventListener('dragover', onOver, true);
    boundZone.removeEventListener('dragleave', onLeave, true);
    boundZone.removeEventListener('drop', onDrop, true);
    boundZone = null;
    boundSidebar = null;
    setOverlayVisible(false);
  };

  const syncBind = (): void => {
    if (disposed || isStale()) return;
    if (boundSidebar && boundSidebar.isConnected && boundZone && boundZone.isConnected) return;
    const sidebar = document.querySelector<HTMLElement>(SELECTORS.sidebarList);
    if (!sidebar) {
      if (boundZone && !boundZone.isConnected) unbindZone();
      return;
    }
    const zone = sidebar.closest<HTMLElement>('[role="navigation"]') ?? sidebar;
    if (zone === boundZone && sidebar === boundSidebar) return;
    unbindZone();
    boundSidebar = sidebar;
    boundZone = zone;
    zone.addEventListener('dragenter', onEnter, true);
    zone.addEventListener('dragover', onOver, true);
    zone.addEventListener('dragleave', onLeave, true);
    zone.addEventListener('drop', onDrop, true);
  };

  syncBind();
  const unsubDom = subscribeBodyChildList(
    () => {
      syncBind();
    },
    { ignoreFloatingAndSidebar: true }
  );
  window.addEventListener('dragstart', onWinDragStart, true);
  window.addEventListener('dragend', onWinDismiss, true);
  window.addEventListener('drop', onWinDrop, true);
  window.addEventListener('blur', onWinDismiss);
  window.addEventListener('keydown', onKeyDown, true);

  return () => {
    if (disposed) return;
    disposed = true;
    unsubDom();
    unbindZone();
    clearHighlight();
    if (toastTimer) clearTimeout(toastTimer);
    window.removeEventListener('dragstart', onWinDragStart, true);
    window.removeEventListener('dragend', onWinDismiss, true);
    window.removeEventListener('drop', onWinDrop, true);
    window.removeEventListener('blur', onWinDismiss);
    window.removeEventListener('keydown', onKeyDown, true);
    overlayEl?.remove();
    toastEl?.remove();
    overlayEl = null;
    overlayTitleEl = null;
    toastEl = null;
  };
}
