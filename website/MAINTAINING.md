# 下载页与版本发布

本目录是无框架静态页面，可部署到 GitHub Pages。运行时不申请录音权限；音频传输由安卓 App 与电脑端完成。

## 版本来源

website/release.json 是版本发布清单。version、androidVersionCode、repository、安装文件名和公开的安卓证书 SHA256 都在这里；不得放入私钥、配对码或本机地址。

根 package.json、android/app/build.gradle、desktop/package.json 的版本必须与清单一致。node scripts/release-validate.mjs --tag v0.1.1 --repository a0912431221-arch/lan-audio 会检查这些边界。发布新版本时同时更新版本和安卓 versionCode，再创建相应的 v 标签；现有版本的不同二进制文件不会被自动覆盖。

## 首次发布／没有 Android 签名 Secrets 时

1. 在维护者电脑使用已保存的同一私钥构建安卓 APK；不要上传私钥或 .tools。
2. 上传源代码，创建与清单一致的标签和 GitHub 测试版 Release，先手动附加 lan-audio-debug.apk。
3. 打开 Actions → Release → Run workflow，填写已有标签（首次为 v0.1.1）。工作流文件为 .github/workflows/release.yml。
4. 工作流从该精确标签下载 APK，核对实际版本和证书，再把同一 APK 内置进 Windows EXE；没有提供签名 Secrets 时不会生成替代的临时签名 APK。
5. Windows 构建与打包后启动验证成功，发布 EXE、元数据和 SHA256SUMS.txt。Release 工作流成功结束后，独立的 Pages 工作流从默认主分支读取页面并刷新下载页。

稳定文件名是 lan-audio-windows-x64.exe 和 lan-audio-debug.apk。下载页只有在 GitHub Release 的真实文件存在且地址正确时才启用相应下载按钮；代码 ZIP 不作为应用下载。

## 以后自动构建 Android

在仓库 Settings → Secrets and variables → Actions 配置以下四个 Secrets，必须全部提供：

- ANDROID_SIGNING_KEY_BASE64：维护者私有 keystore 的 Base64 内容。
- ANDROID_SIGNING_STORE_PASSWORD：keystore 密码。
- ANDROID_SIGNING_KEY_ALIAS：密钥别名。
- ANDROID_SIGNING_KEY_PASSWORD：该密钥密码。

证书必须匹配 release.json 中的 androidCertificateSha256，否则发布失败。已有安装版升级要求使用同一签名；换钥需要单独规划，不能把新生成的调试密钥当作可覆盖更新的旧密钥。

Release 工作流只在版本标签推送或维护者手动触发时读取这些 Secrets。PR 检查不读取生产签名 Secrets。私钥在临时 runner 中使用后删除，不上传为构建产物。当前 Android 仍是测试构建，Windows EXE 尚未配置代码签名。

## GitHub Pages

仓库 Settings → Pages 的构建来源选择 GitHub Actions。pages.yml 可以选择 main 分支手动运行，也会在主分支页面文件更新时部署。

Release 成功结束后，Pages 使用 workflow_run 事件自动刷新，并检出默认主分支，而不是 Release 所在的版本标签。发布失败或取消时不自动刷新。这样保持 github-pages 环境只允许 main 的现有保护规则，不需要放宽标签部署权限，也不需要额外的 Actions 写权限。

部署脚本只复制静态页面允许列表，不复制测试、源码工具链或二进制文件。下载文件始终位于 GitHub Releases。页面部署前查询实际 Release 元数据，未发布的文件不会出现假下载链接。

本地检查：

    node --test website/tests/*.test.mjs
    node scripts/release-build-site.mjs --out .tools/site-preview --offline

使用普通静态 HTTP 服务打开生成目录；直接 file:// 打开会受到浏览器模块与 fetch 限制。

“可更新”指维护源代码、创建新版本标签、发布新的安装包；当前没有应用内自动更新功能。此前已确认一加 ColorOS / Android 16 的连接及持续传输；实际听音、延迟与后台表现仍需独立验证。
