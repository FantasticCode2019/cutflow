# 从源码调用 ffmpeg-skill

[Mac 技能兼容矩阵](mac-skill-matrix.md)逐项对照桌面入口、预览、成片和可编辑工程交换。

将 `cutflow` 与 `ffmpeg-skill` 放在同一父目录。使用 Node.js 24 和 Python 3.10 以上版本，在 Cutflow 目录执行 `npm run setup:ffmpeg`。离线转录还需执行 `npm run setup:whisper`。Windows 优先使用 `py -3`，macOS 优先使用 `python3`，也可将 `PYTHON` 指向解释器文件。

```sh
node scripts/skill.mjs --list
node scripts/skill.mjs probe samples/veo_sea.mp4 --json
node scripts/skill.mjs caption --help
node scripts/skill.mjs render project.json --json
```

脚本允许 41 个公开工具及 `crop` 别名。工具参数、标准输入输出和退出码沿用原脚本。可从任意目录指定 `skill.mjs` 的绝对路径，当前工作目录保持不变。工程素材和 SRT 的相对路径由 `render.py` 按 JSON 所在目录解析。仅运行可信工程，输出文件与覆盖规则由原工具决定。

子进程优先使用 `bin/darwin-arm64` 或 `bin/win32-x64` 中的程序。默认离线模型位于 `bin/models/ggml-base.bin`，可用 `FFMPEG_SKILL_ASR_MODEL` 覆盖。Fontconfig 配置和缓存保存在 `.tools/skill/`，中文默认优先匹配苹方或微软雅黑。系统缺少相应字体时仍可能出现缺字。此入口供开发者使用，桌面端功能与外部工具的参数范围有所不同。
