import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/shared/config.ts';

test('normalizeConfig returns defaults for null or non-object inputs', () => {
  assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig('invalid'), DEFAULT_CONFIG);
  assert.deepEqual(normalizeConfig([]), DEFAULT_CONFIG);
});

test('normalizeConfig accepts valid overrides and falls back on invalid fields', () => {
  const cfg = normalizeConfig({
    enabled: false,
    theme: { enabled: true, mode: 'DARK' },
    quota: { enabled: false, style: 'compact', showOtherPools: false },
    cdp: { portFile: ' /tmp/port ', fallbackPort: 9333 },
  });

  assert.equal(cfg.enabled, false);
  assert.equal(cfg.theme.mode, 'dark');
  assert.equal(cfg.quota.enabled, false);
  assert.equal(cfg.quota.style, 'compact');
  assert.equal(cfg.quota.showOtherPools, false);
  assert.equal(cfg.cdp.portFile, '/tmp/port');
  assert.equal(cfg.cdp.fallbackPort, 9333);

  const fallbackCfg = normalizeConfig({
    theme: { mode: 'neon' },
    quota: { style: 'unknown' },
    cdp: { fallbackPort: 99999 },
  });
  assert.equal(fallbackCfg.theme.mode, 'auto');
  assert.equal(fallbackCfg.quota.style, 'segments');
  assert.equal(fallbackCfg.cdp.fallbackPort, 9222);
});
