import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, normalizeConfig, resolveUiLocale } from '../../src/shared/core/config.ts';

test('normalizeConfig returns defaults for null or non-object inputs', () => {
  assert.equal(DEFAULT_CONFIG.i18n.enabled, true);
  assert.equal(DEFAULT_CONFIG.i18n.locale, 'auto');
  assert.equal(DEFAULT_CONFIG.pet.enabled, true);
  assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig('invalid'), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig([]), DEFAULT_CONFIG);
});

test('normalizeConfig accepts valid overrides, ignores legacy keys, and falls back on invalid fields', () => {
  const cfg = normalizeConfig({
    enabled: false,
    theme: { enabled: true, mode: 'DARK' },
    wallpaper: {
      enabled: true,
      scope: 'WINDOW',
      fit: 'CONTAIN',
      opacity: 0.6,
      blurPx: 6,
      scrim: 0.3,
      replyCard: false,
      surfaceOpacity: 0.55,
    },
    i18n: { enabled: false, locale: 'EN' },
    quota: { enabled: false, style: 'compact' },
    toolbar: {
      enabled: false,
      context: false,
      quota: false,
      showOtherPools: false,
      actions: false,
    },
    menu: { enabled: false, fileMenu: false, editor: 'CURSOR', customEditorCommand: ' nvim {path} ' },
    sidebar: {
      enabled: false,
      overviewStats: false,
      hoverStats: false,
      maskProjectNames: true,
      maskConversationTitles: true,
    },
    overview: { progress: false },
    perf: { enabled: false, idleAutoGc: true },
    updates: { mode: 'MANUAL' },
    cdp: { portFile: ' /tmp/port ', fallbackPort: 9333, autoRelaunch: false },
  });

  assert.equal(cfg.enabled, false);
  assert.equal('theme' in cfg, false);
  assert.deepEqual(cfg.wallpaper, {
    enabled: true,
    scope: 'window',
    fit: 'contain',
    opacity: 0.6,
    blurPx: 6,
    scrim: 0.3,
    replyCard: false,
    surfaceOpacity: 0.55,
  });
  assert.equal(cfg.i18n.enabled, false);
  assert.equal(cfg.i18n.locale, 'en');
  assert.equal(normalizeConfig({ i18n: { locale: 'fr' } }).i18n.locale, 'auto');
  assert.equal(resolveUiLocale({ i18n: { enabled: false, locale: 'auto' } }, 'zh-CN'), 'zh');
  assert.equal(resolveUiLocale({ i18n: { enabled: false, locale: 'auto' } }, 'en'), 'en');
  assert.equal(resolveUiLocale({ i18n: { enabled: true, locale: 'en' } }, 'zh-CN'), 'en');
  assert.equal(resolveUiLocale({ i18n: { enabled: false, locale: 'zh' } }, 'en'), 'zh');
  assert.equal(cfg.toolbar.enabled, false);
  assert.equal(cfg.toolbar.context, false);
  assert.equal(cfg.toolbar.quota, false);
  assert.equal(cfg.toolbar.showOtherPools, false);
  assert.equal(cfg.toolbar.actions, false);
  assert.equal(cfg.menu.enabled, false);
  assert.equal(cfg.menu.fileMenu, false);
  assert.equal(cfg.menu.editor, 'cursor');
  assert.equal(cfg.menu.customEditorCommand, 'nvim {path}');
  assert.equal(cfg.sidebar.enabled, false);
  assert.equal(cfg.sidebar.overviewStats, false);
  assert.equal(cfg.sidebar.hoverStats, false);
  assert.equal(cfg.sidebar.maskProjectNames, true);
  assert.equal(cfg.sidebar.maskConversationTitles, true);
  assert.equal(cfg.overview.progress, false);
  assert.equal(cfg.perf.enabled, false);
  assert.equal(cfg.perf.idleAutoGc, true);
  assert.equal('reduceVisualEffects' in cfg.perf, false);
  assert.equal(cfg.updates.mode, 'manual');
  assert.equal('checkInterval' in cfg.updates, false);
  assert.equal('quota' in cfg, false);
  assert.equal('actions' in cfg, false);
  assert.equal(cfg.cdp.portFile, '/tmp/port');
  assert.equal(cfg.cdp.fallbackPort, 9333);
  assert.equal(cfg.cdp.autoRelaunch, false);

  const fallbackCfg = normalizeConfig({
    theme: { mode: 'neon' },
    wallpaper: {
      enabled: 'yes',
      scope: 'bad',
      fit: 'stretch',
      opacity: 9,
      blurPx: -5,
      scrim: 'x',
      replyCard: 'yes',
      surfaceOpacity: 5,
    },
    i18n: { enabled: 'yes' },
    toolbar: { enabled: 'yes', context: 1, quota: null, showOtherPools: 'no', actions: 0 },
    menu: { enabled: 'nope', fileMenu: 1, editor: 'invalid-ide', customEditorCommand: 123 },
    sidebar: {
      enabled: 'nope',
      overviewStats: 1,
      hoverStats: 'no',
      maskProjectNames: 'yes',
      maskConversationTitles: 1,
    },
    overview: { progress: 'nope' },
    perf: { enabled: 'nope', idleAutoGc: 'yes' },
    updates: { mode: 'hourly' },
    cdp: { fallbackPort: 99999, autoRelaunch: 'yes' },
  });
  assert.equal('theme' in fallbackCfg, false);
  assert.deepEqual(fallbackCfg.wallpaper, {
    enabled: false,
    scope: 'chat',
    fit: 'cover',
    opacity: 0.85,
    blurPx: 0,
    scrim: 0.45,
    replyCard: true,
    surfaceOpacity: 1,
  });
  assert.equal(fallbackCfg.i18n.enabled, true);
  assert.deepEqual(fallbackCfg.toolbar, DEFAULT_CONFIG.toolbar);
  assert.equal(fallbackCfg.menu.enabled, true);
  assert.equal(fallbackCfg.menu.fileMenu, true);
  assert.equal(fallbackCfg.menu.editor, 'auto');
  assert.equal(fallbackCfg.menu.customEditorCommand, '');
  assert.equal(fallbackCfg.sidebar.enabled, true);
  assert.equal(fallbackCfg.sidebar.overviewStats, true);
  assert.equal(fallbackCfg.sidebar.hoverStats, true);
  assert.equal(fallbackCfg.sidebar.maskProjectNames, false);
  assert.equal(fallbackCfg.sidebar.maskConversationTitles, false);
  assert.equal(fallbackCfg.overview.progress, true);
  assert.equal(fallbackCfg.perf.enabled, true);
  assert.equal(fallbackCfg.perf.idleAutoGc, false);
  assert.equal(fallbackCfg.updates.mode, 'auto');
  assert.equal(fallbackCfg.cdp.fallbackPort, 9222);
  assert.equal(fallbackCfg.cdp.autoRelaunch, true);

  // Legacy config.json migration: checkInterval off -> manual; 6h/24h/7d -> auto
  assert.equal(normalizeConfig({ updates: { checkInterval: 'off' } }).updates.mode, 'manual');
  assert.equal(normalizeConfig({ updates: { checkInterval: '6h' } }).updates.mode, 'auto');
  assert.equal(normalizeConfig({ updates: { checkInterval: '24h' } }).updates.mode, 'auto');
  assert.equal(normalizeConfig({ updates: { checkInterval: '7d' } }).updates.mode, 'auto');
  assert.equal(
    normalizeConfig({ updates: { mode: 'invalid', checkInterval: 'off' } }).updates.mode,
    'auto'
  );
});
