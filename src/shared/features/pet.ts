import { formatCacheHitPct } from './context.ts';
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
  enabled: true,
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
  readonly eyeWidth?: 1 | 2;
  readonly sleepEyeOffsetY?: number;
  readonly frames: ReadonlyArray<readonly string[]>;
  readonly sleepFrame?: readonly string[];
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
 * High-density integer-scaled matte pixel sprites (18x16 main, 16x14 sidekicks)
 * with hue-shifted outlines, 4-step shading, cheeks, tails/wings, and dedicated sleep poses.
 */
export const PET_SPRITES: Readonly<Record<PetSpriteKey, PixelSpriteDef>> = {
  clay_base: {
    w: 18,
    h: 16,
    seatDrop: 3,
    headY: 2,
    eyePos: [
      [5, 5],
      [11, 5],
    ],
    eyeWidth: 2,
    sleepEyeOffsetY: 1,
    frames: [
      [
        '........OO........',
        '.......OAGO.......',
        '...OOOOOOOOOOOO...',
        '..OLLLLLLLLLLLLO..',
        '..OHHHHMHHMHHHSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        '.OOHBMMMUUMMMBSOO.',
        'OMOHMMMMMMMMMMSOMO',
        '.OOHMMMHMMHMMMSOO.',
        '..OHSSSSSSSSSSSO..',
        '..ODDDDDDDDDDDDO..',
        '...OOOOOOOOOOOO...',
        '....OMMO..OMMO....',
        '....OOOO..OOOO....',
        '..................',
      ],
      [
        '........OO........',
        '.......OGGO.......',
        '...OOOOOOOOOOOO...',
        '..OLLLLLLLLLLLLO..',
        '..OHHHHMHHMHHHSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        '.OOHBMMMUUMMMBSOMO',
        'OMOHMMMMMMMMMMSOO.',
        '.OOHMMMHMMHMMMSO..',
        '..OHSSSSSSSSSSSO..',
        '..ODDDDDDDDDDDDO..',
        '...OOOOOOOOOOOO...',
        '....OMMO..OOOO....',
        '....OOOO..........',
        '..................',
      ],
      [
        '........OO........',
        '.......OAAO.......',
        '...OOOOOOOOOOOO...',
        '..OLLLLLLLLLLLLO..',
        '..OHHHHMHHMHHHSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        '.OOHBMMMUUMMMBSOO.',
        'OMOHMMMMMMMMMMSOMO',
        '.OOHMMMHMMHMMMSOO.',
        '..OHSSSSSSSSSSSO..',
        '..ODDDDDDDDDDDDO..',
        '...OOOOOOOOOOOO...',
        '....OMMO..OMMO....',
        '....OOOO..OOOO....',
        '..................',
      ],
      [
        '........OO........',
        '.......OAGO.......',
        '...OOOOOOOOOOOO...',
        '..OLLLLLLLLLLLLO..',
        '..OHHHHMHHMHHHSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        'OMOHBMMMUUMMMBSOO.',
        '.OOHMMMMMMMMMMSOMO',
        '..OHMMMHMMHMMMSOO.',
        '..OHSSSSSSSSSSSO..',
        '..ODDDDDDDDDDDDO..',
        '...OOOOOOOOOOOO...',
        '....OOOO..OMMO....',
        '..........OOOO....',
        '..................',
      ],
    ],
    sleepFrame: [
      '..................',
      '........OO........',
      '.......OAAO.......',
      '...OOOOOOOOOOOO...',
      '..OLLLLLLLLLLLLO..',
      '..OHHHHMHHMHHHSO..',
      '..OHMMMMMMMMMMSO..',
      '..OHMMMMMMMMMMSO..',
      '..OHBMMMMMMMMBSO..',
      '.OOHMMMMMMMMMMSOO.',
      '.OOHMMMHMMHMMMSOO.',
      '..OHSSSSSSSSSSSO..',
      '..ODDDDDDDDDDDDO..',
      '...OOOOOOOOOOOO...',
      '....OOOO..OOOO....',
      '..................',
    ],
    darkPalette: {
      O: '#3d2824',
      L: '#dfbaa8',
      H: '#cfa08c',
      M: '#bc8670',
      S: '#a36f5b',
      D: '#875948',
      B: '#d98d96',
      U: '#7a4d3f',
      A: '#d4b97c',
      G: '#ede0b4',
    },
    lightPalette: {
      O: '#4a302b',
      L: '#e4bea9',
      H: '#d5a38e',
      M: '#c18870',
      S: '#a8715b',
      D: '#8c5b48',
      B: '#d4828c',
      U: '#7d4d3e',
      A: '#c7a55e',
      G: '#e0cb89',
    },
  },

  oat_cat: {
    w: 18,
    h: 16,
    seatDrop: 3,
    headY: 2,
    eyePos: [
      [4, 5],
      [9, 5],
    ],
    eyeWidth: 2,
    sleepEyeOffsetY: 2,
    frames: [
      [
        '..OO.......OO.....',
        '.OHMO.....OMHO....',
        '.OHPOOOOOOOPHO....',
        '.OHHLSLSLSLHHO....',
        '.OHMMMMMMMMMHO.OO.',
        '.OHMMMMMMMMMHOOWWO',
        '.OHMMMMMMMMMHOOMO.',
        '.OHBMMMPMMMBHOOMO.',
        '.OHMMMWWWMMMHOOMO.',
        '..OHMMWWWMMHO.OMO.',
        '..OHSWWWWWSDOOMO..',
        '..ODSWWWWWWDOOO...',
        '..OOOOOOOOOOO.....',
        '...OWWO.OWWO......',
        '...OOOO.OOOO......',
        '..................',
      ],
      [
        '..OO.......OO.....',
        '.OHMO.....OMHO....',
        '.OHPOOOOOOOPHO....',
        '.OHHLSLSLSLHHO....',
        '.OHMMMMMMMMMHO..OO',
        '.OHMMMMMMMMMHO.OWO',
        '.OHMMMMMMMMMHO.OMO',
        '.OHBMMMPMMMBHO.OMO',
        '.OHMMMWWWMMMHOOMO.',
        '..OHMMWWWMMHO.OMO.',
        '..OHSWWWWWSDOOMO..',
        '..ODSWWWWWWDOOO...',
        '..OOOOOOOOOOO.....',
        '...OWWO.OOOO......',
        '...OOOO...........',
        '..................',
      ],
      [
        '.OO........OO.....',
        'OHMOO.....OMHO....',
        '.OHPOOOOOOOPHO....',
        '.OHHLSLSLSLHHO....',
        '.OHMMMMMMMMMHO.OO.',
        '.OHMMMMMMMMMHOOWWO',
        '.OHMMMMMMMMMHOOMO.',
        '.OHBMMMPMMMBHOOMO.',
        '.OHMMMWWWMMMHOOMO.',
        '..OHMMWWWMMHO.OMO.',
        '..OHSWWWWWSDOOMO..',
        '..ODSWWWWWWDOOO...',
        '..OOOOOOOOOOO.....',
        '...OWWO.OWWO......',
        '...OOOO.OOOO......',
        '..................',
      ],
      [
        '..OO.......OO.....',
        '.OHMO.....OMHO....',
        '.OHPOOOOOOOPHO....',
        '.OHHLSLSLSLHHO....',
        '.OHMMMMMMMMMHOO...',
        '.OHMMMMMMMMMHOOWO.',
        '.OHMMMMMMMMMHOOMO.',
        '.OHBMMMPMMMBHOOMO.',
        '.OHMMMWWWMMMHOOMO.',
        '..OHMMWWWMMHO.OMO.',
        '..OHSWWWWWSDOOMO..',
        '..ODSWWWWWWDOOO...',
        '..OOOOOOOOOOO.....',
        '...OOOO.OWWO......',
        '........OOOO......',
        '..................',
      ],
    ],
    sleepFrame: [
      '..................',
      '..................',
      '..OO.......OO.....',
      '.OHMO.....OMHO....',
      '.OHPOOOOOOOPHO....',
      '.OHHLSLSLSLHHO....',
      '.OHMMMMMMMMMHO....',
      '.OHMMMMMMMMMHO....',
      '.OHBMMMPMMMBHOO...',
      '.OHMMMWWWMMMHOOO..',
      '.OHSMWWWWWMSHOMO..',
      '.ODSWWWWWWWSDWWO..',
      '..ODDDDDDDDDDMO...',
      '...OOOOOOOOOOO....',
      '..................',
      '..................',
    ],
    darkPalette: {
      O: '#3d3530',
      L: '#ece6dc',
      H: '#dfd7cb',
      M: '#cbc2b4',
      S: '#a99d8d',
      D: '#8e8274',
      W: '#f2ede6',
      P: '#d9a3ab',
      B: '#dba0a8',
    },
    lightPalette: {
      O: '#473e38',
      L: '#ebe4d8',
      H: '#ddd3c5',
      M: '#c9beb0',
      S: '#a39585',
      D: '#897b6d',
      W: '#f5f0e8',
      P: '#cf939d',
      B: '#d2919a',
    },
  },

  mist_wisp: {
    w: 18,
    h: 16,
    seatDrop: 2,
    headY: 2,
    eyePos: [
      [5, 5],
      [11, 5],
    ],
    eyeWidth: 2,
    sleepEyeOffsetY: 1,
    frames: [
      [
        '.......OOOO.......',
        '.....OOHLLHOO.....',
        '...OOHLLLLLLHOO...',
        '..OHHLLLAALLHHSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        '.OOHBMMMMMMMMBSOO.',
        'OMOHMWWWWWWWWMHOMO',
        '.OOHMMWWWWWWMMHOO.',
        '..OHMMMMMMMMMMHO..',
        '..OSSSSSSSSSSSSO..',
        '..ODDOODDDDOODDO..',
        '..OO..OODDOO..OO..',
        '.......OOOO.......',
        '..................',
      ],
      [
        '........OOOO......',
        '.....OOHLLHOO.....',
        '...OOHLLLLLLHOO...',
        '..OHHLLLAALLHHSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        'OMOHBMMMMMMMMBSOO.',
        '.OOHMWWWWWWWWMHOMO',
        '..OHMMWWWWWWMMHOO.',
        '..OHMMMMMMMMMMHO..',
        '..OSSSSSSSSSSSSO..',
        '...ODDOODDDDOODD..',
        '...OOOO..OOOO.OO..',
        '..................',
        '..................',
      ],
      [
        '.......OOOO.......',
        '.....OOHLLHOO.....',
        '...OOHLLLLLLHOO...',
        '..OHHLLLAALLHHSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        '.OOHBMMMMMMMMBSOO.',
        'OMOHMWWWWWWWWMHOMO',
        '.OOHMMWWWWWWMMHOO.',
        '..OHMMMMMMMMMMHO..',
        '..OSSSSSSSSSSSSO..',
        '..ODDDDOODDDDOOO..',
        '..OOOO..OOOO......',
        '..................',
        '..................',
      ],
      [
        '......OOOO........',
        '.....OOHLLHOO.....',
        '...OOHLLLLLLHOO...',
        '..OHHLLLAALLHHSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        '..OHMMMMMMMMMMSO..',
        '.OOHBMMMMMMMMBSOMO',
        'OMOHMWWWWWWWWMHOO.',
        '.OOHMMWWWWWWMMHO..',
        '..OHMMMMMMMMMMHO..',
        '..OSSSSSSSSSSSSO..',
        '..ODDOODDDDOODDO..',
        '..OO..OOOO..OOOO..',
        '..................',
        '..................',
      ],
    ],
    sleepFrame: [
      '..................',
      '.......OOOO.......',
      '.....OOHLLHOO.....',
      '...OOHLLLLLLHOO...',
      '..OHHLLLAALLHHSO..',
      '..OHMMMMMMMMMMSO..',
      '..OHMMMMMMMMMMSO..',
      '..OHMMMMMMMMMMSO..',
      '..OHBMMMMMMMMBSO..',
      '.OOHMWWWWWWWWMHOO.',
      '.OOHMMWWWWWWMMHOO.',
      '..OHMMMMMMMMMMHO..',
      '..OSSSSSSSSSSSSO..',
      '..ODDDDDDDDDDDDO..',
      '...OOOOOOOOOOOO...',
      '..................',
    ],
    darkPalette: {
      O: '#2c3748',
      L: '#d6e2f0',
      H: '#b4c6dc',
      M: '#8fa7c5',
      S: '#728aad',
      D: '#5a7091',
      A: '#dcd0a8',
      W: '#cfd6e0',
      B: '#c498b4',
    },
    lightPalette: {
      O: '#38465c',
      L: '#cfe0f2',
      H: '#a6bcd6',
      M: '#7f9aba',
      S: '#647fa3',
      D: '#4e6688',
      A: '#ccbd8a',
      W: '#dfe5ee',
      B: '#bd8aa9',
    },
  },

  slate_bot: {
    w: 18,
    h: 16,
    seatDrop: 3,
    headY: 2,
    eyePos: [
      [5, 5],
      [11, 5],
    ],
    eyeWidth: 2,
    sleepEyeOffsetY: 1,
    frames: [
      [
        '.......OOOO.......',
        '.......OCCO.......',
        '...OOOOOOOOOOOO...',
        '..OLLLLLLLLLLLLO..',
        '.OOHVVVVGGVVVVHOO.',
        'ODOVVVVVGVVVVVVODO',
        'ODOVVVVVVVVVVVVODO',
        '.OOHVVVVVVVVVVHOO.',
        '..OHMMMOCCOMMMHO..',
        '.OOHMMMMMMMMMMHOO.',
        'ODODDDDDDDDDDDDODO',
        '..OOOOOOOOOOOOOO..',
        '...OODDO..ODDOO...',
        '...OOCCO..OCCOO...',
        '...OOOO....OOOO...',
        '..................',
      ],
      [
        '.......OOOO.......',
        '.......OAAO.......',
        '...OOOOOOOOOOOO...',
        '..OLLLLLLLLLLLLO..',
        '.OOHVVVVGGVVVVHOO.',
        'ODOVVVVVGVVVVVVODO',
        'ODOVVVVVVVVVVVVODO',
        '.OOHVVVVVVVVVVHOO.',
        '..OHMMMOCCOMMMHO..',
        'ODOHMMMMMMMMMMHOO.',
        '.OODDDDDDDDDDDDODO',
        '..OOOOOOOOOOOOOO..',
        '...OODDO..OOOOO...',
        '...OOCCO..........',
        '...OOOO...........',
        '..................',
      ],
      [
        '.......OOOO.......',
        '.......OCCO.......',
        '...OOOOOOOOOOOO...',
        '..OLLLLLLLLLLLLO..',
        '.OOHVVVVGGVVVVHOO.',
        'ODOVVVVVGVVVVVVODO',
        'ODOVVVVVVVVVVVVODO',
        '.OOHVVVVVVVVVVHOO.',
        '..OHMMMOAAOMMMHO..',
        '.OOHMMMMMMMMMMHOO.',
        'ODODDDDDDDDDDDDODO',
        '..OOOOOOOOOOOOOO..',
        '...OODDO..ODDOO...',
        '...OOCCO..OCCOO...',
        '...OOOO....OOOO...',
        '..................',
      ],
      [
        '.......OOOO.......',
        '.......OAAO.......',
        '...OOOOOOOOOOOO...',
        '..OLLLLLLLLLLLLO..',
        '.OOHVVVVGGVVVVHOO.',
        'ODOVVVVVGVVVVVVODO',
        'ODOVVVVVVVVVVVVODO',
        '.OOHVVVVVVVVVVHOO.',
        '..OHMMMOCCOMMMHO..',
        '.OOHMMMMMMMMMMHODO',
        'ODODDDDDDDDDDDDOO.',
        '..OOOOOOOOOOOOOO..',
        '...OOOOO..ODDOO...',
        '..........OCCOO...',
        '...........OOOO...',
        '..................',
      ],
    ],
    sleepFrame: [
      '..................',
      '.......OOOO.......',
      '.......ODDO.......',
      '...OOOOOOOOOOOO...',
      '..OLLLLLLLLLLLLO..',
      '.OOHVVVVGGVVVVHOO.',
      'ODOVVVVVGVVVVVVODO',
      'ODOVVVVVVVVVVVVODO',
      '.OOHVVVVVVVVVVHOO.',
      '..OHMMMODDOMMMHO..',
      '.OOHMMMMMMMMMMHOO.',
      '..ODDDDDDDDDDDDO..',
      '..OOOOOOOOOOOOOO..',
      '...OOCCO..OCCOO...',
      '...OOOO....OOOO...',
      '..................',
    ],
    darkPalette: {
      O: '#222938',
      L: '#cdd5e0',
      H: '#aeb8c7',
      M: '#8792a3',
      D: '#626e82',
      V: '#18202e',
      G: '#364a66',
      C: '#6ea8b8',
      A: '#cfb97e',
    },
    lightPalette: {
      O: '#2e374a',
      L: '#c2cbd8',
      H: '#9faab9',
      M: '#7a8699',
      D: '#586478',
      V: '#1c2638',
      G: '#3e5678',
      C: '#4e8ea0',
      A: '#bda15d',
    },
    visorEyeColor: '#84c7d4',
  },

  mini_cat: {
    w: 16,
    h: 14,
    seatDrop: 2,
    headY: 1,
    eyePos: [
      [4, 5],
      [8, 5],
    ],
    eyeWidth: 1,
    sleepEyeOffsetY: 2,
    frames: [
      [
        '..OO.....OO.....',
        '.OHMO...OMHO....',
        '.OHPOOOOOPHO....',
        '.OHHMMMMMHHO..OO',
        '.OHMMMWMMMHO.OWO',
        '.OHMWWWWWMWHOOMO',
        '.OWBWWPWWBWO.OMO',
        '..OWWWWWWWO.OMO.',
        '..OHMWWWMHOOMO..',
        '..ODMWWWMDOOO...',
        '..OOOOOOOOO.....',
        '...OWO.OWO......',
        '...OOO.OOO......',
        '................',
      ],
      [
        '..OO.....OO.....',
        '.OHMO...OMHO....',
        '.OHPOOOOOPHO....',
        '.OHHMMMMMHHO...O',
        '.OHMMMWMMMHO..OO',
        '.OHMWWWWWMWHOOWO',
        '.OWBWWPWWBWO.OMO',
        '..OWWWWWWWO.OMO.',
        '..OHMWWWMHOOMO..',
        '..ODMWWWMDOOO...',
        '..OOOOOOOOO.....',
        '...OWO.OOO......',
        '...OOO..........',
        '................',
      ],
      [
        '.OO......OO.....',
        'OHMOO...OMHO....',
        '.OHPOOOOOPHO....',
        '.OHHMMMMMHHO..OO',
        '.OHMMMWMMMHO.OWO',
        '.OHMWWWWWMWHOOMO',
        '.OWBWWPWWBWO.OMO',
        '..OWWWWWWWO.OMO.',
        '..OHMWWWMHOOMO..',
        '..ODMWWWMDOOO...',
        '..OOOOOOOOO.....',
        '...OWO.OWO......',
        '...OOO.OOO......',
        '................',
      ],
      [
        '..OO.....OO.....',
        '.OHMO...OMHO....',
        '.OHPOOOOOPHO....',
        '.OHHMMMMMHHOO...',
        '.OHMMMWMMMHOOO..',
        '.OHMWWWWWMWOWO..',
        '.OWBWWPWWBWOOMO.',
        '..OWWWWWWWO.OMO.',
        '..OHMWWWMHOOMO..',
        '..ODMWWWMDOOO...',
        '..OOOOOOOOO.....',
        '...OOO.OWO......',
        '.......OOO......',
        '................',
      ],
    ],
    sleepFrame: [
      '................',
      '................',
      '..OO.....OO.....',
      '.OHMO...OMHO....',
      '.OHPOOOOOPHO....',
      '.OHHMMMMMHHO....',
      '.OHMMMWMMMHO....',
      '.OHMWWWWWMWHO...',
      '.OWBWWPWWBWOO...',
      '.OHMWWWWWWMHOO..',
      '.ODMWWWWWWMOWO..',
      '..ODDDDDDDOMO...',
      '...OOOOOOOOO....',
      '................',
    ],
    darkPalette: {
      O: '#2c2e3a',
      H: '#b2abc7',
      M: '#928aa8',
      D: '#716a87',
      W: '#ebe9f0',
      P: '#d69ea9',
      B: '#d89eab',
    },
    lightPalette: {
      O: '#383b4a',
      H: '#a39bbd',
      M: '#837a9c',
      D: '#645d7a',
      W: '#f2f0f7',
      P: '#cc8f9c',
      B: '#cf8f9e',
    },
  },

  mini_wisp: {
    w: 16,
    h: 14,
    seatDrop: 2,
    headY: 1,
    eyePos: [
      [5, 6],
      [10, 6],
    ],
    eyeWidth: 1,
    sleepEyeOffsetY: 1,
    frames: [
      [
        '.......OO.......',
        '......OWWO......',
        '....OORRRROO....',
        '...ORTRRRRTRO...',
        '..OOTTTTTTTTOO..',
        '..OHMMWWWWMMHO..',
        '..OHMWWWWWWMHO..',
        '.OOHBWWKKWWBHOO.',
        'OMOHMWWWWWWMHOMO',
        'OMODMWWWWWWMDOMO',
        '.OODMWWWWWWMDOO.',
        '..OODDDDDDDDOO..',
        '...OKKO..OKKO...',
        '...OOOO..OOOO...',
      ],
      [
        '........OO......',
        '.......OWWO.....',
        '....OORRRROO....',
        '...ORTRRRRTRO...',
        '..OOTTTTTTTTOO..',
        '..OHMMWWWWMMHO..',
        '.OOHMWWWWWWMHOO.',
        'OMOHBWWKKWWBHOMO',
        '.OOHMWWWWWWMHOO.',
        '..ODMWWWWWWMDO..',
        '..ODMWWWWWWMDO..',
        '..OODDDDDDDDOO..',
        '...OKKO..OOOO...',
        '...OOOO.........',
      ],
      [
        '.......OO.......',
        '......OWWO......',
        '....OORRRROO....',
        '...ORTRRRRTRO...',
        '..OOTTTTTTTTOO..',
        '..OHMMWWWWMMHO..',
        '..OHMWWWWWWMHO..',
        '.OOHBWWKKWWBHOO.',
        'OMOHMWWWWWWMHOMO',
        'OMODMWWWWWWMDOMO',
        '.OODMWWWWWWMDOO.',
        '..OODDDDDDDDOO..',
        '...OKKO..OKKO...',
        '...OOOO..OOOO...',
      ],
      [
        '......OO........',
        '.....OWWO.......',
        '....OORRRROO....',
        '...ORTRRRRTRO...',
        '..OOTTTTTTTTOO..',
        '..OHMMWWWWMMHO..',
        '.OOHMWWWWWWMHOO.',
        'OMOHBWWKKWWBHOMO',
        '.OOHMWWWWWWMHOO.',
        '..ODMWWWWWWMDO..',
        '..ODMWWWWWWMDO..',
        '..OODDDDDDDDOO..',
        '...OOOO..OKKO...',
        '.........OOOO...',
      ],
    ],
    sleepFrame: [
      '................',
      '.......OO.......',
      '......OWWO......',
      '....OORRRROO....',
      '...ORTRRRRTRO...',
      '..OOTTTTTTTTOO..',
      '..OHMMWWWWMMHO..',
      '..OHMWWWWWWMHO..',
      '..OHBWWKKWWBHO..',
      '.OOHMWWWWWWMHOO.',
      '.OODMWWWWWWMDOO.',
      '..OODDDDDDDDOO..',
      '...OOOO..OOOO...',
      '................',
    ],
    darkPalette: {
      O: '#253242',
      W: '#edf0f4',
      R: '#b87a7a',
      T: '#cfa19a',
      H: '#84a6b5',
      M: '#668999',
      D: '#4a6b7a',
      K: '#d9a46c',
      B: '#d69ca8',
    },
    lightPalette: {
      O: '#304054',
      W: '#f5f7fa',
      R: '#b36d6d',
      T: '#ca968e',
      H: '#7498a8',
      M: '#577b8c',
      D: '#405f6e',
      K: '#cf9456',
      B: '#cc8d9b',
    },
  },
};

export interface PetPresetMeta {
  readonly id: PetPresetId;
  readonly sprite: PetSpriteKey;
  readonly labelZh: string;
  readonly subZh: string;
  readonly labelEn: string;
  readonly subEn: string;
}

export const PET_PRESETS: readonly PetPresetMeta[] = [
  {
    id: 'clay',
    sprite: 'clay_base',
    labelZh: '哑光陶土',
    subZh: '柔和珊瑚方块',
    labelEn: 'Matte Clay',
    subEn: 'Soft terracotta buddy',
  },
  {
    id: 'oat',
    sprite: 'oat_cat',
    labelZh: '燕麦小猫',
    subZh: '温润米白奶猫',
    labelEn: 'Oat Cat',
    subEn: 'Warm cream kitten',
  },
  {
    id: 'mist',
    sprite: 'mist_wisp',
    labelZh: '雾霭小灵',
    subZh: '低饱和雾蓝灵',
    labelEn: 'Mist Wisp',
    subEn: 'Quiet slate spirit',
  },
  {
    id: 'slate',
    sprite: 'slate_bot',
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
    const pctText = formatCacheHitPct(input.cacheHitPct);
    parts.push(isZh ? `缓存 ${pctText}` : `Cache ${pctText}`);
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

// ===== Meme / Slang Micro-Lines, Actor Personalities & Multi-Pet Interactive Skits =====

export type PetToyKind = 'yarn' | 'fish' | 'coffee';

export interface PetActorProfile {
  readonly actor: 0 | 1 | 2;
  readonly walkSpeed: number;
  readonly chaseSpeed: number;
  readonly foodSpeed: number;
  readonly napBias: number;
}

/**
 * Distinct movement personalities:
 * 0 = Lead companion (steady), 1 = Tuxedo cat (agile & playful), 2 = Beanie penguin (sleepy foodie sprinter).
 */
export const PET_ACTOR_PROFILES: readonly [PetActorProfile, PetActorProfile, PetActorProfile] = [
  { actor: 0, walkSpeed: 38, chaseSpeed: 68, foodSpeed: 72, napBias: 0.14 },
  { actor: 1, walkSpeed: 52, chaseSpeed: 96, foodSpeed: 84, napBias: 0.22 },
  { actor: 2, walkSpeed: 34, chaseSpeed: 64, foodSpeed: 102, napBias: 0.44 },
];

export interface PetWorkFormation {
  readonly anchorX: number;
  readonly dir: 1 | -1;
}

function getWorkFormationMetrics(actorCount: number): {
  frontClear: number;
  backClear: number;
  centerOffset: number;
} {
  if (actorCount <= 1) return { frontClear: 42, backClear: 32, centerOffset: 0 };
  if (actorCount === 2) return { frontClear: 114, backClear: 32, centerOffset: 26 };
  return { frontClear: 126, backClear: 40, centerOffset: 40 };
}

/**
 * Clamps a work formation lead anchor so neither work props nor sidekicks clip the canvas edges.
 */
export function clampPetWorkAnchor(
  anchorX: number,
  dir: 1 | -1,
  actorCount: number,
  trackW: number
): number {
  const safeW = Math.max(120, trackW);
  const count = Math.max(1, Math.min(3, actorCount));
  const { frontClear, backClear } = getWorkFormationMetrics(count);
  const minAnchor = dir < 0 ? frontClear : backClear;
  const maxAnchor = dir < 0 ? safeW - backClear : safeW - frontClear;
  if (minAnchor > maxAnchor) {
    return Math.max(28, Math.min(safeW - 28, Math.round((minAnchor + maxAnchor) / 2)));
  }
  return Math.max(minAnchor, Math.min(maxAnchor, anchorX));
}

/**
 * Resolves a local work anchor and facing/layout direction around the squad's current positions.
 */
export function resolvePetWorkFormation(
  actorXs: readonly number[],
  trackW: number,
  preferredDir: 1 | -1 = -1
): PetWorkFormation {
  const safeW = Math.max(120, trackW);
  const count = Math.max(1, Math.min(3, actorXs.length));
  const { frontClear, centerOffset } = getWorkFormationMetrics(count);

  const leadX = actorXs[0] ?? safeW - 60;
  let sumX = 0;
  for (let i = 0; i < count; i += 1) {
    sumX += actorXs[i] ?? leadX;
  }
  const centroid = sumX / count;

  const minForLeft = frontClear - centerOffset;
  const maxForRight = safeW - (frontClear - centerOffset);

  let dir: 1 | -1;
  if (centroid < minForLeft && centroid <= safeW * 0.5) {
    dir = 1;
  } else if (centroid > maxForRight && centroid >= safeW * 0.5) {
    dir = -1;
  } else if (count >= 2) {
    let sideSum = 0;
    for (let i = 1; i < count; i += 1) {
      sideSum += actorXs[i] ?? leadX;
    }
    const sideAvg = sideSum / (count - 1);
    if (Math.abs(sideAvg - leadX) > 6) {
      dir = sideAvg > leadX ? 1 : -1;
    } else {
      dir = preferredDir;
    }
  } else {
    dir = preferredDir;
  }

  const anchorX = clampPetWorkAnchor(centroid - dir * centerOffset, dir, count, safeW);
  return { anchorX, dir };
}

export type PetActorId = 0 | 1 | 2;

export type PetSlangCategory =
  | 'idle'
  | 'pat'
  | 'pat_grumpy'
  | 'combo'
  | 'thinking'
  | 'long_thinking'
  | 'streaming'
  | 'streaming_overclock'
  | 'tool_read'
  | 'tool_edit'
  | 'tool_cmd'
  | 'tool_web'
  | 'celebrate'
  | 'error'
  | 'error_support'
  | 'error_recovered'
  | 'sleep'
  | 'night_idle'
  | 'bg_done'
  | 'drag'
  | 'drag_dizzy'
  | 'toss_hit'
  | 'toss_revenge'
  | 'toss_apology'
  | 'ball_hit'
  | 'food_win'
  | 'food_miss'
  | 'tease'
  | 'send_plane'
  | 'work_banter'
  | 'ctx_heavy'
  | 'ambient_petal'
  | 'ambient_rain';

interface LocalizedLines {
  readonly zh: readonly string[];
  readonly en: readonly string[];
}

/**
 * Per-actor persona dialogue pools:
 * 0 = Lead buddy (composed-on-the-outside coder who cracks under bugs)
 * 1 = Tuxedo cat (snarky prankster, blame-shifter, tsundere)
 * 2 = Beanie penguin (absurdist foodie, sleepy head, exclusive owner of "咕咕嘎嘎")
 */
export const PET_ACTOR_SLANG: Readonly<
  Partial<Record<PetSlangCategory, Readonly<Partial<Record<PetActorId, LocalizedLines>>>>>
> = {
  idle: {
    0: {
      zh: ['精神状态良好，暂时没疯', '表面在发呆，实则在待命', '今天也是天选牛马', '摸鱼是不可能摸鱼的', '正在加载今日份耐心'],
      en: ['Mentally stable (mostly)', 'Idling professionally', 'Ready to ship anytime', 'Loading patience…'],
    },
    1: {
      zh: ['猫生苦短，建议直接躺平', '别看我，看你的报错去', '有瓜叫我，干活免谈', '今天准备写几个新特性？', '这班就非上不可吗'],
      en: ['Life is short, take a nap', 'Wake me for drama only', 'Shipping bugs or features?', 'Too cool to work'],
    },
    2: {
      zh: ['咕咕嘎嘎，脑子已清空', '精神状态遥遥领先！', '什么时候开饭，急', '只要躺得够平，锅就砸不到我', '已进入省电发呆模式'],
      en: ['Quack quack, zero thoughts', 'Vibing on airplane mode', 'Snack time yet?', 'Too flat to blame'],
    },
  },
  pat: {
    0: {
      zh: ['别薅了，头顶快反光了', '情绪价值到位，继续搬砖！', '摸头可以，加需求免谈', '好好好，勉强原谅你加班', '手劲不错，像改需求的狠劲'],
      en: ['Careful, balding soon!', 'Morale +100, back to work!', 'Pats yes, scope creep no', 'Alright, forgiven'],
    },
    1: {
      zh: ['准你撸三秒，超时收费', '猫条没到位，先别乱动手动脚', '哼，手法勉强及格吧', '别摸秃了，明天还要见猫', '再撸一口就咬你鼠标线！'],
      en: ['3 seconds max, human', 'No treats, no pets!', 'Hmph… acceptable technique', 'Watch the whiskers!'],
    },
    2: {
      zh: ['咕咕嘎嘎！再摸就融化了', '别戳肚子，小鱼干要晃出来了', '好耶，被老板翻牌了！', '摸头可以，顺便投喂一下？', '大脑已经完全放空，继续！'],
      en: ['Quack! Melting from pats~', 'Careful, full of fish!', 'Yay, boss noticed me!', 'Pat = snack tax, right?'],
    },
  },
  pat_grumpy: {
    0: {
      zh: ['谁把我强制开机了？！', '刚梦到需求一次过…', '起床气加载 99%，你最好有事'],
      en: ['Who force-booted me?!', 'I was dreaming of green builds…', 'Grumpy mode 99%'],
    },
    1: {
      zh: ['哈？！吵猫清梦，你完了！', '刚睡着就戳，礼貌吗你！', '赔我十根猫条，不然免谈！'],
      en: ['Excuse me?! Nap interrupted!', 'Ten treats for damages!', 'Do NOT poke a sleeping cat!'],
    },
    2: {
      zh: ['咕嘎！！刚梦到十斤小鱼干！', '谁断我休眠电源了？！', '天塌了吗？没塌我继续睡！'],
      en: ['QUACK!! My dream fish!!', 'Who unplugged my nap?!', 'Unless prod is down, zzz…'],
    },
  },
  combo: {
    0: {
      zh: ['五连击！要被撸出火星子了！', '停停停！我要原地起飞了！', '这手速不去打音游可惜了！'],
      en: ['5x combo! Catching fire!', 'Stop, reaching orbit!', 'Rhythm game pro?!'],
    },
    1: {
      zh: ['住手！猫毛飞得满屏幕都是！', '救命！老板进入狂暴撸猫模式！', '再点我就要踩你键盘了！'],
      en: ['Fur everywhere, stahp!', 'Turbo pet overload!', 'One more tap and I walk on F12!'],
    },
    2: {
      zh: ['咕咕嘎嘎涡轮增压起飞！！', '五连暴击！鹅要转成电风扇了！', '哈哈哈哈好痒！救救企鹅！'],
      en: ['QUACK TURBO LIFTOFF!!', 'Spinning like a fan!', 'Tickles!! Help!!'],
    },
  },
  thinking: {
    0: {
      zh: ['CPU 干冒烟了，别催', '让我盘盘逻辑，脑子在转了', '先算一卦，看这需求怎么解', '大脑超频中，请勿拍打'],
      en: ['CPU smoking, hold on', 'Mapping out the plan…', 'Consulting the code oracle', 'Brain overclocking'],
    },
    1: {
      zh: ['它正在硬想，先别打扰', '这题看着有点费脑细胞', '坐等大佬憋个大招出来'],
      en: ['Shh, heavy thinking ahead', 'Burning serious brain cells', 'Waiting for the big brain play'],
    },
    2: {
      zh: ['思考中…鹅的内存快溢出了', '它在烧脑，我先帮它发会呆'],
      en: ['My RAM just overflowed', 'I will stare blankly in support'],
    },
  },
  long_thinking: {
    0: {
      zh: ['这把是高端局，容我再捋捋', '脑壳有点烫，正在极限推演'],
      en: ['High-elo problem, still cooking', 'Deep dive in progress…'],
    },
    1: {
      zh: ['想这么久，在算宇宙终极答案？', '再想下去天都要亮了喂'],
      en: ['Solving meaning of life?', 'Wake me when the answer drops'],
    },
    2: {
      zh: ['等得鹅都要自动关机了…', '老板喝口水吧，它还在憋大招'],
      en: ['Almost auto-slept waiting…', 'Grab water, still cooking'],
    },
  },
  streaming: {
    0: {
      zh: ['灵感来了，直接开写！', '丝滑输出中，别眨眼', '这套连招你接好了', '思路全通，键盘敲冒烟！'],
      en: ['Ideas flowing, shipping now!', 'Smooth output incoming', 'Combo locked in!'],
    },
    1: {
      zh: ['哦哟，开始疯狂吐字了', '这波操作有点东西啊'],
      en: ['Ooh, words flying fast', 'Okay, kinda impressive'],
    },
    2: {
      zh: ['好耶！它活过来了！', '狂暴输出，我负责在旁边喊 666'],
      en: ['It lives!!', 'I am just here to cheer!'],
    },
  },
  streaming_overclock: {
    0: {
      zh: ['手速开挂！键盘已经着火了！', '全功率飙车，系好安全带！', '这吐字速度，根本刹不住！'],
      en: ['Keyboard literally on fire!', 'Full turbo, buckle up!', 'No brakes on this stream!'],
    },
    1: {
      zh: ['好家伙，开了二倍速是吧？！', '太快了，猫眼都要看花了！'],
      en: ['2x speed hack?!', 'Too fast for cat eyes!'],
    },
    2: {
      zh: ['咕咕嘎嘎！这速度要起飞啦！', '狂暴飙车！毛球要吹飞了！'],
      en: ['QUACK!! Going supersonic!', 'Hold onto my pom-pom!'],
    },
  },
  tool_read: {
    0: {
      zh: ['让我康康这坨祖传代码', '翻箱倒柜找线索中', '逐行鉴赏，看看哪里藏雷', '破案第一步：先读源码'],
      en: ['Inspecting ancient scrolls', 'Hunting for clues…', 'Reading every single line'],
    },
    1: {
      zh: ['这注释全靠心电感应啊', '放大镜擦亮，准备抓内鬼'],
      en: ['Zero comments, pure telepathy', 'Detective cat on duty'],
    },
    2: {
      zh: ['密密麻麻，看得鹅两眼一黑', '假装看懂了，先点个头'],
      en: ['So many lines… dizzy…', 'Nodding like I understand'],
    },
  },
  tool_edit: {
    0: {
      zh: ['祖传代码动大手术中', '手搓神仙代码，别急', '这刀下去绝对丝滑，信我', '精密缝合中，请勿摇晃'],
      en: ['Open-heart code surgery', 'Hand-crafting clean diffs', 'Trust the refactor'],
    },
    1: {
      zh: ['别把本来能跑的改炸了啊', '大胆改！出事就说是特性'],
      en: ['Do not break what worked!', 'If it breaks, call it a feature'],
    },
    2: {
      zh: ['噼里啪啦！听着就很厉害', '我负责递扳手，修好请吃鱼'],
      en: ['Clack clack! Sounds smart!', 'Handing over the wrench!'],
    },
  },
  tool_cmd: {
    0: {
      zh: ['玄学祈祷：全绿！全绿！', '跑起来了，心脏骤停三秒', '求求了，千万别飘红啊', '终端启动，听天由命！'],
      en: ['Praying for all green!', 'Holding breath for exit 0…', 'No red logs pls!'],
    },
    1: {
      zh: ['开盘了！赌一根猫条这把飘红', '买定离手，我压一遍过！'],
      en: ['Placing bets on red or green!', 'One treat says it passes!'],
    },
    2: {
      zh: ['只要我不看日志就没报错', '闭眼祈祷中，咕咕保佑全绿'],
      en: ['No error if I close my eyes', 'Quack blessing for green CI'],
    },
  },
  tool_web: {
    0: {
      zh: ['场外摇人中，信号满格', '联网查攻略，马上回来', '正在呼叫外部支援'],
      en: ['Calling in backup!', 'Checking the docs online', 'Signal bars maxed out'],
    },
    1: {
      zh: ['上网偷师去了，嘘——', '去外边打探情报咯'],
      en: ['Gathering secret intel…', 'Peeking outside the sandbox'],
    },
    2: {
      zh: ['天线竖起来！滴滴滴！', '顺便看看小鱼干打折没'],
      en: ['Antenna up! Beep boop!', 'Check if fish is on sale too'],
    },
  },
  celebrate: {
    0: {
      zh: ['拿下！今天又是天选牛马', '稳稳落地，深藏功与名', '一次过？我甚至有点不习惯', '优雅收工，建议直接加鸡腿'],
      en: ['Clean W! Ship it!', 'First try? Feels illegal', 'Done and dusted!'],
    },
    1: {
      zh: ['居然真跑通了，算你有点东西', '好耶，可以名正言顺摸鱼了', '老板牛哇，这波我吹爆'],
      en: ['Wait, it actually worked?!', 'Legal slack-off time!', 'Okay boss, respect'],
    },
    2: {
      zh: ['收工！奖励自己三条小鱼干', '咕咕嘎嘎拿下！精神状态满血', '赢麻了！宣布今天提前下班！'],
      en: ['Quack W! Three fish earned!', 'We won! Clocking out early!'],
    },
  },
  error: {
    0: {
      zh: ['寄了！红字直接糊脸！', '救命！这报错比我命还长', '红温预警！先别摔键盘！', '翻车了翻车了，马上抢救！'],
      en: ['Welp, wall of red text!', 'Code red! Save the keyboard!', 'Crash landing, fixing now!'],
    },
    1: {
      zh: ['先声明，这行绝对不是我改的', '哇哦，喜提大红字一串'],
      en: ['Not my commit, check git blame!', 'Ooh, spicy red stack trace'],
    },
    2: {
      zh: ['莫慌，喝口冰美式压压惊', '咕嘎！要不咱直接回滚吧…'],
      en: ['Panic-sipping iced coffee', 'Quack… git revert maybe?'],
    },
  },
  error_support: {
    0: {
      zh: ['别慌，马上定位根因！', '小场面，深呼吸救一下'],
      en: ['Stay calm, tracing root cause!', 'We can patch this!'],
    },
    1: {
      zh: ['先声明，这行真不是我写的！', '没事，删了重写算新功能', '经典红字，建议重启试试'],
      en: ['Check git blame, not me!', 'Delete it and call it v2', 'Have you tried turning it off?'],
    },
    2: {
      zh: ['莫慌！递杯冰美式给你降降温', '咕咕嘎嘎，实在不行就回滚吧', '天塌不了，先吃口鱼干压压惊'],
      en: ['Emergency iced coffee incoming!', 'Quack, rollback is always free', 'Snack first, panic later'],
    },
  },
  error_recovered: {
    0: {
      zh: ['起死回生！刚才差点写遗书', '医学奇迹！居然真救回来了！', '就说问题不大吧（擦冷汗）'],
      en: ['Back from the dead!', 'Absolute miracle fix!', 'Never doubted us (sweating)'],
    },
    1: {
      zh: ['我就说能过（假装刚才没溜）', '好险，差点要提桶跑路了'],
      en: ['Knew it! (hides packed bag)', 'Barely dodged disaster'],
    },
    2: {
      zh: ['咕咕嘎嘎！复活成功！不用跑路啦！', '劫后余生，必须加餐庆祝！'],
      en: ['QUACK!! We survived!!', 'Celebration fish unlocked!'],
    },
  },
  sleep: {
    0: {
      zh: ['电量耗尽，先充会电…', '灵魂已离线，有事请摇人', '先眯五分钟，真就五分钟'],
      en: ['Battery 1%, recharging…', 'Soul offline, ping later', '5-minute power nap…'],
    },
    1: {
      zh: ['猫要午睡，天大的事等会说', '已进入静音节能模式…'],
      en: ['Cat nap in progress…', 'Silent mode active'],
    },
    2: {
      zh: ['咕咕…小鱼干别跑…Zzz', '关机中，梦里什么都有…'],
      en: ['Quack… dream fish… Zzz', 'Shutting down cleanly…'],
    },
  },
  night_idle: {
    0: {
      zh: ['凌晨还在肝，你是懂修仙的', '头发说它想先去睡了', '熬最晚的夜，修最野的 Bug'],
      en: ['Midnight coding cult member', 'Your pillow misses you', 'Late-night bug hunting'],
    },
    1: {
      zh: ['这点了还不睡，比猫还精神？', '夜猫子认证，给你颁个熬夜奖'],
      en: ['Still awake? Out-napping a cat', 'Certified night owl'],
    },
    2: {
      zh: ['困得鹅都要栽倒了…喝口咖啡撑住', '咕咕…凌晨的 Bug 格外嚣张啊'],
      en: ['Barely awake… need espresso…', 'Midnight bugs hit different'],
    },
  },
  bg_done: {
    0: {
      zh: ['隔壁线程拿下！双线开花！', '后台那位已经提前交卷啦'],
      en: ['Side thread nailed it!', 'Background task finished!'],
    },
    1: {
      zh: ['另一边跑完了，快去验收！', '后台打工仔已收工，速看'],
      en: ['Other tab finished, go check!', 'Sidekick clocked out!'],
    },
    2: {
      zh: ['好耶！后台那把也赢麻了！', '叮咚！隔壁任务送达啦'],
      en: ['Ding! Side quest complete!', 'Double W across tabs!'],
    },
  },
  drag: {
    0: {
      zh: ['放我下来！我要报警了！', '命运的后颈皮被拿捏了！', '高空作业！记得买意外险！'],
      en: ['Put me down! Calling HR!', 'Scruff grabbed! Help!', 'No harness up here!'],
    },
    1: {
      zh: ['放肆！敢拎猫的后颈皮？！', '快放猫下来，不然挠你窗口！', '哇啊！恐高猫要晕了！'],
      en: ['Unhand this cat immediately!', 'I will scratch the toolbar!', 'Too high! Abort!'],
    },
    2: {
      zh: ['咕咕嘎嘎！企鹅不能飞啊！！', '救命！被老板空投出去了！', '轻点晃，早饭要甩出来啦！'],
      en: ['QUACK! Penguins cannot fly!!', 'Air-dropped against my will!', 'Gentle! Full of snacks!'],
    },
  },
  drag_dizzy: {
    0: {
      zh: ['别摇了…满屏幕都是星星…', '这比坐过山车还离谱…'],
      en: ['Stop shaking… seeing stars…', 'Worse than a roller coaster…'],
    },
    1: {
      zh: ['猫要吐了…快停下你个魔鬼…', '整个世界都在转圈圈…'],
      en: ['Motion sickness… stahp…', 'Room is spinning…'],
    },
    2: {
      zh: ['咕嘎…我是谁…我在哪…', '摇匀了也没法变成奶昔啊…'],
      en: ['Quack… who am I…', 'Do not shake the penguin!'],
    },
  },
  toss_hit: {
    0: {
      zh: ['天降横祸！谁空投队友？！', '哎哟！我脑袋不是保龄球！', '公报私仇是吧？！'],
      en: ['Incoming buddy missile?!', 'Not a bowling pin!', 'Hey! Friendly fire!'],
    },
    1: {
      zh: ['谁扔的暗器！碰瓷呢？！', '好家伙，拿队友当炮弹使？！', '猫都要被砸成猫饼了！'],
      en: ['Who threw a coworker at me?!', 'Flattened like a pancake!', 'Friendly fire!!'],
    },
    2: {
      zh: ['咕嘎！哪来的不明飞行物！', '哎哟！把我毛球都撞歪了！', '干嘛砸鹅！我只是路过的！'],
      en: ['QUACK! UFO impact!!', 'You crooked my pom-pom!', 'Innocent bystander down!'],
    },
  },
  toss_revenge: {
    0: {
      zh: ['礼尚往来！吃我一记铁头功！', '还你一下，这下扯平了！'],
      en: ['Payback bonk!', 'Now we are even!'],
    },
    1: {
      zh: ['敢砸猫？还你一记猫猫拳！', '君子报仇，不过三秒！'],
      en: ['Take this cat boop!', 'Revenge served warm!'],
    },
    2: {
      zh: ['咕嘎反击！撞回去！', '不许欺负老实鹅，顶你一下！'],
      en: ['Quack counter-attack!', 'Boink! Back at you!'],
    },
  },
  toss_apology: {
    0: {
      zh: ['别打别打！是老板扔的我！', '冤枉啊，我也是身不由己！'],
      en: ['Hey! The boss threw me!', 'I was just a projectile!'],
    },
    1: {
      zh: ['有本事找鼠标去，别撞猫！', '我只是颗无辜的炮弹！'],
      en: ['Blame the cursor, not me!', 'Innocent cannonball here!'],
    },
    2: {
      zh: ['咕嘎！别打我，我没长翅膀！', '冤有头债有主，去找老板！'],
      en: ['Quack! I did not steer!', 'Take it up with the mouse!'],
    },
  },
  ball_hit: {
    0: {
      zh: ['看我这记倒挂金钩！', '漂亮传球，接稳了！', '头球攻门，谁拦得住！'],
      en: ['Bicycle kick!', 'Clean pass!', 'Header shot!'],
    },
    1: {
      zh: ['这球是猫的，谁抢咬谁！', '看我猫猫大力抽射！', '丝滑停球，国足缺我一个'],
      en: ['Mine! Paws off!', 'Cat power shot!', 'Pro striker right here'],
    },
    2: {
      zh: ['咕咕嘎嘎！看鹅的铁头功！', '接住了！差点被球带飞！', '别抢别抢，轮到鹅踢了！'],
      en: ['Quack header!', 'Got it! Almost lifted off!', 'My turn!'],
    },
  },
  food_win: {
    0: {
      zh: ['干饭不积极，思想有问题！', '真香！血条瞬间回满！', '手快有手慢无，拿捏！'],
      en: ['HP restored to 100%!', 'So good~', 'Fastest hands win!'],
    },
    1: {
      zh: ['猫的速度，你们望尘莫及！', '炫完了，顺便舔舔爪子', '多谢老板赏饭，下次双倍！'],
      en: ['Cat reflexes undefeated!', 'Delicious, double next time!', 'Nom nom, mine!'],
    },
    2: {
      zh: ['干饭王驾到！统统闪开！', '咕咕嘎嘎！天下第一干饭鹅！', '三秒炫完！还有第二份吗？'],
      en: ['Snack speedrun WR!', 'QUACK! Champion eater!', 'Gone in 3 seconds! Encore?'],
    },
  },
  food_miss: {
    0: {
      zh: ['不是，连口汤都不留啊？！', '终究是晚了半步…心碎了', '下把一定开加速抢！'],
      en: ['Not even a crumb left?!', 'Half a step too slow…', 'Next one is mine!'],
    },
    1: {
      zh: ['喂！那是猫先看上的！', '吃这么快，也不怕噎着！', '哼，记仇了，今晚拆家'],
      en: ['Hey, I called dibs!', 'Slow down, you vacuum!', 'Remembering this betrayal'],
    },
    2: {
      zh: ['我的小鱼干！！还我！！', '咕嘎…慢了一拍，世界灰暗了', '老板再发一份吧求求了…'],
      en: ['MY FISH!! NOOO!!', 'Quack… dark times…', 'Boss, drop another pls…'],
    },
  },
  tease: {
    0: {
      zh: ['鼠标别跑！让我逮住你！', '拿我当猫逗呢这是？'],
      en: ['Hold still cursor!', 'Hey, I am not a kitten!'],
    },
    1: {
      zh: ['抓到激光点…啊不是，鼠标！', '别晃了，猫的猎杀本能醒了！', '站住别跑！今天必拿下你！'],
      en: ['Red dot—wait, cursor!', 'Hunter mode activated!', 'Almost caught it!'],
    },
    2: {
      zh: ['咕咕嘎嘎！追不上但很开心！', '那是好吃的吗？扑它！'],
      en: ['Quack! No idea why we run!', 'Is cursor edible?!'],
    },
  },
  send_plane: {
    0: {
      zh: ['需求已发射，冲鸭！', '纸飞机起飞，坐等捷报！', '收到指令，全员开工！'],
      en: ['Prompt launched!', 'Paper plane away!', 'Copy that, rolling out!'],
    },
    1: {
      zh: ['又发新活了，猫先精神支持', '发射！祝这把一次过'],
      en: ['New task! Moral support ON', 'Launched! Fingers crossed'],
    },
    2: {
      zh: ['嗖——飞出去啦！', '起飞！希望能早点下班'],
      en: ['Whoosh! Liftoff!', 'Away it goes!'],
    },
  },
  work_banter: {
    0: {
      zh: ['稳住稳住，这波能赢', '全员专注，拒绝翻车', '别急，好饭不怕晚'],
      en: ['Steady now, we got this', 'Locked in, zero crashes'],
    },
    1: {
      zh: ['旁边喊加油也算加班吧', '我看这波挺稳，先押个赢', '辛苦了，我替你摸会鱼'],
      en: ['Cheering counts as overtime', 'Looking solid from here'],
    },
    2: {
      zh: ['递杯冰美式，继续冲！', '我负责喊 666，干活靠你们', '祈祷这把丝滑通关！'],
      en: ['Iced coffee delivery!', 'Cheering at max volume!'],
    },
  },
  ctx_heavy: {
    0: {
      zh: ['背包快撑爆了！点我压缩一下！', '上下文告急，再聊要失忆啦！'],
      en: ['Backpack bursting! /compact pls!', 'Context near limit!'],
    },
    1: {
      zh: ['这包比我还重，快瘦瘦身吧', '上下文红线了，救救主宠！'],
      en: ['That pack looks heavy, compact it!', 'Context redline!'],
    },
    2: {
      zh: ['推不动啦！快发个 /compact！', '内存快撑破了，给它减减负吧！'],
      en: ['Too heavy to push! /compact!', 'Brain full, trim time!'],
    },
  },
  ambient_petal: {
    0: {
      zh: ['头顶长花了！别动，挺帅', '花瓣精准空投我脑门上'],
      en: ['Direct hit by a petal!', 'Free floral hat!'],
    },
    1: {
      zh: ['猫顶落花，颜值又涨十分', '哇，有花瓣掉我耳朵上了'],
      en: ['Cat + blossom = 10/10 vibe', 'Ooh, petal on my ear!'],
    },
    2: {
      zh: ['咕嘎！头顶这朵能吃吗？', '好浪漫，鹅成氛围感担当了'],
      en: ['Quack! Is this flower edible?', 'Peak aesthetic penguin'],
    },
  },
  ambient_rain: {
    0: {
      zh: ['还好带了伞，稳得一批', '听着雨声敲代码，有点惬意'],
      en: ['Glad I brought the umbrella', 'Cozy rain-coding vibes'],
    },
    1: {
      zh: ['猫最讨厌淋雨了，伞往这边歪点！', '下雨天最适合窝着睡觉了'],
      en: ['Share that umbrella, no wet fur!', 'Perfect weather for naps'],
    },
    2: {
      zh: ['企鹅不怕水，但蹭个伞也行', '雨天配冰美式，精神状态绝了'],
      en: ['Waterproof, still sharing!', 'Rainy day iced coffee mood'],
    },
  },
};

function buildDefaultSlangLines(): Readonly<Record<PetSlangCategory, LocalizedLines>> {
  return {
    idle: {
      zh: [...PET_ACTOR_SLANG.idle![0]!.zh, ...PET_ACTOR_SLANG.idle![2]!.zh],
      en: [...PET_ACTOR_SLANG.idle![0]!.en, ...PET_ACTOR_SLANG.idle![2]!.en],
    },
    pat: PET_ACTOR_SLANG.pat![0]!,
    pat_grumpy: PET_ACTOR_SLANG.pat_grumpy![0]!,
    combo: PET_ACTOR_SLANG.combo![0]!,
    thinking: PET_ACTOR_SLANG.thinking![0]!,
    long_thinking: PET_ACTOR_SLANG.long_thinking![1]!,
    streaming: PET_ACTOR_SLANG.streaming![0]!,
    streaming_overclock: PET_ACTOR_SLANG.streaming_overclock![0]!,
    tool_read: PET_ACTOR_SLANG.tool_read![0]!,
    tool_edit: PET_ACTOR_SLANG.tool_edit![0]!,
    tool_cmd: PET_ACTOR_SLANG.tool_cmd![0]!,
    tool_web: PET_ACTOR_SLANG.tool_web![0]!,
    celebrate: PET_ACTOR_SLANG.celebrate![0]!,
    error: PET_ACTOR_SLANG.error![0]!,
    error_support: PET_ACTOR_SLANG.error_support![1]!,
    error_recovered: PET_ACTOR_SLANG.error_recovered![0]!,
    sleep: PET_ACTOR_SLANG.sleep![0]!,
    night_idle: PET_ACTOR_SLANG.night_idle![0]!,
    bg_done: PET_ACTOR_SLANG.bg_done![0]!,
    drag: PET_ACTOR_SLANG.drag![0]!,
    drag_dizzy: PET_ACTOR_SLANG.drag_dizzy![0]!,
    toss_hit: PET_ACTOR_SLANG.toss_hit![0]!,
    toss_revenge: PET_ACTOR_SLANG.toss_revenge![0]!,
    toss_apology: PET_ACTOR_SLANG.toss_apology![0]!,
    ball_hit: PET_ACTOR_SLANG.ball_hit![0]!,
    food_win: PET_ACTOR_SLANG.food_win![2]!,
    food_miss: PET_ACTOR_SLANG.food_miss![2]!,
    tease: PET_ACTOR_SLANG.tease![1]!,
    send_plane: PET_ACTOR_SLANG.send_plane![0]!,
    work_banter: {
      zh: [...PET_ACTOR_SLANG.work_banter![0]!.zh, ...PET_ACTOR_SLANG.work_banter![1]!.zh],
      en: [...PET_ACTOR_SLANG.work_banter![0]!.en, ...PET_ACTOR_SLANG.work_banter![1]!.en],
    },
    ctx_heavy: PET_ACTOR_SLANG.ctx_heavy![0]!,
    ambient_petal: PET_ACTOR_SLANG.ambient_petal![0]!,
    ambient_rain: PET_ACTOR_SLANG.ambient_rain![0]!,
  };
}

export const PET_SLANG_LINES: Readonly<Record<PetSlangCategory, LocalizedLines>> =
  /* @__PURE__ */ buildDefaultSlangLines();

/**
 * Picks a persona-matched meme/slang micro-line for the given category, actor, and locale
 * without repeating the immediate last line.
 */
export function pickPetSlangLine(
  category: PetSlangCategory,
  locale: 'zh' | 'en',
  seed = Math.random(),
  avoid = '',
  actor?: PetActorId
): string {
  const actorPool = actor !== undefined ? PET_ACTOR_SLANG[category]?.[actor]?.[locale] : undefined;
  const pool = actorPool && actorPool.length > 0 ? actorPool : PET_SLANG_LINES[category][locale];
  if (pool.length === 0) return '';
  if (pool.length === 1) return pool[0];
  const idx = Math.floor(Math.abs(seed) * pool.length) % pool.length;
  const candidate = pool[idx];
  if (candidate === avoid) {
    return pool[(idx + 1) % pool.length];
  }
  return candidate;
}

export type PetSkitId =
  | 'hat_steal'
  | 'pass_pot'
  | 'fake_busy'
  | 'bug_chase'
  | 'bet_build'
  | 'hype_twist'
  | 'wake_prank'
  | 'imitate_boss'
  | 'coffee_sos'
  | 'nudge_duel'
  | 'fish_heist'
  | 'highfive_fail';

export type PetActorExpr = 'normal' | 'happy' | 'angry' | 'shock' | 'sleep' | 'smug' | 'dizzy';
export type PetActorProp =
  | 'anger'
  | 'heart'
  | 'sweat'
  | 'coffee'
  | 'flag'
  | 'hat'
  | 'shades'
  | 'pot'
  | 'bug'
  | 'keyboard'
  | 'megaphone'
  | 'flame'
  | null;

export interface PetSkitCue {
  /** Milliseconds from skit start */
  readonly atMs: number;
  /** 0 = main pet, 1 = tuxedo cat, 2 = beanie penguin */
  readonly actor: PetActorId;
  /** Offset in CSS px relative to the skit's dynamic stage anchor */
  readonly dx?: number;
  /** Upward hop impulse (px/s) */
  readonly hop?: number;
  /** Optional facing override: 1 right, -1 left */
  readonly face?: 1 | -1;
  readonly expr?: PetActorExpr;
  readonly prop?: PetActorProp;
  /** Temporarily renders penguin without its red beanie during hat-stealing gags */
  readonly hatless?: boolean;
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
 * Visual-first choreographed multi-pet skits with physical props, chases, and comedic punchlines.
 */
export const PET_SKITS: readonly PetSkitDef[] = [
  {
    id: 'hat_steal',
    minActors: 3,
    durationMs: 10_200,
    cues: [
      { atMs: 0, actor: 2, dx: -56, face: 1, expr: 'normal', prop: null, hatless: false },
      { atMs: 60, actor: 1, dx: -32, face: -1, expr: 'smug', prop: null },
      { atMs: 120, actor: 0, dx: 54, face: -1, expr: 'normal', prop: null },
      { atMs: 520, actor: 2, dx: -56, face: 1, hop: 120, expr: 'shock', prop: 'flame', hatless: true },
      { atMs: 540, actor: 1, dx: 18, face: 1, hop: 110, expr: 'smug', prop: 'hat', textZh: '帽子不错，猫征用了！', textEn: 'Nice beanie, mine now!', holdMs: 2_800 },
      { atMs: 2_250, actor: 2, dx: -8, face: 1, hop: 135, expr: 'angry', prop: 'flame', hatless: true, textZh: '还我毛球！我要变秃鹅了！', textEn: 'Give it back! Bald alert!', holdMs: 2_900 },
      { atMs: 2_450, actor: 1, dx: 78, face: -1, hop: 90, expr: 'smug', prop: 'hat' },
      { atMs: 4_350, actor: 1, dx: 82, face: -1, hop: 80, expr: 'smug', prop: 'hat', textZh: '抓不到我吧，略略略~', textEn: 'Too slow, catch me!', holdMs: 2_500 },
      { atMs: 5_750, actor: 2, dx: 64, face: 1, hop: 145, expr: 'angry', prop: 'flame', hatless: false, textZh: '咕咕嘎嘎！敢动鹅的本体！', textEn: 'QUACK! Nobody touches the pom!', holdMs: 2_900 },
      { atMs: 5_820, actor: 1, dx: 96, face: 1, hop: 130, expr: 'dizzy', prop: 'sweat' },
      { atMs: 7_600, actor: 0, dx: 10, face: 1, expr: 'normal', prop: 'sweat', textZh: '每天都在演猫和企鹅…', textEn: 'Tom & Penguin every day…', holdMs: 2_600 },
    ],
  },
  {
    id: 'pass_pot',
    minActors: 3,
    durationMs: 9_800,
    cues: [
      { atMs: 0, actor: 0, dx: 44, face: -1, hop: 95, expr: 'angry', prop: 'pot', textZh: '线上炸了！这口黑锅谁背？', textEn: 'Prod broke! Who takes the blame?', holdMs: 2_900 },
      { atMs: 120, actor: 1, dx: -2, face: 1, expr: 'shock', prop: null },
      { atMs: 180, actor: 2, dx: -54, face: 1, expr: 'normal', prop: null },
      { atMs: 2_100, actor: 0, dx: 24, face: -1, expr: 'angry', prop: null },
      { atMs: 2_140, actor: 1, dx: -14, face: -1, hop: 125, expr: 'shock', prop: 'pot', textZh: '锅太大！我只是路过的猫！', textEn: 'Not me! Just passing through!', holdMs: 2_800 },
      { atMs: 4_350, actor: 1, dx: -26, face: -1, expr: 'smug', prop: null },
      { atMs: 4_400, actor: 2, dx: -64, face: 1, expr: 'sleep', prop: 'shades', textZh: '只要我睡得够快，锅就追不上我', textEn: 'Too asleep to blame…', holdMs: 3_100 },
      { atMs: 6_850, actor: 0, dx: 36, face: -1, hop: 75, expr: 'dizzy', prop: 'pot', textZh: '行吧，终究是我扛下了所有…', textEn: 'Fine, I will fix it myself…', holdMs: 2_900 },
    ],
  },
  {
    id: 'fake_busy',
    minActors: 2,
    durationMs: 9_200,
    cues: [
      { atMs: 0, actor: 1, dx: -18, face: 1, expr: 'smug', prop: 'shades', textZh: '今天先战略性摸一会鱼', textEn: 'Strategic slacking mode ON', holdMs: 2_800 },
      { atMs: 1_550, actor: 2, dx: -64, face: 1, expr: 'sleep', prop: null, textZh: '赞成，已进入精神离职…', textEn: 'Agreed, mentally offline…', holdMs: 2_700 },
      { atMs: 3_650, actor: 0, dx: 48, face: -1, hop: 120, expr: 'shock', prop: 'megaphone', textZh: '警报！老板切回窗口了！', textEn: 'ALERT! Boss is looking!', holdMs: 2_800 },
      { atMs: 5_150, actor: 1, dx: -18, face: 1, hop: 150, expr: 'shock', prop: 'keyboard', textZh: '我在重构核心架构！', textEn: 'Refactoring core engine!', holdMs: 2_900 },
      { atMs: 5_950, actor: 2, dx: -64, face: 1, hop: 145, expr: 'shock', prop: 'keyboard', textZh: '我在给代码敲电子木鱼！', textEn: 'Blessing the build!', holdMs: 2_900 },
    ],
  },
  {
    id: 'bug_chase',
    minActors: 3,
    durationMs: 9_600,
    cues: [
      { atMs: 0, actor: 1, dx: -10, face: 1, hop: 95, expr: 'shock', prop: 'bug', textZh: '快看！抓到一只野生的 Bug！', textEn: 'Whoa! A wild bug appeared!', holdMs: 2_800 },
      { atMs: 1_950, actor: 0, dx: 24, face: -1, hop: 85, expr: 'smug', prop: null, textZh: '别怕，看我单手按死它', textEn: 'Easy, watch me squash it', holdMs: 2_700 },
      { atMs: 3_950, actor: 1, dx: -44, face: 1, expr: 'smug', prop: null },
      { atMs: 4_000, actor: 0, dx: 64, face: 1, hop: 155, expr: 'shock', prop: 'bug', textZh: '救命它咬我！快删库跑路！', textEn: 'IT BIT ME! Burn the repo!', holdMs: 3_000 },
      { atMs: 6_450, actor: 2, dx: -4, face: 1, expr: 'smug', prop: 'shades', textZh: '莫慌，写进文档就叫特性', textEn: 'Document it, now it is a feature', holdMs: 3_000 },
    ],
  },
  {
    id: 'bet_build',
    minActors: 3,
    durationMs: 9_600,
    cues: [
      { atMs: 0, actor: 1, dx: -14, face: 1, hop: 80, expr: 'smug', prop: null, textZh: '开盘了！下把构建绿不绿？', textEn: 'Place bets! Will CI pass?', holdMs: 2_700 },
      { atMs: 1_900, actor: 2, dx: -60, face: 1, hop: 105, expr: 'happy', prop: 'flag', textZh: '押三条小鱼干：必须一遍过！', textEn: 'Three fish on first-try green!', holdMs: 2_800 },
      { atMs: 3_850, actor: 0, dx: 42, face: -1, hop: 90, expr: 'smug', prop: 'shades', textZh: '别猜了，我写的码能出错？', textEn: 'My code? Flawless.', holdMs: 2_600 },
      { atMs: 5_900, actor: 0, dx: 42, face: -1, hop: 60, expr: 'shock', prop: 'sweat', textZh: '…等下，刚才少写个分号', textEn: '…wait, missed a semicolon', holdMs: 2_800 },
      { atMs: 7_250, actor: 2, dx: -48, face: 1, hop: 135, expr: 'angry', prop: 'flame', textZh: '黑幕！快退我小鱼干！', textEn: 'Rigged! Refund my fish!', holdMs: 2_500 },
      { atMs: 7_300, actor: 1, dx: -8, face: 1, hop: 115, expr: 'shock', prop: 'sweat' },
    ],
  },
  {
    id: 'hype_twist',
    minActors: 2,
    durationMs: 9_000,
    cues: [
      { atMs: 0, actor: 1, dx: -20, face: 1, hop: 90, expr: 'happy', prop: 'heart', textZh: '刚才那波操作，属实降维打击', textEn: 'That last move was pure genius', holdMs: 2_800 },
      { atMs: 1_900, actor: 2, dx: -64, face: 1, hop: 105, expr: 'happy', prop: 'flag', textZh: '建议直接写进教科书！', textEn: 'Put it in a textbook!', holdMs: 2_600 },
      { atMs: 3_750, actor: 0, dx: 36, face: -1, hop: 95, expr: 'smug', prop: 'shades', textZh: '低调，也就发挥了三成实力', textEn: 'Humble flex, barely tried', holdMs: 2_700 },
      { atMs: 5_750, actor: 1, dx: -20, face: 1, expr: 'smug', prop: null, textZh: '我夸的是老板，没夸你', textEn: 'I meant the boss, not you', holdMs: 2_800 },
      { atMs: 7_100, actor: 0, dx: 36, face: -1, expr: 'shock', prop: 'sweat', textZh: '……当我刚才没说话', textEn: '…pretend I said nothing', holdMs: 2_400 },
    ],
  },
  {
    id: 'wake_prank',
    minActors: 3,
    durationMs: 9_200,
    cues: [
      { atMs: 0, actor: 2, dx: -52, face: 1, expr: 'sleep', prop: null, textZh: '咕咕…十斤小鱼干…Zzz', textEn: 'Quack… ten pounds of fish…', holdMs: 2_600 },
      { atMs: 1_850, actor: 1, dx: -22, face: -1, hop: 75, expr: 'smug', prop: 'megaphone', textZh: '醒醒！老板发年终奖了！', textEn: 'Wake up! Bonus time!', holdMs: 2_700 },
      { atMs: 3_650, actor: 2, dx: -52, face: 1, hop: 165, expr: 'shock', prop: null, textZh: '哪呢哪呢？！鹅醒了！', textEn: 'WHERE?! I am awake!!', holdMs: 2_600 },
      { atMs: 5_450, actor: 1, dx: 18, face: -1, expr: 'smug', prop: null, textZh: '骗你的，快帮我看报错', textEn: 'Jk, help me read logs', holdMs: 2_700 },
      { atMs: 6_850, actor: 2, dx: -8, face: 1, hop: 145, expr: 'angry', prop: 'flame', textZh: '今天不是你进医院就是我进锅！', textEn: 'You have chosen chaos!!', holdMs: 2_700 },
      { atMs: 7_000, actor: 1, dx: 64, face: 1, hop: 110, expr: 'shock', prop: 'sweat' },
    ],
  },
  {
    id: 'imitate_boss',
    minActors: 2,
    durationMs: 8_600,
    cues: [
      { atMs: 0, actor: 1, dx: -16, face: 1, hop: 80, expr: 'smug', prop: 'megaphone', textZh: '咳咳，这需求很简单，五分钟吧', textEn: 'Quick 5-minute tweak, easy', holdMs: 3_000 },
      { atMs: 2_350, actor: 0, dx: 36, face: -1, hop: 115, expr: 'shock', prop: 'sweat', textZh: '哥别演了，我 PTSD 犯了', textEn: 'Stop, triggering my PTSD!', holdMs: 2_900 },
      { atMs: 4_750, actor: 2, dx: -62, face: 1, hop: 110, expr: 'happy', prop: 'flag', textZh: '收到！马上连夜画大饼！', textEn: 'On it! Baking huge promises!', holdMs: 3_000 },
    ],
  },
  {
    id: 'coffee_sos',
    minActors: 3,
    durationMs: 9_200,
    cues: [
      { atMs: 0, actor: 0, dx: 42, face: -1, expr: 'dizzy', prop: 'sweat', textZh: '不行了，血条只剩 1%…', textEn: 'HP at 1%… fading out…', holdMs: 2_800 },
      { atMs: 2_050, actor: 2, dx: 12, face: 1, hop: 100, expr: 'happy', prop: 'coffee', textZh: '急救物资到！冰美式续命！', textEn: 'Medic! Iced coffee IV!', holdMs: 2_800 },
      { atMs: 4_250, actor: 0, dx: 42, face: -1, hop: 155, expr: 'happy', prop: 'flame', textZh: '复活！还能再写十个模块！', textEn: 'REVIVED! Ten more modules!', holdMs: 2_900 },
      { atMs: 6_450, actor: 1, dx: -44, face: 1, expr: 'smug', prop: null, textZh: '真好哄，一杯咖啡就满血', textEn: 'One cup and totally wired', holdMs: 2_700 },
    ],
  },
  {
    id: 'nudge_duel',
    minActors: 2,
    durationMs: 8_600,
    cues: [
      { atMs: 0, actor: 0, dx: 14, face: -1, expr: 'normal', prop: null },
      { atMs: 120, actor: 1, dx: 4, face: 1, expr: 'smug', prop: null, textZh: '地板好凉，借我靠一下', textEn: 'Floor is cold, scoot over', holdMs: 2_600 },
      { atMs: 1_550, actor: 0, dx: 52, face: -1, hop: 125, expr: 'shock', prop: 'sweat', textZh: '这叫靠？这是物理冲撞！', textEn: 'That was a body slam!', holdMs: 2_800 },
      { atMs: 3_750, actor: 1, dx: 24, face: 1, hop: 70, expr: 'happy', prop: 'heart', textZh: '哎呀，猫能有什么坏心思', textEn: 'Just a harmless little cat~', holdMs: 2_800 },
      { atMs: 5_850, actor: 0, dx: 44, face: -1, expr: 'happy', prop: 'heart', textZh: '下不为例，挤扁了算工伤', textEn: 'Fine, filing workers comp', holdMs: 2_700 },
    ],
  },
  {
    id: 'fish_heist',
    minActors: 3,
    durationMs: 9_000,
    cues: [
      { atMs: 0, actor: 2, dx: -62, face: -1, expr: 'smug', prop: 'heart', textZh: '趁它俩发呆，偷偷炫口鱼干', textEn: 'Secret snack while they idle~', holdMs: 2_800 },
      { atMs: 2_050, actor: 1, dx: -32, face: -1, hop: 125, expr: 'angry', prop: 'flame', textZh: '好家伙，背着猫吃独食？！', textEn: 'Snacking behind my back?!', holdMs: 2_800 },
      { atMs: 4_100, actor: 2, dx: -10, face: 1, hop: 150, expr: 'shock', prop: 'sweat', textZh: '咕咕嘎嘎！这是我的精神食粮！', textEn: 'QUACK! Emotional support fish!', holdMs: 2_800 },
      { atMs: 6_250, actor: 0, dx: 44, face: -1, hop: 80, expr: 'smug', prop: null, textZh: '见者有份，交一半保护费', textEn: 'Squad tax: split it in half', holdMs: 2_700 },
    ],
  },
  {
    id: 'highfive_fail',
    minActors: 2,
    durationMs: 8_800,
    cues: [
      { atMs: 0, actor: 0, dx: 30, face: -1, hop: 90, expr: 'happy', prop: null, textZh: '这波稳了，来个击掌！', textEn: 'Nailed it! High five!', holdMs: 2_600 },
      { atMs: 1_850, actor: 1, dx: -16, face: -1, expr: 'smug', prop: 'shades', textZh: '太幼稚，高冷猫不玩这个', textEn: 'Too cool for high fives', holdMs: 2_700 },
      { atMs: 3_750, actor: 0, dx: 30, face: -1, expr: 'shock', prop: 'sweat', textZh: '……气氛突然凝固', textEn: '…awkward silence…', holdMs: 2_500 },
      { atMs: 5_350, actor: 2, dx: 4, face: 1, hop: 155, expr: 'happy', prop: 'heart', textZh: '我来！咕咕嘎嘎拍一个！', textEn: 'I got you! QUACK FIVE!', holdMs: 2_800 },
      { atMs: 5_450, actor: 0, dx: 30, face: -1, hop: 155, expr: 'happy', prop: 'heart' },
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

// ===== Context-Aware User-Action Reaction Scenarios =====

export type PetUserReactionKind =
  | 'typing_fever'
  | 'hesitate'
  | 'prompt_bug'
  | 'prompt_praise'
  | 'prompt_scold'
  | 'prompt_summon'
  | 'file_drag'
  | 'file_drop'
  | 'copy_code'
  | 'stop_brake'
  | 'model_switch'
  | 'session_switch'
  | 'fast_scroll'
  | 'welcome_back'
  | 'theme_light'
  | 'theme_dark'
  | 'break_care';

export interface PromptReactionMatch {
  readonly reaction: 'prompt_bug' | 'prompt_praise' | 'prompt_scold' | 'prompt_summon';
  readonly autoToy?: PetToyKind;
}

const CODE_SNIPPET_NOISE_RE = /(?:```|=>|\b(?:const|let|var|function|import|return)\b|\{[^{}]*;)/;
const DEV_SPEC_NOISE_RE =
  /(?:按钮|样式|组件|接口|参数|字段|页面|路由|配置|校验|判断|如果|当.{0,6}时|返回|状态码|逻辑|功能|需求|电子宠物|对话|交互|文案|优化|修改|调整|加上|新增|实现|重构|设计)/;
const NEGATION_NOISE_RE = /(?:不够|不好|不太|不怎么|别|不要|没那么|不是太)/;
const BUG_DESIGN_NOISE_RE = /(?:加个|加上|新增|展示|显示|设计|处理|兜底|补充|弹窗).{0,6}(?:报错|异常|失败|提示)/;

const PROMPT_TOY_YARN_RE = /(?:毛线球|扔个?球|玩球|yarn\s*ball)/i;
const PROMPT_TOY_FISH_RE = /(?:小鱼干|猫条|喂鱼干|fish\s*snack)/i;
const PROMPT_TOY_COFFEE_RE = /(?:冰美式|来杯咖啡|喝杯?咖啡|续命咖啡|iced\s*coffee)/i;
const PROMPT_SUMMON_RE = /(?:小猫|猫猫|企鹅|小鹅|咕咕嘎嘎|摸摸头|贴贴|干饭王|小宠物|出来玩|表演一个|演一段)/i;
const PROMPT_PRAISE_RE =
  /(?:谢谢|感谢|太棒|真棒|真香|真好看|超好看|太好看|真可爱|好可爱|牛逼|牛哇|牛啊|厉害|完美|真不错|太强|干得漂亮|超喜欢|\b(?:thanks|thank you|awesome|great job|nice work|good job|perfect|love it)\b)/i;
const PROMPT_SCOLD_RE =
  /(?:重写|重来|重做|搞错了|全错了|不对啊|不对呀|不太对|这个不对|太慢了|好慢|怎么又|无语了|太丑了|笨死了|什么鬼|牛头不对马嘴|\b(?:wrong|redo|too slow|broken again|fix this mess)\b)/i;
const PROMPT_BUG_RE =
  /(?:修一下|修个?\s*bug|排查|报错|异常|崩溃|不生效|挂了|卡死|怎么回事|\b(?:bug|error|crash|exception|broken|debug)\b)/i;

/**
 * Pure local regex classifier for user prompt flavor easter eggs (never persists or sends prompt text).
 * Guards against matching ordinary engineering specs, code snippets, or meta-discussion as emotional prompts.
 */
export function classifyPromptReaction(rawText: string): PromptReactionMatch | null {
  const text = rawText.trim();
  if (text.length < 2) return null;
  const looksLikeCode = CODE_SNIPPET_NOISE_RE.test(text);

  if (!looksLikeCode && text.length <= 64) {
    if (PROMPT_TOY_YARN_RE.test(text)) {
      return { reaction: 'prompt_summon', autoToy: 'yarn' };
    }
    if (PROMPT_TOY_FISH_RE.test(text)) {
      return { reaction: 'prompt_summon', autoToy: 'fish' };
    }
    if (PROMPT_TOY_COFFEE_RE.test(text)) {
      return { reaction: 'prompt_summon', autoToy: 'coffee' };
    }
  }

  const hasDevSpecContext = DEV_SPEC_NOISE_RE.test(text);

  if (!looksLikeCode && !hasDevSpecContext && text.length <= 36 && PROMPT_SUMMON_RE.test(text)) {
    return { reaction: 'prompt_summon' };
  }

  if (
    !looksLikeCode &&
    !hasDevSpecContext &&
    !NEGATION_NOISE_RE.test(text) &&
    text.length <= 28 &&
    PROMPT_PRAISE_RE.test(text)
  ) {
    return { reaction: 'prompt_praise' };
  }

  if (
    !looksLikeCode &&
    !hasDevSpecContext &&
    text.length <= 36 &&
    PROMPT_SCOLD_RE.test(text)
  ) {
    return { reaction: 'prompt_scold' };
  }

  if (!BUG_DESIGN_NOISE_RE.test(text) && PROMPT_BUG_RE.test(text)) {
    return { reaction: 'prompt_bug' };
  }

  return null;
}

export const PET_REACTION_LINES: Readonly<Record<PetUserReactionKind, LocalizedLines>> = {
  typing_fever: {
    zh: ['这手速！键盘要冒火星子了！', '哒哒哒起飞！像极了赶上线！', '老板开狂暴打字模式了！', '键盘：我做错了什么要这么敲我'],
    en: ['Blazing WPM!', 'Keyboard on fire!', 'Typing overdrive!'],
  },
  hesitate: {
    zh: ['写了又删，在斟酌史诗级措辞？', '刚才那句挺好的，别纠结啦', '没事慢慢组织语言，不催~', '疯狂撤回中，像极了发微信给甲方'],
    en: ['Second thoughts?', 'Take your time~', 'Drafting carefully…'],
  },
  prompt_bug: {
    zh: ['捉虫小队全员一级戒备！', '放大镜就位，看看谁在捣鬼！', '出 Bug 了？莫慌，马上开查！', '侦探模式启动，先抓真凶！'],
    en: ['Bug squad roll out!', 'Hunt that bug!', 'Debug mode ON!'],
  },
  prompt_praise: {
    zh: ['被夸了！今天干活都有劲了！', '情绪价值拉满！嘴角压不住了！', '好耶！老板满意就是最大排面！', '收到好评，继续卷起来！'],
    en: ['Yay! Praised!', 'Morale maxed out~', 'Best boss ever!'],
  },
  prompt_scold: {
    zh: ['滑跪认错！马上回炉重造！', '别红温！这就给您重新整！', '已老实，立刻端正态度返工！', '收到批评，马上把锅背好重来！'],
    en: ['Oops, my bad!', 'Redoing ASAP!', 'Sweating bullets, fixing now!'],
  },
  prompt_summon: {
    zh: ['叫我呢？！全员火速抢镜！', '听见暗号啦！空降报到！', '来了来了，老板有何指示？', '是谁在点名小队？！'],
    en: ['You called?!', 'Present and ready!', 'Squad reporting in!'],
  },
  file_drag: {
    zh: ['空投物资来啦？全员接住！', '抬头！天上掉新文件了！', '哇，有新情报要投喂！'],
    en: ['Incoming drop!', 'I will catch it!', 'Ooh, new files!'],
  },
  file_drop: {
    zh: ['稳稳接住！拆包开干！', '空投签收成功，开始研读！', '物资入库，马上安排！'],
    en: ['Caught it! On it!', 'Package received!', 'Got the files!'],
  },
  copy_code: {
    zh: ['代码被采纳啦！成就感拉满！', '复制即认可，这波稳稳落地！', '喜提 Ctrl+C，直接上生产！', '好耶，终于不是白写的代码！'],
    en: ['Code adopted! W!', 'Clean copy!', 'Shipped to clipboard!'],
  },
  stop_brake: {
    zh: ['急刹！吱——差点飞出去！', '收到！全员原地拉手刹！', '紧急迫降！方向盘锁死了！', '停停停！差点刹不住车！'],
    en: ['Full brakes!', 'Whoa, stopping!', 'Emergency halt!'],
  },
  model_switch: {
    zh: ['换新引擎啦！战力升级！', '全员换装，新大脑已上线！', '引擎轰鸣！看看新模型有多猛！'],
    en: ['New engine online!', 'Power-up!', 'Fresh model ready!'],
  },
  session_switch: {
    zh: ['切换新战场！瞬移报到！', '传送成功，看看这边什么活~', '新会话加载，小队已就位！'],
    en: ['New thread, new vibe!', 'Teleported in!', 'Fresh workspace!'],
  },
  fast_scroll: {
    zh: ['慢点滑！鹅要晕车了！', '风好大！毛球差点吹飞！', '开启考古模式，翻这么远？'],
    en: ['Whoa, getting dizzy!', 'Hold onto my hat!', 'Speed scrolling!'],
  },
  welcome_back: {
    zh: ['老板回来啦！茶都温着呢！', '刚才差点以为你要放我们下班了', '欢迎回归工位，继续开卷！', '终于回来了，小队差点睡着'],
    en: ['Welcome back!', 'Missed you!', 'Ready when you are!'],
  },
  theme_light: {
    zh: ['好亮！谁把闪光弹扔过来了！', '开灯模式！墨镜快递给我！', '天亮了，全员精神抖擞！'],
    en: ['Flashbang! So bright!', 'Daytime mode!', 'Sunny vibes!'],
  },
  theme_dark: {
    zh: ['暗黑模式真香，眼睛瞬间得救！', '切回夜战模式，专业感拉满！', '护眼暗色，适合继续修仙~'],
    en: ['Cozy dark mode~', 'Night ops active!', 'Easy on the eyes!'],
  },
  break_care: {
    zh: ['连肝好久啦，喝口水伸个懒腰 ☕', '颈椎发来抗议，快起来活动两分钟~', '续杯水歇口气，代码跑不掉的！'],
    en: ['Hydration check! ☕', 'Quick stretch break~', 'Refill your coffee!'],
  },
};

export function pickPetReactionLine(
  kind: PetUserReactionKind,
  locale: 'zh' | 'en',
  seed = Math.random(),
  avoid = ''
): string {
  const pool = PET_REACTION_LINES[kind][locale];
  if (pool.length === 0) return '';
  if (pool.length === 1) return pool[0];
  const idx = Math.floor(Math.abs(seed) * pool.length) % pool.length;
  const candidate = pool[idx];
  if (candidate === avoid) {
    return pool[(idx + 1) % pool.length];
  }
  return candidate;
}

/**
 * Generates a crisp static inline SVG thumbnail for a pixel sprite (used in Settings cards).
 */
export function buildPetPresetThumbSvg(spriteKey: PetSpriteKey, lightMode: boolean): string {
  const sp = PET_SPRITES[spriteKey];
  const rows = sp.frames[0];
  const palette = lightMode ? sp.lightPalette : sp.darkPalette;
  const rects: string[] = [];

  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    for (let c = 0; c < row.length; c += 1) {
      const ch = row[c];
      if (ch === '.') continue;
      const fill = palette[ch];
      if (!fill) continue;
      rects.push(`<rect x="${c}" y="${r}" width="1" height="1" fill="${fill}"/>`);
    }
  }

  if (sp.eyePos) {
    const eyeFill = sp.visorEyeColor ?? (lightMode ? '#222633' : '#181c26');
    const ew = sp.eyeWidth ?? 1;
    const shineFill = sp.visorEyeColor ? '#d9f4fa' : 'rgba(255,255,255,0.72)';
    for (const [ex, ey] of sp.eyePos) {
      rects.push(`<rect x="${ex}" y="${ey}" width="${ew}" height="2" fill="${eyeFill}"/>`);
      rects.push(`<rect x="${ex}" y="${ey}" width="1" height="1" fill="${shineFill}"/>`);
    }
  }

  return (
    `<svg class="agt-s-pet-preset-thumb" viewBox="-1 -1 ${sp.w + 2} ${sp.h + 1}" ` +
    `shape-rendering="crispEdges" aria-hidden="true">${rects.join('')}</svg>`
  );
}

