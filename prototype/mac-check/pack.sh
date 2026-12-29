#!/bin/sh
# 打出给主人的压缩包。用法（在仓库根目录）：sh prototype/mac-check/pack.sh <放到哪个目录>
set -eu
out=$(CDPATH='' cd -- "$1" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
top=$work/gfs-mac-check
mkdir -p "$top/src"
cp prototype/mac-check/check.sh prototype/mac-check/check.mjs prototype/mac-check/VERSION "$top/"
# 只带跑起来要用的源码，不带文档、设计图和端到端测试。
git archive HEAD .npmrc .node-version package.json package-lock.json tsconfig.base.json tsconfig.json vitest.config.ts apps packages test prototype | tar -xf - -C "$top/src"
rm -rf "$top/src/apps/worker/art"
tar --owner=0 --group=0 --numeric-owner --sort=name --mtime='2026-12-29 00:00:00Z' -cf - -C "$work" gfs-mac-check | gzip -9n > "$out/gfs-mac-check.tar.gz"
(cd "$out" && sha256sum gfs-mac-check.tar.gz | tee gfs-mac-check.tar.gz.sha256 && wc -c gfs-mac-check.tar.gz)
