<p align="center">
  <img src="docs/icon.png" width="112" alt="OK Harness 图标" />
</p>

<h1 align="center">OK Harness</h1>

<p align="center">
  <b>把你已经登录的几个 AI Agent 拉进同一个对话：一起讨论，分好工，把事情做完。</b><br />
  Codex · Antigravity · DeepSeek · WorkBuddy · Claude Code，本机运行，中文界面，MIT 开源。
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-ff7a59" /></a>
  <img alt="macOS 14+" src="https://img.shields.io/badge/macOS-14%2B-1c1b18" />
  <img alt="Windows 11" src="https://img.shields.io/badge/Windows-11-1c1b18" />
  <img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-1d9a55" />
  <img alt="本机优先" src="https://img.shields.io/badge/%E6%95%B0%E6%8D%AE-%E5%8F%AA%E5%9C%A8%E6%9C%AC%E6%9C%BA-ffc24b" />
</p>

<p align="center">
  <img src="docs/team-done.png" width="880" alt="两位成员按分工执行，汇总人验收，使用模拟数据" />
</p>

## 为什么做这个

每个 Agent 都有自己的窗口、自己的历史和自己的长处。真正干活时，常常是：让一个出方案，复制给另一个挑毛病，再回到第一个去改代码。OK Harness 把这件事放进一个窗口：

- **一个问题，几个脑子**：选 2–4 位成员组成群聊，大家先各自回答，再互相点评，最后由一人汇总方案和分工。
- **讨论完直接开工**：汇总人把方案拆成任务，你确认负责人和权限后，成员在关联的项目里执行，改文件的一个一个来，只读的调研可以同时做，每人做完在群里汇报，最后有人验收。
- **单聊也更顺手**：同一条时间线里随时换成员和模型接着聊，选中文字就能引用或在侧边追问，链接和项目文件在右侧预览。
- **数据只在本机**：模型、登录和额度都来自你自己的客户端，OK Harness 只是本机上的协调层。

## 快速开始

[下载最新版和查看安装说明](https://github.com/KhyronLu/ok-harness/releases/latest) · Apple 芯片 Mac 选 DMG，Windows 11 选对应架构的便携 ZIP。Mac 预览版未公证，第一次打开会被 macOS 拦下，要到「系统设置 → 隐私与安全性」里手动放行。Windows 便携版未签名。请先核对下载来源和 SHA-256 校验值。Mac 上请先把图标拖进「应用程序」再打开，直接在磁盘映像里打开会提示你先移动。

Mac 客户端需要 macOS 14+。Windows 11 提供 [x64 和 ARM64 桌面版构建说明](docs/windows.md)。从源码运行需要 Node.js 24 和 npm。桌面窗口和本机网页共用本机服务与记录。克隆仓库不会带上其他人的登录、签名证书或聊天记录。

首次启动可以先不装 CLI。在「设置 → OAuth 登录」检查 Codex、Antigravity CLI 的安装和登录状态，或打开官方浏览器授权。DeepSeek Harness 通过自己的 CLI 登录，Claude Code 在设置里单独启用。只需 [Gemini 单聊](docs/connections.md#gemini-本机单聊实验) 时，可以直接连接已登录的 Mac 客户端，无需 CLI。用源码网页调用桌面桥接还需安装 Xcode 命令行工具。

```sh
git clone https://github.com/KhyronLu/ok-harness.git
cd ok-harness
npm ci
npm run dev
```

首次运行会构建界面并在浏览器打开 [127.0.0.1:43127](http://127.0.0.1:43127)。之后用 `npm start` 启动，改了界面先 `npm run build`。找不到可用成员时，首页会引导你重新检测或管理连接。

**导入本机项目和会话。** 首次打开时，左栏「项目」下会提示导入。点「查看可导入项」预览，在列表中按路径或来源筛选，确认勾选范围后点「同步所选项目」。跳过后可在「设置 → 导入项目和会话」或「项目」旁的同步图标重新扫描。换电脑后只会发现那台电脑上已有的项目和本地记录。

默认只添加项目，展开目录时读取会话列表，点开后才保存正文。可勾选「含归档」和「同时保存会话正文到本机」。再次同步会补充新消息，保留已在此处续写的对话。扫描和导入无需调用模型。详见[可读取的记录及限制](docs/connections.md#同步本机项目和会话)。

**找回离线项目。** 接回磁盘后，在左栏点项目旁的「… → 检查目录」。如果在原路径重新克隆了仓库，请先核对完整路径，确认是同一个项目后再点「重新关联」。对话和文字草稿保留，原目录的撤销记录和手机授权失效，项目自动化暂停。需要继续的自动化请重新编辑并保存。详见[目录检查](docs/connections.md#目录检查)。

**Mac 上可以不开辅助功能吗？** 日常直连、群聊、项目管理、搜索和备份可以照常用。Codex 桌面对话需要可用的本地 App Server。Antigravity 可选「独立续写」，也可通过[可选的 Sidecar](docs/connections.md#antigravity-sidecar)向桌面原会话发文字并自动回读。Gemini 和 Grok Bot 可从左栏「手动接续」，Grok Bot 还可预填草稿。控制原窗口仍需授权。在「设置 → 辅助功能」查看本次检测结果，详见[各项功能与权限](docs/connections.md#mac-辅助功能)。

**新对话建在哪里。** 在「选择项目」中搜索已有项目、新建项目或选「不在项目中工作」。Mac 上的 Codex 直接连接客户端已有的本地 App Server，Antigravity 直连官方 CLI，都无需辅助功能。每个对话保持一个会话，后续只发送新消息，重启后也能接上。需要时仍可选择在 Antigravity 客户端里新建。详见[各客户端的会话入口](docs/connections.md#新对话与客户端)。

**Mac 上的 Codex 原会话。** 新建对话使用 Codex 的项目默认权限，接续时沿用本地服务恢复出的权限。已允许写入的项目可以直接修改代码。需要确认时，在「等待审批」里查看文件差异、命令或 Computer Use 请求。请先核对操作范围。详见[权限与审批](docs/connections.md#codex-原会话权限与审批)。

**继续原会话，或独立续写。** 本机打开支持的未归档对话，顶部默认选中「原会话」（Mac 上的 Antigravity 桌面对话默认「独立续写」）。Mac 上的 Codex 桌面对话使用原会话 ID，发送时可更换模型和推理强度。其他客户端占用时会保留草稿。发送可能消耗原账号额度。选「独立续写」、换成员或从当前对话建群即可分开讨论。详见[续写方式](docs/connections.md#续写方式)。

想要独立窗口？装好 Xcode 命令行工具后：

```sh
npm run app
open "build/OK Harness.app"
```

默认使用本机临时签名，未经 Apple 公证。**⌘B** 在浏览器打开，**⌘R** 重连，关闭窗口不会停止后台服务（用 `npm run stop` 停止）。

App 会在回复完成、失败、团队做完或 Codex 等你审批时发系统通知，首次打开时由 macOS 询问是否允许。正在看的对话不会弹，通知里只有对话名称和状态。想让自动化和手机连接在重启后也能用，可在「设置」里打开「登录 Mac 后在后台启动」，默认关闭。

自己构建不需要购买开发者证书。临时签名会随构建变化，升级时 macOS 可能再次询问文稿或辅助功能权限。要固定签名，可用 `security find-identity -v -p codesigning` 查看本机身份，执行 `git config --local okh.signingIdentity "40位证书指纹"`，再运行 `npm run app`。可选 `git config --local okh.requireSigning true` 禁止缺少配置时使用临时签名。配置只在本地生效。首次换签仍可能需要重新授权。

指定身份时，构建脚本会在编译前核验证书信任和吊销状态。吊销、缺少私钥、无法确认状态都会停止构建。遇到系统安全警告时，保留拦截，检查证书和来源。对外提供客户端需要单独的 [Developer ID 签名和 Apple 公证流程](docs/macos-release.md)。

**升级与回退。** 退出应用，用同一个路径替换旧应用，再打开即可。后台空闲时会自动换成新版。还有任务在运行时，旧服务会先做完，界面顶部会提示你稍后按 **⌘R** 切换。请移动构建出的应用，避免 Spotlight 同时找到安装目录和 `build` 下的副本。需要旧版时可在 [GitHub 版本标签](https://github.com/KhyronLu/ok-harness/tags) 选择对应源码，在单独目录按该版本说明构建。标签只保存源码。回退前请先备份本机数据，旧版未必能读取新版数据库。

有新版本时左栏会提醒，点开是 GitHub 的发布页，不会自动下载。Harness 每天向 GitHub 查询一次版本号，不发送本机信息，可在「设置」里关闭，或用环境变量 `OKH_UPDATES=off` 禁用。

首次用 0.7.15 打开已有数据时，服务先在应用数据目录写入 `data-日期-0.7.15-唯一编号.sqlite`。升级会统一登记本机项目，保留原消息、历史任务和用量。无法核实身份的目录显示为离线。还原旧备份会失去备份之后的消息，请先保留完整的新数据目录。

## 让 AI 小队把事做完

**1. 组队提问。** 首页切到「群聊」，点选 2–4 位成员，关联一个项目，选「讨论出方案」并指定汇总人，然后像平常一样发消息。关联了项目时，成员讨论前会只读查看相关代码，结论基于实际文件，不靠猜。

<p align="center"><img src="docs/team-home.png" width="760" alt="首页选择群聊成员和讨论方式，使用模拟数据" /></p>

**2. 确认分工。** 汇总完成后，点输入框上方的「让团队开工」。选一位支持自动拆分的成员，把结论拆成 1–5 项任务，再调整标题、负责人和验收标准。Claude Code 和本地 Bot 可以参与讨论、接任务和验收。没有可用的拆分人时，点「自己写」即可手动分工。

<p align="center"><img src="docs/team-plan.png" width="760" alt="确认任务、负责人和权限，使用模拟数据" /></p>

**3. 执行，最后验收。** 成员按顺序在项目目录里工作，后面的人能看到前面的汇报。不同成员的只读任务可以勾选「和上一项同时进行」，一起开始，互相看不到对方这一轮的汇报。改文件的任务始终一个一个来，同一位成员也不会同时做两项。执行时能看到每一步的状态和命令摘要。失败、停止或跳过任务后，点「继续未完成的」可以带上此前的补充说明和已完成任务的汇报。继续执行默认只读，需要写入时请重新确认。

验收人最后要写明「通过」「不通过」或「无法确认」，界面按这一行显示结果，没写就算无法确认，不会当成通过。没有通过时点「按意见返工」，会带上验收意见重新分工，由你确认后才开始。

**执行中随时插话。** 不必等做完才能说话：

- 直接在输入框里发消息，它会作为「补充说明」交给接下来的成员和验收的人，不打断正在执行的成员。如果你还没发出去团队就已经结束，这段文字会留在输入框里并提示你，不会变成一轮新讨论。
- 想让正在执行的成员也照着改，点这一项上的「重做」：停下当前这次，带上最新的补充重新做。
- 某一项不想做了就点「跳过」，验收也可以跳过；或者点「停止」整轮结束。中途停下时已经改的文件不会回滚，改动清单会随之更新。

<p align="center"><img src="docs/team-steer.png" width="760" alt="执行中发出补充说明、跳过一项任务，使用模拟数据" /></p>

**在独立工作树里改（推荐）**。在「让团队开工」中选择「允许 Codex 修改项目文件」，再勾选本次写入确认。对于已有提交的 Git 项目，默认从当前 HEAD 创建 `okh/<房间短 ID>-<序号>` 分支，独立工作树放在应用数据目录。原项目未提交的修改不会带入，成员和验收人都使用同一个工作树。进度条和详情可查看相对起点的文件列表和增删行数。

- **应用到项目**会把改动放进原工作区，保持未提交、未暂存。原工作区不干净、分支或提交变化、补丁冲突时会保留工作树。请先处理原项目里的变更，再应用。
- **丢弃**会删除临时工作树和分支。应用成功后也会清理它们。Git 忽略的文件不会复制，请提前保存需要的文件。
- 停止、失败、重做和重启都会保留未处理的工作树。再次开工可以沿用它，写入要重新确认。结束群聊或更换项目之前请先应用或丢弃。

取消独立工作树选项会直接在原目录执行。此时已有未提交的改动或项目未使用 Git，需额外确认风险。

权限规则很简单：

| 选项 | 谁能做什么 |
| --- | --- |
| 只读（默认） | 所有成员读取项目，给出分析和改动建议。Codex 还能运行不改文件的命令（如 `git diff`、测试）；Antigravity、DeepSeek 等只用读文件工具，不能运行命令 |
| 允许 Codex 修改项目文件 | 只对分给 Codex 的任务生效，限项目目录内，不提交、不推送、不切分支；需要你勾选确认，每次开工单独确认。其他成员仍然只读 |

> 上表说的是团队执行。只有 Codex 有可靠的项目内写入沙盒，所以改文件的任务交给它，其他成员负责调研、审查和复核。想让 Antigravity 或 DeepSeek 动手，可以在单聊里用[逐项审批](#逐项审批)。建议在干净的 Git 工作区里开工，做完用 `git diff` 检查。

## 其他能力

| 场景 | 能做什么 |
| --- | --- |
| 单聊 | 选成员、模型和推理强度；Codex 可选只读 / 项目读写 / 单次完全访问；Antigravity、DeepSeek 和 WorkBuddy 可选[逐项审批](#逐项审批)；文字、代码、PDF 附件，Codex 与 Antigravity 支持图片 |
| 接着聊历史 | 项目下列出同一目录的 Codex、Antigravity、Claude Desktop / Code、DeepSeek 和 WorkBuddy 本机历史，点开导入后可以换任何成员接着聊；未归档的 Codex / Antigravity 会话会**自动跟随**原窗口的新进展 |
| 引用和侧聊 | 选中文字「添加到对话」或「在侧边聊天中提问」，侧聊只带选中的材料，不打扰主线 |
| 中途补充 | Codex 回复时可以继续发消息，直接加入本轮，不用停下重来；其他成员会在本轮结束后处理 |
| 撤销这轮改动 | 在 Git 项目里，成员改完文件后，回复下面列出这一轮改了哪些文件，可以一键退回，也可以再恢复。之后又被改过的文件不会被覆盖。详见[撤销的范围](#撤销一轮改动) |
| 换人接着做 | 额度用完、登录过期或出错时，在失败提示里点「换人接着做」，把没答完的要求交给另一位成员。权限不会带过去 |
| 从这里分叉 | 把某条消息之前的内容复制成一条新对话，换个做法再试，原对话不变。从自己的提问分叉时，原文会放回输入框 |
| 整理对话 | 标题栏「…」里可以归档、删除或导出为 Markdown，也可以批量整理。归档的对话不在侧栏显示，仍能搜到。删除的对话在「最近删除」保留 30 天，官方客户端里的原会话不受影响 |
| 快捷键 | **⌘K** 快速切换对话和常用操作，**⇧⌘O** 新对话，**⌘\\** 收起侧栏，**⌘,** 设置。Windows 用 Ctrl |
| 搜索 | 左栏搜索框同时查标题和聊天内容，点结果直接跳到那条消息。长对话可以向前或向后翻页，点向下箭头回到最新消息。还没打开过的客户端历史不在范围内 |
| 让另一位审一下 | 单聊里成员答完后，一键请另一位成员只读审查：核对你的要求、回复和未提交的改动，给出「通过 / 需要修改」。意见放在这条回复下面，由你决定要不要引用给原来的成员 |
| 查看过程 | 回复里展示 Agent 公开的阶段说明和命令摘要（不展示内部推理）；可写 Codex 完成后可展开查看文件变更摘要 |
| 群聊与会议 | 会议已并入群聊界面显示，旧会议数据、主持人和轮次保持不变；设置里可恢复独立会议列表 |
| 本地 Bot | 给某个模型配上名字、职责和记忆，作为群聊成员 |
| PowerTools | 请求数、缓存命中、错误、额度和重置时间；上下文占用和本机压缩 |
| 手机 | 同一 Wi-Fi 下扫码配对，默认只读，可按对话授权发言和停止；群聊可实时查看团队任务进度。见[手机连接](docs/phone.md) |

<p align="center"><img src="docs/review.png" width="760" alt="Antigravity 审查 Codex 的回复并建议修改，使用模拟数据" /></p>

<a id="逐项审批"></a>
**逐项审批。** Antigravity、DeepSeek 和 WorkBuddy 默认只读。在关联了项目的单聊里，从输入框的权限菜单选「逐项审批」后，它们可以改项目文件和运行命令，每一步都先停下来等你点「允许一次」。

- 卡片会列出要改的文件和差异，或完整命令。命令要离开沙箱时会用黄色提醒：它可以联网，也能改动项目以外的文件，那部分无法撤销。
- 直接写项目以外的文件、写 `.git`、内容不完整的请求会自动拒绝。5 分钟没有处理也按拒绝算。
- 只能在这台电脑上选择和批准，手机和远程页面不行。群聊和团队执行里它们仍然只读。
- 你在 Antigravity 自己的设置里设为始终允许的操作，它不会再问。

<a id="撤销一轮改动"></a>
**撤销一轮改动。** Codex 可写的每一轮开始前和结束后，Harness 会给项目各存一份快照，两份的差别就是这一轮的改动。团队执行里的每项写入任务也一样。

- 快照放在应用数据目录的 `undo/` 里，只存在本机，每个对话保留最近 10 轮、最多 14 天。你的 Git 仓库只被读取，不会多出提交、分支或暂存。没有被 Git 忽略的未提交文件也会存进快照。
- 只撤销这一轮动过的文件。其中任何一个后来又被改过，就整轮都不动，并告诉你是哪个文件。
- 以下情况不提供撤销：项目没有用 Git、文件超过 2 万个或 500 MB、未提交的内容超过 200 MB、这一轮里提交过或切换过分支、同时有别的任务在改同一个项目。被 Git 忽略的文件不在范围内。
- 按时间判断，所以这一轮期间你自己改的文件也会算在内，撤销前请看一眼文件列表。

**每天自动备份。** 有变化的日子，Harness 每天在应用数据目录的 `backups/` 里存一份对话、附件和设置，保留最近 7 份，不含登录和配对信息，未额外加密。在「设置 → 备份」可以立即备份，或恢复到某一份。恢复之前会先把现在的内容再备份一次。永久删除的对话会留在已有的备份里，直到备份被新的替换。

**意外中断后会自己恢复。** 后台服务崩溃后会自动重新启动，10 分钟内最多 3 次，之后停下来等你重新打开。磁盘写满时，已经收到的回复会先留在内存里，能写入后自动保存，其他对话不受影响。没发出的文字存在本机，刷新或重新打开后还在，附件需要重新添加。

**出错时看原因。** 失败提示会说明是登录、额度、超时、网络还是进程退出。「设置 → 失败记录」保留最近 50 条，只存在本机，隐去邮箱、密钥和用户目录，不含对话内容，提问题时可以直接复制。

<p align="center"><img src="docs/discussion.png" width="760" alt="群聊里成员各自回答，使用模拟数据" /></p>

## 支持的成员

| 成员 | 接入方式 | 单聊 | 群聊 / 团队 | 团队执行时改文件 |
| --- | --- | --- | --- | --- |
| Codex | Mac 桌面对话直连已有 App Server，Windows 桌面对话使用原窗口，独立运行使用本机 CLI | ✓ | ✓ | ✓（需确认） |
| Antigravity | 官方 CLI 的 ACP 会话，单聊里可逐项审批；也可选择用 Mac / Windows 客户端窗口 | ✓ | ✓ | 只读 |
| DeepSeek Harness / WorkBuddy | 本机 ACP 会话，单聊里可逐项审批 | ✓ | ✓ | 只读 |
| Claude Code | 本人登录的官方 CLI，默认关闭 | ✓（只读） | ✓（只读） | — |
| Gemini（实验） | 连接 Mac 客户端里已有的对话 | ✓ | — | — |
| 本地 Bot | 基于上面任一模型 | ✓ | ✓ | 只读 |

具体可用的模型和推理强度以你的客户端返回为准。[连接方式和限制](docs/connections.md)。单聊和群聊讨论在成员连续 10 分钟没有进展时才算超时，团队执行中 ACP 成员的单项任务上限为 10 分钟，都可以随时停止。

## 权限与数据

- 服务只监听 `127.0.0.1`。浏览器和 App 需要一次性配对码（`npm run pair` 或设置里生成）。不要把它暴露到公网；`npm run revoke` 可让所有已配对界面失效。
- 数据库在 `~/Library/Application Support/OK Harness/data.sqlite`（可用 `OKH_HOME` 指定），保存对话、附件、任务和连接设置，未额外加密。不要放进仓库、公共目录或网络盘。
- 群聊讨论阶段只能只读查看关联的项目（Claude Code 在讨论中不读文件），不改文件；团队执行阶段的权限见上表。Harness 独立单聊里的 Codex 完全访问每次需要单独确认。Mac 上的 Codex 原会话由原端决定权限和审批策略。
- 克隆源码不会带走任何人的登录、配对、数据库或额度。提交前可以用 `npm run check:public`（装了 Gitleaks 时加 `-- --strict`）检查暂存区和分支历史。

## 开发

```sh
npm ci && npm run build  # 首次运行先安装依赖并生成 dist/
npm run test:migration  # 临时目录中记录旧命令调用次数并运行单元和界面测试
npm test          # 单元测试覆盖权限边界、群聊与团队执行、用量去重和历史导入
npm run test:ui   # 16 组 Playwright 界面脚本（需要 Chrome）
```

| 目录 | 内容 |
| --- | --- |
| `server/` | 本机 HTTP 服务。`engine.mjs` 调度单聊、群聊、会议和团队执行；`sessions.mjs` 管理每个对话的成员会话；`undo.mjs` 存快照和撤销；`permissions.mjs` 核对并排队审批请求；`library.mjs`、`backup.mjs` 负责归档、删除和备份；`service.mjs` 负责后台服务的升级和恢复；`acp.mjs`、`codex.mjs`、`claude-code.mjs` 连接各客户端；`store.mjs` 是 SQLite 存储 |
| `src/` | React 界面。`main.jsx` 主框架，`team.jsx` 组队与开工，`composer.jsx` 输入框，`theme.css` 视觉层 |
| `mac/` | Swift 写的 macOS 外壳（WebKit 窗口、预览、手机桥接） |
| `design/` | 图标源文件：`icon.svg`（App 图标）、`icon-full.svg`（手机和网页图标，满版）、`mark.svg`（界面标志，对勾跟随文字颜色）。导出的 PNG 在 `mac/Icon.png`、`public/phone/icon.png` 和 `docs/icon.png`，`npm run app` 用 `mac/Icon.png` 生成 `.icns` |
| `test/` | `*.test.mjs` 为单元测试，其余为界面脚本 |

想贡献代码？先跑通 `npm test` 和 `npm run test:ui`，界面截图请用隔离数据（脚本支持 `OKH_SHOTS=<仓库外目录>`）。

## 常见问题

**会多花额度吗？** 每位成员用自己的额度。「讨论出方案」最多 2n+1 次调用（n 为成员数），团队执行是任务数 +1（验收）次，确认前界面都会写明。单聊和群聊里，成员会保持自己的会话，后续只发送新内容，不再每轮重发全部历史。Claude Code 和团队执行的每项任务仍是一次性会话。

**团队执行改坏了怎么办？** 在独立工作树模式下可直接丢弃。直接修改原目录时，点回复下面的「撤销这轮改动」。不能一键撤销时，用 `git diff` 和 `git status` 检查修改，保留开工前已有的内容。

## 继续阅读

[验证记录](docs/verification.md) · [界面验收](design-qa.md) · [用量与压缩](docs/usage.md) · [私有回放方法](docs/replay.md) · [开源复用与许可](docs/research.md)

示例图片来自独立测试环境，项目名、对话、模型和统计均为模拟数据。

---

### English summary

OK Harness is a local, Chinese-first workbench that puts the coding agents you already use (Codex, Antigravity, DeepSeek Harness / WorkBuddy, Claude Code) into one conversation. Pick 2–4 members, let them answer independently, cross-review and summarize a plan; then click **让团队开工 (Start the team)**: the lead splits the plan into tasks, you confirm owners and permissions, and members work in your linked project, one at a time when writing and side by side for read-only tasks, each reporting back, with a final verification step that must state pass or fail. In Git projects, the file changes of any single turn can be undone and restored with one click. In a one-to-one chat, one click asks a second member for a read-only review. While they work you can add notes, skip a task or redo the current one. In team runs only Codex may write files, only inside the project, never commits, and only after you confirm. In a one-to-one chat, Antigravity and DeepSeek can write or run commands too, but every single step waits for your approval. Conversations can be branched, archived, exported to Markdown and backed up daily. It can also import your local Codex, Antigravity, Claude and DeepSeek projects and conversations, and continue a conversation in its original client or as a separate thread. Runs on macOS 14+ and Windows 11; everything stays on `127.0.0.1` with your own logins. `npm ci && npm run dev` to start. MIT licensed.
