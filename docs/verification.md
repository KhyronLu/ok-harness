# 0.3.0 验证记录

2026-12-19 UTC，macOS，Node 24。测试会话、工作树和附件使用隔离数据。使用本机已经登录的 Agent 验证连接，未向公开仓库提交私人会话、模型凭据或用户样本。

## 回复质量

`npm run test:quality` 会使用本机额度。它给两个提供方相同的四道合成题，每道题分别经原生入口和 Harness 入口请求一次。四道题都按 JSON 字段和值严格判分，允许包裹 JSON 的代码块。每个模型交替切换先测哪条路径。

| 模型与档位 | 入口 | 筛选与中位数 | JS 返回值与副作用 | 混杂因素 | 长对话更正 |
|---|---|---|---|---|---|
| GPT-6.3 Astra · 低 | Codex exec | 通过 | 通过 | 通过 | 通过 |
| GPT-6.3 Astra · 低 | Harness → Codex App Server | 通过 | 通过 | 通过 | 通过 |
| Gemini Neon · 低 | 本机 Antigravity ACP | 通过 | 通过 | 通过 | 通过 |
| Gemini Neon · 低 | Harness → Antigravity ACP | 通过 | 通过 | 通过 | 通过 |

长对话包含超过 2.2 万个干扰字符，需要保留最初的代号，采用后来的门槛。原生入口把合成历史串为文本，Harness 使用持久化后的接续格式。测试不调用用户项目，未结构化模拟所有桌面工具。模型版本、登录可用性、系统指令和服务状态变化都可能改变结果。四题只检查信息是否正确传递及这几个答案是否可靠，不能推断复杂代码实现、写作或长时间研究的综合排名。Claude 未连接，也未评分。

## 真实链路

- 在单一 Harness 对话切换 Codex 模型和推理强度，下一轮仍能复述上轮提供的测试代号。项目原生聊天走 Orca，切换配置保留 Harness 会话。直接连接的 Codex 由 App Server 以临时线程执行。
- 在空目录用 Codex 项目读写模式生成一个指定文件，核对名字、数量和内容。对只读模式核验服务端返回的沙盒类型与目录。完全访问通过模拟执行器验证本机确认、单轮失效和失败重试，未用完全访问模式执行真实命令。
- 同一条请求附加 PNG、可提取文字的 PDF 和 UTF-8 文本。Codex 只读模式与 Antigravity 沙盒均正确读回了三个独立值。PDF 输入只使用提取文本。Codex 与 Antigravity 均返回了窗口大小及实际用量。DeepSeek 在该次请求中只报告了上下文占用，输出和速度需要估算。
- 本机 Grok Bot 窗口单聊及三方会议通过。Codex、Antigravity 与 Grok Bot 依次发言，达到一轮上限暂停，结束后生成纪要和分工草案。提交给用户审阅的草案不会直接派发。
- 确认四个独立任务后，Codex 和 Antigravity 通过 Orca 项目对话交付，DeepSeek 和 WorkBuddy 通过原生 Worker 回执交付。同一 Run 下核对四份结果并完成自动汇总。另在两个独立工作树内分别核对生成的测试文件，主工作树保持干净。原生 Worker 可能因工具权限等待用户，未将等待状态计为成功。
- Grok 云端 routine、真正的公网回调和第二台 Tailscale 设备没有在该轮接入。相关协议使用临时凭据和隔离环境验证。macOS 构建经过本机代码签名检查，未公证。

## 用量口径

- Codex 直连读取 `thread/tokenUsage/updated`。上下文取最近一次模型请求的 token 总量，输入、输出、缓存和推理取该临时线程的累计数据。缓存包含在输入统计中，推理包含在输出统计中。
- ACP 消费 `usage_update` 和 `session/prompt` 的可选用量。如果 Orca、Bot 或提供方未报告详细数据，使用 o200k_base 对可见文字估算，显示 ≈。工具提示、隐藏指令、原始窗口或图片消耗可能不可见。未提供容量时不显示百分比。历史预览只估算可接续的背景。
- 生成速度采用 Power Tools 的 `resolveRequestSpeed`。流式区间足够长且输出不少于 20 token 时按首段至末段计算。过短或疑似尾部集中刷出时回退到整轮均速。直连从发起模型请求计时，整轮包括等待首段的时间。无法获得流式区间的通道按完整调用计时。两者都不代表账户剩余额度。

## 本地回归

```sh
npm ci
npm test
npm run build
npm run test:ui
npm run app
```

UI 测试默认使用本机 Chrome，另可用安装了 Playwright WebKit 的环境运行 `OKH_WEBKIT=1 node test/composer.mjs`。指定 `OKH_SHOTS` 目录可以保留合成测试截图。日常测试不向真实 Agent 发消息。参见[界面验收](../design-qa.md)。
