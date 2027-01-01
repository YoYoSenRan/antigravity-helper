import assert from 'node:assert/strict';
import test from 'node:test';
import { BASE_ZH_CN_DICT } from '../../src/runtime/features/i18n/index.ts';
import {
  MAX_COLLAPSED_STEPS,
  mountOverviewProgress,
  OVERVIEW_PROGRESS_ID,
  PROGRESS_CARD_ID,
} from '../../src/runtime/features/overview/progress.ts';
import type { AgentStateProvider } from '../../src/runtime/host/adapter.ts';
import { DEFAULT_CONFIG } from '../../src/shared/core/config.ts';
import { createTextTranslator } from '../../src/shared/features/i18n.ts';
import {
  extractPlanProgress,
  extractProgressNodeDetail,
  extractTurnProgressSnapshot,
  formatProgressClockTime,
  formatProgressStepDuration,
  formatProgressTurnClock,
  splitCompactFilePath,
} from '../../src/shared/features/progress.ts';

function ts(sec: number, nanos = 0) {
  return { seconds: sec, nanos };
}

test('formatProgressStepDuration and formatProgressTurnClock format durations accurately', () => {
  assert.equal(formatProgressStepDuration(null), '');
  assert.equal(formatProgressStepDuration(0), '0.0s');
  assert.equal(formatProgressStepDuration(420), '0.4s');
  assert.equal(formatProgressStepDuration(2500), '2.5s');
  assert.equal(formatProgressStepDuration(12400), '12s');
  assert.equal(formatProgressStepDuration(78000), '1m 18s');
  assert.equal(formatProgressStepDuration(3900000), '1h 5m');

  assert.equal(formatProgressTurnClock(0), '0:00');
  assert.equal(formatProgressTurnClock(8_400), '0:08');
  assert.equal(formatProgressTurnClock(258_000), '4:18');
  assert.equal(formatProgressTurnClock(3_852_000), '1:04:12');
});

test('extractTurnProgressSnapshot returns null for empty or pure-text completed turns', () => {
  assert.equal(extractTurnProgressSnapshot(null, 1000), null);
  assert.equal(extractTurnProgressSnapshot({ trajectorySlice: { stepsInSlice: [] } }, 1000), null);

  const textOnly = {
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(100) } },
        {
          step: { case: 'plannerResponse', value: { response: 'Hello' } },
          status: 3,
          metadata: { createdAt: ts(100), completedAt: ts(102) },
        },
      ],
    },
  };
  assert.equal(extractTurnProgressSnapshot(textOnly, 105_000), null);
});

test('extractTurnProgressSnapshot scopes strictly to latest turn, filters meta tools, and extracts readable labels', () => {
  const state = {
    trajectorySlice: {
      stepsInSlice: [
        // Earlier turn — must be ignored
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(10) } },
        {
          step: { case: 'generic', value: {} },
          status: 3,
          metadata: {
            executionId: 'exec-old',
            toolCall: { name: 'old_tool' },
            createdAt: ts(10),
            completedAt: ts(20),
          },
        },
        // Latest turn
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(100) } },
        {
          step: { case: 'generic', value: {} },
          status: 3,
          metadata: {
            executionId: 'exec-1',
            toolCall: { name: 'update_focus' },
            createdAt: ts(100),
            completedAt: ts(100),
          },
        },
        {
          step: { case: 'generic', value: {} },
          status: 3,
          metadata: {
            executionId: 'exec-1',
            toolCall: { name: 'update_steps' },
            createdAt: ts(100),
            completedAt: ts(100),
          },
        },
        {
          step: { case: 'mcpTool', value: { toolName: 'mcp_agy-fast_fast_apply_edits' } },
          status: 3,
          metadata: {
            executionId: 'exec-1',
            toolCall: { name: 'mcp_agy-fast_fast_apply_edits' },
            createdAt: ts(101),
            completedAt: ts(102),
            sourceTrajectoryStepInfo: { stepIndex: 11 },
          },
        },
        {
          step: { case: 'runCommand', value: { commandLine: 'pnpm test' } },
          status: 3,
          metadata: {
            executionId: 'exec-1',
            toolCall: { name: 'run_command' },
            toolSummary: 'Running command', // generic — should fall through to commandLine
            createdAt: ts(102),
            completedAt: ts(104, 500_000_000),
            sourceTrajectoryStepInfo: { stepIndex: 12 },
          },
        },
        {
          step: { case: 'runCommand', value: { commandLine: 'restart.sh' } },
          status: 3,
          taskDetails: { movedToBackgroundAt: ts(108, 300_000_000) },
          metadata: {
            executionId: 'exec-1',
            toolCall: { name: 'run_command' },
            toolSummary: 'Restart spotlight sidecar to push updates',
            createdAt: ts(104, 500_000_000),
            completedAt: ts(150), // should prefer movedToBackgroundAt for foreground duration
            sourceTrajectoryStepInfo: { stepIndex: 13 },
          },
        },
        {
          step: { case: 'viewFile', value: { filePath: '/repo/src/shared/progress.ts' } },
          status: 3,
          metadata: {
            executionId: 'exec-2',
            toolCall: { name: 'read_file' },
            createdAt: ts(120),
            completedAt: ts(120, 400_000_000),
            sourceTrajectoryStepInfo: { stepIndex: 14 },
          },
        },
        {
          step: { case: 'plannerResponse', value: { response: 'All done.' } },
          status: 3,
          metadata: {
            executionId: 'exec-2',
            createdAt: ts(120, 400_000_000),
            completedAt: ts(124, 400_000_000),
          },
        },
      ],
    },
  };

  const snap = extractTurnProgressSnapshot(state, 200_000);
  assert.ok(snap);
  assert.equal(snap.phase, 'done');
  assert.equal(snap.statusTitle, 'Completed');
  assert.equal(extractTurnProgressSnapshot(state, 200_000, { locale: 'zh' })?.statusTitle, '已完成');
  assert.equal(snap.isActive, false);
  assert.equal(snap.toolCount, 4);
  assert.equal(snap.failedCount, 0);

  assert.deepEqual(
    snap.steps.map((s) => s.label),
    [
      'mcp_agy-fast_fast_apply_edits',
      'pnpm test',
      'Restart spotlight sidecar to push updates',
      'read_file: progress.ts',
    ]
  );
  assert.equal(snap.steps[0].durationMs, 1000);
  assert.equal(snap.steps[1].durationMs, 2500);
  assert.equal(snap.steps[2].durationMs, 3800);
  assert.equal(snap.steps[3].durationMs, 400);

  // executionId spans: exec-1 (100 -> 108.3 = 8300ms) + exec-2 (120 -> 124.4 = 4400ms) = 12700ms
  assert.equal(snap.elapsedMs, 12_700);
});

test('extractTurnProgressSnapshot handles running, waiting, compacting, recovered errors, and cancellations', () => {
  // Running with live clock
  const runningSnap = extractTurnProgressSnapshot(
    {
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(100) } },
          {
            step: { case: 'runCommand', value: { commandLine: 'pnpm build' } },
            status: 2,
            metadata: {
              executionId: 'e1',
              toolCall: { name: 'run_command' },
              toolSummary: 'Package build',
              createdAt: ts(100),
            },
          },
        ],
      },
    },
    103_400
  );
  assert.ok(runningSnap);
  assert.equal(runningSnap.phase, 'running');
  assert.equal(runningSnap.isActive, true);
  assert.equal(runningSnap.statusTitle, 'Running');
  assert.equal(runningSnap.subtitle, 'Package build');
  assert.equal(runningSnap.steps[0].durationMs, 3400);
  assert.equal(runningSnap.elapsedMs, 3400);

  // Waiting for approval
  const waitingSnap = extractTurnProgressSnapshot(
    {
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(200) } },
          {
            step: { case: 'runCommand', value: { commandLine: 'pnpm release' } },
            status: 9,
            metadata: { executionId: 'e2', toolCall: { name: 'run_command' }, createdAt: ts(201) },
          },
        ],
      },
    },
    206_000
  );
  assert.ok(waitingSnap);
  assert.equal(waitingSnap.phase, 'waiting');
  assert.equal(waitingSnap.statusTitle, 'Awaiting approval');
  assert.equal(waitingSnap.steps[0].state, 'waiting');

  // Pre-invocation context_summary hook (< 5s on normal message send) stays 'running', not 'compacting'
  const preInvokeHookSnap = extractTurnProgressSnapshot(
    {
      status: 2,
      activeHook: { hookName: 'context_summary', startedAt: ts(300) },
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(300) } },
        ],
      },
    },
    300_350
  );
  assert.ok(preInvokeHookSnap);
  assert.equal(preInvokeHookSnap.phase, 'running');
  assert.equal(preInvokeHookSnap.isActive, true);

  // Sustained context_summary hook (>= 5s without a checkpoint step yet) transitions to 'compacting'
  const sustainedHookSnap = extractTurnProgressSnapshot(
    {
      status: 2,
      activeHook: { hookName: 'context_summary', startedAt: ts(300) },
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(300) } },
        ],
      },
    },
    305_000
  );
  assert.ok(sustainedHookSnap);
  assert.equal(sustainedHookSnap.phase, 'compacting');
  assert.equal(sustainedHookSnap.statusTitle, 'Compacting');
  assert.equal(sustainedHookSnap.isActive, true);

  // Active intentOnly checkpoint is not a context compaction
  const intentOnlyCpSnap = extractTurnProgressSnapshot(
    {
      status: 2,
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(300) } },
          { step: { case: 'checkpoint', value: { intentOnly: true } }, status: 2, metadata: { createdAt: ts(300) } },
        ],
      },
    },
    301_000
  );
  assert.ok(intentOnlyCpSnap);
  assert.equal(intentOnlyCpSnap.phase, 'running');

  // Active non-intentOnly checkpoint step immediately reports compacting
  const compactSnap = extractTurnProgressSnapshot(
    {
      activeHook: { hookName: 'context_summary' },
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(300) } },
          { step: { case: 'checkpoint', value: {} }, status: 2, metadata: { createdAt: ts(300) } },
        ],
      },
    },
    305_000
  );
  assert.ok(compactSnap);
  assert.equal(compactSnap.phase, 'compacting');
  assert.equal(compactSnap.statusTitle, 'Compacting');
  assert.equal(compactSnap.isActive, true);

  // Intermediate failed tool recovered by DONE plannerResponse -> overall phase stays 'done' with failedCount=1
  const recoveredSnap = extractTurnProgressSnapshot(
    {
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(400) } },
          {
            step: { case: 'runCommand', value: { commandLine: 'bad-cmd' } },
            status: 7,
            error: { message: 'exit 1' },
            metadata: { executionId: 'e3', toolCall: { name: 'run_command' }, createdAt: ts(400), completedAt: ts(401) },
          },
          {
            step: { case: 'plannerResponse', value: { response: 'Fixed!' } },
            status: 3,
            metadata: { executionId: 'e3', createdAt: ts(401), completedAt: ts(403) },
          },
        ],
      },
    },
    410_000
  );
  assert.ok(recoveredSnap);
  assert.equal(recoveredSnap.phase, 'done');
  assert.equal(recoveredSnap.failedCount, 1);
  assert.equal(recoveredSnap.steps[0].state, 'error');

  // Canceled turn (numeric status 6)
  const canceledSnap = extractTurnProgressSnapshot(
    {
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(500) } },
          {
            step: { case: 'runCommand', value: { commandLine: 'sleep 99' } },
            status: 6,
            metadata: { executionId: 'e4', toolCall: { name: 'run_command' }, createdAt: ts(500), completedAt: ts(502) },
          },
        ],
      },
    },
    510_000
  );
  assert.ok(canceledSnap);
  assert.equal(canceledSnap.phase, 'error');
  assert.equal(canceledSnap.statusTitle, 'Stopped');
  assert.equal(
    extractTurnProgressSnapshot(
      {
        trajectorySlice: {
          stepsInSlice: [
            { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(500) } },
            {
              step: { case: 'runCommand', value: { commandLine: 'sleep 99' } },
              status: 6,
              metadata: { executionId: 'e4', toolCall: { name: 'run_command' }, createdAt: ts(500), completedAt: ts(502) },
            },
          ],
        },
      },
      510_000,
      { locale: 'zh' }
    )?.statusTitle,
    '已中止'
  );
});

test('extractTurnProgressSnapshot deduplicates repeated filenames and verbs in stepRenderInfo titles', () => {
  const state = {
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(600) } },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Edited',
                  titleParts: [
                    { part: { case: 'text', value: 'session-stats.ts' } },
                    { part: { case: 'fileDiff', value: { uri: 'file:///repo/src/session-stats.ts' } } },
                  ],
                },
              },
            },
          },
          status: 3,
          metadata: {
            executionId: 'e5',
            toolCall: { name: 'edit_file' },
            createdAt: ts(600),
            completedAt: ts(602),
          },
        },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Created',
                  titleParts: [
                    { part: { case: 'text', value: 'Created session-stats.test.ts' } },
                    { part: { case: 'file', value: { uri: 'file:///repo/tests/session-stats.test.ts' } } },
                  ],
                },
              },
            },
          },
          status: 3,
          metadata: {
            executionId: 'e5',
            toolCall: { name: 'write_file' },
            createdAt: ts(602),
            completedAt: ts(603),
          },
        },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Ran',
                  titleParts: [
                    { part: { case: 'text', value: 'run typecheck, tests, and build' } },
                  ],
                },
              },
            },
          },
          status: 3,
          metadata: {
            executionId: 'e5',
            toolCall: { name: 'run_command' },
            createdAt: ts(603),
            completedAt: ts(605),
          },
        },
      ],
    },
  };

  const snap = extractTurnProgressSnapshot(state, 610_000);
  assert.ok(snap);
  assert.deepEqual(
    snap.steps.map((s) => s.label),
    [
      'Edited session-stats.ts',
      'Created session-stats.test.ts',
      'Ran typecheck, tests, and build',
    ]
  );
});

test('extractTurnProgressSnapshot decodes percent-encoded UTF-8 file URIs in step labels and details without double-decoding', () => {
  const translator = createTextTranslator(BASE_ZH_CN_DICT);
  const state = {
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(650) } },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Created',
                  titleParts: [
                    {
                      part: {
                        case: 'file',
                        value: {
                          uri: 'file:///Users/dev/docs/%E5%AE%9E%E7%8E%B0%E6%96%B9%E6%A1%88.md',
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
          status: 3,
          metadata: {
            executionId: 'e-uri',
            toolCall: { name: 'write_file' },
            createdAt: ts(650),
            completedAt: ts(652),
          },
        },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Created',
                  titleParts: [
                    { part: { case: 'text', value: '任务清单.md' } },
                    {
                      part: {
                        case: 'fileDiff',
                        value: {
                          uri: 'file:///Users/dev/docs/%E4%BB%BB%E5%8A%A1%E6%B8%85%E5%8D%95.md',
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
          status: 3,
          metadata: {
            executionId: 'e-uri',
            toolCall: { name: 'write_file' },
            createdAt: ts(652),
            completedAt: ts(653),
          },
        },
        {
          step: {
            case: 'viewFile',
            value: {
              absolutePathUri: 'file:///Users/dev/docs/100%2520%E6%8A%A5%E5%91%8A.md',
            },
          },
          status: 3,
          metadata: {
            executionId: 'e-uri',
            toolCall: { name: 'read_file' },
            createdAt: ts(653),
            completedAt: ts(654),
          },
        },
        {
          step: {
            case: 'viewFile',
            value: {
              filePath: '/Users/dev/docs/100%_raw.md',
            },
          },
          status: 3,
          metadata: {
            executionId: 'e-uri',
            toolCall: { name: 'read_file' },
            createdAt: ts(654),
            completedAt: ts(655),
          },
        },
      ],
    },
  };

  const snap = extractTurnProgressSnapshot(state, 660_000, { locale: 'zh', translator });
  assert.ok(snap);
  assert.deepEqual(
    snap.steps.map((s) => s.label),
    ['已创建 实现方案.md', '已创建 任务清单.md', '读取 100%20报告.md', '读取 100%_raw.md']
  );
  assert.equal(snap.steps[2]?.detail, '读取: /Users/dev/docs/100%20报告.md');
  assert.equal(snap.steps[0]?.popover.filePath, 'docs/实现方案.md');
});

test('extractTurnProgressSnapshot localizes prefixes, tool names, and overrides via shared i18n translator', () => {
  const translator = createTextTranslator(BASE_ZH_CN_DICT);
  const state = {
    activeFocus: 'Inspecting auth token refresh flow',
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(700) } },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Edited',
                  titleParts: [
                    { part: { case: 'text', value: 'session-stats.ts' } },
                    { part: { case: 'fileDiff', value: { uri: 'file:///repo/src/session-stats.ts' } } },
                  ],
                },
              },
            },
          },
          status: 3,
          metadata: { executionId: 'e6', toolCall: { name: 'edit_file' }, createdAt: ts(700), completedAt: ts(701) },
        },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Analyzed',
                  titleParts: [{ part: { case: 'text', value: 'live-overview-stats-v4.png' } }],
                },
              },
            },
          },
          status: 3,
          metadata: { executionId: 'e6', toolCall: { name: 'read_file' }, createdAt: ts(701), completedAt: ts(702) },
        },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Created',
                  titleParts: [{ part: { case: 'text', value: 'Created progress.test.ts' } }],
                },
              },
            },
          },
          status: 3,
          metadata: { executionId: 'e6', toolCall: { name: 'write_file' }, createdAt: ts(702), completedAt: ts(703) },
        },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Ran',
                  titleParts: [{ part: { case: 'text', value: 'run typecheck and build' } }],
                },
              },
            },
          },
          status: 3,
          metadata: { executionId: 'e6', toolCall: { name: 'run_command' }, createdAt: ts(703), completedAt: ts(704) },
        },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'View',
                  titleParts: [{ part: { case: 'text', value: '设计说明.md' } }],
                },
              },
            },
          },
          status: 3,
          metadata: { executionId: 'e6', toolCall: { name: 'read_file' }, createdAt: ts(704), completedAt: ts(705) },
        },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Deploying',
                  titleParts: [{ part: { case: 'text', value: 'app.ts' } }],
                },
              },
            },
          },
          status: 3,
          metadata: { executionId: 'e6', toolCall: { name: 'future_tool' }, createdAt: ts(705), completedAt: ts(706) },
        },
        {
          step: { case: 'runCommand', value: { commandLine: 'pnpm test' } },
          status: 3,
          metadata: {
            executionId: 'e6',
            toolCall: { name: 'run_command' },
            toolSummary: 'Running command', // generic — must still fall through to commandLine
            createdAt: ts(706),
            completedAt: ts(707),
          },
        },
        {
          step: { case: 'runCommand', value: { commandLine: 'rg tok/s' } },
          status: 3,
          metadata: {
            executionId: 'e6',
            toolCall: { name: 'run_command' },
            toolSummary: 'Search tok/s and cache references',
            createdAt: ts(707),
            completedAt: ts(708),
          },
        },
        {
          step: { case: 'runCommand', value: { commandLine: 'node check.mjs' } },
          status: 3,
          metadata: {
            executionId: 'e6',
            toolCall: { name: 'run_command' },
            toolSummary: 'Running inspect current task progress labels',
            createdAt: ts(708),
            completedAt: ts(709),
          },
        },
        {
          step: { case: 'runCommand', value: { commandLine: 'pnpm build' } },
          status: 3,
          metadata: {
            executionId: 'e6',
            toolCall: { name: 'run_command' },
            toolSummary: 'Package build', // noun phrase — must not be mangled
            createdAt: ts(709),
            completedAt: ts(710),
          },
        },
        {
          step: { case: 'generic', value: {} },
          status: 3,
          metadata: {
            executionId: 'e6',
            toolCall: { name: 'generic_tool' },
            toolSummary: 'Explored 2 files, ran 1 command', // dynamic i18n template
            createdAt: ts(710),
            completedAt: ts(711),
          },
        },
        {
          step: { case: 'generic', value: {} },
          status: 3,
          metadata: {
            executionId: 'e6',
            toolCall: { name: 'custom_zh' },
            toolSummary: '验证构建与注入结果', // already Chinese — untouched
            createdAt: ts(711),
            completedAt: ts(712),
          },
        },
        {
          step: { case: 'viewFile', value: { filePath: '/repo/src/shared/progress.ts' } },
          status: 3,
          metadata: { executionId: 'e6', toolCall: { name: 'read_file' }, createdAt: ts(712), completedAt: ts(713) },
        },
        {
          step: { case: 'grepSearch', value: { query: 'cacheHit' } },
          status: 3,
          metadata: { executionId: 'e6', toolCall: { name: 'grep_search' }, createdAt: ts(713), completedAt: ts(714) },
        },
        {
          step: { case: 'mcpTool', value: { toolName: 'mcp_agy-fast_fast_apply_edits' } },
          status: 3,
          metadata: {
            executionId: 'e6',
            toolCall: { name: 'mcp_agy-fast_fast_apply_edits' },
            createdAt: ts(714),
            completedAt: ts(715),
          },
        },
        {
          step: { case: 'runCommand', value: { commandLine: 'gh run watch' } },
          status: 3,
          metadata: {
            executionId: 'e6',
            toolCall: { name: 'run_command' },
            toolSummary: 'Watch GitHub Actions release workflow',
            createdAt: ts(715),
            completedAt: ts(716),
          },
        },
        {
          step: { case: 'generic', value: {} },
          status: 3,
          metadata: {
            executionId: 'e6',
            toolCall: { name: 'schedule' },
            toolSummary: 'cron (*/5 * * * *)',
            createdAt: ts(716),
            completedAt: ts(717),
          },
        },
        {
          step: { case: 'generic', value: {} },
          status: 3,
          metadata: { executionId: 'e6', createdAt: ts(717), completedAt: ts(718) },
        },
      ],
    },
  };

  const snap = extractTurnProgressSnapshot(state, 720_000, { translator });
  assert.ok(snap);
  assert.deepEqual(
    snap.steps.map((s) => s.label),
    [
      '已编辑 session-stats.ts',
      '已分析 live-overview-stats-v4.png',
      '已创建 progress.test.ts',
      '已运行 typecheck and build',
      '查看 设计说明.md',
      'Deploying app.ts',
      '运行 pnpm test',
      '搜索 tok/s and cache references',
      '正在运行 inspect current task progress labels',
      'Package build',
      '已探索 2 个文件、已运行 1 条命令',
      '验证构建与注入结果',
      '读取 progress.ts',
      '搜索 cacheHit',
      'mcp_agy-fast_fast_apply_edits',
      '监听 GitHub Actions release workflow',
      '定时任务 (*/5 * * * *)',
      '工具调用',
    ]
  );

  // User overrides in i18n.override.json win over base dictionary and disambiguation rules.
  const customTranslator = createTextTranslator(BASE_ZH_CN_DICT, {
    Edited: '修改了',
    Running: '执行中',
    read_file: '看文件',
  });
  const overrideState = {
    activeFocus: 'Inspecting auth token refresh flow',
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(800) } },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Edited',
                  titleParts: [{ part: { case: 'text', value: 'a.ts' } }],
                },
              },
            },
          },
          status: 3,
          metadata: { executionId: 'e7', toolCall: { name: 'edit_file' }, createdAt: ts(800), completedAt: ts(801) },
        },
        {
          step: { case: 'viewFile', value: { filePath: '/repo/b.ts' } },
          status: 3,
          metadata: { executionId: 'e7', toolCall: { name: 'read_file' }, createdAt: ts(801), completedAt: ts(802) },
        },
        {
          step: { case: 'runCommand', value: { commandLine: 'pnpm dev' } },
          status: 2,
          metadata: {
            executionId: 'e7',
            toolCall: { name: 'run_command' },
            toolSummary: 'Running dev server',
            createdAt: ts(802),
          },
        },
      ],
    },
  };
  const customSnap = extractTurnProgressSnapshot(overrideState, 805_000, {
    translator: customTranslator,
  });
  assert.ok(customSnap);
  assert.deepEqual(
    customSnap.steps.map((s) => s.label),
    ['修改了 a.ts', '看文件 b.ts', '执行中 dev server']
  );

  // Focus subtitle localizes leading verb when no active step label is running.
  const focusOnlyState = {
    activeFocus: 'Inspecting auth token refresh flow',
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(900) } },
        {
          step: { case: 'plannerResponse', value: {} },
          status: 2,
          metadata: { executionId: 'e8', createdAt: ts(900) },
        },
        {
          step: { case: 'viewFile', value: { filePath: '/repo/c.ts' } },
          status: 3,
          metadata: { executionId: 'e8', toolCall: { name: 'read_file' }, createdAt: ts(900), completedAt: ts(901) },
        },
      ],
    },
  };
  const focusSnap = extractTurnProgressSnapshot(focusOnlyState, 902_000, { translator });
  assert.ok(focusSnap);
  assert.equal(focusSnap.subtitle, '正在检查 auth token refresh flow');
});

test('mountOverviewProgress mounts cleanly, preserves 4-dot icon node across live ticks, and supports expand/collapse', () => {
  class MiniEl {
    nodeType = 1;
    tagName: string;
    id = '';
    className = '';
    title = '';
    type = '';
    hidden = false;
    disabled = false;
    style: Record<string, string> = {};
    scrollTop = 0;
    scrollHeight = 0;
    clientHeight = 0;
    parentElement: MiniEl | null = null;
    children: MiniEl[] = [];
    attrs = new Map<string, string>();
    listeners = new Map<string, Array<(e?: unknown) => void>>();
    private _text = '';
    private _html = '';
    innerHtmlWrites = 0;

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }

    get isConnected(): boolean {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur === docBody) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    get textContent(): string {
      return this._text;
    }

    set textContent(v: string) {
      this._text = String(v ?? '');
    }

    get innerHTML(): string {
      return this._html;
    }

    set innerHTML(v: string) {
      this._html = String(v ?? '');
      this.innerHtmlWrites += 1;
    }

    get lastElementChild(): MiniEl | null {
      return this.children.length > 0 ? this.children[this.children.length - 1] : null;
    }

    get nextElementSibling(): MiniEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentElement.children.length
        ? this.parentElement.children[idx + 1]
        : null;
    }

    get classList() {
      return {
        contains: (token: string) => this.className.split(/\s+/).includes(token),
      };
    }

    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }

    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
      if (k === 'class') this.className = String(v);
    }

    append(...nodes: MiniEl[]): void {
      for (const node of nodes) this.appendChild(node);
    }

    appendChild(child: MiniEl): MiniEl {
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    insertBefore(child: MiniEl, ref: MiniEl | null): MiniEl {
      if (!ref) return this.appendChild(child);
      if (child.parentElement) child.remove();
      const idx = this.children.indexOf(ref);
      child.parentElement = this;
      if (idx >= 0) {
        this.children.splice(idx, 0, child);
      } else {
        this.children.push(child);
      }
      return child;
    }

    replaceChildren(...nodes: MiniEl[]): void {
      for (const old of this.children) old.parentElement = null;
      this.children = [];
      for (const node of nodes) this.appendChild(node);
    }

    remove(): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }

    addEventListener(type: string, fn: (e?: unknown) => void): void {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }

    removeEventListener(type: string, fn: (e?: unknown) => void): void {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    click(): void {
      for (const fn of [...(this.listeners.get('click') ?? [])]) fn({});
    }

    findByClass(cls: string): MiniEl | null {
      if (this.className.split(/\s+/).includes(cls)) return this;
      for (const c of this.children) {
        const hit = c.findByClass(cls);
        if (hit) return hit;
      }
      return null;
    }
  }

  const docBody = new MiniEl('body');
  const overviewPanel = new MiniEl('div');
  overviewPanel.setAttribute('data-testid', 'overview-panel');
  overviewPanel.setAttribute('data-layout', 'cards');
  const scrollContainer = new MiniEl('div');
  scrollContainer.className = 'flex flex-col overflow-y-auto gap-2';
  const nativeCard = new MiniEl('section');
  scrollContainer.appendChild(nativeCard);
  overviewPanel.appendChild(scrollContainer);
  docBody.appendChild(overviewPanel);

  const origGlobal = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    MutationObserver: globalThis.MutationObserver,
  };

  const hooks: {
    intervalCb: (() => void) | null;
    listener: (() => void) | null;
    clearedIntervals: number;
  } = {
    intervalCb: null,
    listener: null,
    clearedIntervals: 0,
  };

  class FakeObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  const fakeWindow = {
    setInterval: (cb: () => void) => {
      hooks.intervalCb = cb;
      return 77;
    },
    clearInterval: () => {
      hooks.intervalCb = null;
      hooks.clearedIntervals += 1;
    },
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeDocument = {
    body: docBody,
    hidden: false,
    createElement: (tag: string) => new MiniEl(tag),
    createElementNS: (_ns: string, tag: string) => new MiniEl(tag),
    getElementById: (id: string) =>
      scrollContainer.children.find((c) => c.id === id) ?? null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  Object.assign(globalThis, {
    document: fakeDocument,
    window: fakeWindow,
    HTMLElement: MiniEl,
    MutationObserver: FakeObserver,
  });

  try {
    let currentState: Record<string, unknown> = {
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1000) } },
          ...Array.from({ length: 12 }, (_, i) => ({
            step: { case: 'generic', value: {} },
            status: i === 11 ? 2 : 3,
            metadata: {
              executionId: 'e-live',
              toolCall: { name: `tool_${i + 1}` },
              createdAt: ts(1000 + i),
              completedAt: i === 11 ? undefined : ts(1001 + i),
              sourceTrajectoryStepInfo: { stepIndex: i + 1 },
            },
          })),
        ],
      },
    };

    const provider: AgentStateProvider = {
      getState: () => currentState,
      onDidChange: (cb) => {
        hooks.listener = cb;
        return () => {
          hooks.listener = null;
        };
      },
    };

    const handle = mountOverviewProgress({ ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: false } }, {
      findPanel: () => overviewPanel as unknown as HTMLElement,
      resolveProvider: () => ({ conversationId: 'conv-1', provider }),
    });

    const root = scrollContainer.children.find((c) => c.id === OVERVIEW_PROGRESS_ID);
    assert.ok(root, 'progress section mounted inside scroll container');
    assert.equal(root.getAttribute('data-layout'), 'cards');
    assert.equal(root.getAttribute('data-phase'), 'running');

    const iconEl = root.findByClass('agt-op-icon');
    assert.ok(iconEl);
    assert.ok(iconEl.innerHTML.includes('agt-op-svg agt-op-spin'), 'uses circular ring spinner indicator while running');
    const writesAfterInit = iconEl.innerHtmlWrites;

    // Live 1s tick must NOT rewrite iconEl.innerHTML or re-render list children (zero-allocation fast path)
    const listEl = root.findByClass('agt-op-list')!;
    let listReplaceCalls = 0;
    const origReplace = listEl.replaceChildren.bind(listEl);
    listEl.replaceChildren = (...nodes: Parameters<typeof origReplace>) => {
      listReplaceCalls += 1;
      origReplace(...nodes);
    };
    assert.ok(hooks.intervalCb, '1s tick timer started while running');
    hooks.intervalCb();
    hooks.intervalCb();
    assert.equal(iconEl.innerHtmlWrites, writesAfterInit);
    assert.equal(listReplaceCalls, 0, '1s tick fast path updates clock/duration in place without DOM churn');

    // Default shows last MAX_COLLAPSED_STEPS (5) steps + expand button
    const expandBtn = root.findByClass('agt-op-expand')!;
    assert.equal(listEl.children.length, MAX_COLLAPSED_STEPS);
    assert.equal(expandBtn.hidden, false);
    assert.equal(expandBtn.textContent, 'Show all 12 steps');
    assert.equal(root.findByClass('agt-op-title')?.textContent, 'Task Progress');
    assert.equal(root.getAttribute('data-expanded'), 'false');

    listEl.scrollHeight = 280;
    listEl.clientHeight = 144;
    expandBtn.click();
    assert.equal(listEl.children.length, 12);
    assert.equal(expandBtn.textContent, 'Show fewer steps');
    assert.equal(root.getAttribute('data-expanded'), 'true');
    assert.equal(listEl.scrollTop, 136);

    // Header collapse toggles smooth grid collapse container & collapsed summary
    const headBtn = root.findByClass('agt-op-head')!;
    const collapseEl = root.findByClass('agt-op-collapse')!;
    headBtn.click();
    assert.equal(root.getAttribute('data-collapsed'), 'true');
    assert.equal(collapseEl.getAttribute('aria-hidden'), 'true');
    assert.equal(headBtn.getAttribute('aria-expanded'), 'false');
    headBtn.click();
    assert.equal(root.getAttribute('data-collapsed'), 'false');
    assert.equal(collapseEl.getAttribute('aria-hidden'), 'false');
    assert.equal(headBtn.getAttribute('aria-expanded'), 'true');

    // Switch to native update_steps plan mode and verify progress bar + checklist + inline tool drawer
    currentState = {
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1000) } },
          {
            step: { case: 'generic', value: {} },
            status: 3,
            metadata: {
              executionId: 'e-plan',
              toolCall: {
                name: 'update_steps',
                argumentsJson: JSON.stringify({
                  steps: [
                    { title: '解析步骤清单', status: 'done' },
                    { title: '实现平滑进度条', status: 'done' },
                    { title: '运行单测验证', status: 'in_progress' },
                    { title: '输出结论', status: 'pending' },
                  ],
                }),
              },
              createdAt: ts(1000),
              completedAt: ts(1001),
            },
          },
          {
            step: { case: 'runCommand', value: { commandLine: 'pnpm test' } },
            status: 2,
            metadata: {
              executionId: 'e-plan',
              toolCall: { name: 'run_command' },
              createdAt: ts(1001),
              sourceTrajectoryStepInfo: { stepIndex: 2 },
            },
          },
        ],
      },
    };
    hooks.listener?.();
    // Underlying tools stay visible in main stream; update_steps drives active hero title without a plan drawer
    assert.equal(root.findByClass('agt-op-badge')?.textContent, '1');
    assert.equal(listEl.children.length, 1);
    assert.equal(root.findByClass('agt-op-plan-wrap'), null);
    assert.equal(root.findByClass('agt-op-footer'), null);
    assert.equal(root.findByClass('agt-op-status-title')?.textContent, '运行单测验证');

    // Transition to done stops 1s tick timer and crossfades icon without rewriting innerHTML
    currentState = {
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1000) } },
          {
            step: { case: 'generic', value: {} },
            status: 3,
            metadata: {
              executionId: 'e-live',
              toolCall: { name: 'tool_done' },
              createdAt: ts(1000),
              completedAt: ts(1002),
              sourceTrajectoryStepInfo: { stepIndex: 1 },
            },
          },
        ],
      },
    };
    hooks.listener?.();
    assert.equal(root.getAttribute('data-phase'), 'done');
    assert.equal(iconEl.getAttribute('data-phase'), 'done');
    assert.ok(iconEl.innerHTML.includes('polyline'), 'has checkmark layer ready for crossfade');
    assert.equal(iconEl.innerHtmlWrites, writesAfterInit, 'never rewrites icon innerHTML across phase changes');
    assert.equal(root.findByClass('agt-op-summary-text')?.textContent, 'Completed 0:02');
    assert.equal(hooks.intervalCb, null, '1s tick timer stops once idle');
    assert.ok(hooks.clearedIntervals > 0);

    // Dynamic setEnabled hides and re-mounts cleanly
    handle.setEnabled(false);
    assert.equal(handle.isEnabled(), false);
    assert.equal(
      scrollContainer.children.some((c) => c.id === OVERVIEW_PROGRESS_ID),
      false,
      'setEnabled(false) removes mounted section'
    );
    handle.setEnabled(true);
    assert.equal(handle.isEnabled(), true);
    assert.equal(
      scrollContainer.children.some((c) => c.id === OVERVIEW_PROGRESS_ID),
      true,
      'setEnabled(true) re-mounts section'
    );

    handle.dispose();
    assert.equal(
      scrollContainer.children.some((c) => c.id === OVERVIEW_PROGRESS_ID),
      false,
      'dispose removes mounted section'
    );
  } finally {
    Object.assign(globalThis, origGlobal);
  }
});

test('extractPlanProgress parses update_steps from args, argumentsJson, and cleared markdown fallback', () => {
  const fromMarkdown = extractPlanProgress([
    {
      step: {
        case: 'generic',
        value: {
          result: {
            stepRenderInfo: {
              markdown: [
                '- [x] 第一步',
                '- [>] 第二步',
                '- [-] 跳过步',
                '- [ ] 待办步',
                '- [!] 失败步',
              ].join('\n'),
            },
          },
        },
      },
      status: 5, // CLEARED — still recovers checklist from markdown
      metadata: { toolCall: { name: 'update_steps' } },
    },
  ]);

  assert.ok(fromMarkdown);
  assert.equal(fromMarkdown.totalCount, 5);
  assert.equal(fromMarkdown.completedCount, 2); // done + skipped
  assert.equal(fromMarkdown.pct, 40);
  assert.equal(fromMarkdown.activeTitle, '第二步');
  assert.deepEqual(
    fromMarkdown.items.map((x) => x.status),
    ['done', 'in_progress', 'skipped', 'pending', 'failed']
  );

  // Latest update_steps wins and duplicate titles get deterministic distinct keys
  const latestWins = extractPlanProgress([
    {
      step: { case: 'generic', value: { args: { steps: [{ title: 'Old', status: 'pending' }] } } },
      status: 3,
      metadata: { toolCall: { name: 'update_steps' } },
    },
    {
      step: {
        case: 'generic',
        value: {
          args: {
            steps: [
              { title: 'Verify', status: 'done' },
              { title: 'Verify', status: 'in_progress' },
            ],
          },
        },
      },
      status: 3,
      metadata: { toolCall: { name: 'update_steps' } },
    },
  ]);

  assert.ok(latestWins);
  assert.equal(latestWins.totalCount, 2);
  assert.equal(latestWins.completedCount, 1);
  assert.equal(latestWins.pct, 50);
  assert.deepEqual(
    latestWins.items.map((x) => x.key),
    ['verify', 'verify#2']
  );
});

test('mountOverviewProgress animates step shifts and smooth auto-scroll without fighting user scroll', () => {
  interface RecordedAnim {
    keyframes: Array<Record<string, unknown>>;
    options: Record<string, unknown>;
    cancelled: boolean;
  }

  class AnimEl {
    nodeType = 1;
    tagName: string;
    id = '';
    className = '';
    title = '';
    type = '';
    hidden = false;
    disabled = false;
    style: Record<string, string> = {};
    scrollTop = 0;
    scrollHeight = 0;
    clientHeight = 0;
    parentElement: AnimEl | null = null;
    children: AnimEl[] = [];
    attrs = new Map<string, string>();
    listeners = new Map<string, Array<(e?: unknown) => void>>();
    animations: RecordedAnim[] = [];
    private _text = '';
    private _html = '';

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }

    get isConnected(): boolean {
      let cur: AnimEl | null = this;
      while (cur) {
        if (cur === docBody) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    get textContent(): string {
      return this._text;
    }

    set textContent(v: string) {
      this._text = String(v ?? '');
    }

    get innerHTML(): string {
      return this._html;
    }

    set innerHTML(v: string) {
      this._html = String(v ?? '');
    }

    get lastElementChild(): AnimEl | null {
      return this.children.length > 0 ? this.children[this.children.length - 1] : null;
    }

    get nextElementSibling(): AnimEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentElement.children.length
        ? this.parentElement.children[idx + 1]
        : null;
    }

    get classList() {
      return {
        contains: (token: string) => this.className.split(/\s+/).includes(token),
      };
    }

    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }

    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
      if (k === 'class') this.className = String(v);
    }

    getBoundingClientRect(): { top: number } {
      if (!this.parentElement) return { top: 0 };
      const idx = this.parentElement.children.indexOf(this);
      return { top: Math.max(0, idx) * 24 - this.parentElement.scrollTop };
    }

    animate(keyframes: Array<Record<string, unknown>>, options: Record<string, unknown>) {
      const rec: RecordedAnim = { keyframes, options, cancelled: false };
      this.animations.push(rec);
      return {
        cancel: () => {
          rec.cancelled = true;
        },
      };
    }

    append(...nodes: AnimEl[]): void {
      for (const node of nodes) this.appendChild(node);
    }

    appendChild(child: AnimEl): AnimEl {
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    insertBefore(child: AnimEl, ref: AnimEl | null): AnimEl {
      if (!ref) return this.appendChild(child);
      if (child.parentElement) child.remove();
      const idx = this.children.indexOf(ref);
      child.parentElement = this;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }

    replaceChildren(...nodes: AnimEl[]): void {
      for (const old of this.children) old.parentElement = null;
      this.children = [];
      for (const node of nodes) this.appendChild(node);
    }

    remove(): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }

    addEventListener(type: string, fn: (e?: unknown) => void): void {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }

    removeEventListener(type: string, fn: (e?: unknown) => void): void {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    dispatch(type: string, event: unknown = {}): void {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }

    click(): void {
      this.dispatch('click');
    }

    findByClass(cls: string): AnimEl | null {
      if (this.className.split(/\s+/).includes(cls)) return this;
      for (const c of this.children) {
        const hit = c.findByClass(cls);
        if (hit) return hit;
      }
      return null;
    }
  }

  const docBody = new AnimEl('body');
  const overviewPanel = new AnimEl('div');
  overviewPanel.setAttribute('data-testid', 'overview-panel');
  overviewPanel.setAttribute('data-layout', 'cards');
  const scrollContainer = new AnimEl('div');
  scrollContainer.className = 'flex flex-col overflow-y-auto gap-2';
  scrollContainer.appendChild(new AnimEl('section'));
  overviewPanel.appendChild(scrollContainer);
  docBody.appendChild(overviewPanel);

  const origGlobal = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    MutationObserver: globalThis.MutationObserver,
    performance: globalThis.performance,
  };

  let fakeNow = 1000;
  let nextRafId = 1;
  const rafQueue = new Map<number, () => void>();

  const flushRaf = (advanceMs: number) => {
    fakeNow += advanceMs;
    const pending = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of pending) cb();
  };

  class FakeObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  const fakeWindow = {
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (cb: () => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeDocument = {
    body: docBody,
    hidden: false,
    createElement: (tag: string) => new AnimEl(tag),
    createElementNS: (_ns: string, tag: string) => new AnimEl(tag),
    getElementById: (id: string) => scrollContainer.children.find((c) => c.id === id) ?? null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  Object.assign(globalThis, {
    document: fakeDocument,
    window: fakeWindow,
    HTMLElement: AnimEl,
    MutationObserver: FakeObserver,
    performance: { now: () => fakeNow },
  });

  const makeSteps = (count: number) => ({
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1000) } },
        ...Array.from({ length: count }, (_, i) => ({
          step: { case: 'generic', value: {} },
          status: i === count - 1 ? 2 : 3,
          metadata: {
            executionId: 'e-anim',
            toolCall: { name: `tool_${i + 1}` },
            createdAt: ts(1000 + i),
            completedAt: i === count - 1 ? undefined : ts(1001 + i),
            sourceTrajectoryStepInfo: { stepIndex: i + 1 },
          },
        })),
      ],
    },
  });

  try {
    let currentState: Record<string, unknown> = makeSteps(6);
    const animHooks: { onChange: (() => void) | null } = { onChange: null };
    const provider = {
      getState: () => currentState,
      onDidChange: (cb: () => void) => {
        animHooks.onChange = cb;
        return () => {
          animHooks.onChange = null;
        };
      },
    };

    const handle = mountOverviewProgress(DEFAULT_CONFIG, {
      findPanel: () => overviewPanel as unknown as HTMLElement,
      resolveProvider: () => ({ conversationId: 'conv-anim', provider }),
    });

    const root = scrollContainer.children.find((c) => c.id === OVERVIEW_PROGRESS_ID)!;
    const listEl = root.findByClass('agt-op-list')!;
    const expandBtn = root.findByClass('agt-op-expand')!;
    assert.equal(listEl.children.length, MAX_COLLAPSED_STEPS);
    // Initial mount does not animate rows
    assert.equal(
      listEl.children.every((row) => row.animations.length === 0),
      true
    );

    // Adding step #7 in 5-item collapsed mode slides surviving rows up and fades in the new tail row
    currentState = makeSteps(7);
    animHooks.onChange?.();
    flushRaf(16);
    assert.equal(listEl.children.length, MAX_COLLAPSED_STEPS);
    const survivingRow = listEl.children[0];
    const newTailRow = listEl.children[MAX_COLLAPSED_STEPS - 1];
    assert.equal(survivingRow.animations.length, 1);
    assert.equal(survivingRow.animations[0].keyframes[0].transform, 'translateY(24px)');
    assert.equal(newTailRow.animations.length, 1);
    assert.equal(newTailRow.animations[0].keyframes[0].opacity, 0);

    // Expand all -> snaps cleanly to bottom
    listEl.scrollHeight = 280;
    listEl.clientHeight = 180;
    expandBtn.click();
    assert.equal(listEl.scrollTop, 100);

    // New step #8 arrives while expanded -> smoothly interpolates scrollTop over rAF frames
    currentState = makeSteps(8);
    listEl.scrollHeight = 340;
    animHooks.onChange?.();
    flushRaf(16); // executes scheduled syncAll() and starts scroll rAF
    assert.equal(listEl.scrollTop, 100, 'scroll rAF has not jumped immediately before first frame');

    flushRaf(80); // mid-flight frame
    const midTop = listEl.scrollTop;
    assert.ok(midTop > 100 && midTop < 160, `expected smooth midpoint between 100 and 160, got ${midTop}`);

    // Mid-flight scroll event does not falsely unpin auto-scroll
    listEl.dispatch('scroll');
    flushRaf(200); // final frame finishes at bottom
    assert.equal(listEl.scrollTop, 160);

    // New step #9 starts smooth scroll, but user wheel immediately interrupts and unpins
    currentState = makeSteps(9);
    listEl.scrollHeight = 420;
    animHooks.onChange?.();
    flushRaf(16);
    flushRaf(40);
    const interruptedTop = listEl.scrollTop;
    assert.ok(interruptedTop > 160 && interruptedTop < 240);

    listEl.dispatch('wheel');
    listEl.scrollTop = 40;
    listEl.dispatch('scroll');
    flushRaf(300);
    assert.equal(listEl.scrollTop, 40, 'user wheel scroll cancels auto-scroll and stays unpinned');

    handle.dispose();
  } finally {
    Object.assign(globalThis, origGlobal);
  }
});

test('extractTurnProgressSnapshot aligns with live host run status across thinking gaps, retries, subagents, queued input, and fullyIdle cleanup', () => {
  // 1. Fresh userInput with no model steps yet while host status=RUNNING -> shows Thinking and ticks from userInput createdAt
  const freshThinking = extractTurnProgressSnapshot(
    {
      status: 2,
      executorLoopStatus: 2,
      fullyIdle: false,
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1000) } },
        ],
      },
    },
    1006_000
  );
  assert.ok(freshThinking);
  assert.equal(freshThinking.phase, 'running');
  assert.equal(freshThinking.isActive, true);
  assert.equal(freshThinking.statusTitle, 'Thinking');
  assert.equal(freshThinking.toolCount, 0);
  assert.equal(freshThinking.elapsedMs, 6_000);

  // 2. Gap between finished tool calls while LLM plans next step (all steps DONE, status=RUNNING) -> stays running and carries latest step headline
  const gapLatestStep = extractTurnProgressSnapshot(
    {
      status: 2,
      executorLoopStatus: 2,
      fullyIdle: false,
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1100) } },
          {
            step: { case: 'generic', value: {} },
            status: 3,
            metadata: { executionId: 'e-gap', toolCall: { name: 'read_file' }, createdAt: ts(1100), completedAt: ts(1102) },
          },
          {
            step: { case: 'generic', value: {} },
            status: 3,
            metadata: { executionId: 'e-gap', toolCall: { name: 'read_file' }, createdAt: ts(1102), completedAt: ts(1103) },
          },
        ],
      },
    },
    1115_000
  );
  assert.ok(gapLatestStep);
  assert.equal(gapLatestStep.phase, 'running');
  assert.equal(gapLatestStep.isActive, true);
  assert.equal(gapLatestStep.statusTitle, 'Running');
  assert.equal(gapLatestStep.subtitle, 'read_file');
  assert.equal(gapLatestStep.elapsedMs, 15_000);

  // 3. Tool failed but agent loop is still RUNNING to recover -> stays running, not error
  const recoveringSnap = extractTurnProgressSnapshot(
    {
      status: 2,
      executorLoopStatus: 2,
      fullyIdle: false,
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1200) } },
          {
            step: { case: 'runCommand', value: { commandLine: 'bad-cmd' } },
            status: 7,
            error: { message: 'exit 1' },
            metadata: { executionId: 'e-rec', toolCall: { name: 'run_command' }, createdAt: ts(1200), completedAt: ts(1202) },
          },
        ],
      },
    },
    1205_000
  );
  assert.ok(recoveringSnap);
  assert.equal(recoveringSnap.phase, 'running');
  assert.equal(recoveringSnap.failedCount, 1);

  // 4. Host explicitly IDLE + fullyIdle=true overrides stale step status=2 (prevents stuck running / runaway clock)
  const staleStepIdle = extractTurnProgressSnapshot(
    {
      status: 1,
      executorLoopStatus: 1,
      fullyIdle: true,
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1300) } },
          {
            step: { case: 'generic', value: {} },
            status: 2,
            metadata: { executionId: 'e-stale', toolCall: { name: 'read_file' }, createdAt: ts(1300), completedAt: ts(1301) },
          },
        ],
      },
    },
    1400_000
  );
  assert.ok(staleStepIdle);
  assert.equal(staleStepIdle.phase, 'done');
  assert.equal(staleStepIdle.isActive, false);
  assert.equal(staleStepIdle.steps[0].state, 'done');
  assert.equal(staleStepIdle.steps[0].durationMs, 1_000);

  // 5. Canceling & modelRequest retry executionStatus
  const cancelingSnap = extractTurnProgressSnapshot(
    {
      status: 3,
      executorLoopStatus: 3,
      fullyIdle: false,
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1500) } },
        ],
      },
    },
    1503_000
  );
  assert.ok(cancelingSnap);
  assert.equal(cancelingSnap.phase, 'running');
  assert.equal(cancelingSnap.statusTitle, 'Stopping');

  const retrySnap = extractTurnProgressSnapshot(
    {
      status: 2,
      executorLoopStatus: 2,
      fullyIdle: false,
      executionStatus: {
        status: {
          case: 'modelRequest',
          value: { attempt: 1, maxAttempts: 3, retryAt: ts(1510) },
        },
      },
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1500) } },
        ],
      },
    },
    1504_200
  );
  assert.ok(retrySnap);
  assert.equal(retrySnap.phase, 'running');
  assert.equal(retrySnap.statusTitle, 'Retrying model in 6s (1/3)');

  const retrySnapZh = extractTurnProgressSnapshot(
    {
      status: 2,
      executorLoopStatus: 2,
      fullyIdle: false,
      executionStatus: {
        status: {
          case: 'modelRequest',
          value: { attempt: 1, maxAttempts: 3, retryAt: ts(1510) },
        },
      },
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1500) } },
        ],
      },
    },
    1504_200,
    { locale: 'zh' }
  );
  assert.equal(retrySnapZh?.statusTitle, '模型重试中 6s (1/3)');

  // 6. Active subagents / summary waitingSteps keep status accurate even when main loop is IDLE
  const subagentSnap = extractTurnProgressSnapshot(
    {
      status: 1,
      executorLoopStatus: 1,
      fullyIdle: false,
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1600) } },
          {
            step: { case: 'generic', value: {} },
            status: 3,
            metadata: { executionId: 'e-sub', toolCall: { name: 'invoke_subagent' }, createdAt: ts(1600), completedAt: ts(1601) },
          },
        ],
      },
    },
    1610_000,
    { liveSummary: { hasRunningSubagents: true, notFullyIdle: true } }
  );
  assert.ok(subagentSnap);
  assert.equal(subagentSnap.phase, 'running');
  assert.equal(subagentSnap.statusTitle, 'Subagent running');

  const summaryWaitingSnap = extractTurnProgressSnapshot(
    {
      status: 1,
      executorLoopStatus: 1,
      fullyIdle: false,
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1600) } },
        ],
      },
    },
    1612_000,
    {
      liveSummary: {
        waitingSteps: [
          {
            step: {
              step: { case: 'runCommand', value: { commandLine: 'pnpm publish' } },
              status: 9,
              metadata: { toolCall: { name: 'run_command' } },
            },
          },
        ],
      },
    }
  );
  assert.ok(summaryWaitingSnap);
  assert.equal(summaryWaitingSnap.phase, 'waiting');
  assert.equal(summaryWaitingSnap.subtitle, 'pnpm publish');

  // 7. Queued userInput (status=11) appended while current turn is still running must not wipe current turn steps
  const queuedInputSnap = extractTurnProgressSnapshot(
    {
      status: 2,
      executorLoopStatus: 2,
      fullyIdle: false,
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1700) } },
          {
            step: { case: 'runCommand', value: { commandLine: 'pnpm build' } },
            status: 2,
            metadata: { executionId: 'e-q', toolCall: { name: 'run_command' }, createdAt: ts(1701) },
          },
          { step: { case: 'userInput', value: {} }, status: 11, metadata: { createdAt: ts(1705) } },
        ],
      },
    },
    1708_000
  );
  assert.ok(queuedInputSnap);
  assert.equal(queuedInputSnap.phase, 'running');
  assert.equal(queuedInputSnap.toolCount, 1);
  assert.equal(queuedInputSnap.steps[0].label, 'pnpm build');
});

test('extractTurnProgressSnapshot populates step popover metadata and normalizes failed gerund labels', () => {
  const translator = createTextTranslator(BASE_ZH_CN_DICT);
  const state = {
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1_700_000_000) } },
        // 1. Failed read_file with Analyzing prefix -> must normalize to Analyze / 分析 (not 正在分析)
        {
          step: {
            case: 'generic',
            value: {
              args: { Path: '/Users/dev/project/tests/relaunch.test.ts' },
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Analyzing',
                  titleParts: [
                    { part: { case: 'file', value: { uri: 'file:///Users/dev/project/tests/relaunch.test.ts' } } },
                  ],
                },
              },
            },
          },
          status: 7,
          error: {
            userErrorMessage: 'ENOENT: Target file does not exist',
          },
          metadata: {
            executionId: 'e-pop',
            toolCall: { name: 'read_file' },
            createdAt: ts(1_700_000_001),
            completedAt: ts(1_700_000_002, 900_000_000),
            sourceTrajectoryStepInfo: { stepIndex: 1 },
          },
        },
        // 2. Command step with terminal contentBlock, ANSI output, cwd, exitCode
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Ran',
                  titleParts: [
                    { part: { case: 'text', value: 'check bridge target discovery and OS paths' } },
                  ],
                  contentBlocks: [
                    {
                      block: {
                        case: 'terminal',
                        value: {
                          command: 'node --test tests/bridge.test.ts',
                          cwd: '/Users/dev/antigravity-theme',
                          exitCode: 1,
                          output:
                            '\x1b[32m✔ line one\x1b[0m\n\n\x1b[31m✖ failed target discovery\x1b[0m\nℹ tests 4 | fail 1\n',
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
          status: 3,
          metadata: {
            executionId: 'e-pop',
            toolCall: { name: 'run_command' },
            createdAt: ts(1_700_000_003),
            completedAt: ts(1_700_000_004, 300_000_000),
            sourceTrajectoryStepInfo: { stepIndex: 2 },
          },
        },
        // 3. File edit with fileDiff diffStats + line range
        {
          step: {
            case: 'generic',
            value: {
              args: { StartLine: 651, EndLine: 708 },
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Edited',
                  titleParts: [
                    {
                      part: {
                        case: 'fileDiff',
                        value: {
                          uri: 'file:///Users/dev/antigravity-theme/src/shared/progress.ts',
                          diffStats: { additions: 24, deletions: 9 },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
          status: 3,
          metadata: {
            executionId: 'e-pop',
            toolCall: { name: 'edit_file' },
            createdAt: ts(1_700_000_005),
            completedAt: ts(1_700_000_005, 800_000_000),
            sourceTrajectoryStepInfo: { stepIndex: 3 },
          },
        },
        // 4. Waiting approval step
        {
          step: {
            case: 'runCommand',
            value: { commandLine: 'pnpm release --tag beta', cwd: '/Users/dev/antigravity-theme' },
          },
          status: 9,
          requestedInteraction: {
            interaction: {
              case: 'permission',
              value: { actionDescription: 'Publish prerelease artifacts' },
            },
          },
          metadata: {
            executionId: 'e-pop',
            toolCall: { name: 'run_command' },
            createdAt: ts(1_700_000_006),
            sourceTrajectoryStepInfo: { stepIndex: 4 },
          },
        },
      ],
    },
  };

  const enSnap = extractTurnProgressSnapshot(state, 1_700_000_010_000, { locale: 'en' });
  assert.ok(enSnap);
  assert.equal(enSnap.steps[0].label, 'Analyze relaunch.test.ts');
  assert.equal(enSnap.steps[0].popover.errorCode, 'ENOENT');
  assert.equal(enSnap.steps[0].popover.errorMessage, 'Target file does not exist');
  assert.equal(enSnap.steps[0].popover.filePath, 'tests/relaunch.test.ts');
  assert.equal(enSnap.steps[0].popover.toolName, 'read_file');

  assert.equal(enSnap.steps[1].popover.command, 'node --test tests/bridge.test.ts');
  assert.equal(enSnap.steps[1].popover.cwd, 'antigravity-theme');
  assert.equal(enSnap.steps[1].popover.exitCode, 1);
  assert.deepEqual(enSnap.steps[1].popover.outputLines, [
    '✖ failed target discovery',
    'ℹ tests 4 | fail 1',
  ]);

  assert.equal(enSnap.steps[2].popover.filePath, 'src/shared/progress.ts');
  assert.equal(enSnap.steps[2].popover.lineRange, '651–708');
  assert.equal(enSnap.steps[2].popover.diffAdded, 24);
  assert.equal(enSnap.steps[2].popover.diffRemoved, 9);

  assert.equal(enSnap.steps[3].popover.command, 'pnpm release --tag beta');
  assert.equal(enSnap.steps[3].popover.note, 'Publish prerelease artifacts');

  const zhSnap = extractTurnProgressSnapshot(state, 1_700_000_010_000, { locale: 'zh', translator });
  assert.ok(zhSnap);
  assert.equal(zhSnap.steps[0].label, '分析 relaunch.test.ts');
  assert.ok(!zhSnap.steps[0].label.startsWith('正在'), 'failed step must not keep progressive prefix');

  assert.deepEqual(splitCompactFilePath('src/shared/progress.ts'), {
    dir: 'src/shared/',
    file: 'progress.ts',
  });
  assert.deepEqual(splitCompactFilePath('README.md'), { dir: '', file: 'README.md' });
  assert.match(formatProgressClockTime(1_700_000_001_000), /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(formatProgressClockTime(null), '');
});

test('extractTurnProgressSnapshot extracts underlying ReAct rounds, cache drops, retries, checkpoints, and lazy node details', () => {
  const rawState = {
    backgroundCommands: [{ id: 'bg-1' }],
    activeHook: { hookName: 'pre_edit' },
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(2_000_000_000) } },
        // Round 1: high cache hit (90%), dispatches 2 parallel tools
        {
          step: { case: 'plannerResponse', value: {} },
          status: 3,
          metadata: {
            executionId: 'e-trace',
            createdAt: ts(2_000_000_000),
            viewableAt: ts(2_000_000_001, 200_000_000),
            finishedGeneratingAt: ts(2_000_000_006, 200_000_000),
            modelLabel: 'Gemini 4 (High)',
            modelUsage: {
              inputTokens: 10_000,
              cacheReadTokens: 90_000,
              cacheWriteTokens: 0,
              outputTokens: 500,
              thinkingOutputTokens: 300,
              responseOutputTokens: 200,
            },
            sourceTrajectoryStepInfo: { stepIndex: 10 },
          },
        },
        {
          step: { case: 'generic', value: { args: { Path: '/repo/src/a.ts', StartLine: 1, EndLine: 40 } } },
          status: 3,
          metadata: {
            executionId: 'e-trace',
            toolCall: { name: 'read_file' },
            createdAt: ts(2_000_000_006),
            startedAt: ts(2_000_000_006, 200_000_000),
            completedAt: ts(2_000_000_008),
            sourceTrajectoryStepInfo: { stepIndex: 11 },
          },
        },
        {
          step: { case: 'generic', value: { args: { Path: '/repo/src/b.ts' } } },
          status: 3,
          metadata: {
            executionId: 'e-trace',
            toolCall: { name: 'read_file' },
            createdAt: ts(2_000_000_006, 100_000_000),
            startedAt: ts(2_000_000_006, 200_000_000),
            completedAt: ts(2_000_000_007, 500_000_000),
            sourceTrajectoryStepInfo: { stepIndex: 12 },
          },
        },
        // Checkpoint compaction divider
        {
          step: { case: 'checkpoint', value: { summary: 'Compacted context summary' } },
          status: 3,
          metadata: {
            executionId: 'e-trace',
            createdAt: ts(2_000_000_008),
            completedAt: ts(2_000_000_011),
            sourceTrajectoryStepInfo: { stepIndex: 13 },
          },
        },
        // Round 2: cache drop (90% -> 30%) + 1 silent retry
        {
          step: { case: 'plannerResponse', value: {} },
          status: 3,
          metadata: {
            executionId: 'e-trace',
            createdAt: ts(2_000_000_011),
            viewableAt: ts(2_000_000_014),
            finishedGeneratingAt: ts(2_000_000_018),
            modelLabel: 'Gemini 4',
            retryInfos: [{ error: '429' }, { usage: { outputTokens: 400 } }],
            modelUsage: {
              inputTokens: 70_000,
              cacheReadTokens: 30_000,
              cacheWriteTokens: 0,
              outputTokens: 400,
              thinkingOutputTokens: 250,
              responseOutputTokens: 150,
            },
            sourceTrajectoryStepInfo: { stepIndex: 14 },
          },
        },
        {
          step: {
            case: 'runCommand',
            value: {
              commandLine: 'pnpm typecheck',
              cwd: '/repo/antigravity-theme',
              exitCode: 0,
              combinedOutput: { full: '\x1b[32mok\x1b[0m\nline 2\nline 3' },
            },
          },
          status: 3,
          metadata: {
            executionId: 'e-trace',
            toolCall: { name: 'run_command', argumentsJson: '{"CommandLine":"pnpm typecheck"}' },
            createdAt: ts(2_000_000_018),
            startedAt: ts(2_000_000_018, 300_000_000),
            completedAt: ts(2_000_000_021),
            sourceTrajectoryStepInfo: { stepIndex: 15 },
          },
        },
      ],
    },
  };

  const snap = extractTurnProgressSnapshot(rawState, 2_000_000_022_000, { locale: 'zh' });
  assert.ok(snap);
  assert.equal(snap.roundCount, 2);
  assert.equal(snap.toolCount, 3);
  assert.equal(snap.signals.compactionCount, 1);
  assert.equal(snap.signals.retryCount, 1);
  assert.deepEqual(snap.signals.retryRoundIds, ['round-14']);
  assert.deepEqual(snap.signals.retryRoundNumbers, [2]);
  assert.equal(snap.signals.backgroundCount, 1);
  // Post-checkpoint compaction rebuild is expected and denoised from top summary alerts.
  assert.equal(snap.signals.cacheDrop, null);
  assert.equal(snap.signals.cacheDropRoundId, null);
  assert.deepEqual(snap.signals.cacheDropRoundIds, []);

  // Parallel tools (step 11 & 12) overlap in [6.2s, 8.0s] -> merged toolMs must be ~4.5s, never double-counted
  assert.equal(snap.timing.llmMs, 13_200);
  assert.equal(snap.timing.toolMs, 4_500);
  assert.equal(snap.timing.waitMs, 3_000);
  assert.equal(snap.timing.waitKind, 'compacting');

  const round1 = snap.timeline.find((e) => e.kind === 'round' && e.id === 'round-10');
  assert.ok(round1 && round1.kind === 'round');
  assert.equal(round1.round.parallelCount, 2);
  assert.equal(round1.round.cacheHitPct, 90);
  assert.equal(round1.round.cacheDrop, null);

  const round2 = snap.timeline.find((e) => e.kind === 'round' && e.id === 'round-14');
  assert.ok(round2 && round2.kind === 'round');
  assert.equal(round2.round.cacheDrop?.prevPct, 90);
  assert.equal(round2.round.cacheDrop?.currPct, 30);
  assert.equal(round2.round.cacheDrop?.reason, 'compacted');
  assert.equal(round2.round.cacheDrop?.expected, true);
  assert.equal(round2.round.retryCount, 1);

  const cp = snap.timeline.find((e) => e.kind === 'sys' && e.id === 'sys-13');
  assert.ok(cp && cp.kind === 'sys');
  assert.equal(cp.event.kind, 'checkpoint');
  assert.equal(cp.event.durationMs, 3_000);

  // includeTrace: false fast path for pet skips timeline construction
  const petFast = extractTurnProgressSnapshot(rawState, 2_000_000_022_000, { includeTrace: false });
  assert.ok(petFast);
  assert.equal(petFast.timeline.length, 0);
  assert.equal(petFast.roundCount, 0);
  assert.equal(petFast.toolCount, 3);

  // Lazy per-node detail extraction
  const r2Detail = extractProgressNodeDetail(rawState, 'round-14', { locale: 'zh' });
  assert.ok(r2Detail);
  assert.equal(r2Detail.kind, 'round');
  assert.match(r2Detail.warnNote, /上下文压缩重建/);
  assert.match(r2Detail.warnNote, /90%.*30%/);
  assert.match(r2Detail.warnNote, /静默重试 1 次/);
  assert.match(r2Detail.warnEvidence ?? '', /总上下文 100K → 100K/);
  assert.ok(!(r2Detail.warnEvidence ?? '').includes('·'));
  assert.ok(r2Detail.summaryLines[0].includes('首字延迟'));
  assert.ok(!r2Detail.summaryLines.join(' ').includes('TTFT'));
  assert.ok(!r2Detail.summaryLines.join(' ').includes('·'));

  const cmdDetail = extractProgressNodeDetail(rawState, 'step-15', { locale: 'zh' });
  assert.ok(cmdDetail);
  assert.equal(cmdDetail.kind, 'step');
  assert.match(cmdDetail.timingMeta, /exit 0/);
  assert.match(cmdDetail.timingMeta, /排队 0\.3s/);
  assert.match(cmdDetail.timingMeta, /执行 2\.7s/);
  assert.match(cmdDetail.outputText, /pnpm typecheck/);
  assert.match(cmdDetail.outputText, /line 3/);
  assert.ok(!cmdDetail.outputText.includes('\x1b['), 'ANSI stripped from detail output');
  assert.match(cmdDetail.argsJson, /"CommandLine": "pnpm typecheck"/);
});

test('mountOverviewProgress lazily mounts left-side floating hover card with hover bridge, pin, tabs, and clean teardown', () => {
  class MiniEl {
    nodeType = 1;
    tagName: string;
    id = '';
    className = '';
    title = '';
    type = '';
    hidden = false;
    disabled = false;
    style: Record<string, string> = {};
    scrollTop = 0;
    scrollHeight = 0;
    clientHeight = 0;
    parentElement: MiniEl | null = null;
    children: MiniEl[] = [];
    attrs = new Map<string, string>();
    listeners = new Map<string, Array<(e?: unknown) => void>>();
    private _text = '';
    private _html = '';

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }

    get isConnected(): boolean {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur === docBody) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    get textContent(): string {
      return this._text;
    }

    set textContent(v: string) {
      this._text = String(v ?? '');
    }

    get innerHTML(): string {
      return this._html;
    }

    set innerHTML(v: string) {
      this._html = String(v ?? '');
    }

    get lastElementChild(): MiniEl | null {
      return this.children.length > 0 ? this.children[this.children.length - 1] : null;
    }

    get nextElementSibling(): MiniEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentElement.children.length
        ? this.parentElement.children[idx + 1]
        : null;
    }

    get classList() {
      return {
        contains: (token: string) => this.className.split(/\s+/).includes(token),
      };
    }

    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }

    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
      if (k === 'class') this.className = String(v);
    }

    append(...nodes: MiniEl[]): void {
      for (const node of nodes) this.appendChild(node);
    }

    appendChild(child: MiniEl): MiniEl {
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    insertBefore(child: MiniEl, ref: MiniEl | null): MiniEl {
      if (!ref) return this.appendChild(child);
      if (child.parentElement) child.remove();
      const idx = this.children.indexOf(ref);
      child.parentElement = this;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }

    replaceChildren(...nodes: MiniEl[]): void {
      for (const old of this.children) old.parentElement = null;
      this.children = [];
      for (const node of nodes) this.appendChild(node);
    }

    remove(): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }

    addEventListener(type: string, fn: (e?: unknown) => void): void {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }

    removeEventListener(type: string, fn: (e?: unknown) => void): void {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    dispatch(type: string, event: Record<string, unknown> = {}): void {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }

    findByClass(cls: string): MiniEl | null {
      if (this.className.split(/\s+/).includes(cls)) return this;
      for (const c of this.children) {
        const hit = c.findByClass(cls);
        if (hit) return hit;
      }
      return null;
    }

    findByAttr(attr: string, val: string): MiniEl | null {
      if (this.getAttribute(attr) === val) return this;
      for (const c of this.children) {
        const hit = c.findByAttr(attr, val);
        if (hit) return hit;
      }
      return null;
    }

    collectText(): string {
      if (this.hidden) return '';
      const self = this._text;
      const kids = this.children.map((c) => c.collectText()).filter(Boolean);
      return [self, ...kids].filter(Boolean).join(' ');
    }
  }

  const docBody = new MiniEl('body');
  const overviewPanel = new MiniEl('div');
  overviewPanel.setAttribute('data-testid', 'overview-panel');
  const scrollContainer = new MiniEl('div');
  scrollContainer.className = 'flex flex-col overflow-y-auto gap-2';
  overviewPanel.appendChild(scrollContainer);
  docBody.appendChild(overviewPanel);

  const origGlobal = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    MutationObserver: globalThis.MutationObserver,
  };

  class FakeObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  const pendingTimers = new Map<number, () => void>();
  let nextTimerId = 1;
  const flushTimers = () => {
    const entries = Array.from(pendingTimers.entries());
    pendingTimers.clear();
    for (const [, cb] of entries) cb();
  };
  const docListeners = new Map<string, Array<(e?: unknown) => void>>();
  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout: (cb: () => void) => {
      const id = nextTimerId++;
      pendingTimers.set(id, cb);
      return id;
    },
    clearTimeout: (id: number) => {
      pendingTimers.delete(id);
    },
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeDocument = {
    body: docBody,
    hidden: false,
    createElement: (tag: string) => new MiniEl(tag),
    createElementNS: (_ns: string, tag: string) => new MiniEl(tag),
    getElementById: (id: string) =>
      docBody.children.find((c) => c.id === id) ??
      scrollContainer.children.find((c) => c.id === id) ??
      null,
    addEventListener: (type: string, fn: (e?: unknown) => void) => {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (e?: unknown) => void) => {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };
  const dispatchDoc = (type: string, ev: Record<string, unknown>) => {
    for (const fn of [...(docListeners.get(type) ?? [])]) fn(ev);
  };

  Object.assign(globalThis, {
    document: fakeDocument,
    window: fakeWindow,
    HTMLElement: MiniEl,
    MutationObserver: FakeObserver,
  });

  try {
    const state = {
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1_700_000_000) } },
          {
            step: { case: 'plannerResponse', value: {} },
            status: 3,
            metadata: {
              executionId: 'e-h',
              createdAt: ts(1_700_000_000),
              viewableAt: ts(1_700_000_001),
              finishedGeneratingAt: ts(1_700_000_003),
              modelLabel: 'Gemini 4',
              modelUsage: { inputTokens: 12_000, cacheReadTokens: 8_000, outputTokens: 200 },
              sourceTrajectoryStepInfo: { stepIndex: 1 },
            },
          },
          {
            step: {
              case: 'runCommand',
              value: {
                commandLine: 'pnpm test',
                cwd: '/repo/antigravity-theme',
                exitCode: 1,
                combinedOutput: { full: '✖ failed case' },
              },
            },
            status: 7,
            error: { userErrorMessage: 'ERR_FAIL: suite failed' },
            metadata: {
              executionId: 'e-h',
              toolCall: { name: 'run_command', argumentsJson: '{"CommandLine":"pnpm test"}' },
              createdAt: ts(1_700_000_003),
              completedAt: ts(1_700_000_005),
              sourceTrajectoryStepInfo: { stepIndex: 2 },
            },
          },
        ],
      },
    };

    const provider: AgentStateProvider = { getState: () => state };
    const handle = mountOverviewProgress({ ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: false } }, {
      findPanel: () => overviewPanel as unknown as HTMLElement,
      resolveProvider: () => ({ conversationId: 'conv-inline', provider }),
    });

    const root = scrollContainer.children.find((c) => c.id === OVERVIEW_PROGRESS_ID)!;
    assert.ok(root);
    assert.equal(docBody.children.length, 1, 'mounts zero idle body portals');
    assert.equal(root.findByClass('agt-op-badge')?.textContent, '1R 1T');
    const splitEl = root.findByClass('agt-op-split')!;
    assert.equal(splitEl.hidden, true, 'normal turns without anomaly signals hide the signal strip');

    const listEl = root.findByClass('agt-op-list')!;
    assert.equal(listEl.children.length, 2, 'renders round row + indented tool step row');
    const roundRow = listEl.findByAttr('data-node-id', 'round-1')!;
    const stepRow = listEl.findByAttr('data-node-id', 'step-2')!;
    assert.equal(stepRow.getAttribute('data-indented'), 'true');

    // Hover round row -> debounced preview lazily mounts #agt-op-card without reflowing listEl
    listEl.dispatch('mouseover', { target: roundRow });
    assert.equal(docBody.children.length, 1, 'waits for hover debounce before mounting card');
    flushTimers();
    assert.equal(listEl.children.length, 2, 'list stays 2 rows with zero inline reflow');
    const cardEl = docBody.children.find((c) => c.id === PROGRESS_CARD_ID)!;
    assert.ok(cardEl, 'lazily mounts #agt-op-card to document.body');
    assert.equal(cardEl.getAttribute('data-pinned'), 'false');
    assert.equal(roundRow.getAttribute('data-card-active'), 'true');
    assert.match(cardEl.collectText(), /TTFT 1\.0s/);
    assert.match(cardEl.collectText(), /Gemini 4/);

    // Hover bridge: leaving list then entering card cancels close; leaving card removes portal
    listEl.dispatch('mouseleave', {});
    cardEl.dispatch('mouseenter', {});
    flushTimers();
    assert.equal(cardEl.parentElement, docBody, 'hover bridge keeps card open when pointer enters card');
    cardEl.dispatch('mouseleave', {});
    flushTimers();
    assert.equal(docBody.children.length, 1, 'removes #agt-op-card cleanly after leaving card');

    // Click tool row -> pins floating card on tool step with error + output
    listEl.dispatch('click', { target: stepRow });
    assert.equal(listEl.children.length, 2);
    assert.equal(docBody.children.length, 2);
    assert.equal(cardEl.getAttribute('data-pinned'), 'true');
    assert.equal(roundRow.getAttribute('aria-expanded'), 'false');
    assert.equal(stepRow.getAttribute('aria-expanded'), 'true');
    assert.equal(stepRow.getAttribute('data-card-pinned'), 'true');
    assert.match(cardEl.collectText(), /ERR_FAIL/);
    assert.match(cardEl.collectText(), /failed case/);

    // Switch Args / Output tabs inside floating card
    const argsTab = cardEl.findByAttr('data-agt-detail-act', 'tab-args')!;
    const outTab = cardEl.findByAttr('data-agt-detail-act', 'tab-output')!;
    cardEl.dispatch('click', { target: argsTab });
    assert.match(cardEl.collectText(), /"CommandLine": "pnpm test"/);
    cardEl.dispatch('click', { target: outTab });
    assert.match(cardEl.collectText(), /failed case/);

    // Escape closes pinned card cleanly and removes portal
    dispatchDoc('keydown', { key: 'Escape' });
    assert.equal(docBody.children.length, 1);
    assert.equal(stepRow.getAttribute('aria-expanded'), 'false');

    // Click row to pin again, then click same row to unpin
    listEl.dispatch('click', { target: stepRow });
    assert.equal(docBody.children.length, 2);
    listEl.dispatch('click', { target: stepRow });
    assert.equal(docBody.children.length, 1);
    assert.equal(stepRow.getAttribute('data-card-pinned'), 'false');

    handle.dispose();
  } finally {
    Object.assign(globalThis, origGlobal);
  }
});

test('extractTurnProgressSnapshot classifies cache drop causes, excludes input dilution, and denoises expected rebuilds', () => {
  const mkRound = (
    idx: number,
    createdSec: number,
    finishedSec: number,
    modelLabel: string,
    usage: { inputTokens: number; cacheReadTokens: number; cacheWriteTokens?: number; outputTokens?: number },
    retryInfos?: unknown[]
  ) => ({
    step: { case: 'plannerResponse', value: {} },
    status: 3,
    metadata: {
      executionId: 'e-causes',
      createdAt: ts(createdSec),
      viewableAt: ts(createdSec + 1),
      finishedGeneratingAt: ts(finishedSec),
      modelLabel,
      ...(retryInfos ? { retryInfos } : {}),
      modelUsage: { outputTokens: 200, cacheWriteTokens: 0, ...usage },
      sourceTrajectoryStepInfo: { stepIndex: idx },
    },
  });

  const rawState = {
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(2_000_000_000) } },
        // R1: baseline 94% on Gemini 4 Neon (High)
        mkRound(1, 2_000_000_000, 2_000_000_004, 'Gemini 4 Neon (High)', { inputTokens: 5_000, cacheReadTokens: 80_000 }),
        {
          step: { case: 'generic', value: { args: { Path: '/repo/src/a.ts' } } },
          status: 3,
          metadata: {
            executionId: 'e-causes',
            toolCall: { name: 'read_file' },
            createdAt: ts(2_000_000_004),
            completedAt: ts(2_000_000_005),
            sourceTrajectoryStepInfo: { stepIndex: 101 },
          },
        },
        // R2: input dilution (cacheRead 80K -> 82K, added 60K input -> 57%), NOT a cache drop
        mkRound(2, 2_000_000_006, 2_000_000_010, 'Gemini 4 Neon', { inputTokens: 63_000, cacheReadTokens: 82_000 }),
        // R3: back to 98%
        mkRound(3, 2_000_000_012, 2_000_000_016, 'Gemini 4 Neon', { inputTokens: 3_000, cacheReadTokens: 147_000 }),
        // R4: model switched (Neon -> Hydrogen) -> expected rebuild, denoised from top signals
        mkRound(4, 2_000_000_020, 2_000_000_026, 'Gemini 4 Hydrogen', { inputTokens: 155_000, cacheReadTokens: 0 }),
        // R5: warm again at 98% on Hydrogen
        mkRound(5, 2_000_000_028, 2_000_000_032, 'Gemini 4 Hydrogen', { inputTokens: 3_000, cacheReadTokens: 155_000 }),
        // R6: TTL expired (+360s gap) -> unexpected drop #1
        mkRound(6, 2_000_000_392, 2_000_000_400, 'Gemini 4 Hydrogen', { inputTokens: 160_000, cacheReadTokens: 0 }),
        // R7: warm again at 99%
        mkRound(7, 2_000_000_402, 2_000_000_406, 'Gemini 4 Hydrogen', { inputTokens: 2_000, cacheReadTokens: 162_000 }),
        // R8: ephemeral/system message inserted + partial prefix kept (26K) -> unexpected drop #2 (prefix_changed)
        { step: { case: 'ephemeralMessage', value: {} }, status: 3, metadata: { createdAt: ts(2_000_000_408) } },
        mkRound(8, 2_000_000_410, 2_000_000_418, 'Gemini 4 Hydrogen', { inputTokens: 140_000, cacheReadTokens: 26_000 }),
        // R9: warm again at 99%
        mkRound(9, 2_000_000_420, 2_000_000_424, 'Gemini 4 Hydrogen', { inputTokens: 2_000, cacheReadTokens: 168_000 }),
        // R10: retried miss -> unexpected drop #3 (retried)
        mkRound(
          10,
          2_000_000_428,
          2_000_000_436,
          'Gemini 4 Hydrogen',
          { inputTokens: 172_000, cacheReadTokens: 0 },
          [{ error: '503' }, { usage: { outputTokens: 200 } }]
        ),
        // R11: warm again at 99%
        mkRound(11, 2_000_000_440, 2_000_000_444, 'Gemini 4 Hydrogen', { inputTokens: 2_000, cacheReadTokens: 174_000 }),
        // R12: same model, short gap (6s), no compaction/retry/system msg, cacheRead = 0 -> unexpected drop #4 (server_miss)
        mkRound(12, 2_000_000_450, 2_000_000_460, 'Gemini 4 Hydrogen', { inputTokens: 178_000, cacheReadTokens: 0 }),
      ],
    },
  };

  const snap = extractTurnProgressSnapshot(rawState, 2_000_000_465_000, { locale: 'zh' });
  assert.ok(snap);
  const byId = (id: string) => {
    const found = snap.timeline.find((e) => e.kind === 'round' && e.id === id);
    assert.ok(found && found.kind === 'round', `missing ${id}`);
    return found.round;
  };

  assert.equal(byId('round-2').cacheDrop, null, 'input dilution must not flag cacheDrop');
  const d2 = extractProgressNodeDetail(rawState, 'round-2', { locale: 'zh' });
  assert.equal(d2?.warnTone, 'muted');
  assert.match(d2?.warnNote ?? '', /前缀未失效/);

  assert.equal(byId('round-4').cacheDrop?.reason, 'model_switched');
  assert.equal(byId('round-4').cacheDrop?.expected, true);
  const d4 = extractProgressNodeDetail(rawState, 'round-4', { locale: 'zh' });
  assert.equal(d4?.warnTone, 'muted');
  assert.match(d4?.warnNote ?? '', /Gemini 4 Neon → Gemini 4 Hydrogen/);

  assert.equal(byId('round-6').cacheDrop?.reason, 'ttl_expired');
  assert.equal(byId('round-8').cacheDrop?.reason, 'prefix_changed');
  assert.equal(byId('round-10').cacheDrop?.reason, 'retried');
  assert.equal(byId('round-12').cacheDrop?.reason, 'server_miss');

  assert.deepEqual(snap.signals.cacheDropRoundIds, ['round-6', 'round-8', 'round-10', 'round-12']);
  assert.deepEqual(snap.signals.cacheDropRoundNumbers, [6, 8, 10, 12]);
  assert.equal(snap.signals.cacheDropRoundId, 'round-12');
  assert.equal(snap.signals.cacheDrop?.reason, 'server_miss');
  assert.deepEqual(snap.signals.retryRoundIds, ['round-10']);

  const d12 = extractProgressNodeDetail(rawState, 'round-12', { locale: 'zh' });
  assert.equal(d12?.warnTone, 'warn');
  assert.match(d12?.warnNote ?? '', /服务端未命中/);
  assert.match(d12?.warnEvidence ?? '', /无压缩\/切模型/);
  assert.ok(!(d12?.warnEvidence ?? '').includes('·'));
});

test('mountOverviewProgress cycles multi-drop top links, locates folded rounds inside listEl, and restores bottom pin', () => {
  class LocMiniEl {
    tagName: string;
    id = '';
    className = '';
    title = '';
    hidden = false;
    disabled = false;
    type = '';
    scrollTop = 0;
    scrollHeight = 520;
    clientHeight = 210;
    offsetTop = 0;
    style: Record<string, string> = {};
    attrs = new Map<string, string>();
    children: LocMiniEl[] = [];
    parentElement: LocMiniEl | null = null;
    listeners = new Map<string, Array<(e?: unknown) => void>>();
    classList = {
      contains: (c: string) => this.className.split(/\s+/).includes(c),
    };
    private _text = '';

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }

    get isConnected(): boolean {
      let cur: LocMiniEl | null = this;
      while (cur.parentElement) cur = cur.parentElement;
      return cur.tagName === 'BODY';
    }

    get textContent(): string {
      return this._text;
    }

    set textContent(v: string) {
      this._text = String(v ?? '');
    }

    set innerHTML(_v: string) {}

    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
      if (k === 'class') this.className = String(v);
      if (k === 'id') this.id = String(v);
    }

    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }

    appendChild(child: LocMiniEl): LocMiniEl {
      if (child.parentElement) {
        const idx = child.parentElement.children.indexOf(child);
        if (idx >= 0) child.parentElement.children.splice(idx, 1);
      }
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    append(...nodes: LocMiniEl[]): void {
      for (const n of nodes) this.appendChild(n);
    }

    replaceChildren(...nodes: LocMiniEl[]): void {
      for (const c of this.children) c.parentElement = null;
      this.children = [];
      for (let i = 0; i < nodes.length; i += 1) {
        nodes[i].offsetTop = i * 32;
        this.appendChild(nodes[i]);
      }
    }

    remove(): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }

    scrollTo(opts: { top?: number }): void {
      if (typeof opts?.top === 'number') this.scrollTop = opts.top;
    }

    addEventListener(type: string, fn: (e?: unknown) => void): void {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }

    removeEventListener(type: string, fn: (e?: unknown) => void): void {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    dispatch(type: string, event: Record<string, unknown> = {}): void {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }

    findByClass(cls: string): LocMiniEl | null {
      if (this.className.split(/\s+/).includes(cls)) return this;
      for (const c of this.children) {
        const hit = c.findByClass(cls);
        if (hit) return hit;
      }
      return null;
    }

    findByAttr(attr: string, val: string): LocMiniEl | null {
      if (this.getAttribute(attr) === val) return this;
      for (const c of this.children) {
        const hit = c.findByAttr(attr, val);
        if (hit) return hit;
      }
      return null;
    }

    collectText(): string {
      if (this.hidden) return '';
      const kids = this.children.map((c) => c.collectText()).filter(Boolean);
      return [this._text, ...kids].filter(Boolean).join(' ');
    }
  }

  const docBody = new LocMiniEl('body');
  const overviewPanel = new LocMiniEl('div');
  overviewPanel.setAttribute('data-testid', 'overview-panel');
  const scrollContainer = new LocMiniEl('div');
  scrollContainer.className = 'flex flex-col overflow-y-auto gap-2';
  overviewPanel.appendChild(scrollContainer);
  docBody.appendChild(overviewPanel);

  const origGlobal = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    MutationObserver: globalThis.MutationObserver,
  };

  class FakeObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  const timers: Array<() => void> = [];
  const fakeWindow = {
    setTimeout: (cb: () => void) => {
      timers.push(cb);
      return timers.length;
    },
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeDocument = {
    body: docBody,
    hidden: false,
    createElement: (tag: string) => new LocMiniEl(tag),
    createElementNS: (_ns: string, tag: string) => new LocMiniEl(tag),
    getElementById: (id: string) =>
      docBody.children.find((c) => c.id === id) ??
      scrollContainer.children.find((c) => c.id === id) ??
      null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  Object.assign(globalThis, {
    document: fakeDocument,
    window: fakeWindow,
    HTMLElement: LocMiniEl,
    MutationObserver: FakeObserver,
  });

  try {
    const mkPlanner = (idx: number, sec: number, inputTokens: number, cacheReadTokens: number, modelLabel = 'Gemini 4 Neon') => ({
      step: { case: 'plannerResponse', value: {} },
      status: 3,
      metadata: {
        executionId: 'e-loc',
        createdAt: ts(sec),
        viewableAt: ts(sec + 1),
        finishedGeneratingAt: ts(sec + 3),
        modelLabel,
        modelUsage: { inputTokens, cacheReadTokens, cacheWriteTokens: 0, outputTokens: 200 },
        sourceTrajectoryStepInfo: { stepIndex: idx },
      },
    });
    const mkTool = (idx: number, sec: number, pathName: string) => ({
      step: { case: 'generic', value: { args: { Path: `/repo/${pathName}` } } },
      status: 3,
      metadata: {
        executionId: 'e-loc',
        toolCall: { name: 'read_file' },
        createdAt: ts(sec),
        completedAt: ts(sec + 1),
        sourceTrajectoryStepInfo: { stepIndex: idx },
      },
    });

    // 7 tool steps so earlier rounds (R1..R2) are folded by default behind MAX_COLLAPSED_STEPS=5
    const state = {
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1_700_000_000) } },
          mkPlanner(1, 1_700_000_000, 2_000, 148_000),
          mkTool(2, 1_700_000_003, 'a.ts'),
          // R2: TTL expired (+360s) -> drop #1 (folded initially)
          mkPlanner(3, 1_700_000_363, 152_000, 0),
          mkTool(4, 1_700_000_366, 'b.ts'),
          // R3: warm 99%
          mkPlanner(5, 1_700_000_368, 2_000, 154_000),
          mkTool(6, 1_700_000_371, 'c.ts'),
          // R4: model switched (expected -> denoised from top button)
          mkPlanner(7, 1_700_000_374, 160_000, 0, 'Gemini 4 Hydrogen'),
          mkTool(8, 1_700_000_377, 'd.ts'),
          // R5: warm 99%
          mkPlanner(9, 1_700_000_380, 2_000, 162_000, 'Gemini 4 Hydrogen'),
          mkTool(10, 1_700_000_383, 'e.ts'),
          // R6: server miss -> drop #2
          mkPlanner(11, 1_700_000_386, 166_000, 0, 'Gemini 4 Hydrogen'),
          mkTool(12, 1_700_000_389, 'f.ts'),
          mkTool(13, 1_700_000_391, 'g.ts'),
        ],
      },
    };

    const provider: AgentStateProvider = { getState: () => state };
    const handle = mountOverviewProgress({ ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } }, {
      findPanel: () => overviewPanel as unknown as HTMLElement,
      resolveProvider: () => ({ conversationId: 'conv-loc', provider }),
    });

    const root = scrollContainer.children.find((c) => c.id === OVERVIEW_PROGRESS_ID)!;
    const splitLine = root.findByClass('agt-op-split-line')!;
    const listWrap = root.findByClass('agt-op-list-wrap')!;
    const listEl = root.findByClass('agt-op-list')!;
    const backBottomBtn = root.findByClass('agt-op-back-bottom')!;
    assert.equal(backBottomBtn.parentElement, listWrap, 'back-to-bottom overlays listWrap without altering listBar height');

    // Initially collapsed: round-3 (R2 drop #1) is folded, top shows 缓存骤降 ×2, back-to-bottom hidden
    assert.equal(listEl.findByAttr('data-node-id', 'round-3'), null);
    assert.equal(backBottomBtn.hidden, true);
    const jumpBtn1 = splitLine.findByAttr('data-agt-split-jump', 'cacheDrop')!;
    assert.equal(jumpBtn1.textContent, '缓存骤降 ×2');

    // Click #1 -> unfolds list, opens most recent drop (R6 / round-11), shows cycle 1/2, unlocks back-to-bottom
    splitLine.dispatch('click', { target: jumpBtn1 });
    assert.equal(root.getAttribute('data-expanded'), 'true');
    assert.equal(listEl.findByAttr('data-node-id', 'round-11')?.getAttribute('aria-expanded'), 'true');
    assert.equal(listEl.findByAttr('data-node-id', 'round-11')?.getAttribute('data-located'), 'true');
    assert.equal(splitLine.findByAttr('data-agt-split-jump', 'cacheDrop')?.textContent, '缓存骤降 1/2 第 6 轮');
    assert.equal(backBottomBtn.hidden, false);

    // Click #2 -> cycles backward to folded earlier drop (R2 / round-3) and scrolls listEl near its offsetTop
    const jumpBtn2 = splitLine.findByAttr('data-agt-split-jump', 'cacheDrop')!;
    splitLine.dispatch('click', { target: jumpBtn2 });
    const r2Row = listEl.findByAttr('data-node-id', 'round-3')!;
    assert.equal(r2Row.getAttribute('aria-expanded'), 'true');
    assert.equal(splitLine.findByAttr('data-agt-split-jump', 'cacheDrop')?.textContent, '缓存骤降 2/2 第 2 轮');
    assert.equal(listEl.scrollTop, Math.max(0, r2Row.offsetTop - listEl.offsetTop - 4));
    const cardEl = docBody.children.find((c) => c.id === PROGRESS_CARD_ID)!;
    assert.ok(cardEl, 'pins floating detail card on located cache-drop round');
    assert.equal(cardEl.getAttribute('data-pinned'), 'true');
    assert.match(cardEl.collectText(), /缓存过期/);
    assert.match(cardEl.collectText(), /缓存读取 148K → 0/);

    // Click back-to-bottom -> closes pinned card, resets cycle label, scrolls to bottom, hides back-to-bottom
    backBottomBtn.dispatch('click', {});
    assert.equal(r2Row.getAttribute('aria-expanded'), 'false');
    assert.equal(docBody.children.length, 1, 'removes #agt-op-card when returning to bottom');
    assert.equal(backBottomBtn.hidden, true);
    assert.equal(splitLine.findByAttr('data-agt-split-jump', 'cacheDrop')?.textContent, '缓存骤降 ×2');
    assert.equal(listEl.scrollTop, listEl.scrollHeight - listEl.clientHeight);

    handle.dispose();
  } finally {
    Object.assign(globalThis, origGlobal);
  }
});

test('extractTurnProgressSnapshot and hero DOM track main headline across focus, running/latest steps, and streaming reply', () => {
  // 1. Fresh turn with no steps/focus yet -> 思考中 / Thinking
  const freshState = {
    status: 2,
    executorLoopStatus: 2,
    fullyIdle: false,
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1000) } },
        { step: { case: 'plannerResponse', value: {} }, status: 2, metadata: { createdAt: ts(1000) } },
      ],
    },
  };
  assert.equal(
    extractTurnProgressSnapshot(freshState, 1003_000, { locale: 'zh' })?.statusTitle,
    '思考中'
  );
  assert.equal(
    extractTurnProgressSnapshot(freshState, 1003_000, { locale: 'en' })?.statusTitle,
    'Thinking'
  );

  // 2. Active tool call without plan/focus -> hero displays the live step summary
  const toolRunningState = {
    status: 2,
    executorLoopStatus: 2,
    fullyIdle: false,
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1000) } },
        {
          step: { case: 'runCommand', value: { commandLine: 'pnpm test' } },
          status: 2,
          metadata: {
            executionId: 'exec-live',
            toolCall: { name: 'run_command' },
            toolSummary: 'Check references to list bar classes',
            createdAt: ts(1005),
          },
        },
      ],
    },
  };
  const toolSnapZh = extractTurnProgressSnapshot(toolRunningState, 1009_000, { locale: 'zh' });
  assert.equal(toolSnapZh?.statusTitle, '执行中');
  assert.equal(toolSnapZh?.subtitle, 'Check references to list bar classes');

  // 3. Tool completed and model thinking next round -> holds latest step headline instead of resetting to 思考中
  const postToolState = {
    status: 2,
    executorLoopStatus: 2,
    fullyIdle: false,
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1000) } },
        {
          step: {
            case: 'runCommand',
            value: {
              commandLine: 'rg agt-op-list-bar',
              result: {
                stepRenderInfo: {
                  titlePrefix: 'Ran',
                  titleParts: [{ part: { case: 'text', value: 'check references to list bar classes' } }],
                },
              },
            },
          },
          status: 3,
          metadata: {
            executionId: 'exec-live',
            toolCall: { name: 'run_command' },
            createdAt: ts(1005),
            completedAt: ts(1006),
          },
        },
        { step: { case: 'plannerResponse', value: {} }, status: 2, metadata: { createdAt: ts(1007) } },
      ],
    },
  };
  const postToolSnapZh = extractTurnProgressSnapshot(postToolState, 1012_000, {
    locale: 'zh',
    translator: createTextTranslator(BASE_ZH_CN_DICT),
  });
  assert.equal(postToolSnapZh?.statusTitle, '执行中');
  assert.equal(postToolSnapZh?.subtitle, '已运行 check references to list bar classes');

  // 4. Focus set via activeFocus / update_focus takes precedence over tool steps
  const focusState = {
    ...toolRunningState,
    activeFocus: '优化任务进度主文案',
  };
  const focusSnapZh = extractTurnProgressSnapshot(focusState, 1013_000, { locale: 'zh' });
  assert.equal(focusSnapZh?.statusTitle, '执行中');
  assert.equal(focusSnapZh?.subtitle, '优化任务进度主文案');

  // 5. Active plannerResponse streaming reply text -> 正在输出回复 / Generating reply
  const respondingState = {
    status: 2,
    executorLoopStatus: 2,
    fullyIdle: false,
    activeFocus: '优化任务进度主文案',
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(1000) } },
        {
          step: { case: 'plannerResponse', value: { response: '已完成调整，详情如下：' } },
          status: 2,
          metadata: { createdAt: ts(1010), viewableAt: ts(1011) },
        },
      ],
    },
  };
  assert.equal(
    extractTurnProgressSnapshot(respondingState, 1014_000, { locale: 'zh' })?.statusTitle,
    '正在输出回复'
  );
  assert.equal(
    extractTurnProgressSnapshot(respondingState, 1014_000, { locale: 'en' })?.statusTitle,
    'Generating reply'
  );

  // 6. Verify mounted DOM hero title transitions smoothly across all main headline states
  class HeroMiniEl {
    tagName: string;
    id = '';
    className = '';
    type = '';
    title = '';
    hidden = false;
    style: Record<string, string> = {};
    attrs = new Map<string, string>();
    children: HeroMiniEl[] = [];
    parentElement: HeroMiniEl | null = null;
    scrollHeight = 100;
    clientHeight = 100;
    scrollTop = 0;
    offsetTop = 0;
    private _text = '';
    innerHTML = '';
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get textContent() {
      return this._text;
    }
    set textContent(v: string) {
      this._text = String(v ?? '');
    }
    get firstElementChild() {
      return this.children[0] ?? null;
    }
    get lastElementChild() {
      return this.children[this.children.length - 1] ?? null;
    }
    get nextElementSibling(): HeroMiniEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
    }
    get classList() {
      return {
        contains: (t: string) => this.className.split(/\s+/).includes(t),
        add: () => {},
        remove: () => {},
        toggle: () => false,
      };
    }
    getAttribute(k: string) {
      return this.attrs.get(k) ?? null;
    }
    setAttribute(k: string, v: string) {
      this.attrs.set(k, String(v));
      if (k === 'class') this.className = String(v);
      if (k === 'id') this.id = String(v);
    }
    removeAttribute(k: string) {
      this.attrs.delete(k);
    }
    hasAttribute(k: string) {
      return this.attrs.has(k);
    }
    append(...nodes: HeroMiniEl[]) {
      for (const n of nodes) this.appendChild(n);
    }
    appendChild(c: HeroMiniEl) {
      if (c.parentElement) c.remove();
      c.parentElement = this;
      this.children.push(c);
      return c;
    }
    insertBefore(c: HeroMiniEl, ref: HeroMiniEl | null) {
      if (!ref) return this.appendChild(c);
      if (c.parentElement) c.remove();
      const idx = this.children.indexOf(ref);
      c.parentElement = this;
      if (idx >= 0) this.children.splice(idx, 0, c);
      else this.children.push(c);
      return c;
    }
    replaceChildren(...nodes: HeroMiniEl[]) {
      for (const old of this.children) old.parentElement = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    addEventListener() {}
    removeEventListener() {}
    get isConnected(): boolean {
      return this.tagName === 'BODY' || Boolean(this.parentElement);
    }
    closest() {
      return null;
    }
    querySelector(sel: string): HeroMiniEl | null {
      if (sel.includes('overflow-y-auto')) return this.findByClass('overflow-y-auto');
      return null;
    }
    querySelectorAll() {
      return [];
    }
    findByClass(cls: string): HeroMiniEl | null {
      if (this.className.split(/\s+/).includes(cls)) return this;
      for (const c of this.children) {
        const hit = c.findByClass(cls);
        if (hit) return hit;
      }
      return null;
    }
  }

  const origGlobal = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    MutationObserver: globalThis.MutationObserver,
  };
  const docBody = new HeroMiniEl('body');
  const overviewPanel = new HeroMiniEl('div');
  overviewPanel.setAttribute('data-testid', 'overview-panel');
  const scrollContainer = new HeroMiniEl('div');
  scrollContainer.className = 'flex flex-col overflow-y-auto gap-2';
  overviewPanel.appendChild(scrollContainer);
  docBody.appendChild(overviewPanel);

  class FakeObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  const pendingTimers = new Map<number, () => void>();
  let nextTimerId = 1;
  const flushTimers = () => {
    const entries = Array.from(pendingTimers.entries());
    pendingTimers.clear();
    for (const [, cb] of entries) cb();
  };

  Object.assign(globalThis, {
    document: {
      body: docBody,
      hidden: false,
      createElement: (tag: string) => new HeroMiniEl(tag),
      createElementNS: (_ns: string, tag: string) => new HeroMiniEl(tag),
      getElementById: (id: string) =>
        docBody.children.find((c) => c.id === id) ??
        scrollContainer.children.find((c) => c.id === id) ??
        null,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    window: {
      setTimeout: (cb: () => void) => {
        const id = nextTimerId++;
        pendingTimers.set(id, cb);
        return id;
      },
      clearTimeout: (id: number) => {
        pendingTimers.delete(id);
      },
      setInterval: () => 1,
      clearInterval: () => {},
      requestAnimationFrame: (cb: () => void) => {
        cb();
        return 1;
      },
      cancelAnimationFrame: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    HTMLElement: HeroMiniEl,
    MutationObserver: FakeObserver,
  });

  try {
    let liveState: Record<string, unknown> = freshState;
    const notifyRef: { fn: (() => void) | null } = { fn: null };
    const provider: AgentStateProvider = {
      getState: () => liveState,
      onDidChange: (cb) => {
        notifyRef.fn = cb;
        return () => {
          notifyRef.fn = null;
        };
      },
    };
    const handle = mountOverviewProgress(
      { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
      {
        findPanel: () => overviewPanel as unknown as HTMLElement,
        resolveProvider: () => ({ conversationId: 'conv-hero-stage', provider }),
        getTranslator: () => createTextTranslator(BASE_ZH_CN_DICT),
      }
    );
    const root = scrollContainer.children.find((c) => c.id === OVERVIEW_PROGRESS_ID)!;
    const heroTitle = root.findByClass('agt-op-status-title')!;
    assert.equal(heroTitle.textContent, '思考中');

    liveState = postToolState;
    notifyRef.fn?.();
    flushTimers();
    assert.equal(heroTitle.textContent, '已运行 check references to list bar classes');

    liveState = focusState;
    notifyRef.fn?.();
    flushTimers();
    assert.equal(heroTitle.textContent, '优化任务进度主文案');

    liveState = respondingState;
    notifyRef.fn?.();
    flushTimers();
    assert.equal(heroTitle.textContent, '正在输出回复');

    handle.dispose();
  } finally {
    Object.assign(globalThis, origGlobal);
  }
});

test('mountOverviewProgress renders redesigned status pill, status card, and expandable in-memory + RPC subagent cards', async () => {
  class SubUiEl {
    tagName: string;
    id = '';
    className = '';
    type = '';
    title = '';
    hidden = false;
    disabled = false;
    style: Record<string, string> = {};
    attrs = new Map<string, string>();
    children: SubUiEl[] = [];
    parentElement: SubUiEl | null = null;
    listeners = new Map<string, Array<(e?: unknown) => void>>();
    scrollHeight = 100;
    clientHeight = 100;
    scrollTop = 0;
    offsetTop = 0;
    private _text = '';
    innerHTML = '';
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get textContent() {
      return this._text;
    }
    set textContent(v: string) {
      this._text = String(v ?? '');
    }
    get isConnected(): boolean {
      return this.tagName === 'BODY' || Boolean(this.parentElement);
    }
    get firstElementChild() {
      return this.children[0] ?? null;
    }
    get lastElementChild() {
      return this.children[this.children.length - 1] ?? null;
    }
    get nextElementSibling(): SubUiEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
    }
    get classList() {
      return {
        contains: (t: string) => this.className.split(/\s+/).includes(t),
        add: () => {},
        remove: () => {},
        toggle: () => false,
      };
    }
    getAttribute(k: string) {
      return this.attrs.get(k) ?? null;
    }
    setAttribute(k: string, v: string) {
      this.attrs.set(k, String(v));
      if (k === 'class') this.className = String(v);
      if (k === 'id') this.id = String(v);
    }
    removeAttribute(k: string) {
      this.attrs.delete(k);
    }
    hasAttribute(k: string) {
      return this.attrs.has(k);
    }
    append(...nodes: SubUiEl[]) {
      for (const n of nodes) this.appendChild(n);
    }
    appendChild(c: SubUiEl) {
      if (c.parentElement) c.remove();
      c.parentElement = this;
      this.children.push(c);
      return c;
    }
    insertBefore(c: SubUiEl, ref: SubUiEl | null) {
      if (!ref) return this.appendChild(c);
      if (c.parentElement) c.remove();
      const idx = this.children.indexOf(ref);
      c.parentElement = this;
      if (idx >= 0) this.children.splice(idx, 0, c);
      else this.children.push(c);
      return c;
    }
    replaceChildren(...nodes: SubUiEl[]) {
      for (const old of this.children) old.parentElement = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    addEventListener(type: string, fn: (e?: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type: string, fn: (e?: unknown) => void) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatch(type: string, ev: Record<string, unknown> = {}) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
    }
    closest(sel: string): SubUiEl | null {
      const cls = sel.startsWith('.') ? sel.slice(1) : '';
      let cur: SubUiEl | null = this;
      while (cur) {
        if (cls && cur.classList.contains(cls)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(sel: string): SubUiEl | null {
      if (sel.includes('overflow-y-auto')) return this.findByClass('overflow-y-auto');
      return null;
    }
    querySelectorAll() {
      return [];
    }
    findByClass(cls: string): SubUiEl | null {
      if (this.className.split(/\s+/).includes(cls)) return this;
      for (const c of this.children) {
        const hit = c.findByClass(cls);
        if (hit) return hit;
      }
      return null;
    }
    findAllByClass(cls: string): SubUiEl[] {
      const out: SubUiEl[] = [];
      if (this.className.split(/\s+/).includes(cls)) out.push(this);
      for (const c of this.children) out.push(...c.findAllByClass(cls));
      return out;
    }
  }

  const origGlobal = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    MutationObserver: globalThis.MutationObserver,
  };

  const docBody = new SubUiEl('body');
  const overviewPanel = new SubUiEl('div');
  overviewPanel.setAttribute('data-testid', 'overview-panel');
  const scrollContainer = new SubUiEl('div');
  scrollContainer.className = 'flex flex-col overflow-y-auto gap-2';
  overviewPanel.appendChild(scrollContainer);
  docBody.appendChild(overviewPanel);

  class FakeObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  const tickRef: { fn: (() => void) | null } = { fn: null };
  Object.assign(globalThis, {
    document: {
      body: docBody,
      hidden: false,
      createElement: (tag: string) => new SubUiEl(tag),
      createElementNS: (_ns: string, tag: string) => new SubUiEl(tag),
      getElementById: (id: string) =>
        docBody.children.find((c) => c.id === id) ??
        scrollContainer.children.find((c) => c.id === id) ??
        null,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    window: {
      setTimeout: (cb: () => void) => {
        cb();
        return 1;
      },
      clearTimeout: () => {},
      setInterval: (cb: () => void) => {
        tickRef.fn = cb;
        return 1;
      },
      clearInterval: () => {
        tickRef.fn = null;
      },
      requestAnimationFrame: (cb: () => void) => {
        cb();
        return 1;
      },
      cancelAnimationFrame: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    HTMLElement: SubUiEl,
    MutationObserver: FakeObserver,
  });

  const subMemCid = 'aaaaaaaa-1111-2222-3333-444444444444';
  const subRpcCid = 'bbbbbbbb-1111-2222-3333-444444444444';
  const nowSec = Math.floor(Date.now() / 1000);

  const mainState = {
    status: 2,
    executorLoopStatus: 2,
    fullyIdle: false,
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(nowSec - 120) } },
        {
          step: {
            case: 'generic',
            value: {
              args: { Role: 'Code Review Agent', TypeName: 'research' },
              result: { conversationId: subMemCid },
            },
          },
          status: 3,
          metadata: {
            executionId: 'e-main',
            toolCall: { name: 'invoke_subagent' },
            createdAt: ts(nowSec - 90),
            completedAt: ts(nowSec - 89),
          },
        },
      ],
    },
  };

  const subMemState = {
    status: 2,
    executorLoopStatus: 2,
    fullyIdle: false,
    selectedModelLabel: 'Gemini 3.1 Pro (High)',
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(nowSec - 88) } },
        {
          step: { case: 'plannerResponse', value: {} },
          status: 3,
          metadata: { executionId: 'e-sub', createdAt: ts(nowSec - 88), viewableAt: ts(nowSec - 86), finishedGeneratingAt: ts(nowSec - 60) },
        },
        {
          step: { case: 'generic', value: { args: { Path: '/repo/src/webgpu-upscale.ts' } } },
          status: 2,
          metadata: { executionId: 'e-sub', toolCall: { name: 'read_file' }, createdAt: ts(nowSec - 60) },
        },
      ],
    },
  };

  let subUnsubCalls = 0;
  let rpcCalls = 0;

  try {
    const mainProvider: AgentStateProvider = { getState: () => mainState };
    const subMemProvider: AgentStateProvider = {
      getState: () => subMemState,
      onDidChange: () => () => {
        subUnsubCalls += 1;
      },
    };

    const handle = mountOverviewProgress(
      { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
      {
        findPanel: () => overviewPanel as unknown as HTMLElement,
        resolveProvider: () => ({ conversationId: 'parent-conv-1', provider: mainProvider }),
        listActiveSubagents: () => [
          { cascadeId: subMemCid, title: 'Code Review Agent', active: true },
          { cascadeId: subRpcCid, title: 'Test Verifier', active: true },
        ],
        resolveSubagentProvider: (cid) => (cid === subMemCid ? subMemProvider : null),
        fetchSubagentProgress: async (cid, _locale, activeHint) => {
          rpcCalls += 1;
          assert.equal(cid, subRpcCid);
          assert.equal(activeHint, true);
          return {
            cascadeId: subRpcCid,
            phase: 'waiting',
            headline: '等待审批：运行 pnpm test',
            roundCount: 5,
            toolCount: 9,
            failedCount: 0,
            modelBadge: 'Flash',
            elapsedMs: 160_000,
            llmMs: 90_000,
            toolMs: 30_000,
            waitMs: 40_000,
            isActive: true,
            recentSteps: [
              { id: 's-1', label: '运行 pnpm test', toolName: 'run_command', state: 'waiting', durationMs: 40_000 },
            ],
          };
        },
      }
    );

    // Wait one microtask for async RPC fallback to resolve
    await new Promise((r) => globalThis.setTimeout(r, 10));

    const root = scrollContainer.children.find((c) => c.id === OVERVIEW_PROGRESS_ID)!;
    assert.equal(root.findByClass('agt-op-status-card'), null, 'main hero stays flat without outer card box');
    assert.equal(root.findByClass('agt-op-summary')?.getAttribute('data-tone'), 'run');
    assert.equal(root.findByClass('agt-op-summary-text')?.textContent, '2 子代理运行中');

    const subContainer = root.findByClass('agt-op-subagents')!;
    assert.equal(subContainer.hidden, false);
    const cards = subContainer.findAllByClass('agt-op-sub-card');
    assert.equal(cards.length, 2);

    // Card 1: in-memory subagent
    assert.equal(cards[0]?.getAttribute('data-state'), 'running');
    assert.equal(cards[0]?.findByClass('agt-op-sub-name')?.textContent, 'Code Review Agent');
    assert.match(cards[0]?.findByClass('agt-op-sub-meta')?.textContent ?? '', /Pro · 1 轮 1 工具/);
    assert.match(cards[0]?.findByClass('agt-op-sub-action')?.textContent ?? '', /读取 webgpu-upscale\.ts/);
    assert.equal(cards[0]?.findByClass('agt-op-sub-detail')?.hidden, true);

    // Card 2: unmounted RPC fallback subagent (waiting state)
    assert.equal(rpcCalls, 1);
    assert.equal(cards[1]?.getAttribute('data-state'), 'waiting');
    assert.equal(cards[1]?.findByClass('agt-op-sub-name')?.textContent, 'Test Verifier');
    assert.equal(cards[1]?.findByClass('agt-op-sub-meta')?.textContent, 'Flash · 5 轮 9 工具');
    assert.equal(cards[1]?.findByClass('agt-op-sub-action')?.textContent, '等待审批：运行 pnpm test');

    // Clicking an SVG child inside card 1 head expands its inline detail tray
    const card1Head = cards[0]!.findByClass('agt-op-sub-head')!;
    const card1SvgChild = card1Head.findByClass('agt-op-sub-chev') ?? card1Head;
    subContainer.dispatch('click', { target: card1SvgChild });
    assert.equal(card1Head.getAttribute('aria-expanded'), 'true');
    const card1Detail = cards[0]!.findByClass('agt-op-sub-detail')!;
    assert.equal(card1Detail.hidden, false);
    assert.equal(card1Detail.findAllByClass('agt-op-sub-step').length, 1);

    // Clicking inside the detail tray body must NOT collapse the expanded card
    subContainer.dispatch('click', { target: card1Detail });
    assert.equal(card1Head.getAttribute('aria-expanded'), 'true');
    assert.equal(card1Detail.hidden, false);

    // Clicking head again collapses it cleanly
    subContainer.dispatch('click', { target: card1Head });
    assert.equal(card1Head.getAttribute('aria-expanded'), 'false');
    assert.equal(card1Detail.hidden, true);

    // Live 1s tick runs without error
    assert.ok(tickRef.fn);
    tickRef.fn?.();

    handle.dispose();
    assert.equal(subUnsubCalls, 1, 'disposing progress unsubscribes subagent providers cleanly');

    // Verify failed subagent RPC is retried (never permanently negative-cached) and epoch discards stale in-flight RPCs
    let activeConvId = 'parent-retry-1';
    let retryRpcCount = 0;
    const providerSub: { emit?: () => void } = {};
    const retryProvider: AgentStateProvider = {
      getState: () => mainState,
      onDidChange: (cb) => {
        providerSub.emit = cb;
        return () => {
          providerSub.emit = undefined;
        };
      },
    };
    const staleHold: { resolve?: () => void } = {};
    const retryHandle = mountOverviewProgress(
      { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
      {
        findPanel: () => overviewPanel as unknown as HTMLElement,
        resolveProvider: () => ({ conversationId: activeConvId, provider: retryProvider }),
        listActiveSubagents: () => [{ cascadeId: subRpcCid, title: 'Retry Agent', active: false }],
        resolveSubagentProvider: (cid) => (cid === subMemCid ? subMemProvider : null),
        fetchSubagentProgress: async () => {
          retryRpcCount += 1;
          if (retryRpcCount === 1) throw new Error('transient rpc error');
          if (retryRpcCount === 2) {
            return {
              cascadeId: subRpcCid,
              phase: 'done',
              headline: '已完成',
              roundCount: 2,
              toolCount: 3,
              failedCount: 0,
              modelBadge: 'Pro',
              elapsedMs: 12_000,
              llmMs: 8_000,
              toolMs: 4_000,
              waitMs: 0,
              isActive: false,
              recentSteps: [],
            };
          }
          await new Promise<void>((r) => {
            staleHold.resolve = r;
          });
          return {
            cascadeId: subRpcCid,
            phase: 'error',
            headline: 'stale result',
            roundCount: 99,
            toolCount: 99,
            failedCount: 1,
            modelBadge: 'Stale',
            elapsedMs: 0,
            llmMs: 0,
            toolMs: 0,
            waitMs: 0,
            isActive: false,
            recentSteps: [],
          };
        },
      }
    );

    await new Promise((r) => globalThis.setTimeout(r, 10));
    assert.equal(retryRpcCount, 1);
    const origDateNow = Date.now;
    Date.now = () => origDateNow() + 3_000;
    try {
      tickRef.fn?.();
      await new Promise((r) => globalThis.setTimeout(r, 10));
      assert.equal(retryRpcCount, 2, 'failed RPC for inactive subagent must retry after cooldown');
      const retryRoot = scrollContainer.children.find((c) => c.id === OVERVIEW_PROGRESS_ID)!;
      const retryCard = retryRoot
        .findAllByClass('agt-op-sub-card')
        .find((c) => c.getAttribute('data-sub-id') === subRpcCid)!;
      assert.equal(retryCard.findByClass('agt-op-sub-meta')?.textContent, 'Pro · 2 轮 3 工具');

      // Switch conversation -> starts attempt 3, then disable before attempt 3 resolves -> stale RPC discarded by epoch
      activeConvId = 'parent-retry-2';
      Date.now = () => origDateNow() + 6_000;
      providerSub.emit?.();
      await new Promise((r) => globalThis.setTimeout(r, 10));
      assert.equal(retryRpcCount, 3);
      retryHandle.setEnabled(false);
      staleHold.resolve?.();
      await new Promise((r) => globalThis.setTimeout(r, 10));
      assert.equal(retryHandle.isEnabled(), false);
      assert.notEqual(
        retryCard.findByClass('agt-op-sub-meta')?.textContent,
        'Stale · 99 轮 99 工具',
        'stale in-flight RPC must never populate UI after epoch change / disable'
      );
    } finally {
      Date.now = origDateNow;
      retryHandle.dispose();
    }
  } finally {
    Object.assign(globalThis, origGlobal);
  }
});

test('signal strip stays flat without timing bar/legend on normal turns and shows only event chips when present', () => {
  class SplitUiEl {
    tagName: string;
    id = '';
    className = '';
    hidden = false;
    disabled = false;
    title = '';
    style: Record<string, string> = {};
    children: SplitUiEl[] = [];
    parentElement: SplitUiEl | null = null;
    private attrs = new Map<string, string>();
    private listeners = new Map<string, Array<(e?: unknown) => void>>();
    private _text = '';

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get isConnected(): boolean {
      return true;
    }
    get classList() {
      return {
        contains: (c: string) => this.className.split(/\s+/).includes(c),
      };
    }
    get textContent(): string {
      return this._text;
    }
    set textContent(v: string) {
      this._text = v;
      this.children = [];
    }
    set innerHTML(_v: string) {
      this.children = [];
    }
    get nextElementSibling(): SplitUiEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
    }
    setAttribute(k: string, v: string) {
      this.attrs.set(k, v);
    }
    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }
    append(...nodes: SplitUiEl[]) {
      for (const n of nodes) this.appendChild(n);
    }
    appendChild(node: SplitUiEl) {
      if (node.parentElement) node.remove();
      node.parentElement = this;
      this.children.push(node);
      return node;
    }
    replaceChildren(...nodes: SplitUiEl[]) {
      for (const c of this.children) c.parentElement = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    addEventListener(type: string, fn: (e?: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type: string, fn: (e?: unknown) => void) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatch(type: string, ev: Record<string, unknown>) {
      for (const fn of this.listeners.get(type) ?? []) fn(ev);
    }
    querySelector(sel: string): SplitUiEl | null {
      if (sel.includes('.overflow-y-auto')) return this.findByClass('overflow-y-auto');
      return null;
    }
    querySelectorAll(): SplitUiEl[] {
      return [];
    }
    findByClass(cls: string): SplitUiEl | null {
      if (this.className.split(/\s+/).includes(cls)) return this;
      for (const c of this.children) {
        const hit = c.findByClass(cls);
        if (hit) return hit;
      }
      return null;
    }
    findAllByClass(cls: string, out: SplitUiEl[] = []): SplitUiEl[] {
      if (this.className.split(/\s+/).includes(cls)) out.push(this);
      for (const c of this.children) c.findAllByClass(cls, out);
      return out;
    }
    collectText(): string {
      if (this.hidden) return '';
      const kids = this.children.map((c) => c.collectText()).filter(Boolean);
      return [this._text, ...kids].filter(Boolean).join(' ');
    }
  }

  const origGlobal = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    MutationObserver: globalThis.MutationObserver,
  };

  const docBody = new SplitUiEl('body');
  const overviewPanel = new SplitUiEl('div');
  overviewPanel.setAttribute('data-testid', 'overview-panel');
  const scrollContainer = new SplitUiEl('div');
  scrollContainer.className = 'flex flex-col overflow-y-auto gap-2';
  overviewPanel.appendChild(scrollContainer);
  docBody.appendChild(overviewPanel);

  class FakeObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  const pendingTimeouts: Array<() => void> = [];
  const flushTimeouts = () => {
    while (pendingTimeouts.length > 0) {
      pendingTimeouts.shift()?.();
    }
  };

  Object.assign(globalThis, {
    document: {
      body: docBody,
      hidden: false,
      createElement: (tag: string) => new SplitUiEl(tag),
      createElementNS: (_ns: string, tag: string) => new SplitUiEl(tag),
      getElementById: (id: string) =>
        scrollContainer.children.find((c) => c.id === id) ?? null,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    window: {
      setTimeout: (cb: () => void) => {
        pendingTimeouts.push(cb);
        return pendingTimeouts.length;
      },
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      requestAnimationFrame: (cb: () => void) => {
        cb();
        return 1;
      },
      cancelAnimationFrame: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    HTMLElement: SplitUiEl,
    MutationObserver: FakeObserver,
  });

  try {
    const baseSec = 1_700_000_000;
    const mkState = (compactions: number) => {
      const steps: Record<string, unknown>[] = [
        { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(baseSec) } },
        {
          step: { case: 'plannerResponse', value: {} },
          status: 3,
          metadata: { createdAt: ts(baseSec), completedAt: ts(baseSec + 70) },
        },
        {
          step: { case: 'viewFile', value: { absolutePathUri: 'file:///a.ts' } },
          status: 3,
          metadata: { createdAt: ts(baseSec + 70), completedAt: ts(baseSec + 73) },
        },
        {
          step: {
            case: 'generic',
            value: {
              result: {
                stepRenderInfo: {
                  titlePrefix: '已编辑',
                  titleParts: [{ part: { case: 'text', value: 'progress.css' } }],
                },
              },
            },
          },
          status: 3,
          metadata: {
            toolCall: { name: 'edit_file' },
            createdAt: ts(baseSec + 73),
            completedAt: ts(baseSec + 76),
          },
        },
      ];
      for (let i = 0; i < compactions; i += 1) {
        const s = baseSec + 76 + i * 19;
        steps.push({
          step: { case: 'checkpoint', value: {} },
          status: 3,
          metadata: { createdAt: ts(s), completedAt: ts(s + 19) },
        });
      }
      return {
        status: 1,
        executorLoopStatus: 1,
        fullyIdle: true,
        trajectorySlice: { stepsInSlice: steps },
      };
    };

    let currentState = mkState(1);
    const listeners = new Set<() => void>();
    const provider: AgentStateProvider = {
      getState: () => currentState,
      onDidChange: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };

    const handle = mountOverviewProgress(
      { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
      {
        findPanel: () => overviewPanel as unknown as HTMLElement,
        resolveProvider: () => ({ conversationId: 'conv-split', provider }),
      }
    );

    const root = scrollContainer.children.find((c) => c.id === OVERVIEW_PROGRESS_ID)!;
    const splitEl = root.findByClass('agt-op-split')!;

    assert.equal(root.findByClass('agt-op-status-card'), null);
    assert.equal(splitEl.findByClass('agt-op-split-track'), null);
    assert.equal(splitEl.findAllByClass('agt-op-split-legend').length, 0);

    // 1 compaction: shows compact event chip only, no timing bar or Model/Tools legend
    assert.equal(splitEl.hidden, false);
    const text1 = splitEl.collectText();
    assert.match(text1, /压缩 ×1/);
    assert.doesNotMatch(text1, /模型|工具/);

    // 2 compactions: updates chip cleanly
    currentState = mkState(2);
    for (const cb of listeners) cb();
    flushTimeouts();
    assert.match(splitEl.collectText(), /压缩 ×2/);

    // 0 compactions (normal turn): hides signal strip completely
    currentState = mkState(0);
    for (const cb of listeners) cb();
    flushTimeouts();
    assert.equal(splitEl.hidden, true);

    // Hierarchy: done turn keeps hero row visible (falls back to 已完成 when no focus/plan); round hides healthy cache
    const heroEl = root.findByClass('agt-op-hero')!;
    assert.equal(heroEl.hidden, false, 'hero row stays visible on completed turns without layout jump');
    assert.equal(root.findByClass('agt-op-status-title')?.textContent, '已完成');
    const roundRow = root.findByClass('agt-op-round')!;
    assert.ok(roundRow.findByClass('agt-op-round-rule'), 'round row includes hairline divider rule');
    const roundMeta = roundRow.findByClass('agt-op-round-meta')!;
    assert.equal(roundMeta.hidden, true, 'healthy cache hit is hidden from inline round header');

    // Step rows: monochrome semantic icons + split verb/target (no redundant raw English tool prefix)
    const stepRows = root.findAllByClass('agt-op-step');
    assert.equal(stepRows.length, 2);
    assert.equal(stepRows[0]!.findByClass('agt-op-step-icon')?.getAttribute('data-icon'), 'read');
    assert.equal(stepRows[0]!.findByClass('agt-op-step-tool'), null);
    assert.equal(stepRows[0]!.findByClass('agt-op-step-label')?.textContent, 'viewFile: a.ts');

    const editRow = stepRows[1]!;
    assert.equal(editRow.findByClass('agt-op-step-icon')?.getAttribute('data-icon'), 'edit');
    assert.equal(editRow.findByClass('agt-op-step-verb')?.textContent, '编辑');
    assert.equal(editRow.findByClass('agt-op-step-label')?.textContent, 'progress.css');
    assert.equal(editRow.title, '', 'step row omits native OS title tooltip so floating card has no duplicate');

    // Active running turn keeps hero visible and switches running step icon to spinner
    currentState = {
      status: 2,
      executorLoopStatus: 2,
      fullyIdle: false,
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(baseSec) } },
          {
            step: { case: 'runCommand', value: { commandLine: 'pnpm test' } },
            status: 2,
            metadata: { toolCall: { name: 'run_command' }, createdAt: ts(baseSec + 1) },
          },
        ],
      },
    };
    for (const cb of listeners) cb();
    flushTimeouts();
    assert.equal(heroEl.hidden, false, 'running turn keeps hero row visible');
    const runningIcon = root.findByClass('agt-op-step-icon')!;
    assert.equal(runningIcon.getAttribute('data-icon'), 'running');

    // Empty round semantics: meta-only update_steps round is omitted from timeline, while text reply round displays "回复"
    currentState = {
      status: 1,
      executorLoopStatus: 1,
      fullyIdle: true,
      trajectorySlice: {
        stepsInSlice: [
          { step: { case: 'userInput', value: {} }, status: 3, metadata: { createdAt: ts(baseSec) } },
          {
            step: { case: 'plannerResponse', value: { thinking: 'plan edit' } },
            status: 3,
            metadata: { createdAt: ts(baseSec), completedAt: ts(baseSec + 5) },
          },
          {
            step: { case: 'generic', value: { args: { steps: [{ title: '收尾', status: 'done' }] } } },
            status: 3,
            metadata: { toolCall: { name: 'update_steps' }, createdAt: ts(baseSec + 5), completedAt: ts(baseSec + 6) },
          },
          {
            step: { case: 'plannerResponse', value: { modifiedResponse: '已全部完成。' } },
            status: 3,
            metadata: { createdAt: ts(baseSec + 6), completedAt: ts(baseSec + 12) },
          },
        ],
      },
    };
    for (const cb of listeners) cb();
    flushTimeouts();
    const finalRounds = root.findAllByClass('agt-op-round');
    assert.equal(finalRounds.length, 1, 'silent update_steps-only round is omitted from visible timeline');
    assert.equal(finalRounds[0]!.findByClass('agt-op-round-meta')?.hidden, false);
    assert.equal(finalRounds[0]!.findByClass('agt-op-round-meta')?.textContent, '回复');
    assert.equal(
      root.findByClass('agt-op-badge')?.textContent,
      '1 轮',
      'omitting silent meta-only round keeps roundCount aligned with visible rounds'
    );
    assert.equal(heroEl.hidden, false, 'hero row stays visible after completion');
    assert.equal(
      root.findByClass('agt-op-status-title')?.textContent,
      '收尾',
      'completed hero preserves latest done plan/focus title instead of repeating 已完成'
    );

    handle.dispose();
  } finally {
    Object.assign(globalThis, origGlobal);
  }
});
