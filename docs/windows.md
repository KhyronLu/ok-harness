# Windows 桌面版

Windows 版使用独立窗口和系统托盘，与本机网页版共用项目、会话和设置。数据保存在这台计算机的当前用户目录中。安装 Windows 版不会把另一台 Mac 的数据库、账号或额度带过来。

## 首次打开

1. 在 Windows 11 的「设置 → 系统 → 系统信息」查看系统类型。Intel 和 AMD 电脑选 x64，ARM 电脑选 arm64。桌面版需要 [.NET Framework](https://dotnet.microsoft.com/en-us/download/dotnet-framework) 和对应架构的 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。便携包已包含 Node.js，无需另装 Node 或编译工具。
2. 从 [GitHub Releases](https://github.com/KhyronLu/ok-harness/releases) 下载与系统类型对应的 Windows 压缩包及同名 `.sha256` 文件。也可按下文从源码运行或构建便携包。
3. 在 ZIP 所在目录打开 PowerShell，运行下面的命令。仅保留当前架构的一个 Windows ZIP。校验值用于核对文件完整性，测试包没有 Windows 发布者签名。请核对下载来源和提交，遇到系统安全拦截时保留防护并停止安装。

```powershell
$zips = @(Get-ChildItem -File 'OK-Harness-*-win-*.zip')
if ($zips.Count -ne 1) { throw '请选择仅含一个 Windows 安装包的文件夹' }
$zip = $zips[0]
$expected = ((Get-Content -Raw -LiteralPath "$($zip.FullName).sha256") -split '\s+')[0]
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zip.FullName).Hash -ne $expected) { throw '校验失败' }
Expand-Archive -LiteralPath $zip.FullName -DestinationPath '.\Harness'
```

双击 `Harness\OK Harness\OK Harness.exe`。保留同目录下的运行时、服务、界面文件和 DLL。首次启动会自动配对本机服务。关闭窗口后服务继续运行，双击托盘图标可以重新打开。升级前请先完成正在运行的任务，再右击托盘图标选择「退出并停止本机服务」。解压新版本到新目录，保留原数据目录。

## 找到原来的项目和会话

- 首次启动点「查看可导入项」，核对来源、项目路径和会话数量后，选择「同步所选项目」。默认保留索引，打开会话时再读取内容。需要离线副本时可勾选「同时保存会话正文到本机」。
- 如果跳过了首次导入，打开「设置 → 导入项目和会话」，或点左栏「项目」旁的同步图标，可随时重新扫描。只有该 Windows 用户实际可访问的项目和本地历史才会列出。
- 本机没有安装 Agent 仍可打开界面。Gemini、Grok Bot 的 Mac 辅助功能和手机局域网配对暂不支持 Windows。

## 在 Codex 或 Antigravity 原窗口续写（实验功能）

1. 在同一 Windows 用户的普通权限桌面上启动对应官方客户端，登录并打开目标对话。每个客户端保留一个主窗口，滚到最后一轮，收起弹窗，先处理已有草稿和附件。
2. 在 OK Harness 的「设置 → 成员与连接」点「刷新」，确认成员显示「桌面客户端 · 原窗口」。通过「导入项目和会话」选择桌面记录，打开后保持「原会话」。新文字单聊可以选「在客户端新建」，先在客户端选好项目。只在能确认空白页和项目时才会输入。
3. 点输入框下方的模型名，选择模型和推理强度。Low、Medium、High 对应轻度、中、高。「需原窗口确认」表示本地历史还没用过该档位。可以先点「应用到原窗口」检查，也可以直接发送。客户端仍在处理上一轮时，等它结束再改模型。若没有目标模型，可先在客户端选择，再点「跟随原端模型」。
4. 原窗口操作使用 Windows UI Automation，沿用原端的账号、权限和计费。请保持桌面解锁，操作期间不要在客户端切换对话或输入。窗口、控件、模型或文字无法核对时会中止，不会自动重发或转到 CLI。如果提示未确认，先检查客户端会话及草稿，再决定是否重试。

Codex 需要客户端的本机分页历史和模型缓存。Antigravity 使用本地工作区索引、对话记录和近期用过的模型。客户端更新、登录和控件可访问性会影响可用选项。桌面对话发言无需安装 Agent CLI。CLI 来源的历史和独立会话仍可单独使用官方 CLI。Windows 自动化回归用隔离的测试窗口，不验证特定版本厂商客户端的已登录实发。

## 从源码运行

在源码目录运行桌面桥接功能前，用 .NET SDK 执行 `dotnet build windows/OKHarness.csproj -c Release`。便携包已包含窗口组件。

网页开发需要 [Node.js 24](https://nodejs.org/en/download) 和 npm。在仓库根目录中执行以下命令。

```powershell
npm.cmd ci
npm.cmd run dev
```

浏览器默认访问 [127.0.0.1:43127](http://127.0.0.1:43127)。如需手工配对，在另一个本机终端中运行 `npm.cmd run pair` 后将一次性配对码填到本机窗口。请勿共享配对码。停止服务使用 `npm.cmd run stop`。

要构建便携包，另需 [.NET SDK](https://dotnet.microsoft.com/en-us/download/dotnet/10.0) 和可访问的 NuGet 源。使用对应架构的官方 Node.js 24 运行 `npm.cmd run package:windows`。下面的验证命令以已解压的目录为例。

```powershell
node --test test/windows-runtime.test.mjs test/standalone.test.mjs test/official-login.test.mjs test/context.test.mjs test/codex-desktop.test.mjs test/continuation.test.mjs test/desktop-new.test.mjs
dotnet run --project test/windows-ui/WindowTest.csproj -c Release
node test/windows-smoke.mjs '.\Harness\OK Harness'
```

## 验证范围与排查

窗口测试使用隔离的 WinForms 窗口，验证切换模型、连续切换三档强度、发送和拦截误发。工作流在 x64 上另用临时 Chrome 配置验证嵌套菜单、滑块和可编辑网页。若托管 ARM64 桌面拒绝前台激活，测试先确认程序拒绝操作，再仅在测试窗口中模拟焦点，并在日志中说明。便携包内的窗口组件始终检查系统前台窗口和焦点。

仓库提供 [Windows 构建工作流模板](windows-ci.yml)，目前未启用。具备工作流写入权限的维护者可将模板保存到 `.github/workflows/windows.yml`，提交后在 **Actions → Windows desktop** 查看各架构的结果。成功的构建会提供 `OK-Harness-windows-x64` 或 `OK-Harness-windows-arm64`，下载后先解压外层文件。

模板分别使用 Windows Server 2025 x64 和 Windows 11 ARM64。每种架构单独构建并检查 CLI 识别、模拟会话、原窗口控件、启动器自检和解压后的内置服务。x64 另测 Chrome 中的项目导入。服务测试使用临时用户目录和随机回环端口，覆盖首次配对、重复配对码拒绝、跳过后重新扫描、中文目录注册、重启保留设置和服务退出。它不会登录外部账号。

每个架构以该次任务的独立结果为准。如果 ARM64 环境欠缺对应的 SDK，不能用 x64 测试结果推断 ARM64 可用。自动化只检查 WebView2 组件文件，桌面窗口、WebView2 实际加载、托盘和真实模型收发仍需在目标电脑验证。

- 如果启动失败，先确认 ZIP 已完整解压、已安装 WebView2 Runtime，且端口 43127 和 43128 未被其他程序占用。
- 默认数据目录为 `%LOCALAPPDATA%\OK Harness`。自定义路径用 `OKH_HOME`，端口用 `OKH_PORT` 和 `OKH_RELAY_PORT`。同一套桌面端和命令行应使用相同配置。不要把这个目录加入仓库或发行包。
