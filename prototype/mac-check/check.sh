#!/bin/sh
# 在 Mac 上检查 studio 能不能不用 Docker 运行。用完即弃。
# 只写一个新目录（一般是 ~/gfs-mac）和一个结果文件，不用 sudo，不碰现有的 Claude、Codex 设置和登录。
# 这里只认出机器、下载 Node 并核对，其余在 check.mjs 里做。
set -u
umask 077

NODE_VERSION=26.15.1
SHA_ARM64=6c0bb15defe2f5ce840456c1fbb47a9e53a5783ae6a6da0014b73bb81f0d2d20
SHA_X64=ebe87985d5839d0a8e44eadaab59b7beb8c06e5f76edd492c3f00c4859311fc9

stop() {
  printf '\n%s\n' "$1" >&2
  exit 1
}

matches() {
  [ -f "$1" ] && printf '%s  %s\n' "$sha" "$1" | shasum -a 256 -c - >/dev/null 2>&1
}

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd) || exit 1
[ "$(uname -s)" = Darwin ] || stop '这个检查只能在 Mac 上运行。'
[ "$(id -u)" -ne 0 ] || stop '请不要用 sudo，直接执行就行。没有做任何事。'

chip=$(uname -m)
# 终端用转译方式打开时，Apple 芯片也会说自己是 Intel。
if [ "$chip" = x86_64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then
  chip=arm64
fi
case $chip in
  arm64) arch=arm64 sha=$SHA_ARM64 name='Apple 芯片' ;;
  x86_64) arch=x64 sha=$SHA_X64 name='Intel 芯片' ;;
  *) stop "认不出这台机器的芯片：$chip。请把这句话发回来。" ;;
esac

system=$(sw_vers -productVersion)
major=${system%%.*}
rest=${system#*.}
minor=${rest%%.*}
[ "$rest" != "$system" ] || minor=0
if [ "$major" -lt 13 ] || { [ "$major" -eq 13 ] && [ "$minor" -lt 5 ]; }; then
  stop "这台 Mac 是 macOS $system，Node 26 要 13.5 以上，所以没法检查。请把这句话发回来：这台机器用不了。"
fi

# 已经有一个不是我们建的 gfs-mac 时，换一个名字，不动原来的。
root=$HOME/gfs-mac
if [ -e "$root" ] && [ ! -f "$root/.made-by-gfs-check" ]; then
  root=$HOME/gfs-mac-check
  if [ -e "$root" ] && [ ! -f "$root/.made-by-gfs-check" ]; then
    stop "$HOME/gfs-mac 和 $root 都已经有别的东西了。请先挪开一个再执行。没有做任何事。"
  fi
fi

if [ "${1:-}" != studio ]; then
  cat <<EOF

这台是 macOS $system，$name。

要做什么：看看 studio 在这台 Mac 上，不用 Docker 能不能跑，agent 能不能连上它，
          能不能按指纹批准。不花钱，不调用模型。
要你做的：开始后大约一两分钟，浏览器会打开网页，请照着按几次指纹。之后不用管。
要下载：  约 270 MB。这台机器上没有合适的 Claude Code 或 Codex 时，各多 150 MB 左右。
要多久：  下载看网速，其余在我们的 Linux 机器上约 4 分钟，你的 Mac 可能要久一些。
会动什么：只写 $root（最多约 3 GB），最后问你要不要删。
          另外在家目录放一个结果文件 gfs-mac-result.txt。
          按指纹时，系统的密码里会多出名字带「可以删」的记录，最后告诉你怎么删。
不会动：  你的 Claude、Codex 登录和设置，正在运行的 studio。不用 sudo。
可能弹出：「找不到钥匙串」之类的提示，点取消就行，不影响。
随时可以按 Ctrl+C 停下，再执行一次会接着做。

EOF
  printf '现在开始吗？[y/N] '
  read -r answer || answer=
  case $answer in
    [yY]*) ;;
    *) stop '没有开始，什么都没有做。' ;;
  esac
  free=$(df -Pk "$HOME" | awk 'NR == 2 { print int($4 / 1048576) }')
  [ "$free" -ge 4 ] || stop "磁盘只剩 $free GB，至少要 4 GB。腾出一些再执行。"
fi

mkdir -p "$root/downloads" "$root/tools" || stop "写不了 $root。"
: > "$root/.made-by-gfs-check"
# 路径写进结果和设置里，别处都用真实的位置。
root=$(CDPATH='' cd -- "$root" && pwd -P) || exit 1

node=$root/tools/node/bin/node
if [ ! -x "$node" ]; then
  file=node-v$NODE_VERSION-darwin-$arch.tar.xz
  kept=$root/downloads/$file
  if [ ! -f "$kept" ]; then
    printf '\n下载 Node（约 32 MB）\n'
    trap 'printf "\n停下了。已经下载的留着，再执行一次会接着做。\n"; exit 130' INT TERM HUP
    # 上次可能已经下完，只是没来得及核对，那样再接着下会报错，所以先核对。
    if ! matches "$kept.part"; then
      curl -fL --retry 3 --connect-timeout 20 -C - --progress-bar -o "$kept.part" "https://nodejs.org/dist/v$NODE_VERSION/$file"
      code=$?
      if ! matches "$kept.part"; then
        # 22 和 33 表示接不上；0 表示下完了但内容不对。这几种都从头来。
        case $code in 0 | 22 | 33) rm -f "$kept.part" ;; esac
        [ "$code" -ne 0 ] || stop 'Node 的校验值不对，已经删掉，没有运行它。请换个网络再执行一次。'
        stop '没有下载完 Node。请检查网络，再执行一次，会接着做。'
      fi
    fi
    mv "$kept.part" "$kept"
    trap - INT TERM HUP
  fi
  rm -rf "$root/tools/node.new"
  mkdir -p "$root/tools/node.new"
  tar -xf "$kept" -C "$root/tools/node.new" --strip-components 1 || stop 'Node 解不开。请把这句话发回来。'
  rm -rf "$root/tools/node"
  mv "$root/tools/node.new" "$root/tools/node"
fi
"$node" -e '' 2>/dev/null || stop "系统不让运行下载来的 Node。这很重要，请把这句话发回来：macOS $system，$name，Node 运行不了。"

GFS_ROOT=$root GFS_ARCH=$arch GFS_SYSTEM=$system GFS_CHIP=$name exec "$node" "$here/check.mjs" "$@"
