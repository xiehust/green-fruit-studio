#!/usr/bin/env bash
# 用法（管理员身份）：install-packages.sh 存安装包的目录 [chromium]
#
# 软件源有时很慢，见过每秒只有 80 KB，光安装就超过 6 分钟。所以有缓存时直接安装，不联网；
# 没有缓存、两分钟还没装好时，换成 Ubuntu 官方的源再试一次。已经下载完的安装包不用重新下载。
set -uo pipefail
debs=$1
export browser=${2:-}

mkdir -p "$debs/partial"
# 默认装完就删安装包，这里要留下来放进缓存。
cat > /etc/apt/apt.conf.d/99debs <<EOF
Dir::Cache::archives "$debs/";
APT::Keep-Downloaded-Packages "true";
EOF

if compgen -G "$debs/*.deb" > /dev/null; then
  # 用 apt 而不是 dpkg：有的包要先升级别的包，dpkg 排不好先后，会装到一半。
  # 缓存里少了哪一个就算失败，不悄悄去下载。
  timeout --kill-after=10 120 \
    apt-get install --yes --no-install-recommends --no-download "$debs"/*.deb && exit
  echo '::warning::缓存的安装包装不上，改为联网安装'
fi

download() {
  # 上一次可能装到一半被中断，先修好。
  dpkg --configure -a
  apt-get update && apt-get install --yes --fix-broken &&
    apt-get install --yes --no-install-recommends ffmpeg || return
  [ -z "$browser" ] || node_modules/.bin/playwright install-deps "$browser"
}
export -f download

timeout --kill-after=10 120 bash -c download || {
  echo '::warning::没有装好，换成 Ubuntu 官方的源再试一次'
  sed --in-place '/azure/d' /etc/apt/apt-mirrors.txt
  timeout --kill-after=10 180 bash -c download || exit
}
# 只留下安装包，让后面保存缓存的步骤读得到。
rm -rf "$debs/partial" "$debs/lock"
chmod --recursive a+rX "$debs"
