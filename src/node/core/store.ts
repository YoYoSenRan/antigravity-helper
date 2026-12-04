import fs from 'node:fs';
import path from 'node:path';
import { APP_META } from '../../shared/core/meta.ts';
import { DEFAULT_CONFIG, normalizeConfig, type ThemeConfig } from '../../shared/core/config.ts';
import { normalizeOverrideDict, type I18nDict } from '../../shared/features/i18n.ts';

export function loadI18nOverrides(overrideFile: string): I18nDict {
  try {
    if (!fs.existsSync(overrideFile)) return {};
    const raw = fs.readFileSync(overrideFile, 'utf8');
    return normalizeOverrideDict(JSON.parse(raw));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`${APP_META.logPrefix} Failed to read ${overrideFile} (${msg}); ignoring overrides.`);
    return {};
  }
}

export function loadConfig(configFile: string): ThemeConfig {
  try {
    if (!fs.existsSync(configFile)) return structuredClone(DEFAULT_CONFIG);
    const raw = fs.readFileSync(configFile, 'utf8');
    return normalizeConfig(JSON.parse(raw));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`${APP_META.logPrefix} Failed to read ${configFile} (${msg}); using defaults.`);
    return structuredClone(DEFAULT_CONFIG);
  }
}

export function saveConfig(configFile: string, config: ThemeConfig): void {
  const dir = path.dirname(configFile);
  fs.mkdirSync(dir, { recursive: true });
  const normalized = normalizeConfig(config);
  const tmpFile = `${configFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpFile, configFile);
}

export function ensureConfigFile(configFile: string): ThemeConfig {
  if (!fs.existsSync(configFile)) {
    const cfg = structuredClone(DEFAULT_CONFIG);
    saveConfig(configFile, cfg);
    return cfg;
  }
  return loadConfig(configFile);
}
