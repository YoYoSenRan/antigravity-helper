import assert from 'node:assert/strict';
import test from 'node:test';
import { BASE_ZH_CN_DICT } from '../src/runtime/features/i18n.ts';
import {
  MAX_COLLAPSED_STEPS,
  mountOverviewProgress,
  OVERVIEW_PROGRESS_ID,
} from '../src/runtime/features/progress.ts';
import type { AgentStateProvider } from '../src/runtime/host/adapter.ts';
import { DEFAULT_CONFIG } from '../src/shared/config.ts';
import { createTextTranslator } from '../src/shared/i18n.ts';
import {
  extractPlanProgress,
  extractTurnProgressSnapshot,
  formatProgressStepDuration,
  formatProgressTurnClock,
} from '../src/shared/progress.ts';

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
  assert.equal(snap.statusTitle, '已完成');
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
  assert.equal(runningSnap.statusTitle, '执行中');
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
  assert.equal(waitingSnap.statusTitle, '等待审批');
  assert.equal(waitingSnap.steps[0].state, 'waiting');

  // Compacting hook active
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
  assert.equal(compactSnap.statusTitle, '正在压缩');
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
  assert.equal(canceledSnap.statusTitle, '已中止');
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
          step: { case: 'generic', value: {} },
          status: 3,
          metadata: { executionId: 'e6', createdAt: ts(715), completedAt: ts(716) },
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

    const handle = mountOverviewProgress(DEFAULT_CONFIG, {
      findPanel: () => overviewPanel as unknown as HTMLElement,
      resolveProvider: () => ({ conversationId: 'conv-1', provider }),
    });

    const root = scrollContainer.children.find((c) => c.id === OVERVIEW_PROGRESS_ID);
    assert.ok(root, 'progress section mounted inside scroll container');
    assert.equal(root.getAttribute('data-layout'), 'cards');
    assert.equal(root.getAttribute('data-phase'), 'running');

    const iconEl = root.findByClass('agt-op-icon');
    assert.ok(iconEl);
    assert.ok(iconEl.innerHTML.includes('agt-op-dots'), 'uses native 4-dot indicator while running');
    const writesAfterInit = iconEl.innerHtmlWrites;

    // Live 1s tick must NOT rewrite iconEl.innerHTML (prevents CSS animation reset)
    assert.ok(hooks.intervalCb, '1s tick timer started while running');
    hooks.intervalCb();
    hooks.intervalCb();
    assert.equal(iconEl.innerHtmlWrites, writesAfterInit);

    // Default shows last MAX_COLLAPSED_STEPS (5) steps + expand button
    const listEl = root.findByClass('agt-op-list')!;
    const expandBtn = root.findByClass('agt-op-expand')!;
    assert.equal(listEl.children.length, MAX_COLLAPSED_STEPS);
    assert.equal(expandBtn.hidden, false);
    assert.equal(expandBtn.textContent, '展开全部 12 条步骤');
    assert.equal(root.getAttribute('data-expanded'), 'false');

    listEl.scrollHeight = 280;
    listEl.clientHeight = 144;
    expandBtn.click();
    assert.equal(listEl.children.length, 12);
    assert.equal(expandBtn.textContent, '收起较早步骤');
    assert.equal(root.getAttribute('data-expanded'), 'true');
    assert.equal(listEl.scrollTop, 136);
    assert.equal(listEl.getAttribute('data-fade-top'), 'true');
    assert.equal(listEl.getAttribute('data-fade-bottom'), 'false');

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
    assert.equal(root.getAttribute('data-mode'), 'plan');
    assert.equal(root.findByClass('agt-op-badge')?.textContent, '2/4');
    assert.equal(root.findByClass('agt-op-pct')?.textContent, '50%');
    assert.equal(root.findByClass('agt-op-bar')?.hidden, false);
    assert.equal(root.findByClass('agt-op-bar-fill')?.style.width, '50%');
    assert.equal(root.findByClass('agt-op-plan-list')?.children.length, 4);

    // Inline tool drawer starts closed in plan mode and opens on footer click
    const toolsWrap = root.findByClass('agt-op-tools-wrap')!;
    const footerCountBtn = root.findByClass('agt-op-footer-count')!;
    assert.equal(toolsWrap.getAttribute('data-open'), 'false');
    footerCountBtn.click();
    assert.equal(toolsWrap.getAttribute('data-open'), 'true');
    assert.equal(footerCountBtn.getAttribute('aria-expanded'), 'true');
    footerCountBtn.click();
    assert.equal(toolsWrap.getAttribute('data-open'), 'false');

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
    assert.equal(root.getAttribute('data-mode'), 'tools');
    assert.equal(iconEl.getAttribute('data-phase'), 'done');
    assert.ok(iconEl.innerHTML.includes('polyline'), 'has checkmark layer ready for crossfade');
    assert.equal(iconEl.innerHtmlWrites, writesAfterInit, 'never rewrites icon innerHTML across phase changes');
    assert.equal(root.findByClass('agt-op-summary-text')?.textContent, '已完成 · 0:02');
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
