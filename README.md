# antigravity-theme

面向 Antigravity 桌面端的轻量 TypeScript 主题与 5h / 7d 额度监控工具。基于 Node.js 原生 ESM 后台守护进程、`esbuild` 打包与 CDP 热注入运行，零运行时第三方依赖，不修改客户端安装包，不拦截或篡改后端请求。

## 功能特性

1. **输入框底栏 5h / 7d 额度监控**：在输入框底栏权限按钮左侧嵌入原生风格额度摘要，默认融入底栏字号与配色，预警或告急时自动着色。
2. **输入框等宽悬浮详情面板**：悬停平滑展开与输入框左右等宽的详情卡片，支持按移出方向智能收起、点击固定、手动刷新，以及随模型池数量自动切换双栏对称或多池紧凑布局，完整展示倒计时、本地重置时刻与共享模型列表。
3. **明暗主题自动同步**：支持 `auto`、`light`、`dark` 三种模式，自动跟随客户端与系统深浅色切换，优先继承宿主 CSS 变量并在缺失时回退内置亮暗令牌。
4. **无侵入热重载与清理**：自动发现 Antigravity 调试端口并连接有效页面；修改构建产物或配置文件后自动热重载，守护进程退出时撤除全部注入的样式、DOM 与监听。

## 环境要求

- Node.js `>= 22.13.0`
- pnpm `>= 10`
- 开启远程调试端口的 Antigravity 桌面端

## 快速开始

```bash
git clone https://github.com/YoYoSenRan/antigravity-theme.git
cd antigravity-theme
pnpm install
pnpm build
```

1. 确保 Antigravity 已带远程调试端口启动，macOS 可直接执行：

```bash
node dist/cli.mjs relaunch
```

2. 检查打包产物、配置与 CDP 连通状态：

```bash
pnpm doctor
```

3. 启动运行：

```bash
# 开发模式：监听源码改动自动重编并热重注入
pnpm dev

# 或安装为 macOS LaunchAgent 后台常驻服务
pnpm install:service
```

## 常用命令

```bash
pnpm typecheck           # TypeScript 类型检查
pnpm build               # 打包到 dist/
pnpm test                # 运行单元测试
pnpm doctor              # 诊断环境、产物、配置与 CDP 状态
pnpm dev                 # 监听改动并热重注入到运行中的 Antigravity
pnpm install:service     # 安装并启动 macOS LaunchAgent 后台服务
pnpm uninstall:service   # 停止并卸载 macOS LaunchAgent 后台服务
```

CLI 子命令可通过 `node dist/cli.mjs <command>` 调用：

1. `start`：前台运行 CDP 注入守护进程
2. `dev`：启动源码监听与热重注入
3. `doctor`：输出 Node 版本、构建产物、配置、LaunchAgent 与 CDP 状态
4. `config`：生成并打印当前配置文件路径与内容
5. `install` / `uninstall`：安装或卸载 macOS LaunchAgent 后台服务
6. `relaunch`：以 `--remote-debugging-port=0` 启动 macOS 上的 `Antigravity.app`

## 配置文件

配置文件默认位于 `~/.antigravity-theme/config.json`，首次启动或运行 `node dist/cli.mjs config` 时自动生成，修改保存后守护进程会自动热重载：

```json
{
  "enabled": true,
  "theme": {
    "enabled": true,
    "mode": "auto"
  },
  "quota": {
    "enabled": true,
    "style": "segments",
    "showOtherPools": true
  },
  "cdp": {
    "portFile": "",
    "fallbackPort": 9222
  }
}
```

1. `enabled`：总开关，设为 `false` 时停止注入并清理页面状态。
2. `theme.enabled` / `theme.mode`：主题样式开关与模式，可选 `auto`、`light`、`dark`。
3. `quota.enabled` / `quota.showOtherPools`：底栏额度监控开关与是否在悬浮卡片中展示其他模型池。
4. `cdp.portFile` / `cdp.fallbackPort`：自定义 `DevToolsActivePort` 路径与回退端口；留空时依次从系统默认 `DevToolsActivePort`、`~/.antigravity/argv.json` 和 `fallbackPort` 发现端口。

## 目录结构

```text
src/
  shared/     配置归一化与 5h / 7d 额度解析、模型匹配、时间格式化纯逻辑
  runtime/    注入渲染进程的模块：adapter.ts、theme.ts、quota.ts
  styles/     亮暗主题令牌 themes/、基础样式 base.css 与组件样式 components/quota.css
  daemon/     CDP 端口发现、WebSocket 注入桥、配置存储、热重载守护进程与 LaunchAgent 管理
  cli/        命令行入口
scripts/      esbuild 构建脚本 build.mjs 与开发监听脚本 dev.mjs
tests/        基于 node --test 的单元测试
```

## 注意事项

1. 同时运行其他基于 CDP 注入的样式或扩展时，建议关闭其中之一，避免 DOM 与样式互相覆盖。
2. `install`、`uninstall` 与 `relaunch` 命令目前面向 macOS；核心守护进程与 CDP 注入逻辑可在具备 Node.js 22 的桌面环境运行。
