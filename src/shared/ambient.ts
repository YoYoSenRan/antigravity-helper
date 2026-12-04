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
    icon: '❄',
    nameZh: '冬 · 霜雪冰棱',
    nameEn: 'Winter Frost',
    tagZh: '积雪冰棱 · 冰蕨角纹 · 踩雪脚印',
    tagEn: 'Snow ridge · Ice ferns · Pet footprints',
    swatch: ['#93c5fd', '#e0f2fe'],
  },
  {
    id: 'sakura',
    group: 'season',
    icon: '❀',
    nameZh: '春 · 垂樱花栈',
    nameEn: 'Spring Sakura',
    tagZh: '墨枝花簇 · 3D 翻瓣 · 樱落头顶',
    tagEn: 'Ink branches · Tumbling petals · Head petal',
    swatch: ['#f472b6', '#fbcfe8'],
  },
  {
    id: 'fireflies',
    group: 'season',
    icon: '✧',
    nameZh: '夏 · 萤火夜草',
    nameEn: 'Summer Fireflies',
    tagZh: '夜草露珠 · 暖萤光迹 · 追萤目光',
    tagEn: 'Dew reeds · Drifting fireflies · Gaze track',
    swatch: ['#34d399', '#fde047'],
  },
  {
    id: 'ginkgo',
    group: 'season',
    icon: '🍂',
    nameZh: '秋 · 金杏叠径',
    nameEn: 'Autumn Ginkgo',
    tagZh: '叠层叶带 · 扇形叶脉 · 漫步踢叶',
    tagEn: 'Layered leaves · Fine veins · Leaf kicks',
    swatch: ['#d97706', '#fde047'],
  },
  {
    id: 'rain',
    group: 'minimal',
    icon: '🌧',
    nameZh: '雨夜檐滴',
    nameEn: 'Rainy Eaves',
    tagZh: '檐下悬滴 · 折射水珠 · 撑伞弹雨',
    tagEn: 'Eave droplets · Glass beads · Umbrella splash',
    swatch: ['#38bdf8', '#bae6fd'],
  },
  {
    id: 'cyber',
    group: 'minimal',
    icon: '⌘',
    nameZh: '精密 PCB 微雕',
    nameEn: 'Macro PCB',
    tagZh: '45° 走线 · SMD 焊盘 · 光导刻度',
    tagEn: 'Copper traces · SMD pads · Optical bar',
    swatch: ['#06b6d4', '#67e8f9'],
  },
  {
    id: 'stardust',
    group: 'minimal',
    icon: '✦',
    nameZh: '星盘星轨',
    nameEn: 'Astrolabe Dust',
    tagZh: '天文刻度 · 随主题色 · 锐利星芒',
    tagEn: 'Astrolabe arcs · Theme accent · Crisp stars',
    swatch: ['#8b5cf6', '#c4b5fd'],
  },
  {
    id: 'aurora',
    group: 'minimal',
    icon: '〰',
    nameZh: '极光幕帘',
    nameEn: 'Polar Aurora',
    tagZh: '垂直光束 · 丝绸渐变 · 高空针星',
    tagEn: 'Vertical rays · Silk curtains · Arctic stars',
    swatch: ['#10b981', '#818cf8'],
  },
  {
    id: 'coffee',
    group: 'cozy',
    icon: '☕',
    nameZh: '暖灯手冲',
    nameEn: 'Warm Brew',
    tagZh: '暖钨丝边 · 丝绸热气 · 捧杯小憩',
    tagEn: 'Tungsten rim · Rising steam · Cozy mug',
    swatch: ['#b45309', '#fed7aa'],
  },
  {
    id: 'bubbles',
    group: 'cozy',
    icon: '🌊',
    nameZh: '海盐微浪',
    nameEn: 'Sea Salt Tide',
    tagZh: '玻璃微浪 · 虹彩浮泡 · 水底焦散',
    tagEn: 'Glass waves · Iridescent bubbles · Caustics',
    swatch: ['#0ea5e9', '#c4b5fd'],
  },
  {
    id: 'lantern',
    group: 'festival',
    icon: '🏮',
    nameZh: '新春 · 宫灯提影',
    nameEn: 'Festive Lanterns',
    tagZh: '外肩宫灯 · 回纹烫金 · 提灯投光',
    tagEn: 'Eave lanterns · Gilt lattice · Handheld glow',
    swatch: ['#dc2626', '#fde047'],
  },
  {
    id: 'osmanthus',
    group: 'festival',
    icon: '🌙',
    nameZh: '中秋 · 新月金桂',
    nameEn: 'Moon & Osmanthus',
    tagZh: '柔光新月 · 墨枝金桂 · 桂瓣落顶',
    tagEn: 'Crescent moon · Golden blooms · Head petal',
    swatch: ['#d97706', '#fef08a'],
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
}

export const DEFAULT_AMBIENT_CONFIG: AmbientConfig = {
  enabled: true,
  theme: 'auto',
  corners: true,
  petLink: true,
  hideNativeHoliday: true,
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

  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_AMBIENT_CONFIG.enabled,
    theme,
    corners: typeof obj.corners === 'boolean' ? obj.corners : DEFAULT_AMBIENT_CONFIG.corners,
    petLink: typeof obj.petLink === 'boolean' ? obj.petLink : DEFAULT_AMBIENT_CONFIG.petLink,
    hideNativeHoliday:
      typeof obj.hideNativeHoliday === 'boolean'
        ? obj.hideNativeHoliday
        : DEFAULT_AMBIENT_CONFIG.hideNativeHoliday,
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
 * Resolves `'auto'` into a concrete ambient theme based on local calendar season and major East Asian festivals.
 */
export function resolveAmbientTheme(
  choice: AmbientThemeChoice,
  now: Date = new Date()
): AmbientThemeId {
  if (choice !== 'auto') return choice;

  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const day = now.getDate();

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
}

export type AmbientActivityState = 'idle' | 'thinking' | 'streaming' | 'waiting' | 'celebrate';

export interface PetLiveSnapshot {
  readonly active: boolean;
  readonly count: number;
  readonly trackInset: number;
  readonly actors: readonly PetLiveActorSnapshot[];
  readonly activity: AmbientActivityState;
}

export interface PetAmbientLinkState {
  readonly theme: AmbientThemeId | null;
  readonly headPetalUntil: readonly [number, number, number];
  readonly fireflyTarget: { readonly x: number; readonly y: number } | null;
}
