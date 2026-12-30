# shellcheck shell=bash
# Runs on the machine; boot.sh and serve.sh source it. Every model comes from the bucket. When it is
# not there yet, it comes from Hugging Face once and is then kept in the bucket.
D=/opt/dlami/nvme
# shellcheck disable=SC1091
[ -n "${B:-}" ] || . /opt/h3/env
has() { aws s3 ls "s3://$B/$1" >/dev/null 2>&1; }

get_image() {
  key="image-${IMG##*:}.tar.zst"
  if has "$key"; then aws s3 cp --only-show-errors "s3://$B/$key" $D/image.tar.zst && loaded=$(zstd -dc $D/image.tar.zst | docker load | sed -n 's/^Loaded image: //p' | head -1) && docker tag "$loaded" h3:run; rm -f $D/image.tar.zst; fi
  docker image inspect "$IMG" >/dev/null 2>&1 || docker image inspect h3:run >/dev/null 2>&1 || docker pull -q "$IMG" || return 1
  docker image inspect h3:run >/dev/null 2>&1 || docker tag "$IMG" h3:run
  echo "RUNTIME $(date +%T)"
  has "$key" || { docker save h3:run | zstd -T8 -1 > $D/image.tar.zst && aws s3 cp --only-show-errors $D/image.tar.zst "s3://$B/$key"; rm -f $D/image.tar.zst; }
}
# get_model <directory> <repository> [hf download filters...]
get_model() {
  dir=$1 repo=$2; shift 2
  [ ! -e "$D/m/.$dir.ok" ] || return 0
  if has "models/$dir.complete"; then aws s3 cp --only-show-errors --recursive "s3://$B/models/$dir/" "$D/m/$dir/" || return 1
  else
    [ -x /opt/v/bin/hf ] || { python3 -m venv /opt/v && /opt/v/bin/pip -q install -U huggingface_hub hf_xet; } || return 1
    /opt/v/bin/hf download "$repo" "$@" --local-dir "$D/m/$dir" >/dev/null || return 1
    rm -rf "$D/m/$dir/.cache"
    aws s3 cp --only-show-errors --recursive "$D/m/$dir/" "s3://$B/models/$dir/" && echo ok | aws s3 cp - "s3://$B/models/$dir.complete" || return 1
  fi
  touch "$D/m/.$dir.ok"
  echo "MODEL $dir $(date +%T)"
}
fetch() {
  case $1 in
  FastH3-VAE) get_model FastH3-VAE FastVideo/FastH3-NVFP4-VAE-Decoder --revision ddd17469cab7e490b1a04baaf26b247f0f0dcf0e --include 'fast-8L/*' ;;
  FastH3-Omni) get_model FastH3-Omni FastVideo/FastH3-Omni-NVFP4-QAD --exclude 'transformer/*' ;;
  H3-Image) get_model H3-Image MiniMaxAI/MiniMax-H3-Image --exclude 'transformer_diffusers/*' --exclude 'vae_diffusers/*' --exclude 'assets/*' ;;
  H3) get_model H3 MiniMaxAI/MiniMax-H3 --include 'Ref2VA/*' ;;
  FastH3-Omni-BF16)
    get_model FastH3-Omni-BF16 FastVideo/FastVideo-FastH3-Omni-8-Step-V1 --revision 53e0d26a1691aa473b6262d8196a8feb2c297df0 || return 1
    # It takes its text encoder and VAEs from this revision of full H3. Those files are the same as
    # the ones in m/H3, so point the Hugging Face cache there instead of downloading 78 GB again.
    # The path is the one inside the container.
    base=$D/hfcache/hub/models--MiniMaxAI--MiniMax-H3/snapshots/9bfb6693f2cf6de171db46d1aa586f67d773a1da
    mkdir -p "$base" && ln -sfn /m/H3/Ref2VA "$base/Ref2VA" ;;
  *) echo "unknown model $1" >&2; return 1 ;;
  esac
}
