#!/bin/bash
# On the two-card machine:
#   mode.sh draft  images + fast video, one card each
#   mode.sh final  full-quality video on both cards, no images
# On the eight-card machine (H3_MACHINE=video), any mix that fits on 8 cards:
#   mode.sh full4:2          two servers of full H3, 4 cards each; full4tp:2 splits them another way
#   mode.sh full2:4          four servers of full H3, 2 cards each
#   mode.sh fast:8           eight servers of FastH3
#   mode.sh full2:3 fast:2   both
# Add "lora" after any of the full ones to start them ready for LoRA, see the README.
# Unfinished videos are lost.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
case "$MACHINE" in
pair)
  case "$*" in draft|final|"final lora") ;; *) echo "usage: mode.sh draft|final [lora]" >&2; exit 1;; esac
  remote "bash /opt/h3/serve.sh $* >/dev/null; echo switching to $1" ;;
video)
  assert_mode "$*"
  # In the background, because a model may have to be fetched first. Fails when a switch is still going on.
  remote "systemd-run --collect --unit=h3-mode -p StandardOutput=append:/var/log/h3-mode.log -p StandardError=append:/var/log/h3-mode.log bash /opt/h3/serve.sh pool $*" ;;
image) echo "the image machine has only one mode" >&2; exit 1 ;;
esac
echo "wait for status.sh to show 200 again"
