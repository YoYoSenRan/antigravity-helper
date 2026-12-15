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

type LookupFn = (s: string) => string | null;
type DynRule = readonly [RegExp, string | ((m: RegExpMatchArray, lk: LookupFn) => string | null)];

const RE_HAS_CJK = /[\u4e00-\u9fa5]/;
const RE_PURE_ALPHA = /^\s*[a-zA-Z]+\s*$/;
const RE_HAS_ALPHA = /[a-zA-Z]/;

function expandMap(spec: string): Readonly<Record<string, string>> {
  const out: Record<string, string> = Object.create(null);
  for (const row of spec.split(';')) {
    const eq = row.indexOf('=');
    if (eq <= 0) continue;
    const val = row.slice(eq + 1);
    for (const k of row.slice(0, eq).split(',')) out[k] = val;
  }
  return out;
}

const REL_UNIT_MAP = /*#__PURE__*/ expandMap(
  's,sec,secs=秒;m,min,mins=分钟;h,hr,hrs=小时;d=天;w=周;mo=个月;y,yr,yrs=年'
);
const NAMED_PERIOD_MAP = /*#__PURE__*/ expandMap('weekly=每周;daily=每日;monthly=每月');
const MONTH_SHORT_MAP = /*#__PURE__*/ expandMap(
  'jan=1;feb=2;mar=3;apr=4;may=5;jun=6;jul=7;aug=8;sep=9;oct=10;nov=11;dec=12'
);
const WEEKDAY_SHORT_MAP = /*#__PURE__*/ expandMap(
  'sun=周日;mon=周一;tue=周二;wed=周三;thu=周四;fri=周五;sat=周六'
);
const SCHEDULE_DAY_MAP = /*#__PURE__*/ expandMap(
  'daily=每天;weekdays=工作日;weekends=周末;mondays=每周一;tuesdays=每周二;wednesdays=每周三;thursdays=每周四;fridays=每周五;saturdays=每周六;sundays=每周日'
);
const REL_DAY_MAP = /*#__PURE__*/ expandMap('today=今天;yesterday=昨天;tomorrow=明天');
const ENTITY_MAP = /*#__PURE__*/ expandMap(
  'project,projects=项目;workspace,workspaces=工作区;group,groups=分组;conversation,conversations=对话;' +
    'site,sites=站点;setting,settings=设置项;connector,connectors=连接器;file,files=文件;flag,flags=特性开关;' +
    'host,hosts=主机;item,items=条目;model,models=模型;plugin,plugins=插件;rule,rules=规则;skill,skills=技能;' +
    'tool,tools=工具;agent,agents=Agent;branch,branches=分支;command,commands=命令;folder,folders=文件夹;' +
    'mcp server,mcp servers=MCP 服务器;session,sessions=会话;shortcut,shortcuts=快捷键;tab,tabs=标签页;' +
    'theme,themes=主题;trigger,triggers=触发器;workflow,workflows=工作流;subagent,subagents=子 Agent;' +
    'comment,comments=评论;thread,threads=话题;result,results=结果'
);
const COUNT_ENTITY_MAP = /*#__PURE__*/ expandMap(
  'question,questions=个问题;comment,comments=条评论;conversation,conversations=个对话;' +
    'agent,agents=个 Agent;permission,permissions=项权限;subagent,subagents=个子 Agent;' +
    'timer,timers=个计时器;project,projects=个项目;draft,drafts=份草稿;tool,tools=个工具;' +
    'update,updates=条进展;day,days=天;second,seconds=秒;item,items=项;file,files=个文件;' +
    'plugin,plugins=个插件;skill,skills=个技能;task,tasks=个任务;message,messages=条消息;' +
    'result,results=条结果;match,matches=处匹配;change,changes=处变更;invitation,invitations=条邀请;' +
    'thread,threads=个话题'
);
const APPROVAL_ACTION_MAP = /*#__PURE__*/ expandMap(
  'run=运行;run (unsandboxed)=在沙箱外运行;read=读取;write=写入;use=使用;access=访问;' +
    'download from=下载自;grant administrator access=授予管理员权限'
);
const APPROVAL_PROMPT_MAP = /*#__PURE__*/ expandMap(
  'a one-time administrator (uac) elevation=一次性管理员（UAC）提权;access to this resource=访问此资源;' +
    'browser downloads from this site=从此站点下载文件;executing actions on this url=在此链接上执行操作;' +
    'read access to this path=读取此路径;reading this url=读取此链接;' +
    'running this command outside the sandbox=在沙箱外运行此命令;running this command=运行此命令;' +
    'the browser agent to download a file=浏览器 Agent 下载文件;using this mcp tool=使用此 MCP 工具;' +
    'write access to this path=写入此路径'
);
const CONV_OP_MAP = /*#__PURE__*/ expandMap(
  'archive=归档对话;delete=删除对话;mark as unread=将对话标记为未读;move=移动对话;pin=置顶对话;' +
    'rename=重命名对话;respond to=回复对话;restore=恢复对话;revert=回退对话;' +
    'set permissions for=设置对话权限;stop=停止对话;unpin=取消置顶对话'
);
const DEVICE_KIND_MAP = /*#__PURE__*/ expandMap(
  'hid device= HID 设备;serial port=串口设备;usb device= USB 设备'
);
const LIMIT_TYPE_MAP = /*#__PURE__*/ expandMap(
  'weekly=每周;5-hour,five-hour=5 小时;daily=每日'
);
const TIMELINE_COLON_MAP = /*#__PURE__*/ expandMap(
  'searched for files=已搜索文件;invoked subagent=已调用子 Agent;used mcp tool=已调用 MCP 工具;' +
    'used tool=已调用工具;read url=已读取链接;opened browser=已打开浏览器;agent finished=Agent 已完成;' +
    'dismissed=已忽略;error id=错误 ID;release channel=发布通道;language server=语言服务;' +
    'fix with agent=使用 Agent 修复;route here=发送至此话题;app view for=应用视图;' +
    'account this mcp server uses=此 MCP 服务器使用的账号;agent permissions preset=Agent 权限预设;' +
    'sign-in failed=登录失败;unable to load pdf=无法加载 PDF;failed to load mcp servers=加载 MCP 服务器失败;' +
    'failed to add server=添加服务器失败;failed to load pdf=加载 PDF 失败;failed to open workspace=打开工作区失败;' +
    'failed to remove agent=移除 Agent 失败;failed to remove plugin=移除插件失败;' +
    'failed to toggle plugin=切换插件状态失败;failed to update agent=更新 Agent 失败;' +
    'could not open folder=无法打开文件夹;could not load the app view=无法加载应用视图;' +
    "couldn't save base branch=无法保存基准分支;couldn't switch accounts=无法切换账号;" +
    'make default=设为默认;edit comment=编辑评论;edit side question title=编辑旁路提问标题;' +
    'filter skills and rules=筛选技能与规则;project=项目;permission=权限;thread=话题;' +
    'environment=运行环境;location=位置;blocked=已阻止;failed=失败;cost summary=费用概览;' +
    'revoke all=全部撤销;move to group=移至分组;open subagent=打开子 Agent;your plan=当前方案;' +
    'available ai credits=可用 AI 点数;failed to save project=保存项目失败;' +
    "couldn't load plugin configuration=无法加载插件配置"
);
const ACTION_PREFIX_MAP = /*#__PURE__*/ expandMap(
  'listed directory=已列出目录 $|;viewed=已查看 $|;stopping=正在停止 $|;archive=归档 $|;' +
    'confirm action in=在 $| 中确认操作;upload failed for=上传 $| 失败;' +
    "couldn't connect to=无法连接到 $|;auth code for,authorization code for=$| 的授权码;" +
    'review permissions for=审查 $| 的权限;hide details for=隐藏 $| 的详情;' +
    'retry loading sign-in for=重试加载 $| 的登录;retry loading=重试加载 $|;' +
    'retry downloading=重试下载 $|;retry uploading=重试上传 $|;' +
    'import cookies for=导入 $| 的 Cookie;update cookies for=更新 $| 的 Cookie;' +
    'relaunch the app for=重启应用以生效：$|;new secret for=为 $| 新建密钥;' +
    'secret for=$| 的密钥;label for=$| 的标签;add label for=为 $| 添加标签;' +
    'react with=使用 $| 表情回应;see more in=查看更多：$|;see less in=收起更多：$|;' +
    'select model with=选择模型：$|;back to=返回$|;failed to enable plugin=启用插件 $| 失败;' +
    'failed to read=读取 $| 失败;failed to write=写入 $| 失败;failed to edit=编辑 $| 失败;' +
    'failed to fetch file=获取文件 $| 失败'
);

/**
 * Compact O(1) lookup for paired browser/step renderer labels and structured UI phrases
 * (lowercase keys, matched after exactDict and user overrides).
 */
const PACKED_UI_PHRASES_ZH: Readonly<Record<string, string>> = /*#__PURE__*/ (() => {
  const out: Record<string, string> = Object.create(null);
  const pairs =
    'clicking|clicked|in browser|在浏览器中点击;clicking|clicked|element in browser|在浏览器中点击元素;' +
    'dragging|dragged|in browser|在浏览器中拖拽;moving|moved|mouse in browser|在浏览器中移动光标;' +
    'opening|opened|url in browser|在浏览器中打开链接;reading|read|browser page in browser|在浏览器中读取网页;' +
    'refreshing|refreshed|browser page|刷新浏览器页面;resizing|resized|browser window|调整浏览器窗口大小;' +
    'retrieving|retrieved|browser pages|获取浏览器页面列表;' +
    'retrieving|retrieved|console logs from browser|获取浏览器控制台日志;' +
    'scrolling|scrolled|in browser|在浏览器中滚动;scrolling|scrolled|up in browser|在浏览器中向上滚动;' +
    'scrolling|scrolled|down in browser|在浏览器中向下滚动;selecting|selected|option in browser|在浏览器中选择选项;' +
    'typing|typed|into browser|在浏览器中输入;simulating|simulated|key press in browser|在浏览器中模拟按键;' +
    'taking|took|screenshot|截取屏幕;extracting|extracted|dom elements|提取 DOM 元素;' +
    'analyzing|analyzed|task log|分析任务日志;analyzing|analyzed|content|分析内容;' +
    'checking|checked|command status|检查命令状态;semantic searching|semantic searched||语义搜索';
  for (const row of pairs.split(';')) {
    const [ing, ed, tail, zh] = row.split('|');
    const suffix = tail ? ` ${tail}` : '';
    out[`${ing}${suffix}`] = zh.startsWith('在') ? `正${zh}` : `正在${zh}`;
    out[`${ed}${suffix}`] = `已${zh}`;
  }
  Object.assign(
    out,
    expandMap(
      'file attachment=文件附件;image attachment=图片附件;document attachment=文档附件;' +
        'pdf attachment=PDF 附件;video attachment=视频附件;csv spreadsheet attachment=CSV 表格附件;' +
        'json attachment=JSON 附件;markdown attachment=Markdown 附件;zip attachment=ZIP 压缩包附件;' +
        'audio player=音频播放器;video player=视频播放器;html viewer=HTML 查看器;' +
        'image viewer=图片查看器;pdf viewer=PDF 查看器;notebook viewer=Notebook 查看器;' +
        'directory viewer=目录查看器;' +
        'the certificate has expired or is not yet valid=证书已过期或尚未生效;' +
        'the certificate has been revoked=证书已被吊销;' +
        'the certificate is not issued by a trusted authority=证书并非由受信任的机构颁发;' +
        'the certificate is not valid for this site=此证书对该站点无效;' +
        'this site refused to connect=此站点拒绝连接;this site took too long to respond=此站点响应超时;' +
        'this site cannot provide a secure connection=此站点无法提供安全连接;' +
        'this site uses an unsupported tls protocol or cipher suite=此站点使用了不受支持的 TLS 协议或加密套件;' +
        'this site’s server ip address could not be found=找不到此站点的服务器 IP 地址;' +
        'mouse button pressed=已按下鼠标按键;mouse button released=已释放鼠标按键;' +
        'custom schedule=自定义计划;expired · action not taken=已过期 · 未执行操作;' +
        'read page=已读取网页;created outline=已创建大纲;failed to edit=编辑失败;failed to read=读取失败;' +
        'unknown notebook=未知 Notebook;unknown edit=未知编辑;unknown file edit=未知文件编辑;' +
        'asking=正在提问;asked=已提问;capturing=正在截取;pressing=正在按键;pressed=已按键;scrolled=已滚动;' +
        'clicking=正在点击;double-clicking=正在双击;hovering=正在悬停;typing=正在输入;' +
        'pressing space=正在按空格键;pressing key=正在按键;in browser=在浏览器中;' +
        'scrolling up=正在向上滚动;scrolling down=正在向下滚动;scrolling left=正在向左滚动;scrolling right=正在向右滚动;' +
        'click to disable tool=点击禁用工具;click to enable tool=点击启用工具;' +
        '(opens in a new tab)=（在新标签页中打开）;(opens in external browser)=（在外部浏览器中打开）;' +
        '(opens in preview pane)=（在预览面板中打开）;(opens in your browser)=（在浏览器中打开）;' +
        '(click to retry)=（点击重试）;(disabled by admin)=（已被管理员禁用）;' +
        '(excluded by current filter)=（已被当前筛选排除）;(incompatible with current filter)=（与当前筛选不兼容）;' +
        '(intent only)=（仅意图）;(not set)=（未设置）;(still loading…)=（仍在加载…）;' +
        '(tell the agent what to do instead)=（告知 Agent 改为执行什么）;' +
        'timer has expired=计时器已到期;timer expired=计时器已到期;' +
        'timer cancelled=计时器已取消;timer canceled=计时器已取消;' +
        'thought for=已思考;thinking for=正在思考;running for=已运行;' +
        '· this computer=· 本机;· this computer · same conversation=· 本机 · 同一对话'
    )
  );
  return out;
})();

const RE_EPHEMERAL_SUMMARY =
  /^(Explored(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?|Ran\s+(?:\d+\s+)?commands?|Edited(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?)(?:,\s*(explored(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?|ran\s+(?:\d+\s+)?commands?|edited(?:\s+(?:\d+\s+)?(?:files?|artifacts?)(?:\s+and\s+(?:\d+\s+)?(?:files?|artifacts?))?)?))*$/i;
const RE_EPHEMERAL_CLAUSE =
  /^(explored|edited|ran)\s+(?:(\d+)\s+)?(files?|artifacts?|commands?)(?:\s+and\s+(?:(\d+)\s+)?(files?|artifacts?|commands?))?$/i;

const RE_WAITING_FOR_TIMER = /^Waiting for\s+(?:(\d+)\s+timers?|((?:[^\s,]{1,24}\s+){0,2}timer))$/i;
const RE_COMPACT_DUR_LEFT = /^(<\s*1m|\d+\s*[smhd](?:\s+\d+\s*[smhd]){0,3})\s+left$/i;
const RE_SUBAGENT_STATUS_PART = /^(\d+)\s+(subagents\/tasks|subagents?|tasks?)\s+(running|blocked)$/i;
const RE_COUNT_BLOCKED = /^(\d+)\s+blocked$/i;
const RE_SCHEDULE_AT =
  /^(Daily|Weekdays|Weekends|Mondays|Tuesdays|Wednesdays|Thursdays|Fridays|Saturdays|Sundays)\s+at\s+(.+)$/i;
const RE_REL_DAY_TIME = /^(Today|Yesterday|Tomorrow)\s+(\d{1,2}:\d{2}(?:\s*[AP]M)?)$/i;
const RE_SIDEBAR_AGENTS_TOAST = /^(Added|Hidden)\s+(.+?)\s+(to|from)\s+sidebar$/i;
const RE_LIVE_VOICE_MODE = /^(Live chat|Voice mode),\s*(.+)$/i;
const RE_NOTEBOOK_EXEC = /^(Executing|Executed|Failed to execute)\s+notebook(\s+cells)?$/i;
const RE_SEND_CMD_INPUT_STATE =
  /^(Rejected|Sent|Suggested|Error)\s+sending\s+(termination request|input)\s+to\s+command$/i;
const RE_SEARCHED_QUOTED =
  /^(Searched for|Searched web:|Code search:|Browser task:|Generated image:)\s+"(.+)"$/i;
const RE_ANALYZING_DOTS = /^(Analyzing|Checking|Ranking)\s+(.+?)(?:\.\.\.|…)$/i;
const RE_TIMELINE_COLON = /^([A-Za-z][A-Za-z0-9' -]{2,34}):\s*(.+)$/;
const RE_ACTION_PREFIX = /*#__PURE__*/ (() =>
  new RegExp(
    `^(${Object.keys(ACTION_PREFIX_MAP)
      .sort((a, b) => b.length - a.length)
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|')})\\s+(.+)$`,
    'i'
  ))();
const RE_CONV_OP = /*#__PURE__*/ (() =>
  new RegExp(
    `^(Couldn't|Failed to)\\s+(${Object.keys(CONV_OP_MAP)
      .sort((a, b) => b.length - a.length)
      .join('|')})\\s+conversation$`,
    'i'
  ))();
const RE_PAGE_DEV = /^(This page|An embedded page on this page) wants to connect to a (HID device|serial port|USB device)$/i;
const RE_SYS_APP_SETUP = /^(Add|Enable) the app in System Settings(?: and enable it|, or drag it in)\.?( Already enabled\? Remove and re-add the app\.?)?$/i;
const RE_AMEND_COMMIT = /^(Stage and amend all|Amend staged) changes into the current commit(\. This commit is already pushed; amending will require a force push\.)?$/i;
const RE_OUTSIDE_SETTINGS = /^(Agent settings and permissions|Settings) for conversations outside of (projects|workspaces)\.?$/i;
const RE_SERVER_CONNECT = /^(Your connection expired\. )?Enter your server (hostname|URL) to (?:connect an account|reconnect)\.?$/i;

const RE_SUFFIX_LIST: ReadonlyArray<[RegExp, string]> = [
  [/ \(default\)$/i, '（默认）'],
  [/ \(experimental\)$/i, '（实验性）'],
  [/ \(disabled\)$/i, '（已禁用）'],
  [/ \(remote\)$/i, '（远程）'],
  [/ \(latest\)$/i, '（最新）'],
  [/ \(unavailable\)$/i, '（不可用）'],
  [/ \(Archived\)$/i, '（已归档）'],
];
const RE_MODEL_NAMED_LIMIT_SUFFIX = /\s+(Weekly|Daily|Monthly)\s+limit$/i;
const RE_TOKENS_LABEL = /^([^:\r\n]{1,40}):\s*([\d,.]+[KMB]?)\s+tokens$/i;
const RE_TRAILING_RETRY = /^(.+?)\.\s*Click to retry\.$/i;
const RE_TRAILING_PLAN_TOGGLE = /^(.+?)\.\s*(Hide|Show) plan$/i;
const RE_TRAILING_DL_RETRY = /^(.+?)\s*—\s*Download failed \(click to retry\)$/i;
const RE_TRAILING_UPDATE_FAILED = /^(.+?)\s+Update failed$/i;
const RE_COULDNT_SAVE_CHOICE =
  /^(.+?)\s+couldn't save this (change\. Try again|choice\. Choose an option below instead)\.?$/i;
const RE_BUNDLE_MANAGED_ORG_DISABLE =
  /^(.+?)\.\s*Managed by your organization\.\s*Disabling the bundle turns off its plugins\.?$/i;
const RE_BUNDLE_MANAGED_ORG = /^(.+?)\.\s*Managed by your organization\.?$/i;
const RE_BUNDLE_DISABLING_ONLY =
  /^(.+?)\.\s*Disabling or removing the bundle applies only to the ones it installed\.?$/i;
const RE_REVIEW_PROJECT_INVITES = /^(.+?),\s*review project invitations$/i;
const RE_PAGE_ANNOTATION = /^(.+?)\s+annotations?\s+on page\s+(\d+)$/i;
const RE_STARTING_LOCAL_WS = /^(.+?)\.\s*Starting in local workspace\.?$/i;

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

function formatScheduleDaysZh(rawDays: string): string {
  const low = rawDays.trim().toLowerCase();
  if (SCHEDULE_DAY_MAP[low]) return SCHEDULE_DAY_MAP[low];
  return rawDays
    .replace(/\bMon\b/g, '周一')
    .replace(/\bTue\b/g, '周二')
    .replace(/\bWed\b/g, '周三')
    .replace(/\bThu\b/g, '周四')
    .replace(/\bFri\b/g, '周五')
    .replace(/\bSat\b/g, '周六')
    .replace(/\bSun\b/g, '周日')
    .replace(/\band\b/gi, '、');
}

function formatEphemeralObjectZh(count: string | undefined, noun: string): string {
  const low = noun.toLowerCase();
  const base = low.startsWith('file') ? '文件' : low.startsWith('artifact') ? '产物' : '命令';
  if (!count) return base;
  const unit = base === '命令' ? '条' : '个';
  return `${count} ${unit}${base}`;
}

function translateEphemeralClause(clause: string): string {
  const low = clause.trim().toLowerCase();
  if (low === 'explored') return '已探索';
  if (low === 'edited') return '已编辑';
  const m = low.match(RE_EPHEMERAL_CLAUSE);
  if (!m) return clause.trim();
  const verb = m[1] === 'explored' ? '已探索' : m[1] === 'edited' ? '已编辑' : '已运行';
  const first = formatEphemeralObjectZh(m[2], m[3]);
  const head = m[2] ? `${verb} ${first}` : `${verb}${first}`;
  if (!m[5]) return head;
  const second = formatEphemeralObjectZh(m[4], m[5]);
  return `${head}${m[4] ? '和 ' : '与'}${second}`;
}

function translateStatusBarClause(part: string): string | null {
  const p = part.trim();
  const mWT = p.match(RE_WAITING_FOR_TIMER);
  if (mWT) {
    if (mWT[1]) return `正在等待 ${mWT[1]} 个计时器`;
    const prefix = mWT[2]!.replace(/\s*\btimer\b$/i, '').trim();
    const dur =
      prefix && /^(?:<\s*1m|\d+\s*[smhd](?:\s+\d+\s*[smhd]){0,2})$/i.test(prefix)
        ? formatCompactDurationZh(prefix)
        : prefix;
    return dur ? joinZh('正在等待', joinZh(dur, '计时器')) : '正在等待计时器';
  }
  const mLeft = p.match(RE_COMPACT_DUR_LEFT);
  if (mLeft) {
    return joinZh('剩余', formatCompactDurationZh(mLeft[1]));
  }
  const mSub = p.match(RE_SUBAGENT_STATUS_PART);
  if (mSub) {
    const kindLow = mSub[2].toLowerCase();
    const noun =
      kindLow === 'subagents/tasks'
        ? '个子 Agent/任务'
        : kindLow.startsWith('subagent')
          ? '个子 Agent'
          : '个任务';
    return joinZh(`${mSub[1]} ${noun}`, mSub[3].toLowerCase() === 'running' ? '运行中' : '已阻塞');
  }
  const mBlk = p.match(RE_COUNT_BLOCKED);
  return mBlk ? `${mBlk[1]} 项已阻塞` : null;
}

const BUCKET_RULES: Readonly<Record<string, readonly DynRule[]>> = {
  '0': [
    [/^(\d+(?:\.\d+)?)%\s*left$/i, '$1% 剩余'],
    [/^(\d+(?:\.\d+)?)%\s+of\s+the\s+context\s+window\s+used$/i, '上下文窗口已用 $1%'],
    [/^(\d+)\s+left$/i, '剩余 $1'],
    [
      /^(\d+\s*[smhd](?:\s+\d+\s*[smhd]){0,2})\s+timer(?::\s*(Timer has expired|Timer expired|Timer cancelled|Timer canceled))?$/i,
      (m) => {
        const d = `${formatCompactDurationZh(m[1])}计时器`;
        if (!m[2]) return d;
        return `${d}：${m[2].toLowerCase().includes('cancel') ? '计时器已取消' : '计时器已到期'}`;
      },
    ],
    [/^(\d+)\s+available$/i, '可用 $1'],
    [
      /^(\d+)\s*([smhd])\s+limit,\s*resets in\s+(.+)$/i,
      (m) => `${m[1]} ${REL_UNIT_MAP[m[2].toLowerCase()] || m[2]}限额，${formatCompactDurationZh(m[3])}后重置`,
    ],
    [/^(\d+)\s*([smhd])\s+limit$/i, (m) => `${m[1]} ${REL_UNIT_MAP[m[2].toLowerCase()] || m[2]}限额`],
    [
      /^(\d+)\s*(s|sec|secs|m|min|mins|h|hr|hrs|d|w|mo|y|yr|yrs)\s+ago$/i,
      (m) => `${m[1]} ${REL_UNIT_MAP[m[2].toLowerCase()] || m[2]}前`,
    ],
    [/^(\d+)\s+files?\s+changed$/i, '$1 个文件变更'],
    [/^(\d+)\s+Files?\s+With\s+Changes$/i, '$1 个变更文件'],
    [/^(\d+(?:\/\d+)?)\s+steps?$/i, '$1 步'],
    [/^(\d+)\s+of\s+(\d+)\s+steps?\s+done$/i, '已完成 $1/$2 步'],
    [/^(\d+)\s+tools?\s+(enabled|disabled)$/i, (m) => `${m[1]} 个工具${m[2].toLowerCase() === 'enabled' ? '已启用' : '已禁用'}`],
    [/^(\d+)\s+active\s+conversations?$/i, '$1 个进行中的对话'],
    [/^(\d+)\s+lines?\s+added,\s*(\d+)\s+lines?\s+removed$/i, '新增 $1 行，删除 $2 行'],
    [/^(\d+)\s+needing your input$/i, '$1 项需要您的输入'],
    [/^(\d+)\s+waiting on you$/i, '$1 项等待您处理'],
    [/^(\d+)\s+Help\s*·\s*(\d+)\s+Side\s+Questions?$/i, '$1 条帮助 · $2 条旁路提问'],
    [/^(\d+)\s+Help$/i, '$1 条帮助'],
    [/^(\d+)\s+Side\s+Questions?$/i, '$1 条旁路提问'],
    [/^(\d+)\s*\/\s*(\d+)\s+rows?$/i, '$1 / $2 行'],
    [/^(\d+)\s+banked\s+resets?$/i, '$1 次储备重置'],
    [/^(\d+)\s+folders?\s+in this project could not be loaded because their locations are invalid\.?$/i, '此项目中有 $1 个文件夹因路径无效而无法加载。'],
    [/^(\d+)\s+hidden\s+hosts?$/i, '$1 个隐藏主机'],
    [/^(\d+)\s+skills?\s+uploaded to Remote$/i, '已上传 $1 个技能到远端'],
    [
      /^(\d+)\s+agents?(?:\s+(?:is|are))?\s+working quietly in the background\.\s*Anything that needs your input will show up here\.?$/i,
      '$1 个 Agent 正在后台静默工作。需要您介入的事项会显示在这里。',
    ],
    [
      /^(\d+)\s+(questions?|comments?|conversations?|agents?|permissions?|subagents?|timers?|projects?|drafts?|tools?|updates?|days?|seconds?|plugins?|skills?|tasks?|invitations?)$/i,
      (m) => `${m[1]} ${COUNT_ENTITY_MAP[m[2].toLowerCase()] || m[2]}`,
    ],
  ],
  ',': [[/^,\s*expires\s+(.+)$/i, '，$1 过期']],
  '+': [
    [/^\+(\d+)\s+more\s*\(Show all\)$/i, '另外 $1 项（显示全部）'],
    [/^\+(\d+)\s+more$/i, '另外 $1 项'],
    [
      /^\+\s*Add\s+(.+)$/i,
      (m, lk) => {
        if (!isSafeActionTarget(m[1])) return null;
        const zh = lk(m[1].trim());
        return zh ? `+ 添加${zh}` : null;
      },
    ],
  ],
  '(': [
    [/^\((\d+)\s+steps?\)$/i, '（$1 步）'],
    [/^\(attempt\s+(\d+)\/(\d+)\)$/i, '（第 $1/$2 次尝试）'],
  ],
  '·': [
    [/^·\s*Expires\s+(\S(?:.*\S)?)\s*\((\d+)d\s+left\)$/i, '· $1 过期（剩余 $2 天）'],
    [/^·\s*\+(\d+)\s+more$/i, '· 另外 $1 项'],
    [/^·\s*verified by\s+(.+)$/i, '· 已由 $1 验证'],
  ],
  A: [
    [/^Accept invitation to\s+(.+)$/i, '接受 $1 的邀请'],
    [/^Artifact\s+image\s+(\d+)$/i, '产物图片 $1'],
    [/^Always allow\s+(\S(?:.*\S)?)\s*\(still asks before deleting or sending\)$/i, '始终允许 $1（删除或发送前仍会询问）'],
    [/^Add\s*\((\d+)\)$/i, '添加 ($1)'],
    [
      /^Agents created by this automation run in a dedicated (project|workspace) with its own permissions\. You can change the permissions in the (?:project|workspace) settings page\.?$/i,
      (m) => {
        const sc = m[1].toLowerCase() === 'project' ? '项目' : '工作区';
        return `此自动化任务创建的 Agent 运行在拥有独立权限的专用${sc}中，您可在${sc}设置页调整权限。`;
      },
    ],
    [/^An automation with the ID\s+[“"](.+?)[”"]\s+already exists\.?$/i, 'ID 为“$1”的自动化任务已存在。'],
    [/^All tools in this MCP server\s*\(([^)]+)\)\s*exceeded the customization budget and were excluded from context\.?$/i, '此 MCP 服务器中的所有工具（$1）已超出自定义扩展预算，已从上下文中排除。'],
    [/^Agent permissions preset selector,\s*current:\s*(.+)$/i, (m, lk) => `Agent 权限预设选择器，当前：${lk(m[1].trim()) ?? m[1].trim()}`],
    [/^All changes since\s+(.+)$/i, '自 $1 以来的所有变更'],
    [/^All\s+(\S(?:.*\S)?)\s+will be revoked\.\s*The plugin will ask before doing this again\.?$/i, (m, lk) => `所有${lk(m[1].trim()) ?? m[1].trim()}权限将被撤销，插件下次执行此操作前会重新询问。`],
    [
      /^Allow\s+(.+?)\?$/i,
      (m) => {
        const tgt = m[1].trim();
        const mapped = APPROVAL_PROMPT_MAP[tgt.toLowerCase()];
        if (mapped) return `允许${mapped}？`;
        return isSafeActionTarget(tgt) ? `允许 ${tgt}？` : null;
      },
    ],
    [/^Amended commit on\s+(.+?)\.?$/i, '已修正 $1 上的提交。'],
  ],
  B: [
    [/^Blocked\s+(origin|URL)\s+"(.+)"$/i, (m) => `已阻止${m[1].toLowerCase() === 'origin' ? '来源' : '链接'}“${m[2]}”`],
    [/^Bounding box on page\s+(\d+)$/i, '第 $1 页上的边界框'],
    [/^Branch,\s*current:\s*(.+)$/i, '分支，当前：$1'],
    [/^Branch\s+(.+?)\s+no longer exists$/i, '分支 $1 已不存在'],
  ],
  C: [
    [/^cron\s*\((.+)\)$/i, '定时任务 ($1)'],
    [
      /^Checkpoint(?:\s+#(\d+))?(?:\s+\(Steps\s+(\d+)[–-](\d+)\))?(?:\s+\(Intent Only\))?$/i,
      (m) => {
        if (!m[1] && !m[2] && !/Intent Only/i.test(m[0])) return null;
        return `检查点${m[1] ? ` #${m[1]}` : ''}${m[2] ? `（第 ${m[2]}–${m[3]} 步）` : ''}${/Intent Only/i.test(m[0]) ? '（仅意图）' : ''}`;
      },
    ],
    [/^(Clicking|Clicked)\s+element\s+"(.+)"$/i, (m) => `${m[1].toLowerCase() === 'clicking' ? '正在点击' : '已点击'}元素“${m[2]}”`],
    [
      /^Context window\s+(?:(about)\s+)?(\d+(?:\.\d+)?)%\s+full(?:,\s*(compacted since the last response))?$/i,
      (m) => `${m[1] ? '上下文窗口约已用' : '上下文窗口已用'} ${m[2]}%${m[3] ? '，自上次回复后已压缩' : ''}`,
    ],
    [/^Connected to\s+(.+)$/i, '已连接到 $1'],
    [/^Connecting to\s+(.+?)(?:\.\.\.|…)$/i, '正在连接到 $1…'],
    [/^Cannot add folder:\s*"(.+?)"\s+is not a valid folder location\.?$/i, '无法添加文件夹：“$1”不是有效的目录路径。'],
    [/^Checked out in\s+(.+)$/i, '已检出至 $1'],
    [/^Choose\s+(.+?)'s Voice$/i, '选择 $1 的语音'],
    [/^Chunk\s+(\d+)$/i, '分块 $1'],
    [/^Clone from\s+(.+)$/i, '从 $1 克隆'],
    [/^Committed to\s+(.+?)\.?$/i, '已提交到 $1。'],
    [/^Comment on page\s+(\d+)$/i, '第 $1 页上的批注'],
    [/^Compare responses from\s+(\d+)\s+models side-by-side to find the best result\.?$/i, '并排对比 $1 个模型的回复，择优选择最佳结果。'],
    [/^Configure what the agent can do in local and\s+(\S(?:.*\S)?)\s+conversations\.?$/i, (m, lk) => `配置 Agent 在本地与${lk(m[1].trim()) ?? m[1].trim()}对话中的可执行权限。`],
    [/^Controls permissions for\s+(\S(?:.*\S)?)\s+conversations\.?$/i, (m, lk) => `控制${lk(m[1].trim()) ?? m[1].trim()}对话的权限设置。`],
    [/^Connect an account for\s+(.+?)\s+so the agent can run automations while you're offline\.?$/i, '为 $1 连接账号，以便 Agent 在您离线时运行自动化任务。'],
    [/^Couldn't import cookies for\s+(\S(?:.*\S)?)\.\s*Try again\.?$/i, '无法导入 $1 的 Cookie，请重试。'],
    [
      /^Couldn[’']t verify this app with the host\. Allow stays disabled — (retry or )?deny(?: this request)?\.?$/i,
      (m) => `无法通过宿主验证此应用，「允许」按钮保持禁用，请${m[1] ? '重试或拒绝' : '拒绝此请求'}。`,
    ],
    [
      /^Couldn't load\s+(.+?)\.?$/i,
      (m, lk) => {
        if (!isSafeActionTarget(m[1])) return null;
        const zh = lk(m[1].trim());
        return zh ? `无法加载${zh}。` : null;
      },
    ],
    [/^Create plugin,\s*(.+)$/i, (m, lk) => `创建插件，${lk(m[1].trim()) ?? m[1].trim()}`],
    [/^Changes take effect after restarting\s+(.+?)\.?$/i, '重启 $1 后更改生效。'],
    [/^Copy link to\s+(.+)$/i, '复制 $1 的链接'],
    [/^Copied link to\s+(.+)$/i, '已复制 $1 的链接'],
    [/^Commit\s+([0-9a-f]{7,40})$/i, '提交 $1'],
    [/^Conversation\s+([A-Z]|[0-9a-f]{6,12}|\d+)$/, '对话 $1'],
    [/^Configure\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `配置 ${m[1].trim()}` : null)],
    [/^Connect\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `连接 ${m[1].trim()}` : null)],
    [/^Close\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `关闭 ${m[1].trim()}` : null)],
  ],
  D: [
    [/^Decline invitation to\s+(.+)$/i, '拒绝 $1 的邀请'],
    [/^Delete\s+(project|workspace|group|conversation)$/i, (m) => `删除${ENTITY_MAP[m[1].toLowerCase()] || m[1]}`],
    [/^Deleted\s+"(.+)"\.?$/i, '已删除“$1”。'],
    [/^Detached at\s+(.+)$/i, '游离头指针于 $1'],
    [/^Details for\s+(.+)$/i, (m) => (isSafeActionTarget(m[1]) ? `${m[1].trim()} 详情` : null)],
    [/^Downloads,\s*(\d+)%\s+complete$/i, '正在下载，已完成 $1%'],
    [/^Disable\s+(.+?)\s+tool\s+for\s+(.+)$/i, '为 $2 禁用 $1 工具'],
    [/^(Daily)\s+limit,\s*resets in\s+(.+)$/i, (m) => `每日限额，${formatCompactDurationZh(m[2])}后重置`],
    [/^Disconnect\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `断开 ${m[1].trim()}` : null)],
    [/^Delete\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `删除 ${m[1].trim()}` : null)],
  ],
  E: [
    [/^Exited with code\s+(-?\d+)(\.)?$/i, (m) => `退出码 ${m[1]}${m[2] ? '。' : ''}`],
    [/^Enabled\s+"(.+)"\.?$/i, '已启用“$1”。'],
    [
      /^Every\s+(\d+)\s+(minutes?|hours?)(?:\s+on\s+(.+))?$/i,
      (m) => `每 ${m[1]} ${m[2].toLowerCase().startsWith('min') ? '分钟' : '小时'}${m[3] ? `（${formatScheduleDaysZh(m[3])}）` : ''}`,
    ],
    [
      /^Every hour,\s*(.+?)\s+to\s+(.+?)(?:,\s*on\s+(.+))?$/i,
      (m) => `每小时，${m[1].trim()} 至 ${m[2].trim()}${m[3] ? `（${formatScheduleDaysZh(m[3])}）` : ''}`,
    ],
    [
      /^Every hour(?:\s+at\s+:(\d{2}))?(?:\s+on\s+(.+))?$/i,
      (m) => `每小时${m[1] ? ` :${m[1]}` : ''}${m[2] ? `（${formatScheduleDaysZh(m[2])}）` : ''}`,
    ],
    [
      /^Exceeded the rules token budget\. Full rule content\s*\(([^)]+)\)\s*was replaced with a lightweight file-path pointer in context\.?$/i,
      '已超出规则 Token 预算，完整规则内容（$1）已在上下文中替换为轻量级文件路径指针。',
    ],
    [
      /^Exceeded the customization token budget\s*\(([^)]+)\)\s*and was excluded from context\.?$/i,
      '已超出自定义扩展 Token 预算（$1），已从上下文中排除。',
    ],
    [/^Error while running:\s*(.+)$/i, '运行时出错：$1'],
    [
      /^Error while\s+(.+)$/i,
      (m, lk) => {
        if (!isSafeStatusTarget(m[1])) return null;
        const t = m[1].trim();
        const zh = lk(t);
        return zh ? `${zh}时出错` : `执行出错：${t}`;
      },
    ],
    [/^Editing\s+(.+)$/, (m) => (isSafeStatusTarget(m[1]) ? `正在编辑 ${m[1].trim()}` : null)],
    [/^Enable\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `启用 ${m[1].trim()}` : null)],
  ],
  F: [
    [/^Fold lines\s+(\d+)\s*-\s*(\d+)$/i, '折叠第 $1-$2 行'],
    [/^Finish signing in to\s+(.+?)\s+in your browser\.?$/i, '请在浏览器中完成 $1 的登录。'],
    [
      /^Folder\s+"(.+?)"\s+(exceeds the 100-file limit|exceeds the 2 MiB uncompressed size limit|exceeds the maximum depth of 16|must contain a SKILL\.md file at its root|is empty)\.?$/i,
      (m) => {
        const r = m[2].toLowerCase();
        const reason = r.includes('100')
          ? '超过 100 个文件上限'
          : r.includes('2 mib')
            ? '超过 2 MiB 解压大小上限'
            : r.includes('16')
              ? '超过最大 16 层目录深度'
              : r.includes('skill.md')
                ? '根目录必须包含 SKILL.md 文件'
                : '为空目录';
        return `文件夹“${m[1]}”${reason}。`;
      },
    ],
    [/^Failed to update\s+"(.+)"$/i, '更新“$1”失败'],
    [/^Failed to delete\s+"(.+)"$/i, '删除“$1”失败'],
    [/^Failed to save\s+"(.+)"$/i, '保存“$1”失败'],
    [/^Failed to start\s+"(.+)"\.?$/i, '启动“$1”失败。'],
    [/^Failed to upload\s+(.+?)\.?$/i, '上传 $1 失败。'],
    [
      /^Failed to (delete|reset|save) API key\. Please try again\.?$/i,
      (m) => `${m[1].toLowerCase() === 'delete' ? '删除' : m[1].toLowerCase() === 'reset' ? '重置' : '保存'} API 密钥失败，请重试。`,
    ],
    [/^Failed to archive\s+(.+)$/i, (m) => (isSafeStatusTarget(m[1]) ? `归档 ${m[1].trim()} 失败` : null)],
    [/^Failed to load page\s+(\d+):\s*(.+)$/i, '加载第 $1 页失败：$2'],
    [
      /^Failed to save (?:(project|cloud permission)\s+)?settings:\s*(.+)$/i,
      (m) => {
        const sc = m[1]?.toLowerCase();
        return `保存${sc === 'project' ? '项目' : sc === 'cloud permission' ? '云端权限' : ''}设置失败：${m[2].trim()}`;
      },
    ],
    [/^Forked from\s+(.+)$/i, '分叉自 $1'],
  ],
  G: [[/^Go to page\s+(\d+)$/i, '跳转到第 $1 页']],
  H: [
    [/^Handler\s+#(\d+)$/i, '处理器 #$1'],
    [/^Hide\s+(\S(?:.*\S)?)\s+from\s+sidebar$/i, '从侧边栏隐藏 $1'],
    [/^Hide\s+(.+?)\s+from this list$/i, (m) => (isSafeActionTarget(m[1]) ? `从此列表中隐藏 ${m[1].trim()}` : null)],
    [/^Help us improve\s+(.+?)\.?$/i, '帮助我们改进 $1。'],
  ],
  I: [
    [/^Imported\s+(\d+)\s+cookies?\s+from\s+(.+?)\s+and\s+reloaded\s+(.+?)\.?$/i, '已从 $2 导入 $1 条 Cookie 并重新加载 $3。'],
    [
      /^Imported\s+(\d+)\s+cookies?\s+for\s+(.+?)\s+from\s+(.+?)\.(?:\s*No cookies found for\s+(.+?)\s+in Chrome\.?)?$/i,
      (m) => {
        const site = m[2].trim().replace(/^(\d+)\s+sites?$/i, '$1 个站点');
        const tail = m[4] ? `未在 Chrome 中找到 ${m[4].trim()} 的 Cookie。` : '';
        return `${joinZh(`已从 ${m[3].trim()} 为 ${site}`, `导入 ${m[1]} 条 Cookie。`)}${tail}`;
      },
    ],
    [
      /^Imported\s+(\d+)\s+cookies?\s+for\s+(.+?);\s*couldn't import\s+(.+?)\.?$/i,
      (m) => {
        const site = m[2].trim().replace(/^(\d+)\s+sites?$/i, '$1 个站点');
        return `${joinZh(`已为 ${site}`, `导入 ${m[1]} 条 Cookie`)}；无法导入 ${m[3].trim()}。`;
      },
    ],
    [/^Install\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `安装 ${m[1].trim()}` : null)],
  ],
  L: [
    [/^Line\s+(\d+)\s*→\s*(\d+)$/i, '第 $1 → $2 行'],
    [/^Line\s+(\d+)$/i, '第 $1 行'],
    [/^Listing\s+(.+)$/, (m) => (isSafeStatusTarget(m[1]) ? `正在列出目录 ${m[1].trim()}` : null)],
    [/^Live preview unavailable\s*·\s*(.+)$/i, '实时预览不可用 · $1'],
    [/^Load older messages,\s*showing\s+(\d+)\s+of\s+(\d+)$/i, '加载更早消息，当前显示 $1/$2'],
    [/^Loading\s+(.+?)(?:\.\.\.|…)$/, (m) => (isSafeActionTarget(m[1]) ? `正在加载 ${m[1].trim()}...` : null)],
    [/^Low contrast ratio\s*\(([\d.]+):1\)\.\s*Text may be hard to read\.?$/i, '对比度偏低（$1:1），文字可能不易辨认。'],
  ],
  M: [
    [/^Microphone blocked\.\s*Allow in\s+(.+?)\.?$/i, '麦克风已被阻止，请在 $1 中允许访问。'],
    [/^Multiple markers near page\s+(\d+)$/i, '第 $1 页附近有多个标记'],
    [/^Multiple search matches near page\s+(\d+)$/i, '第 $1 页附近有多个搜索匹配'],
    [/^Monthly on the\s+(\d+)(?:st|nd|rd|th)\s+at\s+(.+)$/i, '每月 $1 日 $2'],
    [/^Move\s+(.+?)\s+(earlier|later)$/i, (m) => `将 ${m[1].trim()} 向${m[2].toLowerCase() === 'earlier' ? '前' : '后'}移`],
    [/^Make\s+(.+?)\s+the default\s+(.+?)\s+account$/i, '将 $1 设为默认 $2 账号'],
    [/^More actions for\s+(.+)$/i, '$1 的更多操作'],
    [/^More options for\s+(.+)$/i, '$1 的更多选项'],
    [/^Move this conversation to\s+"(.+?)"\?$/i, '将此对话移至“$1”？'],
    [/^Manage\s+(\S(?:.*\S)?)\s+app settings\.?$/i, '管理 $1 应用设置。'],
    [
      /^Manage (project|workspace) (?:(folders|resources)( and settings|, agent settings, and permissions)?|(agent settings and permissions|settings))\.?$/i,
      (m) => {
        const sc = m[1].toLowerCase() === 'project' ? '项目' : '工作区';
        if (m[4]) return `管理${sc}${m[4].toLowerCase().includes('agent') ? ' Agent 设置与权限' : '设置'}。`;
        const res = m[2].toLowerCase() === 'folders' ? '文件夹' : '资源';
        const tail = m[3] ? (m[3].includes('agent') ? '、Agent 设置与权限' : '与设置') : '';
        return `管理${sc}${res}${tail}。`;
      },
    ],
    [/^Maximum\s+(\d+)\s+attachments?\s+reached$/i, '已达到最多 $1 个附件上限'],
    [/^Marked\s+(\d+)\s+conversations?\s+as\s+read$/i, '已将 $1 个对话标记为已读'],
    [
      /^Model unavailable,\s*retrying(?:\s+in\s+([<0-9smhd]+(?:\s+\d+[smhd])*))?\s*\(attempt\s+(\d+)\/(\d+)\)$/i,
      (m) =>
        m[1]
          ? `模型暂不可用，${formatCompactDurationZh(m[1])}后重试（第 ${m[2]}/${m[3]} 次尝试）`
          : `模型暂不可用，正在重试（第 ${m[2]}/${m[3]} 次尝试）`,
    ],
    [/^(Monthly)\s+limit,\s*resets in\s+(.+)$/i, (m) => `每月限额，${formatCompactDurationZh(m[2])}后重置`],
  ],
  N: [
    [/^Never allow\s+(.+)$/i, '从不允许 $1'],
    [/^Next run\s+(.+?)\s+around\s+(.+)$/i, '下次运行：$1 约 $2'],
    [/^No messages in last\s+(\d+)\s+steps?\s*·\s*Load more$/i, '最近 $1 步内无消息 · 加载更多'],
    [/^No automations match\s+[“"](.+?)[”"]$/i, '没有匹配“$1”的自动化任务'],
    [/^No cookies found for\s+(\S(?:.*\S)?)\s+in Chrome\.?$/i, '未在 Chrome 中找到 $1 的 Cookie。'],
    [
      /^No\s+(sites|settings|connectors)\s+match\s+[“"](.+?)[”"]\.?$/i,
      (m) => `没有匹配“${m[2]}”的${ENTITY_MAP[m[1].toLowerCase()] || m[1]}`,
    ],
    [/^No matching languages for\s+[“"](.+?)[”"]\.?$/i, '没有匹配“$1”的语言'],
    [
      /^No (matching )?([a-z ]+?)( found(\. Switch locations to continue\.)?)?$/i,
      (m) => {
        const ent = ENTITY_MAP[m[2].toLowerCase()];
        if (!ent) return null;
        if (m[1]) return `没有匹配的${ent}`;
        if (m[4]) return `未找到${ent}，请切换位置以继续。`;
        return m[3] ? `未找到${ent}` : null;
      },
    ],
    [
      /^No\s+(plugins|MCP servers)\s+found for\s+[“"](.+?)[”"]\.?$/i,
      (m) => `未找到匹配“${m[2]}”的${m[1].toLowerCase() === 'plugins' ? '插件' : 'MCP 服务器'}。`,
    ],
    [
      /^No\s+([a-z][a-z ]{1,24}?)\s+found for$/i,
      (m) => {
        const ent = ENTITY_MAP[m[1].trim().toLowerCase()];
        return ent ? `未找到${ent}：` : null;
      },
    ],
    [
      /^No server is listening on port\s+(\d+)\s+inside the\s+(\S(?:.*\S)?)\s+workspace\.\s*Start it, or ask the agent to, then retry\.?$/i,
      '$2 工作区中端口 $1 上没有服务监听。请先启动服务或让 Agent 启动后重试。',
    ],
    [/^Nothing is running on port\s+(\d+)\.?$/i, '端口 $1 上没有运行任何服务'],
  ],
  O: [
    [/^Out of quota\s*·\s*resets in\s+(.+)$/i, (m) => `配额已用尽 · ${formatCompactDurationZh(m[1])}后重置`],
    [/^Opening\s+([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+)$/i, '正在打开 $1'],
    [/^Open\s+(\S(?:.*\S)?)\s+skill$/i, '打开 $1 技能'],
    [
      /^Open Settings(\s+again)?\s+for\s+(.+)$/i,
      (m, lk) => {
        if (!isSafeActionTarget(m[2])) return null;
        const pane = lk(m[2].trim()) ?? m[2].trim();
        return m[1] ? `重新打开「${pane}」设置` : `打开「${pane}」设置`;
      },
    ],
    [
      /^Opens the New Conversation screen for this\s+(project|workspace|group)$/i,
      (m) => `打开此${ENTITY_MAP[m[1].toLowerCase()] || m[1]}的新建对话页面`,
    ],
    [
      /^Open in\s+(.+)$/,
      (m, lk) => {
        if (!isSafeActionTarget(m[1])) return null;
        const t = m[1].trim();
        const z = lk(t) ?? t;
        return RE_HAS_CJK.test(z[0]!) && RE_HAS_CJK.test(z[z.length - 1]!)
          ? `在${z}中打开`
          : `在 ${z} 中打开`;
      },
    ],
    [/^Open\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `打开 ${m[1].trim()}` : null)],
  ],
  P: [
    [/^Page\s+(\d+)\s+failed to load$/i, '第 $1 页加载失败'],
    [/^Process exited with code\s+(-?\d+)(\.)?$/i, (m) => `进程已退出，退出码 ${m[1]}${m[2] ? '。' : ''}`],
    [/^Plan,\s*(\d+)\s+of\s+(\d+)\s+steps?\s+done$/i, '计划，已完成 $1/$2 步'],
    [/^Playback speed\s+([\d.]+)x$/i, '播放速度 $1x'],
    [/^Preview unavailable\s*[—–-]\s*(.+)$/i, '无法预览 — $1'],
    [/^Proceed with implementation plan and\s+(\d+)\s+comments?$/i, '按实施计划继续并附带 $1 条批注'],
    [
      /^Permanently delete your\s+(.+?)\s+conversations, projects, scheduled tasks, connected plugins and settings\. Data in the desktop app and your Google account are not affected\.?$/i,
      '永久删除您的$1对话、项目、定时任务、已连接插件与设置。桌面应用与 Google 账号中的数据不受影响。',
    ],
    [/^Publish\s+(\S(?:.*\S)?)\s+to origin$/i, '发布 $1 到远端'],
    [/^Published\s+(\S(?:.*\S)?)\s+to origin\.?$/i, '已发布 $1 到远端。'],
    [/^Push\s+(\d+)\s+commits?\s+to\s+(.+)$/i, '推送 $1 个提交到 $2'],
    [/^Pushed\s+(\d+)\s+commits?\s+to\s+(.+?)\.?$/i, '已推送 $1 个提交到 $2。'],
    [/^Pushed to\s+(.+?)\.?$/i, '已推送到 $1。'],
    [/^(Pressing|Pressed)\s+(.+?)\s+in Browser$/i, (m) => `${m[1].toLowerCase() === 'pressing' ? '正在' : '已在'}浏览器中按下 ${m[2].trim()}`],
    [/^Pressing\s+(.+)$/, (m) => (isSafeStatusTarget(m[1]) ? `正在按下 ${m[1].trim()}` : null)],
    [/^Pause\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `暂停 ${m[1].trim()}` : null)],
  ],
  Q: [[/^Question\s+(\d+)\s+of\s+(\d+)$/i, '第 $1/$2 题']],
  R: [
    [/^Running\s+for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i, (m) => `已运行 ${formatCompactDurationZh(m[1])}`],
    [/^Resets in\s+(.+)$/i, (m) => `${formatCompactDurationZh(m[1])}后重置`],
    [/^Reset\s+(\d+)\s+overrides?$/i, '重置 $1 项覆盖'],
    [
      /^Retrying transcription\s*\(attempt\s+(\d+(?:\/\d+)?)\)(\.\.\.|…)?$/i,
      (m) => `正在重试转写（第 ${m[1]} 次尝试）${m[2] || !m[1].includes('/') ? '…' : ''}`,
    ],
    [/^Running\s+[“"](.+?)[”"]\s+now$/i, '正在立即运行“$1”'],
    [/^Recording exceeds 15MB limit\s*\(([^)]+)\)$/i, '录音超出 15MB 上限（$1）'],
    [/^Relaunch\s+(.+?)\s+for\s+(.+)$/i, '为 $2 重启 $1'],
    [/^Restarted\s+"(.+)"\.?$/i, '已重启“$1”。'],
    [/^Remove\s+(\S(?:.*\S)?)\s+from\s+Recent$/i, '从最近记录移除 $1'],
    [
      /^Remove this conversation from its\s+(project|workspace|group)\?$/i,
      (m) => `将此对话从此${ENTITY_MAP[m[1].toLowerCase()] || m[1]}中移除？`,
    ],
    [/^Remove context from\s+(.+)$/i, (m) => (isSafeStatusTarget(m[1]) ? `移除 ${m[1].trim()} 的上下文` : null)],
    [
      /^Remove from\s+(.+)$/i,
      (m) => {
        if (!isSafeStatusTarget(m[1])) return null;
        const t = m[1].trim();
        const ent = ENTITY_MAP[t.toLowerCase()];
        return ent ? `从${ent}中移除` : `从 ${t} 中移除`;
      },
    ],
    [/^Run\s+(.+?)\s+now$/i, (m) => (isSafeActionTarget(m[1]) ? `立即运行 ${m[1].trim()}` : null)],
    [/^Reading\s+(.+)$/, (m) => (isSafeStatusTarget(m[1]) ? `正在读取 ${m[1].trim()}` : null)],
    [/^Remove\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `移除 ${m[1].trim()}` : null)],
    [/^Restart\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `重启 ${m[1].trim()}` : null)],
    [/^Resume\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `继续 ${m[1].trim()}` : null)],
  ],
  S: [
    [/^See all\s*\((\d+)\)$/i, '查看全部 ($1)'],
    [
      /^See\s+(\d+)\s+more\s+(conversations?|projects?|items?|files?|plugins?|skills?|agents?|subagents?|tasks?|messages?|results?|matches?|changes?|comments?|threads?)$/i,
      (m) => `查看另外 ${m[1]} ${COUNT_ENTITY_MAP[m[2].toLowerCase()] || m[2]}`,
    ],
    [/^See\s+(\d+)\s+more$/i, '查看更多 ($1)'],
    [
      /^See more\s+([a-z ]+)$/i,
      (m) => {
        const ent = ENTITY_MAP[m[1].trim().toLowerCase()];
        return ent ? `查看更多${ent}` : null;
      },
    ],
    [/^Scroll to:\s*(.+?)\s+on page\s+(\d+)$/i, '滚动至第 $2 页：$1'],
    [/^Show more\s*\((\d+)\)$/i, '显示更多 ($1)'],
    [/^Show submitted\s*\((\d+)\)$/i, '显示已提交 ($1)'],
    [/^Show\s+(\d+)\s+more\s*\((\d+)\s+remaining\)$/i, '显示更多 $1 项（剩余 $2 项）'],
    [/^Show\s+(\d+)\s+more\s+linked\s+artifacts?$/i, '显示更多 $1 个关联产物'],
    [/^Show\s+(\d+)\s+more\s+subagents?$/i, '显示另外 $1 个子 Agent'],
    [/^Show\s+(\d+)\s+more$/i, '显示更多 ($1)'],
    [/^Send all\s*\((\d+)\)$/i, '全部发送 ($1)'],
    [/^Show in Sidebar\s*\((\d+)\/(\d+)\)$/i, '在侧边栏显示 ($1/$2)'],
    [/^Show\s+(\S(?:.*\S)?)\s+in\s+sidebar$/i, '在侧边栏显示 $1'],
    [/^Show\s+(.+?)\s+in the list again$/i, (m) => (isSafeActionTarget(m[1]) ? `在列表中重新显示 ${m[1].trim()}` : null)],
    [/^Show\s+(.+?)\s+in\s+folder$/i, '在文件夹中显示 $1'],
    [/^Showing first\s+(\d+)\s+references?$/i, '仅显示前 $1 条引用'],
    [/^Showing latest\s+(\d+)\s+(browser|computer)\s+steps?$/i, (m) => `当前显示最近 ${m[1]} 个${m[2].toLowerCase() === 'browser' ? '浏览器' : '电脑操控'}步骤`],
    [/^Showing\s+(\d+)\s+of\s+(\d+)(\s+instances)?$/i, (m) => `当前显示 ${m[1]}/${m[2]}${m[3] ? ' 个实例' : ''}`],
    [/^Showing all\s+(\d+)\s+instances$/i, '显示全部 $1 个实例'],
    [/^Show\s+(\d+)\s+earlier\s+steps?$/i, '显示更早的 $1 步'],
    [/^Show\s+(\d+)\s+breakdowns?$/i, '展开明细 ($1 项)'],
    [/^Scroll to Bottom\s*\((\d+)\s+unread\)$/i, '滚动到底部（$1 条未读）'],
    [/^Still thinking,\s*(\d+)\s+seconds?$/i, '仍在思考，已用 $1 秒'],
    [/^Step\s+(\d+)\s+of\s+(\d+)$/i, '第 $1/$2 步'],
    [/^Saved Gemini API key ending in\s+(.+)$/i, '已保存尾号为 $1 的 Gemini API 密钥'],
    [
      /^Save rule to always allow\s+(.+?)\?$/i,
      (m) => {
        const tgt = m[1].trim();
        const mapped = APPROVAL_PROMPT_MAP[tgt.toLowerCase()];
        return `保存规则以始终允许${mapped ?? ` ${tgt}`}？`;
      },
    ],
    [/^Started\s+"(.+)"\.?$/i, '已启动“$1”。'],
    [
      /^Started (during|from)\s+[“"](.+?)[”"]\.\s*Show in (main|subagent) conversation$/i,
      (m) =>
        `${m[1].toLowerCase() === 'during' ? '启动于' : '发起自'}“${m[2]}”。在${m[3].toLowerCase() === 'main' ? '主对话' : '子 Agent 对话'}中查看`,
    ],
    [/^Search Google for "(.+)"$/, '使用 Google 搜索“$1”'],
    [/^Search match on page\s+(\d+)$/i, '第 $1 页上的搜索匹配'],
    [/^Searching\s+(.+)$/, (m) => (isSafeStatusTarget(m[1]) ? `正在搜索 ${m[1].trim()}` : null)],
    [/^Select project,\s*current:\s*(.+)$/i, '选择项目，当前：$1'],
    [/^Select Sidebar Item\s+(\d+)$/i, '选择侧边栏第 $1 项'],
    [/^Select\s+(.+?)\s+Theme$/i, '选择 $1 主题'],
    [/^SSH Config\s*\((.+)\)$/i, 'SSH 配置 ($1)'],
    [/^Switch environment\s*\((.+)\)$/i, '切换运行环境 ($1)'],
    [/^Sort and filter conversations\s*\((\d+)\s+active\)$/i, '排序与筛选对话（已启用 $1 项）'],
    [/^Source\s+(\d+)$/i, '来源 $1'],
    [/^Stop\s+(\d+)\s+selected$/i, '停止已选的 $1 项'],
    [/^Stop\s+(.+?)\?$/i, (m) => (isSafeActionTarget(m[1]) ? `停止 ${m[1].trim()}？` : null)],
    [/^Sign in to\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `登录到 ${m[1].trim()}` : null)],
    [/^Set up\s+(.+)$/, (m) => (isSafeActionTarget(m[1]) ? `配置 ${m[1].trim()}` : null)],
    [/^System default\s*\((.+)\)$/i, '系统默认（$1）'],
  ],
  T: [
    [/^timer\s*\((.+)\)$/i, '计时器 ($1)'],
    [/^Thought for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i, (m) => `已思考 ${formatCompactDurationZh(m[1])}`],
    [/^Thinking for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i, (m) => `正在思考 ${formatCompactDurationZh(m[1])}`],
    [/^Thinking\s*\(([0-9smhd]+(?:\s+\d+[smhd])*)\)(?:\.\.\.|…)$/i, (m) => `正在思考（${formatCompactDurationZh(m[1])}）…`],
    [/^The folder\s+[“"](.+?)[”"]\s+does not exist\.\s*Would you like to create it\?$/i, '文件夹“$1”不存在，是否创建？'],
    [/^The preview did not respond on port\s+(\d+)\.?$/i, '端口 $1 上的预览未响应。'],
    [/^The MCP server\s+"(.+?)"(.*)\s+failed to start\.?$/i, (m) => `MCP 服务器“${m[1]}”${m[2] ? ` ${m[2].trim()}` : ''} 启动失败。`],
    [/^The\s+(.+?)\s+MCP server requires configuration parameters before it can be started\.?$/i, '$1 MCP 服务器需要先配置参数才能启动。'],
    [/^The browser blocked the download of\s+(.+)$/i, '浏览器已阻止下载 $1'],
    [/^This deletes\s+(\d+)\s+call recordings?\s*\(([^)]+)\)\s+from your machine\.\s*You can't undo this\.?$/i, '此操作将从本机删除 $1 条通话录音（$2），且无法撤销。'],
    [/^This deletes\s+(.+?)\s*\(([^)]+)\)\s+from your machine\.\s*You can't undo this\.?$/i, '此操作将从本机删除 $1（$2），且无法撤销。'],
    [/^This (project|workspace) isn't available here right now\.?$/i, (m) => `此${m[1].toLowerCase() === 'project' ? '项目' : '工作区'}当前不可用。`],
    [/^This window's agents, files, and terminals are on\s+(.+?)\.?$/i, '当前窗口的 Agent、文件与终端均运行于 $1。'],
    [/^Typed\s+'(.+?)'\s+in Browser$/i, '已在浏览器中输入“$1”'],
    [/^Typing\s+'(.+?)'\s+in Browser$/i, '正在浏览器中输入“$1”'],
    [/^Trust folders in\s+(.+?)\?$/i, '信任 $1 中的文件夹？'],
    [/^Turn:\s*(\d+)\/(\d+)$/i, '轮次：$1/$2'],
    [/^Turn\s+(\d+)\s+of\s+(\d+)$/i, '第 $1/$2 轮'],
    [/^Turn\s+(\d+)$/i, '第 $1 轮'],
  ],
  U: [
    [/^Unfold lines\s+(\d+)\s*-\s*(\d+)$/i, '展开第 $1-$2 行'],
    [/^Until Tomorrow,\s*(.+?)\.?$/i, '延后至明天 $1。'],
    [
      /^Until\s+(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(\d{1,2}:\d{2}(?:\s*[AP]M)?)\.?$/i,
      (m) => `延后至${WEEKDAY_SHORT_MAP[m[1].toLowerCase()] || m[1]} ${m[2].trim()}。`,
    ],
    [/^Unnamed\s+(Agent|skill)\s+(\d+)$/i, (m) => `未命名${m[1].toLowerCase() === 'agent' ? ' Agent ' : '技能 '}${m[2]}`],
    [/^Upload all local\s*\((\d+)\)$/i, '上传全部本地文件 ($1)'],
    [/^Uploading\s+(.+)$/, (m) => (isSafeStatusTarget(m[1]) ? `正在上传 ${m[1].trim()}` : null)],
    [/^Use banked reset\s*\((\d+)\s+left\)$/i, '使用储备重置（剩余 $1 次）'],
    [/^Using browser\s*·\s*(.+)$/i, '正在使用浏览器 · $1'],
    [
      /^Updated\s+(?:((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}|\d{1,2}月\d{1,2}日),\s*)?((?:上午|下午)?\s*\d{1,2}:\d{2}(?:\s*[AP]M)?)$/,
      (m) => formatUpdatedAtZh(m[1], m[2]),
    ],
  ],
  V: [
    [/^Version\s+([\d.]+(?:\s*·\s*\S+)?)$/i, '版本 $1'],
    [/^Verified by\s+(.+)$/i, '已由 $1 验证'],
    [/^Voice Speed,\s*([\d.]+)x$/i, '语音速度，$1x'],
    [/^View\s+(.+?)\s+full\s+screen$/i, '全屏查看 $1'],
    [
      /^View archived in the sidebar\s*\((?:!\[[^\]]*\]\(icon:\/\/[^)]+\)\s*)?(Customize Sidebar|Display options menu|menu)\)\.?$/i,
      (m) => {
        const k = m[1].toLowerCase();
        return `可在侧边栏（${k === 'customize sidebar' ? '自定义侧边栏' : k === 'menu' ? '筛选菜单' : '显示选项菜单'}）中查看已归档内容。`;
      },
    ],
    [/^View\s+(\d+)\s+help(?:\s+items?)?\s+and\s+(\d+)\s+side\s+questions?$/i, '查看 $1 条帮助和 $2 条旁路提问'],
    [/^View\s+(\d+)\s+help(?:\s+items?)?$/i, '查看 $1 条帮助'],
    [/^View\s+(\d+)\s+side\s+questions?$/i, '查看 $1 条旁路提问'],
  ],
  W: [
    [/^(Weekly)\s+limit,\s*resets in\s+(.+)$/i, (m) => `每周限额，${formatCompactDurationZh(m[2])}后重置`],
    [/^Worked for\s+([<0-9smhd]+(?:\s+[<0-9smhd]+)*)\s*·\s*(\d+)\s+updates?$/i, (m) => `已执行 ${formatCompactDurationZh(m[1])} · ${m[2]} 条进展`],
    [/^Worked for\s+([<0-9smhd]+(?:\s+\d+[smhd])*)$/i, (m) => `已执行 ${formatCompactDurationZh(m[1])}`],
    [/^Welcome to\s+(.+?)!$/i, '欢迎使用 $1！'],
    [/^Where the agent runs,\s*current:\s*(.+)$/i, (m, lk) => `Agent 运行位置，当前：${lk(m[1].trim()) ?? m[1].trim()}`],
    [/^Waiting for your input:\s*(.+)$/i, '正在等待您的输入：$1'],
    [
      /^Waiting on\s+(.+)$/i,
      (m, lk) => {
        if (!isSafeStatusTarget(m[1])) return null;
        const t = m[1].trim();
        const z = ENTITY_MAP[t.toLowerCase()] ?? lk(t) ?? lk(t[0]!.toUpperCase() + t.slice(1)) ?? t;
        return joinZh('正在等待', z);
      },
    ],
    [/^Waiting for command completion\s*\(up to\s+(\d+)\s+seconds?\)$/i, '正在等待命令完成（最多 $1 秒）'],
    [
      /^Waiting for approval to\s+(run \(unsandboxed\)|grant administrator access|download from|run|read|write|use|access)(?::\s*(.+))?$/i,
      (m) => `正在等待批准${APPROVAL_ACTION_MAP[m[1].toLowerCase()] || m[1]}${m[2]?.trim() ? `：${m[2].trim()}` : ''}`,
    ],
  ],
  Y: [
    [/^You have\s+(\d+)\s+conversations in progress\.\s*Updating will cancel them and you'll need to manually restart them\.?$/i, '当前有 $1 个进行中的对话。更新将取消这些对话，完成后需手动重启。'],
    [/^You have\s+(\d+)\s+conversations in progress\.\s*Updating will interrupt them, and they will automatically resume once the update completes\.?$/i, '当前有 $1 个进行中的对话。更新将短暂中断它们，并在更新完成后自动恢复。'],
    [/^You're signing in on\s+(.+?)\.\s*Your sign-in stays on that machine\.?$/i, '您正在 $1 上登录，登录状态仅保存在该设备上。'],
    [
      /^You have used (some|all|most) of your (weekly|5-hour|five-hour|daily) limit,?\s*it will fully refresh in (.*)\.?$/i,
      (m) => {
        const d = m[1].toLowerCase();
        const deg = d === 'some' ? '部分' : d === 'all' ? '全部' : '大部分';
        const typ = LIMIT_TYPE_MAP[m[2].toLowerCase()] || m[2];
        const ts = m[3]
          .replace(/\.$/, '')
          .replace(/(\d+)\s*days?/gi, '$1 天')
          .replace(/(\d+)\s*hours?/gi, '$1 小时')
          .replace(/(\d+)\s*minutes?/gi, '$1 分钟')
          .replace(/(\d+)\s*seconds?/gi, '$1 秒')
          .replace(/,\s*/g, ' ')
          .trim();
        return `您已消耗${deg}${typ}额度，将在 ${ts} 后完全重置。`;
      },
    ],
    [
      /^You have not used any of your (weekly|5-hour|five-hour|daily) limit\.?$/i,
      (m) => `您尚未消耗任何${LIMIT_TYPE_MAP[m[1].toLowerCase()] || m[1]}额度。`,
    ],
    [
      /^Your\s+(5-hour|five-hour|weekly|daily)\s+usage limit has been reached\.\s*It will refresh on\s+(.+?)\.?$/i,
      (m) =>
        `${joinZh('您的', `${LIMIT_TYPE_MAP[m[1].toLowerCase()] || m[1]}使用限额已用尽`)}，将于 ${m[2].trim()} 重置。`,
    ],
    [
      /^Your quota for\s+(.+?)\s+will reset on\s+(.+?)(?:\.\s*(Switch to another available model to continue))?\.?$/i,
      (m) => {
        const tgt = m[1].trim().toLowerCase() === 'this model' ? '当前模型' : m[1].trim();
        return `${joinZh(tgt, '的配额')}将于 ${m[2].trim()} 重置。${m[3] ? '请切换其他可用模型继续使用。' : ''}`;
      },
    ],
    [
      /^You need(?:\s+at least\s+(\d+(?:,\d+)*)|\s+more)\s+AI Credits to send messages\.\s*To continue using\s+(.+?)\s+now,\s*purchase more AI Credits\.?$/i,
      (m) => {
        const need = m[1] ? `至少 ${m[1]} 个` : '更多';
        const tgt = m[2].trim().toLowerCase() === 'this model' ? '当前模型' : m[2].trim();
        return `需要${need} AI Credits 才能发送消息。${joinZh('如需立即继续使用', tgt)}，请购买更多 AI Credits。`;
      },
    ],
  ],
  Z: [
    [/^Zoom\s+(\d+)%,\s*reset to fit$/i, '缩放 $1%，点击重置为适配视图'],
    [/^Zipping\s+(.+?)(?:\.\.\.|…)$/i, '正在打包 $1…'],
  ],
};

function runRules(s: string, rules: readonly DynRule[] | undefined, lk: LookupFn): string | null {
  if (!rules) return null;
  for (let i = 0; i < rules.length; i += 1) {
    const [re, tpl] = rules[i]!;
    const m = s.match(re);
    if (!m) continue;
    if (typeof tpl === 'function') {
      const res = tpl(m, lk);
      if (res !== null) return res;
    } else {
      return tpl.replace(/\$(\d)/g, (_, idx) => (m[Number(idx)] ?? '').trim());
    }
  }
  return null;
}

const VERB_COMP_MAP = /*#__PURE__*/ expandMap(
  'Open=打开;Close=关闭;Delete=删除;Remove=移除;Add=添加;New=新建;Edit=编辑;Copy=复制;Hide=隐藏;' +
    'Show=显示;Enable=启用;Disable=禁用;Install=安装;Configure=配置;Connect=连接;Disconnect=断开;' +
    'Restart=重启;Pause=暂停;Resume=继续;View=查看;Clear=清除;Reset=重置;Save=保存;Search=搜索;' +
    'Export=导出;Import=导入;Manage=管理;Rename=重命名;Archive=归档;Select=选择;Create=创建;' +
    'Update=更新;Refresh=刷新;Download=下载;Upload=上传;No=暂无;All=全部;Loading=正在加载;' +
    'Check=检查;Switch=切换;Toggle=切换;Pin=置顶;Unpin=取消置顶;Expand=展开;Collapse=折叠;' +
    'Retry=重试;Stop=停止;Start=启动;Send=发送;Cancel=取消;Reject=拒绝;Accept=接受;Approve=批准;' +
    'Deny=拒绝;Revoke=撤销;Revert=回退;Restore=恢复;Fork=分叉;Move=移动;Share=分享;Filter=筛选;' +
    'Sort=排序;Change=更改;Choose=选择;Pick=选择;Use=使用;Enter=输入;Paste=粘贴;Insert=插入'
);

const RE_VERB_COMP = /^([A-Z][a-z]+)\s+(.+)$/;

function joinZh(left: string, right: string): string {
  if (!left || !right) return left + right;
  return RE_HAS_CJK.test(left[left.length - 1]!) && RE_HAS_CJK.test(right[0]!)
    ? `${left}${right}`
    : `${left} ${right}`;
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

  const lookupExact: LookupFn = (trimmed: string): string | null => {
    if (!trimmed || trimmed.startsWith('/')) return null;
    if (trimmed.length <= maxExactKeyLen + 2) {
      if (Object.prototype.hasOwnProperty.call(exactDict, trimmed)) {
        return exactDict[trimmed];
      }
      if (trimmed.indexOf(' ') !== -1) {
        const hit = lowerDict[trimmed.toLowerCase()];
        if (typeof hit === 'string') return hit;
      }
    }
    if (trimmed.length <= 120) {
      const packed = PACKED_UI_PHRASES_ZH[trimmed.toLowerCase()];
      if (typeof packed === 'string') return packed;
    }
    return null;
  };

  const resolveVerbPhrase = (rawPhrase: string): string | null => {
    const s = rawPhrase.trim();
    if (!s) return null;
    const direct = lookupExact(s) ?? lookupExact(s[0]!.toUpperCase() + s.slice(1));
    if (direct) return direct;
    if (s.indexOf(' ') > 0) {
      const m = s.match(/^([A-Za-z]+)\s+(.+)$/);
      if (m) {
        const cap = m[1]![0]!.toUpperCase() + m[1]!.slice(1).toLowerCase();
        const vz = VERB_COMP_MAP[cap];
        if (vz) {
          const rest = m[2]!.trim();
          const rz = lookupExact(rest) ?? (rest ? lookupExact(rest[0]!.toUpperCase() + rest.slice(1)) : null);
          if (rz) return joinZh(vz, rz);
        }
      }
    }
    return null;
  };

  const dynCache = new Map<string, string | null>();
  const MAX_DYN_CACHE = 512;

  const translateDynamicCore = (trimmed: string): string | null => {
    if (trimmed.length > MAX_DYNAMIC_TRANSLATE_LEN) return null;
    const hit = dynCache.get(trimmed);
    if (hit !== undefined) return hit;
    const res = translateDynamicUncached(trimmed);
    if (dynCache.size >= MAX_DYN_CACHE) {
      const oldest = dynCache.keys().next().value;
      if (oldest !== undefined) dynCache.delete(oldest);
    }
    dynCache.set(trimmed, res);
    return res;
  };

  const translateDynamicUncached = (trimmed: string): string | null => {
    const c0 = trimmed.charCodeAt(0);

    if (trimmed.startsWith('⚠️')) {
      const mLat = trimmed.match(/^⚠️\s*Failed to render LaTeX:\s*(.+)$/i);
      if (mLat) return `⚠️ LaTeX 渲染失败：${mLat[1].trim()}`;
    }

    // Status bar clauses & comma-joined combinations ("Waiting for 8m timer, 28s left")
    if ((c0 >= 48 && c0 <= 57) || c0 === 60 || c0 === 87 || c0 === 119) {
      if (trimmed.includes(', ')) {
        const parts = trimmed.split(', ');
        if (parts.length <= 4) {
          const mapped = parts.map(translateStatusBarClause);
          if (mapped.every((x) => x !== null)) return mapped.join('，');
        }
      } else {
        const single = translateStatusBarClause(trimmed);
        if (single) return single;
      }
    }

    // First-character bucket dispatch
    const bucketKey = c0 >= 48 && c0 <= 57 ? '0' : trimmed[0].toUpperCase();
    if (bucketKey === '0') {
      const numHit = runRules(trimmed, BUCKET_RULES['0'], lookupExact);
      if (numHit !== null) return numHit;
    } else if (c0 === 44 || c0 === 43 || c0 === 40 || c0 === 183) {
      return runRules(trimmed, BUCKET_RULES[bucketKey], lookupExact);
    } else {
      // Cross-initial structured families (check before generic verb fallbacks inside buckets)
      const mRelDay = trimmed.match(RE_REL_DAY_TIME);
      if (mRelDay) return `${REL_DAY_MAP[mRelDay[1].toLowerCase()] || mRelDay[1]} ${mRelDay[2]}`;
      const mSchAt = trimmed.match(RE_SCHEDULE_AT);
      if (mSchAt) return `${SCHEDULE_DAY_MAP[mSchAt[1].toLowerCase()] || mSchAt[1]} ${mSchAt[2].trim()}`;
      const mSideT = trimmed.match(RE_SIDEBAR_AGENTS_TOAST);
      if (mSideT) {
        const act = mSideT[1].toLowerCase() === 'added' ? '已添加' : '已隐藏';
        const dir = mSideT[3].toLowerCase() === 'to' ? ' 到侧边栏' : '（从侧边栏）';
        const subj = mSideT[2].trim().replace(/^(\d+)\s+team agents?$/i, '$1 个团队 Agent');
        return `${act} ${subj}${dir}`;
      }
      const mLiveV = trimmed.match(RE_LIVE_VOICE_MODE);
      if (mLiveV) return `${mLiveV[1].toLowerCase().startsWith('live') ? '实时对话' : '语音模式'}，${mLiveV[2].trim()}`;
      const mNb = trimmed.match(RE_NOTEBOOK_EXEC);
      if (mNb) {
        const v = mNb[1].toLowerCase();
        const obj = mNb[2] ? ' Notebook 单元格' : ' Notebook';
        return v === 'executing' ? `正在执行${obj}` : v === 'executed' ? `已执行${obj}` : `执行${obj}失败`;
      }
      const mSendCmd = trimmed.match(RE_SEND_CMD_INPUT_STATE);
      if (mSendCmd) {
        const st = mSendCmd[1].toLowerCase();
        const pre =
          st === 'rejected'
            ? '已拒绝向命令发送'
            : st === 'sent'
              ? '已向命令发送'
              : st === 'suggested'
                ? '建议向命令发送'
                : '向命令发送';
        return `${pre}${mSendCmd[2].toLowerCase() === 'input' ? '输入' : '终止请求'}${st === 'error' ? '失败' : ''}`;
      }
      const mSrchQ = trimmed.match(RE_SEARCHED_QUOTED);
      if (mSrchQ) {
        const p = mSrchQ[1].toLowerCase();
        const zh =
          p === 'searched for'
            ? '已搜索'
            : p === 'searched web:'
              ? '已网页搜索'
              : p === 'code search:'
                ? '代码搜索'
                : p === 'browser task:'
                  ? '浏览器任务'
                  : '已生成图片';
        return `${zh}“${mSrchQ[2]}”`;
      }
      const mAnDots = trimmed.match(RE_ANALYZING_DOTS);
      if (mAnDots && isSafeStatusTarget(mAnDots[2])) {
        const v = mAnDots[1].toLowerCase();
        return `${v === 'analyzing' ? '正在分析' : v === 'checking' ? '正在检查' : '正在排序'} ${mAnDots[2].trim()}…`;
      }
      if (trimmed.indexOf(':') > 0) {
        const mCol = trimmed.match(RE_TIMELINE_COLON);
        if (mCol) {
          const lblZh = TIMELINE_COLON_MAP[mCol[1].toLowerCase()];
          if (lblZh) {
            const valRaw = mCol[2].trim();
            return `${lblZh}：${lookupExact(valRaw) ?? valRaw}`;
          }
        }
      }
      const mActP = trimmed.match(RE_ACTION_PREFIX);
      if (mActP && isSafeStatusTarget(mActP[2])) {
        const tpl = ACTION_PREFIX_MAP[mActP[1].toLowerCase()];
        if (tpl) {
          const valRaw = mActP[2].trim();
          const valZh = mActP[1].toLowerCase() === 'back to' ? (lookupExact(valRaw) ?? valRaw) : valRaw;
          return tpl.replace('$|', () => valZh);
        }
      }
      if ((bucketKey === 'E' || bucketKey === 'R') && RE_EPHEMERAL_SUMMARY.test(trimmed)) {
        return trimmed.split(/,\s*/).map(translateEphemeralClause).join('、');
      }
      const mConvOp = (bucketKey === 'C' || bucketKey === 'F') ? trimmed.match(RE_CONV_OP) : null;
      if (mConvOp) {
        const a = mConvOp[2].toLowerCase();
        return mConvOp[1][0] === 'C'
          ? `无法${CONV_OP_MAP[a] || mConvOp[2]}`
          : `${a === 'mark as unread' ? '标记对话为未读' : CONV_OP_MAP[a] || mConvOp[2]}失败`;
      }
      const mPageDev = (bucketKey === 'T' || bucketKey === 'A') ? trimmed.match(RE_PAGE_DEV) : null;
      if (mPageDev) {
        const dev = DEVICE_KIND_MAP[mPageDev[2].toLowerCase()] || mPageDev[2];
        return `${mPageDev[1][0] === 'T' ? '此页面' : '此页面中的内嵌页面'}请求连接到${dev}`;
      }
      const mSysApp = (bucketKey === 'A' || bucketKey === 'E') ? trimmed.match(RE_SYS_APP_SETUP) : null;
      if (mSysApp) {
        const head = mSysApp[1][0] === 'A' ? '在系统设置中添加该应用并启用权限。' : '在系统设置中启用该应用，或将其拖入列表中。';
        return `${head}${mSysApp[2] ? '若已启用，请先移除再重新添加。' : ''}`;
      }
      const mAmend = (bucketKey === 'A' || bucketKey === 'S') ? trimmed.match(RE_AMEND_COMMIT) : null;
      if (mAmend) {
        const head = mAmend[1][0] === 'A' ? '将已暂存的变更追加修订到当前提交' : '暂存并将所有变更追加修订到当前提交';
        return `${head}${mAmend[2] ? '。该提交已推送，修订后需要强制推送。' : ''}`;
      }
      const mOutSet = (bucketKey === 'A' || bucketKey === 'S') ? trimmed.match(RE_OUTSIDE_SETTINGS) : null;
      if (mOutSet) {
        const sc = mOutSet[2].toLowerCase() === 'projects' ? '项目' : '工作区';
        return `${sc}外独立对话的${mOutSet[1][0] === 'A' ? ' Agent 设置与权限' : '设置'}。`;
      }
      const mSrvCon = (bucketKey === 'E' || bucketKey === 'Y') ? trimmed.match(RE_SERVER_CONNECT) : null;
      if (mSrvCon) {
        const kind = mSrvCon[2].toLowerCase() === 'hostname' ? '主机名' : ' URL ';
        return mSrvCon[1] ? `您的连接已过期，请输入服务器${kind}以重新连接。` : `请输入服务器${kind}以连接账号。`;
      }

      // Compositional Verb + KnownNoun fallback (strictly requires exact dictionary hit on the object)
      if (trimmed.indexOf(' ') > 0) {
        if (trimmed.startsWith('Click to ')) {
          const rz = resolveVerbPhrase(trimmed.slice(9));
          if (rz) return joinZh('点击', rz);
        } else if (trimmed.startsWith('Failed to ')) {
          const rz = resolveVerbPhrase(trimmed.slice(10));
          if (rz) return `${rz}失败`;
        } else if (trimmed.startsWith("Couldn't ") || trimmed.startsWith('Unable to ') || trimmed.startsWith('Could not ')) {
          const off = trimmed.startsWith("Couldn't ") ? 9 : 10;
          const rz = resolveVerbPhrase(trimmed.slice(off));
          if (rz) return joinZh('无法', rz);
        } else {
          const mVc = trimmed.match(RE_VERB_COMP);
          if (mVc) {
            const vz = VERB_COMP_MAP[mVc[1]!];
            if (vz) {
              const rest = mVc[2]!.trim();
              const rz = lookupExact(rest) ?? (rest ? lookupExact(rest[0]!.toUpperCase() + rest.slice(1)) : null);
              if (rz) return joinZh(vz, rz);
            }
          }
        }
      }

      const bucketHit = runRules(trimmed, BUCKET_RULES[bucketKey], lookupExact);
      if (bucketHit !== null) return bucketHit;
    }

    const resolveHead = (h: string): string =>
      lookupExact(h) ?? runRules(h, BUCKET_RULES['0'], lookupExact) ?? h;

    // Trailing suffix fallbacks
    const lastCh = trimmed.charCodeAt(trimmed.length - 1);
    if (lastCh === 41) {
      for (let i = 0; i < RE_SUFFIX_LIST.length; i += 1) {
        const [re, label] = RE_SUFFIX_LIST[i]!;
        if (re.test(trimmed)) {
          const base = trimmed.replace(re, '').trim();
          if (base) return `${lookupExact(base) ?? base}${label}`;
        }
      }
      if (trimmed.endsWith('(click to retry)')) {
        const mDlR = trimmed.match(RE_TRAILING_DL_RETRY);
        if (mDlR) return `${mDlR[1].trim()} — 下载失败（点击重试）`;
      }
    } else if (lastCh === 115 || lastCh === 83) {
      const mTok = trimmed.match(RE_TOKENS_LABEL);
      if (mTok) {
        const lbl = mTok[1].trim();
        return `${lookupExact(lbl) ?? lbl}：${mTok[2]} tokens`;
      }
      const mInv = trimmed.match(RE_REVIEW_PROJECT_INVITES);
      if (mInv) return `${resolveHead(mInv[1].trim())}，查看项目邀请`;
    } else if (lastCh >= 48 && lastCh <= 57) {
      const mAnn = trimmed.match(RE_PAGE_ANNOTATION);
      if (mAnn) return `第 ${mAnn[2]} 页上的 ${mAnn[1].trim()} 批注`;
    } else if (lastCh === 46) {
      const low = trimmed.toLowerCase();
      if (low.endsWith('click to retry.')) {
        const mRet = trimmed.match(RE_TRAILING_RETRY);
        if (mRet) return `${lookupExact(mRet[1].trim()) ?? mRet[1].trim()}。点击重试。`;
      } else if (low.endsWith('try again.') || low.endsWith('option below instead.')) {
        const mCsc = trimmed.match(RE_COULDNT_SAVE_CHOICE);
        if (mCsc) {
          const tail = mCsc[2].toLowerCase().startsWith('change')
            ? '无法保存此更改，请重试。'
            : '无法保存此选择，请改选下方选项。';
          return `${mCsc[1].trim()} ${tail}`;
        }
      } else if (low.endsWith('plugins.')) {
        const mOrgDis = trimmed.match(RE_BUNDLE_MANAGED_ORG_DISABLE);
        if (mOrgDis) {
          return `${resolveHead(mOrgDis[1].trim())}。由您所在的组织托管，禁用此插件包会关闭其包含的插件。`;
        }
      } else if (low.endsWith('installed.')) {
        const mBunOnly = trimmed.match(RE_BUNDLE_DISABLING_ONLY);
        if (mBunOnly) {
          return `${resolveHead(mBunOnly[1].trim())}。禁用或移除此插件包仅影响由其安装的插件。`;
        }
      } else if (low.endsWith('organization.')) {
        const mOrg = trimmed.match(RE_BUNDLE_MANAGED_ORG);
        if (mOrg) return `${resolveHead(mOrg[1].trim())}。由您所在的组织托管。`;
      } else if (low.endsWith('local workspace.')) {
        const mLocalWs = trimmed.match(RE_STARTING_LOCAL_WS);
        if (mLocalWs) return `${resolveHead(mLocalWs[1].trim())}。正在本地工作区中启动。`;
      }
    } else if (lastCh === 110 || lastCh === 78) {
      if (trimmed.endsWith(' plan')) {
        const mPl = trimmed.match(RE_TRAILING_PLAN_TOGGLE);
        if (mPl) {
          const h = mPl[1].trim();
          return `${lookupExact(h) ?? h}。${mPl[2].toLowerCase() === 'hide' ? '隐藏计划' : '显示计划'}`;
        }
      }
    } else if (lastCh === 100 || lastCh === 68) {
      if (trimmed.endsWith(' Update failed')) {
        const mUf = trimmed.match(RE_TRAILING_UPDATE_FAILED);
        if (mUf) return `${mUf[1].trim()} 更新失败`;
      }
    } else if (lastCh === 116 || lastCh === 84) {
      const mModLim = RE_MODEL_NAMED_LIMIT_SUFFIX.exec(trimmed);
      if (mModLim && mModLim.index > 0) {
        const modelPart = trimmed.slice(0, mModLim.index).trim();
        if (modelPart) return `${modelPart} ${NAMED_PERIOD_MAP[mModLim[1].toLowerCase()] || mModLim[1]}限额`;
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
    if (replacement === null) {
      if (trimmed.endsWith('.')) {
        if (trimmed.endsWith('...')) {
          const stem = trimmed.slice(0, -3);
          const alt = lookupExact(`${stem}…`) ?? resolveVerbPhrase(stem);
          if (alt !== null) {
            replacement = alt.endsWith('…') ? `${alt.slice(0, -1)}...` : alt.endsWith('...') ? alt : `${alt}...`;
          }
        } else {
          const withoutDot = lookupExact(trimmed.slice(0, -1));
          if (withoutDot !== null) {
            replacement = withoutDot.endsWith('。') ? withoutDot : `${withoutDot}。`;
          }
        }
      } else if (trimmed.endsWith('…')) {
        const stem = trimmed.slice(0, -1);
        const alt = lookupExact(`${stem}...`) ?? resolveVerbPhrase(stem);
        if (alt !== null) {
          replacement = alt.endsWith('...') ? `${alt.slice(0, -3)}…` : alt.endsWith('…') ? alt : `${alt}…`;
        }
      } else if (trimmed.endsWith(':')) {
        const stem = resolveVerbPhrase(trimmed.slice(0, -1));
        if (stem !== null) {
          replacement = stem.endsWith('：') ? stem : `${stem}：`;
        }
      }
    }
    if (replacement !== null) {
      if (RE_HAS_CJK.test(replacement) && RE_PURE_ALPHA.test(raw)) {
        return replacement;
      }
      return replaceTrimmed(raw, trimmed, replacement);
    }

    if (hasNonAlphaExactKey && !RE_HAS_ALPHA.test(trimmed)) return null;
    const dyn = translateDynamicCore(trimmed);
    return dyn !== null ? replaceTrimmed(raw, trimmed, dyn) : null;
  };

  return { lookupExact, translate };
}
