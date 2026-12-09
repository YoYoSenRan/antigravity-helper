import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeCoreReloadSignature } from '../../src/node/core/runner.ts';
import { loadDatabaseSync } from '../../src/node/core/sqlite.ts';
import {
  createActivityPreviewReader,
  extractAssistantReplyFromStepPayload,
} from '../../src/node/features/activity.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import { parseRpcRequest } from '../../src/shared/core/rpc.ts';
import { getActiveRuntimeSlices } from '../../src/shared/core/slices.ts';
import {
  classifyActivityStatus,
  countActivityBuckets,
  extractActivityConversations,
  extractActivityWorkspaceLabel,
  formatRelativeAge,
  groupActivityTimeline,
  isToggleActivityShortcut,
  pruneTimestampMap,
  stripMarkdownPreview,
  type ActivityPreviewItem,
} from '../../src/shared/features/activity.ts';

function encodeVarint(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

function encodeLenField(fieldNumber: number, payload: Uint8Array): Uint8Array {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(payload.length);
  const out = new Uint8Array(tag.length + len.length + payload.length);
  out.set(tag, 0);
  out.set(len, tag.length);
  out.set(payload, tag.length + len.length);
  return out;
}

function buildPlannerPayload(opts: {
  thought?: string;
  response?: string;
  modifiedResponse?: string;
}): Uint8Array {
  const chunks: Uint8Array[] = [];
  if (opts.response) chunks.push(encodeLenField(1, Buffer.from(opts.response, 'utf8')));
  if (opts.thought) chunks.push(encodeLenField(3, Buffer.from(opts.thought, 'utf8')));
  if (opts.modifiedResponse) {
    chunks.push(encodeLenField(8, Buffer.from(opts.modifiedResponse, 'utf8')));
  }
  const inner = Buffer.concat(chunks);
  return encodeLenField(20, inner);
}

test('activity config defaults, slice gating, RPC allowlist, and zero-reload hot-toggle signature', () => {
  assert.equal(DEFAULT_CONFIG.sidebar.activityView, true);
  assert.equal(normalizeConfig({}).sidebar.activityView, true);
  assert.equal(normalizeConfig({ sidebar: { activityView: false } }).sidebar.activityView, false);

  const onCfg = normalizeConfig({ sidebar: { activityView: true } });
  const offCfg = normalizeConfig({ sidebar: { activityView: false } });
  assert.equal(getActiveRuntimeSlices(onCfg).includes('activity'), true);
  assert.equal(getActiveRuntimeSlices(offCfg).includes('activity'), false);

  const sigOn = computeCoreReloadSignature({
    config: onCfg,
    i18nOverrides: {},
    runtimeJs: 'rt',
    cssText: 'css',
  });
  const sigOff = computeCoreReloadSignature({
    config: offCfg,
    i18nOverrides: {},
    runtimeJs: 'rt',
    cssText: 'css',
  });
  assert.equal(sigOn, sigOff, 'toggling sidebar.activityView must hot-sync without core reload');

  const req = parseRpcRequest(
    JSON.stringify({ id: 9, method: 'activity.previews', params: { cascadeIds: [] } })
  );
  assert.equal(req?.method, 'activity.previews');
});

test('isToggleActivityShortcut handles macOS Option+Cmd+U dead key and Windows/Linux Ctrl+Alt+U', () => {
  assert.equal(
    isToggleActivityShortcut({ metaKey: true, altKey: true, code: 'KeyU', key: '¨' }, true),
    true
  );
  assert.equal(
    isToggleActivityShortcut({ metaKey: true, altKey: true, key: 'u' }, true),
    true
  );
  assert.equal(
    isToggleActivityShortcut({ ctrlKey: true, altKey: true, code: 'KeyU', key: 'u' }, true),
    false
  );
  assert.equal(
    isToggleActivityShortcut({ ctrlKey: true, altKey: true, code: 'KeyU', key: 'u' }, false),
    true
  );
  assert.equal(
    isToggleActivityShortcut({ ctrlKey: true, altKey: true, shiftKey: true, code: 'KeyU' }, false),
    false
  );
  assert.equal(
    isToggleActivityShortcut(
      { ctrlKey: true, altKey: true, code: 'KeyU', getModifierState: (k) => k === 'AltGraph' },
      false
    ),
    false,
    'AltGr typing on non-macOS must not hijack Ctrl+Alt+U'
  );
});

test('classifyActivityStatus prioritizes waiting > error > running > unread > idle', () => {
  assert.equal(
    classifyActivityStatus({ hasWaiting: true, hasError: true, isRunning: true, isUnread: true }),
    'waiting'
  );
  assert.equal(
    classifyActivityStatus({ hasWaiting: false, hasError: true, isRunning: true, isUnread: true }),
    'error'
  );
  assert.equal(
    classifyActivityStatus({ hasWaiting: false, hasError: false, isRunning: true, isUnread: true }),
    'running'
  );
  assert.equal(
    classifyActivityStatus({ hasWaiting: false, hasError: false, isRunning: false, isUnread: true }),
    'unread'
  );
  assert.equal(
    classifyActivityStatus({ hasWaiting: false, hasError: false, isRunning: false, isUnread: false }),
    'idle'
  );
});

test('extractActivityConversations filters subagents/side-questions/archived and honors local read suppression', () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const storeState = {
    sidebarProjects: { projects: [{ id: 'proj-1', name: 'antigravity-theme' }] },
    conversation: { localLastViewedTimes: {} },
    trajectorySummaries: {
      indexes: {
        topLevel: {
          'conv-wait': true,
          'conv-run': true,
          'conv-unread': true,
          'conv-read-local': true,
          'conv-re-unread': true,
          'conv-archived': true,
          'conv-child': true,
          'conv-sideq': true,
        },
        serverUnread: {
          'conv-unread': true,
          'conv-read-local': true,
          'conv-re-unread': true,
        },
        hasWaitingSteps: { 'conv-wait': true },
        archived: { 'conv-archived': true },
      },
      summaries: {
        'conv-wait': {
          summary: 'Need confirmation',
          status: 2,
          waitingSteps: [{ id: 1 }],
          lastModifiedTime: { seconds: nowSec - 10 },
          annotations: { sideQuestionCascadeIds: ['conv-sideq'] },
          trajectoryMetadata: { projectId: 'proj-1' },
        },
        'conv-run': {
          summary: 'Running tests',
          status: 1,
          hasRunningSubagents: true,
          lastUserInputTime: { seconds: nowSec - 45 },
          lastModifiedTime: { seconds: nowSec - 5 },
          trajectoryMetadata: { projectId: 'proj-1' },
        },
        'conv-unread': {
          summary: 'Finished build',
          status: 1,
          lastModifiedTime: { seconds: nowSec - 120 },
          workspaces: [{ workspaceFolderAbsoluteUri: 'file:///Users/dev/fonds-utils' }],
        },
        'conv-read-local': {
          summary: 'Marked read in place',
          status: 1,
          hasActivity: true,
          notFullyIdle: true,
          backgroundTaskCount: 2,
          lastModifiedTime: { seconds: nowSec - 300 },
        },
        'conv-re-unread': {
          summary: 'Got new reply after local mark read',
          status: 1,
          lastModifiedTime: { seconds: nowSec - 20 },
        },
        'conv-archived': {
          summary: 'Archived chat',
          archived: true,
          lastModifiedTime: { seconds: nowSec - 10 },
        },
        'conv-child': {
          summary: 'Swarm child',
          trajectoryMetadata: { parentConversationId: 'conv-run', nestingDepth: 1 },
          lastModifiedTime: { seconds: nowSec - 5 },
        },
        'conv-sideq': {
          summary: 'Side question',
          lastModifiedTime: { seconds: nowSec - 5 },
        },
      },
    },
  };

  const previews = new Map<string, ActivityPreviewItem>([
    ['conv-unread', { text: 'All 304 tests passed', hasError: false, sig: 's1' }],
  ]);

  const { items } = extractActivityConversations({
    storeState,
    selectedCascadeId: '',
    localReadTimes: {
      'conv-read-local': nowSec - 100, // newer than modSec (nowSec - 300) -> suppressed
      'conv-re-unread': nowSec - 100, // older than modSec (nowSec - 20) -> re-surfaces as unread
    },
    manualUnreadMap: {},
    previews,
    locale: 'zh',
  });

  const byId = new Map(items.map((it) => [it.id, it]));
  assert.equal(byId.size, 5, 'should exclude archived, subagent child, and side-question');
  assert.equal(byId.get('conv-wait')?.status, 'waiting');
  assert.equal(byId.get('conv-wait')?.projectLabel, 'antigravity-theme');
  assert.equal(byId.get('conv-run')?.status, 'running');
  assert.equal(byId.get('conv-run')?.hasRunningSubagents, true);
  assert.equal(byId.get('conv-unread')?.status, 'unread');
  assert.equal(byId.get('conv-unread')?.projectLabel, 'fonds-utils');
  assert.equal(byId.get('conv-unread')?.previewText, 'All 304 tests passed');
  assert.equal(byId.get('conv-read-local')?.status, 'idle');
  assert.equal(byId.get('conv-re-unread')?.status, 'unread');

  const counts = countActivityBuckets(items);
  assert.deepEqual(counts, { all: 4, urgent: 1, running: 1, unread: 2 });

  const timeline = groupActivityTimeline(items, nowSec * 1000);
  assert.equal(timeline.priority.length, 4);
  assert.equal(timeline.priority[0]?.id, 'conv-wait');
  assert.equal(timeline.today.length, 1);
  assert.equal(timeline.today[0]?.id, 'conv-read-local');

  // Historical errored conversation that was already viewed must stay idle; unread error clears after local mark-read.
  const errState = {
    conversation: { localLastViewedTimes: {} },
    trajectorySummaries: {
      indexes: {
        topLevel: { 'err-old': true, 'err-unread': true },
        serverUnread: { 'err-unread': true },
      },
      summaries: {
        'err-old': { summary: 'Old error already viewed', status: 1, interrupted: true, lastModifiedTime: { seconds: nowSec - 90_000 } },
        'err-unread': { summary: 'Fresh unread error', status: 1, lastModifiedTime: { seconds: nowSec - 15 } },
      },
    },
  };
  const errPreviews = new Map<string, ActivityPreviewItem>([
    ['err-old', { text: 'Old reply', hasError: true, sig: 'e1' }],
    ['err-unread', { text: 'Failed', hasError: true, sig: 'e2' }],
  ]);
  const beforeAck = extractActivityConversations({
    storeState: errState,
    selectedCascadeId: '',
    localReadTimes: {},
    manualUnreadMap: {},
    previews: errPreviews,
    locale: 'zh',
  });
  const beforeMap = new Map(beforeAck.items.map((it) => [it.id, it.status]));
  assert.equal(beforeMap.get('err-old'), 'idle', 'viewed historical error must not stick in error bucket');
  assert.equal(beforeMap.get('err-unread'), 'error', 'unread error must surface in urgent error bucket');

  const afterAck = extractActivityConversations({
    storeState: errState,
    selectedCascadeId: '',
    localReadTimes: { 'err-unread': nowSec - 14 },
    manualUnreadMap: {},
    previews: errPreviews,
    locale: 'zh',
  });
  const afterMap = new Map(afterAck.items.map((it) => [it.id, it.status]));
  assert.equal(afterMap.get('err-unread'), 'idle', 'marking errored conversation read must clear error state');
});

test('stripMarkdownPreview, extractActivityWorkspaceLabel, formatRelativeAge, and pruneTimestampMap handle edge cases', () => {
  const md = [
    '# Summary',
    '',
    '```ts',
    'const ignored = 123;',
    '```',
    '- Checked [file-ops.ts](file:///tmp/a) with **zero** errors and `0ms` lock.',
  ].join('\n');
  assert.equal(stripMarkdownPreview(md, 120), 'Summary Checked file-ops.ts with zero errors and 0ms lock.');
  assert.equal(stripMarkdownPreview('a'.repeat(50), 10), 'aaaaaaaaaa…');

  assert.equal(
    extractActivityWorkspaceLabel({ trajectoryMetadata: { projectId: 'default-cli-project' } }, {}, 'zh'),
    'CLI 项目'
  );
  assert.equal(formatRelativeAge(100_000, 130_000, 'zh'), '刚刚');
  assert.equal(formatRelativeAge(100_000, 100_000 + 5 * 60_000, 'zh'), '5 分钟前');
  assert.equal(formatRelativeAge(100_000, 100_000 + 3 * 3600_000, 'en'), '3h');

  const pruned = pruneTimestampMap({ a: 1, b: 5, c: 3, d: 9 }, 2);
  assert.deepEqual(pruned, { d: 9, b: 5 });
});

test('extractAssistantReplyFromStepPayload prefers modifiedResponse (field 8), falls back to response (field 1), skips thought', () => {
  const both = buildPlannerPayload({
    thought: 'Internal reasoning',
    response: 'Raw reply',
    modifiedResponse: 'Final displayed reply',
  });
  assert.equal(extractAssistantReplyFromStepPayload(both), 'Final displayed reply');

  const directOnly = buildPlannerPayload({ thought: 'Thinking...', response: 'Direct reply' });
  assert.equal(extractAssistantReplyFromStepPayload(directOnly), 'Direct reply');

  const thoughtOnly = buildPlannerPayload({ thought: 'Only thinking' });
  assert.equal(extractAssistantReplyFromStepPayload(thoughtOnly), '');
});

test('createActivityPreviewReader reads SQLite with zero TEMP B-TREE, caches by signature, and ignores user cancellations', async () => {
  const DatabaseSync = await loadDatabaseSync();
  assert.ok(DatabaseSync, 'node:sqlite must be available on Node >= 22.13');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-activity-test-'));
  const okCid = '11111111-2222-3333-4444-555555555555';
  const errCid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const cancelCid = '99999999-8888-7777-6666-555555555555';

  const makeDb = (
    cid: string,
    rows: Array<{ idx: number; stepType: number; status: number; payload?: Uint8Array; err?: Uint8Array }>
  ) => {
    const dbPath = path.join(tmpDir, `${cid}.db`);
    const db = new DatabaseSync(dbPath);
    db.exec(
      'CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB, error_details BLOB);' +
        'CREATE INDEX idx_steps_type ON steps(step_type);'
    );
    const ins = db.prepare(
      'INSERT INTO steps (idx, step_type, status, step_payload, error_details) VALUES (?, ?, ?, ?, ?)'
    ) as unknown as { run: (...args: unknown[]) => unknown };
    for (const r of rows) {
      ins.run(r.idx, r.stepType, r.status, r.payload ?? null, r.err ?? null);
    }
    const plan = db
      .prepare('EXPLAIN QUERY PLAN SELECT step_payload FROM steps WHERE +step_type = 15 ORDER BY idx DESC LIMIT 40')
      .all() as Array<{ detail?: string }>;
    const planText = plan.map((p) => String(p.detail || '')).join(' ');
    assert.equal(
      /TEMP B-TREE/i.test(planText),
      false,
      `+step_type reverse scan must avoid TEMP B-TREE, got: ${planText}`
    );
    db.close();
    return dbPath;
  };

  try {
    const okDbPath = makeDb(okCid, [
      { idx: 1, stepType: 15, status: 3, payload: buildPlannerPayload({ thought: 'Only thinking' }) },
      { idx: 2, stepType: 15, status: 3, payload: buildPlannerPayload({ modifiedResponse: '**Done**: deployed build.' }) },
    ]);
    makeDb(errCid, [
      { idx: 1, stepType: 15, status: 3, payload: buildPlannerPayload({ response: 'Running tests' }) },
      { idx: 2, stepType: 17, status: 7, err: Buffer.from('ECONNREFUSED upstream timeout', 'utf8') },
    ]);
    makeDb(cancelCid, [
      { idx: 1, stepType: 15, status: 3, payload: buildPlannerPayload({ response: 'Working...' }) },
      { idx: 2, stepType: 17, status: 7, err: Buffer.from('User cancelled generation', 'utf8') },
    ]);

    const reader = createActivityPreviewReader();
    const res1 = await reader.readBatch([okCid, errCid, cancelCid, '../etc/passwd', 'bad-id'], tmpDir);
    assert.equal(res1.ok, true);
    assert.equal(Object.keys(res1.previews).length, 3, 'invalid UUIDs must be ignored');
    assert.equal(res1.previews[okCid]?.text, 'Done: deployed build.');
    assert.equal(res1.previews[okCid]?.hasError, false);
    assert.equal(res1.previews[errCid]?.hasError, true);
    assert.equal(res1.previews[cancelCid]?.hasError, false, 'user cancellation must not flag error');

    // Second call hits signature cache cleanly.
    const res2 = await reader.readBatch([okCid], tmpDir);
    assert.equal(res2.previews[okCid]?.sig, res1.previews[okCid]?.sig);

    // Updating the DB invalidates cache and returns fresh reply.
    const db = new DatabaseSync(okDbPath);
    const insertMore = db.prepare(
      'INSERT INTO steps (idx, step_type, status, step_payload, error_details) VALUES (?, ?, ?, ?, ?)'
    ) as unknown as { run: (...args: unknown[]) => unknown };
    insertMore.run(
      3,
      15,
      3,
      buildPlannerPayload({ modifiedResponse: 'Updated second turn reply' }),
      null
    );
    db.close();
    const bump = new Date(Date.now() + 2000);
    fs.utimesSync(okDbPath, bump, bump);

    const res3 = await reader.readBatch([okCid], tmpDir);
    assert.equal(res3.previews[okCid]?.text, 'Updated second turn reply');
    reader.clear();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('activity CSS styles sidebar nav row, leftward flyout bridge, no backdrop-filter when closed, and privacy blur', () => {
  const actCss = fs.readFileSync(path.resolve('src/styles/components/activity.css'), 'utf8');
  assert.match(actCss, /#agt-activity-nav-btn\.agt-act-nav-btn\s*\{/, 'sidebar nav status row rule must exist');
  assert.equal(/\.agt-act-pill\b/.test(actCss), false, 'legacy topbar pill rules must be removed');
  assert.match(actCss, /-webkit-app-region:\s*no-drag/i, 'nav button & overlays must disable Electron window drag');
  assert.match(
    actCss,
    /#agt-activity-flyout::before\s*\{[\s\S]*?--agt-act-bridge-w/i,
    'right-side flyout must use dynamic leftward hover bridge across sidebar gap'
  );
  assert.equal(
    /\[data-active='true'\]::before/.test(actCss),
    false,
    'active nav button must use pure background highlight without a left accent bar'
  );
  assert.match(
    actCss,
    /\.agt-act-quick-btn\s*\{[\s\S]*?position:\s*absolute/i,
    'hover quick action button must overlay right edge without causing horizontal text reflow'
  );
  assert.match(
    actCss,
    /\.agt-act-row\.has-quick-act:hover\s+\.agt-act-metric\s*\{\s*visibility:\s*hidden/i,
    'hovering row must preserve metric box width via visibility:hidden'
  );
  assert.match(
    actCss,
    /\[data-agt-activity-open='true'\]\s*>\s*\[data-testid='conversation-list-sidebar'\]\s*\{[\s\S]*?visibility:\s*hidden/i,
    'overlay must keep conversation-list-sidebar layout intact via visibility:hidden'
  );
  const closedBlock = actCss.match(/#agt-activity-flyout\s*\{([\s\S]*?)\}/)?.[1] ?? '';
  assert.equal(/backdrop-filter/i.test(closedBlock), false, 'closed flyout must not keep backdrop-filter');
  const openBlock = actCss.match(/#agt-activity-flyout\.is-open\s*\{([\s\S]*?)\}/)?.[1] ?? '';
  assert.match(openBlock, /backdrop-filter:\s*blur\(/i);

  const sidebarCss = fs.readFileSync(path.resolve('src/styles/components/sidebar.css'), 'utf8');
  assert.match(sidebarCss, /#agt-activity-flyout[\s\S]*?\.agt-act-proj/);
  assert.match(sidebarCss, /#agt-activity-overlay[\s\S]*?\.agt-act-title/);
  assert.match(sidebarCss, /#agt-activity-overlay[\s\S]*?\.agt-act-preview/);

  const actSrc = fs.readFileSync(path.resolve('src/runtime/features/activity/index.ts'), 'utf8');
  assert.match(actSrc, /const SIDEBAR_NAV_SELECTOR = '\[data-testid="sidebar-navigation-items"\]';/);
  assert.match(actSrc, /const PERF_NAV_BTN_ID = 'agt-perf-nav-btn';/);
  assert.equal(/agt-activity-pill/.test(actSrc), false, 'legacy topbar pill ID must not remain in runtime');
  assert.match(
    actSrc,
    /const handleListActionClick = \(ev: MouseEvent\): void => \{[\s\S]*?instanceof Element/,
    'click delegation must accept SVGElement clicks inside icon buttons'
  );
  assert.match(actSrc, /overlayOpen && isSidebarCollapsed\(\) \? true : !overlayOpen/);
  assert.match(actSrc, /MAX_BOOTSTRAP_ATTEMPTS/);
  assert.match(actSrc, /MAX_EXPAND_RETRIES/);

  const monitorSrc = fs.readFileSync(path.resolve('src/runtime/features/monitor/index.ts'), 'utf8');
  const perfSrc = fs.readFileSync(path.resolve('src/runtime/features/perf/index.ts'), 'utf8');
  assert.match(monitorSrc, /#agt-activity-nav-btn/);
  assert.match(monitorSrc, /\[data-agt-act-read\]/);
  assert.match(monitorSrc, /\[data-agt-act-open\]/);
  assert.match(monitorSrc, /agt:navigate-conversation/);
  assert.match(perfSrc, /#agt-activity-nav-btn/);
  assert.match(perfSrc, /\[data-agt-act-read\]/);
  assert.match(perfSrc, /\[data-agt-act-open\]/);
  assert.match(perfSrc, /agt:navigate-conversation/);
});
