# macOS 客户端分发

源码用户可以在本机构建，也可以用浏览器访问本机服务。发布者可以将签名、公证后的 DMG 放到 GitHub Releases。下载者无需安装 Xcode、Node 或签名证书。模型和登录仍来自下载者本机的客户端或 CLI。

## 发行前

- 在可信的干净工作区核对版本、代码、依赖、许可和发布范围。使用目标架构的 macOS、Xcode 和自带许可证的独立 Node.js 24。先执行 `npm ci` 和 `npm run build` 生成测试需要的 `dist/`。再执行 `npm run test:migration`（包含单元和界面测试）、`npm run test:mac`、`npm run test:phone` 和 `npm run check:public -- --strict`。
- 通过 [Apple 开发者账户](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) 取得 **Developer ID Application** 签名身份。Apple Development 用于本机开发。运行 `security find-identity -v -p codesigning` 找到签名指纹。身份列表不能单独证明证书尚未吊销。
- 参照 [Apple 公证指南](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)，在发布机用 `xcrun notarytool store-credentials` 交互创建钥匙串配置。不要向仓库、发布附件或日志写入证书私钥、账号密码或公证凭据。

## 创建发行包

下面的命令会将签名后的 DMG 提交给 Apple 进行公证。仅在确认允许外发此构建时运行。日常 `npm run app` 不提交公证。

```sh
OKH_SIGN_IDENTITY="40位分发证书指纹" OKH_NOTARY_PROFILE="本机钥匙串配置名" npm run package:mac
```

脚本检查签名身份和吊销状态，给辅助程序、Node 和主程序开启强化运行时并加盖安全时间戳。只有 Node 申请 JIT 权限。随后生成并签名 DMG，等待公证成功，附加并验证票据，检查 Gatekeeper 评估结果。失败时不会替换本机应用或发布到 GitHub。成功后在 `build/` 下生成带版本和架构的 DMG 与 SHA-256 校验文件。

## 下载验收

在对应架构的干净 Mac 上用浏览器下载发行候选包，验证校验值、系统安全检查、拖入「应用程序」、冷启动和本机服务。首次访问项目时只授权所需目录，重启两次检查文稿授权是否复用。分别测试没有 CLI、已登录的 CLI 和授权的 Gemini 测试对话。确认无误后再把 DMG 和校验文件作为 GitHub Release 附件发布。脚本不创建 Release。遇到安全警告，保留系统防护并停止分发。
