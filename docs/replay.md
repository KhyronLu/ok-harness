# 用自己的样本做一次对照

日常开发使用 `npm test` 与 `npm run test:ui`。下面的回放脚本会向本人已登录的提供方发送材料，消耗额度。只使用允许共享且已逐项审阅的内容。私有用例、输出和真实截图不得放在仓库中。脚本不会替你判断材料能否发送。

在仓库之外的独立目录下准备 `cases/example.json` 和 `evidence/example/`。如果只核对聊天，证据目录留空即可。JSON 示例使用模拟文本。

```json
{
  "history": [["me", "最初版本号是 7。"], ["codex", "已记录。"], ["me", "请改用版本 9。"]],
  "question": "本轮应该采用哪个版本？"
}
```

确认 `PRIVATE` 指向上述目录，`MODEL` 指向本机客户端实际可用的模型。以下命令只跑一个入口。输出文件应不存在。

```sh
OKH_RUN_REPLAY=1 node scripts/replay.mjs "$PRIVATE" example harness codex "$PRIVATE/example-harness.json" "$MODEL" medium
```

- `native` 把给定历史序列化后交给原生入口。
- `harness` 通过隔离数据库和 Harness 生成请求。
- `native-selected` 用 Harness 选择过的历史测试原生入口。
- 成员可选 `codex` 或 `antigravity`。对照时确保模型、档位、证据目录和问题相同，每次使用不同的结果文件。不要把不同原生协议或分词器的估算直接当作实际费用。

证据限小型常规文件。拒绝链接、隐藏项、凭据类名称和项目指令文件等。脚本在临时副本中运行并在结束后清理。结果包括材料摘要、可用的统计和回答，回答可能引用材料。核对结论时同时记录是否返回完整答复、遗漏、工具是否被拒绝、耗时和最终依据。每题只运行一次不能证明普遍的质量差异。
