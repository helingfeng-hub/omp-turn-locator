# omp-turn-locator

为 omp 终端 TUI 提供 DeepSeek 风格的「会话目录 / 轮次定位」浮层。

在 omp 里按 `Alt+T`（或输入 `/locate`），右侧弹出多行目录，列出当前会话每一轮用户提问；选择后直接跳到该轮在转录区的位置。

## 功能

- `Alt+T` / `/locate` 打开右侧多行浮层目录，当前轮蓝色高亮
- `↑` / `↓`、`PgUp` / `PgDn`、`Home` / `End` 导航
- 直接输入文字筛选（空格分词），`Backspace` 删除
- `Enter` 或鼠标左键点击条目跳到该轮
- 鼠标滚轮移动选择
- `Esc`：有筛选时先清空筛选，再按一次关闭
- 面板外使用 `Alt+PageUp` / `Alt+PageDown` 时，浮层高亮同步更新
- 只统计转录区实际可见的用户轮次：遵循 compaction 的 `firstKeptEntryId` 与 `/clear` 的 `reset_boundary`

## 环境要求

- omp 19.7.1（其他版本未验证）
- `tui.screen: fullscreen`（`inline` 模式下终端滚动区不归 omp 控制，无法定位跳转）
- 使用默认的 `app.transcript.top` / `app.transcript.nextPrompt` 键位（`Ctrl+Home` / `Alt+PageDown`）

## 安装

1. 克隆到用户扩展目录：

   ```bash
   git clone https://github.com/helingfeng-hub/omp-turn-locator.git \
     ~/.omp/agent/extensions/omp-turn-locator
   ```

   也可以把仓库放在任意位置，用 `omp -e /path/to/omp-turn-locator` 显式加载。

2. 在 `~/.omp/agent/config.yml` 中启用全屏模式：

   ```yaml
   tui:
     screen: fullscreen
   ```

3. 重启 omp。

扩展位于 `~/.omp/agent/`，omp 本体更新不会覆盖。

## 工作原理

- 从 `ctx.sessionManager.getBranch()` 提取可见用户轮次，生成右侧目录浮层（pi-tui `<canvas>` overlay，支持键盘和鼠标）。
- 跳转复用 omp 内置转录动作：通过 `process.stdin` 输入管线注入 `Ctrl+Home` + N 次 `Alt+PageDown`（`app.transcript.nextPrompt`），由 omp 自己滚动到第 N 轮。
- 通过 `ctx.ui.onTerminalInput` 监听 `Alt+PageUp` / `Alt+PageDown` / `Ctrl+Home` / `Ctrl+End`，同步当前轮高亮。

## 已知限制

- 按键注入使用的是 omp 当前版本的 `process.stdin` 输入通道（非公开扩展 API）。如果未来 omp 更新改变了内部输入管线，目录仍可打开，但跳转会给出提示，需要适配新版接口。
- 如果修改了 `app.transcript.*` 默认键位，跳转注入需要同步调整。
- 鼠标点击在普通终端渲染下有效（终端需上报 SGR 鼠标事件）；Tern 原生渲染未验证。

## 文件

- `index.ts`：扩展入口（快捷键、命令、轮次提取、跳转注入、按键跟踪）
- `view.tsx`：右侧多行目录浮层（渲染、筛选、键盘/鼠标交互）
