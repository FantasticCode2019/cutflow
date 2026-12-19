# Cutflow 的 FFmpeg 运行时

构建机在 Cutflow 根目录准备工具。已打包的客户端直接调用包内的 FFmpeg 和 FFprobe，剪辑时无需下载或安装系统软件。

| 构建目标 | 版本与来源 | 归档校验依据 |
| --- | --- | --- |
| macOS 14+，Apple Silicon | [ChanTrail 20261216 静态构建](https://github.com/ChanTrail/FFmpeg-Builds-Full/releases/tag/20261216)，上游 [FFmpeg 2a475454f8](https://github.com/FFmpeg/FFmpeg/tree/2a475454f8a995d0ce2aee733c09ddc711376c5c) | [GitHub Release 资产摘要](https://api.github.com/repos/ChanTrail/FFmpeg-Builds-Full/releases/assets/890606040) |
| Windows x64 | [Gyan 8.1.2 full_build](https://github.com/GyanD/codexffmpeg/releases/tag/8.1.2)，上游 [FFmpeg 38b88335f9](https://github.com/FFmpeg/FFmpeg/commit/38b88335f9) | [Microsoft WinGet 清单](https://github.com/microsoft/winget-pkgs/blob/master/manifests/g/Gyan/FFmpeg/8.1.2/Gyan.FFmpeg.installer.yaml) |

两份预编译包均由第三方提供。macOS 包采用上游开发版快照，版本字符串以日期开头。校验值可以确认与所选发行包一致，无法证明供应方的构建环境或源码安全。正式发布前应审核供应方、依赖版本和构建流程。[macOS 构建仓库](https://github.com/ChanTrail/FFmpeg-Builds-Full) 定期清理旧版本，请在受控的构建缓存中保留已校验的归档。

## 准备与核验

使用项目所需的 Node.js、系统 curl 和支持 ZIP、tar.xz 的 bsdtar（macOS 的 `tar` 或 Windows 的 `tar.exe`）。以下命令分别安装当前架构、准备全部架构、仅校验两个目录而不联网。

```sh
node scripts/setup-ffmpeg.mjs
node scripts/setup-ffmpeg.mjs all
node scripts/setup-ffmpeg.mjs all --verify
```

可用 `darwin-arm64` 或 `win32-x64` 替换 `all`。脚本在[固定的下载地址和 SHA-256 清单](../scripts/setup-ffmpeg.mjs)中查找指定构建。只有归档校验通过后才会解压指定文件。两个程序、许可证和构建说明分别校验通过后，才会写入 `bin/<目标>/`。已安装文件全部通过校验时会跳过下载，其他工具和系统 PATH 保持原样。

离线构建可提前将以下原始归档放入 `.tools/ffmpeg/`。缓存损坏时脚本会中止，需更换对应归档后再运行。

| 归档文件 | SHA-256 |
| --- | --- |
| `ffmpeg-2a475454f8-macos-arm64.tar.xz` | `3451bebe79bde2035ced7881cc5cad972d522532b03e17021bb281eebfbcdad9` |
| `ffmpeg-8.1.2-full_build.zip` | `b8cdefab5f50590a076c27c2b56b0294a0e6154faded28ba1ba05ebc4f801f57` |

[解析逻辑](../src/desktop/binaries.ts)分别优先使用 `CUTFLOW_FFMPEG` 和 `CUTFLOW_FFPROBE` 指定的可执行文件路径。未指定时依次查找资源目录下的 `bin/<平台>-<架构>/`、旧版 `bin/`、macOS 的 `/opt/homebrew/bin` 与 `/usr/local/bin`，最后由 PATH 解析。开发时资源目录为项目根目录，安装后为 Electron 的 `process.resourcesPath`。

## 原生 CI

在 macOS arm64 与 Windows x64 两台构建机分别执行。保持上述两个路径覆盖变量为空，设置作业环境变量 `CUTFLOW_TEST_RUNTIME=1` 可让原生测试在缺少工具时直接失败。

```sh
npm ci
node scripts/setup-ffmpeg.mjs
node scripts/setup-ffmpeg.mjs --verify
node --import tsx --test tests/binaries.test.ts tests/media.test.ts
```

[运行时测试](../tests/binaries.test.ts)直接执行当前架构目录中的程序。它合成一秒画面和声音，处理 `drawtext`、`subtitles`、`ass`、`zscale`、`vidstabdetect` 和 `vidstabtransform`，用 `libx264`、`aac`、`hap`、`libvorbis` 编码，再用 FFprobe 读取产物。跨平台准备时还会检查已安装构建说明中的滤镜和编码器列表。

已在 macOS 14.5 arm64 上完成上述媒体处理测试。两个 Mach-O 文件的最低系统版本为 14.0，`otool -L` 仅列出系统库，`codesign --verify` 通过。Windows 已在 Mac 上完成归档和文件校验、PE x64 架构检查、构建清单核对，实际执行需由 Windows 作业验证。

## 分发范围

两个包均启用了 GPL 组件。每个平台目录保留上游的 `FFmpeg-LICENSE.txt` 和 `FFmpeg-BUILDINFO.txt`。Cutflow 以独立子进程调用这两个程序。对外分发前，请按 [FFmpeg 许可说明](https://ffmpeg.org/legal.html)和 [GPLv3 第 6 条](https://www.gnu.org/licenses/gpl-3.0.html#section6)核对相应源码、依赖、构建脚本、修改记录和提供方式，并评估适用地区的编解码专利要求。本脚本仅准备程序及随附文档，未归档完整对应源码。

macOS 构建使用临时签名。正式签名和公证应纳入应用发布流程。签名会改变程序摘要，原始文件的 `--verify` 请放在签名前执行。
