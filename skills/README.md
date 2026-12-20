# Cutflow CLI Skill

让 Codex 用本机 Cutflow 剪辑视频。安装后可以直接说「用 $cutflow-cli 把这两段视频各取前 4 秒拼起来，右上角放一个循环 GIF，加片头字幕，给我可编辑工程和 720p MP4」。

## 准备 Cutflow

从 [Cutflow 最新正式版](https://github.com/FantasticCode2019/cutflow/releases/latest) 下载客户端和同一版本的 [Cutflow-CLI-Skill.zip](https://github.com/FantasticCode2019/cutflow/releases/latest/download/Cutflow-CLI-Skill.zip)。Apple Silicon Mac 请选择 `-macOS-arm64.dmg`，将 `Cutflow.app` 放进「应用程序」或个人的 `~/Applications`。Windows x64 请选择 `-Windows-x64.exe`，按向导安装后使用下方的手动安装方式。

已有带 CLI 的 Cutflow.app 或 PATH 上的 `cutflow` 命令可直接使用。Skill 本身不含剪辑引擎、模型或用户配置。含贴纸的工程请使用支持 v6 的构建。

## 安装方式任选其一

**通过 Codex 安装**　把这一行发给 Codex。只需安装仓库中的 `skills/cutflow-cli` 子目录。

```text
请用 $skill-installer 安装 https://github.com/FantasticCode2019/cutflow/tree/main/skills/cutflow-cli
```

**Mac 离线安装**　解压 `Cutflow-CLI-Skill.zip`，双击 `install.command`。也可在这个文件夹中打开终端，运行以下命令。

```sh
sh install.command
```

如果应用在其他位置，安装时改用下面这条命令，传入应用包或 CLI 文件的绝对路径。它会把入口路径保存在本机安装副本中。也可用启动 Codex 时的环境变量 `CUTFLOW_CLI` 临时指定入口。

```sh
sh install.command --cli "/Volumes/视频工具/Cutflow.app"
```

**手动复制**　将完整的 `cutflow-cli` 文件夹复制到 Codex 的 skills 目录，默认是 `~/.codex/skills`，自定义时为 `$CODEX_HOME/skills`。其他兼容 SKILL.md 的客户端可以复制同一个文件夹。Windows 可将 Cutflow 的 `resources` 目录加入 PATH，或将 `CUTFLOW_CLI` 指向 `resources\cutflow.cmd`。本轮仅在 Apple Silicon Mac 验证。

## 确认安装

在 Codex 下一轮对话中输入 `用 $cutflow-cli 检查本机剪辑环境，告诉我能否离线转录。` 也可以从任意工作目录运行以下命令。第一条检查 CLI 位置，第二条实际调用 FFmpeg 和 FFprobe。

```sh
runner="${CODEX_HOME:-$HOME/.codex}/skills/cutflow-cli/scripts/cutflow.sh"
sh "$runner" --locate
sh "$runner" doctor --json
```

## 试剪

带贴纸的 Mac 包内含样例视频和透明 GIF。可给 Codex 这条指令，不用准备个人素材。

> 用 $cutflow-cli 找到 Mac 应用内的 Resources 目录。复制 samples/veo_sea.mp4 和 stickers/heart.gif 到新的素材目录。取视频前 5 秒，右上角叠加复制的心形贴纸，开头 2 秒加字幕「傍晚的海」。在当前目录另存 .cutflow 和 720p MP4，核对时长和音轨。全程离线。

还可以试试「检查这个工程，为成片生成中文字幕并另存 SRT」「只导出这个工程第 2 到 5 秒」「把这个目录的视频逐个生成横版和竖版」。远程服务需单独配置并授权。CLI 不会自动读取桌面钥匙串。

安装器只写入新的 `cutflow-cli` 目录，不更改 shell 配置，也不覆盖已有安装。更新时先将旧目录移出技能目录备份，再安装新版。卸载时移走该技能目录即可，已保存的工程和成片不受影响。
