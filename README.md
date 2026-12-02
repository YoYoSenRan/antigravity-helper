# antigravity-theme

面向 Antigravity 桌面端的轻量 TypeScript 主题、会话上下文与 5h / 7d 额度监控工具。基于 Node.js 原生 ESM 后台守护进程、`esbuild` 预构建产物与 CDP 热注入运行，零运行时第三方依赖，不修改客户端安装包，不拦截或篡改后端请求。

## 功能特性

1. **输入框底栏上下文、额度与性能监控**：在输入框底栏权限按钮左侧嵌入原生风格单胶囊摘要，同步显示当前会话上下文占用率、5h / 7d 剩余额度以及近期输出速率（`tok/s`）与缓存命中率，高占用、低余额或缓存率异常偏低时自动着色，窄窗自动分级折叠。
2. **输入框等宽悬浮详情卡片**：悬停展开与输入框左右等宽的详情面板，支持按移出方向收起、点击固定与手动刷新；上方展示当前会话上下文占比、剩余容量、4 类 Token 构成分段条以及速率/缓存悬停明细（含最近速率、首字延迟与命中统计），下方按模型池数量自动排版，展示时间节奏刻度线（悬停查看均速预估）、倒计时、本地重置时刻与共享模型列表。
3. **明暗主题自动同步**：支持 `auto`、`light`、`dark` 三种模式，自动跟随客户端与系统深浅色切换，优先继承宿主 CSS 变量并在缺失时回退内置亮暗令牌。
4. **中文界面本地化与热还原**：默认关闭（按需在配置中开启），内置近两千条实测词条与高频动态句式规则，通过 `MutationObserver` 原地替换主界面文案并自动隔离代码、终端、对话正文与项目/分支名；支持 `~/.antigravity-theme/i18n.override.json` 热重载覆写，关闭开关或卸载时立刻还原英文。
5. **独立目录部署与无痕清理**：安装后产物复制到 `~/.antigravity-theme/runtime/` 运行，与源码目录解耦；支持 SHA-256 校验在线升级、一键回滚与实时页面清理卸载。

## 环境要求

1. Node.js `>= 22.13.0`
2. Antigravity 桌面端
3. 从源码构建时需 pnpm `>= 10`

> 平台验证说明：当前已完成 macOS 真机实测（`LaunchAgent`、冷启动补参、可选启动器 `.app`）；Linux（`systemd --user`、`.desktop`）与 Windows（`schtasks`、`.lnk`）后台服务与启动入口逻辑已实现并通过单元测试，待真机实测。

## 快速安装

### 方式一：一行命令安装（推荐）

直接从 GitHub Release 下载预构建产物并校验 SHA-256，无需克隆仓库、无需安装 pnpm、无需本地编译：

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

如需附加安装参数（如 macOS 独立启动器），在 `node` 后加 `-` 透传：

```bash
curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-theme/main/install.mjs | node - --with-launcher --no-auto-relaunch
```

### 方式二：发给 AI 代理自动安装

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

安装完成后可删除克隆的源码目录，后台服务直接运行 `~/.antigravity-theme/runtime/daemon.mjs`。

## 启动与调试端口说明

Antigravity `2.33.0+` 默认关闭 `DevToolsActivePort`，需携带 `--remote-debugging-port=0` 启动：

1. **macOS 默认单图标模式**：`config.json` 中 `cdp.autoRelaunch` 默认开启。后台守护进程检测到 Antigravity 冷启动 12 秒内（更新重启放宽至 25 秒）未带调试参数且最近 15 秒无活跃对话写入时，会自动平滑重启一次补上 `--remote-debugging-port=0`，对已运行会话严格豁免。
2. **macOS 独立启动器模式（零闪屏）**：执行 `install --with-launcher --no-auto-relaunch`，在 `~/Applications/` 生成 `Antigravity (Antigravity Theme).app` 启动器，不修改原 `Antigravity.app`。
3. **首次安装生效**：若安装时 Antigravity 已经在无调试端口状态下运行，完全退出并重新打开一次 Antigravity，或在空闲时执行 `node ~/.antigravity-theme/runtime/cli.mjs relaunch` 即可立即生效。
4. **Linux / Windows**：`install` 自动更新用户级 `.desktop` 或桌面/开始菜单/任务栏 `.lnk` 快捷方式参数，卸载时自动还原。

## 安装目录结构

```text
~/.antigravity-theme/
  config.json   # 用户配置（升级与默认卸载保留）
  runtime/      # 当前生效的 4 个构建产物与 manifest.json
  backup/       # 上一版本备份（仅升级后存在，用于 rollback）
  state/        # 运行时状态（daemon.pid、relaunch-guard.json）
```

如需变更默认包名或目录标识，集中修改 [src/shared/meta.ts](src/shared/meta.ts) 中的 `APP_ID` 与 `package.json` 即可同步更新目录、服务名与日志名。

## 更新、回滚与卸载

```bash
# 检查或从 GitHub Release 在线升级（SHA-256 校验，保留 config.json，旧版备份至 backup/）
node ~/.antigravity-theme/runtime/cli.mjs update --check
node ~/.antigravity-theme/runtime/cli.mjs update

# 回滚到上一个版本
node ~/.antigravity-theme/runtime/cli.mjs rollback

# 卸载：立刻还原在线页面、停服清理启动项与 runtime/backup/state（保留 config.json）
node ~/.antigravity-theme/runtime/cli.mjs uninstall

# 彻底卸载（连同 config.json 一并删除）
node ~/.antigravity-theme/runtime/cli.mjs uninstall --purge
```

## 配置文件

配置文件默认位于 `~/.antigravity-theme/config.json`，首次启动或执行 `config` 子命令时自动生成，保存后自动热重载：

```json
{
  "enabled": true,
  "theme": {
    "enabled": true,
    "mode": "auto"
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
  "cdp": {
    "portFile": "",
    "fallbackPort": 9222,
    "autoRelaunch": true
  }
}
```

1. `enabled`：总开关，设为 `false` 时停止注入并清理页面状态。
2. `theme.enabled` / `theme.mode`：主题开关与模式，可选 `auto`、`light`、`dark`。
3. `i18n.enabled`：中文界面翻译开关，默认关闭；设为 `true` 后开启，可在 `~/.antigravity-theme/i18n.override.json` 中按 `{ "English": "中文" }` 追加或覆盖词条，保存后自动热重载。
4. `toolbar`：输入框底栏胶囊与悬浮面板开关，可分别控制 `enabled`、`context`（当前会话上下文）、`quota`（5h / 7d 额度）、`showOtherPools`（其他模型池）与 `actions`（快捷操作，如一键 `/compact`）。
5. `menu.enabled`：右键快捷菜单开关，默认开启（支持在底栏胶囊及对话区空白处右键快捷调用 `/compact`、`/learn`、`/btw`、`/plan`、`/grill-me`、`/boost`、`/goal`、`/teamwork`、`/browser`、`/schedule`，按住 `Shift + 右键` 放行原生菜单）。
6. `cdp.portFile` / `cdp.fallbackPort` / `cdp.autoRelaunch`：自定义 `DevToolsActivePort` 路径、回退端口与冷启动自动补参开关。

## 本地开发命令

```bash
pnpm typecheck           # TypeScript 类型检查
pnpm build               # 打包到 dist/ 并生成 dist/manifest.json
pnpm test                # 运行单元测试
pnpm dev                 # 监听源码改动并热重注入
pnpm doctor              # 诊断环境、安装完整性、服务与 CDP 状态
pnpm i18n:extract        # 从当前 Antigravity 前端产物执行 AST 抽词与词典 Diff
pnpm pack:release        # 构建并输出 release/ 发布资产与 .tar.gz 离线包
pnpm release             # 按提交前缀自动算版本号、校验测试并打 tag 触发 GitHub Release
```

## 目录结构

```text
src/
  i18n/       内置简体中文静态词典 zh-CN.json
  shared/     跨端纯逻辑与契约：meta.ts、config.ts、rpc.ts、i18n.ts、context.ts、quota.ts、actions.ts
  runtime/    注入渲染层：入口 index.ts、宿主层 host/、独立功能 features/ 与底栏组件 toolbar/
  styles/     入口 index.css、主题令牌 themes/ 与组件样式 components/
  node/       Node 侧能力：bridge.ts、relaunch.ts、service.ts、store.ts、manifest.ts、updater.ts、paths.ts、runner.ts
  cli/        命令行入口（install / update / rollback / uninstall / relaunch / doctor）
scripts/      构建 build.mjs、抽词 extract-i18n.mjs、打包 pack.mjs、自动发版 release.mjs 与监听 dev.mjs
install.mjs   零依赖 GitHub Release 一行引导安装脚本
tests/        基于 node --test 的单元测试
```

## 注意事项

1. 同时运行其他基于 CDP 注入的样式或扩展时，建议关闭其中之一，避免 DOM 与样式互相覆盖。
2. macOS 13+ 安装 `LaunchAgent` 时系统会弹出「已添加后台项目」通知，属正常系统提示。
3. 使用 `nvm` / `fnm` 管理 Node 版本时，若后续删除当前安装的 Node 版本，需重新执行一次 `install` 更新后台服务路径。
