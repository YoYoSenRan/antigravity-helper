import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/shared/config.ts';

test('normalizeConfig returns defaults for null or non-object inputs', () => {
  assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig('invalid'), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig([]), DEFAULT_CONFIG);
});

test('normalizeConfig accepts valid overrides, ignores legacy keys, and falls back on invalid fields', () => {
  const cfg = normalizeConfig({
    enabled: false,
    theme: { enabled: true, mode: 'DARK' },
    i18n: { enabled: true },
    quota: { enabled: false, style: 'compact' },
    toolbar: {
      enabled: false,
      context: false,
      quota: false,
      showOtherPools: false,
      actions: false,
    },
    menu: { enabled: false },
    sidebar: { enabled: false, overviewStats: false, hoverStats: false },
    updates: { checkInterval: '6H' },
    cdp: { portFile: ' /tmp/port ', fallbackPort: 9333, autoRelaunch: false },
  });

  assert.equal(cfg.enabled, false);
  assert.equal(cfg.theme.mode, 'dark');
  assert.equal(cfg.i18n.enabled, true);
  assert.equal(cfg.toolbar.enabled, false);
  assert.equal(cfg.toolbar.context, false);
  assert.equal(cfg.toolbar.quota, false);
  assert.equal(cfg.toolbar.showOtherPools, false);
  assert.equal(cfg.toolbar.actions, false);
  assert.equal(cfg.menu.enabled, false);
  assert.equal(cfg.sidebar.enabled, false);
  assert.equal(cfg.sidebar.overviewStats, false);
  assert.equal(cfg.sidebar.hoverStats, false);
  assert.equal(cfg.updates.checkInterval, '6h');
  assert.equal('quota' in cfg, false);
  assert.equal('actions' in cfg, false);
  assert.equal(cfg.cdp.portFile, '/tmp/port');
  assert.equal(cfg.cdp.fallbackPort, 9333);
  assert.equal(cfg.cdp.autoRelaunch, false);

  const fallbackCfg = normalizeConfig({
    theme: { mode: 'neon' },
    i18n: { enabled: 'yes' },
    toolbar: { enabled: 'yes', context: 1, quota: null, showOtherPools: 'no', actions: 0 },
    menu: { enabled: 'nope' },
    sidebar: { enabled: 'nope', overviewStats: 1, hoverStats: 'no' },
    updates: { checkInterval: '1m' },
    cdp: { fallbackPort: 99999, autoRelaunch: 'yes' },
  });
  assert.equal(fallbackCfg.theme.mode, 'auto');
  assert.equal(fallbackCfg.i18n.enabled, false);
  assert.deepEqual(fallbackCfg.toolbar, DEFAULT_CONFIG.toolbar);
  assert.equal(fallbackCfg.menu.enabled, true);
  assert.equal(fallbackCfg.sidebar.enabled, true);
  assert.equal(fallbackCfg.sidebar.overviewStats, true);
  assert.equal(fallbackCfg.sidebar.hoverStats, true);
  assert.equal(fallbackCfg.updates.checkInterval, '24h');
  assert.equal(fallbackCfg.cdp.fallbackPort, 9222);
  assert.equal(fallbackCfg.cdp.autoRelaunch, true);
});
