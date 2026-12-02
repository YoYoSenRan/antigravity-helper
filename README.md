# antigravity-theme

给 Antigravity 桌面端补齐常用效率与外观细节的增强扩展。

所有界面模块都沿用客户端本身的字号、色彩变量、图标比例和交互习惯，看起来像原生自带功能。底层通过本地 Node.js 守护进程走 CDP 注入运行，零第三方运行时依赖，不修改客户端安装包，也不拦截或篡改后端请求。

## 亮点

1. **贴合原生审美**：复用 Antigravity 宿主 CSS 令牌、缩放字号、圆角层级与微交互，包括明暗主题自动跟随、概览区悬停折叠箭头、原生四点呼吸指示灯和输入框等宽卡片，不破坏原本的视觉节奏。
2. **无侵入、零残留**：只读取前端状态与本地只读数据库，不改 `Antigravity.app` 本体；关闭总开关或执行卸载后，已注入的样式与节点会立刻清理并还原页面。
3. **内置设置、省心维护**：所有开关、壁纸上传与更新回滚都直接嵌在客户端原生设置页中，不用手改配置；后台进程支持断连与 RPC 绑定自愈，布局计算避开硬编码偏移，尽量兼容后续客户端更新。

## 功能一览

### 底栏上下文、额度与性能监控

- **紧凑状态胶囊**：嵌在输入框底栏权限按钮左侧，同屏查看上下文占用率、5h / 7d 剩余额度、输出速率 `tok/s` 与缓存命中率；高占用、低余额或缓存命中偏低时自动变色，窄窗口分级折叠。
- **等宽悬浮详情卡片**：悬停展开与输入框左右对齐的详情面板，支持点击固定与手动刷新；展示上下文占比、剩余容量、4 类 Token 构成条、首字延迟 TTFT，以及各模型池的消耗节奏刻度、倒计时、本地重置时刻和共享模型列表。
- **快捷操作**：底栏卡片内置一键 `/compact` 等高频操作，减少重复输入。

### 侧边栏计时、会话统计与任务进度

- **实时任务进度**：嵌在右侧「概览」面板内，展示当前轮次的工具调用步骤、四点呼吸状态、耗时统计与步骤动作汉化；步骤较多时在区域内局部滚动，并可在概览右上角「自定义显示模块」菜单中随时显隐。
- **会话统计双入口**：并入右侧「概览」面板最底部作为可折叠区块（同步接入「自定义显示模块」菜单），同时增强左侧会话悬浮窗，显示总 Token、缓存命中率、参考估算费用、平均速度、TTFT、思考与回答拆分、模型名及最近一条用户消息；悬浮窗自动贴合视口边缘，避免在底部或小窗口被裁切。
- **侧边栏运行计时**：在左侧会话列表直接显示正在运行会话的实时耗时。

### 外观、自定义壁纸与中文界面

- **明暗主题同步**：支持 `auto`、`light`、`dark` 三种模式，自动跟随客户端与系统深浅色，优先继承宿主变量。
- **自定义壁纸**：支持上传 `JPG`、`PNG`、`WebP`、`GIF`、`AVIF` 本地图片（静态图上限 10 MB，GIF 上限 8 MB），可切换「仅对话区」或「全窗口」，实时调节填充方式、透明度、模糊度与暗色遮罩，并支持长按预览实际画面。
- **中文界面翻译**：默认关闭，可在设置页一键开启；内置 2,400+ 词条与高频动态模板，自动避开代码块、终端、对话正文与项目路径，支持 `~/.antigravity-theme/i18n.override.json` 热重载覆写，关闭时立即恢复英文。

### 快捷菜单、内置设置页与在线更新

- **右键快捷菜单**：在底栏胶囊或对话空白处右键即可快速调用 `/compact`、`/learn`、`/btw`、`/plan`、`/grill-me`、`/boost`、`/goal`、`/teamwork`、`/browser`、`/schedule` 等 10 项常用命令，按住 `Shift + 右键` 保留原生菜单。
- **客户端内置设置**：直接集成到 Antigravity 设置侧栏中，修改开关即时生效并写入本地配置。
- **定时检测与安全升级**：支持按 `off` / `6h` / `24h` / `7d` 周期检测 GitHub Release 更新，升级过程执行 SHA-256 校验并自动备份上一版本，支持在设置页或命令行一键回滚。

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
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-theme/main/install.mjs | node
node ~/.antigravity-theme/runtime/cli.mjs doctor
```

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/YoYoSenRan/antigravity-theme/main/install.mjs | node
node "$HOME\.antigravity-theme\runtime\cli.mjs" doctor
```

如需透传安装参数，例如在 macOS 生成独立启动器，在 `node` 后加 `-`：

```bash
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-theme/main/install.mjs | node - --with-launcher --no-auto-relaunch
```

### 方式二：交给 AI 代理安装

将下面提示词发给 Antigravity、Claude Code、Codex 或 Cursor：

> 请参考 `https://github.com/YoYoSenRan/antigravity-theme` 根目录的 `SKILL.md`，优先通过 `install.mjs` 从 GitHub Release 一键安装 `antigravity-theme`（如网络无法访问 Release 则从源码构建安装），运行 `doctor` 验收注入状态，若当前在 Antigravity 内运行请勿强制重启宿主窗口。

### 方式三：从源码构建安装

```bash
git clone https://github.com/YoYoSenRan/antigravity-theme.git
cd antigravity-theme
pnpm install
pnpm build
node dist/cli.mjs install
node ~/.antigravity-theme/runtime/cli.mjs doctor
```

安装完成后产物会复制到 `~/.antigravity-theme/runtime/` 独立运行，克隆的源码目录可以删除。

## 启动与调试端口说明

Antigravity `2.33.0+` 默认关闭 `DevToolsActivePort`，需要携带 `--remote-debugging-port=0` 启动：

1. **macOS 默认单图标模式**：`cdp.autoRelaunch` 默认开启。后台守护进程仅在检测到客户端冷启动 12 秒内（更新重启放宽至 25 秒）、未带调试参数且最近 15 秒无活跃对话写入时，自动平滑重启一次补上调试端口，对正在运行的会话严格豁免。
2. **macOS 独立启动器模式**：执行 `install --with-launcher --no-auto-relaunch`，在 `~/Applications/` 生成 `Antigravity (Antigravity Theme).app`，启动无闪屏且不改动原版 `Antigravity.app`。
3. **首次安装立即生效**：若安装时 Antigravity 已经在无调试端口状态下运行，完全退出后重新打开一次，或在空闲时执行 `node ~/.antigravity-theme/runtime/cli.mjs relaunch`。
4. **Linux / Windows**：`install` 会自动为 `.desktop` 或 `.lnk` 快捷方式补全启动参数，卸载时自动还原。

## 安装目录结构

```text
~/.antigravity-theme/
  config.json         # 用户配置，升级与默认卸载时保留
  i18n.override.json  # 可选的中文词条覆写文件，保存后自动热重载
  wallpaper/          # 上传的壁纸原图与 meta.json
  runtime/            # 当前生效的 4 个构建产物与 manifest.json
  backup/             # 上一版本备份，用于 rollback
  state/              # daemon.pid、relaunch-guard.json、update-state.json
```

如需变更默认标识或目录名，集中修改 [src/shared/meta.ts](src/shared/meta.ts) 中的 `APP_ID` 与 `package.json` 即可同步更新目录、服务名和日志名。

## 更新、回滚与卸载

```bash
# 检查更新或从 GitHub Release 在线升级（SHA-256 校验，保留 config.json，旧版备份至 backup/）
node ~/.antigravity-theme/runtime/cli.mjs update --check
node ~/.antigravity-theme/runtime/cli.mjs update

# 回滚到上一个版本
node ~/.antigravity-theme/runtime/cli.mjs rollback

# 卸载：立即清理在线页面、停服并移除 runtime / backup / state（保留 config.json）
node ~/.antigravity-theme/runtime/cli.mjs uninstall

# 彻底卸载，连同 config.json 一并删除
node ~/.antigravity-theme/runtime/cli.mjs uninstall --purge
```

## 配置文件

配置文件位于 `~/.antigravity-theme/config.json`，首次启动自动生成，也可以直接在 Antigravity 设置页中调整，保存后热生效：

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
    "hoverStats": true
  },
  "overview": {
    "progress": true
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
3. `wallpaper`：自定义壁纸配置，包含开关、作用范围 `chat` / `window`、填充方式 `cover` / `contain` / `fill` / `tile` / `none`，以及透明度、模糊与暗色遮罩。
4. `i18n.enabled`：中文界面翻译开关，默认关闭；开启后可在 `i18n.override.json` 中按 `{ "English": "中文" }` 自定义覆写词条。
5. `toolbar`：底栏胶囊与悬浮详情卡片开关，可独立控制上下文、额度、其他模型池与快捷操作。
6. `menu.enabled`：右键斜杠命令快捷菜单开关。
7. `sidebar`：左侧栏运行计时开关，以及右侧概览面板底部会话统计 `overviewStats` 和左侧悬浮窗统计 `hoverStats` 开关。
8. `overview.progress`：右侧概览面板实时「任务进度」模块开关，与 `sidebar.overviewStats` 均可直接在概览右上角「自定义显示模块」菜单中切换。
9. `updates.checkInterval`：后台更新检测周期，可选 `off`、`6h`、`24h`、`7d`。
10. `cdp`：自定义 `DevToolsActivePort` 路径、回退端口与冷启动自动补参开关。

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
  shared/     跨端纯逻辑与契约：meta、config、rpc、i18n、context、quota、actions、sidebar、telemetry、progress、wallpaper、settings
  runtime/    注入渲染层：入口 index.ts、宿主适配 host/、功能模块 features/ 与底栏组件 toolbar/
  styles/     样式入口 index.css、主题令牌 themes/ 与组件样式 components/
  node/       Node 守护进程能力：bridge、runner、telemetry、wallpaper、updater、relaunch、service、store、manifest、paths
  cli/        命令行入口（install / update / rollback / uninstall / relaunch / doctor / config / start）
scripts/      构建 build.mjs、开发监听 dev.mjs、抽词 extract-i18n.mjs、打包 pack.mjs 与自动发版 release.mjs
install.mjs   零依赖 GitHub Release 一行引导安装脚本
tests/        基于 node --test 的单元测试
```

## 注意事项

1. 同时运行其他基于 CDP 注入的样式或扩展时，建议关闭其中之一，避免 DOM 与样式互相覆盖。
2. macOS 13+ 安装 `LaunchAgent` 时系统会弹出「已添加后台项目」通知，属正常系统提示。
3. 使用 `nvm` 或 `fnm` 管理 Node 版本时，若删除了当前安装所绑定的 Node 版本，重新执行一次 `install` 即可更新后台服务路径。
