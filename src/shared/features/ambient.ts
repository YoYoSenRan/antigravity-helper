export type AmbientGroupId = 'season' | 'cozy' | 'festival';

export type AmbientThemeId =
  | 'winter'
  | 'sakura'
  | 'fireflies'
  | 'ginkgo'
  | 'hearth'
  | 'jellyfish'
  | 'christmas'
  | 'lantern'
  | 'osmanthus'
  | 'fireworks'
  | 'dragonboat'
  | 'valentine'
  | 'halloween';

export type AmbientThemeChoice = 'auto' | AmbientThemeId;

export const AMBIENT_GROUP_IDS: readonly AmbientGroupId[] = [
  'season',
  'cozy',
  'festival',
];

export const AMBIENT_THEME_IDS: readonly AmbientThemeId[] = [
  'winter',
  'sakura',
  'fireflies',
  'ginkgo',
  'hearth',
  'jellyfish',
  'christmas',
  'lantern',
  'osmanthus',
  'fireworks',
  'dragonboat',
  'valentine',
  'halloween',
];

export const AMBIENT_THEME_CHOICES: readonly AmbientThemeChoice[] = [
  'auto',
  ...AMBIENT_THEME_IDS,
];

export interface AmbientThemeMeta {
  readonly id: AmbientThemeId;
  readonly group: AmbientGroupId;
  readonly icon: string;
  readonly nameZh: string;
  readonly nameEn: string;
  readonly tagZh: string;
  readonly tagEn: string;
  readonly swatch: readonly [string, string];
}

export const AMBIENT_THEMES: readonly AmbientThemeMeta[] = [
  {
    id: 'winter',
    group: 'season',
    icon: 'winter',
    nameZh: '冬雪',
    nameEn: 'Winter Snow',
    tagZh: '落雪堆积、打字震落、冰晶角纹与踩雪脚印',
    tagEn: 'Accumulating snow, typing shake-off, frost, and footprints',
    swatch: ['#7da9d8', '#c8def4'],
  },
  {
    id: 'sakura',
    group: 'season',
    icon: 'sakura',
    nameZh: '樱花',
    nameEn: 'Sakura',
    tagZh: '樱枝角饰、飘落花瓣与伙伴联动',
    tagEn: 'Blossom corners and drifting petals',
    swatch: ['#d48aa9', '#efd0de'],
  },
  {
    id: 'fireflies',
    group: 'season',
    icon: 'fireflies',
    nameZh: '萤火',
    nameEn: 'Fireflies',
    tagZh: '夏夜草叶、缓动萤点与追光联动',
    tagEn: 'Summer reeds and drifting fireflies',
    swatch: ['#86b981', '#d8cf7c'],
  },
  {
    id: 'ginkgo',
    group: 'season',
    icon: 'ginkgo',
    nameZh: '银杏',
    nameEn: 'Ginkgo',
    tagZh: '落叶顶边、金杏叶脉与漫步踢叶',
    tagEn: 'Layered autumn leaves and leaf kicks',
    swatch: ['#c79147', '#e5cb85'],
  },
  {
    id: 'hearth',
    group: 'cozy',
    icon: 'hearth',
    nameZh: '壁炉余烬',
    nameEn: 'Cozy Hearth',
    tagZh: '暖橙柴火光、缓升火星与烤棉花糖联动',
    tagEn: 'Warm hearth glow, rising embers, and marshmallow stick',
    swatch: ['#d96b34', '#f4b868'],
  },
  {
    id: 'jellyfish',
    group: 'cozy',
    icon: 'jellyfish',
    nameZh: '荧光水母',
    nameEn: 'Glow Jellyfish',
    tagZh: '发光水母慢游、深海微光与头顶小水母',
    tagEn: 'Bioluminescent jellyfish drift and mini companion',
    swatch: ['#7c70df', '#e488d2'],
  },
  {
    id: 'christmas',
    group: 'festival',
    icon: 'christmas',
    nameZh: '圣诞冬青',
    nameEn: 'Christmas Pine',
    tagZh: '松枝彩灯、冬青浆果与圣诞帽联动',
    tagEn: 'Pine garland, fairy lights, and Santa hats',
    swatch: ['#c84646', '#4a9b68'],
  },
  {
    id: 'lantern',
    group: 'festival',
    icon: 'lantern',
    nameZh: '新春宫灯',
    nameEn: 'New Year Lantern',
    tagZh: '边角宫灯、纹样装饰与提灯联动',
    tagEn: 'Festival lanterns and warm glow',
    swatch: ['#c96058', '#e2b66d'],
  },
  {
    id: 'osmanthus',
    group: 'festival',
    icon: 'osmanthus',
    nameZh: '中秋金桂',
    nameEn: 'Mid-Autumn',
    tagZh: '新月角饰、金桂飘瓣与伙伴联动',
    tagEn: 'Crescent moon and drifting osmanthus',
    swatch: ['#c99c4e', '#e8d49c'],
  },
  {
    id: 'fireworks',
    group: 'festival',
    icon: 'fireworks',
    nameZh: '璀璨烟花',
    nameEn: 'Fireworks',
    tagZh: '顶边微型星瀑礼花、金芒角饰与仙女棒联动',
    tagEn: 'Mini starburst fireworks and pet sparklers',
    swatch: ['#dc5474', '#f2cd74'],
  },
  {
    id: 'dragonboat',
    group: 'festival',
    icon: 'dragonboat',
    nameZh: '端午青竹',
    nameEn: 'Dragon Boat',
    tagZh: '摇曳竹影、五彩角结与青竹斗笠联动',
    tagEn: 'Swaying bamboo leaves, silk knots, and conical hat',
    swatch: ['#489e6e', '#b4d98c'],
  },
  {
    id: 'valentine',
    group: 'festival',
    icon: 'valentine',
    nameZh: '浪漫玫瑰',
    nameEn: 'Rose Romance',
    tagZh: '柔光玫瑰花瓣、心芒角饰与红丝绒蝴蝶结',
    tagEn: 'Drifting rose petals, heart glints, and velvet bow',
    swatch: ['#c84b68', '#f2a8be'],
  },
  {
    id: 'halloween',
    group: 'festival',
    icon: 'halloween',
    nameZh: '万圣南瓜夜',
    nameEn: 'Halloween Night',
    tagZh: '微光南瓜灯、掠影小蝙蝠与女巫尖顶帽',
    tagEn: 'Glowing pumpkins, gliding bats, and witch hat',
    swatch: ['#8c62c8', '#e58838'],
  },
];

const AMBIENT_THEME_MAP: Readonly<Record<AmbientThemeId, AmbientThemeMeta>> = Object.fromEntries(
  AMBIENT_THEMES.map((m) => [m.id, m])
) as Record<AmbientThemeId, AmbientThemeMeta>;

const VALID_THEME_CHOICES: ReadonlySet<string> = new Set(AMBIENT_THEME_CHOICES);

export interface AmbientConfig {
  enabled: boolean;
  theme: AmbientThemeChoice;
  corners: boolean;
  petLink: boolean;
  hideNativeHoliday: boolean;
  eventFx: boolean;
}

export const DEFAULT_AMBIENT_CONFIG: AmbientConfig = {
  enabled: true,
  theme: 'auto',
  corners: true,
  petLink: true,
  hideNativeHoliday: true,
  eventFx: true,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalizes untrusted partial JSON into a complete AmbientConfig with safe defaults.
 */
export function normalizeAmbientConfig(raw: unknown): AmbientConfig {
  const obj = isRecord(raw) ? raw : {};
  const rawTheme = typeof obj.theme === 'string' ? obj.theme.trim().toLowerCase() : '';
  const theme: AmbientThemeChoice = VALID_THEME_CHOICES.has(rawTheme)
    ? (rawTheme as AmbientThemeChoice)
    : DEFAULT_AMBIENT_CONFIG.theme;
  const b = (k: 'enabled' | 'corners' | 'petLink' | 'hideNativeHoliday' | 'eventFx'): boolean =>
    typeof obj[k] === 'boolean' ? obj[k] : DEFAULT_AMBIENT_CONFIG[k];

  return {
    enabled: b('enabled'),
    theme,
    corners: b('corners'),
    petLink: b('petLink'),
    hideNativeHoliday: b('hideNativeHoliday'),
    eventFx: b('eventFx'),
  };
}

export function getAmbientThemeMeta(id: AmbientThemeId): AmbientThemeMeta {
  return AMBIENT_THEME_MAP[id];
}

export function isAmbientThemeChoice(value: unknown): value is AmbientThemeChoice {
  return typeof value === 'string' && VALID_THEME_CHOICES.has(value);
}

// Compact Gregorian [month, day] arrays indexed from 2024 through 2035 (length 12).
const LUNAR_BASE_YEAR = 2024;
type LunarDateTable = readonly (readonly [number, number])[];

// 正月初一 (Lunar New Year)
const LUNAR_NEW_YEAR_DATES: LunarDateTable = [
  [2, 10], [1, 29], [2, 17], [2, 6], [1, 26], [2, 13],
  [2, 3], [1, 23], [2, 11], [1, 31], [2, 19], [2, 8],
];
// 五月初五 (Dragon Boat)
const DRAGON_BOAT_DATES: LunarDateTable = [
  [6, 10], [5, 31], [6, 19], [6, 9], [5, 28], [6, 16],
  [6, 5], [6, 24], [6, 12], [6, 1], [6, 20], [6, 10],
];
// 七月初七 (Qixi)
const QIXI_DATES: LunarDateTable = [
  [8, 10], [8, 29], [8, 19], [8, 8], [8, 26], [8, 16],
  [8, 5], [8, 24], [8, 12], [8, 1], [8, 20], [8, 10],
];
// 八月十五 (Mid-Autumn)
const MID_AUTUMN_DATES: LunarDateTable = [
  [9, 17], [10, 6], [9, 25], [9, 15], [10, 3], [9, 22],
  [9, 12], [10, 1], [9, 19], [9, 8], [9, 27], [9, 16],
];

function dayDiffLocal(date: Date, targetYear: number, targetMonth: number, targetDay: number): number {
  const a = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const b = Date.UTC(targetYear, targetMonth - 1, targetDay);
  return Math.round((a - b) / 86_400_000);
}

function inLunarWindow(
  date: Date,
  table: LunarDateTable,
  minDiff: number,
  maxDiff: number,
  checkNextYear = false
): boolean {
  const year = date.getFullYear();
  const entry = table[year - LUNAR_BASE_YEAR];
  if (entry) {
    const d = dayDiffLocal(date, year, entry[0], entry[1]);
    if (d >= minDiff && d <= maxDiff) return true;
  }
  if (checkNextYear) {
    const next = table[year + 1 - LUNAR_BASE_YEAR];
    if (next) {
      const d = dayDiffLocal(date, year + 1, next[0], next[1]);
      if (d >= minDiff && d <= maxDiff) return true;
    }
  }
  return false;
}

/**
 * Resolves `'auto'` into a concrete ambient theme based on local calendar season and major festivals.
 */
export function resolveAmbientTheme(
  choice: AmbientThemeChoice,
  now: Date = new Date()
): AmbientThemeId {
  if (choice !== 'auto') return choice;

  const month = now.getMonth() + 1;
  const day = now.getDate();

  // Christmas window: Dec 22 through Dec 26 -> Christmas Pine
  if (month === 12 && day >= 22 && day <= 26) return 'christmas';

  // New Year's Eve through Jan 2 -> Starburst Fireworks
  if ((month === 12 && day === 31) || (month === 1 && day <= 2)) return 'fireworks';

  // Lunar New Year window: 3 days before CNY through Lantern Festival (+14 days)
  if (inLunarWindow(now, LUNAR_NEW_YEAR_DATES, -3, 14, true)) return 'lantern';

  // Valentine's Day (Feb 13–15 when outside Lunar New Year) & Qixi (±1 day)
  if ((month === 2 && day >= 13 && day <= 15) || inLunarWindow(now, QIXI_DATES, -1, 1)) {
    return 'valentine';
  }

  // Dragon Boat Festival (±2 days)
  if (inLunarWindow(now, DRAGON_BOAT_DATES, -2, 2)) return 'dragonboat';

  // Mid-Autumn Festival (±2 days)
  if (inLunarWindow(now, MID_AUTUMN_DATES, -2, 2)) return 'osmanthus';

  // National Day holiday (Oct 1–3 when outside Mid-Autumn)
  if (month === 10 && day >= 1 && day <= 3) return 'fireworks';

  // Halloween window (Oct 29 through Nov 1)
  if ((month === 10 && day >= 29) || (month === 11 && day === 1)) return 'halloween';

  // Seasonal cycle
  if (month >= 3 && month <= 5) return 'sakura';
  if (month >= 6 && month <= 8) return 'fireflies';
  if (month >= 9 && month <= 11) return 'ginkgo';
  return 'winter';
}

export interface PetLiveActorSnapshot {
  readonly id: 0 | 1 | 2;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly facing: 1 | -1;
  /** Optional horizontal offset from actor center to skull center in track CSS pixels. */
  readonly headDx?: number;
  /** Optional height from feet to skull top in track CSS pixels (tracks sitting/sleeping poses). */
  readonly headH?: number;
}

export type AmbientActivityState =
  | 'idle'
  | 'thinking'
  | 'streaming'
  | 'waiting'
  | 'celebrate'
  | 'error'
  | 'sleep';

export type PetLivePulseKind =
  | 'burst'
  | 'fail'
  | 'waiting'
  | 'compacting'
  | 'eureka'
  | 'tool_web'
  | 'tool_cmd'
  | 'overclock'
  | 'bg_done';

/** One-shot pet highlight mirrored by the ambient layer; `seq` increments per event. */
export interface PetLivePulse {
  readonly level: 1 | 2;
  readonly x: number;
  readonly seq: number;
  readonly kind?: PetLivePulseKind;
}

export interface PetLiveSnapshot {
  readonly active: boolean;
  readonly count: number;
  readonly trackInset: number;
  readonly actors: readonly PetLiveActorSnapshot[];
  readonly activity: AmbientActivityState;
  readonly pulse?: PetLivePulse | null;
  readonly turnElapsedSec?: number;
}

export interface PetAmbientLinkState {
  readonly theme: AmbientThemeId | null;
  readonly headPetalUntil: readonly [number, number, number];
  readonly fireflyTarget: { readonly x: number; readonly y: number } | null;
  readonly bubbleTarget?: { readonly x: number; readonly y: number } | null;
  /** Latest ridge click in pet-track CSS coordinates; `at` changes once per click. */
  readonly poke?: { readonly x: number; readonly at: number; readonly big?: boolean } | null;
}
