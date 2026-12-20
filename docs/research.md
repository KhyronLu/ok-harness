# 选型与核验

2026-12-18。以 macOS 安装版 Orca 1.4.311 及同版本 CLI 帮助、源码和文档为准。GitHub API 的星数是当日调研快照，不作为可用性保证。

| 候选 | 星数 | 处理 |
|---|---:|---|
| [agy-powertools](https://github.com/WhiteBr1ck/agy-powertools/tree/7a8e1981038e1a15d61df84f68b3bd1fff7d4231) | 6897 | MIT。按固定提交复用测速和上下文窗口解析。未安装补丁或改动 Antigravity。 |
| [grok-bot-mcp](https://github.com/rthomas24/grok-bot-mcp/tree/f84a1deb0eb4b28017b5630085c24e5d2d95ee48) | — | MIT。参考辅助功能窗口和消息分组，按本地客户端实现 Swift 桥接。 |
| [Orca](https://github.com/stablyai/orca) | 194207 | MIT。直接调用安装版的工作树、任务、决策门、worker 和 Agent 会话，复用权限机制。 |
| [Open WebUI](https://github.com/open-webui/open-webui) | 161436 | 对照单人会话和模型选择。未引入整套服务或复制 UI 代码。 |
| [LobeHub](https://github.com/lobehub/lobehub) | 86756 | 参考多成员产品形态。避免引入完整账户和服务栈。 |
| [Vercel AI SDK](https://github.com/vercel/ai) | 28638 | 评估通用模型接口。已有 CLI 登录和原生 ACP，不再加一套 API 账号。 |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) | 13940 | 直接依赖 MIT 的 1.32.3，使用 Streamable HTTP、stdio、工具校验和测试客户端。 |
| [ACP SDK](https://github.com/agentclientprotocol/typescript-sdk) | — | 直接依赖 Apache-2.0 的 0.29.0，处理 agy 与 dsh 的流式消息、模型选择和权限拒绝。 |
| [grokbot-orca](https://github.com/aa2246740/grokbot-orca) | 3 | MIT。参考本机 CLI 分层，其直接启动工作树的入口不适合公开给云 Bot。 |
| [orca-bridge](https://github.com/aa2246740/orca-bridge) | 2 | 未见可确认的复用许可证，只研究网络边界，不复制代码。 |
| [grokbot-gateway](https://github.com/robzilla1738/grokbot-gateway) | 11 | 依赖非公开接口，未采用。 |

前端直接使用 React、Lucide、react-markdown 和 remark-gfm。禁用远程图片和原始 HTML。依赖版本及许可元数据见 package-lock.json。项目不分发 Orca 或其他 Agent 程序。静态图标的来源和许可见本页的 0.5.2 记录。

## 0.3.0 新增复用

2026-12-19 UTC 核对。Power Tools 的 [dashboard.mjs](https://github.com/WhiteBr1ck/agy-powertools/blob/7a8e1981038e1a15d61df84f68b3bd1fff7d4231/lib/dashboard.mjs) 仅截取两个纯函数，另保留同一提交的 model-context.mjs。窗口大小只采信本次服务实际报告的值。保留 [Power Tools 许可](../vendor/agy-powertools/LICENSE) 和 [Grok 连接参考许可](../vendor/grok-bot-mcp/LICENSE)。两份许可随本地 App 构建打包。使用 [gpt-tokenizer](https://github.com/niieani/gpt-tokenizer) 离线估算文字，使用 [image-size](https://github.com/image-size/image-size) 核验图片类型和像素上限。

Codex 使用[本机 App Server](https://developers.openai.com/codex/app-server/) 的模型列表、历史列表、逐轮读取与流式事件。导入只读取历史。桌面原会话通过经核对的窗口操作，CLI 原会话按线程标识恢复，独立续写不向原会话发言。已实测的能力和限制见[本版记录](verification.md)。

## 初版 Orca 能力核对

1. [Bot 群组](https://github.com/stablyai/orca/blob/v1.4.311/docs/site/content/docs/bots/index.mdx) 按 Bot 身份组织。没有发现可把普通 Codex 或 agy 会话直接加为群成员的公开操作。运行 Agent 和 Bot 身份分开。原生群支持本机和已配对电脑上的 Bot，成员名字必须不同且至少一位在主持机。
2. `orca bot list` 列举可达 Bot，`bot chats --bot` 提供最近问答摘要，`orchestration send --to bot:… --type question` 可以邮件提问。没有核实外部读取原生群完整时间线的公开 CLI / 插件 API。会议只展示自身记录，不能导入原生群历史。原生 Bot 创建命令 `bot create --offer` 需要所有者接受。未替用户接受。测试机初始原生 Bot 列表为空，原生群、Bot 实际回信和定时运行未验收。
3. [插件面板](https://github.com/stablyai/orca/blob/v1.4.311/docs/site/content/docs/plugins/overview.mdx) 可作为侧栏入口。独立窗口不依赖面板生命周期，未安装 trusted-worker。
4. [原生编排](https://github.com/stablyai/orca/blob/v1.4.311/docs/site/content/docs/cli/orchestration.mdx) 通过 Run、Task、Gate、Dispatch 和收件箱运行。真实验收创建了两个独立工作树，Codex 和 Antigravity 都收到任务，权限请求阻止自动结单。已停止受阻测试并移除无改动的测试工作树。另验收决策门创建和解决。第二次在两棵独立树里通过应用适配器读回了两位 worker 的文本，再让统筹成员汇总，结果正确区分了阻塞和完成状态。没有宣称无人值守 worker 全链完成。
5. 单聊用结构化会话的 launch / send / wait / read，区分 accepted、done 和 success。实测 Codex、Antigravity、DeepSeek Account。独立会议实测三人共享前文、到限暂停和生成纪要。随后四方会议测试中，WorkBuddy 也承接了前文，统筹方提出四个任务草案，未自动执行。WorkBuddy 已配置的 Magpie 路由实测 Hy4 Flash、GLM-5.3-Flash、Kimi K3、MiniMax M4 返回文本，其余模型仅枚举。没有配置 Claude。
6. 使用 SDK 客户端和隔离数据库验证 MCP 权限、拒绝伪造、幂等和完整会话，模拟 webhook 验证接受与实际回复的区别。本地还通过 SHA-256 校验的 Caddy 2.11.9 和临时 TLS 证书验证了 /mcp 转发、错误令牌 401、非 MCP 路径 404、stdio 主持端与任务端的消息及结果回读。没有使用用户实际云端 routine、域名或第二台 tailnet 设备。macOS WebKit 与 Chrome 验证了同一条真实 Codex 对话的双向继续。

## 0.5.1 连接与来源

2026-12-19 UTC 核对。新增 [PowerTools 的 protobuf 读取器](https://github.com/WhiteBr1ck/agy-powertools/blob/647a873731131a77fb7d2ac61f4b61770b5078ff/lib/protobuf.mjs)，固定至 `647a873731131a77fb7d2ac61f4b61770b5078ff`，保留 [MIT 许可](../vendor/agy-powertools/LICENSE)。请求统计和缓存提示参考同版 [database.mjs](https://github.com/WhiteBr1ck/agy-powertools/blob/647a873731131a77fb7d2ac61f4b61770b5078ff/lib/database.mjs) 与 [dashboard.mjs](https://github.com/WhiteBr1ck/agy-powertools/blob/647a873731131a77fb7d2ac61f4b61770b5078ff/lib/dashboard.mjs)。本地界面、数据合并边界和手动价格由本项目实现。上游数据格式可能变化。

[Codex App Server](https://developers.openai.com/codex/app-server/) 的历史摘要用于常规导入。只在展开过程时按轮查询可见事件。Orca 的 [AgentReadEntry](https://github.com/stablyai/orca/blob/main/src/shared/agent-conversations/agent-conversation-contracts.ts) 可以只提供工具名称和状态。模型切换参考 [Orca 的会话生命周期](https://github.com/stablyai/orca/blob/main/src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch.ts)。本项目只在切换或重新建立上下文时按需向另一成员传入可见材料。

Claude Code 由用户自己安装和授权，调用方式见[官方 CLI 参考](https://code.claude.com/docs/en/cli-reference)。仓库和本机构建均不包含该客户端。第三方连接、使用要求和限制见[连接说明](connections.md)。

## 0.5.2 本机跟随与图标

2026-12-19 UTC 核对。Codex 通过独立的 App Server 读取当前项目的会话摘要和最近一轮公开事件。只对客户端返回的对应记录检查文件变化，不恢复原线程。Antigravity 按工作区核验本地索引和可见日志。两者均在本机窗口按需轮询，过程详情不写入问答或用量事件。

模型菜单和成员头像使用 [Lobe Icons](https://github.com/lobehub/lobe-icons) 1.107.0 的静态 SVG。[来源和许可](../vendor/agent-icons/README.md) 与图标一起保留，应用无需访问外部图标服务。
