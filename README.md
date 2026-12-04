# Antigravity Helper

**简体中文** | [English](README.en.md)

给 Antigravity 桌面端补上实时上下文与额度面板、任务进度、本地用量分析、中文界面和自定义外观的本地助手。

> 不改客户端安装包 · 不拦截模型请求 · 零第三方运行依赖 · 所有开关都在原生设置页里 · 随时可一键卸载还原

![Antigravity Helper 界面效果：底栏上下文与 5h/7d 额度悬浮卡、右侧任务进度与会话统计](docs/assets/zh/toolbar-card.png)

## 装它能解决什么问题

日常重度使用 Antigravity 时，有几件经常让人摸不着头脑的事：上下文快满了没提醒、5 小时和 7 天额度剩多少得切设置页看、长任务卡住时不知道工具跑到哪一步、输出变慢不知道是不是缓存掉了、截屏分享还得手动遮挡项目名。

Antigravity Helper 就是围绕这些日常痛点做的本地增强工具：

1. **发消息前心里有底**：输入框底栏直接显示上下文占用、5h / 7d 剩余额度、生成速度 `tok/s` 和缓存命中率，悬停可看重置倒计时和人民币 / 美元费用估算。
2. **长任务不再盲等**：右侧栏实时列出当前轮次的工具调用步骤、耗时和会话总消耗，左侧会话列表带实时计时。
3. **用量与卡顿有据可查**：首页看 52 周活跃热力图，侧边栏进「会话调用日志」查单次请求和缓存骤降，进「应用性能」看渲染负载。
4. **顺手且克制**：按需一键切中文界面、换背景壁纸、给项目名和账号打码、右键唤出常用斜杠命令，界面样式直接沿用客户端本身的明暗主题与字体，不突兀。

## 安不安全，会不会弄坏客户端

- **不改动原客户端**：底层由本地 Node.js 守护进程通过 Chrome DevTools Protocol (CDP) 连接页面，不会修改 `Antigravity.app` 或 `Antigravity.exe`。
- **只读本地数据**：统计和日志只读取前端内存状态与本地只读会话数据库，不代理、不拦截、也不改动任何模型请求。
- **随时彻底还原**：在设置页关掉总开关，或执行一次 `uninstall`，所有注入节点、样式、后台自启和快捷方式参数都会恢复原样。

## 快速安装

需要 **Node.js `>= 22.13.0`** 与 **Antigravity 桌面端**。

> 平台支持：macOS 已完成真机长期实测；Windows 与 Linux 已实现后台自启与快捷方式补参并通过 GitHub Actions 自动化验证，欢迎反馈真机体验。

### 一行命令安装（推荐）

直接从 GitHub Release 下载预构建产物并校验 SHA-256，安装过程自带步骤进度与报错提示，不需要克隆仓库或安装 pnpm：

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node
```

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node
```

安装完成后，运行一次体检命令即可确认连接状态：

```bash
# macOS / Linux
node ~/.antigravity-helper/runtime/cli.mjs doctor

# Windows PowerShell
node "$HOME\.antigravity-helper\runtime\cli.mjs" doctor
```

**首次安装怎么立即生效**：Antigravity `2.33.0+` 默认关闭调试端口，需要带 `--remote-debugging-port=0` 启动。如果安装时 Antigravity 已经开着，退掉重开一次即可（或在没有对话进行时运行一次 `cli.mjs relaunch`）。之后日常直接正常点图标打开就行：

- **macOS**：默认后台守护进程会在冷启动瞬间自动补参，不需要额外图标；如果偏好零闪屏独立启动器，安装时加 `--with-launcher --no-auto-relaunch` 会在 `~/Applications/` 生成独立 `.app`。
- **Windows / Linux**：安装时自动给桌面、开始菜单和任务栏里的 Antigravity 快捷方式（`.lnk` / `.desktop`）补上调试参数，卸载时自动还原。

<details>
<summary>其他安装方式：交给 AI 代理安装 / 从源码构建 / 透传安装参数</summary>

#### 方式二：直接让 AI 代理帮你装

把下面这段话发给 Antigravity、Claude Code、Codex 或 Cursor：

> 请参考 `https://github.com/YoYoSenRan/antigravity-helper` 根目录的 `SKILL.md`，优先通过 `install.mjs` 从 GitHub Release 一键安装 `antigravity-helper`（如网络无法访问 Release 则从源码构建安装），运行 `doctor` 验收注入状态，若当前在 Antigravity 内运行请勿强制重启宿主窗口。

#### 方式三：从源码构建安装（需要 pnpm `>= 10`）

```bash
git clone https://github.com/YoYoSenRan/antigravity-helper.git
cd antigravity-helper
pnpm install
pnpm build
node dist/cli.mjs install
```

产物会复制到 `~/.antigravity-helper/runtime/` 独立运行，装完后源码目录可以删掉。

#### 透传安装参数（例如 macOS 生成独立 `.app` 启动器）

```bash
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node - --with-launcher --no-auto-relaunch
```

</details>

## 功能详情

所有模块都在 Antigravity 原生「设置」弹窗里提供独立开关，改完即时生效。

### 1. 底栏上下文、额度与费用

- **状态胶囊**：停在输入框底栏，一眼看清上下文占用、5h / 7d 额度余量、缓存命中率与输出速率 `tok/s`。高占用、低余额或缓存偏低时自动高亮，窄窗口自动精简显示。
- **详情悬浮卡**：悬停展开与输入框等宽的卡片（点击可固定），查看 4 类 Token 占比、首字延迟 TTFT、各模型池消耗节奏、重置倒计时与本地重置时刻，以及常用 `/compact` 快捷按钮。
- **人民币 / 美元切换**：费用估算支持按 `USD` 或 `CNY` 显示，汇率可每天自动同步，也可在设置里手动锁定。

### 2. 任务进度、会话统计与隐私打码

- **实时任务进度**：显示在右侧「概览」面板中，实时同步当前轮次的工具调用列表、执行状态与单步耗时，可在概览右上角「自定义显示模块」里随时开关。
- **会话统计与子代理指标**：右侧概览底部和左侧会话悬浮窗都会展示累计 Token、缓存命中率、估算费用、平均速度、TTFT 以及思考/回答拆分；子代理行同步显示上下文占比和模型徽标。
- **运行计时与隐私打码**：左侧会话列表实时记录运行时间，结束后定格到你点开查看为止；需要截图或录屏时，可以分别对项目名称（含账号信息）和会话标题独立打码。

### 3. 首页活跃度、调用日志与性能诊断

- **首页工作强度**：新建会话首页展示近期活跃趋势、连续使用天数、52 周日历与分时热力图，以及模型调用稳定性。
- **会话调用日志**：左侧栏新增独立视图，用本地 SQLite 增量缓存汇总跨会话的每次模型请求，支持排查缓存骤降、看 12 周热力图和速度走势；点开任意一条请求就能查看完整 Token 拆解并跳回原会话。
- **应用性能面板**：查看当前窗口内存与渲染负载，按需开启「轻量渲染减负」缓解长对话掉帧（未打开面板时不轮询，不占后台资源）。

![首页工作强度与 52 周日历热力图](docs/assets/zh/home.png)

![会话调用日志概览：12 周活跃热力图、速度走势与模型分布](docs/assets/zh/monitor-overview.png)

<details>
<summary>展开查看：跨会话请求明细表与缓存骤降拆解抽屉</summary>

![会话调用日志请求明细与缓存骤降拆解抽屉](docs/assets/zh/monitor-requests.png)

</details>

### 4. 中文界面、外观、小宠与快捷操作

- **简体中文界面（默认开启）**：开箱即用，内置 2,400+ 词条与动态句式，会自动跳过代码块、终端、对话正文和文件路径；需要改译文可在 `~/.antigravity-helper/i18n.override.json` 覆写，保存即生效，设置页关闭即可切回英文。
- **主题与背景壁纸**：支持 `auto` / `light` / `dark` 主题同步；支持上传 `JPG`、`PNG`、`WebP`、`GIF`、`AVIF` 本地图片作为会话区或全窗口背景，可实时调透明度、模糊度、遮罩和填充方式，并支持按住预览原图。
- **输入框像素小宠（默认开启）**：在输入框顶边陪伴，跟随思考、生成、调工具、等确认切换动作，提供 4 套配色、1–3 只小队、停靠或巡逻、点击摸头互动及深夜咖啡彩蛋，可在设置页随时关闭。
- **右键常用命令**：在底栏胶囊或空白处右键，可直接触发 `/compact`、`/plan`、`/learn`、`/boost`、`/goal` 等 10 项常用斜杠命令；按住 `Shift + 右键` 保留系统原生菜单。

![输入框顶边像素小宠与底栏状态胶囊](docs/assets/zh/pet.gif)

![嵌入 Antigravity 原生设置弹窗的配置界面](docs/assets/zh/settings.png)

## 更新、回滚与卸载

除了在 Antigravity 设置页里直接点击检查更新、升级和回滚，也可以在终端操作（Windows 请将路径换为 `"$HOME\.antigravity-helper\runtime\cli.mjs"`）：

```bash
# 检查或执行在线更新（SHA-256 校验，保留配置，旧版自动备份）
node ~/.antigravity-helper/runtime/cli.mjs update --check
node ~/.antigravity-helper/runtime/cli.mjs update

# 退回上一个版本
node ~/.antigravity-helper/runtime/cli.mjs rollback

# 卸载（清理注入、停服并还原快捷方式，保留 config.json）
node ~/.antigravity-helper/runtime/cli.mjs uninstall

# 彻底卸载（连同 config.json 与壁纸一并删除）
node ~/.antigravity-helper/runtime/cli.mjs uninstall --purge
```

## 进阶参考与本地开发

日常使用不需要手改配置文件；如果你希望批量配置、查看目录结构或参与开发，可以展开下方说明。

<details>
<summary>配置文件 config.json 完整示例与字段说明</summary>

配置文件位于 `~/.antigravity-helper/config.json`，首次运行自动生成，保存后自动热生效：

```json
{
  "enabled": true,
  "theme": {
    "enabled": true,
    "mode": "auto"
  },
  "wallpaper": {
    "enabled": false,
    "scope": "chat",
    "fit": "cover",
    "opacity": 0.28,
    "blurPx": 2,
    "scrim": 0.45,
    "replyCard": true,
    "surfaceOpacity": 0.68
  },
  "pet": {
    "enabled": true,
    "preset": "clay",
    "motion": "dock",
    "companions": "trio",
    "glow": true,
    "toast": true,
    "interact": true,
    "nightEaster": true
  },
  "i18n": {
    "enabled": true
  },
  "currency": {
    "code": "usd",
    "cnyRate": 7.2,
    "rateSource": "auto",
    "rateUpdatedAt": null
  },
  "toolbar": {
    "enabled": true,
    "context": true,
    "quota": true,
    "showOtherPools": true,
    "actions": true
  },
  "menu": {
    "enabled": true
  },
  "sidebar": {
    "enabled": true,
    "overviewStats": true,
    "hoverStats": true,
    "maskProjectNames": false,
    "maskConversationTitles": false
  },
  "overview": {
    "progress": true
  },
  "home": {
    "enabled": true
  },
  "monitor": {
    "enabled": true
  },
  "perf": {
    "enabled": true,
    "reduceVisualEffects": false
  },
  "updates": {
    "mode": "auto"
  },
  "cdp": {
    "portFile": "",
    "fallbackPort": 9222,
    "autoRelaunch": true
  }
}
```

1. `enabled`：总开关，设为 `false` 时停止注入并清理页面。
2. `theme`：明暗主题同步与模式（`auto` / `light` / `dark`）。
3. `wallpaper`：背景壁纸范围（`chat` / `window`）、填充方式（`cover` / `contain` / `fill` / `tile` / `none`）、透明度、模糊、遮罩、AI 回复卡片开关（`replyCard`）与面板浓度（`surfaceOpacity`）。
4. `pet`：电子宠物开关、配色（`clay` / `oat` / `mist` / `slate`）、移动方式（`dock` / `walk`）、小队人数（`solo` / `duo` / `trio`）及微光、播报、互动与深夜彩蛋开关。
5. `i18n.enabled`：中文界面开关；自定义覆写文件为 `~/.antigravity-helper/i18n.override.json`（格式 `{ "English": "中文" }`）。
6. `currency`：费用展示币种（`usd` / `cny`）、汇率值与同步模式（`auto` / `manual`）。
7. `toolbar`：底栏胶囊与悬浮详情卡的上下文、额度、其他模型池与快捷操作开关。
8. `menu.enabled`：右键斜杠命令菜单开关。
9. `sidebar`：侧边栏计时、概览底部统计 `overviewStats`、悬浮窗统计 `hoverStats`、项目名打码 `maskProjectNames`、会话标题打码 `maskConversationTitles`。
10. `overview.progress`：右侧概览「任务进度」开关。
11. `home.enabled` / `monitor.enabled`：首页工作强度面板与「会话调用日志」视图开关。
12. `perf`：「应用性能」诊断视图开关 `enabled` 与「轻量渲染减负」开关 `reduceVisualEffects`。
13. `updates.mode`：检查更新方式（`auto` 自动 / `manual` 手动）。
14. `cdp`：自定义 `DevToolsActivePort` 路径、备用端口与冷启动自动补参开关。

</details>

<details>
<summary>安装目录结构与常见注意事项</summary>

```text
~/.antigravity-helper/
  config.json         # 用户配置，更新与默认卸载时保留
  i18n.override.json  # 可选中文词条覆写文件，保存后热重载
  daemon.log          # Windows / Linux 后台守护进程日志（macOS 位于 ~/Library/Logs/antigravity-helper.log）
  wallpaper/          # 上传的壁纸图片与 meta.json
  runtime/            # 当前生效的 4 个构建产物与 manifest.json
  backup/             # 上一版本备份，用于 rollback
  state/              # daemon.pid、Windows .vbs 启动脚本、更新状态与本地统计缓存
```

注意事项：

1. 不要同时运行其他基于 CDP 注入的界面脚本，避免样式和 DOM 冲突。
2. macOS 13+ 注册 `LaunchAgent` 时系统会弹出「已添加后台项目」提示，属正常行为。
3. 使用 `nvm` / `fnm` 管理 Node 版本时，如果删掉了安装时绑定的那个 Node 版本，重跑一次 `install` 即可更新后台服务的 Node 路径。
4. Windows 如遇安全软件拦截 `.vbs` 启动脚本或计划任务，可运行 `doctor` 查看具体状态并按提示放行 `state\AntigravityHelperDaemon.vbs`。

</details>

<details>
<summary>本地开发命令与源码目录结构</summary>

```bash
pnpm typecheck      # TypeScript 类型检查
pnpm build          # 打包 dist/ 并生成 dist/manifest.json
pnpm test           # 运行全部单元测试
pnpm dev            # 监听源码变动，自动热重载页面并重启守护进程
pnpm doctor         # 检查环境、安装完整性、自启状态与 CDP 连接
pnpm i18n:extract   # 从本地 Antigravity 前端产物抽词并生成词典 Diff
pnpm pack:release   # 打包 release/ 发布资产与 .tar.gz 离线包
pnpm release        # 自动计算版本号、跑检查并打 tag 触发 GitHub Release
```

```text
src/
  i18n/       内置简体中文词典 zh-CN.json
  shared/     跨端纯逻辑与数据契约（config、rpc、i18n、context、quota、currency、telemetry、progress、home、monitor、perf、pet、wallpaper、settings 等）
  runtime/    页面注入层（入口 index.ts、宿主适配 host/、功能模块 features/、底栏组件 toolbar/）
  styles/     样式入口 index.css、明暗主题 themes/ 与组件样式 components/
  node/       后台守护进程与系统集成（bridge、runner、telemetry、analytics、monitor、perf、currency、wallpaper、updater、relaunch、service、cli-ui、paths 等）
  cli/        命令行入口（install / update / rollback / uninstall / relaunch / doctor / config / start / dev）
scripts/      构建、开发监听、AST 抽词、打包与发版脚本
install.mjs   零依赖 GitHub Release 一行引导安装脚本（纯 ASCII，兼容 Windows PowerShell 5.1）
tests/        基于 node --test 的跨平台单元测试与 Windows 集成测试
```

如需变更默认标识或目录名，修改 [src/shared/meta.ts](src/shared/meta.ts) 中的 `APP_ID` 与 [package.json](package.json) 即可。

</details>
