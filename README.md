# antigravity-helper

**简体中文** | [English](README.en.md)

面向 Antigravity 桌面端的增强助手，提供上下文与额度监控、本地用量分析、任务进度、主题壁纸、中文界面与快捷操作等能力。

![antigravity-helper 界面总览：底栏上下文与 5h/7d 额度悬浮卡片、右侧任务进度与会话统计](docs/assets/zh/toolbar-card.png)

所有注入模块均沿用客户端原生字号、色彩令牌、图标比例与交互习惯。底层由本地 Node.js 守护进程通过 CDP 注入运行，零第三方运行时依赖，不修改客户端安装包，也不拦截或篡改后端请求。

## 特点

1. **贴合原生视觉**：复用宿主 CSS 变量、字号层级、明暗主题与微交互，组件观感与客户端保持一致。
2. **无侵入、可完整还原**：仅读取前端内存状态与本地只读会话数据库，不改动 `Antigravity.app` 本体；关闭总开关或卸载时立即清理所有注入样式与节点。
3. **内置设置、免手改配置**：所有功能开关、壁纸上传、宠物样式与在线更新均集成在客户端原生设置页中，保存后实时生效；后台服务具备断连自愈能力。

## 功能一览

### 底栏上下文、额度与快捷操作

- **紧凑状态胶囊**：位于输入框底栏权限按钮左侧，同屏展示上下文占用率、5h / 7d 剩余额度、输出速率 `tok/s` 与缓存命中率；高占用、低余额或缓存命中偏低时自动高亮提醒，窄窗口自动分级折叠。
- **悬浮详情卡片**：悬停展开与输入框等宽的详情面板，支持点击固定与手动刷新；展示上下文占比、剩余容量、4 类 Token 构成条、首字延迟 TTFT，以及各模型池的消耗节奏刻度、倒计时、本地重置时刻和共享模型列表。
- **快捷操作**：底栏卡片内置一键 `/compact` 等高频操作。

### 首页工作强度与会话调用日志

- **首页工作强度面板**：在新建会话首页展示近期本地活跃强度、连续活跃天数、52 周日历与分时节律热力图，以及模型调用稳定性。
- **会话调用日志**：在左侧栏「技能与自定义」下方提供「会话调用日志」独立视图，基于本地 SQLite 增量缓存展示跨会话请求明细、缓存骤降排查、近 12 周活跃热力图、速度走势与模型消耗分布；点击任意请求行可展开 Token 拆解抽屉并跳转回所属会话。

![首页工作强度面板与 52 周日历热力图](docs/assets/zh/home.png)

![会话调用日志概览：12 周活跃热力图、输出速度走势与模型消耗分布](docs/assets/zh/monitor-overview.png)

<details>
<summary>展开查看跨会话请求明细与缓存骤降拆解抽屉</summary>

![会话调用日志请求明细与缓存骤降拆解抽屉](docs/assets/zh/monitor-requests.png)

</details>

### 侧边栏、概览面板与任务进度

- **实时任务进度**：嵌在右侧「概览」面板内，展示当前轮次的工具调用步骤、执行状态、单步耗时与步骤动作汉化，可在概览右上角「自定义显示模块」菜单中随时显隐。
- **会话统计双入口与子代理指标**：在右侧「概览」面板底部提供可折叠会话统计区块，同时增强左侧会话悬浮窗，显示累计 Token、缓存命中率、估算费用、平均速度、TTFT、思考与回答拆分、模型名及最近一条用户消息；概览中的子代理行同步展示上下文占比与模型徽标。
- **运行计时与项目名称打码**：在左侧会话列表实时显示运行耗时并在完成后定格至已读；支持一键模糊左侧栏、顶部面包屑与设置弹窗中的项目名称及左下角账号信息，便于截图与录屏分享。

### 外观、壁纸、电子宠物与中文界面

- **明暗主题同步**：支持 `auto`、`light`、`dark` 三种模式，跟随客户端与系统深浅色并优先继承宿主变量。
- **自定义背景图**：支持上传本地 `JPG`、`PNG`、`WebP`、`GIF`、`AVIF` 图片（静态图上限 10 MB，GIF 上限 8 MB），可切换「仅会话区」或「全窗口」，实时调节填充方式、透明度、模糊度与护眼遮罩，并支持按住预览实景。
- **输入框电子宠物**：默认关闭；开启后在输入框顶边展示低饱和像素小宠，实时映射思考、生成、工具执行与等待确认状态，提供 4 套哑光风格、单只 / 两只 / 三只小队、固定停靠或顶边巡逻、活跃微光、热词与情景小剧场、眼神追踪与摸头拖拽互动，以及深夜热咖啡彩蛋。
- **中文界面翻译**：默认关闭，可在设置页一键开启；内置 2,400+ 词条与动态模板，自动避开代码块、终端、对话正文与项目路径，支持 `~/.antigravity-helper/i18n.override.json` 热重载覆写，关闭后立即恢复英文。

![输入框顶边像素电子宠物与底栏状态胶囊](docs/assets/zh/pet.gif)

### 右键快捷菜单、内置设置与在线更新

- **右键快捷菜单**：在底栏胶囊或对话空白处右键快速调用 `/compact`、`/learn`、`/btw`、`/plan`、`/grill-me`、`/boost`、`/goal`、`/teamwork`、`/browser`、`/schedule` 共 10 项常用斜杠命令，按住 `Shift + 右键` 保留原生菜单。
- **客户端内置设置页**：集成在 Antigravity 原生设置侧栏中，中英文文案随界面语言自动切换，修改开关即时生效。
- **定时检测与安全升级**：支持按 `off` / `6h` / `24h` / `7d` 周期检测 GitHub Release 更新，升级过程执行 SHA-256 校验并自动备份上一版本，支持在设置页或命令行一键回滚。

![嵌入 Antigravity 原生设置弹窗的插件配置页](docs/assets/zh/settings.png)

## 环境要求

1. Node.js `>= 22.13.0`
2. Antigravity 桌面端
3. 仅从源码构建时需要 pnpm `>= 10`

> 平台说明：macOS 已完成真机实测（`LaunchAgent`、冷启动补参、可选 `.app` 启动器）；Linux（`systemd --user`、`.desktop`）与 Windows（`schtasks`、`.lnk`）后台服务与启动入口已完成实现与单元测试，待真机实测。

## 快速安装

### 方式一：一行命令安装（推荐）

直接从 GitHub Release 拉取预构建产物并校验 SHA-256，不需要克隆仓库或安装 pnpm：

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node
node ~/.antigravity-helper/runtime/cli.mjs doctor
```

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node
node "$HOME\.antigravity-helper\runtime\cli.mjs" doctor
```

如需透传安装参数，例如在 macOS 生成独立启动器，在 `node` 后加 `-`：

```bash
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node - --with-launcher --no-auto-relaunch
```

### 方式二：交给 AI 代理安装

将下面提示词发给 Antigravity、Claude Code、Codex 或 Cursor：

> 请参考 `https://github.com/YoYoSenRan/antigravity-helper` 根目录的 `SKILL.md`，优先通过 `install.mjs` 从 GitHub Release 一键安装 `antigravity-helper`（如网络无法访问 Release 则从源码构建安装），运行 `doctor` 验收注入状态，若当前在 Antigravity 内运行请勿强制重启宿主窗口。

### 方式三：从源码构建安装

```bash
git clone https://github.com/YoYoSenRan/antigravity-helper.git
cd antigravity-helper
pnpm install
pnpm build
node dist/cli.mjs install
node ~/.antigravity-helper/runtime/cli.mjs doctor
```

安装完成后产物会复制到 `~/.antigravity-helper/runtime/` 独立运行，克隆的源码目录可以删除。

## 启动与调试端口说明

Antigravity `2.33.0+` 默认关闭 `DevToolsActivePort`，需要携带 `--remote-debugging-port=0` 启动：

1. **macOS 默认单图标模式**：`cdp.autoRelaunch` 默认开启。后台守护进程仅在检测到客户端冷启动 12 秒内（更新重启放宽至 25 秒）、未带调试参数且最近 15 秒无活跃对话写入时，自动平滑重启一次补上调试端口，对正在运行的会话严格豁免。
2. **macOS 独立启动器模式**：执行 `install --with-launcher --no-auto-relaunch`，在 `~/Applications/` 生成 `Antigravity (Antigravity Helper).app`，启动无闪屏且不改动原版 `Antigravity.app`。
3. **首次安装立即生效**：若安装时 Antigravity 已经在无调试端口状态下运行，完全退出后重新打开一次，或在空闲时执行 `node ~/.antigravity-helper/runtime/cli.mjs relaunch`。
4. **Linux / Windows**：`install` 会自动为 `.desktop` 或 `.lnk` 快捷方式补全启动参数，卸载时自动还原。

## 安装目录结构

```text
~/.antigravity-helper/
  config.json         # 用户配置，升级与默认卸载时保留
  i18n.override.json  # 可选的中文词条覆写文件，保存后自动热重载
  wallpaper/          # 上传的壁纸原图与 meta.json
  runtime/            # 当前生效的 4 个构建产物与 manifest.json
  backup/             # 上一版本备份，用于 rollback
  state/              # daemon.pid、relaunch-guard.json、update-state.json 及本地统计缓存
```

如需变更默认标识或目录名，集中修改 [src/shared/meta.ts](src/shared/meta.ts) 中的 `APP_ID` 与 [package.json](package.json) 即可同步更新目录、服务名和日志名。

## 更新、回滚与卸载

```bash
# 检查更新或从 GitHub Release 在线升级（SHA-256 校验，保留 config.json，旧版备份至 backup/）
node ~/.antigravity-helper/runtime/cli.mjs update --check
node ~/.antigravity-helper/runtime/cli.mjs update

# 回滚到上一个版本
node ~/.antigravity-helper/runtime/cli.mjs rollback

# 卸载：立即清理在线页面、停服并移除 runtime / backup / state（保留 config.json）
node ~/.antigravity-helper/runtime/cli.mjs uninstall

# 彻底卸载，连同 config.json 一并删除
node ~/.antigravity-helper/runtime/cli.mjs uninstall --purge
```

## 配置文件

配置文件位于 `~/.antigravity-helper/config.json`，首次启动自动生成，也可以直接在 Antigravity 设置页中调整，保存后热生效：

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
    "scrim": 0.45
  },
  "pet": {
    "enabled": false,
    "preset": "clay",
    "motion": "dock",
    "companions": "trio",
    "glow": true,
    "toast": true,
    "interact": true,
    "nightEaster": true
  },
  "i18n": {
    "enabled": false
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
    "maskProjectNames": false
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
    "checkInterval": "24h"
  },
  "cdp": {
    "portFile": "",
    "fallbackPort": 9222,
    "autoRelaunch": true
  }
}
```

1. `enabled`：总开关，设为 `false` 时停止注入并清理页面。
2. `theme`：明暗主题同步开关与模式，可选 `auto`、`light`、`dark`。
3. `wallpaper`：自定义背景图配置，包含开关、作用范围 `chat` / `window`、填充方式 `cover` / `contain` / `fill` / `tile` / `none`，以及透明度、模糊与护眼遮罩。
4. `pet`：输入框像素宠物配置，包含开关、配色预设 `clay` / `oat` / `mist` / `slate`、活动方式 `dock` / `walk`、小队人数 `solo` / `duo` / `trio` 以及微光、播报、互动与深夜彩蛋开关。
5. `i18n.enabled`：中文界面翻译开关，默认关闭；开启后可在 `i18n.override.json` 中按 `{ "English": "中文" }` 自定义覆写词条。
6. `toolbar`：底栏胶囊与悬浮详情卡片开关，可独立控制上下文、额度、其他模型池与快捷操作。
7. `menu.enabled`：右键斜杠命令快捷菜单开关。
8. `sidebar`：左侧栏运行计时开关、概览底部会话统计 `overviewStats`、悬浮窗统计 `hoverStats` 及项目名称打码 `maskProjectNames` 开关。
9. `overview.progress`：右侧概览面板实时「任务进度」模块开关，与 `sidebar.overviewStats` 均可直接在概览右上角「自定义显示模块」菜单中切换。
10. `home.enabled`：新建会话首页工作强度面板开关。
11. `monitor.enabled`：左侧栏「会话调用日志」视图开关。
12. `perf`：左侧栏「应用性能」诊断视图开关 `enabled`（默认开启，未打开面板时不轮询）与可选的「轻量渲染减负」开关 `reduceVisualEffects`（默认关闭）。
13. `updates.checkInterval`：后台更新检测周期，可选 `off`、`6h`、`24h`、`7d`。
14. `cdp`：自定义 `DevToolsActivePort` 路径、回退端口与冷启动自动补参开关。

## 本地开发

```bash
pnpm typecheck      # TypeScript 类型检查
pnpm build          # 打包 dist/ 并生成 dist/manifest.json
pnpm test           # 运行单元测试
pnpm dev            # 监听前端与后台源码改动，自动热重载与平滑重启守护进程
pnpm doctor         # 检查环境、安装完整性、后台服务与 CDP 连接状态
pnpm i18n:extract   # 从本地 Antigravity 前端产物做 AST 抽词与词典 Diff
pnpm pack:release   # 构建并输出 release/ 发布资产与 .tar.gz 离线包
pnpm release        # 按提交前缀自动算版本号、跑验收测试并打 tag 触发 GitHub Release
```

## 源码结构

```text
src/
  i18n/       内置简体中文词典 zh-CN.json
  shared/     跨端纯逻辑与契约：meta、config、rpc、i18n、context、quota、actions、sidebar、subagents、telemetry、progress、home、monitor、pet、wallpaper、settings
  runtime/    注入渲染层：入口 index.ts、宿主适配 host/、功能模块 features/ 与底栏组件 toolbar/
  styles/     样式入口 index.css、主题令牌 themes/ 与组件样式 components/
  node/       Node 守护进程能力：bridge、runner、telemetry、analytics、monitor、wallpaper、updater、relaunch、service、store、manifest、paths
  cli/        命令行入口（install / update / rollback / uninstall / relaunch / doctor / config / start / dev）
scripts/      构建 build.mjs、开发监听 dev.mjs、抽词 extract-i18n.mjs、打包 pack.mjs 与自动发版 release.mjs
install.mjs   零依赖 GitHub Release 一行引导安装脚本
tests/        基于 node --test 的单元测试
```

## 注意事项

1. 同时运行其他基于 CDP 注入的样式或扩展时，建议关闭其中之一，避免 DOM 与样式互相覆盖。
2. macOS 13+ 安装 `LaunchAgent` 时系统会弹出「已添加后台项目」通知，属正常系统提示。
3. 使用 `nvm` 或 `fnm` 管理 Node 版本时，若删除了当前安装所绑定的 Node 版本，重新执行一次 `install` 即可更新后台服务路径。
