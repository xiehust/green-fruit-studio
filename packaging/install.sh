#!/bin/sh
# 安装 studio：sh install.sh。已经装过的，用它更新。
#
# 全部装在一个目录里，默认是 ~/.green-fruit，要换就先设好 GREEN_FRUIT_HOME。不用 sudo，不改终端的设置，
# 不动系统里的 Node、数据库和 FFmpeg。先说清楚要下载什么、占多少，同意之后才动手。中途断了，再执行一次会
# 接着装。
#
# 这个文件由 npm run package 生成，里面的校验值和压缩包是一对。旁边没有压缩包时，从 GitHub 上发布的那一版下载。

set -eu
umask 077
# 别的程序设的，可能让我们的 Node 先去执行别的东西。
unset NODE_OPTIONS NODE_PATH CDPATH

version='@VERSION@'
node_version='@NODE_VERSION@'
postgres_version='@POSTGRES_VERSION@'
speech_version='@SPEECH_VERSION@'

say() { printf '%s\n' "$*"; }
stop() {
  printf '\n%s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'HELP'
用法：sh install.sh [选项]

  --package 文件    程序的压缩包，不写就用和 install.sh 放在一起的那一个，没有就下载
  --files 目录      已经下载好的 Node、PostgreSQL、FFmpeg 放在哪里，有的就不下载
  --urls            只列出这台机器要下载哪些文件，不安装。可以在别的电脑上下载
  --download 目录 --for 系统
                    把装一台电脑要用的全部文件下载到这个目录，不安装。整个拷过去，在那边执行里面的
                    install.sh，不用联网。系统写 darwin-arm64（Apple 芯片的 Mac）、darwin-x64（Intel
                    的 Mac）、linux-x64、linux-arm64，或者 all
  --with-login      打开网页要登录，会请你设用户名和密码。不写就不用登录：这台电脑上能运行程序的人和
                    agent，都能用它、都能批准花钱。几个人共用的电脑请写上
  --username 名字   登录用的用户名，不写就问。写了就是要登录
  --from-docker 目录
                    从 Docker 版搬过来，写旧的代码目录。旧的要先停下，不会改动它
  --from-backup 目录
                    换电脑，或者重新装：直接用这份备份里的作品、账号和密钥
  --ignore-missing  搬过来时，旧的里面少了图片或视频、密钥解不开，也照样搬
  --yes             不再问，直接装。要登录的，密码从标准输入读一行
  --older           已经装着更新的一版时，也换成这一版。不写就停下

装在 ~/.green-fruit。要装在别处：export GREEN_FRUIT_HOME=/完整/路径
HELP
}

package=''
files=''
yes=''
username=''
with_login=''
only_urls=''
from_docker=''
from_backup=''
download_to=''
wanted=''
ignore_missing=''
older=''
while [ $# -gt 0 ]; do
  case $1 in
    --package | --files | --username | --from-docker | --from-backup | --download | --for)
      [ $# -ge 2 ] || stop "$1 后面要写内容"
      case $1 in
        --package) package=$2 ;;
        --files) files=$2 ;;
        --username) username=$2 && with_login=1 ;;
        --from-docker) from_docker=$2 ;;
        --from-backup) from_backup=$2 ;;
        --download) download_to=$2 ;;
        --for) wanted=$2 ;;
      esac
      shift 2
      ;;
    --yes | -y) yes=1 && shift ;;
    --with-login) with_login=1 && shift ;;
    --older) older=1 && shift ;;
    --ignore-missing) ignore_missing=1 && shift ;;
    --urls) only_urls=1 && shift ;;
    --help | -h) usage && exit 0 ;;
    *) usage >&2 && stop "不认识 $1" ;;
  esac
done

# 每种系统要用哪些文件。没有这种系统的，package_file 是空的。
choose() {
  package_file=''
  case $1 in
    @PLATFORMS@) ;;
  esac
}

# ── 下载 ─────────────────────────────────────────────────────────

megabytes() { say "$((($1 + 1048575) / 1048576)) MB"; }
if command -v sha256sum >/dev/null 2>&1; then
  sha256_of() { sha256sum <"$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  sha256_of() { shasum -a 256 <"$1" | cut -d' ' -f1; }
else
  stop '这台机器上没有 sha256sum，也没有 shasum，核对不了下载的内容。'
fi
# 下载到哪里，用之前先定好。
downloads=''
# http 是网站回答的状态码，只有 curl 说得出来。
http=''
# 从 $1 下载，接着上次的下。$2 不为空时后面还有地址可以换：太忙、太慢都不等。最后一个再慢也等。
get() {
  if command -v curl >/dev/null 2>&1; then
    if [ -n "$2" ]; then set -- "$1" 20000 0; else set -- "$1" 1 3; fi
    code=0
    http=$(curl -fL --proto '=https' --retry "$3" --retry-max-time 60 --connect-timeout 30 \
      --speed-time 60 --speed-limit "$2" --progress-bar -C - -w '%{http_code}' -o "$target.part" "$1") || code=$?
    return $code
  elif command -v wget >/dev/null 2>&1; then
    wget --https-only --tries=2 -c -T 60 -O "$target.part" "$1"
  else
    stop '这台机器上没有 curl，也没有 wget，下载不了。'
  fi
}
# 用法：fetch '几个地址，先试前面的' 校验值 大小。下载到 .part，核对之后才改成正式的名字。
fetch() {
  name=${1%% *}
  name=${name##*/}
  target=$downloads/$name
  is_right() { [ "$(sha256_of "$target.part" 2>/dev/null)" = "$1" ]; }
  if [ -n "$files" ] && [ -f "$files/$name" ]; then
    cp "$files/$name" "$target.part" || stop '复制不了，可能是磁盘满了。请腾出一些空间，再执行一次会接着装。'
    if ! is_right "$2"; then
      rm -f "$target.part"
      stop "$files/$name 的内容不对，没有用它。请重新下载这个文件，放回去再试。"
    fi
    mv "$target.part" "$target"
    return
  fi
  # 上次下载好了，还没有用上的。
  [ ! -f "$target" ] || mv "$target" "$target.part"
  if is_right "$2"; then
    mv "$target.part" "$target"
    return
  fi
  say "下载 ${name}（$(megabytes "$3")）"
  left=$1
  while :; do
    url=${left%% *}
    left=${left#"$url"}
    left=${left# }
    resumed=''
    [ ! -s "$target.part" ] || resumed=1
    failed=''
    get "$url" "$left" || failed=$?
    # 上次已经下完、只差核对时，有的网站会回答没有更多内容，所以以校验值为准。
    if is_right "$2"; then break; fi
    [ -z "$failed" ] || [ ! -f "$target.part" ] || [ "$(wc -c <"$target.part")" -lt "$3" ] || failed=''
    if [ -z "$failed" ]; then
      # 下完了但是不对。前面那一段可能是坏的，从头再来一次。
      rm -f "$target.part"
      if [ -n "$resumed" ]; then
        get "$url" "$left" || failed=$?
        if is_right "$2"; then break; fi
        [ -n "$failed" ] || rm -f "$target.part"
      fi
    fi
    # curl 的 22 和 wget 的 8 是网站回答了错误，curl 的 28 是超时或者太慢。
    case $failed in
      '') why='内容不对，已经删掉' ;;
      22 | 8)
        why='网站没有给，可能是太忙'
        [ "$http" != 404 ] || why='网站说没有这个文件，可能已经撤下了。请重新下载最新的 install.sh'
        ;;
      28) why='太慢，或者太久没有收到内容' ;;
      *) why='连不上，或者中途断了' ;;
    esac
    if [ -n "$left" ]; then
      next=${left%% *}
      next=${next#https://}
      say "换一个地址下载：${next%%/*}（前一个${why}）"
    elif [ -n "$failed" ]; then
      again='再执行一次会重新下载'
      [ ! -s "$target.part" ] || again='已经下载的留着，再执行一次会接着下'
      stop "下载 $name 没有成功：${why}。${again}。
一直连不上时，可以在别的电脑上下载好，放进一个目录，用 --files 指给它。几个地址都一样：
$(printf '%s\n' $1)"
    else
      stop "$name 的内容不对，已经删掉，没有用它。请换个网络再试一次。"
    fi
  done
  mv "$target.part" "$target"
}

# 听写的模型不想要时，写 SPEECH_MODELS=none。
wanted_speech() { [ "${SPEECH_MODELS:-}" = none ] || printf '%s' "$speech_urls"; }
# 国内连不上官方的，换这个镜像。
speech_mirror() { printf 'https://hf-mirror.com/%s' "${1#https://huggingface.co/}"; }

# ── 只下载，给另一台电脑用 ───────────────────────────────────────

# 用法：download_for 系统 目录。把这种系统的全部文件下载到那里。
download_for() {
  choose "$1"
  [ -n "$package_file" ] || stop "这个 install.sh 里没有给 $1 用的。"
  downloads=$2
  mkdir -p "$downloads"
  # 压缩包就在旁边的，直接用。
  files=$(dirname -- "$0")
  [ -n "$package_url" ] || [ -f "$files/$package_file" ] ||
    stop "找不到 ${package_file}。请把它和 install.sh 放在同一个目录，再执行一次。"
  fetch "${package_url:-$package_file}" "$package_sha256" "$package_bytes"
  fetch "$node_url $node_mirrors" "$node_sha256" "$node_bytes"
  fetch "$postgres_url $postgres_mirrors" "$postgres_sha256" "$postgres_bytes"
  set -- $ffmpeg_checks
  for url in $ffmpeg_urls; do
    fetch "$url" "$1" "$2"
    shift 2
  done
  # 听写的模型不是非要不可，没有下载成也能装。
  set -- $speech_checks
  for url in $(wanted_speech); do
    (fetch "$url $(speech_mirror "$url")" "$1" "$2") ||
      say '听写的模型没有下载好，不影响安装，装好之后会再下载。'
    shift 2
  done
  [ "$0" -ef "$downloads/install.sh" ] || cp "$0" "$downloads/install.sh"
}

if [ -n "$download_to$wanted" ]; then
  [ -n "$download_to" ] || stop '--for 要和 --download 一起用。'
  { [ -f "$0" ] && grep '^node_version=' "$0" >/dev/null 2>&1; } ||
    stop '请先把 install.sh 下载成一个文件，再执行 sh install.sh --download …'
  case $wanted in
    darwin-arm64 | darwin-x64 | linux-arm64 | linux-x64) download_for "$wanted" "$download_to" ;;
    all)
      # Mac 两种芯片的 FFmpeg 文件名一样，所以分开放。
      for one in darwin-arm64 darwin-x64 linux-arm64 linux-x64; do
        say ''
        say "$one"
        download_for "$one" "$download_to/$one"
      done
      ;;
    *) stop '请写明是给哪种电脑用的，例如 --for darwin-arm64。
  darwin-arm64  Apple 芯片的 Mac（M1 以后的）
  darwin-x64    Intel 的 Mac
  linux-x64     Linux，Intel 或 AMD 的处理器
  linux-arm64   Linux，ARM 的处理器
  all           四种都要' ;;
  esac
  say ''
  say "都下载好了，核对过：$download_to"
  [ "$wanted" != all ] || say '里面每种系统一个目录，用哪种就拷哪个。'
  say '把整个目录拷到那台电脑上，在终端里进入它，执行 sh install.sh，不用联网。'
  exit 0
fi

# ── 这台机器能不能装 ─────────────────────────────────────────────

if [ "$(id -u)" = 0 ]; then
  stop '请不要用 root 或 sudo 执行。数据库程序不允许用 root 运行，而且 studio 只要放在自己的家目录里，不需要管理员权限。请换成平时用的账号，再执行一次。'
fi

machine=$(uname -m)
case $(uname -s) in
  Linux)
    system=linux
    glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | sed 's/^glibc //') || glibc=''
    major=${glibc%%.*}
    minor=${glibc#*.}
    minor=${minor%%.*}
    case $major$minor in
      '' | *[!0-9]*) stop '这个 Linux 不是用 glibc 的，例如 Alpine，studio 用的程序在上面不能运行。' ;;
    esac
    if [ "$major" -lt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -lt 28 ]; }; then
      stop "这个 Linux 太旧：glibc 是 ${glibc}，至少要 2.28（例如 Ubuntu 20.04、Debian 10、Amazon Linux 2023）。"
    fi
    ;;
  Darwin)
    system=darwin
    # 在 Apple 芯片上用转译的终端时，看起来会像 Intel 的。
    [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ] && machine=arm64
    macos=$(sw_vers -productVersion)
    major=${macos%%.*}
    minor=${macos#*.}
    minor=${minor%%.*}
    if [ "$major" -lt 13 ] || { [ "$major" -eq 13 ] && [ "$minor" -lt 5 ]; }; then
      stop "macOS 太旧：现在是 ${macos}，至少要 13.5。"
    fi
    ;;
  *) stop "studio 只支持 Mac 和 Linux，这台机器是 $(uname -s)。" ;;
esac
case $machine in
  arm64 | aarch64) platform=$system-arm64 ;;
  x86_64 | amd64) platform=$system-x64 ;;
  *) stop "studio 不支持这种处理器：${machine}。" ;;
esac

choose "$platform"
[ -n "$package_file" ] || stop "这一份是给别的系统用的，没有 $platform 的。请找给你的人要一份。"

if [ -n "$only_urls" ]; then
  for url in $package_url "$node_url" "$postgres_url" $ffmpeg_urls $(wanted_speech); do say "$url"; done
  exit 0
fi

for command in sed df; do
  command -v "$command" >/dev/null 2>&1 || stop "这台机器上没有 ${command}，请先装好它。"
done
if [ $system = linux ]; then
  # Node 要用的两个系统库，干净的 Ubuntu 和 Debian 常常没有第一个。
  libraries=$(PATH=$PATH:/usr/sbin:/sbin ldconfig -p 2>/dev/null) || libraries=''
  has_library() {
    case $libraries in *"$1 "*) return 0 ;; esac
    for path in /lib/*-linux-gnu/"$1" /usr/lib/*-linux-gnu/"$1" /lib64/"$1" /usr/lib64/"$1"; do
      [ -n "$libraries" ] || [ ! -e "$path" ] || return 0
    done
    return 1
  }
  missing=''
  debian=''
  fedora=''
  lack() {
    missing="$missing${missing:+、}$1"
    debian="$debian $2"
    fedora="$fedora $3"
  }
  command -v tar >/dev/null 2>&1 || lack 'tar（用来解开压缩包）' tar tar
  command -v xz >/dev/null 2>&1 || lack 'xz（用来解开压缩包）' xz-utils xz
  has_library libatomic.so.1 || lack 'libatomic.so.1（Node 要用的系统库）' libatomic1 libatomic
  has_library libstdc++.so.6 || lack 'libstdc++.so.6（Node 要用的系统库）' libstdc++6 libstdc++
  if [ -n "$missing" ]; then
    if command -v apt-get >/dev/null 2>&1; then
      how="sudo apt update && sudo apt install$debian"
    elif command -v dnf >/dev/null 2>&1; then
      how="sudo dnf install$fedora"
    else
      how="Ubuntu、Debian：sudo apt install$debian
Fedora、Amazon Linux、RHEL：sudo dnf install$fedora"
    fi
    stop "这台机器上缺 ${missing}。
这几样要管理员来装，请自己执行下面这一条，装好之后再执行一次 install.sh：

$how"
  fi
fi
# ── 装在哪里 ─────────────────────────────────────────────────────

home=${GREEN_FRUIT_HOME:-${HOME:?}/.green-fruit}
case $home in
  /*) ;;
  *) stop 'GREEN_FRUIT_HOME 要写完整的路径，以 / 开头。' ;;
esac
# 家目录可能是一个链接，换成真的位置，下面算长度和程序自己看到的才一样。还没有建的，从已经有的那一层算起。
parent=$home
rest=''
while [ ! -d "$parent" ]; do
  [ ! -L "$parent" ] || stop "$parent 是一个链接，指向的地方现在不在：$(readlink "$parent")。是外接的硬盘的话，请先插上，再装一次。"
  rest=/$(basename -- "$parent")$rest
  parent=$(dirname -- "$parent")
done
parent=$(cd -- "$parent" && pwd -P)
home=${parent%/}$rest
# 数据库要在里面放一个文件，系统规定了它的路径最多多长。
limit=107
[ $system = darwin ] && limit=103
length=$(printf %s "$home/run/.s.PGSQL.5432" | wc -c | tr -d ' ')
if [ "$length" -gt $limit ]; then
  stop "安装目录的路径太长：$home
数据库要在里面放一个文件，系统规定它的完整路径最多 $limit 个字节（一个汉字算 3 个），现在是 $length 个。请换一个短一些的，例如先执行 export GREEN_FRUIT_HOME=\"\$HOME/gf\"，再装一次。"
fi
if [ -d "$home" ] && [ ! -e "$home/.green-fruit-home" ] && [ -n "$(ls -A "$home")" ]; then
  stop "$home 里已经有别的东西，不像是 studio 的。请换一个目录，例如先执行 export GREEN_FRUIT_HOME=\"\$HOME/green-fruit\"，再装一次。"
fi
downloads=$home/downloads

# ── 程序的压缩包 ─────────────────────────────────────────────────

if [ -z "$package" ]; then
  package=$(dirname -- "$0")/$package_file
  [ -f "$package" ] || package=./$package_file
fi
# 只下载了 install.sh 的，自己去发布的地方下载和它一对的那一个。
from_web=''
if [ ! -f "$package" ] && [ "$package" = "./$package_file" ] && [ -n "$package_url" ]; then
  from_web=1
  package=$home/downloads/$package_file
fi
[ -n "$from_web" ] || [ -f "$package" ] || stop "找不到程序的压缩包 ${package_file}。请把它和 install.sh 放在同一个目录，或者用 --package 写明在哪里。"
# 旁边就有下载好的，例如用 --download 下载、整个拷过来的，不用另外写明。
if [ -z "$files" ] && [ -f "$0" ]; then
  beside=$(dirname -- "$0")
  for url in "$node_url" "$postgres_url" $ffmpeg_urls; do
    [ ! -f "$beside/${url##*/}" ] || files=$beside
  done
fi
[ -z "$files" ] || [ -d "$files" ] || stop "没有 $files 这个目录。"
[ -z "$ignore_missing" ] || [ -n "$from_docker" ] || stop '--ignore-missing 要和 --from-docker 一起用。'
absolute() { (cd -- "$1" && pwd); }
if [ -n "$from_docker" ]; then
  [ -f "$from_docker/.env" ] || stop "$from_docker 不像是 studio 的代码目录，里面没有 .env。请写原来执行 npm start 的那个目录。"
  from_docker=$(absolute "$from_docker")
fi
if [ -n "$from_backup" ]; then
  [ -z "$from_docker" ] || stop '--from-backup 和 --from-docker 只能写一个。'
  [ -f "$from_backup/backup.json" ] || stop "$from_backup 不像是 studio 的备份，里面没有 backup.json。请写 gfs move 或者 gfs backup 做好的那个目录。"
  from_backup=$(absolute "$from_backup")
fi

# 已经装过：交给装好的那一份去更新或者搬家，它会先做备份，不成就换回来。
if [ -L "$home/programs/current" ]; then
  gfs=$home/bin/gfs
  installed=$(readlink "$home/programs/current")
  if [ ! -x "$gfs" ] || ! "$gfs" version >/dev/null 2>&1; then
    # 删掉了一部分，照原样补上。
    [ "$installed" = "$version" ] ||
      stop "$home 里装的是 ${installed}，但是缺了一部分。要先用同一版的安装包来补，再更新到 ${version}。你的作品都还在。"
    say "$home 里的程序缺了一部分，补上。你的作品不动。"
    gfs=''
  fi
fi
# 装过的、装到一半断掉的，要不要登录都已经定了。
[ -L "$home/programs/current" ] || ! grep -q '"signIn": true' "$home/data/settings.json" 2>/dev/null || with_login=1
if [ -n "$with_login" ] && grep -q '"signIn": false' "$home/data/settings.json" 2>/dev/null; then
  first=''
  [ -L "$home/programs/current" ] || first='先去掉 --with-login 再执行一次，装好之后，'
  stop "这里已经装过，网页不用登录，--with-login 没有起作用，什么都没有改。${first}要改成要登录，执行：
\"$home/bin/gfs\" login on"
fi
if [ -L "$home/programs/current" ] && [ -n "$gfs" ]; then
  if [ -n "$from_backup" ]; then
    set -- restore "$from_backup"
    [ -z "$yes" ] || set -- "$@" --yes
    if [ -z "$yes" ] && [ ! -t 0 ]; then exec "$gfs" "$@" </dev/tty; fi
    exec "$gfs" "$@"
  fi
  if [ -n "$from_docker" ]; then exec "$gfs" import "$from_docker" ${ignore_missing:+--ignore-missing}; fi
  if [ "$installed" = "$version" ]; then
    say "$home 里已经装好了，就是这一版。"
    say "启动：\"$gfs\" start"
    exit 0
  fi
  if [ -n "$from_web" ]; then
    mkdir -p "$home/downloads"
    fetch "$package_url" "$package_sha256" "$package_bytes"
  fi
  set -- update "$package" --sha256 "$package_sha256"
  [ -z "$files" ] || set -- "$@" --files "$(absolute "$files")"
  [ -z "$yes" ] || set -- "$@" --yes
  [ -z "$older" ] || set -- "$@" --older
  code=0
  if [ -z "$yes" ] && [ ! -t 0 ]; then "$gfs" "$@" </dev/tty || code=$?; else "$gfs" "$@" || code=$?; fi
  # 没有更新成的留着，下次不用再下载。
  if [ -n "$from_web" ] && [ $code = 0 ]; then rm -f "$package"; fi
  exit $code
fi

# ── 要做什么 ─────────────────────────────────────────────────────

node_home=$home/tools/node-$node_version
program=$home/programs/$version
download=0
space=0
# 名字、来源、文件的地址、一共多大、解开后占多少 KB、装好之后的位置。
plan() {
  if [ -e "$6" ]; then
    printf '  %-20s 已经有了\n' "$1"
    return
  fi
  space=$((space + $5))
  for url in $3; do
    [ -n "$files" ] && [ -f "$files/${url##*/}" ] || {
      download=$((download + $4))
      printf '  %-20s 下载 %-8s 来自 %s\n' "$1" "$(megabytes "$4")" "$2"
      return
    }
  done
  printf '  %-20s 用 %s 里下载好的\n' "$1" "$files"
}

say "要把 studio 装到 $home"
say '不用管理员权限，不改终端的设置，不动系统里的 Node、数据库和 FFmpeg。'
say '许可是 PolyForm Strict 1.0.0：个人和其他非商业用途可以使用，不能商用，不能再分发。全文装好后在 programs/current/LICENSE。'
say ''
if [ -n "$from_web" ]; then
  plan studio GitHub "$package_url" "$package_bytes" "$package_kb" "$program"
else
  printf '  %-20s 用 %s\n' studio "$package"
  [ -e "$program" ] || space=$((space + package_kb))
fi
plan "Node $node_version" nodejs.org "$node_url" "$node_bytes" "$node_kb" "$node_home"
plan "PostgreSQL $postgres_version" 'Maven 中央仓库' "$postgres_url" "$postgres_bytes" "$postgres_kb" \
  "$home/tools/postgres-$postgres_version"
if command -v ffprobe >/dev/null 2>&1 &&
  ffmpeg -nostdin -hide_banner -encoders 2>/dev/null | grep libx264 >/dev/null; then
  has_ffmpeg=1
  printf '  %-20s 用机器上已有的 %s\n' FFmpeg "$(command -v ffmpeg)"
else
  has_ffmpeg=''
  plan FFmpeg 'GitHub 等，见 --urls' "$ffmpeg_urls" "$ffmpeg_bytes" "$ffmpeg_kb" "$home/tools/ffmpeg"
fi
# 不是非要不可：没有下载成也照样装好。给了 --files、里面又没有的，不去下载。
if [ -n "$(wanted_speech)" ] && { [ -z "$files" ] || [ -f "$files/tokens.txt" ]; }; then
  plan '听写的模型' 'Hugging Face' "$speech_urls" "$speech_bytes" "$speech_kb" \
    "$home/tools/speech-$speech_version"
fi
[ $download = 0 ] ||
  say '  Node、PostgreSQL 和听写的模型连不上或者太慢时，自动换国内的镜像下载（npmmirror、阿里云、华为云、hf-mirror），内容照样核对。'
# 空的数据库，加上它写日志要用的。
space=$((space + 102400))
if [ -n "$from_docker" ]; then
  say ''
  say "装好之后，把 $from_docker 里的作品、图片、花费和密钥搬过来，再启动。那边只读，不会改动。图片和视频要另外占地方。"
  say '打开网页照旧要登录，用原来的用户名和密码。'
elif [ -z "$from_backup" ]; then
  say ''
  if [ -n "$with_login" ]; then
    say '打开网页要登录，最后请你设用户名和密码。上次已经设好的不再问。'
  else
    say '打开网页不用登录：这台电脑上能运行程序的人和 agent，都能用它、都能批准花钱。'
    say '几个人共用的电脑，请选要登录：按 n 停下，在刚才那一条的最后加上 --with-login，再执行一次。'
  fi
fi
if [ -n "$from_backup" ]; then
  say ''
  say "装好之后，用 $from_backup 里的作品、账号和密钥，再启动。图片和视频要另外占地方。"
  say '打开网页要不要登录，和做这份备份的那台一样，装好之后会写明，也能再改。'
fi
say ''
say "一共下载 $(megabytes $download)，装好之后占 $(megabytes $((space * 1024)))。你的作品以后也放在这个目录里。"

free=$(df -Pk "$parent" | sed -n '2s/.* \([0-9][0-9]*\)  *[0-9]*%.*/\1/p')
if [ -n "$free" ] && [ "$free" -lt $((space + download / 1024 + 204800)) ]; then
  stop "磁盘空间不够：$parent 所在的磁盘只剩 $(megabytes $((free * 1024)))。请先腾出一些，或者换一个目录。"
fi

# 用 curl … | sh 执行时，标准输入是这个脚本自己，要从终端读。
ask() {
  printf '%s' "$1"
  if [ -t 0 ]; then
    read -r answer || answer=''
  elif (: </dev/tty) 2>/dev/null; then
    read -r answer </dev/tty || answer=''
  else
    say ''
    stop '这里没有可以输入的终端。确定要装的话，加上 --yes 再执行一次。'
  fi
}
if [ -z "$yes" ]; then
  ask '开始装吗？[y/N] '
  case $answer in
    [yY]*) ;;
    *) stop '没有装，什么都没有改。' ;;
  esac
fi

# ── 动手 ─────────────────────────────────────────────────────────

mkdir -p "$home"
chmod 700 "$home"
[ -e "$home/.green-fruit-home" ] ||
  say '这个目录是 studio 建的。data 里是你的作品和密钥，不要删。' >"$home/.green-fruit-home"
# 两个窗口同时装会互相弄坏。记下这个进程的编号，它不在了就不算；后面换成 Node 接着装，编号不变。
if ! mkdir "$home/installing" 2>/dev/null; then
  other=$(cat "$home/installing/pid" 2>/dev/null) || other=''
  if [ -n "$other" ] && [ "$other" != $$ ] && kill -0 "$other" 2>/dev/null; then
    stop "另一个窗口正在安装（进程 ${other}），等它装完就行。确定没有的话，删掉 $home/installing 再执行一次。"
  fi
fi
echo $$ >"$home/installing/pid"
mkdir -p "$home/downloads" "$home/tools" "$home/programs"

say ''
if [ -z "$from_web" ]; then
  say '核对程序的压缩包'
  [ "$(sha256_of "$package")" = "$package_sha256" ] ||
    stop "$package 的校验值不对，没有用它。可能没有下载完，或者和这个 install.sh 不是一对。请重新下载这两个文件。"
elif [ ! -e "$program" ]; then
  fetch "$package_url" "$package_sha256" "$package_bytes"
fi

# 先解到旁边，全部做好才改成正式的名字，中途断了不会把一半当成好的。
if [ ! -e "$node_home" ]; then
  fetch "$node_url $node_mirrors" "$node_sha256" "$node_bytes"
  rm -rf "$node_home.unfinished"
  mkdir -p "$node_home.unfinished"
  top=${node_url##*/}
  top=${top%.tar.xz}
  tar -xf "$target" -C "$node_home.unfinished" --strip-components 1 "$top/bin/node" "$top/LICENSE" ||
    stop '解不开 Node 的压缩包，可能是磁盘满了。'
  mv "$node_home.unfinished" "$node_home"
  rm -f "$target"
fi
if [ ! -e "$program" ]; then
  say "解开 studio $version"
  rm -rf "$program.unfinished"
  mkdir -p "$program.unfinished"
  tar -xf "$package" -C "$program.unfinished" --strip-components 1 ||
    stop '解不开程序的压缩包，可能是磁盘满了。'
  mv "$program.unfinished" "$program"
  [ -z "$from_web" ] || rm -f "$package"
fi

set -- setup
[ -z "$with_login" ] || set -- "$@" --with-login
[ -z "$username" ] || set -- "$@" --username "$username"
if [ -n "$files" ]; then
  # 后面要换目录执行，所以写成完整的路径。
  set -- "$@" --files "$(absolute "$files")"
fi
[ -z "$from_docker" ] || set -- "$@" --from-docker "$from_docker"
[ -z "$from_backup" ] || set -- "$@" --from-backup "$from_backup"
[ -z "$ignore_missing" ] || set -- "$@" --ignore-missing
# 上面已经说过要下载 FFmpeg 的，不再问一次。原来以为不用下载的，还是要问。
if [ -n "$yes" ] || [ -z "$has_ffmpeg" ]; then set -- "$@" --yes; fi
GREEN_FRUIT_HOME=$home
# 公司的网络常常要经过代理。
NODE_USE_ENV_PROXY=1
export GREEN_FRUIT_HOME NODE_USE_ENV_PROXY
main=$program/apps/cli/src/main.ts
if [ -z "$yes" ] && [ ! -t 0 ]; then
  exec "$node_home/bin/node" "$main" "$@" </dev/tty
fi
exec "$node_home/bin/node" "$main" "$@"
