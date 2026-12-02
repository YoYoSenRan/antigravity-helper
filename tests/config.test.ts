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
    quota: { enabled: false, style: 'compact', showOtherPools: false },
    actions: { enabled: false },
    cdp: { portFile: ' /tmp/port ', fallbackPort: 9333, autoRelaunch: false },
  });

  assert.equal(cfg.enabled, false);
  assert.equal(cfg.theme.mode, 'dark');
  assert.equal(cfg.quota.enabled, false);
  assert.equal(cfg.quota.showOtherPools, false);
  assert.equal('style' in cfg.quota, false);
  assert.equal(cfg.actions.enabled, false);
  assert.equal(cfg.cdp.portFile, '/tmp/port');
  assert.equal(cfg.cdp.fallbackPort, 9333);
  assert.equal(cfg.cdp.autoRelaunch, false);

  const fallbackCfg = normalizeConfig({
    theme: { mode: 'neon' },
    actions: { enabled: 'no' },
    cdp: { fallbackPort: 99999, autoRelaunch: 'yes' },
  });
  assert.equal(fallbackCfg.theme.mode, 'auto');
  assert.equal(fallbackCfg.actions.enabled, true);
  assert.equal(fallbackCfg.cdp.fallbackPort, 9222);
  assert.equal(fallbackCfg.cdp.autoRelaunch, true);
});
