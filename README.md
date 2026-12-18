# OK Harness

用一个中文聊天窗口和多个 Agent 讨论，再把确认过的任务交给 Orca。macOS App 和浏览器连接同一个本地服务，切换窗口可继续同一场讨论。MIT 开源。

## 运行

macOS 14+，Node.js 24，npm。按需要安装并登录 [Orca](https://github.com/stablyai/orca)、Codex CLI、Antigravity CLI（agy）、DeepSeek Harness。没有捆绑模型、账号或额度。

```sh
npm ci
npm run dev
```

这会构建前端、启动本地后端并在 macOS 打开浏览器。之后可单独用 `npm run build` 和 `npm start`。默认 [127.0.0.1:43127](http://127.0.0.1:43127)。服务已启动时，再运行 npm start 会复用它。网页提示配对时，在项目目录的本机终端运行 `npm run pair`，或从已登录窗口的设置生成一次性配对码。不要把码提供给其他人。

构建本机 App 需要 Swift 和 Xcode 命令行工具。应用包含 Node 和 WebKit 窗口，不额外启动 Chromium。

```sh
npm run app
open "build/OK Harness.app"
```

App 启动时自动连接或启动服务。按 **⌘B** 在浏览器打开，**⌘R** 重连。关闭窗口保留后台服务，方便另一端继续使用。构建为本机临时签名，未做 Apple 公证。

## 从一条消息开始

- **新对话** 可以选成员、模型和项目。不关联项目时在临时目录运行，使用最近的聊天记录。关联项目时通过 Orca 原生聊天操作工作区，沿用它的权限策略。项目侧栏可直接回到 Orca。
- **新会议** 选择议题、主持人和多个成员。默认讨论一轮，每场默认上限六轮，可选连续讨论。输入 @ 可点名多人。暂停让当前发言收尾，结束会丢弃未完成的回复。外部成员的历史可见范围为整场受邀会议。不要在有外部成员的会议中输入敏感信息。
- **会议纪要** 包含结论、分歧和待办，可以编辑。自动整理会调用一名本机成员，失败时保留讨论摘录。待办可转为个人任务或 Orca 任务。Orca 任务支持决策问题、明确派发、独立工作树、进度回读和停止。权限请求仍在 Orca 处理。不会自动合并。
- **本地 Bot** 有名称、职责、可编辑的跨会话记忆。Orca 原生 Bot、原生群组和定时任务由 Orca 管理。可用本机 Bot 由 CLI 发现，问答走 Orca 邮件，会议历史由本服务保存。
- **设置** 支持浅色、深色、系统外观、配对和刷新模型。在本地配置有相应路由时，WorkBuddy 单独列出，通过 DeepSeek Harness ACP 使用。可用模型随登录、服务和配额变化。Claude 默认不连接，不修改它的客户端配置。

## 数据与边界

SQLite 默认位于当前用户的 `~/Library/Application Support/OK Harness/data.sqlite`，可通过 `OKH_HOME` 指向专用目录。记录包含对话、任务、手动记忆和连接设置。使用系统账户权限保护，未另行加密。不要共享该目录。网页和 App 的登录、草稿、滚动位置与外观在各客户端独立管理。会话内容、置顶、任务、会议状态和纪要共享。模型仍可能通过各自服务处理输入，离线仅可查看已有记录。

- 浏览器和 Orca 均不应暴露到公网。外网使用 Tailscale 私网和配对。外部 MCP 为单独进程，默认只监听 `127.0.0.1:43128/mcp`，未配置令牌时拒绝全部请求。
- [外部成员和私网](docs/connections.md) · [开源调研与验证边界](docs/research.md)
- 用 `npm run revoke` 让所有网页和 App 登录失效。不会撤回已发到模型的消息。
- `npm test` 测试 SQLite、MCP、权限、轮次和恢复逻辑。构建后运行 `npm run test:ui` 使用本机 Chrome 测试两个窗口。测试数据在独立的临时目录，不使用真实模型。

## 代码

`src/` 是 React 界面，`mac/` 是 Swift 外壳，`server/web.mjs` 处理配对和界面请求，`engine.mjs` 管理发言顺序，`orca.mjs` 调用原生 CLI，`local.mjs` 连接本机模型，`relay.mjs` 提供受邀成员的 MCP 工具，`store.mjs` 保存公共记录。没有修改 Orca 源码。
