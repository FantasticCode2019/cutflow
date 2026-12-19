# Cutflow 正式安装包构建与发布

[Signed installers](../.github/workflows/release.yml) 只接受维护者从 `FantasticCode2019/cutflow` 的 `main` 分支手动启动。版本取自该提交的 `package.json`，只允许三段正式版本号。工作流只读仓库，产物上传到本次 Actions 运行。不会创建标签、草稿或公开 Release。

## 首次配置

在仓库 Settings → Environments 创建 `release`，仅允许 `main` 部署，设置必需的审核人并阻止本人自审。审核前确认提交、工作流、依赖锁与构建脚本。请仅在此环境保存下列配置，避免在仓库或组织级设置同名凭据。

| 环境配置                                                           | 值                                                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Secret `MAC_CSC_LINK`                                              | 含私钥的 Developer ID Application 证书，密码保护的 PKCS#12 文件内容按单行 Base64 编码 |
| Secret `MAC_CSC_KEY_PASSWORD`                                      | 上述证书密码                                                                          |
| Secrets `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID` | 对应团队的 Apple 账号、App 专用密码及团队编号，供应用和 DMG 公证                      |
| Secret `WIN_CSC_LINK`                                              | 含私钥的 Windows 代码签名证书，密码保护的 PFX 文件内容按单行 Base64 编码              |
| Secret `WIN_CSC_KEY_PASSWORD`                                      | 上述证书密码                                                                          |
| Variable `WIN_CERT_THUMBPRINT`                                     | 预期 Windows 发布证书指纹，40 位十六进制，无空格。更新证书时同步修改                  |

此流程适用于可在托管构建机使用的 PKCS#12 凭据。若签名密钥只支持硬件或远程签名服务，需按服务要求接入单独的签名步骤。禁止将密钥或密码提交到项目、运行参数和日志。

## 生成与验证

1. 确认目标版本与锁文件一致，普通 [Desktop](../.github/workflows/desktop.yml) 测试通过。进入 Actions → Signed installers → Run workflow，选择 `main`，核对目标提交后批准环境部署。
2. 两端运行锁定依赖的安装、FFmpeg 校验、Whisper 准备、自动化测试和构建。macOS 分别校验应用、媒体工具和 DMG 的 Developer ID 与团队编号，验证公证票据并运行 Gatekeeper 评估。Windows 对程序和 NSIS 安装包核验 Authenticode、时间戳和证书指纹。缺少配置或任一验证失败时不会生成汇总包。
3. 下载同一次执行的 `Cutflow-{version}-signed-{attempt}` 汇总包，解压后保留两个安装包及 `SHA256SUMS`。汇总包申请保留 30 天，单平台中间产物申请保留 7 天。重试请选择 **Re-run all jobs**，避免混用不同尝试生成的安装包。
4. 在解压目录运行 `shasum -a 256 -c SHA256SUMS`。Windows 可用 PowerShell 执行 `Get-FileHash .\Cutflow-* -Algorithm SHA256` 对照清单。两端分别用实机检查安装、首次启动、麦克风授权、导入、导出和已有工程重开。

## 人工发布

1. 核对[运行时分发说明](runtime.md#分发范围)，准备随版本提供的对应源码、依赖和许可材料。
2. 在 GitHub Releases 创建草稿，选择与已验证构建相同的提交。标签必须为 `v{version}`，例如 `v0.12.0`。上传解压后的 `Cutflow-0.12.0-macOS-arm64.dmg`、`Cutflow-0.12.0-Windows-x64.exe`、`SHA256SUMS`，按实际版本替换数字。两个安装包文件名均不带 `v`，请保留原始文件名和字节内容。
3. 核对 GitHub Release assets 中两个安装包的 `digest` 与清单中的 SHA-256 一致。客户端按照平台选取同名安装包，使用资产摘要校验下载。确认版本说明及测试结果后再由维护者发布为最新正式版。
4. 用旧版客户端手动检查更新，验证版本提示和下载校验。Actions 测试包、草稿和预发布版本均不作为正式更新。
