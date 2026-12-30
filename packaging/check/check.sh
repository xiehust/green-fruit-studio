#!/bin/sh
# 在一台真的电脑上检查装好的 studio：安装、启动、备份、更新、换电脑、接上 Claude Code 和
# Codex、停止。
#
#   tar xf gfs-check.tar.gz && sh gfs-check/check.sh
#
# 只写 ~/gfs-check 这一个目录和 ~/gfs-check-result.txt 这一个结果文件。不用 sudo，不碰 ~/.green-fruit，也不
# 碰现有的 Claude Code、Codex 的登录和设置。不调用任何模型，不花钱。
#
# 这里只认出机器，用给朋友的 install.sh 装好第一份，其余在 check.mjs 里做，由装好的 Node 执行。
set -u
umask 077
# SSH 的设置里有地址，会写进结果。
unset NODE_OPTIONS NODE_PATH CDPATH GREEN_FRUIT_HOME SSH_CONNECTION

stop() {
  printf '\n%s\n' "$1" >&2
  exit 1
}

yes=''
[ "${1:-}" != --yes ] || yes=1
here=$(cd "$(dirname "$0")" && pwd -P) || exit 1
[ "$(id -u)" -ne 0 ] || stop '请不要用 sudo，直接执行就行。没有做任何事。'
root=$HOME/gfs-check
result=$HOME/gfs-check-result.txt
if [ -e "$root" ] && [ ! -f "$root/.made-by-gfs-check" ]; then
  stop "$root 已经有别的东西了，请先挪开再执行。没有做任何事。"
fi

cat <<EOF

检查 studio 在这台电脑上能不能用。不调用模型，不花钱，不用你按什么，也不用你的登录。

要下载：  约 600 MB：Node、PostgreSQL、FFmpeg，还有临时用的 Claude Code 和 Codex。
要多久：  下载看网速，其余约四分钟。
会动什么：只写 ${root}（最多约 3 GB），最后问你要不要删；另外有一个结果文件
          $result
不会动：  正在用的 studio（~/.green-fruit），你的 Claude Code 和 Codex 的登录和设置。不用 sudo。

EOF
if [ -z "$yes" ]; then
  printf '现在开始吗？[y/N] '
  read -r answer || answer=''
  case $answer in
    [yY]*) ;;
    *) stop '没有开始，什么都没有做。' ;;
  esac
fi

free=$(df -Pk "$HOME" | awk 'NR == 2 { print int($4 / 1048576) }')
[ "$free" -ge 4 ] || stop "磁盘只剩 $free GB，至少要 4 GB。腾出一些再执行。"
# 上次没有做完的，先停下再重新来。
[ ! -x "$root/home/.green-fruit/bin/gfs" ] ||
  GREEN_FRUIT_HOME="$root/home/.green-fruit" "$root/home/.green-fruit/bin/gfs" stop >/dev/null 2>&1
rm -rf "$root"
mkdir -p "$root/home" || stop "写不了 ${root}。"
: >"$root/.made-by-gfs-check"

# 电脑里自己装的 FFmpeg 和 Node 都不用，这样才查得到下载来的能不能用。
PATH=/usr/bin:/bin:/usr/sbin:/sbin
GREEN_FRUIT_HOME=$root/home/.green-fruit
export PATH GREEN_FRUIT_HOME
# 只在这一次检查里用的登录密码。
password=$(od -An -N 24 -tx1 /dev/urandom | tr -d ' \n')

# 浏览器下载来的文件带着这个记号，Mac 会因此拦下没有签名的程序。
if [ "$(uname -s)" = Darwin ]; then
  for file in "$here"/old/* "$here"/new/*; do
    xattr -w com.apple.quarantine '0081;00000000;Safari;' "$file"
  done
fi

printf '\n1. 安装\n\n'
began=$(date +%s)
# sh 没有办法直接知道管道里前一个命令成不成功，所以记在文件里。
{
  printf '%s\n' "$password" | sh "$here/old/install.sh" --yes --username owner 2>&1
  echo $? >"$root/installed"
} | tee "$root/install.log"
if [ "$(cat "$root/installed")" != 0 ]; then
  {
    echo 'studio 检查：没有装上'
    echo "$(uname -srm) $(sw_vers -productVersion 2>/dev/null)"
    tail -n 40 "$root/install.log" | LC_ALL=C sed "s|$HOME|~|g"
  } >"$result"
  stop "没有装上，后面的都没有检查。请把 $result 发回来。"
fi

seconds=$(($(date +%s) - began))
node=$(ls -d "$GREEN_FRUIT_HOME"/tools/node-*/bin/node)
CHECK_PASSWORD=$password
export CHECK_PASSWORD
"$node" "$here/check.mjs" "$root" "$result" "$seconds"
code=$?

if [ -z "$yes" ]; then
  printf '\n检查用的都在 %s，现在删掉吗？[y/N] ' "$root"
  read -r answer || answer=''
  case $answer in [yY]*) yes=1 ;; esac
fi
if [ -n "$yes" ]; then
  rm -rf "$root"
fi
printf '\n请把这一个文件发回来：%s\n' "$result"
exit $code
