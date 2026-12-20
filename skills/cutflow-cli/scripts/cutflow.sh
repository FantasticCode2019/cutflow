#!/bin/sh
# Keep the caller's working directory, stdin, stdout, stderr and exit status.
set -eu
here=$(CDPATH= cd -P "$(dirname "$0")" && pwd)
cli=${CUTFLOW_CLI:-}
if [ -z "$cli" ] && [ -f "$here/cli-path" ]; then
  IFS= read -r cli < "$here/cli-path"
fi

if [ -z "$cli" ]; then
  installed=$(command -v cutflow || :)
  for candidate in "$installed" "/Applications/Cutflow.app/Contents/Resources/cutflow" \
      "$HOME/Applications/Cutflow.app/Contents/Resources/cutflow"; do
    case "$candidate" in
      /*) if [ -f "$candidate" ] && [ -x "$candidate" ]; then cli=$candidate; break; fi ;;
    esac
  done
fi

case "$cli" in
  /*) if [ -f "$cli" ] && [ -x "$cli" ]; then
        if [ "$#" -eq 1 ] && [ "$1" = '--locate' ]; then
          printf '%s\n' "$cli"
          exit 0
        fi
        exec "$cli" "$@"
      fi ;;
esac
printf '%s\n' '未找到可执行的 Cutflow CLI。请将 Cutflow.app 放到应用程序目录，或将 CUTFLOW_CLI 设为可执行文件的绝对路径。' >&2
exit 127
