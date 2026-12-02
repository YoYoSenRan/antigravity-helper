import type { TurnProgressPhase } from './progress.ts';

export type PetPresetId = 'clay' | 'oat' | 'mist' | 'slate';
export type PetMotionMode = 'dock' | 'walk';
export type PetCompanionMode = 'solo' | 'duo' | 'trio';

export const PET_PRESET_IDS: readonly PetPresetId[] = ['clay', 'oat', 'mist', 'slate'];
export const PET_MOTION_MODES: readonly PetMotionMode[] = ['dock', 'walk'];
export const PET_COMPANION_MODES: readonly PetCompanionMode[] = ['solo', 'duo', 'trio'];

export interface PetConfig {
  enabled: boolean;
  preset: PetPresetId;
  motion: PetMotionMode;
  companions: PetCompanionMode;
  glow: boolean;
  toast: boolean;
  interact: boolean;
  nightEaster: boolean;
}

export const DEFAULT_PET_CONFIG: PetConfig = {
  enabled: false,
  preset: 'clay',
  motion: 'dock',
  companions: 'trio',
  glow: true,
  toast: true,
  interact: true,
  nightEaster: true,
};

const VALID_PRESETS: ReadonlySet<string> = new Set(PET_PRESET_IDS);
const VALID_MOTIONS: ReadonlySet<string> = new Set(PET_MOTION_MODES);
const VALID_COMPANIONS: ReadonlySet<string> = new Set(PET_COMPANION_MODES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalizes untrusted partial JSON into a safe PetConfig with conservative defaults.
 */
export function normalizePetConfig(raw: unknown): PetConfig {
  const obj = isRecord(raw) ? raw : {};

  const rawPreset = typeof obj.preset === 'string' ? obj.preset.trim().toLowerCase() : '';
  const preset: PetPresetId = VALID_PRESETS.has(rawPreset)
    ? (rawPreset as PetPresetId)
    : DEFAULT_PET_CONFIG.preset;

  const rawMotion = typeof obj.motion === 'string' ? obj.motion.trim().toLowerCase() : '';
  const motion: PetMotionMode = VALID_MOTIONS.has(rawMotion)
    ? (rawMotion as PetMotionMode)
    : DEFAULT_PET_CONFIG.motion;

  const rawComp = typeof obj.companions === 'string' ? obj.companions.trim().toLowerCase() : '';
  const companions: PetCompanionMode =
    rawComp === 'side'
      ? 'trio'
      : VALID_COMPANIONS.has(rawComp)
        ? (rawComp as PetCompanionMode)
        : DEFAULT_PET_CONFIG.companions;

  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_PET_CONFIG.enabled,
    preset,
    motion,
    companions,
    glow: typeof obj.glow === 'boolean' ? obj.glow : DEFAULT_PET_CONFIG.glow,
    toast: typeof obj.toast === 'boolean' ? obj.toast : DEFAULT_PET_CONFIG.toast,
    interact: typeof obj.interact === 'boolean' ? obj.interact : DEFAULT_PET_CONFIG.interact,
    nightEaster:
      typeof obj.nightEaster === 'boolean' ? obj.nightEaster : DEFAULT_PET_CONFIG.nightEaster,
  };
}

export type PetMood =
  | 'idle'
  | 'sleep'
  | 'typing'
  | 'thinking'
  | 'streaming'
  | 'tool_read'
  | 'tool_edit'
  | 'tool_cmd'
  | 'tool_web'
  | 'compacting'
  | 'waiting'
  | 'celebrate'
  | 'error';

export type PetToolMood = 'tool_read' | 'tool_edit' | 'tool_cmd' | 'tool_web';

export interface PixelSpriteDef {
  readonly w: number;
  readonly h: number;
  readonly seatDrop: number;
  readonly headY: number;
  readonly eyePos: ReadonlyArray<readonly [number, number]> | null;
  readonly frames: ReadonlyArray<readonly string[]>;
  readonly darkPalette: Readonly<Record<string, string>>;
  readonly lightPalette: Readonly<Record<string, string>>;
  readonly visorEyeColor?: string;
}

export type PetSpriteKey =
  | 'clay_base'
  | 'oat_cat'
  | 'mist_wisp'
  | 'slate_bot'
  | 'mini_cat'
  | 'mini_wisp';

/**
 * Low-saturation matte pixel sprites calibrated for native dark and light surfaces.
 */
export const PET_SPRITES: Readonly<Record<PetSpriteKey, PixelSpriteDef>> = {
  clay_base: {
    w: 14,
    h: 11,
    seatDrop: 3,
    headY: 1,
    eyePos: [
      [4, 4],
      [9, 4],
    ],
    frames: [
      [
        '......AA......',
        '..HHHHHHHHHH..',
        '..HMMMMMMMMH..',
        '..HMMSMMMSMH..',
        '..HMMMMMMMMH..',
        'HHMMMMMMMMMMHH',
        'H.HMMMMMMMMH.H',
        '..HDDDDDDDDH..',
        '...DD....DD...',
        '...DD....DD...',
        '..............',
      ],
      [
        '......AA......',
        '..HHHHHHHHHH..',
        '..HMMMMMMMMH..',
        '..HMMSMMMSMH..',
        '..HMMMMMMMMH..',
        '.HHMMMMMMMMHH.',
        '..HMMMMMMMMH..',
        '..HDDDDDDDDH..',
        '..DD......DD..',
        '..DD......DD..',
        '..............',
      ],
    ],
    darkPalette: { H: '#cfa08c', M: '#b8826c', S: '#a16e5a', D: '#895b49', A: '#d9c28a' },
    lightPalette: { H: '#d6a48e', M: '#be846c', S: '#a66e58', D: '#8c5a46', A: '#c8a85e' },
  },

  oat_cat: {
    w: 14,
    h: 11,
    seatDrop: 3,
    headY: 1,
    eyePos: [
      [4, 5],
      [9, 5],
    ],
    frames: [
      [
        '..EE......EE..',
        '..EEE....EEE..',
        '.HHHHHHHHHHHH.',
        '.HMMMMMMMMMMH.',
        '.HMMMMMMMMMMH.',
        '.HMBMMMMMMBMH.',
        '.HMMMMMMMMMMH.',
        '..HDDDDDDDDH..',
        '...DD....DD...',
        '...EE....EE...',
        '..............',
      ],
      [
        '..EE......EE..',
        '..EEE....EEE..',
        '.HHHHHHHHHHHH.',
        '.HMMMMMMMMMMH.',
        '.HMMMMMMMMMMH.',
        '.HMBMMMMMMBMH.',
        '.HMMMMMMMMMMH.',
        '..HDDDDDDDDH..',
        '..DD......DD..',
        '..EE......EE..',
        '..............',
      ],
    ],
    darkPalette: { H: '#d9d3c9', M: '#c5beb2', D: '#a39b8e', E: '#8c8899', B: '#c99ba4' },
    lightPalette: { H: '#d9d0c3', M: '#c4b9aa', D: '#9e9283', E: '#7f7c8e', B: '#c48f9a' },
  },

  mist_wisp: {
    w: 14,
    h: 11,
    seatDrop: 2,
    headY: 1,
    eyePos: [
      [4, 4],
      [9, 4],
    ],
    frames: [
      [
        '....HHHHHH....',
        '..HHMMMMMMHH..',
        '.HMMMMMMMMMMH.',
        '.HMMMMMMMMMMH.',
        '.HMMMMMMMMMMH.',
        '.HMMMMMMMMMMH.',
        '.HMMMMMMMMMMH.',
        '.HDDDDDDDDDDH.',
        '.DD.DD..DD.DD.',
        '....DD..DD....',
        '..............',
      ],
      [
        '....HHHHHH....',
        '..HHMMMMMMHH..',
        '.HMMMMMMMMMMH.',
        '.HMMMMMMMMMMH.',
        '.HMMMMMMMMMMH.',
        '.HMMMMMMMMMMH.',
        '.HMMMMMMMMMMH.',
        '.HDDDDDDDDDDH.',
        '..DD.DDDD.DD..',
        '..DD......DD..',
        '..............',
      ],
    ],
    darkPalette: { H: '#b8c8dc', M: '#91a8c4', D: '#6d84a1' },
    lightPalette: { H: '#a5b9d1', M: '#8099b8', D: '#617a99' },
  },

  slate_bot: {
    w: 14,
    h: 11,
    seatDrop: 3,
    headY: 1,
    eyePos: [
      [4, 4],
      [9, 4],
    ],
    frames: [
      [
        '......CC......',
        '......SS......',
        '..HHHHHHHHHH..',
        '.HVVVVVVVVVVH.',
        '.HVVVVVVVVVVH.',
        'SHVVVVVVVVVVHS',
        '.HMMMMMMMMMMH.',
        '..HDDDDDDDDH..',
        '...SS....SS...',
        '...CC....CC...',
        '..............',
      ],
      [
        '......AA......',
        '......SS......',
        '..HHHHHHHHHH..',
        '.HVVVVVVVVVVH.',
        '.HVVVVVVVVVVH.',
        'SHVVVVVVVVVVHS',
        '.HMMMMMMMMMMH.',
        '..HDDDDDDDDH..',
        '..SS......SS..',
        '..CC......CC..',
        '..............',
      ],
    ],
    darkPalette: {
      H: '#aeb7c4',
      M: '#8792a3',
      D: '#687385',
      S: '#525c6e',
      V: '#1a202c',
      C: '#6ea8b8',
      A: '#c8b47c',
    },
    lightPalette: {
      H: '#9ba5b5',
      M: '#7a8699',
      D: '#5e697d',
      S: '#4a5568',
      V: '#1e2636',
      C: '#4e8ea0',
      A: '#b89f5d',
    },
    visorEyeColor: '#7ebcc9',
  },

  mini_cat: {
    w: 10,
    h: 8,
    seatDrop: 2,
    headY: 1,
    eyePos: [
      [3, 4],
      [6, 4],
    ],
    frames: [
      [
        '.HH....HH.',
        '.HHH..HHH.',
        'HMMMMMMMMH',
        'HMMMMMMMMH',
        'HMMMMMMMMH',
        '.HDDDDDDH.',
        '..DD..DD..',
        '..........',
      ],
      [
        '.HH....HH.',
        '.HHH..HHH.',
        'HMMMMMMMMH',
        'HMMMMMMMMH',
        'HMMMMMMMMH',
        '.HDDDDDDH.',
        '.DD....DD.',
        '..........',
      ],
    ],
    darkPalette: { H: '#b4acc9', M: '#9a91b3', D: '#7a7294' },
    lightPalette: { H: '#a59cbe', M: '#8b81a8', D: '#6c6387' },
  },

  mini_wisp: {
    w: 10,
    h: 8,
    seatDrop: 1,
    headY: 1,
    eyePos: [
      [3, 3],
      [6, 3],
    ],
    frames: [
      [
        '..HHHHHH..',
        '.HMMMMMMH.',
        'HMMMMMMMMH',
        'HMMMMMMMMH',
        'HDDDDDDDDH',
        '.DD.DD.DD.',
        '..........',
        '..........',
      ],
      [
        '..HHHHHH..',
        '.HMMMMMMH.',
        'HMMMMMMMMH',
        'HMMMMMMMMH',
        'HDDDDDDDDH',
        '..DD..DD..',
        '..........',
        '..........',
      ],
    ],
    darkPalette: { H: '#9dbdb4', M: '#7fa69b', D: '#61877d' },
    lightPalette: { H: '#8cb0a6', M: '#6e968b', D: '#537a70' },
  },
};

export interface PetPresetMeta {
  readonly id: PetPresetId;
  readonly sprite: PetSpriteKey;
  readonly glow: string;
  readonly labelZh: string;
  readonly subZh: string;
  readonly labelEn: string;
  readonly subEn: string;
}

export const PET_PRESETS: readonly PetPresetMeta[] = [
  {
    id: 'clay',
    sprite: 'clay_base',
    glow: 'rgba(196, 146, 122, 0.18)',
    labelZh: '哑光陶土',
    subZh: '柔和珊瑚方块',
    labelEn: 'Matte Clay',
    subEn: 'Soft terracotta buddy',
  },
  {
    id: 'oat',
    sprite: 'oat_cat',
    glow: 'rgba(205, 195, 178, 0.16)',
    labelZh: '燕麦小猫',
    subZh: '温润米白奶猫',
    labelEn: 'Oat Cat',
    subEn: 'Warm cream kitten',
  },
  {
    id: 'mist',
    sprite: 'mist_wisp',
    glow: 'rgba(145, 168, 196, 0.18)',
    labelZh: '雾霭小灵',
    subZh: '低饱和雾蓝灵',
    labelEn: 'Mist Wisp',
    subEn: 'Quiet slate spirit',
  },
  {
    id: 'slate',
    sprite: 'slate_bot',
    glow: 'rgba(126, 188, 201, 0.16)',
    labelZh: '钛灰机甲',
    subZh: '冷静极客面罩',
    labelEn: 'Slate Bot',
    subEn: 'Matte visor droid',
  },
];

export function getPetPresetMeta(preset: PetPresetId): PetPresetMeta {
  return PET_PRESETS.find((p) => p.id === preset) ?? PET_PRESETS[0];
}

export interface PetMoodMeta {
  readonly dot: string;
  readonly badgeZh: string;
  readonly badgeEn: string;
  readonly toastZh: string;
  readonly toastEn: string;
}

export const PET_MOOD_META: Readonly<Record<PetMood, PetMoodMeta>> = {
  idle: { dot: '#5fb896', badgeZh: '待机中', badgeEn: 'Idle', toastZh: '', toastEn: '' },
  sleep: {
    dot: '#8a94c9',
    badgeZh: '小憩中',
    badgeEn: 'Resting',
    toastZh: '',
    toastEn: '',
  },
  typing: { dot: '#7c96d6', badgeZh: '倾听输入', badgeEn: 'Listening', toastZh: '', toastEn: '' },
  thinking: {
    dot: '#9a8fd1',
    badgeZh: '思考中',
    badgeEn: 'Thinking',
    toastZh: '正在梳理方案…',
    toastEn: 'Thinking…',
  },
  streaming: {
    dot: '#6ea8c9',
    badgeZh: '生成中',
    badgeEn: 'Generating',
    toastZh: '开始输出',
    toastEn: 'Generating',
  },
  tool_read: {
    dot: '#73a6c7',
    badgeZh: '检索文件中',
    badgeEn: 'Reading',
    toastZh: '检索代码上下文',
    toastEn: 'Inspecting files',
  },
  tool_edit: {
    dot: '#5fb896',
    badgeZh: '编辑代码中',
    badgeEn: 'Editing',
    toastZh: '编辑代码文件',
    toastEn: 'Editing code',
  },
  tool_cmd: {
    dot: '#6db588',
    badgeZh: '执行命令中',
    badgeEn: 'Running cmd',
    toastZh: '执行终端命令',
    toastEn: 'Running command',
  },
  tool_web: {
    dot: '#7c96d6',
    badgeZh: '调用服务中',
    badgeEn: 'Calling tool',
    toastZh: '调用外部工具',
    toastEn: 'Calling tool',
  },
  compacting: {
    dot: '#a88ec9',
    badgeZh: '整理上下文',
    badgeEn: 'Compacting',
    toastZh: '正在压缩整理上下文',
    toastEn: 'Compacting context',
  },
  waiting: {
    dot: '#d4a65a',
    badgeZh: '等待确认',
    badgeEn: 'Waiting',
    toastZh: '等你确认执行',
    toastEn: 'Waiting for approval',
  },
  celebrate: {
    dot: '#5fb896',
    badgeZh: '已完成',
    badgeEn: 'Done',
    toastZh: '本轮已完成',
    toastEn: 'Turn complete',
  },
  error: {
    dot: '#d47a7a',
    badgeZh: '执行异常',
    badgeEn: 'Error',
    toastZh: '步骤遇到异常',
    toastEn: 'Step encountered an error',
  },
};

const EDIT_TOOL_RE =
  /(?:edit|write|replace|patch|create_file|multi_replace|notebook_edit|delete_file|rename|改写|编辑|写入|创建)/i;
const CMD_TOOL_RE =
  /(?:run_command|command|terminal|shell|bash|exec|spawn|pytest|vitest|npm|pnpm|cargo|运行|执行命令|终端)/i;
const WEB_TOOL_RE =
  /(?:search_web|fetch|http|browser|mcp_|read_url|web|network|subagent|swarm|workflow|联网|浏览器|代理)/i;

/**
 * Maps a raw host tool name or human-readable step label to a compact visual prop category.
 */
export function classifyToolMood(toolName: string, label = ''): PetToolMood {
  const combined = `${toolName} ${label}`.trim();
  if (!combined) return 'tool_read';
  if (CMD_TOOL_RE.test(combined)) return 'tool_cmd';
  if (EDIT_TOOL_RE.test(combined)) return 'tool_edit';
  if (WEB_TOOL_RE.test(combined)) return 'tool_web';
  return 'tool_read';
}

const ACTIVE_STEP_STATUS_NUMS = new Set<number>([1, 2, 8, 9, 11]);
const WAITING_STEP_STATUS_NUM = 9;
const ERROR_STEP_STATUS_NUMS = new Set<number>([6, 7, 12]);
const NON_TOOL_CASES = new Set<string>([
  'userInput',
  'plannerResponse',
  'systemMessage',
  'ephemeralMessage',
  'errorMessage',
  'checkpoint',
]);
const META_TOOLS = new Set<string>(['update_focus', 'update_steps']);

function classifyStepStatus(status: unknown): 'active' | 'waiting' | 'error' | 'done' {
  if (typeof status === 'number' || typeof status === 'bigint') {
    const n = Number(status);
    if (n === WAITING_STEP_STATUS_NUM) return 'waiting';
    if (ACTIVE_STEP_STATUS_NUMS.has(n)) return 'active';
    if (ERROR_STEP_STATUS_NUMS.has(n)) return 'error';
    return 'done';
  }
  if (typeof status === 'string') {
    const u = status.trim().toUpperCase();
    if (u.includes('WAITING')) return 'waiting';
    if (u.includes('RUNNING') || u.includes('PENDING') || u.includes('GENERATING') || u.includes('QUEUED')) {
      return 'active';
    }
    if (u.includes('ERROR') || u.includes('CANCEL') || u.includes('INTERRUPT')) return 'error';
  }
  return 'done';
}

export interface AgentPetSignals {
  activeToolMood: PetToolMood | null;
  activeToolName: string;
  plannerStreamingText: boolean;
  hasWaitingStep: boolean;
  hasActiveStep: boolean;
  backgroundTasks: number;
}

/**
 * Extracts fine-grained active tool and streaming signals from an in-memory AgentState snapshot.
 */
export function extractAgentPetSignals(
  rawState: Record<string, unknown> | null | undefined
): AgentPetSignals {
  const empty: AgentPetSignals = {
    activeToolMood: null,
    activeToolName: '',
    plannerStreamingText: false,
    hasWaitingStep: false,
    hasActiveStep: false,
    backgroundTasks: 0,
  };
  if (!isRecord(rawState)) return empty;

  const bgCommands = Array.isArray(rawState.backgroundCommands) ? rawState.backgroundCommands.length : 0;
  const trajSlice = isRecord(rawState.trajectorySlice) ? rawState.trajectorySlice : null;
  const steps = Array.isArray(trajSlice?.stepsInSlice) ? trajSlice.stepsInSlice : [];

  let lastUserIdx = -1;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const st = steps[i];
    if (!isRecord(st)) continue;
    const inner = isRecord(st.step) ? st.step : null;
    if (inner?.case === 'userInput') {
      lastUserIdx = i;
      break;
    }
  }

  const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  let activeToolMood: PetToolMood | null = null;
  let activeToolName = '';
  let plannerStreamingText = false;
  let hasWaitingStep = false;
  let hasActiveStep = false;

  for (let i = startIdx; i < steps.length; i += 1) {
    const st = steps[i];
    if (!isRecord(st)) continue;
    const inner = isRecord(st.step) ? st.step : null;
    const stepCase = typeof inner?.case === 'string' ? inner.case : '';
    const statusKind = classifyStepStatus(st.status);

    if (statusKind === 'waiting') {
      hasWaitingStep = true;
    } else if (statusKind === 'active') {
      hasActiveStep = true;
    }

    if (stepCase === 'plannerResponse' && statusKind === 'active') {
      const val = isRecord(inner?.value) ? inner.value : null;
      const resp =
        (typeof val?.response === 'string' && val.response.trim()) ||
        (typeof val?.modifiedResponse === 'string' && val.modifiedResponse.trim()) ||
        '';
      if (resp.length > 0) {
        plannerStreamingText = true;
      }
      continue;
    }

    if (!NON_TOOL_CASES.has(stepCase) && (statusKind === 'active' || statusKind === 'waiting')) {
      const meta = isRecord(st.metadata) ? st.metadata : null;
      const toolCall = meta && isRecord(meta.toolCall) ? meta.toolCall : null;
      const toolName =
        (typeof toolCall?.name === 'string' && toolCall.name.trim()) ||
        (stepCase === 'mcpTool' && isRecord(inner?.value) && typeof inner.value.toolName === 'string'
          ? inner.value.toolName.trim()
          : '');
      if (toolName && META_TOOLS.has(toolName)) continue;
      activeToolName = toolName || stepCase;
      activeToolMood = classifyToolMood(activeToolName);
    }
  }

  return {
    activeToolMood,
    activeToolName,
    plannerStreamingText,
    hasWaitingStep,
    hasActiveStep,
    backgroundTasks: bgCommands,
  };
}

/**
 * Returns true during late-night coding hours (23:00–05:59 local time).
 */
export function isNightHour(hour: number): boolean {
  return hour >= 23 || hour < 6;
}

export const PET_TYPING_WINDOW_MS = 1_350;
export const PET_CELEBRATE_WINDOW_MS = 2_400;
export const PET_ERROR_WINDOW_MS = 3_800;
export const PET_SLEEP_IDLE_MS = 90_000;
export const PET_CTX_HEAVY_PCT = 75;
export const PET_CTX_COMPACT_PCT = 88;
export const PET_HIGH_CACHE_PCT = 85;
export const PET_OVERCLOCK_TPS = 120;

export interface PetSignalInput {
  config: PetConfig;
  progressPhase: TurnProgressPhase | null;
  progressSubtitle: string;
  isComposerRunning: boolean;
  isCompacting: boolean;
  agentSignals: AgentPetSignals;
  otherRunningSessions: number;
  latestTps: number | null;
  ctxPct: number | null;
  cacheHitPct: number | null;
  msSinceLastType: number;
  msSinceLastActivity: number;
  msSinceLastComplete: number;
  msSinceLastError: number;
  localHour: number;
  obstructed: boolean;
  locale: 'zh' | 'en';
}

export interface PetDerivedState {
  mood: PetMood;
  sidekickCount: number;
  parallelTaskCount: number;
  overclock: boolean;
  ctxHeavy: boolean;
  ctxNeedsCompact: boolean;
  highCache: boolean;
  nightCoffee: boolean;
  capsuleText: string;
  detailLabel: string;
}

/**
 * Pure priority state machine deriving visual mood, companion count, and status copy from live host signals.
 */
export function derivePetState(input: PetSignalInput): PetDerivedState {
  const { config, progressPhase, agentSignals, locale } = input;
  const isZh = locale === 'zh';

  const isRunning =
    input.isComposerRunning ||
    progressPhase === 'running' ||
    agentSignals.hasActiveStep;
  const isWaiting = progressPhase === 'waiting' || agentSignals.hasWaitingStep;
  const isCompacting = input.isCompacting || progressPhase === 'compacting';

  let mood: PetMood;
  if (isCompacting) {
    mood = 'compacting';
  } else if (isWaiting) {
    mood = 'waiting';
  } else if (isRunning && agentSignals.activeToolMood) {
    mood = agentSignals.activeToolMood;
  } else if (isRunning) {
    mood = agentSignals.plannerStreamingText ? 'streaming' : 'thinking';
  } else if (
    (progressPhase === 'error' && input.msSinceLastError < PET_ERROR_WINDOW_MS) ||
    input.msSinceLastError < PET_ERROR_WINDOW_MS
  ) {
    mood = 'error';
  } else if (input.msSinceLastComplete < PET_CELEBRATE_WINDOW_MS) {
    mood = 'celebrate';
  } else if (input.msSinceLastType < PET_TYPING_WINDOW_MS) {
    mood = 'typing';
  } else if (input.msSinceLastActivity >= PET_SLEEP_IDLE_MS) {
    mood = 'sleep';
  } else {
    mood = 'idle';
  }

  const parallelTaskCount = Math.max(0, input.otherRunningSessions + agentSignals.backgroundTasks);
  const sidekickCount = input.obstructed
    ? 0
    : config.companions === 'solo'
      ? 0
      : config.companions === 'duo'
        ? 1
        : 2;

  const overclock =
    mood === 'streaming' &&
    input.latestTps !== null &&
    Number.isFinite(input.latestTps) &&
    input.latestTps >= PET_OVERCLOCK_TPS;

  const ctxHeavy =
    mood !== 'compacting' &&
    input.ctxPct !== null &&
    Number.isFinite(input.ctxPct) &&
    input.ctxPct >= PET_CTX_HEAVY_PCT;

  const ctxNeedsCompact =
    config.toast &&
    !input.obstructed &&
    mood !== 'compacting' &&
    input.ctxPct !== null &&
    Number.isFinite(input.ctxPct) &&
    input.ctxPct >= PET_CTX_COMPACT_PCT;

  const highCache =
    input.cacheHitPct !== null &&
    Number.isFinite(input.cacheHitPct) &&
    input.cacheHitPct >= PET_HIGH_CACHE_PCT &&
    (mood === 'streaming' || mood === 'tool_edit' || mood === 'tool_read');

  const nightCoffee = config.nightEaster && mood === 'sleep' && isNightHour(input.localHour);

  const meta = PET_MOOD_META[mood];
  const baseBadge = isZh ? meta.badgeZh : meta.badgeEn;
  const detailLabel = input.progressSubtitle.trim() || agentSignals.activeToolName.trim();

  const parts: string[] = [
    detailLabel && (mood.startsWith('tool_') || mood === 'waiting')
      ? detailLabel.slice(0, 26)
      : baseBadge,
  ];
  if (
    (mood === 'streaming' || mood === 'celebrate') &&
    input.latestTps !== null &&
    input.latestTps > 0
  ) {
    parts.push(`${Math.round(input.latestTps)} tok/s`);
  }
  if (input.cacheHitPct !== null && input.cacheHitPct >= PET_HIGH_CACHE_PCT) {
    parts.push(
      isZh ? `缓存 ${input.cacheHitPct.toFixed(0)}%` : `Cache ${input.cacheHitPct.toFixed(0)}%`
    );
  }
  if (parallelTaskCount > 0) {
    parts.push(
      isZh ? `${parallelTaskCount} 个后台任务` : `${parallelTaskCount} bg task${parallelTaskCount > 1 ? 's' : ''}`
    );
  }

  return {
    mood,
    sidekickCount,
    parallelTaskCount,
    overclock,
    ctxHeavy,
    ctxNeedsCompact,
    highCache,
    nightCoffee,
    capsuleText: parts.join(' · '),
    detailLabel,
  };
}

// ===== Meme / Slang Micro-Lines & Multi-Pet Interactive Skits =====

export type PetSlangCategory =
  | 'idle'
  | 'pat'
  | 'combo'
  | 'thinking'
  | 'streaming'
  | 'tool_read'
  | 'tool_edit'
  | 'tool_cmd'
  | 'tool_web'
  | 'celebrate'
  | 'error'
  | 'sleep'
  | 'bg_done';

export const PET_SLANG_LINES: Readonly<
  Record<PetSlangCategory, { readonly zh: readonly string[]; readonly en: readonly string[] }>
> = {
  idle: {
    zh: ['咕咕嘎嘎', '精神状态良好', '主打一个陪伴', '优雅，太优雅了', '确实', '包的'],
    en: ['Quack quack', 'Vibing peacefully', 'Just chilling', 'Pure elegance', 'No cap'],
  },
  pat: {
    zh: ['咕咕嘎嘎！', '我超威！', '别摸了要秃了', '舒服了', '尊嘟可爱', '主打一个贴贴'],
    en: ['Quack quack!', 'Too OP!', 'Hey, the hair!', 'Comfy~', 'Good vibes'],
  },
  combo: {
    zh: ['我超威！起飞！', '咕咕嘎嘎五连击！', '已经完全燃起来了'],
    en: ['Too OP! Liftoff!', '5x pat combo!', 'Maximum hype!'],
  },
  thinking: {
    zh: ['让我康康', '大脑正在超频', '先别急，在想了', '这把高端局'],
    en: ['Let me cook', 'Brain overclocking', 'Thinking hard…'],
  },
  streaming: {
    zh: ['我超威！', '尊嘟快', '丝滑输出中', '稳得一批', '手速拉满'],
    en: ['Too OP!', 'Blazing fast', 'Smooth sailing', 'We ball'],
  },
  tool_read: {
    zh: ['让我康康', '尊嘟假嘟', '逐行细品中', '发现线索了'],
    en: ['Let me see', 'Checking files', 'Inspecting code'],
  },
  tool_edit: {
    zh: ['写着呢别催', '优雅重构中', '包的，马上改好', '手搓代码中'],
    en: ['Cooking code', 'Clean refactor', 'Patching up'],
  },
  tool_cmd: {
    zh: ['跑起来了', '包过的', '祈祷全绿中', '测试启动！'],
    en: ['Running checks', 'Green build pls', 'Executing…'],
  },
  tool_web: {
    zh: ['正在摇人', '联网吃瓜中', '信号满格'],
    en: ['Calling backup', 'Pinging tools', 'Signal strong'],
  },
  celebrate: {
    zh: ['拿下！', '我超威！', '包的，轻轻松松', '优雅收工', '太强了'],
    en: ['Easy W!', 'Too OP!', 'Clean finish', 'Nailed it'],
  },
  error: {
    zh: ['红温了', '汗流浃背了', '已老实求放过', '问题不大，救一下'],
    en: ['Sweating bullets', 'Oops, my bad', 'Hold on, fixing'],
  },
  sleep: {
    zh: ['咕咕…嘎…', '先睡了别管我', '挂机充电中'],
    en: ['Zzz… quack…', 'Power nap', 'Recharging'],
  },
  bg_done: {
    zh: ['后台那位拿下啦', '另一边优雅收工', '好耶，后台跑完了'],
    en: ['Side task done!', 'Background W!', 'All clear over there'],
  },
};

/**
 * Picks a meme/slang micro-line for the given category and locale without repeating the immediate last line.
 */
export function pickPetSlangLine(
  category: PetSlangCategory,
  locale: 'zh' | 'en',
  seed = Math.random(),
  avoid = ''
): string {
  const pool = PET_SLANG_LINES[category][locale];
  if (pool.length === 0) return '';
  if (pool.length === 1) return pool[0];
  const idx = Math.floor(Math.abs(seed) * pool.length) % pool.length;
  const candidate = pool[idx];
  if (candidate === avoid) {
    return pool[(idx + 1) % pool.length];
  }
  return candidate;
}

export type PetSkitId = 'quarrel' | 'hype' | 'nudge' | 'slacking' | 'bet' | 'coffee';
export type PetActorExpr = 'normal' | 'happy' | 'angry' | 'shock' | 'sleep';
export type PetActorProp = 'anger' | 'heart' | 'sweat' | 'coffee' | 'flag' | null;

export interface PetSkitCue {
  /** Milliseconds from skit start */
  readonly atMs: number;
  /** 0 = main pet (right), 1 = left-1 mini cat, 2 = left-2 mini wisp */
  readonly actor: 0 | 1 | 2;
  /** Temporary horizontal shift in CSS px (negative = left, positive = right) */
  readonly dx?: number;
  /** Upward hop impulse (px/s) */
  readonly hop?: number;
  /** Optional facing override: 1 right, -1 left */
  readonly face?: 1 | -1;
  readonly expr?: PetActorExpr;
  readonly prop?: PetActorProp;
  readonly textZh?: string;
  readonly textEn?: string;
  readonly holdMs?: number;
}

export interface PetSkitDef {
  readonly id: PetSkitId;
  readonly minActors: 2 | 3;
  readonly durationMs: number;
  readonly cues: readonly PetSkitCue[];
}

/**
 * Choreographed multi-pet mini skits played occasionally during idle moments.
 */
export const PET_SKITS: readonly PetSkitDef[] = [
  {
    id: 'quarrel',
    minActors: 2,
    durationMs: 5_800,
    cues: [
      { atMs: 0, actor: 1, dx: 12, face: 1, hop: 80, expr: 'angry', prop: 'anger', textZh: '咕咕嘎嘎！', textEn: 'Quack quack!', holdMs: 1_500 },
      { atMs: 1_150, actor: 0, dx: -8, face: -1, hop: 105, expr: 'angry', prop: 'anger', textZh: '你才咕咕嘎嘎！', textEn: 'No U quack!', holdMs: 1_600 },
      { atMs: 2_350, actor: 2, dx: 6, face: 1, expr: 'normal', prop: 'sweat', textZh: '别吵了写代码呢', textEn: 'Chill, coding here', holdMs: 1_700 },
      { atMs: 3_400, actor: 1, dx: -5, face: -1, expr: 'angry', prop: null, textZh: '哼，已老实', textEn: 'Hmph, fine', holdMs: 1_200 },
      { atMs: 3_450, actor: 0, dx: 4, face: 1, expr: 'angry', prop: null },
      { atMs: 4_550, actor: 1, dx: 4, face: 1, hop: 65, expr: 'happy', prop: 'heart', textZh: '还是贴贴吧', textEn: 'Still buds~', holdMs: 1_150 },
      { atMs: 4_650, actor: 0, dx: 0, face: -1, hop: 65, expr: 'happy', prop: 'heart' },
    ],
  },
  {
    id: 'hype',
    minActors: 2,
    durationMs: 5_000,
    cues: [
      { atMs: 0, actor: 1, dx: 8, face: 1, hop: 75, expr: 'happy', prop: 'heart', textZh: '大佬我超威！', textEn: 'Boss is too OP!', holdMs: 1_650 },
      { atMs: 1_400, actor: 0, dx: 0, face: -1, hop: 90, expr: 'happy', prop: null, textZh: '基操勿六', textEn: 'Just another day', holdMs: 1_650 },
      { atMs: 2_750, actor: 2, dx: 8, face: 1, hop: 85, expr: 'happy', prop: 'flag', textZh: '包的，太优雅了', textEn: 'Pure elegance!', holdMs: 1_800 },
    ],
  },
  {
    id: 'nudge',
    minActors: 2,
    durationMs: 4_800,
    cues: [
      { atMs: 0, actor: 1, dx: 18, face: 1, expr: 'normal', prop: null },
      { atMs: 520, actor: 0, dx: 9, face: -1, hop: 95, expr: 'shock', prop: 'sweat', textZh: '挤啥呢？', textEn: 'Hey, personal space!', holdMs: 1_550 },
      { atMs: 1_750, actor: 1, dx: 14, face: 1, hop: 60, expr: 'happy', prop: 'heart', textZh: '主打一个贴贴', textEn: 'Just vibing close', holdMs: 1_650 },
      { atMs: 3_100, actor: 0, dx: 0, face: 1, expr: 'happy', prop: null, textZh: '拿你没办法', textEn: 'Alright fine', holdMs: 1_400 },
    ],
  },
  {
    id: 'slacking',
    minActors: 2,
    durationMs: 5_400,
    cues: [
      { atMs: 0, actor: 2, dx: 0, expr: 'sleep', prop: null, textZh: '先摸一会…', textEn: 'Quick nap…', holdMs: 1_700 },
      { atMs: 900, actor: 1, dx: 0, expr: 'sleep', prop: null, textZh: '咕咕…嘎…', textEn: 'Quack… zzz…', holdMs: 1_600 },
      { atMs: 2_350, actor: 0, dx: -4, face: -1, hop: 70, expr: 'shock', prop: null, textZh: '嘘，老板在看', textEn: 'Shh, boss is looking', holdMs: 1_600 },
      { atMs: 3_350, actor: 1, dx: 0, hop: 120, expr: 'shock', prop: 'sweat', textZh: '已老实！', textEn: 'I am awake!', holdMs: 1_550 },
      { atMs: 3_420, actor: 2, dx: 0, hop: 115, expr: 'shock', prop: 'sweat' },
    ],
  },
  {
    id: 'bet',
    minActors: 2,
    durationMs: 4_900,
    cues: [
      { atMs: 0, actor: 1, dx: 8, face: 1, expr: 'normal', prop: null, textZh: '这把能一遍过？', textEn: 'First-try pass?', holdMs: 1_650 },
      { atMs: 1_450, actor: 0, dx: 0, face: -1, hop: 85, expr: 'happy', prop: null, textZh: '包的，我超威', textEn: 'Easy, too OP', holdMs: 1_650 },
      { atMs: 2_800, actor: 2, dx: 6, face: 1, hop: 80, expr: 'happy', prop: 'flag', textZh: '稳得一批！', textEn: 'Locked in!', holdMs: 1_750 },
    ],
  },
  {
    id: 'coffee',
    minActors: 2,
    durationMs: 5_000,
    cues: [
      { atMs: 0, actor: 1, dx: 10, face: 1, expr: 'happy', prop: 'coffee', textZh: '喝口咖啡歇会', textEn: 'Coffee break?', holdMs: 1_700 },
      { atMs: 1_550, actor: 0, dx: -4, face: -1, hop: 70, expr: 'happy', prop: 'heart', textZh: '尊嘟贴心', textEn: 'So thoughtful', holdMs: 1_650 },
      { atMs: 2_950, actor: 2, dx: 10, face: 1, hop: 65, expr: 'normal', prop: null, textZh: '给我也来一口', textEn: 'Save me a sip!', holdMs: 1_650 },
    ],
  },
];

export function pickRandomPetSkit(
  actorCount: number,
  seed = Math.random(),
  avoidId?: PetSkitId | null
): PetSkitDef | null {
  const eligible = PET_SKITS.filter((s) => s.minActors <= actorCount);
  if (eligible.length === 0) return null;
  if (eligible.length === 1) return eligible[0];
  const idx = Math.floor(Math.abs(seed) * eligible.length) % eligible.length;
  const pick = eligible[idx];
  if (avoidId && pick.id === avoidId) {
    return eligible[(idx + 1) % eligible.length];
  }
  return pick;
}

