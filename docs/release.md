# Cutflow 桌面版发布

从 [GitHub Releases](https://github.com/FantasticCode2019/cutflow/releases/latest) 下载最新正式版。常规提交由 [Desktop](../.github/workflows/desktop.yml) 执行 Mac 回归测试，可手动勾选 Windows。[Desktop Release](../.github/workflows/release.yml) 每次并行构建 macOS arm64 和 Windows x64。

## 发布一个正式版

1. 将 `package.json` 和 `package-lock.json` 的版本同步到新的三段版本号，可用 `npm version 0.12.1 --no-git-tag-version`。将更新说明写入 `docs/releases/0.12.1.md`。提交到 `main` 后检查 CI，按实际版本替换示例。
2. 在 [Actions → Desktop Release](https://github.com/FantasticCode2019/cutflow/actions/workflows/release.yml) 选择 **Run workflow → main → publish**，或运行 `gh workflow run release.yml --ref main -f mode=publish`。发布任务会固定本次提交，在两个客户端均通过验证后创建草稿，上传、校验，再发布为 Latest。也可以直接推送指向 main 历史提交的正式版本标签，如 `v0.12.1`。
3. 若已在 GitHub 网页发布正式 Release，`release.published` 事件会对同一标签补传文件。此时发布页会先于安装包可见，请在网页上写明签名状态。预发布版不走此流程。已有同名正式文件不会被覆盖。开启不可变发行版时应选用第 2 步，先传文件再发布。
4. 确认发布页的安装包、Skill 和校验清单齐全。用旧客户端检查更新、下载和校验，再分别验证安装、首次启动、麦克风授权、导入、导出和已有工程重开。保留旧版及升级前的工程副本。

## 构建与核验

**只构建** 时选择 `build`，**强制签名演练** 时选择 `signed`。这两种模式都仅上传 Actions 产物。未启用发布者签名时，Mac 应用使用临时签名，未经 Apple 公证，Windows 安装包没有 Authenticode 签名。系统可能阻止启动。发布前请核对[运行时和许可材料](runtime.md)。

- 两个平台各自准备锁定依赖、FFmpeg 和 Whisper，执行单元测试、媒体渲染、离线转录、类型检查和打包。检查包内 CLI、媒体程序、模型、原生模块和工程恢复。Mac 还会挂载最终 DMG，检查应用签名并用包内 CLI 验证 Skill。
- 构建任务只读仓库。汇总任务只接受本轮两个平台的产物。单平台产物保存 7 天，汇总包 `Cutflow-{version}-{attempt}` 保存 30 天。失败后请选择 **Re-run all jobs**，避免混用不同轮次。
- 只有最终发布任务请求 `contents: write`。它重新计算并核对 SHA-256，在 GitHub 核实下载文件大小和摘要。自动生成的同提交草稿可重试，手工草稿和冲突标签需要维护者核对。若公开文件不完整，先确认原因再处理，修订版使用新版本号。

| 文件 | 用途 |
| --- | --- |
| `Cutflow-0.12.0-macOS-arm64.dmg` | macOS 14 及以上的 Apple Silicon Mac |
| `Cutflow-0.12.0-Windows-x64.exe` | Windows x64 NSIS 安装程序 |
| `Cutflow-CLI-Skill.zip` | 独立的 Codex Skill，不含客户端 |
| `SHA256SUMS` | 前三个文件的 SHA-256 |

客户端会按版本和平台匹配安装包，文件名须保持上述格式。下载全部文件后可在 Mac 运行 `shasum -a 256 -c SHA256SUMS`，Windows 使用 `Get-FileHash .\Cutflow-* -Algorithm SHA256` 与清单对照。

## 启用发布者签名

在仓库 Settings → Environments 配置 `release`，允许 `main` 和用于正式发布的受保护版本标签，设置部署审核人。签名凭据仅存放在该环境。审核前确认提交、依赖和构建脚本。在仓库级 Actions Variables 中设置 `CUTFLOW_SIGN_RELEASE=true` 后，发布会强制启用以下签名校验，缺少配置或验证失败时停止发布。

| 环境配置                                                           | 值                                                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Secret `MAC_CSC_LINK`                                              | 含私钥的 Developer ID Application 证书，密码保护的 PKCS#12 文件内容按单行 Base64 编码 |
| Secret `MAC_CSC_KEY_PASSWORD`                                      | 上述证书密码                                                                          |
| Secrets `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID` | 对应团队的 Apple 账号、App 专用密码及团队编号，供应用和 DMG 公证                      |
| Secret `WIN_CSC_LINK`                                              | 含私钥的 Windows 代码签名证书，密码保护的 PFX 文件内容按单行 Base64 编码              |
| Secret `WIN_CSC_KEY_PASSWORD`                                      | 上述证书密码                                                                          |
| Variable `WIN_CERT_THUMBPRINT`                                     | 预期 Windows 发布证书指纹，40 位十六进制，无空格。更新证书时同步修改                  |

此流程适用于可在托管构建机使用的 PKCS#12 凭据。若签名密钥只支持硬件或远程签名服务，需按服务要求接入单独的签名步骤。禁止将密钥或密码提交到项目、运行参数和日志。

Mac 依次验证应用、媒体程序和 DMG 的 Developer ID、团队编号、公证票据与 Gatekeeper 评估。Windows 验证应用和 NSIS 安装包的 Authenticode 签名、时间戳与证书指纹。
