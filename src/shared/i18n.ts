export type UiLocale = 'en' | 'zh';

/**
 * Resolves the active UI locale strictly from `config.i18n.enabled` so all injected
 * components stay aligned with Antigravity's active display language (English unless i18n is on).
 */
export function resolveUiLocale(
  config: { i18n?: { enabled?: boolean } } | null | undefined
): UiLocale {
  return config?.i18n?.enabled ? 'zh' : 'en';
}

export type I18nDict = Record<string, string>;

export interface TextTranslator {
  lookupExact: (trimmed: string) => string | null;
  translate: (raw: string) => string | null;
}

const RE_HAS_CJK = /[\u4e00-\u9fa5]/;
const RE_PURE_ALPHA = /^\s*[a-zA-Z]+\s*$/;
const RE_HAS_ALPHA = /[a-zA-Z]/;

const REL_UNIT_MAP: Readonly<Record<string, string>> = {
  s: '秒',
  sec: '秒',
  secs: '秒',
  m: '分钟',
  min: '分钟',
  mins: '分钟',
  h: '小时',
  hr: '小时',
  hrs: '小时',
  d: '天',
  w: '周',
  mo: '个月',
  y: '年',
  yr: '年',
  yrs: '年',
};

const UNIT_SHORT_MAP: Readonly<Record<string, string>> = {
  s: '秒',
  m: '分钟',
  h: '小时',
  d: '天',
  w: '周',
  mo: '个月',
  y: '年',
};

const NAMED_PERIOD_MAP: Readonly<Record<string, string>> = {
  weekly: '每周',
  daily: '每日',
  monthly: '每月',
};

const MONTH_SHORT_MAP: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const RE_REL_TIME = /^(\d+)\s*(s|sec|secs|m|min|mins|h|hr|hrs|d|w|mo|y|yr|yrs)\s+ago$/i;
const RE_PCT_LEFT = /^(\d+(?:\.\d+)?)%\s*left$/i;
const RE_PCT_OF_CTX_USED = /^(\d+(?:\.\d+)?)%\s+of\s+the\s+context\s+window\s+used$/i;
const RE_COUNT_LEFT = /^(\d+)\s+left$/i;
const RE_COUNT_AVAILABLE = /^(\d+)\s+available$/i;
const RE_WINDOW_LIMIT_COMBINED = /^(\d+)\s*([smhd])\s+limit,\s*resets in\s+(.+)$/i;
const RE_WINDOW_LIMIT = /^(\d+)\s*([smhd])\s+limit$/i;
const RE_NAMED_LIMIT_RESETS = /^(Weekly|Daily|Monthly)\s+limit,\s*resets in\s+(.+)$/i;
const RE_MODEL_NAMED_LIMIT = /^(.+?)\s+(Weekly|Daily|Monthly)\s+limit$/i;
const RE_RESETS_IN = /^Resets in\s+(.+)$/i;
const RE_FILES_CHANGED = /^(\d+)\s+files?\s+changed$/i;
const RE_STEPS_CHIP = /^(\d+(?:\/\d+)?)\s+steps?$/i;
const RE_STEPS_OF_DONE = /^(\d+)\s+of\s+(\d+)\s+steps?\s+done$/i;
const RE_TASKS_RUNNING = /^(\d+)\s+tasks?\s+running$/i;
const RE_DAYS_COUNT = /^(\d+)\s+days?$/i;
const RE_SECONDS_COUNT = /^(\d+)\s+seconds?$/i;
const RE_TOOLS_COUNT = /^(\d+)\s+tools?$/i;
const RE_TOOLS_STATE = /^(\d+)\s+tools?\s+(enabled|disabled)$/i;
const RE_DRAFTS_COUNT = /^(\d+)\s+drafts?$/i;
const RE_UPDATES_COUNT = /^(\d+)\s+updates?$/i;
const RE_PROJECTS_COUNT = /^(\d+)\s+projects?$/i;
const RE_ACTIVE_CONVS = /^(\d+)\s+active\s+conversations?$/i;
const RE_LINES_DIFF = /^(\d+)\s+lines?\s+added,\s*(\d+)\s+lines?\s+removed$/i;
const RE_NEEDING_INPUT = /^(\d+)\s+needing your input$/i;
const RE_WAITING_ON_YOU = /^(\d+)\s+waiting on you$/i;
const RE_PLUS_MORE = /^\+(\d+)\s+more$/i;
const RE_EXPIRES_DAYS_LEFT = /^·\s*Expires\s+(.+?)\s*\((\d+)d\s+left\)$/i;

const RE_SEE_ALL = /^See all\s*\((\d+)\)$/i;
const RE_SEE_MORE_COUNT = /^See\s+(\d+)\s+more$/i;
const RE_SHOW_MORE_REMAINING = /^Show\s+(\d+)\s+more\s*\((\d+)\s+remaining\)$/i;
const RE_SHOW_MORE_COUNT = /^Show\s+(\d+)\s+more$/i;
const RE_SEND_ALL = /^Send all\s*\((\d+)\)$/i;
const RE_SHOW_IN_SIDEBAR = /^Show in Sidebar\s*\((\d+)\/(\d+)\)$/i;
const RE_SHOWING_FIRST_REFS = /^Showing first\s+(\d+)\s+references?$/i;
const RE_SHOW_MORE_SUBAGENTS = /^Show\s+(\d+)\s+more\s+subagents?$/i;
const RE_SHOW_EARLIER_STEPS = /^Show\s+(\d+)\s+earlier\s+steps?$/i;
const RE_SHOW_BREAKDOWNS = /^Show\s+(\d+)\s+breakdowns?$/i;
const RE_STEP_OF = /^Step\s+(\d+)\s+of\s+(\d+)$/i;
const RE_SAVED_GEMINI_KEY_ENDING = /^Saved Gemini API key ending in\s+(.+)$/i;
const RE_STARTED_QUOTED = /^Started\s+"(.+)"\.?$/i;
const RE_SEARCH_GOOGLE = /^Search Google for "(.+)"$/;
const RE_SYSTEM_DEFAULT_APP = /^System default\s*\((.+)\)$/i;

const RE_WORKED_FOR_UPDATES = /^Worked for\s+([<0-9smhd\s]+?)\s*·\s*(\d+)\s+updates?$/i;
const RE_WORKED_FOR = /^Worked for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
const RE_WAITING_CMD_COMPLETION = /^Waiting for command completion\s*\(up to\s+(\d+)\s+seconds?\)$/i;
const RE_THOUGHT_FOR = /^Thought for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
const RE_THINKING_FOR = /^Thinking for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
const RE_TRUST_FOLDERS_IN = /^Trust folders in\s+(.+?)\?$/i;
const RE_TURN_OF = /^Turn\s+(\d+)\s+of\s+(\d+)$/i;
const RE_TURN_NUM = /^Turn\s+(\d+)$/i;
const RE_RUNNING_FOR = /^Running\s+for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
const RE_RESET_OVERRIDES = /^Reset\s+(\d+)\s+overrides?$/i;

const RE_DELETE_ENTITY = /^Delete\s+(project|workspace|group|conversation)$/i;
const RE_DELETED_QUOTED = /^Deleted\s+"(.+)"\.?$/i;
const RE_RESTARTED_QUOTED = /^Restarted\s+"(.+)"\.?$/i;
const RE_ENABLED_QUOTED = /^Enabled\s+"(.+)"\.?$/i;
const RE_FAILED_UPDATE = /^Failed to update\s+"(.+)"$/i;
const RE_FAILED_DELETE = /^Failed to delete\s+"(.+)"$/i;
const RE_FAILED_SAVE_PROJECT = /^Failed to save project:\s*(.+)$/i;
const RE_FAILED_SAVE_SETTINGS = /^Failed to save (?:(project|cloud permission)\s+)?settings:\s*(.+)$/i;
const RE_FOLD_LINES = /^Fold lines\s+(\d+)\s*-\s*(\d+)$/i;
const RE_MORE_ACTIONS_FOR = /^More actions for\s+(.+)$/i;
const RE_MORE_OPTIONS_FOR = /^More options for\s+(.+)$/i;
const RE_MOVE_TO_GROUP = /^Move to Group:\s*(.+)$/i;
const RE_MARKED_CONVS_READ = /^Marked\s+(\d+)\s+conversations?\s+as\s+read$/i;
const RE_REMOVE_FROM_RECENT = /^Remove\s+(.+?)\s+from\s+Recent$/i;
const RE_REVOKE_ALL = /^Revoke\s+all:\s*(.+)$/i;
const RE_OPEN_SUBAGENT = /^Open Subagent:\s*(.+)$/i;
const RE_OPEN_SKILL = /^Open\s+(.+?)\s+skill$/i;
const RE_ARTIFACT_IMAGE = /^Artifact\s+image\s+(\d+)$/i;
const RE_ALWAYS_ALLOW_STILL_ASKS =
  /^Always allow\s+(.+?)\s*\(still asks before deleting or sending\)$/i;
const RE_VERSION = /^Version\s+([\d.]+(?:\s*·\s*\S+)?)$/i;
const RE_UNFOLD_LINES = /^Unfold lines\s+(\d+)\s*-\s*(\d+)$/i;
const RE_USE_BANKED_RESET = /^Use banked reset\s*\((\d+)\s+left\)$/i;
const RE_USING_BROWSER = /^Using browser\s*·\s*(.+)$/i;
const RE_UPDATED_AT =
  /^Updated\s+(?:((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}|\d{1,2}月\d{1,2}日),\s*)?((?:上午|下午)?\s*\d{1,2}:\d{2}(?:\s*[AP]M)?)$/;
const RE_EXITED_CODE_ONLY = /^Exited with code\s+(-?\d+)(\.)?$/i;
const RE_CONNECTED_TO = /^Connected to\s+(.+)$/i;
const RE_CTX_WINDOW_FULL =
  /^Context window\s+(?:(about)\s+)?(\d+(?:\.\d+)?)%\s+full(?:,\s*(compacted since the last response))?$/i;
const RE_CHANGES_AFTER_RESTART = /^Changes take effect after restarting\s+(.+?)\.?$/i;
const RE_COULDNT_LOAD_PLUGIN = /^Couldn't load plugin configuration:\s*(.+)$/i;
const RE_COPY_LINK_TO = /^Copy link to\s+(.+)$/i;
const RE_COPIED_LINK_TO = /^Copied link to\s+(.+)$/i;
const RE_NEVER_ALLOW = /^Never allow\s+(.+)$/i;
const RE_NO_COOKIES_IN_CHROME = /^No cookies found for\s+(.+?)\s+in Chrome\.?$/i;
const RE_NO_MATCH_ENTITY = /^No\s+(sites|settings|connectors)\s+match\s+[“"](.+?)[”"]\.?$/i;
const RE_NO_FOUND_FOR = /^No\s+(plugins|MCP servers)\s+found for\s+[“"](.+?)[”"]\.?$/i;
const RE_LOW_CONTRAST_RATIO =
  /^Low contrast ratio\s*\(([\d.]+):1\)\.\s*Text may be hard to read\.?$/i;
const RE_QUESTION_OF = /^Question\s+(\d+)\s+of\s+(\d+)$/i;
const RE_YOUR_PLAN = /^Your Plan:\s*([^\r\n]{1,80})$/i;
const RE_AVAILABLE_CREDITS = /^Available AI Credits:\s*([^\r\n]{1,40})$/i;
const RE_USED_LIMIT =
  /^You have used (some|all|most) of your (weekly|5-hour|five-hour|daily) limit,?\s*it will fully refresh in (.*)\.?$/i;
const RE_NOT_USED_LIMIT =
  /^You have not used any of your (weekly|5-hour|five-hour|daily) limit\.?$/i;

const RE_EPHEMERAL_SUMMARY =
  /^(Explored(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?|Ran\s+(?:\d+\s+)?commands?|Edited(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?)(?:,\s*(explored(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?|ran\s+(?:\d+\s+)?commands?|edited(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?))*$/i;
const RE_EPHEMERAL_CLAUSE =
  /^(explored|edited|ran)\s+(?:(\d+)\s+)?(files?|artifacts?|commands?)(?:\s+and\s+(?:(\d+)\s+)?(files?|artifacts?|commands?))?$/i;

const RE_SUFFIX_DEFAULT = / \(default\)$/i;
const RE_SUFFIX_EXPERIMENTAL = / \(experimental\)$/i;
const RE_SUFFIX_DISABLED = / \(disabled\)$/i;
const RE_SUFFIX_REMOTE = / \(remote\)$/i;
const RE_SUFFIX_LATEST = / \(latest\)$/i;
const RE_SUFFIX_UNAVAILABLE = / \(unavailable\)$/i;

/**
 * Sanitizes a user-supplied override dictionary (drops '_' comment keys, slash commands, and non-strings).
 */
export function normalizeOverrideDict(raw: unknown): I18nDict {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: I18nDict = {};
  for (const [rawKey, rawVal] of Object.entries(raw as Record<string, unknown>)) {
    const k = rawKey.trim();
    if (!k || k.startsWith('_') || k.startsWith('/')) continue;
    if (typeof rawVal !== 'string') continue;
    const v = rawVal.trim();
    if (!v) continue;
    out[k] = v;
  }
  return out;
}

function replaceTrimmed(raw: string, trimmed: string, replacement: string): string {
  return raw.replace(trimmed, () => replacement);
}

function formatCompactDurationZh(str: string): string {
  const s = String(str || '').trim();
  if (s === '<1m' || s === '< 1m') return '不到 1 分钟';
  return s
    .replace(/(\d+)\s*d\b/gi, '$1 天')
    .replace(/(\d+)\s*h\b/gi, '$1 小时')
    .replace(/(\d+)\s*m\b/gi, '$1 分钟')
    .replace(/(\d+)\s*s\b/gi, '$1 秒')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatUpdatedAtZh(datePart: string | undefined, timePart: string): string {
  if (!datePart) return `更新于 ${timePart.trim()}`;
  const m = datePart.trim().match(/^([A-Za-z]{3})\s+(\d{1,2})$/);
  if (m) {
    const month = MONTH_SHORT_MAP[m[1].toLowerCase()];
    if (month) return `更新于 ${month}月${m[2]}日 ${timePart.trim()}`;
  }
  return `更新于 ${datePart.trim()} ${timePart.trim()}`;
}

function formatEphemeralObjectZh(count: string | undefined, noun: string): string {
  const low = noun.toLowerCase();
  if (count) {
    const map: Record<string, string> = {
      file: '个文件',
      files: '个文件',
      artifact: '个产物',
      artifacts: '个产物',
      command: '条命令',
      commands: '条命令',
    };
    return `${count} ${map[low] || noun}`;
  }
  const bare: Record<string, string> = {
    file: '文件',
    files: '文件',
    artifact: '产物',
    artifacts: '产物',
    command: '命令',
    commands: '命令',
  };
  return bare[low] || noun;
}

function translateEphemeralClause(clause: string): string {
  const low = clause.trim().toLowerCase();
  if (low === 'explored') return '已探索';
  if (low === 'edited') return '已编辑';
  const m = low.match(RE_EPHEMERAL_CLAUSE);
  if (!m) return clause.trim();
  const verbMap: Record<string, string> = { explored: '已探索', edited: '已编辑', ran: '已运行' };
  const verb = verbMap[m[1]] || m[1];
  const first = formatEphemeralObjectZh(m[2], m[3]);
  const head = m[2] ? `${verb} ${first}` : `${verb}${first}`;
  if (!m[5]) return head;
  const second = formatEphemeralObjectZh(m[4], m[5]);
  return `${head}${m[4] ? '和 ' : '与'}${second}`;
}

/**
 * Creates a prototype-free dictionary + dynamic template translator.
 */
export function createTextTranslator(
  baseDict: Readonly<I18nDict>,
  overrides?: I18nDict
): TextTranslator {
  const exactDict: Record<string, string> = Object.create(null);
  const lowerDict: Record<string, string> = Object.create(null);

  const ingest = (source: Readonly<I18nDict> | undefined) => {
    if (!source) return;
    for (const [k, v] of Object.entries(source)) {
      if (!k || k.startsWith('_') || k.startsWith('/')) continue;
      if (typeof v !== 'string' || !v) continue;
      exactDict[k] = v;
      if (/\s/.test(k)) {
        lowerDict[k.toLowerCase()] = v;
      }
    }
  };

  ingest(baseDict);
  ingest(normalizeOverrideDict(overrides));

  const lookupExact = (trimmed: string): string | null => {
    if (!trimmed || trimmed.startsWith('/')) return null;
    if (Object.prototype.hasOwnProperty.call(exactDict, trimmed)) {
      return exactDict[trimmed];
    }
    if (trimmed.indexOf(' ') !== -1) {
      const hit = lowerDict[trimmed.toLowerCase()];
      if (typeof hit === 'string') return hit;
    }
    return null;
  };

  const translateDynamic = (raw: string, trimmed: string): string | null => {
    const c0 = trimmed.charCodeAt(0);

    // 0-9 leading patterns
    if (c0 >= 48 && c0 <= 57) {
      const mPct = trimmed.match(RE_PCT_LEFT);
      if (mPct) return replaceTrimmed(raw, trimmed, `${mPct[1]}% 剩余`);
      const mPctCtx = trimmed.match(RE_PCT_OF_CTX_USED);
      if (mPctCtx) return replaceTrimmed(raw, trimmed, `上下文窗口已用 ${mPctCtx[1]}%`);
      const mLeft = trimmed.match(RE_COUNT_LEFT);
      if (mLeft) return replaceTrimmed(raw, trimmed, `剩余 ${mLeft[1]}`);
      const mAvail = trimmed.match(RE_COUNT_AVAILABLE);
      if (mAvail) return replaceTrimmed(raw, trimmed, `可用 ${mAvail[1]}`);
      const mWinComb = trimmed.match(RE_WINDOW_LIMIT_COMBINED);
      if (mWinComb) {
        const u = UNIT_SHORT_MAP[mWinComb[2].toLowerCase()] || mWinComb[2];
        return replaceTrimmed(
          raw,
          trimmed,
          `${mWinComb[1]} ${u}限额，${formatCompactDurationZh(mWinComb[3])}后重置`
        );
      }
      const mWin = trimmed.match(RE_WINDOW_LIMIT);
      if (mWin) {
        const u = UNIT_SHORT_MAP[mWin[2].toLowerCase()] || mWin[2];
        return replaceTrimmed(raw, trimmed, `${mWin[1]} ${u}限额`);
      }
      const mRel = trimmed.match(RE_REL_TIME);
      if (mRel) {
        const unit = REL_UNIT_MAP[mRel[2].toLowerCase()] || mRel[2];
        return replaceTrimmed(raw, trimmed, `${mRel[1]} ${unit}前`);
      }
      const mFiles = trimmed.match(RE_FILES_CHANGED);
      if (mFiles) return replaceTrimmed(raw, trimmed, `${mFiles[1]} 个文件变更`);
      const mSteps = trimmed.match(RE_STEPS_CHIP);
      if (mSteps) return replaceTrimmed(raw, trimmed, `${mSteps[1]} 步`);
      const mStepsDone = trimmed.match(RE_STEPS_OF_DONE);
      if (mStepsDone) return replaceTrimmed(raw, trimmed, `已完成 ${mStepsDone[1]}/${mStepsDone[2]} 步`);
      const mTasksRun = trimmed.match(RE_TASKS_RUNNING);
      if (mTasksRun) return replaceTrimmed(raw, trimmed, `${mTasksRun[1]} 个任务运行中`);
      const mUpd = trimmed.match(RE_UPDATES_COUNT);
      if (mUpd) return replaceTrimmed(raw, trimmed, `${mUpd[1]} 条进展`);
      const mToolsState = trimmed.match(RE_TOOLS_STATE);
      if (mToolsState) {
        const stateLabel = mToolsState[2].toLowerCase() === 'enabled' ? '已启用' : '已禁用';
        return replaceTrimmed(raw, trimmed, `${mToolsState[1]} 个工具${stateLabel}`);
      }
      const mTools = trimmed.match(RE_TOOLS_COUNT);
      if (mTools) return replaceTrimmed(raw, trimmed, `${mTools[1]} 个工具`);
      const mDrafts = trimmed.match(RE_DRAFTS_COUNT);
      if (mDrafts) return replaceTrimmed(raw, trimmed, `${mDrafts[1]} 份草稿`);
      const mDays = trimmed.match(RE_DAYS_COUNT);
      if (mDays) return replaceTrimmed(raw, trimmed, `${mDays[1]} 天`);
      const mSecs = trimmed.match(RE_SECONDS_COUNT);
      if (mSecs) return replaceTrimmed(raw, trimmed, `${mSecs[1]} 秒`);
      const mProj = trimmed.match(RE_PROJECTS_COUNT);
      if (mProj) return replaceTrimmed(raw, trimmed, `${mProj[1]} 个项目`);
      const mAct = trimmed.match(RE_ACTIVE_CONVS);
      if (mAct) return replaceTrimmed(raw, trimmed, `${mAct[1]} 个进行中的对话`);
      const mLines = trimmed.match(RE_LINES_DIFF);
      if (mLines) return replaceTrimmed(raw, trimmed, `新增 ${mLines[1]} 行，删除 ${mLines[2]} 行`);
      const mNeed = trimmed.match(RE_NEEDING_INPUT);
      if (mNeed) return replaceTrimmed(raw, trimmed, `${mNeed[1]} 项需要您的输入`);
      const mWait = trimmed.match(RE_WAITING_ON_YOU);
      if (mWait) return replaceTrimmed(raw, trimmed, `${mWait[1]} 项等待您处理`);
      return null;
    }

    if (c0 === 43) {
      // '+'
      const mPlus = trimmed.match(RE_PLUS_MORE);
      if (mPlus) return replaceTrimmed(raw, trimmed, `另外 ${mPlus[1]} 项`);
      return null;
    }

    if (c0 === 183) {
      // '·'
      const mExp = trimmed.match(RE_EXPIRES_DAYS_LEFT);
      if (mExp) return replaceTrimmed(raw, trimmed, `· ${mExp[1].trim()} 过期（剩余 ${mExp[2]} 天）`);
      return null;
    }

    const firstUpper = trimmed[0].toUpperCase();
    if (firstUpper === 'S') {
      const mSeeAll = trimmed.match(RE_SEE_ALL);
      if (mSeeAll) return replaceTrimmed(raw, trimmed, `查看全部 (${mSeeAll[1]})`);
      const mSeeMore = trimmed.match(RE_SEE_MORE_COUNT);
      if (mSeeMore) return replaceTrimmed(raw, trimmed, `查看更多 (${mSeeMore[1]})`);
      const mShowMoreRem = trimmed.match(RE_SHOW_MORE_REMAINING);
      if (mShowMoreRem) {
        return replaceTrimmed(raw, trimmed, `显示更多 ${mShowMoreRem[1]} 项（剩余 ${mShowMoreRem[2]} 项）`);
      }
      const mShowMore = trimmed.match(RE_SHOW_MORE_COUNT);
      if (mShowMore) return replaceTrimmed(raw, trimmed, `显示更多 (${mShowMore[1]})`);
      const mSendAll = trimmed.match(RE_SEND_ALL);
      if (mSendAll) return replaceTrimmed(raw, trimmed, `全部发送 (${mSendAll[1]})`);
      const mShowSidebar = trimmed.match(RE_SHOW_IN_SIDEBAR);
      if (mShowSidebar) {
        return replaceTrimmed(raw, trimmed, `在侧边栏显示 (${mShowSidebar[1]}/${mShowSidebar[2]})`);
      }
      const mShowRefs = trimmed.match(RE_SHOWING_FIRST_REFS);
      if (mShowRefs) return replaceTrimmed(raw, trimmed, `仅显示前 ${mShowRefs[1]} 条引用`);
      const mMoreSub = trimmed.match(RE_SHOW_MORE_SUBAGENTS);
      if (mMoreSub) return replaceTrimmed(raw, trimmed, `显示另外 ${mMoreSub[1]} 个子 Agent`);
      const mEarlier = trimmed.match(RE_SHOW_EARLIER_STEPS);
      if (mEarlier) return replaceTrimmed(raw, trimmed, `显示更早的 ${mEarlier[1]} 步`);
      const mBreak = trimmed.match(RE_SHOW_BREAKDOWNS);
      if (mBreak) return replaceTrimmed(raw, trimmed, `展开明细 (${mBreak[1]} 项)`);
      const mStepOf = trimmed.match(RE_STEP_OF);
      if (mStepOf) return replaceTrimmed(raw, trimmed, `第 ${mStepOf[1]}/${mStepOf[2]} 步`);
      const mSavedKey = trimmed.match(RE_SAVED_GEMINI_KEY_ENDING);
      if (mSavedKey) {
        return replaceTrimmed(raw, trimmed, `已保存尾号为 ${mSavedKey[1].trim()} 的 Gemini API 密钥`);
      }
      const mStarted = trimmed.match(RE_STARTED_QUOTED);
      if (mStarted) return replaceTrimmed(raw, trimmed, `已启动“${mStarted[1]}”。`);
      const mGoogle = trimmed.match(RE_SEARCH_GOOGLE);
      if (mGoogle) return replaceTrimmed(raw, trimmed, `使用 Google 搜索“${mGoogle[1]}”`);
      const mSysDef = trimmed.match(RE_SYSTEM_DEFAULT_APP);
      if (mSysDef) return replaceTrimmed(raw, trimmed, `系统默认（${mSysDef[1].trim()}）`);
    } else if (firstUpper === 'T') {
      const mThought = trimmed.match(RE_THOUGHT_FOR);
      if (mThought) return replaceTrimmed(raw, trimmed, `已思考 ${mThought[1]}`);
      const mThinking = trimmed.match(RE_THINKING_FOR);
      if (mThinking) return replaceTrimmed(raw, trimmed, `正在思考 ${mThinking[1]}`);
      const mTrust = trimmed.match(RE_TRUST_FOLDERS_IN);
      if (mTrust) return replaceTrimmed(raw, trimmed, `信任 ${mTrust[1].trim()} 中的文件夹？`);
      const mTurnOf = trimmed.match(RE_TURN_OF);
      if (mTurnOf) return replaceTrimmed(raw, trimmed, `第 ${mTurnOf[1]}/${mTurnOf[2]} 轮`);
      const mTurnNum = trimmed.match(RE_TURN_NUM);
      if (mTurnNum) return replaceTrimmed(raw, trimmed, `第 ${mTurnNum[1]} 轮`);
    } else if (firstUpper === 'W' || firstUpper === 'M') {
      if (firstUpper === 'M') {
        const mAct = trimmed.match(RE_MORE_ACTIONS_FOR);
        if (mAct) return replaceTrimmed(raw, trimmed, `${mAct[1].trim()} 的更多操作`);
        const mOpt = trimmed.match(RE_MORE_OPTIONS_FOR);
        if (mOpt) return replaceTrimmed(raw, trimmed, `${mOpt[1].trim()} 的更多选项`);
        const mGrp = trimmed.match(RE_MOVE_TO_GROUP);
        if (mGrp) return replaceTrimmed(raw, trimmed, `移至分组：${mGrp[1].trim()}`);
        const mMarked = trimmed.match(RE_MARKED_CONVS_READ);
        if (mMarked) return replaceTrimmed(raw, trimmed, `已将 ${mMarked[1]} 个对话标记为已读`);
      }
      const mNamed = trimmed.match(RE_NAMED_LIMIT_RESETS);
      if (mNamed) {
        const p = NAMED_PERIOD_MAP[mNamed[1].toLowerCase()] || mNamed[1];
        return replaceTrimmed(raw, trimmed, `${p}限额，${formatCompactDurationZh(mNamed[2])}后重置`);
      }
      if (firstUpper === 'W') {
        const mWU = trimmed.match(RE_WORKED_FOR_UPDATES);
        if (mWU) return replaceTrimmed(raw, trimmed, `已执行 ${mWU[1].trim()} · ${mWU[2]} 条进展`);
        const mW = trimmed.match(RE_WORKED_FOR);
        if (mW) return replaceTrimmed(raw, trimmed, `已执行 ${mW[1]}`);
        const mWaitCmd = trimmed.match(RE_WAITING_CMD_COMPLETION);
        if (mWaitCmd) return replaceTrimmed(raw, trimmed, `正在等待命令完成（最多 ${mWaitCmd[1]} 秒）`);
      }
    } else if (firstUpper === 'R') {
      const mRun = trimmed.match(RE_RUNNING_FOR);
      if (mRun) return replaceTrimmed(raw, trimmed, `已运行 ${mRun[1]}`);
      const mResets = trimmed.match(RE_RESETS_IN);
      if (mResets) return replaceTrimmed(raw, trimmed, `${formatCompactDurationZh(mResets[1])}后重置`);
      const mResetOvr = trimmed.match(RE_RESET_OVERRIDES);
      if (mResetOvr) return replaceTrimmed(raw, trimmed, `重置 ${mResetOvr[1]} 项覆盖`);
      const mRest = trimmed.match(RE_RESTARTED_QUOTED);
      if (mRest) return replaceTrimmed(raw, trimmed, `已重启“${mRest[1]}”。`);
      const mRem = trimmed.match(RE_REMOVE_FROM_RECENT);
      if (mRem) return replaceTrimmed(raw, trimmed, `从最近记录移除 ${mRem[1].trim()}`);
      const mRevoke = trimmed.match(RE_REVOKE_ALL);
      if (mRevoke) return replaceTrimmed(raw, trimmed, `全部撤销：${mRevoke[1].trim()}`);
      if (RE_EPHEMERAL_SUMMARY.test(trimmed)) {
        return replaceTrimmed(
          raw,
          trimmed,
          trimmed.split(/,\s*/).map(translateEphemeralClause).join('、')
        );
      }
    } else if (firstUpper === 'D') {
      const mDel = trimmed.match(RE_DELETE_ENTITY);
      if (mDel) {
        const map: Record<string, string> = {
          project: '项目',
          workspace: '工作区',
          group: '分组',
          conversation: '对话',
        };
        return replaceTrimmed(raw, trimmed, `删除${map[mDel[1].toLowerCase()] || mDel[1]}`);
      }
      const mDelQ = trimmed.match(RE_DELETED_QUOTED);
      if (mDelQ) return replaceTrimmed(raw, trimmed, `已删除“${mDelQ[1]}”。`);
      const mNamedD = trimmed.match(RE_NAMED_LIMIT_RESETS);
      if (mNamedD) {
        const p = NAMED_PERIOD_MAP[mNamedD[1].toLowerCase()] || mNamedD[1];
        return replaceTrimmed(raw, trimmed, `${p}限额，${formatCompactDurationZh(mNamedD[2])}后重置`);
      }
    } else if (firstUpper === 'F') {
      const mFold = trimmed.match(RE_FOLD_LINES);
      if (mFold) return replaceTrimmed(raw, trimmed, `折叠第 ${mFold[1]}-${mFold[2]} 行`);
      const mUpd = trimmed.match(RE_FAILED_UPDATE);
      if (mUpd) return replaceTrimmed(raw, trimmed, `更新“${mUpd[1]}”失败`);
      const mDel = trimmed.match(RE_FAILED_DELETE);
      if (mDel) return replaceTrimmed(raw, trimmed, `删除“${mDel[1]}”失败`);
      const mSave = trimmed.match(RE_FAILED_SAVE_PROJECT);
      if (mSave) return replaceTrimmed(raw, trimmed, `保存项目失败：${mSave[1].trim()}`);
      const mSaveSet = trimmed.match(RE_FAILED_SAVE_SETTINGS);
      if (mSaveSet) {
        const scope = mSaveSet[1]?.toLowerCase();
        const scopeZh = scope === 'project' ? '项目' : scope === 'cloud permission' ? '云端权限' : '';
        return replaceTrimmed(raw, trimmed, `保存${scopeZh}设置失败：${mSaveSet[2].trim()}`);
      }
    } else if (firstUpper === 'O') {
      const mSub = trimmed.match(RE_OPEN_SUBAGENT);
      if (mSub) return replaceTrimmed(raw, trimmed, `打开子 Agent：${mSub[1].trim()}`);
      const mSkill = trimmed.match(RE_OPEN_SKILL);
      if (mSkill) return replaceTrimmed(raw, trimmed, `打开 ${mSkill[1].trim()} 技能`);
    } else if (firstUpper === 'V') {
      const mVer = trimmed.match(RE_VERSION);
      if (mVer) return replaceTrimmed(raw, trimmed, `版本 ${mVer[1].trim()}`);
    } else if (firstUpper === 'U') {
      const mUnfold = trimmed.match(RE_UNFOLD_LINES);
      if (mUnfold) return replaceTrimmed(raw, trimmed, `展开第 ${mUnfold[1]}-${mUnfold[2]} 行`);
      const mBanked = trimmed.match(RE_USE_BANKED_RESET);
      if (mBanked) return replaceTrimmed(raw, trimmed, `使用储备重置（剩余 ${mBanked[1]} 次）`);
      const mBrowser = trimmed.match(RE_USING_BROWSER);
      if (mBrowser) return replaceTrimmed(raw, trimmed, `正在使用浏览器 · ${mBrowser[1].trim()}`);
      const mUpdAt = trimmed.match(RE_UPDATED_AT);
      if (mUpdAt) return replaceTrimmed(raw, trimmed, formatUpdatedAtZh(mUpdAt[1], mUpdAt[2]));
    } else if (firstUpper === 'E') {
      const mExit = trimmed.match(RE_EXITED_CODE_ONLY);
      if (mExit) return replaceTrimmed(raw, trimmed, `退出码 ${mExit[1]}${mExit[2] ? '。' : ''}`);
      const mEnab = trimmed.match(RE_ENABLED_QUOTED);
      if (mEnab) return replaceTrimmed(raw, trimmed, `已启用“${mEnab[1]}”。`);
      if (RE_EPHEMERAL_SUMMARY.test(trimmed)) {
        return replaceTrimmed(
          raw,
          trimmed,
          trimmed.split(/,\s*/).map(translateEphemeralClause).join('、')
        );
      }
    } else if (firstUpper === 'C') {
      const mCtxFull = trimmed.match(RE_CTX_WINDOW_FULL);
      if (mCtxFull) {
        const prefix = mCtxFull[1] ? '上下文窗口约已用' : '上下文窗口已用';
        const suffix = mCtxFull[3] ? '，自上次回复后已压缩' : '';
        return replaceTrimmed(raw, trimmed, `${prefix} ${mCtxFull[2]}%${suffix}`);
      }
      const mConn = trimmed.match(RE_CONNECTED_TO);
      if (mConn) return replaceTrimmed(raw, trimmed, `已连接到 ${mConn[1].trim()}`);
      const mRestart = trimmed.match(RE_CHANGES_AFTER_RESTART);
      if (mRestart) return replaceTrimmed(raw, trimmed, `重启 ${mRestart[1].trim()} 后更改生效。`);
      const mCfg = trimmed.match(RE_COULDNT_LOAD_PLUGIN);
      if (mCfg) return replaceTrimmed(raw, trimmed, `无法加载插件配置：${mCfg[1].trim()}`);
      const mCopy = trimmed.match(RE_COPY_LINK_TO);
      if (mCopy) return replaceTrimmed(raw, trimmed, `复制 ${mCopy[1].trim()} 的链接`);
      const mCopied = trimmed.match(RE_COPIED_LINK_TO);
      if (mCopied) return replaceTrimmed(raw, trimmed, `已复制 ${mCopied[1].trim()} 的链接`);
    } else if (firstUpper === 'N') {
      const mNever = trimmed.match(RE_NEVER_ALLOW);
      if (mNever) return replaceTrimmed(raw, trimmed, `从不允许 ${mNever[1].trim()}`);
      const mNoCookies = trimmed.match(RE_NO_COOKIES_IN_CHROME);
      if (mNoCookies) {
        return replaceTrimmed(raw, trimmed, `未在 Chrome 中找到 ${mNoCookies[1].trim()} 的 Cookie。`);
      }
      const mNoMatch = trimmed.match(RE_NO_MATCH_ENTITY);
      if (mNoMatch) {
        const entityMap: Record<string, string> = {
          sites: '站点',
          settings: '设置项',
          connectors: '连接器',
        };
        const entity = entityMap[mNoMatch[1].toLowerCase()] || mNoMatch[1];
        return replaceTrimmed(raw, trimmed, `没有匹配“${mNoMatch[2]}”的${entity}`);
      }
      const mNoFound = trimmed.match(RE_NO_FOUND_FOR);
      if (mNoFound) {
        const entity = mNoFound[1].toLowerCase() === 'plugins' ? '插件' : 'MCP 服务器';
        return replaceTrimmed(raw, trimmed, `未找到匹配“${mNoFound[2]}”的${entity}。`);
      }
    } else if (firstUpper === 'L') {
      const mContrast = trimmed.match(RE_LOW_CONTRAST_RATIO);
      if (mContrast) {
        return replaceTrimmed(raw, trimmed, `对比度偏低（${mContrast[1]}:1），文字可能不易辨认。`);
      }
    } else if (firstUpper === 'Q') {
      const mQuest = trimmed.match(RE_QUESTION_OF);
      if (mQuest) return replaceTrimmed(raw, trimmed, `第 ${mQuest[1]}/${mQuest[2]} 题`);
    } else if (firstUpper === 'Y') {
      const mPlan = trimmed.match(RE_YOUR_PLAN);
      if (mPlan) return replaceTrimmed(raw, trimmed, `当前方案：${mPlan[1].trim()}`);
      const mUsed = trimmed.match(RE_USED_LIMIT);
      if (mUsed) {
        const degMap: Record<string, string> = { some: '部分', all: '全部', most: '大部分' };
        const typeMap: Record<string, string> = {
          weekly: '每周',
          '5-hour': '5 小时',
          'five-hour': '5 小时',
          daily: '每日',
        };
        const deg = degMap[mUsed[1].toLowerCase()] || mUsed[1];
        const typ = typeMap[mUsed[2].toLowerCase()] || mUsed[2];
        const timeStr = mUsed[3]
          .replace(/\.$/, '')
          .replace(/(\d+)\s*days?/gi, '$1 天')
          .replace(/(\d+)\s*hours?/gi, '$1 小时')
          .replace(/(\d+)\s*minutes?/gi, '$1 分钟')
          .replace(/(\d+)\s*seconds?/gi, '$1 秒')
          .replace(/,\s*/g, ' ')
          .trim();
        return replaceTrimmed(raw, trimmed, `您已消耗${deg}${typ}额度，将在 ${timeStr} 后完全重置。`);
      }
      const mNotUsed = trimmed.match(RE_NOT_USED_LIMIT);
      if (mNotUsed) {
        const typeMap: Record<string, string> = {
          weekly: '每周',
          '5-hour': '5 小时',
          'five-hour': '5 小时',
          daily: '每日',
        };
        const typ = typeMap[mNotUsed[1].toLowerCase()] || mNotUsed[1];
        return replaceTrimmed(raw, trimmed, `您尚未消耗任何${typ}额度。`);
      }
    } else if (firstUpper === 'A') {
      const mCred = trimmed.match(RE_AVAILABLE_CREDITS);
      if (mCred) return replaceTrimmed(raw, trimmed, `可用 AI 点数：${mCred[1].trim()}`);
      const mArtImg = trimmed.match(RE_ARTIFACT_IMAGE);
      if (mArtImg) return replaceTrimmed(raw, trimmed, `产物图片 ${mArtImg[1]}`);
      const mAllow = trimmed.match(RE_ALWAYS_ALLOW_STILL_ASKS);
      if (mAllow) {
        return replaceTrimmed(raw, trimmed, `始终允许 ${mAllow[1].trim()}（删除或发送前仍会询问）`);
      }
    }

    // Trailing suffix fallbacks: "(default)", "(experimental)", "(Disabled)", "(Remote)", "(latest)", "(unavailable)", "... Weekly limit"
    const lastCh = trimmed.charCodeAt(trimmed.length - 1);
    if (lastCh === 41) {
      const suffixes: ReadonlyArray<[RegExp, string]> = [
        [RE_SUFFIX_DEFAULT, '（默认）'],
        [RE_SUFFIX_EXPERIMENTAL, '（实验性）'],
        [RE_SUFFIX_DISABLED, '（已禁用）'],
        [RE_SUFFIX_REMOTE, '（远程）'],
        [RE_SUFFIX_LATEST, '（最新）'],
        [RE_SUFFIX_UNAVAILABLE, '（不可用）'],
      ];
      for (const [re, label] of suffixes) {
        if (re.test(trimmed)) {
          const base = trimmed.replace(re, '').trim();
          if (base) {
            const baseZh = lookupExact(base) ?? base;
            return replaceTrimmed(raw, trimmed, `${baseZh}${label}`);
          }
        }
      }
    } else if (lastCh === 116 || lastCh === 84) {
      const mModLim = trimmed.match(RE_MODEL_NAMED_LIMIT);
      if (mModLim) {
        const p = NAMED_PERIOD_MAP[mModLim[2].toLowerCase()] || mModLim[2];
        return replaceTrimmed(raw, trimmed, `${mModLim[1].trim()} ${p}限额`);
      }
    }

    return null;
  };

  const translate = (raw: string): string | null => {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('/')) return null;

    let replacement = lookupExact(trimmed);
    if (replacement === null && trimmed.endsWith('.')) {
      const stem = trimmed.slice(0, -1);
      const withoutDot = lookupExact(stem);
      if (withoutDot !== null) {
        replacement = withoutDot.endsWith('。') ? withoutDot : `${withoutDot}。`;
      }
    }
    if (replacement !== null) {
      if (RE_HAS_CJK.test(replacement) && RE_PURE_ALPHA.test(raw)) {
        return replacement;
      }
      return replaceTrimmed(raw, trimmed, replacement);
    }

    if (!RE_HAS_ALPHA.test(trimmed)) return null;
    return translateDynamic(raw, trimmed);
  };

  return { lookupExact, translate };
}
