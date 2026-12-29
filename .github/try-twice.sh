#!/usr/bin/env bash
# 运行一个要联网下载的命令。偶尔会一直卡住，所以到时间就中断，再试一次。
# 用法：try-twice.sh 秒数 命令…
timeout --kill-after=10 "$@" && exit
echo "::warning::第一次没有成功，再试一次：${*:2}"
timeout --kill-after=10 "$@"
