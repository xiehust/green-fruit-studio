#!/bin/bash
# mode.sh draft  images + fast video, one card each
# mode.sh final  full-quality video on both cards, no images
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
case "${1:-}" in draft|final) ;; *) echo "usage: mode.sh draft|final" >&2; exit 1;; esac
remote "bash /opt/h3/serve.sh $1 >/dev/null; echo switching to $1"
echo "wait for status.sh to show 200 again"
