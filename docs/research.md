# 选型与核验

2026-12-18 调研。GitHub API 的星数为当日快照。2026-12-21 按本机直连和团队执行的实现更新。

| 候选 | 星数 | 处理 |
|---|---:|---|
| [agy-powertools](https://github.com/WhiteBr1ck/agy-powertools/tree/7a8e1981038e1a15d61df84f68b3bd1fff7d4231) | 6897 | MIT。按固定提交复用测速和上下文窗口解析。未安装补丁或改动 Antigravity。 |
| [grok-bot-mcp](https://github.com/rthomas24/grok-bot-mcp/tree/f84a1deb0eb4b28017b5630085c24e5d2d95ee48) | — | MIT。参考辅助功能窗口和消息分组，按本地客户端实现 Swift 桥接。 |
| [Open WebUI](https://github.com/open-webui/open-webui) | 161436 | 对照单人会话和模型选择。未引入整套服务或复制 UI 代码。 |
| [LobeHub](https://github.com/lobehub/lobehub) | 86756 | 参考多成员产品形态。避免引入完整账户和服务栈。 |
| [Vercel AI SDK](https://github.com/vercel/ai) | 28638 | 评估通用模型接口。已有 CLI 登录和原生 ACP，不再加一套 API 账号。 |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) | 13940 | 直接依赖 MIT 的 1.32.3，使用 Streamable HTTP、stdio、工具校验和测试客户端。 |
| [ACP SDK](https://github.com/agentclientprotocol/typescript-sdk) | — | 直接依赖 Apache-2.0 的 0.29.0，处理 agy 与 dsh 的流式消息、模型选择和权限拒绝。 |
| [grokbot-gateway](https://github.com/robzilla1738/grokbot-gateway) | 11 | 依赖非公开接口，未采用。 |

前端直接使用 React、Lucide、react-markdown 和 remark-gfm。禁用远程图片和原始 HTML。依赖版本及许可元数据见 package-lock.json。项目不分发 Agent 程序。静态图标的来源和许可见本页的 0.5.2 记录。

## 0.3.0 新增复用

2026-12-19 UTC 核对。Power Tools 的 [dashboard.mjs](https://github.com/WhiteBr1ck/agy-powertools/blob/7a8e1981038e1a15d61df84f68b3bd1fff7d4231/lib/dashboard.mjs) 仅截取两个纯函数，另保留同一提交的 model-context.mjs。窗口大小只采信本次服务实际报告的值。保留 [Power Tools 许可](../vendor/agy-powertools/LICENSE) 和 [Grok 连接参考许可](../vendor/grok-bot-mcp/LICENSE)。两份许可随本地 App 构建打包。使用 [gpt-tokenizer](https://github.com/niieani/gpt-tokenizer) 离线估算文字，使用 [image-size](https://github.com/image-size/image-size) 核验图片类型和像素上限。

Codex 使用[本机 App Server](https://developers.openai.com/codex/app-server/) 的模型列表、历史列表、逐轮读取与流式事件。导入只读取历史。桌面原会话通过经核对的窗口操作，CLI 原会话按线程标识恢复，独立续写不向原会话发言。已实测的能力和限制见[本版记录](verification.md)。

## 本机集成核验

使用 SDK 客户端和隔离数据库验证 MCP 权限、拒绝伪造、幂等和完整会话，模拟 webhook 验证接受与实际回复的区别。本地还通过 SHA-256 校验的 Caddy 2.11.9 和临时 TLS 证书验证了 /mcp 转发、错误令牌 401、非 MCP 路径 404、stdio 主持端与任务端的消息及结果回读。没有使用用户实际云端 routine、域名或第二台 tailnet 设备。macOS WebKit 与 Chrome 验证了同一条真实 Codex 对话的双向继续。

## 0.5.1 连接与来源

2026-12-19 UTC 核对。新增 [PowerTools 的 protobuf 读取器](https://github.com/WhiteBr1ck/agy-powertools/blob/647a873731131a77fb7d2ac61f4b61770b5078ff/lib/protobuf.mjs)，固定至 `647a873731131a77fb7d2ac61f4b61770b5078ff`，保留 [MIT 许可](../vendor/agy-powertools/LICENSE)。请求统计和缓存提示参考同版 [database.mjs](https://github.com/WhiteBr1ck/agy-powertools/blob/647a873731131a77fb7d2ac61f4b61770b5078ff/lib/database.mjs) 与 [dashboard.mjs](https://github.com/WhiteBr1ck/agy-powertools/blob/647a873731131a77fb7d2ac61f4b61770b5078ff/lib/dashboard.mjs)。本地界面、数据合并边界和手动价格由本项目实现。上游数据格式可能变化。

[Codex App Server](https://developers.openai.com/codex/app-server/) 的历史摘要用于常规导入。桌面会话也可读取本机索引和可见事件。独立续写使用当前对话中选取的可见材料。

Claude Code 由用户自己安装和授权，调用方式见[官方 CLI 参考](https://code.claude.com/docs/en/cli-reference)。仓库和本机构建均不包含该客户端。第三方连接、使用要求和限制见[连接说明](connections.md)。

## 0.5.2 本机跟随与图标

2026-12-19 UTC 核对。Codex 通过独立的 App Server 读取当前项目的会话摘要和最近一轮公开事件。只对客户端返回的对应记录检查文件变化，不恢复原线程。Antigravity 按工作区核验本地索引和可见日志。两者均在本机窗口按需轮询，过程详情不写入问答或用量事件。

模型菜单和成员头像使用 [Lobe Icons](https://github.com/lobehub/lobe-icons) 1.107.0 的静态 SVG。[来源和许可](../vendor/agent-icons/README.md) 与图标一起保留，应用无需访问外部图标服务。

## 0.8.5 窗口权限与接入方式

2026-12-25（洛杉矶）核对。[Zed 的外部 Agent](https://zed.dev/docs/ai/external-agents) 通过 [ACP](https://agentclientprotocol.com/protocol/initialization) 协商能力。对照 [Zed 适配层](https://github.com/zed-industries/zed/blob/main/crates/agent_servers/src/acp.rs) 和 [Codex App Server](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md) 后，Harness 继续区分接口能力、模型发现、窗口权限和本轮控制权。手机对 Codex 的停止按钮和实际调用都校验连接、线程、目录和轮次。没有新增依赖或复制上游代码。

本机 SDK 的 AXUIElement.h 说明 macOS 27.3 支持按目标应用检查授权。此版发行包在支持的系统上分别检查三个目标，较早系统使用进程级检查。所有检查均由对应组件执行，系统允许的具体操作以执行时为准。检查结果不写入数据库。

## 0.8.6 桌面会话接续

2026-12-25（洛杉矶）核对公开资料和本机已登录客户端。实现与限制见[实测记录](verification.md)。

- [Antigravity ACP 的 Sessions 说明](https://antigravity.google/docs/ide/extensions/acp/#sessions)将桌面端和命令行的会话分开。[CLI 导入](https://antigravity.google/docs/cli/commands/resume/)会产生独立副本。[Sidecars 与 agentapi](https://antigravity.google/docs/sidecars/#agentapi)提供向已知对话发送消息的入口。本机命令帮助和真实往返均确认了 Sidecar 的 `send-message --as-user`。新建命令会使用专属项目，不能替代指定任意桌面项目新建。[Remote Control](https://antigravity.google/docs/remote-control/)提供官方远程界面。
- [Gemini Mac 官方帮助](https://support.google.com/gemini/answer/17011627?hl=en)介绍快捷启动和窗口操作。所测版本没有可用的应用脚本词典，系统快捷指令里的 Ask Gemini 没有可指定目标对话的问题参数和回答输出。此次未找到可供第三方应用完成桌面原会话自动收发的公开接口。
- [grok-bot-mcp](https://github.com/rthomas24/grok-bot-mcp)通过辅助功能访问桌面窗口。对照 [Grok Bot 深层链接](https://docs.grok.com/grok-bot/deep-links)后，实现了只预填草稿的入口。[Routine 触发器](https://docs.grok.com/grok-bot/routine-triggers)的成功响应代表已接受触发，不能据此推断回答内容。[MCP](https://docs.grok.com/grok-bot/mcp)需要另行配置。本次没有复制外部项目代码或增加运行时依赖。
