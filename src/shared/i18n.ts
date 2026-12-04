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
const RE_MODEL_NAMED_LIMIT_SUFFIX = /\s+(Weekly|Daily|Monthly)\s+limit$/i;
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
const RE_PLUS_MORE_SHOW_ALL = /^\+(\d+)\s+more\s*\(Show all\)$/i;
const RE_PLUS_MORE = /^\+(\d+)\s+more$/i;
const RE_PAREN_STEPS = /^\((\d+)\s+steps?\)$/i;
const RE_PAREN_ATTEMPT = /^\(attempt\s+(\d+)\/(\d+)\)$/i;
const RE_EXPIRES_DAYS_LEFT = /^·\s*Expires\s+(\S(?:.*\S)?)\s*\((\d+)d\s+left\)$/i;
const RE_DOT_PLUS_MORE = /^·\s*\+(\d+)\s+more$/i;
const RE_DOT_VERIFIED_BY = /^·\s*verified by\s+(.+)$/i;
const RE_HELP_AND_SIDE_Q = /^(\d+)\s+Help\s*·\s*(\d+)\s+Side\s+Questions?$/i;
const RE_COUNT_HELP = /^(\d+)\s+Help$/i;
const RE_COUNT_SIDE_Q = /^(\d+)\s+Side\s+Questions?$/i;
const RE_ROWS_OF = /^(\d+)\s*\/\s*(\d+)\s+rows?$/i;
const RE_AGENTS_BG_QUIETLY =
  /^(\d+)\s+agents?\s+working quietly in the background\.\s*Anything that needs your input will show up here\.?$/i;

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

const RE_WORKED_FOR_UPDATES = /^Worked for\s+([<0-9smhd]+(?:\s+[<0-9smhd]+)*)\s*·\s*(\d+)\s+updates?$/i;
const RE_WORKED_FOR = /^Worked for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
const RE_WELCOME_TO = /^Welcome to\s+(.+?)!$/i;
const RE_WAITING_CMD_COMPLETION = /^Waiting for command completion\s*\(up to\s+(\d+)\s+seconds?\)$/i;
const RE_THOUGHT_FOR = /^Thought for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
const RE_THINKING_FOR = /^Thinking for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
const RE_THINKING_PAREN_DUR = /^Thinking\s*\(([0-9smhd]+(?:\s+\d+[smhd])*)\)(?:\.\.\.|…)$/i;
const RE_THE_FOLDER_NOT_EXIST =
  /^The folder\s+[“"](.+?)[”"]\s+does not exist\.\s*Would you like to create it\?$/i;
const RE_THE_PREVIEW_NO_PORT = /^The preview did not respond on port\s+(\d+)\.?$/i;
const RE_THIS_WINDOW_ON =
  /^This window's agents, files, and terminals are on\s+(.+?)\.?$/i;
const RE_THREAD_COLON = /^Thread:\s*(.+)$/i;
const RE_TYPED_IN_BROWSER = /^Typed\s+'(.+?)'\s+in Browser$/i;
const RE_TYPING_IN_BROWSER = /^Typing\s+'(.+?)'\s+in Browser$/i;
const RE_TRUST_FOLDERS_IN = /^Trust folders in\s+(.+?)\?$/i;
const RE_TURN_OF = /^Turn\s+(\d+)\s+of\s+(\d+)$/i;
const RE_TURN_NUM = /^Turn\s+(\d+)$/i;
const RE_RUNNING_FOR = /^Running\s+for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i;
const RE_RESET_OVERRIDES = /^Reset\s+(\d+)\s+overrides?$/i;
const RE_RETRY_TRANSCRIPTION = /^Retrying transcription\s*\(attempt\s+(\d+)\)(?:\.\.\.|…)?$/i;
const RE_RUN_NOW = /^Run\s+(.+?)\s+now$/i;
const RE_READING_TARGET = /^Reading\s+(.+)$/;
const RE_REMOVE_CONV_FROM = /^Remove this conversation from its\s+(project|workspace|group)\?$/i;
const RE_REMOVE_GENERIC = /^Remove\s+(.+)$/;
const RE_RESTART_GENERIC = /^Restart\s+(.+)$/;
const RE_RESUME_GENERIC = /^Resume\s+(.+)$/;

const RE_DELETE_ENTITY = /^Delete\s+(project|workspace|group|conversation)$/i;
const RE_DELETED_QUOTED = /^Deleted\s+"(.+)"\.?$/i;
const RE_DELETE_GENERIC = /^Delete\s+(.+)$/;
const RE_DETACHED_AT = /^Detached at\s+(.+)$/i;
const RE_DETAILS_FOR = /^Details for\s+(.+)$/i;
const RE_DISCONNECT_GENERIC = /^Disconnect\s+(.+)$/;
const RE_DOWNLOADS_PCT = /^Downloads,\s*(\d+)%\s+complete$/i;
const RE_RESTARTED_QUOTED = /^Restarted\s+"(.+)"\.?$/i;
const RE_ENABLED_QUOTED = /^Enabled\s+"(.+)"\.?$/i;
const RE_EDITING_TARGET = /^Editing\s+(.+)$/;
const RE_ENABLE_GENERIC = /^Enable\s+(.+)$/;
const RE_ENVIRONMENT_COLON = /^Environment:\s*(.+)$/i;
const RE_FAILED_UPDATE = /^Failed to update\s+"(.+)"$/i;
const RE_FAILED_DELETE = /^Failed to delete\s+"(.+)"$/i;
const RE_FAILED_SAVE_QUOTED = /^Failed to save\s+"(.+)"$/i;
const RE_FAILED_START_QUOTED = /^Failed to start\s+"(.+)"\.?$/i;
const RE_FAILED_UPLOAD = /^Failed to upload\s+(.+?)\.?$/i;
const RE_FAILED_COLON = /^Failed:\s*(.+)$/i;
const RE_FORKED_FROM = /^Forked from\s+(.+)$/i;
const RE_FAILED_SAVE_PROJECT = /^Failed to save project:\s*(.+)$/i;
const RE_FAILED_SAVE_SETTINGS = /^Failed to save (?:(project|cloud permission)\s+)?settings:\s*(.+)$/i;
const RE_FOLD_LINES = /^Fold lines\s+(\d+)\s*-\s*(\d+)$/i;
const RE_HELP_US_IMPROVE = /^Help us improve\s+(.+?)\.?$/i;
const RE_INSTALL_GENERIC = /^Install\s+(.+)$/;
const RE_MORE_ACTIONS_FOR = /^More actions for\s+(.+)$/i;
const RE_MORE_OPTIONS_FOR = /^More options for\s+(.+)$/i;
const RE_MOVE_TO_GROUP = /^Move to Group:\s*(.+)$/i;
const RE_MOVE_CONV_TO = /^Move this conversation to\s+"(.+?)"\?$/i;
const RE_MANAGE_APP_SETTINGS = /^Manage\s+(\S(?:.*\S)?)\s+app settings\.?$/i;
const RE_MAX_ATTACHMENTS = /^Maximum\s+(\d+)\s+attachments?\s+reached$/i;
const RE_MARKED_CONVS_READ = /^Marked\s+(\d+)\s+conversations?\s+as\s+read$/i;
const RE_REMOVE_FROM_RECENT = /^Remove\s+(\S(?:.*\S)?)\s+from\s+Recent$/i;
const RE_REVOKE_ALL = /^Revoke\s+all:\s*(.+)$/i;
const RE_OPEN_SUBAGENT = /^Open Subagent:\s*(.+)$/i;
const RE_OPEN_SKILL = /^Open\s+(\S(?:.*\S)?)\s+skill$/i;
const RE_OPEN_IN_GENERIC = /^Open in\s+(.+)$/;
const RE_OPEN_GENERIC = /^Open\s+(.+)$/;
const RE_PAUSE_GENERIC = /^Pause\s+(.+)$/;
const RE_PERMISSION_COLON = /^Permission:\s*(.+)$/i;
const RE_PLAN_STEPS_DONE = /^Plan,\s*(\d+)\s+of\s+(\d+)\s+steps?\s+done$/i;
const RE_PLAYBACK_SPEED = /^Playback speed\s+([\d.]+)x$/i;
const RE_PREVIEW_UNAVAIL = /^Preview unavailable\s*[—–-]\s*(.+)$/i;
const RE_PROCESS_EXITED_CODE = /^Process exited with code\s+(-?\d+)(\.)?$/i;
const RE_PROJECT_COLON = /^Project:\s*(.+)$/i;
const RE_PUBLISH_ORIGIN = /^Publish\s+(\S(?:.*\S)?)\s+to origin$/i;
const RE_PUBLISHED_ORIGIN = /^Published\s+(\S(?:.*\S)?)\s+to origin\.?$/i;
const RE_PUSH_COMMITS = /^Push\s+(\d+)\s+commits?\s+to\s+(.+)$/i;
const RE_PUSHED_COMMITS = /^Pushed\s+(\d+)\s+commits?\s+to\s+(.+?)\.?$/i;
const RE_PUSHED_TO = /^Pushed to\s+(.+?)\.?$/i;
const RE_ARTIFACT_IMAGE = /^Artifact\s+image\s+(\d+)$/i;
const RE_ALWAYS_ALLOW_STILL_ASKS =
  /^Always allow\s+(\S(?:.*\S)?)\s*\(still asks before deleting or sending\)$/i;
const RE_ADD_COUNT = /^Add\s*\((\d+)\)$/i;
const RE_AGENT_PERM_SELECTOR = /^Agent permissions preset selector,\s*current:\s*(.+)$/i;
const RE_ALL_CHANGES_SINCE = /^All changes since\s+(.+)$/i;
const RE_ALLOW_CONFIRM = /^Allow\s+(.+?)\?$/i;
const RE_AMENDED_COMMIT_ON = /^Amended commit on\s+(.+?)\.?$/i;
const RE_BLOCKED_COLON = /^Blocked:\s*(.+)$/i;
const RE_BRANCH_CURRENT = /^Branch,\s*current:\s*(.+)$/i;
const RE_CANNOT_ADD_FOLDER = /^Cannot add folder:\s*"(.+?)"\s+is not a valid folder location\.?$/i;
const RE_CHECKED_OUT_IN = /^Checked out in\s+(.+)$/i;
const RE_CHOOSE_VOICE = /^Choose\s+(.+?)'s Voice$/i;
const RE_CHUNK_NUM = /^Chunk\s+(\d+)$/i;
const RE_CLONE_FROM = /^Clone from\s+(.+)$/i;
const RE_CLOSE_GENERIC = /^Close\s+(.+)$/;
const RE_COMMITTED_TO = /^Committed to\s+(.+?)\.?$/i;
const RE_COMPARE_RESPONSES =
  /^Compare responses from\s+(\d+)\s+models side-by-side to find the best result\.?$/i;
const RE_CONFIGURE_GENERIC = /^Configure\s+(.+)$/;
const RE_CONNECT_GENERIC = /^Connect\s+(.+)$/;
const RE_CONNECTING_TO = /^Connecting to\s+(.+?)(?:\.\.\.|…)$/i;
const RE_VERSION = /^Version\s+([\d.]+(?:\s*·\s*\S+)?)$/i;
const RE_VERIFIED_BY = /^Verified by\s+(.+)$/i;
const RE_VIEW_HELP_AND_SIDE_Q =
  /^View\s+(\d+)\s+help(?:\s+items?)?\s+and\s+(\d+)\s+side\s+questions?$/i;
const RE_VIEW_HELP_COUNT = /^View\s+(\d+)\s+help(?:\s+items?)?$/i;
const RE_VIEW_SIDE_Q_COUNT = /^View\s+(\d+)\s+side\s+questions?$/i;
const RE_UNFOLD_LINES = /^Unfold lines\s+(\d+)\s*-\s*(\d+)$/i;
const RE_UPLOAD_ALL_LOCAL = /^Upload all local\s*\((\d+)\)$/i;
const RE_UPLOADING_TARGET = /^Uploading\s+(.+)$/;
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
const RE_NO_COOKIES_IN_CHROME = /^No cookies found for\s+(\S(?:.*\S)?)\s+in Chrome\.?$/i;
const RE_NO_MATCH_ENTITY = /^No\s+(sites|settings|connectors)\s+match\s+[“"](.+?)[”"]\.?$/i;
const RE_NO_MATCH_LANGS = /^No matching languages for\s+[“"](.+?)[”"]\.?$/i;
const RE_NO_FOUND_FOR = /^No\s+(plugins|MCP servers)\s+found for\s+[“"](.+?)[”"]\.?$/i;
const RE_NO_SERVER_PORT =
  /^No server is listening on port\s+(\d+)\s+inside the\s+(\S(?:.*\S)?)\s+workspace\.\s*Start it, or ask the agent to, then retry\.?$/i;
const RE_NOTHING_ON_PORT = /^Nothing is running on port\s+(\d+)\.?$/i;
const RE_LINE_RANGE = /^Line\s+(\d+)\s*→\s*(\d+)$/i;
const RE_LINE_SINGLE = /^Line\s+(\d+)$/i;
const RE_LISTING_TARGET = /^Listing\s+(.+)$/;
const RE_LIVE_PREVIEW_UNAVAIL = /^Live preview unavailable\s*·\s*(.+)$/i;
const RE_LOAD_OLDER_SHOWING = /^Load older messages,\s*showing\s+(\d+)\s+of\s+(\d+)$/i;
const RE_LOADING_TARGET = /^Loading\s+(.+?)(?:\.\.\.|…)$/;
const RE_LOCATION_COLON = /^Location:\s*(.+)$/i;
const RE_LOW_CONTRAST_RATIO =
  /^Low contrast ratio\s*\(([\d.]+):1\)\.\s*Text may be hard to read\.?$/i;
const RE_QUESTION_OF = /^Question\s+(\d+)\s+of\s+(\d+)$/i;
const RE_SAVE_RULE_ALLOW = /^Save rule to always allow\s+(.+?)\?$/i;
const RE_SEARCHING_TARGET = /^Searching\s+(.+)$/;
const RE_SELECT_PROJECT_CUR = /^Select project,\s*current:\s*(.+)$/i;
const RE_SET_UP_GENERIC = /^Set up\s+(.+)$/;
const RE_SIGN_IN_TO = /^Sign in to\s+(.+)$/;
const RE_SORT_FILTER_ACTIVE = /^Sort and filter conversations\s*\((\d+)\s+active\)$/i;
const RE_SOURCE_NUM = /^Source\s+(\d+)$/i;
const RE_STOP_CONFIRM = /^Stop\s+(.+?)\?$/i;
const RE_YOUR_PLAN = /^Your Plan:\s*([^\r\n]{1,80})$/i;
const RE_YOU_HAVE_CONVS_CANCEL =
  /^You have\s+(\d+)\s+conversations in progress\.\s*Updating will cancel them and you'll need to manually restart them\.?$/i;
const RE_YOU_HAVE_CONVS_INTERRUPT =
  /^You have\s+(\d+)\s+conversations in progress\.\s*Updating will interrupt them, and they will automatically resume once the update completes\.?$/i;
const RE_YOURE_SIGNING_IN_ON =
  /^You're signing in on\s+(.+?)\.\s*Your sign-in stays on that machine\.?$/i;
const RE_ZOOM_RESET_FIT = /^Zoom\s+(\d+)%,\s*reset to fit$/i;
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

function isSafeActionTarget(target: string): boolean {
  const t = target.trim();
  return t.length > 0 && t.length <= 64 && !/[\r\n.!?;]/.test(t);
}

function isSafeStatusTarget(target: string): boolean {
  const t = target.trim();
  return t.length > 0 && t.length <= 80 && !/[\r\n;!?]/.test(t) && !/\.$/.test(t);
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

const MAX_DYNAMIC_TRANSLATE_LEN = 360;

/**
 * Creates a prototype-free dictionary + dynamic template translator.
 */
export function createTextTranslator(
  baseDict: Readonly<I18nDict>,
  overrides?: I18nDict
): TextTranslator {
  const exactDict: Record<string, string> = Object.create(null);
  const lowerDict: Record<string, string> = Object.create(null);
  let maxExactKeyLen = 0;
  let hasNonAlphaExactKey = false;

  const ingest = (source: Readonly<I18nDict> | undefined) => {
    if (!source) return;
    for (const [k, v] of Object.entries(source)) {
      if (!k || k.startsWith('_') || k.startsWith('/')) continue;
      if (typeof v !== 'string' || !v) continue;
      exactDict[k] = v;
      if (k.length > maxExactKeyLen) maxExactKeyLen = k.length;
      if (!hasNonAlphaExactKey && !RE_HAS_ALPHA.test(k)) hasNonAlphaExactKey = true;
      if (/\s/.test(k)) {
        lowerDict[k.toLowerCase()] = v;
      }
    }
  };

  ingest(baseDict);
  ingest(normalizeOverrideDict(overrides));
  const maxLookupLen = Math.max(MAX_DYNAMIC_TRANSLATE_LEN, maxExactKeyLen + 2);

  const lookupExact = (trimmed: string): string | null => {
    if (!trimmed || trimmed.length > maxExactKeyLen + 2 || trimmed.startsWith('/')) return null;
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
    if (trimmed.length > MAX_DYNAMIC_TRANSLATE_LEN) return null;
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
      const mHelpSide = trimmed.match(RE_HELP_AND_SIDE_Q);
      if (mHelpSide) {
        return replaceTrimmed(raw, trimmed, `${mHelpSide[1]} 条帮助 · ${mHelpSide[2]} 条旁路提问`);
      }
      const mHelp = trimmed.match(RE_COUNT_HELP);
      if (mHelp) return replaceTrimmed(raw, trimmed, `${mHelp[1]} 条帮助`);
      const mSideQ = trimmed.match(RE_COUNT_SIDE_Q);
      if (mSideQ) return replaceTrimmed(raw, trimmed, `${mSideQ[1]} 条旁路提问`);
      const mRows = trimmed.match(RE_ROWS_OF);
      if (mRows) return replaceTrimmed(raw, trimmed, `${mRows[1]} / ${mRows[2]} 行`);
      const mAgentsBg = trimmed.match(RE_AGENTS_BG_QUIETLY);
      if (mAgentsBg) {
        return replaceTrimmed(
          raw,
          trimmed,
          `${mAgentsBg[1]} 个 Agent 正在后台静默工作。需要您介入的事项会显示在这里。`
        );
      }
      return null;
    }

    if (c0 === 43) {
      // '+'
      const mPlusAll = trimmed.match(RE_PLUS_MORE_SHOW_ALL);
      if (mPlusAll) return replaceTrimmed(raw, trimmed, `另外 ${mPlusAll[1]} 项（显示全部）`);
      const mPlus = trimmed.match(RE_PLUS_MORE);
      if (mPlus) return replaceTrimmed(raw, trimmed, `另外 ${mPlus[1]} 项`);
      return null;
    }

    if (c0 === 40) {
      // '('
      const mPSteps = trimmed.match(RE_PAREN_STEPS);
      if (mPSteps) return replaceTrimmed(raw, trimmed, `（${mPSteps[1]} 步）`);
      const mPAtt = trimmed.match(RE_PAREN_ATTEMPT);
      if (mPAtt) return replaceTrimmed(raw, trimmed, `（第 ${mPAtt[1]}/${mPAtt[2]} 次尝试）`);
      return null;
    }

    if (c0 === 183) {
      // '·'
      const mExp = trimmed.match(RE_EXPIRES_DAYS_LEFT);
      if (mExp) return replaceTrimmed(raw, trimmed, `· ${mExp[1].trim()} 过期（剩余 ${mExp[2]} 天）`);
      const mDotMore = trimmed.match(RE_DOT_PLUS_MORE);
      if (mDotMore) return replaceTrimmed(raw, trimmed, `· 另外 ${mDotMore[1]} 项`);
      const mDotVer = trimmed.match(RE_DOT_VERIFIED_BY);
      if (mDotVer) return replaceTrimmed(raw, trimmed, `· 已由 ${mDotVer[1].trim()} 验证`);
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
      const mSaveRule = trimmed.match(RE_SAVE_RULE_ALLOW);
      if (mSaveRule) return replaceTrimmed(raw, trimmed, `保存规则以始终允许 ${mSaveRule[1].trim()}？`);
      const mStarted = trimmed.match(RE_STARTED_QUOTED);
      if (mStarted) return replaceTrimmed(raw, trimmed, `已启动“${mStarted[1]}”。`);
      const mGoogle = trimmed.match(RE_SEARCH_GOOGLE);
      if (mGoogle) return replaceTrimmed(raw, trimmed, `使用 Google 搜索“${mGoogle[1]}”`);
      const mSearching = trimmed.match(RE_SEARCHING_TARGET);
      if (mSearching && isSafeStatusTarget(mSearching[1])) {
        return replaceTrimmed(raw, trimmed, `正在搜索 ${mSearching[1].trim()}`);
      }
      const mSelProj = trimmed.match(RE_SELECT_PROJECT_CUR);
      if (mSelProj) return replaceTrimmed(raw, trimmed, `选择项目，当前：${mSelProj[1].trim()}`);
      const mSortAct = trimmed.match(RE_SORT_FILTER_ACTIVE);
      if (mSortAct) return replaceTrimmed(raw, trimmed, `排序与筛选对话（已启用 ${mSortAct[1]} 项）`);
      const mSource = trimmed.match(RE_SOURCE_NUM);
      if (mSource) return replaceTrimmed(raw, trimmed, `来源 ${mSource[1]}`);
      const mStopCfm = trimmed.match(RE_STOP_CONFIRM);
      if (mStopCfm && isSafeActionTarget(mStopCfm[1])) {
        return replaceTrimmed(raw, trimmed, `停止 ${mStopCfm[1].trim()}？`);
      }
      const mSignIn = trimmed.match(RE_SIGN_IN_TO);
      if (mSignIn && isSafeActionTarget(mSignIn[1])) {
        return replaceTrimmed(raw, trimmed, `登录到 ${mSignIn[1].trim()}`);
      }
      const mSetUp = trimmed.match(RE_SET_UP_GENERIC);
      if (mSetUp && isSafeActionTarget(mSetUp[1])) {
        return replaceTrimmed(raw, trimmed, `配置 ${mSetUp[1].trim()}`);
      }
      const mSysDef = trimmed.match(RE_SYSTEM_DEFAULT_APP);
      if (mSysDef) return replaceTrimmed(raw, trimmed, `系统默认（${mSysDef[1].trim()}）`);
    } else if (firstUpper === 'T') {
      const mThought = trimmed.match(RE_THOUGHT_FOR);
      if (mThought) return replaceTrimmed(raw, trimmed, `已思考 ${formatCompactDurationZh(mThought[1])}`);
      const mThinking = trimmed.match(RE_THINKING_FOR);
      if (mThinking) {
        return replaceTrimmed(raw, trimmed, `正在思考 ${formatCompactDurationZh(mThinking[1])}`);
      }
      const mThinkParen = trimmed.match(RE_THINKING_PAREN_DUR);
      if (mThinkParen) {
        return replaceTrimmed(raw, trimmed, `正在思考（${formatCompactDurationZh(mThinkParen[1])}）…`);
      }
      const mFolderMiss = trimmed.match(RE_THE_FOLDER_NOT_EXIST);
      if (mFolderMiss) {
        return replaceTrimmed(raw, trimmed, `文件夹“${mFolderMiss[1]}”不存在，是否创建？`);
      }
      const mPrevPort = trimmed.match(RE_THE_PREVIEW_NO_PORT);
      if (mPrevPort) return replaceTrimmed(raw, trimmed, `端口 ${mPrevPort[1]} 上的预览未响应。`);
      const mWinOn = trimmed.match(RE_THIS_WINDOW_ON);
      if (mWinOn) {
        return replaceTrimmed(raw, trimmed, `当前窗口的 Agent、文件与终端均运行于 ${mWinOn[1].trim()}。`);
      }
      const mThread = trimmed.match(RE_THREAD_COLON);
      if (mThread) return replaceTrimmed(raw, trimmed, `话题：${mThread[1].trim()}`);
      const mTyped = trimmed.match(RE_TYPED_IN_BROWSER);
      if (mTyped) return replaceTrimmed(raw, trimmed, `已在浏览器中输入“${mTyped[1]}”`);
      const mTyping = trimmed.match(RE_TYPING_IN_BROWSER);
      if (mTyping) return replaceTrimmed(raw, trimmed, `正在浏览器中输入“${mTyping[1]}”`);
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
        const mMoveConv = trimmed.match(RE_MOVE_CONV_TO);
        if (mMoveConv) return replaceTrimmed(raw, trimmed, `将此对话移至“${mMoveConv[1]}”？`);
        const mManage = trimmed.match(RE_MANAGE_APP_SETTINGS);
        if (mManage) return replaceTrimmed(raw, trimmed, `管理 ${mManage[1].trim()} 应用设置。`);
        const mMaxAtt = trimmed.match(RE_MAX_ATTACHMENTS);
        if (mMaxAtt) return replaceTrimmed(raw, trimmed, `已达到最多 ${mMaxAtt[1]} 个附件上限`);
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
        if (mWU) {
          return replaceTrimmed(
            raw,
            trimmed,
            `已执行 ${formatCompactDurationZh(mWU[1])} · ${mWU[2]} 条进展`
          );
        }
        const mW = trimmed.match(RE_WORKED_FOR);
        if (mW) return replaceTrimmed(raw, trimmed, `已执行 ${formatCompactDurationZh(mW[1])}`);
        const mWel = trimmed.match(RE_WELCOME_TO);
        if (mWel) return replaceTrimmed(raw, trimmed, `欢迎使用 ${mWel[1].trim()}！`);
        const mWaitCmd = trimmed.match(RE_WAITING_CMD_COMPLETION);
        if (mWaitCmd) return replaceTrimmed(raw, trimmed, `正在等待命令完成（最多 ${mWaitCmd[1]} 秒）`);
      }
    } else if (firstUpper === 'R') {
      const mRun = trimmed.match(RE_RUNNING_FOR);
      if (mRun) return replaceTrimmed(raw, trimmed, `已运行 ${formatCompactDurationZh(mRun[1])}`);
      const mResets = trimmed.match(RE_RESETS_IN);
      if (mResets) return replaceTrimmed(raw, trimmed, `${formatCompactDurationZh(mResets[1])}后重置`);
      const mResetOvr = trimmed.match(RE_RESET_OVERRIDES);
      if (mResetOvr) return replaceTrimmed(raw, trimmed, `重置 ${mResetOvr[1]} 项覆盖`);
      const mRetryTr = trimmed.match(RE_RETRY_TRANSCRIPTION);
      if (mRetryTr) return replaceTrimmed(raw, trimmed, `正在重试转写（第 ${mRetryTr[1]} 次尝试）…`);
      const mRest = trimmed.match(RE_RESTARTED_QUOTED);
      if (mRest) return replaceTrimmed(raw, trimmed, `已重启“${mRest[1]}”。`);
      const mRem = trimmed.match(RE_REMOVE_FROM_RECENT);
      if (mRem) return replaceTrimmed(raw, trimmed, `从最近记录移除 ${mRem[1].trim()}`);
      const mRemConv = trimmed.match(RE_REMOVE_CONV_FROM);
      if (mRemConv) {
        const entityMap: Record<string, string> = { project: '项目', workspace: '工作区', group: '分组' };
        return replaceTrimmed(
          raw,
          trimmed,
          `将此对话从此${entityMap[mRemConv[1].toLowerCase()] || mRemConv[1]}中移除？`
        );
      }
      const mRevoke = trimmed.match(RE_REVOKE_ALL);
      if (mRevoke) return replaceTrimmed(raw, trimmed, `全部撤销：${mRevoke[1].trim()}`);
      const mRunNow = trimmed.match(RE_RUN_NOW);
      if (mRunNow && isSafeActionTarget(mRunNow[1])) {
        return replaceTrimmed(raw, trimmed, `立即运行 ${mRunNow[1].trim()}`);
      }
      const mReading = trimmed.match(RE_READING_TARGET);
      if (mReading && isSafeStatusTarget(mReading[1])) {
        return replaceTrimmed(raw, trimmed, `正在读取 ${mReading[1].trim()}`);
      }
      if (RE_EPHEMERAL_SUMMARY.test(trimmed)) {
        return replaceTrimmed(
          raw,
          trimmed,
          trimmed.split(/,\s*/).map(translateEphemeralClause).join('、')
        );
      }
      const mRemGen = trimmed.match(RE_REMOVE_GENERIC);
      if (mRemGen && isSafeActionTarget(mRemGen[1])) {
        return replaceTrimmed(raw, trimmed, `移除 ${mRemGen[1].trim()}`);
      }
      const mRestGen = trimmed.match(RE_RESTART_GENERIC);
      if (mRestGen && isSafeActionTarget(mRestGen[1])) {
        return replaceTrimmed(raw, trimmed, `重启 ${mRestGen[1].trim()}`);
      }
      const mResumeGen = trimmed.match(RE_RESUME_GENERIC);
      if (mResumeGen && isSafeActionTarget(mResumeGen[1])) {
        return replaceTrimmed(raw, trimmed, `继续 ${mResumeGen[1].trim()}`);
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
      const mDet = trimmed.match(RE_DETACHED_AT);
      if (mDet) return replaceTrimmed(raw, trimmed, `游离头指针于 ${mDet[1].trim()}`);
      const mDetFor = trimmed.match(RE_DETAILS_FOR);
      if (mDetFor && isSafeActionTarget(mDetFor[1])) {
        return replaceTrimmed(raw, trimmed, `${mDetFor[1].trim()} 详情`);
      }
      const mDlPct = trimmed.match(RE_DOWNLOADS_PCT);
      if (mDlPct) return replaceTrimmed(raw, trimmed, `正在下载，已完成 ${mDlPct[1]}%`);
      const mNamedD = trimmed.match(RE_NAMED_LIMIT_RESETS);
      if (mNamedD) {
        const p = NAMED_PERIOD_MAP[mNamedD[1].toLowerCase()] || mNamedD[1];
        return replaceTrimmed(raw, trimmed, `${p}限额，${formatCompactDurationZh(mNamedD[2])}后重置`);
      }
      const mDisc = trimmed.match(RE_DISCONNECT_GENERIC);
      if (mDisc && isSafeActionTarget(mDisc[1])) {
        return replaceTrimmed(raw, trimmed, `断开 ${mDisc[1].trim()}`);
      }
      const mDelGen = trimmed.match(RE_DELETE_GENERIC);
      if (mDelGen && isSafeActionTarget(mDelGen[1])) {
        return replaceTrimmed(raw, trimmed, `删除 ${mDelGen[1].trim()}`);
      }
    } else if (firstUpper === 'F') {
      const mFold = trimmed.match(RE_FOLD_LINES);
      if (mFold) return replaceTrimmed(raw, trimmed, `折叠第 ${mFold[1]}-${mFold[2]} 行`);
      const mUpd = trimmed.match(RE_FAILED_UPDATE);
      if (mUpd) return replaceTrimmed(raw, trimmed, `更新“${mUpd[1]}”失败`);
      const mDel = trimmed.match(RE_FAILED_DELETE);
      if (mDel) return replaceTrimmed(raw, trimmed, `删除“${mDel[1]}”失败`);
      const mSaveQ = trimmed.match(RE_FAILED_SAVE_QUOTED);
      if (mSaveQ) return replaceTrimmed(raw, trimmed, `保存“${mSaveQ[1]}”失败`);
      const mStartQ = trimmed.match(RE_FAILED_START_QUOTED);
      if (mStartQ) return replaceTrimmed(raw, trimmed, `启动“${mStartQ[1]}”失败。`);
      const mUpload = trimmed.match(RE_FAILED_UPLOAD);
      if (mUpload) return replaceTrimmed(raw, trimmed, `上传 ${mUpload[1].trim()} 失败。`);
      const mSave = trimmed.match(RE_FAILED_SAVE_PROJECT);
      if (mSave) return replaceTrimmed(raw, trimmed, `保存项目失败：${mSave[1].trim()}`);
      const mSaveSet = trimmed.match(RE_FAILED_SAVE_SETTINGS);
      if (mSaveSet) {
        const scope = mSaveSet[1]?.toLowerCase();
        const scopeZh = scope === 'project' ? '项目' : scope === 'cloud permission' ? '云端权限' : '';
        return replaceTrimmed(raw, trimmed, `保存${scopeZh}设置失败：${mSaveSet[2].trim()}`);
      }
      const mFailCol = trimmed.match(RE_FAILED_COLON);
      if (mFailCol) return replaceTrimmed(raw, trimmed, `失败：${mFailCol[1].trim()}`);
      const mForked = trimmed.match(RE_FORKED_FROM);
      if (mForked) return replaceTrimmed(raw, trimmed, `分叉自 ${mForked[1].trim()}`);
    } else if (firstUpper === 'O') {
      const mSub = trimmed.match(RE_OPEN_SUBAGENT);
      if (mSub) return replaceTrimmed(raw, trimmed, `打开子 Agent：${mSub[1].trim()}`);
      const mSkill = trimmed.match(RE_OPEN_SKILL);
      if (mSkill) return replaceTrimmed(raw, trimmed, `打开 ${mSkill[1].trim()} 技能`);
      const mOpenIn = trimmed.match(RE_OPEN_IN_GENERIC);
      if (mOpenIn && isSafeActionTarget(mOpenIn[1])) {
        return replaceTrimmed(raw, trimmed, `在 ${mOpenIn[1].trim()} 中打开`);
      }
      const mOpenGen = trimmed.match(RE_OPEN_GENERIC);
      if (mOpenGen && isSafeActionTarget(mOpenGen[1])) {
        return replaceTrimmed(raw, trimmed, `打开 ${mOpenGen[1].trim()}`);
      }
    } else if (firstUpper === 'P') {
      const mProcExit = trimmed.match(RE_PROCESS_EXITED_CODE);
      if (mProcExit) {
        return replaceTrimmed(raw, trimmed, `进程已退出，退出码 ${mProcExit[1]}${mProcExit[2] ? '。' : ''}`);
      }
      const mProjCol = trimmed.match(RE_PROJECT_COLON);
      if (mProjCol) return replaceTrimmed(raw, trimmed, `项目：${mProjCol[1].trim()}`);
      const mPermCol = trimmed.match(RE_PERMISSION_COLON);
      if (mPermCol) return replaceTrimmed(raw, trimmed, `权限：${mPermCol[1].trim()}`);
      const mPlanSteps = trimmed.match(RE_PLAN_STEPS_DONE);
      if (mPlanSteps) {
        return replaceTrimmed(raw, trimmed, `计划，已完成 ${mPlanSteps[1]}/${mPlanSteps[2]} 步`);
      }
      const mPlaySpd = trimmed.match(RE_PLAYBACK_SPEED);
      if (mPlaySpd) return replaceTrimmed(raw, trimmed, `播放速度 ${mPlaySpd[1]}x`);
      const mPrevUn = trimmed.match(RE_PREVIEW_UNAVAIL);
      if (mPrevUn) return replaceTrimmed(raw, trimmed, `无法预览 — ${mPrevUn[1].trim()}`);
      const mPub = trimmed.match(RE_PUBLISH_ORIGIN);
      if (mPub) return replaceTrimmed(raw, trimmed, `发布 ${mPub[1].trim()} 到远端`);
      const mPubed = trimmed.match(RE_PUBLISHED_ORIGIN);
      if (mPubed) return replaceTrimmed(raw, trimmed, `已发布 ${mPubed[1].trim()} 到远端。`);
      const mPush = trimmed.match(RE_PUSH_COMMITS);
      if (mPush) return replaceTrimmed(raw, trimmed, `推送 ${mPush[1]} 个提交到 ${mPush[2].trim()}`);
      const mPushedC = trimmed.match(RE_PUSHED_COMMITS);
      if (mPushedC) return replaceTrimmed(raw, trimmed, `已推送 ${mPushedC[1]} 个提交到 ${mPushedC[2].trim()}。`);
      const mPushedT = trimmed.match(RE_PUSHED_TO);
      if (mPushedT) return replaceTrimmed(raw, trimmed, `已推送到 ${mPushedT[1].trim()}。`);
      const mPause = trimmed.match(RE_PAUSE_GENERIC);
      if (mPause && isSafeActionTarget(mPause[1])) {
        return replaceTrimmed(raw, trimmed, `暂停 ${mPause[1].trim()}`);
      }
    } else if (firstUpper === 'V') {
      const mVer = trimmed.match(RE_VERSION);
      if (mVer) return replaceTrimmed(raw, trimmed, `版本 ${mVer[1].trim()}`);
      const mVerBy = trimmed.match(RE_VERIFIED_BY);
      if (mVerBy) return replaceTrimmed(raw, trimmed, `已由 ${mVerBy[1].trim()} 验证`);
      const mViewBoth = trimmed.match(RE_VIEW_HELP_AND_SIDE_Q);
      if (mViewBoth) {
        return replaceTrimmed(raw, trimmed, `查看 ${mViewBoth[1]} 条帮助和 ${mViewBoth[2]} 条旁路提问`);
      }
      const mViewHelp = trimmed.match(RE_VIEW_HELP_COUNT);
      if (mViewHelp) return replaceTrimmed(raw, trimmed, `查看 ${mViewHelp[1]} 条帮助`);
      const mViewSide = trimmed.match(RE_VIEW_SIDE_Q_COUNT);
      if (mViewSide) return replaceTrimmed(raw, trimmed, `查看 ${mViewSide[1]} 条旁路提问`);
    } else if (firstUpper === 'U') {
      const mUnfold = trimmed.match(RE_UNFOLD_LINES);
      if (mUnfold) return replaceTrimmed(raw, trimmed, `展开第 ${mUnfold[1]}-${mUnfold[2]} 行`);
      const mUploadAll = trimmed.match(RE_UPLOAD_ALL_LOCAL);
      if (mUploadAll) return replaceTrimmed(raw, trimmed, `上传全部本地文件 (${mUploadAll[1]})`);
      const mUploading = trimmed.match(RE_UPLOADING_TARGET);
      if (mUploading && isSafeStatusTarget(mUploading[1])) {
        return replaceTrimmed(raw, trimmed, `正在上传 ${mUploading[1].trim()}`);
      }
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
      const mEnvCol = trimmed.match(RE_ENVIRONMENT_COLON);
      if (mEnvCol) return replaceTrimmed(raw, trimmed, `运行环境：${mEnvCol[1].trim()}`);
      const mEdit = trimmed.match(RE_EDITING_TARGET);
      if (mEdit && isSafeStatusTarget(mEdit[1])) {
        return replaceTrimmed(raw, trimmed, `正在编辑 ${mEdit[1].trim()}`);
      }
      if (RE_EPHEMERAL_SUMMARY.test(trimmed)) {
        return replaceTrimmed(
          raw,
          trimmed,
          trimmed.split(/,\s*/).map(translateEphemeralClause).join('、')
        );
      }
      const mEnableGen = trimmed.match(RE_ENABLE_GENERIC);
      if (mEnableGen && isSafeActionTarget(mEnableGen[1])) {
        return replaceTrimmed(raw, trimmed, `启用 ${mEnableGen[1].trim()}`);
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
      const mConnecting = trimmed.match(RE_CONNECTING_TO);
      if (mConnecting) return replaceTrimmed(raw, trimmed, `正在连接到 ${mConnecting[1].trim()}…`);
      const mCantFolder = trimmed.match(RE_CANNOT_ADD_FOLDER);
      if (mCantFolder) {
        return replaceTrimmed(raw, trimmed, `无法添加文件夹：“${mCantFolder[1]}”不是有效的目录路径。`);
      }
      const mCheckedOut = trimmed.match(RE_CHECKED_OUT_IN);
      if (mCheckedOut) return replaceTrimmed(raw, trimmed, `已检出至 ${mCheckedOut[1].trim()}`);
      const mChooseVoice = trimmed.match(RE_CHOOSE_VOICE);
      if (mChooseVoice) return replaceTrimmed(raw, trimmed, `选择 ${mChooseVoice[1].trim()} 的语音`);
      const mChunk = trimmed.match(RE_CHUNK_NUM);
      if (mChunk) return replaceTrimmed(raw, trimmed, `分块 ${mChunk[1]}`);
      const mClone = trimmed.match(RE_CLONE_FROM);
      if (mClone) return replaceTrimmed(raw, trimmed, `从 ${mClone[1].trim()} 克隆`);
      const mCommitTo = trimmed.match(RE_COMMITTED_TO);
      if (mCommitTo) return replaceTrimmed(raw, trimmed, `已提交到 ${mCommitTo[1].trim()}。`);
      const mCompare = trimmed.match(RE_COMPARE_RESPONSES);
      if (mCompare) {
        return replaceTrimmed(raw, trimmed, `并排对比 ${mCompare[1]} 个模型的回复，择优选择最佳结果。`);
      }
      const mRestart = trimmed.match(RE_CHANGES_AFTER_RESTART);
      if (mRestart) return replaceTrimmed(raw, trimmed, `重启 ${mRestart[1].trim()} 后更改生效。`);
      const mCfg = trimmed.match(RE_COULDNT_LOAD_PLUGIN);
      if (mCfg) return replaceTrimmed(raw, trimmed, `无法加载插件配置：${mCfg[1].trim()}`);
      const mCopy = trimmed.match(RE_COPY_LINK_TO);
      if (mCopy) return replaceTrimmed(raw, trimmed, `复制 ${mCopy[1].trim()} 的链接`);
      const mCopied = trimmed.match(RE_COPIED_LINK_TO);
      if (mCopied) return replaceTrimmed(raw, trimmed, `已复制 ${mCopied[1].trim()} 的链接`);
      const mConf = trimmed.match(RE_CONFIGURE_GENERIC);
      if (mConf && isSafeActionTarget(mConf[1])) {
        return replaceTrimmed(raw, trimmed, `配置 ${mConf[1].trim()}`);
      }
      const mConnect = trimmed.match(RE_CONNECT_GENERIC);
      if (mConnect && isSafeActionTarget(mConnect[1])) {
        return replaceTrimmed(raw, trimmed, `连接 ${mConnect[1].trim()}`);
      }
      const mClose = trimmed.match(RE_CLOSE_GENERIC);
      if (mClose && isSafeActionTarget(mClose[1])) {
        return replaceTrimmed(raw, trimmed, `关闭 ${mClose[1].trim()}`);
      }
    } else if (firstUpper === 'B') {
      const mBlocked = trimmed.match(RE_BLOCKED_COLON);
      if (mBlocked) return replaceTrimmed(raw, trimmed, `已阻止：${mBlocked[1].trim()}`);
      const mBranch = trimmed.match(RE_BRANCH_CURRENT);
      if (mBranch) return replaceTrimmed(raw, trimmed, `分支，当前：${mBranch[1].trim()}`);
    } else if (firstUpper === 'H') {
      const mHelpImp = trimmed.match(RE_HELP_US_IMPROVE);
      if (mHelpImp) return replaceTrimmed(raw, trimmed, `帮助我们改进 ${mHelpImp[1].trim()}。`);
    } else if (firstUpper === 'I') {
      const mInst = trimmed.match(RE_INSTALL_GENERIC);
      if (mInst && isSafeActionTarget(mInst[1])) {
        return replaceTrimmed(raw, trimmed, `安装 ${mInst[1].trim()}`);
      }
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
      const mNoLangs = trimmed.match(RE_NO_MATCH_LANGS);
      if (mNoLangs) return replaceTrimmed(raw, trimmed, `没有匹配“${mNoLangs[1]}”的语言`);
      const mNoFound = trimmed.match(RE_NO_FOUND_FOR);
      if (mNoFound) {
        const entity = mNoFound[1].toLowerCase() === 'plugins' ? '插件' : 'MCP 服务器';
        return replaceTrimmed(raw, trimmed, `未找到匹配“${mNoFound[2]}”的${entity}。`);
      }
      const mNoSrv = trimmed.match(RE_NO_SERVER_PORT);
      if (mNoSrv) {
        return replaceTrimmed(
          raw,
          trimmed,
          `${mNoSrv[2].trim()} 工作区中端口 ${mNoSrv[1]} 上没有服务监听。请先启动服务或让 Agent 启动后重试。`
        );
      }
      const mNothingPort = trimmed.match(RE_NOTHING_ON_PORT);
      if (mNothingPort) return replaceTrimmed(raw, trimmed, `端口 ${mNothingPort[1]} 上没有运行任何服务`);
    } else if (firstUpper === 'L') {
      const mLineRng = trimmed.match(RE_LINE_RANGE);
      if (mLineRng) return replaceTrimmed(raw, trimmed, `第 ${mLineRng[1]} → ${mLineRng[2]} 行`);
      const mLineOne = trimmed.match(RE_LINE_SINGLE);
      if (mLineOne) return replaceTrimmed(raw, trimmed, `第 ${mLineOne[1]} 行`);
      const mListing = trimmed.match(RE_LISTING_TARGET);
      if (mListing && isSafeStatusTarget(mListing[1])) {
        return replaceTrimmed(raw, trimmed, `正在列出目录 ${mListing[1].trim()}`);
      }
      const mLivePrev = trimmed.match(RE_LIVE_PREVIEW_UNAVAIL);
      if (mLivePrev) return replaceTrimmed(raw, trimmed, `实时预览不可用 · ${mLivePrev[1].trim()}`);
      const mLoadOlder = trimmed.match(RE_LOAD_OLDER_SHOWING);
      if (mLoadOlder) {
        return replaceTrimmed(raw, trimmed, `加载更早消息，当前显示 ${mLoadOlder[1]}/${mLoadOlder[2]}`);
      }
      const mLoading = trimmed.match(RE_LOADING_TARGET);
      if (mLoading && isSafeActionTarget(mLoading[1])) {
        return replaceTrimmed(raw, trimmed, `正在加载 ${mLoading[1].trim()}...`);
      }
      const mLocCol = trimmed.match(RE_LOCATION_COLON);
      if (mLocCol) return replaceTrimmed(raw, trimmed, `位置：${mLocCol[1].trim()}`);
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
      const mConvsCancel = trimmed.match(RE_YOU_HAVE_CONVS_CANCEL);
      if (mConvsCancel) {
        return replaceTrimmed(
          raw,
          trimmed,
          `当前有 ${mConvsCancel[1]} 个进行中的对话。更新将取消这些对话，完成后需手动重启。`
        );
      }
      const mConvsInt = trimmed.match(RE_YOU_HAVE_CONVS_INTERRUPT);
      if (mConvsInt) {
        return replaceTrimmed(
          raw,
          trimmed,
          `当前有 ${mConvsInt[1]} 个进行中的对话。更新将短暂中断它们，并在更新完成后自动恢复。`
        );
      }
      const mSignInOn = trimmed.match(RE_YOURE_SIGNING_IN_ON);
      if (mSignInOn) {
        return replaceTrimmed(
          raw,
          trimmed,
          `您正在 ${mSignInOn[1].trim()} 上登录，登录状态仅保存在该设备上。`
        );
      }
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
    } else if (firstUpper === 'Z') {
      const mZoom = trimmed.match(RE_ZOOM_RESET_FIT);
      if (mZoom) return replaceTrimmed(raw, trimmed, `缩放 ${mZoom[1]}%，点击重置为适配视图`);
    } else if (firstUpper === 'A') {
      const mCred = trimmed.match(RE_AVAILABLE_CREDITS);
      if (mCred) return replaceTrimmed(raw, trimmed, `可用 AI 点数：${mCred[1].trim()}`);
      const mArtImg = trimmed.match(RE_ARTIFACT_IMAGE);
      if (mArtImg) return replaceTrimmed(raw, trimmed, `产物图片 ${mArtImg[1]}`);
      const mAllow = trimmed.match(RE_ALWAYS_ALLOW_STILL_ASKS);
      if (mAllow) {
        return replaceTrimmed(raw, trimmed, `始终允许 ${mAllow[1].trim()}（删除或发送前仍会询问）`);
      }
      const mAddCnt = trimmed.match(RE_ADD_COUNT);
      if (mAddCnt) return replaceTrimmed(raw, trimmed, `添加 (${mAddCnt[1]})`);
      const mPermSel = trimmed.match(RE_AGENT_PERM_SELECTOR);
      if (mPermSel) {
        const curVal = lookupExact(mPermSel[1].trim()) ?? mPermSel[1].trim();
        return replaceTrimmed(raw, trimmed, `Agent 权限预设选择器，当前：${curVal}`);
      }
      const mAllSince = trimmed.match(RE_ALL_CHANGES_SINCE);
      if (mAllSince) return replaceTrimmed(raw, trimmed, `自 ${mAllSince[1].trim()} 以来的所有变更`);
      const mAllowCfm = trimmed.match(RE_ALLOW_CONFIRM);
      if (mAllowCfm && isSafeActionTarget(mAllowCfm[1])) {
        return replaceTrimmed(raw, trimmed, `允许 ${mAllowCfm[1].trim()}？`);
      }
      const mAmendOn = trimmed.match(RE_AMENDED_COMMIT_ON);
      if (mAmendOn) return replaceTrimmed(raw, trimmed, `已修正 ${mAmendOn[1].trim()} 上的提交。`);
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
      const mModLim = RE_MODEL_NAMED_LIMIT_SUFFIX.exec(trimmed);
      if (mModLim && mModLim.index > 0) {
        const modelPart = trimmed.slice(0, mModLim.index).trim();
        if (modelPart) {
          const p = NAMED_PERIOD_MAP[mModLim[1].toLowerCase()] || mModLim[1];
          return replaceTrimmed(raw, trimmed, `${modelPart} ${p}限额`);
        }
      }
    }

    return null;
  };

  const translate = (raw: string): string | null => {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > maxLookupLen || trimmed.startsWith('/')) return null;
    if (!hasNonAlphaExactKey && !RE_HAS_ALPHA.test(trimmed)) return null;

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

    if (hasNonAlphaExactKey && !RE_HAS_ALPHA.test(trimmed)) return null;
    return translateDynamic(raw, trimmed);
  };

  return { lookupExact, translate };
}
