import assert from 'node:assert/strict';
import test from 'node:test';
import { generateLaunchAgentPlist, LAUNCH_AGENT_LABEL } from '../src/daemon/launcher.ts';
import { parsePortFileContent } from '../src/daemon/paths.ts';

test('parsePortFileContent extracts valid port from DevToolsActivePort format', () => {
  assert.equal(parsePortFileContent('54321\n/devtools/browser/abc\n'), 54321);
  assert.equal(parsePortFileContent(' 9222 \r\n'), 9222);
  assert.equal(parsePortFileContent('0\n'), null);
  assert.equal(parsePortFileContent('70000\n'), null);
  assert.equal(parsePortFileContent('not-a-port'), null);
});

test('generateLaunchAgentPlist builds valid escaped macOS LaunchAgent XML', () => {
  const xml = generateLaunchAgentPlist({
    label: LAUNCH_AGENT_LABEL,
    nodePath: '/opt/homebrew/bin/node',
    daemonPath: '/Users/demo/antigravity-theme/dist/daemon.mjs',
    logPath: '/Users/demo/Library/Logs/antigravity-theme.log',
    cwd: '/Users/demo/antigravity-theme',
  });

  assert.match(xml, /<string>com\.antigravity-theme\.daemon<\/string>/);
  assert.match(xml, /<string>\/opt\/homebrew\/bin\/node<\/string>/);
  assert.match(xml, /<string>\/Users\/demo\/antigravity-theme\/dist\/daemon\.mjs<\/string>/);
  assert.match(xml, /<key>KeepAlive<\/key>\s*<true\/>/);
});
