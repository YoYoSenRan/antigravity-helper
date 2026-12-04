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
  | 'bg_done'
  | 'drag'
  | 'toss_hit'
  | 'ball_hit'
  | 'food_win'
  | 'food_miss'
  | 'tease'
  | 'send_plane'
  | 'work_banter';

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
  drag: {
    zh: ['放我下来！', '别拎我后颈皮！', '我要起飞了？', '救命啊咕咕嘎嘎！'],
    en: ['Put me down!', 'Whoa too high!', 'Not the scruff!', 'Halp!'],
  },
  toss_hit: {
    zh: ['别砸我！', '空投队友？！', '哎哟撞头了！', '谁飞过来了！'],
    en: ['Watch out!', 'Incoming buddy!', 'Ouch, bonk!', 'Hey, personal space!'],
  },
  ball_hit: {
    zh: ['我接住了！', '漂亮传球！', '看我头球！', '别抢我的球！'],
    en: ['Got it!', 'Nice pass!', 'Header shot!', 'Mine!'],
  },
  food_win: {
    zh: ['干饭王拿下！', '真香！续命成功', '炫完了，优雅！', '尊嘟好吃！'],
    en: ['Nom nom! Mine!', 'So good~', 'Refueled!', 'Speedrun snack!'],
  },
  food_miss: {
    zh: ['留一口啊！', '我的小鱼干…', '手慢了汗流浃背', '下次必抢到'],
    en: ['Save me a bite!', 'My snack…', 'Too slow!', 'Next time!'],
  },
  tease: {
    zh: ['抓到你了！', '别跑鼠标！', '看我扑它！', '咕咕嘎嘎追上了'],
    en: ['Almost got it!', 'Hold still cursor!', 'Pounce mode!'],
  },
  send_plane: {
    zh: ['发射！', '起飞咯！', '收到，马上干活！'],
    en: ['Sent!', 'Liftoff!', 'On it!'],
  },
  work_banter: {
    zh: ['别写 Bug 啊', '这波稳得一批', '大佬我超威！', '递杯咖啡加油', '祈祷一遍过', '优雅，太优雅了'],
    en: ['No bugs pls', 'Looking solid', 'Boss is cooking!', 'Coffee break soon?', 'First-try green!'],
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

export type PetSkitId =
  | 'quarrel'
  | 'hype'
  | 'nudge'
  | 'slacking'
  | 'bet'
  | 'coffee'
  | 'blame'
  | 'hat_steal'
  | 'highfive'
  | 'imitate';

export type PetActorExpr = 'normal' | 'happy' | 'angry' | 'shock' | 'sleep';
export type PetActorProp = 'anger' | 'heart' | 'sweat' | 'coffee' | 'flag' | null;

export interface PetSkitCue {
  /** Milliseconds from skit start */
  readonly atMs: number;
  /** 0 = main pet, 1 = tuxedo cat, 2 = beanie penguin */
  readonly actor: 0 | 1 | 2;
  /** Offset in CSS px relative to the skit's dynamic stage anchor (allows real nose-to-nose contact) */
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
 * Choreographed close-contact multi-pet skits using dynamic stage-center offsets.
 */
export const PET_SKITS: readonly PetSkitDef[] = [
  {
    id: 'quarrel',
    minActors: 2,
    durationMs: 7_400,
    cues: [
      { atMs: 0, actor: 1, dx: -14, face: 1, hop: 90, expr: 'angry', prop: 'anger', textZh: '咕咕嘎嘎！', textEn: 'Quack quack!', holdMs: 2_300 },
      { atMs: 140, actor: 0, dx: 14, face: -1, expr: 'shock', prop: null },
      { atMs: 1_550, actor: 0, dx: 10, face: -1, hop: 115, expr: 'angry', prop: 'anger', textZh: '你才咕咕嘎嘎！', textEn: 'No U quack!', holdMs: 2_400 },
      { atMs: 1_620, actor: 1, dx: -18, face: 1, hop: 60, expr: 'angry', prop: 'anger' },
      { atMs: 3_150, actor: 2, dx: 0, face: 1, hop: 85, expr: 'normal', prop: 'sweat', textZh: '别吵了写代码呢', textEn: 'Chill, coding here', holdMs: 2_400 },
      { atMs: 4_450, actor: 1, dx: -30, face: -1, expr: 'angry', prop: null, textZh: '哼，已老实', textEn: 'Hmph, fine', holdMs: 2_000 },
      { atMs: 4_500, actor: 0, dx: 28, face: 1, expr: 'angry', prop: null },
      { atMs: 5_800, actor: 1, dx: -13, face: 1, hop: 75, expr: 'happy', prop: 'heart', textZh: '还是贴贴吧', textEn: 'Still buds~', holdMs: 2_100 },
      { atMs: 5_880, actor: 0, dx: 13, face: -1, hop: 75, expr: 'happy', prop: 'heart' },
    ],
  },
  {
    id: 'hype',
    minActors: 2,
    durationMs: 6_400,
    cues: [
      { atMs: 0, actor: 1, dx: -14, face: 1, hop: 85, expr: 'happy', prop: 'heart', textZh: '大佬我超威！', textEn: 'Boss is too OP!', holdMs: 2_350 },
      { atMs: 1_750, actor: 0, dx: 14, face: -1, hop: 105, expr: 'happy', prop: null, textZh: '基操勿六', textEn: 'Just another day', holdMs: 2_350 },
      { atMs: 3_450, actor: 2, dx: -44, face: 1, hop: 95, expr: 'happy', prop: 'flag', textZh: '包的，太优雅了', textEn: 'Pure elegance!', holdMs: 2_500 },
      { atMs: 4_550, actor: 1, dx: -16, face: 1, hop: 110, expr: 'happy', prop: 'heart' },
      { atMs: 4_600, actor: 0, dx: 16, face: -1, hop: 110, expr: 'happy', prop: 'heart' },
    ],
  },
  {
    id: 'nudge',
    minActors: 2,
    durationMs: 6_200,
    cues: [
      { atMs: 0, actor: 0, dx: 10, face: -1, expr: 'normal', prop: null },
      { atMs: 80, actor: 1, dx: -2, face: 1, expr: 'happy', prop: null },
      { atMs: 600, actor: 0, dx: 30, face: -1, hop: 105, expr: 'shock', prop: 'sweat', textZh: '挤啥呢？！', textEn: 'Hey, personal space!', holdMs: 2_250 },
      { atMs: 2_200, actor: 1, dx: 12, face: 1, hop: 65, expr: 'happy', prop: 'heart', textZh: '主打一个贴贴', textEn: 'Just vibing close', holdMs: 2_350 },
      { atMs: 3_950, actor: 0, dx: 28, face: -1, expr: 'happy', prop: 'heart', textZh: '拿你没办法', textEn: 'Alright fine', holdMs: 2_200 },
    ],
  },
  {
    id: 'slacking',
    minActors: 2,
    durationMs: 6_900,
    cues: [
      { atMs: 0, actor: 2, dx: -38, expr: 'sleep', prop: null, textZh: '先摸一会…', textEn: 'Quick nap…', holdMs: 2_350 },
      { atMs: 1_100, actor: 1, dx: -10, expr: 'sleep', prop: null, textZh: '咕咕…嘎…', textEn: 'Quack… zzz…', holdMs: 2_250 },
      { atMs: 2_850, actor: 0, dx: 20, face: -1, hop: 80, expr: 'shock', prop: null, textZh: '嘘，老板在看', textEn: 'Shh, boss is looking', holdMs: 2_350 },
      { atMs: 4_150, actor: 1, dx: -10, hop: 145, expr: 'shock', prop: 'sweat', textZh: '已老实！', textEn: 'I am awake!', holdMs: 2_250 },
      { atMs: 4_250, actor: 2, dx: -38, hop: 140, expr: 'shock', prop: 'sweat', textZh: '我在认真干活！', textEn: 'Totally working!', holdMs: 2_250 },
    ],
  },
  {
    id: 'bet',
    minActors: 2,
    durationMs: 6_200,
    cues: [
      { atMs: 0, actor: 1, dx: -15, face: 1, expr: 'normal', prop: null, textZh: '这把能一遍过？', textEn: 'First-try pass?', holdMs: 2_350 },
      { atMs: 1_800, actor: 0, dx: 15, face: -1, hop: 95, expr: 'happy', prop: null, textZh: '包的，我超威', textEn: 'Easy, too OP', holdMs: 2_350 },
      { atMs: 3_550, actor: 2, dx: -44, face: 1, hop: 95, expr: 'happy', prop: 'flag', textZh: '稳得一批！', textEn: 'Locked in!', holdMs: 2_450 },
    ],
  },
  {
    id: 'coffee',
    minActors: 2,
    durationMs: 6_400,
    cues: [
      { atMs: 0, actor: 1, dx: -12, face: 1, expr: 'happy', prop: 'coffee', textZh: '喝口咖啡歇会', textEn: 'Coffee break?', holdMs: 2_350 },
      { atMs: 1_900, actor: 0, dx: 14, face: -1, hop: 80, expr: 'happy', prop: 'heart', textZh: '尊嘟贴心', textEn: 'So thoughtful', holdMs: 2_350 },
      { atMs: 3_700, actor: 2, dx: -36, face: 1, hop: 90, expr: 'shock', prop: 'coffee', textZh: '给我也来一口', textEn: 'Save me a sip!', holdMs: 2_400 },
    ],
  },
  {
    id: 'blame',
    minActors: 3,
    durationMs: 7_200,
    cues: [
      { atMs: 0, actor: 0, dx: 24, face: -1, hop: 85, expr: 'angry', prop: 'anger', textZh: '谁写的这行 Bug？', textEn: 'Who wrote this bug?', holdMs: 2_350 },
      { atMs: 1_750, actor: 1, dx: -4, face: -1, hop: 70, expr: 'shock', prop: 'sweat', textZh: '绝对不是我！', textEn: 'Definitely not me!', holdMs: 2_300 },
      { atMs: 3_400, actor: 2, dx: -32, face: 1, hop: 75, expr: 'normal', prop: 'sweat', textZh: '我刚才在睡觉…', textEn: 'I was napping…', holdMs: 2_350 },
      { atMs: 5_000, actor: 0, dx: 24, face: -1, expr: 'happy', prop: 'sweat', textZh: '行吧，我来修', textEn: 'Fine, I will fix it', holdMs: 2_200 },
    ],
  },
  {
    id: 'hat_steal',
    minActors: 3,
    durationMs: 6_900,
    cues: [
      { atMs: 0, actor: 1, dx: -16, face: -1, hop: 80, expr: 'happy', prop: null, textZh: '帽子借我戴戴', textEn: 'Nice beanie, mine!', holdMs: 2_250 },
      { atMs: 1_550, actor: 2, dx: -42, face: 1, hop: 120, expr: 'angry', prop: 'anger', textZh: '别碰我毛球！', textEn: 'Hands off my pom!', holdMs: 2_350 },
      { atMs: 3_250, actor: 1, dx: 8, face: -1, hop: 95, expr: 'shock', prop: 'sweat', textZh: '咕咕嘎嘎溜了！', textEn: 'Gotta run!', holdMs: 2_250 },
      { atMs: 4_750, actor: 0, dx: 34, face: -1, expr: 'happy', prop: 'heart', textZh: '幼稚鬼两只', textEn: 'Such goofballs', holdMs: 2_200 },
    ],
  },
  {
    id: 'highfive',
    minActors: 2,
    durationMs: 6_000,
    cues: [
      { atMs: 0, actor: 0, dx: 14, face: -1, expr: 'happy', prop: null, textZh: '来个击掌！', textEn: 'High five!', holdMs: 2_100 },
      { atMs: 320, actor: 1, dx: -14, face: 1, expr: 'happy', prop: null },
      { atMs: 1_550, actor: 0, dx: 12, face: -1, hop: 145, expr: 'happy', prop: 'heart', textZh: '耶！拿下！', textEn: 'Yeah! Nailed it!', holdMs: 2_250 },
      { atMs: 1_580, actor: 1, dx: -12, face: 1, hop: 145, expr: 'happy', prop: 'heart' },
      { atMs: 3_200, actor: 2, dx: -38, face: 1, hop: 130, expr: 'happy', prop: 'flag', textZh: '我也要击掌！', textEn: 'Wait for me!', holdMs: 2_400 },
    ],
  },
  {
    id: 'imitate',
    minActors: 2,
    durationMs: 6_300,
    cues: [
      { atMs: 0, actor: 1, dx: -12, face: 1, hop: 55, expr: 'normal', prop: null, textZh: '哒哒哒写需求中', textEn: 'Clack clack coding', holdMs: 2_300 },
      { atMs: 1_850, actor: 0, dx: 18, face: -1, hop: 60, expr: 'happy', prop: 'sweat', textZh: '演得还挺像', textEn: 'Pretty accurate', holdMs: 2_300 },
      { atMs: 3_650, actor: 2, dx: -40, face: 1, hop: 75, expr: 'happy', prop: 'coffee', textZh: '早点下班吧！', textEn: 'Ship it early!', holdMs: 2_400 },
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

const PROMPT_TOY_YARN_RE = /(?:毛线球|扔球|玩球|yarn\s*ball)/i;
const PROMPT_TOY_FISH_RE = /(?:小鱼干|猫条|鱼干|fish\s*snack)/i;
const PROMPT_TOY_COFFEE_RE = /(?:冰美式|拿铁|喝咖啡|来杯咖啡|iced\s*coffee)/i;
const PROMPT_SUMMON_RE = /(?:小猫|企鹅|宠物|咕咕嘎嘎|摸摸头|贴贴|干饭王)/i;
const PROMPT_PRAISE_RE =
  /(?:谢谢|感谢|太棒|真棒|真香|好看|可爱|牛逼|牛啊|厉害|完美|真不错|太强|赞|超喜欢|\b(?:thanks|thank you|awesome|great job|nice work|perfect|love it)\b)/i;
const PROMPT_SCOLD_RE =
  /(?:太慢|不对|错了|重写|重来|不行|无语|怎么又|搞错了|太丑|笨死了|\b(?:wrong|redo|too slow|broken again|fix this mess)\b)/i;
const PROMPT_BUG_RE =
  /(?:bug|报错|异常|崩溃|不生效|失败|修一下|排查|怎么回事|挂了|卡死|\b(?:error|crash|exception|failed|broken|debug)\b)/i;

/**
 * Pure local regex classifier for user prompt flavor easter eggs (never persists or sends prompt text).
 */
export function classifyPromptReaction(rawText: string): PromptReactionMatch | null {
  const text = rawText.trim();
  if (text.length < 2) return null;

  if (PROMPT_TOY_YARN_RE.test(text)) {
    return { reaction: 'prompt_summon', autoToy: 'yarn' };
  }
  if (PROMPT_TOY_FISH_RE.test(text)) {
    return { reaction: 'prompt_summon', autoToy: 'fish' };
  }
  if (PROMPT_TOY_COFFEE_RE.test(text)) {
    return { reaction: 'prompt_summon', autoToy: 'coffee' };
  }
  if (PROMPT_SUMMON_RE.test(text)) {
    return { reaction: 'prompt_summon' };
  }
  if (PROMPT_PRAISE_RE.test(text)) {
    return { reaction: 'prompt_praise' };
  }
  if (PROMPT_SCOLD_RE.test(text)) {
    return { reaction: 'prompt_scold' };
  }
  if (PROMPT_BUG_RE.test(text)) {
    return { reaction: 'prompt_bug' };
  }
  return null;
}

export const PET_REACTION_LINES: Readonly<
  Record<PetUserReactionKind, { readonly zh: readonly string[]; readonly en: readonly string[] }>
> = {
  typing_fever: {
    zh: ['这手速我超威！', '键盘要冒烟啦！', '大佬手速拉满！', '哒哒哒起飞了'],
    en: ['Blazing WPM!', 'Keyboard on fire!', 'Typing overdrive!'],
  },
  hesitate: {
    zh: ['写了又删，纠结中？', '刚才那句挺好的呀', '没事慢慢想，不急~', '撤回重来很优雅'],
    en: ['Second thoughts?', 'Take your time~', 'Drafting carefully…'],
  },
  prompt_bug: {
    zh: ['捉虫小队出动！', '谁写的 Bug？先溜！', '红温预警，救一下！', '放大镜准备好了'],
    en: ['Bug squad roll out!', 'Hunt that bug!', 'Debug mode ON!'],
  },
  prompt_praise: {
    zh: ['被夸了！咕咕嘎嘎！', '尊嘟开心！贴贴！', '情绪价值拉满！', '好耶，继续冲！'],
    en: ['Yay! Praised!', 'Happy vibes~', 'Best boss ever!'],
  },
  prompt_scold: {
    zh: ['已老实求放过！', '别红温马上改！', '汗流浃背了哥', '立刻滑跪重做！'],
    en: ['Oops, my bad!', 'Fixing ASAP!', 'Sweating bullets!'],
  },
  prompt_summon: {
    zh: ['叫我呢？！报到！', '听见关键词啦！', '咕咕嘎嘎速来抢镜', '有好吃的吗？！'],
    en: ['You called?!', 'Present and ready!', 'Did someone say treats?'],
  },
  file_drag: {
    zh: ['空投物资来啦？', '让我接住！', '哇，有新素材！'],
    en: ['Incoming drop!', 'I will catch it!', 'Ooh, new files!'],
  },
  file_drop: {
    zh: ['稳稳接住！开干！', '空投签收成功！', '收到新情报！'],
    en: ['Caught it! On it!', 'Package received!', 'Got the files!'],
  },
  copy_code: {
    zh: ['被采纳啦！拿下！', '优雅复用！', '这波稳稳落地！', '复制即认可！'],
    en: ['Code adopted! W!', 'Clean copy!', 'Shipped to clipboard!'],
  },
  stop_brake: {
    zh: ['急刹！停停停！', '收到，立刻刹车！', '差点刹不住！', '紧急迫降成功'],
    en: ['Full brakes!', 'Whoa, stopping!', 'Emergency halt!'],
  },
  model_switch: {
    zh: ['换新引擎啦！', '全员升级装备！', '新大脑已就位！'],
    en: ['New engine online!', 'Power-up!', 'Fresh model ready!'],
  },
  session_switch: {
    zh: ['换新战场咯！', '瞬移报到！', '看看这边的活~'],
    en: ['New thread, new vibe!', 'Teleported in!', 'Fresh workspace!'],
  },
  fast_scroll: {
    zh: ['慢点滑要晕车啦！', '风好大帽子要飞了！', '考古模式启动！'],
    en: ['Whoa, getting dizzy!', 'Hold onto my hat!', 'Speed scrolling!'],
  },
  welcome_back: {
    zh: ['老板回来啦！', '等你半天了咕咕嘎嘎', '茶都给你温着呢！', '欢迎回家，开干！'],
    en: ['Welcome back!', 'Missed you!', 'Ready when you are!'],
  },
  theme_light: {
    zh: ['好亮！开灯啦！', '天亮了快干活！', '阳光模式启动！'],
    en: ['So bright! Lights on!', 'Daytime mode!', 'Sunny vibes!'],
  },
  theme_dark: {
    zh: ['护眼模式真香~', '进入夜战状态！', '暗黑极客模式！'],
    en: ['Cozy dark mode~', 'Night ops active!', 'Easy on the eyes!'],
  },
  break_care: {
    zh: ['写了挺久，喝口水歇会 ☕', '起来伸个懒腰吧~', '续杯咖啡保护颈椎！'],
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

