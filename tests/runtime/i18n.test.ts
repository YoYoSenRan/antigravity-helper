import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadI18nOverrides } from '../../src/node/core/store.ts';
import { BASE_ZH_CN_DICT, mountI18n } from '../../src/runtime/features/i18n/index.ts';
import {
  createTextTranslator,
  normalizeOverrideDict,
} from '../../src/shared/features/i18n.ts';
import {
  diffAgainstDictionary,
  extractUiStringsFromSource,
} from '../../scripts/extract-i18n.mjs';

test('BASE_ZH_CN_DICT passes hygiene checks and keeps compact composer labels', () => {
  const entries = Object.entries(BASE_ZH_CN_DICT);
  assert.ok(entries.length >= 1500, `expected >= 1500 entries, got ${entries.length}`);

  for (const [k, v] of entries) {
    assert.ok(k.trim().length > 0, 'dictionary key must not be empty');
    assert.ok(!k.startsWith('_'), `comment key leaked into dictionary: ${k}`);
    assert.ok(!k.startsWith('/'), `slash command must not be translated: ${k}`);
    assert.equal(typeof v, 'string');
    assert.ok(v.trim().length > 0, `empty translation for key: ${k}`);
  }

  // Composer permission labels should stay compact so they do not crowd the bottom toolbar.
  assert.equal(BASE_ZH_CN_DICT['Turbo'], '全自动');
  assert.equal(BASE_ZH_CN_DICT['Auto'], '自动');
  assert.equal(BASE_ZH_CN_DICT['Strict'], '严格');

  // Core overview, navigation & composer terminology alignment
  assert.equal(BASE_ZH_CN_DICT['Review'], '审查');
  assert.equal(BASE_ZH_CN_DICT['Automations'], '自动任务');
  assert.equal(BASE_ZH_CN_DICT['Plugins'], '插件');
  assert.equal(BASE_ZH_CN_DICT['Artifacts'], '输出产物');
  assert.equal(BASE_ZH_CN_DICT['Modified Files'], '变更文件');
  assert.equal(BASE_ZH_CN_DICT['Skills Used'], '调用技能');
  assert.equal(BASE_ZH_CN_DICT['Settings'], '设置');
  assert.equal(BASE_ZH_CN_DICT['General'], '通用设置');
  assert.equal(BASE_ZH_CN_DICT['Projects'], '项目');
  assert.equal(BASE_ZH_CN_DICT['Conversations'], '对话');
  assert.equal(BASE_ZH_CN_DICT['Customizations'], '自定义扩展');
  assert.equal(BASE_ZH_CN_DICT['Browser'], '浏览器');
  assert.equal(BASE_ZH_CN_DICT['Side Panel'], '侧边面板');
  assert.equal(BASE_ZH_CN_DICT['Working Section'], '进行中分组');
  assert.equal(BASE_ZH_CN_DICT['Parent thread'], '父话题');
  assert.equal(BASE_ZH_CN_DICT['Raw'], '源码');
  assert.equal(BASE_ZH_CN_DICT['Volume'], '音量');
  assert.equal(BASE_ZH_CN_DICT['Voice'], '语音');
  assert.equal(BASE_ZH_CN_DICT['Pin'], '置顶');
  assert.equal(BASE_ZH_CN_DICT['Unpin'], '取消置顶');
  assert.equal(BASE_ZH_CN_DICT['Pin Tab'], '固定标签页');
  assert.equal(BASE_ZH_CN_DICT['Extra High'], undefined);
  assert.equal(BASE_ZH_CN_DICT['Earlier'], '更早');
  assert.equal(BASE_ZH_CN_DICT['Worked'], '已执行');
  assert.equal(BASE_ZH_CN_DICT['Waiting on you'], '等待您处理');
  assert.equal(BASE_ZH_CN_DICT['See all ('], '查看全部 (');
  assert.equal(BASE_ZH_CN_DICT['No settings match “'], '没有匹配设置项 “');
  assert.equal(BASE_ZH_CN_DICT['Copy Project Name'], '复制项目名称');
  assert.equal(
    BASE_ZH_CN_DICT['Ask anything, @ to mention, / for actions'],
    '向 Agent 提问，@ 引用上下文，/ 执行操作'
  );
  assert.equal(BASE_ZH_CN_DICT['Seasonal touches'], '节日点缀');
  assert.equal(BASE_ZH_CN_DICT['Hide Seasonal Touches'], '隐藏节日点缀');
  assert.equal(BASE_ZH_CN_DICT['Hide snow'], '隐藏雪花');
  assert.equal(BASE_ZH_CN_DICT['Context Window'], '上下文窗口');
  assert.equal(BASE_ZH_CN_DICT['% used'], '% 已用');
  assert.equal(BASE_ZH_CN_DICT['Banked Resets'], '储备重置');
  assert.equal(BASE_ZH_CN_DICT['Approved Sites'], '已批准站点');
  assert.equal(BASE_ZH_CN_DICT['Computer use: app permissions'], '电脑操控：应用权限');
  assert.equal(BASE_ZH_CN_DICT['Computer Use'], '电脑操控');
  assert.equal(BASE_ZH_CN_DICT['Guided model selection'], '引导式模型选择');
  assert.equal(BASE_ZH_CN_DICT['Snooze conversation'], '延后此对话');
  assert.equal(BASE_ZH_CN_DICT['Bookmark thread'], '收藏话题');
  assert.equal(BASE_ZH_CN_DICT['Remove bookmark'], '取消收藏');
  assert.equal(BASE_ZH_CN_DICT['Open Desktop Hub window required'], '需要打开 Desktop Hub 窗口');
  assert.equal(BASE_ZH_CN_DICT['Not available on your plan'], '当前方案不可用');
  assert.equal(BASE_ZH_CN_DICT['Your plan'], '当前方案');
  assert.equal(BASE_ZH_CN_DICT['Hide name and email'], '隐藏姓名和邮箱');
  assert.equal(BASE_ZH_CN_DICT['Delivered to agent'], '已送达 Agent');
  assert.equal(BASE_ZH_CN_DICT['Mute tab'], '静音标签页');
  assert.equal(BASE_ZH_CN_DICT['Unmute tab'], '取消静音标签页');
  assert.equal(BASE_ZH_CN_DICT['Banked resets vault'], '储备重置金库');
  assert.equal(
    BASE_ZH_CN_DICT['Could not reset quota right now. Please try again in a moment.'],
    '暂时无法重置配额，请稍后再试。'
  );
  assert.equal(BASE_ZH_CN_DICT['Resetting Gemini usage'], '正在重置 Gemini 用量');
  assert.equal(BASE_ZH_CN_DICT['Open the Swarm UI'], '打开 Swarm 界面');
  assert.equal(BASE_ZH_CN_DICT['Close project invitations popover'], '关闭项目邀请弹窗');
  assert.equal(BASE_ZH_CN_DICT['Failed to save changes'], '保存更改失败');
  assert.equal(
    BASE_ZH_CN_DICT['No cookies found for the selected sites in Chrome.'],
    '未在 Chrome 中找到所选站点的 Cookie。'
  );
  assert.equal(BASE_ZH_CN_DICT['Resolve / Return to Inbox'], '标记已解决 / 退回收件箱');
  assert.equal(BASE_ZH_CN_DICT['Table of contents'], '目录');
  assert.equal(BASE_ZH_CN_DICT['Idle Guard Warning'], '空闲守护提醒');
  assert.equal(
    BASE_ZH_CN_DICT['Daily voice dictation limit reached. Try again later.'],
    '今日语音听写已达上限，请稍后再试。'
  );
  assert.equal(BASE_ZH_CN_DICT['Invited by @'], '邀请人 @');
  assert.equal(BASE_ZH_CN_DICT['Validated with GitHub and stored in'], '已通过 GitHub 验证并保存在');
  assert.equal(BASE_ZH_CN_DICT['Gemini platform API'], 'Gemini 平台 API');
  assert.equal(Object.prototype.hasOwnProperty.call(BASE_ZH_CN_DICT, 'Agent'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(BASE_ZH_CN_DICT, 'Worktree'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(BASE_ZH_CN_DICT, 'Hooks'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(BASE_ZH_CN_DICT, 'Tab'), false);
});

test('normalizeOverrideDict filters comment keys, slash commands, and non-strings', () => {
  assert.deepEqual(normalizeOverrideDict(null), {});
  assert.deepEqual(normalizeOverrideDict(['a']), {});

  const cleaned = normalizeOverrideDict({
    _comment: 'ignored',
    '/compact': '绝不应翻译',
    '': 'empty key',
    Settings: '  偏好设置  ',
    InvalidNum: 123,
    EmptyVal: '   ',
  });
  assert.deepEqual(cleaned, { Settings: '偏好设置' });
});

test('createTextTranslator handles exact, multi-word case fallback, period fallback, and overrides', () => {
  const tr = createTextTranslator(
    {
      Settings: '系统设置',
      'New Conversation': '新建对话',
      'Clear Search': '清除搜索',
    },
    {
      Settings: '自定义设置',
    }
  );

  assert.equal(tr.translate('Settings'), '自定义设置');
  assert.equal(tr.translate('Settings.'), '自定义设置。');
  assert.equal(tr.translate('New conversation'), '新建对话');
  assert.equal(tr.translate('Clear search'), '清除搜索');
  assert.equal(tr.translate('/compact'), null);
  assert.equal(tr.translate('12345'), null);
  assert.equal(tr.translate('  New Conversation  '), '  新建对话  ');
});

test('createTextTranslator translates high-frequency dynamic templates', () => {
  const tr = createTextTranslator({
    Auto: '自动',
    Default: '默认',
  });

  assert.equal(tr.translate('12m ago'), '12 分钟前');
  assert.equal(tr.translate('85% left'), '85% 剩余');
  assert.equal(tr.translate('5h limit, resets in 2h 15m'), '5 小时限额，2 小时 15 分钟后重置');
  assert.equal(tr.translate('Weekly limit, resets in <1m'), '每周限额，不到 1 分钟后重置');
  assert.equal(tr.translate('3 files changed'), '3 个文件变更');
  assert.equal(tr.translate('2/5 steps'), '2/5 步');
  assert.equal(tr.translate('Thought for 42s'), '已思考 42 秒');
  assert.equal(tr.translate('Thought for 1m 20s'), '已思考 1 分钟 20 秒');
  assert.equal(tr.translate('Thinking for 5s'), '正在思考 5 秒');
  assert.equal(tr.translate('Thinking (12s)…'), '正在思考（12 秒）…');
  assert.equal(tr.translate('Worked for 6m'), '已执行 6 分钟');
  assert.equal(tr.translate('Worked for 12s · 4 updates'), '已执行 12 秒 · 4 条进展');
  assert.equal(tr.translate('Running for 8s'), '已运行 8 秒');
  assert.equal(tr.translate('See all (12)'), '查看全部 (12)');
  assert.equal(tr.translate('+3 more'), '另外 3 项');
  assert.equal(tr.translate('Show 3 more subagents'), '显示另外 3 个子 Agent');
  assert.equal(tr.translate('Show 4 earlier steps'), '显示更早的 4 步');
  assert.equal(tr.translate('Open Subagent: research'), '打开子 Agent：research');
  assert.equal(tr.translate('Open design skill'), '打开 design 技能');
  assert.equal(tr.translate('3 of 5 steps done'), '已完成 3/5 步');
  assert.equal(tr.translate('2 tools disabled'), '2 个工具已禁用');
  assert.equal(tr.translate('1 Draft'), '1 份草稿');
  assert.equal(tr.translate('Artifact image 2'), '产物图片 2');
  assert.equal(tr.translate('Revoke all: github'), '全部撤销：github');
  assert.equal(tr.translate('More actions for Foo'), 'Foo 的更多操作');
  assert.equal(tr.translate('Failed to update "my-plugin"'), '更新“my-plugin”失败');
  assert.equal(tr.translate('Deleted "draft".'), '已删除“draft”。');
  assert.equal(tr.translate('Unfold lines 10-25'), '展开第 10-25 行');
  assert.equal(tr.translate('12 lines added, 4 lines removed'), '新增 12 行，删除 4 行');
  assert.equal(tr.translate('Version 2.37.0'), '版本 2.37.0');
  assert.equal(tr.translate('Exited with code 1.'), '退出码 1。');
  assert.equal(tr.translate('Explored 2 files, ran 1 command'), '已探索 2 个文件、已运行 1 条命令');
  assert.equal(tr.translate('Edited 1 artifact'), '已编辑 1 个产物');
  assert.equal(tr.translate('Auto (default)'), '自动（默认）');
  assert.equal(tr.translate('Voice (experimental)'), 'Voice（实验性）');
  assert.equal(tr.translate('Gemini (latest)'), 'Gemini（最新）');
  assert.equal(tr.translate('Preview (unavailable)'), 'Preview（不可用）');
  assert.equal(tr.translate('Use banked reset (2 left)'), '使用储备重置（剩余 2 次）');
  assert.equal(tr.translate('· Expires Dec 31 (27d left)'), '· Dec 31 过期（剩余 27 天）');
  assert.equal(tr.translate('3 left'), '剩余 3');
  assert.equal(tr.translate('2 available'), '可用 2');
  assert.equal(tr.translate('2 tasks running'), '2 个任务运行中');
  assert.equal(tr.translate('Show 5 more (12 remaining)'), '显示更多 5 项（剩余 12 项）');
  assert.equal(tr.translate('Send all (4)'), '全部发送 (4)');
  assert.equal(tr.translate('Show in Sidebar (2/5)'), '在侧边栏显示 (2/5)');
  assert.equal(tr.translate('Step 2 of 5'), '第 2/5 步');
  assert.equal(tr.translate('Question 1 of 3'), '第 1/3 题');
  assert.equal(tr.translate('Turn 3 of 8'), '第 3/8 轮');
  assert.equal(tr.translate('Fold lines 10-25'), '折叠第 10-25 行');
  assert.equal(tr.translate('Marked 3 conversations as read'), '已将 3 个对话标记为已读');
  assert.equal(tr.translate('Trust folders in demo?'), '信任 demo 中的文件夹？');
  assert.equal(tr.translate('Changes take effect after restarting Antigravity.'), '重启 Antigravity 后更改生效。');
  assert.equal(tr.translate('Saved Gemini API key ending in 1234'), '已保存尾号为 1234 的 Gemini API 密钥');
  assert.equal(tr.translate('No sites match “example”.'), '没有匹配“example”的站点');
  assert.equal(tr.translate('No plugins found for "foo".'), '未找到匹配“foo”的插件。');
  assert.equal(
    tr.translate('Low contrast ratio (2.1:1). Text may be hard to read.'),
    '对比度偏低（2.1:1），文字可能不易辨认。'
  );
  assert.equal(tr.translate('Using browser · example.com'), '正在使用浏览器 · example.com');
  assert.equal(tr.translate('Waiting for command completion (up to 30 seconds)'), '正在等待命令完成（最多 30 秒）');
  assert.equal(tr.translate('Always allow Slack (still asks before deleting or sending)'), '始终允许 Slack（删除或发送前仍会询问）');
  assert.equal(tr.translate('Never allow Terminal'), '从不允许 Terminal');
  assert.equal(tr.translate('Context window 23% full'), '上下文窗口已用 23%');
  assert.equal(
    tr.translate('Context window about 50% full, compacted since the last response'),
    '上下文窗口约已用 50%，自上次回复后已压缩'
  );
  assert.equal(tr.translate('50% of the context window used'), '上下文窗口已用 50%');
  assert.equal(tr.translate('Process exited with code 1.'), '进程已退出，退出码 1。');
  assert.equal(tr.translate('Editing app.ts'), '正在编辑 app.ts');
  assert.equal(tr.translate('Reading README.md'), '正在读取 README.md');
  assert.equal(tr.translate('Listing src'), '正在列出目录 src');
  assert.equal(tr.translate('Searching i18n'), '正在搜索 i18n');
  assert.equal(tr.translate('1 Help · 2 Side Questions'), '1 条帮助 · 2 条旁路提问');
  assert.equal(tr.translate('2 Side Questions'), '2 条旁路提问');
  assert.equal(tr.translate('View 2 side questions'), '查看 2 条旁路提问');
  assert.equal(
    tr.translate('Load older messages, showing 59 of 2753'),
    '加载更早消息，当前显示 59/2753'
  );
  assert.equal(tr.translate('Project: antigravity-theme'), '项目：antigravity-theme');
  assert.equal(tr.translate('Push 2 commits to main'), '推送 2 个提交到 main');
  assert.equal(tr.translate('Pushed 2 commits to origin.'), '已推送 2 个提交到 origin。');
  assert.equal(tr.translate('Committed to main.'), '已提交到 main。');
  assert.equal(tr.translate('Amended commit on main.'), '已修正 main 上的提交。');
  assert.equal(
    tr.translate(
      "You have 2 conversations in progress. Updating will cancel them and you'll need to manually restart them."
    ),
    '当前有 2 个进行中的对话。更新将取消这些对话，完成后需手动重启。'
  );
  assert.equal(tr.translate('Maximum 10 attachments reached'), '已达到最多 10 个附件上限');
  assert.equal(tr.translate('Nothing is running on port 3000'), '端口 3000 上没有运行任何服务');
  assert.equal(
    tr.translate('The preview did not respond on port 3000.'),
    '端口 3000 上的预览未响应。'
  );
  assert.equal(tr.translate('Preview unavailable — timeout'), '无法预览 — timeout');
  assert.equal(tr.translate('Downloads, 50% complete'), '正在下载，已完成 50%');
  assert.equal(tr.translate('Playback speed 1.5x'), '播放速度 1.5x');
  assert.equal(tr.translate('Zoom 125%, reset to fit'), '缩放 125%，点击重置为适配视图');
  assert.equal(tr.translate('Retrying transcription (attempt 2)…'), '正在重试转写（第 2 次尝试）…');
  assert.equal(tr.translate("Typed 'hello' in Browser"), '已在浏览器中输入“hello”');
  assert.equal(tr.translate("Typing 'hello' in Browser"), '正在浏览器中输入“hello”');
  assert.equal(tr.translate('Plan, 2 of 5 steps done'), '计划，已完成 2/5 步');
  assert.equal(tr.translate('Move this conversation to "Demo"?'), '将此对话移至“Demo”？');
  assert.equal(tr.translate('No matching languages for "abc"'), '没有匹配“abc”的语言');
  assert.equal(
    tr.translate(
      '2 agents working quietly in the background. Anything that needs your input will show up here.'
    ),
    '2 个 Agent 正在后台静默工作。需要您介入的事项会显示在这里。'
  );
  assert.equal(
    tr.translate('Compare responses from 3 models side-by-side to find the best result.'),
    '并排对比 3 个模型的回复，择优选择最佳结果。'
  );
  assert.equal(tr.translate('Configure GitHub'), '配置 GitHub');
  assert.equal(tr.translate('Open in Cursor'), '在 Cursor 中打开');
  assert.equal(tr.translate('Run task now'), '立即运行 task');
  // Prevent generic-verb half-translation regressions & cover updated client templates
  assert.equal(tr.translate('Remove context from app.ts'), '移除 app.ts 的上下文');
  assert.equal(tr.translate('Remove from Workspace'), '从工作区中移除');
  assert.equal(tr.translate('Remove from MyList'), '从 MyList 中移除');
  assert.equal(tr.translate('Allow running this command?'), '允许运行此命令？');
  assert.equal(
    tr.translate('Save rule to always allow reading this URL?'),
    '保存规则以始终允许读取此链接？'
  );
  assert.equal(tr.translate('2 banked resets'), '2 次储备重置');
  assert.equal(tr.translate(', expires Dec 31'), '，Dec 31 过期');
  assert.equal(tr.translate('Until Tomorrow, 9:00 AM.'), '延后至明天 9:00 AM。');
  assert.equal(tr.translate('Until Mon 9:00 AM.'), '延后至周一 9:00 AM。');
  assert.equal(tr.translate('Stop 3 selected'), '停止已选的 3 项');
  assert.equal(tr.translate('Show Demo in sidebar'), '在侧边栏显示 Demo');
  assert.equal(tr.translate('Hide Demo from sidebar'), '从侧边栏隐藏 Demo');
  assert.equal(tr.translate('Voice Speed, 1.5x'), '语音速度，1.5x');
  assert.equal(tr.translate('Cost summary: $0.12'), '费用概览：$0.12');
  assert.equal(tr.translate('Open Settings for Accessibility'), '打开「Accessibility」设置');
  assert.equal(
    tr.translate('Waiting for approval to run (unsandboxed): ls -la'),
    '正在等待批准在沙箱外运行：ls -la'
  );
  assert.equal(
    tr.translate("This deletes 3 call recordings (1.2 MB) from your machine. You can't undo this."),
    '此操作将从本机删除 3 条通话录音（1.2 MB），且无法撤销。'
  );
  assert.equal(
    tr.translate('Manage workspace folders, agent settings, and permissions.'),
    '管理工作区文件夹、Agent 设置与权限。'
  );
  assert.equal(tr.translate("Couldn't archive conversation"), '无法归档对话');
  assert.equal(tr.translate('Failed to mark as unread conversation'), '标记对话为未读失败');
  assert.equal(tr.translate('This page wants to connect to a USB device'), '此页面请求连接到 USB 设备');
  assert.equal(tr.translate('Select Sidebar Item 4'), '选择侧边栏第 4 项');
  assert.equal(tr.translate('Go to page 5'), '跳转到第 5 页');
  assert.equal(tr.translate('Input: 12K tokens'), 'Input：12K tokens');
  assert.equal(tr.translate('Blocked origin "https://evil.test"'), '已阻止来源“https://evil.test”');
  assert.equal(
    tr.translate('MyBundle. Managed by your organization.'),
    'MyBundle。由您所在的组织托管。'
  );
  // Schedule / cron / timer / status bar / browser & timeline step templates
  assert.equal(tr.translate('cron (*/5 * * * *)'), '定时任务 (*/5 * * * *)');
  assert.equal(tr.translate('timer (60s)'), '计时器 (60s)');
  assert.equal(tr.translate('Waiting for 2 timers'), '正在等待 2 个计时器');
  assert.equal(tr.translate('Waiting for 8m timer, 28s left'), '正在等待 8 分钟计时器，剩余 28 秒');
  assert.equal(
    tr.translate('Waiting for 8m timer, 1m 28s left'),
    '正在等待 8 分钟计时器，剩余 1 分钟 28 秒'
  );
  assert.equal(tr.translate('Waiting for 2 timers, <1m left'), '正在等待 2 个计时器，剩余不到 1 分钟');
  assert.equal(tr.translate('28s left'), '剩余 28 秒');
  assert.equal(tr.translate('<1m left'), '剩余不到 1 分钟');
  assert.equal(tr.translate('2m timer: Timer has expired'), '2 分钟计时器：计时器已到期');
  assert.equal(tr.translate('30s timer: Timer cancelled'), '30 秒计时器：计时器已取消');
  assert.equal(tr.translate('2m timer'), '2 分钟计时器');
  assert.equal(tr.translate('Timer has expired'), '计时器已到期');
  assert.equal(tr.translate('Waiting for your input: confirm action'), '正在等待您的输入：confirm action');
  assert.equal(tr.translate('Waiting on subagent'), '正在等待子 Agent');
  assert.equal(tr.translate('Thought for'), '已思考');
  assert.equal(tr.translate('Thinking for'), '正在思考');
  assert.equal(tr.translate('Running for'), '已运行');
  assert.equal(
    tr.translate('Model unavailable, retrying (attempt 2/5)'),
    '模型暂不可用，正在重试（第 2/5 次尝试）'
  );
  assert.equal(
    tr.translate('Model unavailable, retrying in 5s (attempt 2/5)'),
    '模型暂不可用，5 秒后重试（第 2/5 次尝试）'
  );
  assert.equal(
    tr.translate('Retrying transcription (attempt 2/3)'),
    '正在重试转写（第 2/3 次尝试）'
  );
  assert.equal(tr.translate('Running “Daily digest” now'), '正在立即运行“Daily digest”');
  assert.equal(tr.translate('Error while running: command failed'), '运行时出错：command failed');
  assert.equal(tr.translate('Turn: 2/5'), '轮次：2/5');
  assert.equal(tr.translate('Commit abc1234'), '提交 abc1234');
  assert.equal(
    tr.translate('Your 5-hour usage limit has been reached. It will refresh on Dec 10, 8:00 PM.'),
    '您的 5 小时使用限额已用尽，将于 Dec 10, 8:00 PM 重置。'
  );
  assert.equal(
    tr.translate(
      'Your quota for Gemini 3 Pro will reset on Dec 10, 8:00 PM. Switch to another available model to continue.'
    ),
    'Gemini 3 Pro 的配额将于 Dec 10, 8:00 PM 重置。请切换其他可用模型继续使用。'
  );
  assert.equal(
    tr.translate(
      'Your quota for this model will reset on Dec 10, 8:00 PM. Switch to another available model to continue.'
    ),
    '当前模型的配额将于 Dec 10, 8:00 PM 重置。请切换其他可用模型继续使用。'
  );
  assert.equal(
    tr.translate(
      'You need at least 10 AI Credits to send messages. To continue using Gemini 3 Pro now, purchase more AI Credits.'
    ),
    '需要至少 10 个 AI Credits 才能发送消息。如需立即继续使用 Gemini 3 Pro，请购买更多 AI Credits。'
  );
  assert.equal(
    tr.translate(
      'You need more AI Credits to send messages. To continue using this model now, purchase more AI Credits.'
    ),
    '需要更多 AI Credits 才能发送消息。如需立即继续使用当前模型，请购买更多 AI Credits。'
  );
  assert.equal(tr.translate('Show more (5)'), '显示更多 (5)');
  assert.equal(tr.translate('Show submitted (3)'), '显示已提交 (3)');
  assert.equal(tr.translate('See 3 more conversations'), '查看另外 3 个对话');
  assert.equal(tr.translate('Hide demo from this list'), '从此列表中隐藏 demo');
  assert.equal(tr.translate('Show demo in the list again'), '在列表中重新显示 demo');
  assert.equal(
    tr.translate('Started during “Build”. Show in main conversation'),
    '启动于“Build”。在主对话中查看'
  );
  assert.equal(
    tr.translate("This deletes demo (12 MB) from your machine. You can't undo this."),
    '此操作将从本机删除 demo（12 MB），且无法撤销。'
  );
  assert.equal(
    tr.translate('Waiting for timer, 2 subagents running, 1 blocked'),
    '正在等待计时器，2 个子 Agent 运行中，1 项已阻塞'
  );
  assert.equal(tr.translate('Every 15 minutes on weekdays'), '每 15 分钟（工作日）');
  assert.equal(tr.translate('Daily at 9:00 AM'), '每天 9:00 AM');
  assert.equal(tr.translate('Monthly on the 1st at 9:00 AM'), '每月 1 日 9:00 AM');
  assert.equal(tr.translate('Today 10:30 AM'), '今天 10:30 AM');
  assert.equal(tr.translate('Clicked element "Submit"'), '已点击元素“Submit”');
  assert.equal(tr.translate('Scrolling down in Browser'), '正在浏览器中向下滚动');
  assert.equal(tr.translate('Took Screenshot'), '已截取屏幕');
  assert.equal(tr.translate('Checkpoint #3 (Steps 1–12) (Intent Only)'), '检查点 #3（第 1–12 步）（仅意图）');
  assert.equal(tr.translate('Scroll to Bottom (4 unread)'), '滚动到底部（4 条未读）');
  assert.equal(tr.translate('Still thinking, 18 seconds'), '仍在思考，已用 18 秒');
  assert.equal(tr.translate('Used MCP tool: github/get_issue'), '已调用 MCP 工具：github/get_issue');
  assert.equal(tr.translate('3 Files With Changes'), '3 个变更文件');
  assert.equal(tr.translate('2 questions'), '2 个问题');
  assert.equal(tr.translate('Showing 2 of 5 instances'), '当前显示 2/5 个实例');
  assert.equal(tr.translate("Couldn't connect to GitHub"), '无法连接到 GitHub');
  assert.equal(tr.translate('Demo (Archived)'), 'Demo（已归档）');
  // Antigravity v2.40.0 dynamic templates
  assert.equal(tr.translate('Out of quota · resets in 2h 10m'), '配额已用尽 · 2 小时 10 分钟后重置');
  assert.equal(tr.translate('Accept invitation to Core'), '接受 Core 的邀请');
  assert.equal(tr.translate('Decline invitation to Core'), '拒绝 Core 的邀请');
  assert.equal(tr.translate('2 invitations, review project invitations'), '2 条邀请，查看项目邀请');
  assert.equal(
    tr.translate('3 plugins. Disabling or removing the bundle applies only to the ones it installed.'),
    '3 个插件。禁用或移除此插件包仅影响由其安装的插件。'
  );
  assert.equal(
    tr.translate('Imported 4 cookies from Chrome Default and reloaded example.com.'),
    '已从 Chrome Default 导入 4 条 Cookie 并重新加载 example.com。'
  );
  assert.equal(
    tr.translate('Imported 3 cookies for 2 sites from Chrome. No cookies found for a.com in Chrome.'),
    '已从 Chrome 为 2 个站点导入 3 条 Cookie。未在 Chrome 中找到 a.com 的 Cookie。'
  );
  assert.equal(
    tr.translate("Imported 2 cookies for 1 site; couldn't import b.com."),
    '已为 1 个站点导入 2 条 Cookie；无法导入 b.com。'
  );
  assert.equal(tr.translate('See more plugins'), '查看更多插件');
  assert.equal(tr.translate('Scroll to: Summary on page 4'), '滚动至第 4 页：Summary');
  assert.equal(tr.translate('Highlight annotation on page 3'), '第 3 页上的 Highlight 批注');
  // Background agent singular/plural + browser actuation + settings/template gaps
  assert.equal(
    tr.translate('1 agent is working quietly in the background. Anything that needs your input will show up here.'),
    '1 个 Agent 正在后台静默工作。需要您介入的事项会显示在这里。'
  );
  assert.equal(
    tr.translate('2 agents are working quietly in the background. Anything that needs your input will show up here.'),
    '2 个 Agent 正在后台静默工作。需要您介入的事项会显示在这里。'
  );
  assert.equal(tr.translate('Clicking'), '正在点击');
  assert.equal(tr.translate('Double-clicking'), '正在双击');
  assert.equal(tr.translate('Hovering'), '正在悬停');
  assert.equal(tr.translate('Typing'), '正在输入');
  assert.equal(tr.translate('Pressing Space'), '正在按空格键');
  assert.equal(tr.translate('Pressing key'), '正在按键');
  assert.equal(tr.translate('Pressing Enter'), '正在按下 Enter');
  assert.equal(tr.translate('Pressing Cmd+K in Browser'), '正在浏览器中按下 Cmd+K');
  assert.equal(tr.translate('Pressed Cmd+K in Browser'), '已在浏览器中按下 Cmd+K');
  assert.equal(tr.translate('Scrolling up'), '正在向上滚动');
  assert.equal(tr.translate('Scrolling down'), '正在向下滚动');
  assert.equal(tr.translate('Scrolling left'), '正在向左滚动');
  assert.equal(tr.translate('Scrolling right'), '正在向右滚动');
  assert.equal(tr.translate('Opening github.com'), '正在打开 github.com');
  assert.equal(tr.translate('in Browser'), '在浏览器中');
  assert.equal(tr.translate('Manage project settings.'), '管理项目设置。');
  assert.equal(tr.translate('Manage project agent settings and permissions.'), '管理项目 Agent 设置与权限。');
  assert.equal(tr.translate('Manage workspace settings.'), '管理工作区设置。');
  assert.equal(tr.translate('Manage workspace agent settings and permissions.'), '管理工作区 Agent 设置与权限。');
  assert.equal(tr.translate('See 4 more comments'), '查看另外 4 条评论');
  assert.equal(tr.translate('See 2 more threads'), '查看另外 2 个话题');
  assert.equal(tr.translate('No plugins found for'), '未找到插件：');
  assert.equal(tr.translate('No results found for'), '未找到结果：');
  assert.equal(tr.translate('Conversation 1'), '对话 1');
  assert.equal(tr.translate('Conversation A'), '对话 A');
  // Generic verb rules must not partially mangle full English prose sentences
  assert.equal(tr.translate('Open the file and check it.'), null);
  assert.equal(tr.translate('Reading this sentence ends cleanly.'), null);
  assert.equal(tr.translate('Opening the file failed.'), null);
  assert.equal(tr.translate('Conversation should stay untouched.'), null);
});

test('loadI18nOverrides reads valid files and degrades safely on missing or broken JSON', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-i18n-test-'));
  try {
    const missing = path.join(dir, 'i18n.override.json');
    assert.deepEqual(loadI18nOverrides(missing), {});

    fs.writeFileSync(
      missing,
      JSON.stringify({ _note: 'user override', Settings: '偏好设置', '/plan': 'skip' }),
      'utf8'
    );
    assert.deepEqual(loadI18nOverrides(missing), { Settings: '偏好设置' });

    fs.writeFileSync(missing, '{ broken json', 'utf8');
    assert.deepEqual(loadI18nOverrides(missing), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mountI18n translates UI, respects exclusions and protected aria-labels, and restores cleanly', () => {
  interface MockEl {
    nodeType: 1;
    tagName: string;
    attrs: Map<string, string>;
    parentElement: MockEl | null;
    parentNode: MockEl | null;
    previousElementSibling: MockEl | null;
    isConnected: boolean;
    textContent: string;
    matchTokens: string[];
    closest: (sel: string) => MockEl | null;
    matches: (sel: string) => boolean;
    getAttribute: (k: string) => string | null;
    setAttribute: (k: string, v: string) => void;
    removeAttribute: (k: string) => void;
    hasAttribute: (k: string) => boolean;
    querySelector: (sel: string) => MockEl | null;
    querySelectorAll: (sel: string) => MockEl[];
  }

  interface MockText {
    nodeType: 3;
    nodeValue: string;
    parentElement: MockEl;
    parentNode: MockEl;
    previousSibling?: MockText | null;
    isConnected: boolean;
  }

  const mkEl = (
    tagName: string,
    opts?: {
      attrs?: Record<string, string>;
      matchTokens?: string[];
      parent?: MockEl | null;
      prevSibling?: MockEl | null;
      textContent?: string;
      queryMap?: Record<string, MockEl | null>;
    }
  ): MockEl => {
    const attrs = new Map(Object.entries(opts?.attrs ?? {}));
    const matchTokens = opts?.matchTokens ?? [];
    const parent = opts?.parent ?? null;
    const queryMap = opts?.queryMap ?? {};
    const el: MockEl = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      attrs,
      parentElement: parent,
      parentNode: parent,
      previousElementSibling: opts?.prevSibling ?? null,
      isConnected: true,
      textContent: opts?.textContent ?? '',
      matchTokens,
      matches(sel: string) {
        const parts = sel.split(',').map((s) => s.trim());
        for (const p of parts) {
          if (p.toLowerCase() === el.tagName.toLowerCase()) return true;
          for (const tok of matchTokens) {
            if (p === tok || p.includes(tok)) return true;
          }
        }
        return false;
      },
      closest(sel: string) {
        if (el.matches(sel)) return el;
        return parent ? parent.closest(sel) : null;
      },
      getAttribute(k: string) {
        return attrs.has(k) ? attrs.get(k)! : null;
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, String(v));
      },
      removeAttribute(k: string) {
        attrs.delete(k);
      },
      hasAttribute(k: string) {
        return attrs.has(k);
      },
      querySelector(sel: string) {
        return queryMap[sel] ?? null;
      },
      querySelectorAll() {
        return [];
      },
    };
    return el;
  };

  const mkText = (text: string, parent: MockEl, prevSibling?: MockText | null): MockText => {
    parent.textContent = text;
    return {
      nodeType: 3,
      nodeValue: text,
      parentElement: parent,
      parentNode: parent,
      previousSibling: prevSibling ?? null,
      isConnected: true,
    };
  };

  const normalBtn = mkEl('SPAN');
  const normalText = mkText('Settings', normalBtn);

  const dialog = mkEl('DIV', { matchTokens: ['[role="dialog"]'] });
  const planSpan = mkEl('SPAN', { parent: dialog });
  const planText = mkText('Plan', planSpan);

  const overviewPanel = mkEl('DIV', { matchTokens: ['[data-testid="overview-panel"]'] });
  const overviewGoalsSpan = mkEl('SPAN', { parent: overviewPanel });
  const overviewGoalsText = mkText('Goals', overviewGoalsSpan);
  const overviewArtifactRow = mkEl('BUTTON', {
    parent: overviewPanel,
    matchTokens: ['[data-testid="artifact-row"]'],
  });
  const overviewItemGoalsText = mkText('Goals', overviewArtifactRow);
  const outsideGoalsSpan = mkEl('SPAN');
  const outsideGoalsText = mkText('Goals', outsideGoalsSpan);

  const codeBlock = mkEl('CODE');
  const codeText = mkText('Settings', codeBlock);

  const toolbarCard = mkEl('DIV', { matchTokens: ['#agt-toolbar-card'] });
  const toolbarText = mkText('Settings', toolbarCard);

  const projectHeader = mkEl('DIV', { matchTokens: ['[data-testid="project-header"]'] });
  const projectNameText = mkText('Review', projectHeader);

  const modelMenuItem = mkEl('DIV', { matchTokens: ['[role="menuitem"]'] });
  const modelNewBadge = mkEl('SPAN', { parent: modelMenuItem });
  const modelNewBadgeText = mkText('New', modelNewBadge);

  const sidecarNewBtn = mkEl('BUTTON', { matchTokens: ['[data-testid="sidecar-new-button"]'] });
  const sidecarNewBtnText = mkText('New', sidecarNewBtn);

  const normalAriaBtn = mkEl('BUTTON', { attrs: { 'aria-label': 'More options', title: 'Settings' } });
  const protectedCancelBtn = mkEl('BUTTON', {
    attrs: { 'aria-label': 'Cancel', title: 'Cancel' },
    matchTokens: ['[data-testid="input-cancel-button"]'],
  });
  const searchInput = mkEl('INPUT', {
    attrs: { placeholder: 'Search settings', 'aria-label': 'Message input' },
  });
  const ctxUsagePanel = mkEl('DIV', {
    matchTokens: ['[data-testid="context-usage-panel"]'],
  });
  const ctxUsageSpan = mkEl('SPAN', { parent: ctxUsagePanel });
  const ctxUsageOfText = mkText(' of', ctxUsageSpan);
  const outsideOfSpan = mkEl('SPAN');
  const outsideOfText = mkText(' of', outsideOfSpan);

  // Model thinking effort labels remain untranslated English across model selector surfaces
  const modelTrigger = mkEl('BUTTON', { matchTokens: ['[data-testid="model-selector-trigger"]'] });
  const effortTriggerSpan = mkEl('SPAN', { parent: modelTrigger });
  const effortTriggerText = mkText('Extra High', effortTriggerSpan);
  const effortOptionSpan = mkEl('SPAN', { matchTokens: ['[data-testid="model-selector-effort-option"]'] });
  const effortOptionText = mkText('Minimal', effortOptionSpan);
  const effortGroupSib = mkEl('SPAN', { attrs: { 'data-testid': 'model-selector-effort-group' } });
  const effortListPillSpan = mkEl('SPAN', { prevSibling: effortGroupSib });
  const effortListPillText = mkText('High', effortListPillSpan);
  const outsideHighSpan = mkEl('SPAN');
  const outsideHighText = mkText('High', outsideHighSpan);

  // Sidebar "now" timestamp vs plain "now" outside
  const sidebarRow = mkEl('DIV', { matchTokens: ['[data-testid="conversation-row-sidebar"]'] });
  const sidebarNowSpan = mkEl('SPAN', { parent: sidebarRow });
  const sidebarNowText = mkText('now', sidebarNowSpan);
  const outsideNowSpan = mkEl('SPAN');
  const outsideNowText = mkText('now', outsideNowSpan);

  // Customize Sections menu consistency for Overview labels
  const customizeHeading = mkEl('DIV', { textContent: 'Customize Sections' });
  const customizeGroup = mkEl('DIV', {
    matchTokens: ['[role="group"]'],
    queryMap: { '[role="presentation"]': customizeHeading },
  });
  const customizeGoalsItem = mkEl('DIV', {
    parent: customizeGroup,
    matchTokens: ['[role="menuitemcheckbox"]'],
  });
  const customizeGoalsText = mkText('Goals', customizeGoalsItem);

  // Automation schedule sentence "Runs" verb vs section heading "Runs"
  const autoScheduleBtn = mkEl('BUTTON');
  const autoSentenceP = mkEl('P', {
    queryMap: { '[data-testid="automation-schedule-value"]': autoScheduleBtn },
  });
  const autoRunsText = mkText('Runs', autoSentenceP);
  const sectionRunsSpan = mkEl('SPAN');
  const sectionRunsText = mkText('Runs', sectionRunsSpan);

  // Topic feed user thread title/summary protection vs built-in "Untitled thread" placeholder
  const threadUserTitle = mkEl('SPAN', { matchTokens: ['[data-testid="topic-feed-thread-title"]'] });
  const threadUserTitleText = mkText('Settings', threadUserTitle);
  const threadUntitled = mkEl('SPAN', { matchTokens: ['[data-testid="topic-feed-thread-title"]'] });
  const threadUntitledText = mkText('Untitled thread', threadUntitled);
  const threadSummary = mkEl('DIV', { matchTokens: ['[data-testid="topic-feed-thread-summary"]'] });
  const threadSummaryText = mkText('Settings', threadSummary);

  // React split numeric-unit text nodes ("3" + " subagents") vs standalone "subagents"
  const subagentCountSpan = mkEl('SPAN');
  const subagentNumText = mkText('3', subagentCountSpan);
  const subagentUnitText = mkText(' subagents', subagentCountSpan, subagentNumText);
  const bareSubagentsSpan = mkEl('SPAN');
  const bareSubagentsText = mkText('subagents', bareSubagentsSpan);

  const allEls = [
    normalBtn,
    dialog,
    planSpan,
    overviewPanel,
    overviewGoalsSpan,
    overviewArtifactRow,
    outsideGoalsSpan,
    codeBlock,
    toolbarCard,
    projectHeader,
    modelMenuItem,
    modelNewBadge,
    sidecarNewBtn,
    normalAriaBtn,
    protectedCancelBtn,
    searchInput,
    ctxUsagePanel,
    ctxUsageSpan,
    outsideOfSpan,
    modelTrigger,
    effortTriggerSpan,
    effortOptionSpan,
    effortListPillSpan,
    outsideHighSpan,
    sidebarRow,
    sidebarNowSpan,
    outsideNowSpan,
    customizeGroup,
    customizeGoalsItem,
    autoSentenceP,
    sectionRunsSpan,
    threadUserTitle,
    threadUntitled,
    threadSummary,
    subagentCountSpan,
    bareSubagentsSpan,
  ];
  const allTexts = [
    normalText,
    planText,
    overviewGoalsText,
    overviewItemGoalsText,
    outsideGoalsText,
    codeText,
    toolbarText,
    projectNameText,
    modelNewBadgeText,
    sidecarNewBtnText,
    ctxUsageOfText,
    outsideOfText,
    effortTriggerText,
    effortOptionText,
    effortListPillText,
    outsideHighText,
    sidebarNowText,
    outsideNowText,
    customizeGoalsText,
    autoRunsText,
    sectionRunsText,
    threadUserTitleText,
    threadUntitledText,
    threadSummaryText,
    subagentUnitText,
    bareSubagentsText,
  ];
  const walkSequence: Array<MockEl | MockText> = [
    normalBtn,
    normalText,
    planSpan,
    planText,
    overviewGoalsSpan,
    overviewGoalsText,
    overviewArtifactRow,
    overviewItemGoalsText,
    outsideGoalsSpan,
    outsideGoalsText,
    codeBlock,
    codeText,
    toolbarCard,
    toolbarText,
    projectHeader,
    projectNameText,
    modelNewBadge,
    modelNewBadgeText,
    sidecarNewBtn,
    sidecarNewBtnText,
    normalAriaBtn,
    protectedCancelBtn,
    searchInput,
    ctxUsageSpan,
    ctxUsageOfText,
    outsideOfSpan,
    outsideOfText,
    effortTriggerSpan,
    effortTriggerText,
    effortOptionSpan,
    effortOptionText,
    effortListPillSpan,
    effortListPillText,
    outsideHighSpan,
    outsideHighText,
    sidebarNowSpan,
    sidebarNowText,
    outsideNowSpan,
    outsideNowText,
    customizeGoalsItem,
    customizeGoalsText,
    autoSentenceP,
    autoRunsText,
    sectionRunsSpan,
    sectionRunsText,
    threadUserTitle,
    threadUserTitleText,
    threadUntitled,
    threadUntitledText,
    threadSummary,
    threadSummaryText,
    subagentCountSpan,
    subagentUnitText,
    bareSubagentsSpan,
    bareSubagentsText,
  ];

  const bodyEl = mkEl('BODY');
  bodyEl.querySelectorAll = () =>
    allEls.filter(
      (el) =>
        el.hasAttribute('data-agt-i18n-orig-title') ||
        el.hasAttribute('data-agt-i18n-orig-placeholder') ||
        el.hasAttribute('data-agt-i18n-orig-aria-label')
    );

  let disconnected = false;
  class MockMutationObserver {
    observe() {}
    disconnect() {
      disconnected = true;
    }
  }

  const prevDoc = globalThis.document;
  const prevNodeFilter = globalThis.NodeFilter;
  const prevObserver = globalThis.MutationObserver;

  try {
    (globalThis as Record<string, unknown>).NodeFilter = {
      SHOW_ELEMENT: 1,
      SHOW_TEXT: 4,
      FILTER_ACCEPT: 1,
      FILTER_REJECT: 2,
      FILTER_SKIP: 3,
    };
    (globalThis as Record<string, unknown>).MutationObserver = MockMutationObserver;
    (globalThis as Record<string, unknown>).document = {
      body: bodyEl,
      createTreeWalker(_root: unknown, whatToShow: number, filter?: { acceptNode: (n: unknown) => number }) {
        const list = whatToShow === 4 ? allTexts : walkSequence;
        let idx = -1;
        let rejectedParent: MockEl | null = null;
        return {
          currentNode: null as unknown,
          nextNode() {
            while (idx + 1 < list.length) {
              idx += 1;
              const n = list[idx];
              if (rejectedParent && n.parentElement === rejectedParent) {
                continue;
              }
              rejectedParent = null;
              if (!filter) {
                this.currentNode = n;
                return true;
              }
              const verdict = filter.acceptNode(n);
              if (verdict === 2 && n.nodeType === 1) {
                rejectedParent = n;
                continue;
              }
              if (verdict === 1) {
                this.currentNode = n;
                return true;
              }
            }
            return false;
          },
        };
      },
    };

    const cleanup = mountI18n({
      baseDict: {
        Settings: '设置',
        Plan: '计划',
        Goals: '目标',
        Runs: '运行记录',
        Review: '变更审阅',
        'More options': '更多选项',
        Cancel: '取消',
        'Search settings': '搜索设置',
        'Message input': '消息输入框',
        'Untitled thread': '未命名话题',
      },
    });

    // Translated UI & contextual disambiguation
    assert.equal(normalText.nodeValue, '设置');
    assert.equal(planText.nodeValue, '订阅方案');
    assert.equal(overviewGoalsText.nodeValue, '任务目标');
    assert.equal(customizeGoalsText.nodeValue, '任务目标');
    assert.equal(overviewItemGoalsText.nodeValue, '目标');
    assert.equal(outsideGoalsText.nodeValue, '目标');
    assert.equal(effortTriggerText.nodeValue, 'Extra High');
    assert.equal(effortOptionText.nodeValue, 'Minimal');
    assert.equal(effortListPillText.nodeValue, 'High');
    assert.equal(outsideHighText.nodeValue, 'High');
    assert.equal(sidebarNowText.nodeValue, '刚刚');
    assert.equal(outsideNowText.nodeValue, 'now');
    assert.equal(autoRunsText.nodeValue, '运行于');
    assert.equal(sectionRunsText.nodeValue, '运行记录');

    // Exclusions & dynamic entity protection
    assert.equal(codeText.nodeValue, 'Settings');
    assert.equal(toolbarText.nodeValue, 'Settings');
    assert.equal(projectNameText.nodeValue, 'Review');
    assert.equal(threadUserTitleText.nodeValue, 'Settings');
    assert.equal(threadUntitledText.nodeValue, '未命名话题');
    assert.equal(threadSummaryText.nodeValue, 'Settings');
    assert.equal(subagentUnitText.nodeValue, ' 个子 Agent');
    assert.equal(bareSubagentsText.nodeValue, 'subagents');
    // Bare "New" badge stays "New" in model/menu badges, while standalone action button translates to "新建"
    assert.equal(modelNewBadgeText.nodeValue, 'New');
    assert.equal(sidecarNewBtnText.nodeValue, '新建');
    // Bare " of" converts to " /" strictly inside context-usage-panel
    assert.equal(ctxUsageOfText.nodeValue, ' /');
    assert.equal(outsideOfText.nodeValue, ' of');

    // Attributes & protected aria-label
    assert.equal(normalAriaBtn.getAttribute('aria-label'), '更多选项');
    assert.equal(normalAriaBtn.getAttribute('title'), '设置');
    assert.equal(protectedCancelBtn.getAttribute('aria-label'), 'Cancel');
    assert.equal(protectedCancelBtn.getAttribute('title'), '取消');
    assert.equal(searchInput.getAttribute('placeholder'), '搜索设置');
    assert.equal(searchInput.getAttribute('aria-label'), 'Message input');

    // Teardown restores everything cleanly
    cleanup();
    assert.equal(disconnected, true);
    assert.equal(normalText.nodeValue, 'Settings');
    assert.equal(planText.nodeValue, 'Plan');
    assert.equal(effortTriggerText.nodeValue, 'Extra High');
    assert.equal(effortOptionText.nodeValue, 'Minimal');
    assert.equal(effortListPillText.nodeValue, 'High');
    assert.equal(sidebarNowText.nodeValue, 'now');
    assert.equal(customizeGoalsText.nodeValue, 'Goals');
    assert.equal(autoRunsText.nodeValue, 'Runs');
    assert.equal(threadUntitledText.nodeValue, 'Untitled thread');
    assert.equal(subagentUnitText.nodeValue, ' subagents');
    assert.equal(ctxUsageOfText.nodeValue, ' of');
    assert.equal(normalAriaBtn.getAttribute('aria-label'), 'More options');
    assert.equal(normalAriaBtn.getAttribute('title'), 'Settings');
    assert.equal(protectedCancelBtn.getAttribute('title'), 'Cancel');
    assert.equal(searchInput.getAttribute('placeholder'), 'Search settings');
    assert.equal(normalAriaBtn.hasAttribute('data-agt-i18n-orig-aria-label'), false);
    assert.equal(searchInput.hasAttribute('data-agt-i18n-orig-placeholder'), false);
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).NodeFilter = prevNodeFilter;
    (globalThis as Record<string, unknown>).MutationObserver = prevObserver;
  }
});

test('extract-i18n AST extractor collects UI slots and templates while filtering styling noise', () => {
  const sampleJs = `
    function Panel({ title = "Settings" }) {
      const menu = [{ label: "New Conversation", description: "Start fresh" }];
      return F.createElement(
        "div",
        { className: "flex items-center gap-2 text-sm bg-muted", "data-testid": "panel-root" },
        F.createElement("button", { "aria-label": \`More actions for \${name}\`, title: "Copy link" }, "Save"),
        F.createElement("svg", { d: "M10 10 L20 20 Z", viewBox: "0 0 24 24" })
      );
    }
  `;

  const extracted = extractUiStringsFromSource(sampleJs, { fileName: 'sample.js' });
  const texts = new Set(extracted.strings.map((s) => s.text));
  const tpls = new Set(extracted.templates.map((t) => t.template));

  assert.ok(texts.has('Settings'));
  assert.ok(texts.has('New Conversation'));
  assert.ok(texts.has('Start fresh'));
  assert.ok(texts.has('Copy link'));
  assert.ok(texts.has('Save'));
  assert.ok(!texts.has('flex items-center gap-2 text-sm bg-muted'));
  assert.ok(!texts.has('panel-root'));
  assert.ok(!texts.has('M10 10 L20 20 Z'));
  assert.ok(tpls.has('More actions for {0}'));

  const diff = diffAgainstDictionary(extracted.strings, {
    Settings: '系统设置',
    'Copy Link': '复制链接',
    LegacyOldKey: '旧文案',
  });
  assert.equal(diff.coveredCount, 2); // Settings + Copy link (case-insensitive multi-word match)
  assert.equal(diff.missingCount, 3);
  assert.deepEqual(diff.stale, ['LegacyOldKey']);
});

test('mountI18n trips per-node circuit breaker when host repeatedly reverts a node', () => {
  const obsRef: { cb: ((muts: Array<{ type: string; target: unknown }>) => void) | null } = {
    cb: null,
  };
  const rafs: Array<() => void> = [];

  const parentEl = {
    nodeType: 1,
    tagName: 'SPAN',
    isConnected: true,
    parentElement: null,
    parentNode: null,
    textContent: 'Settings',
    matches: () => false,
    closest: () => null,
    hasAttribute: () => false,
    getAttribute: () => null,
    setAttribute() {},
    removeAttribute() {},
    querySelectorAll: () => [],
  };
  const textNode = {
    nodeType: 3,
    nodeValue: 'Settings',
    parentElement: parentEl,
    parentNode: parentEl,
    isConnected: true,
  };
  const bodyEl = {
    ...parentEl,
    tagName: 'BODY',
    querySelectorAll: () => [],
  };

  class MockObs {
    constructor(cb: (muts: Array<{ type: string; target: unknown }>) => void) {
      obsRef.cb = cb;
    }
    observe() {}
    disconnect() {}
  }

  const prevDoc = globalThis.document;
  const prevNf = globalThis.NodeFilter;
  const prevObs = globalThis.MutationObserver;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;

  try {
    (globalThis as Record<string, unknown>).NodeFilter = {
      SHOW_ELEMENT: 1,
      SHOW_TEXT: 4,
      FILTER_ACCEPT: 1,
      FILTER_REJECT: 2,
      FILTER_SKIP: 3,
    };
    (globalThis as Record<string, unknown>).MutationObserver = MockObs;
    (globalThis as Record<string, unknown>).requestAnimationFrame = (fn: () => void) => {
      rafs.push(fn);
      return rafs.length;
    };
    (globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};
    (globalThis as Record<string, unknown>).document = {
      body: bodyEl,
      createTreeWalker() {
        let idx = -1;
        return {
          currentNode: null as unknown,
          nextNode() {
            idx += 1;
            if (idx === 0) {
              this.currentNode = textNode;
              return true;
            }
            return false;
          },
        };
      },
    };

    const cleanup = mountI18n({ baseDict: { Settings: '系统设置' } });
    assert.equal(textNode.nodeValue, '系统设置');

    // Simulate a hostile host loop reverting the text back to English 12 times in <1s
    let retranslations = 0;
    for (let i = 0; i < 12; i += 1) {
      textNode.nodeValue = 'Settings';
      obsRef.cb?.([{ type: 'characterData', target: textNode }]);
      const batch = rafs.splice(0, rafs.length);
      for (const fn of batch) fn();
      if (textNode.nodeValue === '系统设置') retranslations += 1;
    }

    // Circuit breaker must trip well before 12 iterations and leave the node alone afterward
    assert.ok(retranslations <= 6, `expected circuit breaker to trip <= 6, got ${retranslations}`);
    assert.equal(textNode.nodeValue, 'Settings');
    cleanup();
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).NodeFilter = prevNf;
    (globalThis as Record<string, unknown>).MutationObserver = prevObs;
    (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
    (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCancel;
  }
});

test('dynamic rules skip strings containing CJK so native Chinese mixed copy is never overwritten', () => {
  const tr = createTextTranslator(BASE_ZH_CN_DICT, { 自定义键: '手动覆写' });

  // Native Chinese strings with English suffixes or tokens must remain untouched by dynamic rules
  assert.equal(tr.translate('模型 (default)'), null);
  assert.equal(tr.translate('对话 (Archived)'), null);
  assert.equal(tr.translate('输入: 1,200 tokens'), null);
  assert.equal(tr.translate('全部模型 Weekly limit'), null);
  assert.equal(tr.translate('批注 annotations on page 3'), null);
  assert.equal(tr.translate('已失败. Click to retry.'), null);

  // Explicit exact dictionary keys (including mixed-script English keys or user overrides) still work
  assert.equal(
    tr.translate('Search languages to add (e.g. English, Spanish, 中文, yue)...'),
    '搜索要添加的语言（例如 English、Spanish、中文、yue）...'
  );
  assert.equal(tr.translate('自定义键'), '手动覆写');

  // Untranslated English strings still fall back cleanly
  assert.equal(tr.translate('5/5 steps'), '5/5 步');
  assert.equal(tr.translate('4m ago'), '4 分钟前');
});
