export type AmbientGroupId = 'season' | 'minimal' | 'cozy' | 'festival';

export type AmbientThemeId =
  | 'winter'
  | 'sakura'
  | 'fireflies'
  | 'ginkgo'
  | 'rain'
  | 'cyber'
  | 'stardust'
  | 'aurora'
  | 'coffee'
  | 'bubbles'
  | 'christmas'
  | 'lantern'
  | 'osmanthus';

export type AmbientThemeChoice = 'auto' | AmbientThemeId;

export const AMBIENT_GROUP_IDS: readonly AmbientGroupId[] = [
  'season',
  'minimal',
  'cozy',
  'festival',
];

export const AMBIENT_THEME_IDS: readonly AmbientThemeId[] = [
  'winter',
  'sakura',
  'fireflies',
  'ginkgo',
  'rain',
  'cyber',
  'stardust',
  'aurora',
  'coffee',
  'bubbles',
  'christmas',
  'lantern',
  'osmanthus',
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
    id: 'rain',
    group: 'minimal',
    icon: 'rain',
    nameZh: '雨夜',
    nameEn: 'Rainy Night',
    tagZh: '檐下水滴、玻璃水珠与撑伞互动',
    tagEn: 'Eave droplets, glass beads, and umbrella',
    swatch: ['#689ec2', '#b8d4e8'],
  },
  {
    id: 'cyber',
    group: 'minimal',
    icon: 'cyber',
    nameZh: 'PCB 线路',
    nameEn: 'PCB Circuit',
    tagZh: '电路走线、脉冲焊盘与赛博护目镜联动',
    tagEn: 'Copper traces, pads, and cyber visor pet link',
    swatch: ['#4fa3b2', '#9cd3dd'],
  },
  {
    id: 'stardust',
    group: 'minimal',
    icon: 'stardust',
    nameZh: '星轨',
    nameEn: 'Starlight',
    tagZh: '细弧刻度、星点微粒与星冠光环联动',
    tagEn: 'Orbital arcs, crisp stars, and starlet halo',
    swatch: ['#8f7fd1', '#c7bff0'],
  },
  {
    id: 'aurora',
    group: 'minimal',
    icon: 'aurora',
    nameZh: '极光',
    nameEn: 'Aurora',
    tagZh: '极地光带、高空细星与极光围巾联动',
    tagEn: 'Soft polar ribbons, stars, and aurora scarf',
    swatch: ['#5aa897', '#8691d4'],
  },
  {
    id: 'coffee',
    group: 'cozy',
    icon: 'coffee',
    nameZh: '暖灯咖啡',
    nameEn: 'Warm Coffee',
    tagZh: '暖色边缘、缓升热气与捧杯小憩',
    tagEn: 'Warm rim light, rising steam, and mug',
    swatch: ['#b07d4f', '#dfc0a0'],
  },
  {
    id: 'bubbles',
    group: 'cozy',
    icon: 'bubbles',
    nameZh: '海浪气泡',
    nameEn: 'Ocean Tide',
    tagZh: '轻柔波纹、上浮气泡与潜水镜互动',
    tagEn: 'Gentle waves, rising bubbles, and diving goggles',
    swatch: ['#5f9fc4', '#b4c6e7'],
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

// Gregorian dates [month (1-12), day (1-31)] for Lunar New Year (正月初一) and Mid-Autumn (八月十五), 2024–2035.
const LUNAR_NEW_YEAR_DATES: Readonly<Record<number, readonly [number, number]>> = {
  2024: [2, 10],
  2025: [1, 29],
  2026: [2, 17],
  2027: [2, 6],
  2028: [1, 26],
  2029: [2, 13],
  2030: [2, 3],
  2031: [1, 23],
  2032: [2, 11],
  2033: [1, 31],
  2034: [2, 19],
  2035: [2, 8],
};

const MID_AUTUMN_DATES: Readonly<Record<number, readonly [number, number]>> = {
  2024: [9, 17],
  2025: [10, 6],
  2026: [9, 25],
  2027: [9, 15],
  2028: [10, 3],
  2029: [9, 22],
  2030: [9, 12],
  2031: [10, 1],
  2032: [9, 19],
  2033: [9, 8],
  2034: [9, 27],
  2035: [9, 16],
};

function dayDiffLocal(date: Date, targetYear: number, targetMonth: number, targetDay: number): number {
  const a = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const b = Date.UTC(targetYear, targetMonth - 1, targetDay);
  return Math.round((a - b) / 86_400_000);
}

/**
 * Resolves `'auto'` into a concrete ambient theme based on local calendar season and major festivals.
 */
export function resolveAmbientTheme(
  choice: AmbientThemeChoice,
  now: Date = new Date()
): AmbientThemeId {
  if (choice !== 'auto') return choice;

  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const day = now.getDate();

  // Christmas window: Dec 22 through Dec 26 -> Christmas Pine
  if (month === 12 && day >= 22 && day <= 26) {
    return 'christmas';
  }

  // New Year's Eve through Jan 3 -> Festive Lanterns
  if ((month === 12 && day === 31) || (month === 1 && day <= 3)) {
    return 'lantern';
  }

  // Lunar New Year window: 3 days before CNY through Lantern Festival (+14 days)
  const cny = LUNAR_NEW_YEAR_DATES[year];
  if (cny) {
    const diff = dayDiffLocal(now, year, cny[0], cny[1]);
    if (diff >= -3 && diff <= 14) {
      return 'lantern';
    }
  }
  const nextCny = LUNAR_NEW_YEAR_DATES[year + 1];
  if (nextCny) {
    const diffNext = dayDiffLocal(now, year + 1, nextCny[0], nextCny[1]);
    if (diffNext >= -3 && diffNext <= 14) {
      return 'lantern';
    }
  }

  // Mid-Autumn window: 2 days before through 2 days after Mid-Autumn Festival
  const midAutumn = MID_AUTUMN_DATES[year];
  if (midAutumn) {
    const diff = dayDiffLocal(now, year, midAutumn[0], midAutumn[1]);
    if (diff >= -2 && diff <= 2) {
      return 'osmanthus';
    }
  }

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
