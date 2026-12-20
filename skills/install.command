#!/bin/sh
# Standalone macOS installer. No downloads, shell profile changes or privilege escalation.
set -eu
umask 077
base=$(CDPATH= cd -P "$(dirname "$0")" && pwd)
src="$base/cutflow-cli"
dest="${CODEX_HOME:-$HOME/.codex}/skills/cutflow-cli"
fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

cli=
if [ "$#" -ne 0 ]; then
  if [ "$#" -ne 2 ] || [ "$1" != '--cli' ]; then
    fail "用法  sh install.command [--cli /完整路径/cutflow]"
  fi
  path=$2
  [ -n "$path" ] || fail "请提供 Cutflow.app 或 CLI 的绝对路径。"
  case "${path%/}" in
    *.app) path="${path%/}/Contents/Resources/cutflow" ;;
  esac
  cli=$(CUTFLOW_CLI="$path" sh "$src/scripts/cutflow.sh" --locate)
fi

for item in SKILL.md agents/openai.yaml references/editing.md references/workflows.md scripts/cutflow.sh; do
  [ -s "$src/$item" ] || fail "缺少 $item，请完整解压 Cutflow Skill 安装包。"
done

mkdir -p "$(dirname "$dest")"
if [ -e "$dest" ] || [ -L "$dest" ]; then
  fail "已有同名 Skill，已保留原文件。需要更新时请先将 $dest 移到 skills 目录之外备份。"
fi
mkdir "$dest"
cp -R "$src/agents" "$src/references" "$dest/"
mkdir "$dest/scripts"
cp "$src/scripts/cutflow.sh" "$dest/scripts/"
if [ -n "$cli" ]; then printf '%s\n' "$cli" > "$dest/scripts/cli-path"; fi
cp "$src/SKILL.md" "$dest/"
printf '已安装到 %s\n' "$dest"
if found=$(sh "$dest/scripts/cutflow.sh" --locate); then
  printf 'CLI  %s\n' "$found"
fi
printf '%s\n' '在 Codex 的下一轮对话中输入「用 $cutflow-cli 检查剪辑环境」。'
