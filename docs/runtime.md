# Cutflow 桌面运行时与随包材料

客户端用 FFmpeg 处理音视频，用 FFprobe 读取媒体信息，用 whisper.cpp 和多语言 Base 模型离线转录。正式安装包随附这些文件。以下下载和构建步骤供维护者在 Cutflow 根目录执行。

## FFmpeg 与 FFprobe

| 构建目标 | 第三方发行仓库与构建版本 | 上游 FFmpeg 提交与源码下载 | 二进制归档校验依据 |
| --- | --- | --- | --- |
| macOS 14+，Apple Silicon | [ChanTrail/FFmpeg-Builds-Full](https://github.com/ChanTrail/FFmpeg-Builds-Full) · [20261216](https://github.com/ChanTrail/FFmpeg-Builds-Full/releases/tag/20261216) | [2a475454f8](https://github.com/FFmpeg/FFmpeg/tree/2a475454f8a995d0ce2aee733c09ddc711376c5c) · [下载源码](https://github.com/FFmpeg/FFmpeg/archive/2a475454f8a995d0ce2aee733c09ddc711376c5c.tar.gz) | [GitHub Release 资产摘要](https://api.github.com/repos/ChanTrail/FFmpeg-Builds-Full/releases/assets/890606040) |
| Windows x64 | [GyanD/codexffmpeg](https://github.com/GyanD/codexffmpeg) · [8.1.2 full_build](https://github.com/GyanD/codexffmpeg/releases/tag/8.1.2) | [38b88335f9](https://github.com/FFmpeg/FFmpeg/commit/38b88335f99e76ed89ff3c93f877fdefce736c13) · [下载源码](https://github.com/FFmpeg/FFmpeg/archive/38b88335f99e76ed89ff3c93f877fdefce736c13.tar.gz) | [Microsoft WinGet 清单](https://github.com/microsoft/winget-pkgs/blob/master/manifests/g/Gyan/FFmpeg/8.1.2/Gyan.FFmpeg.installer.yaml) |

两个构建都使用静态链接。提交号取自各自的 `FFmpeg-BUILDINFO.txt`，Windows 发行方提供了 10 位短提交号。该文件的 `External libraries` 段列出第三方依赖，包括 libx264、libx265、libass、libfreetype、libvidstab 和 libzimg。上表源码下载只包含 FFmpeg 上游源码。macOS 包采用开发快照，版本字符串以日期开头。发行方会清理旧构建，建议在受控的构建缓存中保留已校验的归档。

## 准备与核验

使用 Node.js 24、系统 curl 和支持 ZIP、tar.xz 的 bsdtar（macOS 的 `tar` 或 Windows 的 `tar.exe`）。以下命令分别安装当前架构、准备全部架构、仅校验两个目录而不联网。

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

## whisper.cpp 与语音模型

运行 `npm run setup:whisper` 准备当前平台。[安装脚本](../scripts/setup-whisper.mjs)固定使用 [whisper.cpp v1.7.6](https://github.com/ggml-org/whisper.cpp/tree/v1.7.6)。多语言 Base 模型来自 [OpenAI Whisper](https://github.com/openai/whisper)，构建时下载 [GGML 格式](https://github.com/ggml-org/whisper.cpp/blob/v1.7.6/models/README.md)的预转换文件。

| 下载内容 | 本地路径 | SHA-256 |
| --- | --- | --- |
| [macOS 编译用源码](https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.7.6) | `.tools/whisper.tar.gz` | `166140e9a6d8a36f787a2bd77f8f44dd64874f12dd8359ff7c1f4f9acb86202e` |
| [Windows x64 预编译包](https://github.com/ggml-org/whisper.cpp/releases/download/v1.7.6/whisper-bin-x64.zip) | `.tools/whisper-win.zip` | `0d2eca299c248f965bd0341bcb219db4b433c7f0c0ce2200d4df85765e8156a9` |
| [两端共用的 Base 模型](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin) | `bin/models/ggml-base.bin` | `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe` |

- **macOS** 需要 CMake、Make 和 C/C++ 编译器。脚本从源码编译 `whisper-cli`，关闭共享库、Metal 和 OpenMP。
- **Windows** 从归档中提取 `whisper-cli.exe`、`whisper.dll`、`ggml.dll`、`ggml-base.dll` 和 `ggml-cpu.dll`。请将它们保留在同一目录。
- **离线构建** 可预先放入对应平台的归档和模型。设置 `CUTFLOW_WHISPER_MODEL_URL` 可切换模型下载源，仍需通过上表的摘要校验。若本机已有完整的 CLI 文件，脚本会复用它们并校验模型。需要重新验证 CLI 来源时，请在干净的检出目录构建。

## 原生 CI

在 macOS arm64 与 Windows x64 两台构建机分别执行。保持 `CUTFLOW_FFMPEG`、`CUTFLOW_FFPROBE`、`CUTFLOW_WHISPER_BIN` 和 `CUTFLOW_WHISPER_MODEL` 为空，设置作业环境变量 `CUTFLOW_TEST_RUNTIME=1` 可让原生测试在缺少媒体工具时直接失败。

```sh
npm ci
node scripts/setup-ffmpeg.mjs
node scripts/setup-ffmpeg.mjs --verify
node --import tsx --test tests/binaries.test.ts tests/media.test.ts
npm run setup:whisper
npm run test:asr
```

[运行时测试](../tests/binaries.test.ts)直接执行当前架构目录中的程序。它合成一秒画面和声音，处理 `drawtext`、`subtitles`、`ass`、`zscale`、`vidstabdetect` 和 `vidstabtransform`，用 `libx264`、`aac`、`hap`、`libvorbis` 编码，再用 FFprobe 读取产物。跨平台准备时还会检查已安装构建说明中的滤镜和编码器列表。

[语音测试](../scripts/check-asr.mjs)用本地样片检查英文转录、词语时间位置和字幕生成。打包后由[应用检查脚本](../scripts/verify-app.mjs)核对资源、CLI 版本及随包程序。原生执行结果请查看[对应版本的工作流](https://github.com/FantasticCode2019/cutflow/actions)。

## 分发范围

以下路径相对 macOS 的 `Cutflow.app/Contents/Resources/` 或 Windows 安装目录的 `resources` 文件夹。`<目标>` 分别为 `darwin-arm64`、`win32-x64`。

| 组件 | 随包材料 |
| --- | --- |
| FFmpeg 与 FFprobe | `bin/<目标>/FFmpeg-LICENSE.txt`（GPL v3）、`bin/<目标>/FFmpeg-BUILDINFO.txt`（版本、源码提交、构建选项及依赖） |
| whisper.cpp | [`bin/models/whisper.cpp-LICENSE`](../bin/models/whisper.cpp-LICENSE)（MIT） |
| Whisper 模型 | [`bin/models/whisper-LICENSE`](../bin/models/whisper-LICENSE)（MIT） |
| 演示素材 | [`samples/LICENSE`](../samples/LICENSE)（MIT） |
| CLI 的 Canvas 模块 | `cli/node_modules/@napi-rs/canvas/LICENSE` |

Cutflow 以独立子进程调用 FFmpeg、FFprobe 和 whisper-cli。桌面端和 CLI 的 npm 依赖见[锁文件](../package-lock.json)，随包路径由[打包配置](../electron-builder.yml)指定。构建脚本校验下载文件与选定的归档摘要是否一致。安装包的 `SHA256SUMS` 单独生成，详见[发布说明](release.md)。

**归档限制**　仓库尚未完整归档两个静态 FFmpeg 构建对应的第三方依赖源码、补丁、构建脚本和工具链版本。上述来源与许可索引用于逐项核对，分发时还需核查对应源码的提供方式。参考 [FFmpeg 许可说明](https://ffmpeg.org/legal.html)和 [GPLv3 第 6 条](https://www.gnu.org/licenses/gpl-3.0.html#section6)。签名会改变程序摘要，原始文件的 `--verify` 应放在签名前执行。
