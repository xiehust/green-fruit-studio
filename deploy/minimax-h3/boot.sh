#!/bin/bash
# user data; log: /var/log/h3.log
shutdown -h +@MINUTES@
# Any exit without ok=1 is a failure: power off in 30 minutes, which leaves time to read the log,
# but never later than already scheduled above.
ok=
trap '[ "$ok" ] || { echo "FAILED powering off within 30 minutes"; [ $((SECONDS / 60 + 30)) -ge @MINUTES@ ] || shutdown -h +30; }' EXIT
exec > /var/log/h3.log 2>&1
set -x
export HOME=/root B=@BUCKET@ AWS_DEFAULT_REGION=@REGION@ IMG=@IMAGE@ HF_XET_HIGH_PERFORMANCE=1 HF_HUB_DISABLE_PROGRESS_BARS=1
D=/opt/dlami/nvme; for _ in $(seq 100); do mountpoint -q $D && break; sleep 3; done; mountpoint $D || exit 1
mkdir -p $D/m $D/docker $D/containerd $D/hfcache /opt/h3
aws configure set default.s3.preferred_transfer_client crt
aws configure set default.s3.target_bandwidth 100Gb/s
for f in serve.sh fast.yaml; do aws s3 cp --only-show-errors s3://$B/$f /opt/h3/$f || exit 1; done
echo "$IMG" > /opt/h3/image
python3 - <<'P'
import json, os
p = "/etc/docker/daemon.json"
d = json.load(open(p)) if os.path.exists(p) else {}
d["data-root"] = "/opt/dlami/nvme/docker"
json.dump(d, open(p, "w"), indent=1)
P
# Docker unpacks images in containerd's directory; on the system disk that takes minutes and nearly fills it
systemctl stop docker docker.socket containerd
sed -i 's|^#\?root = .*|root = "/opt/dlami/nvme/containerd"|' /etc/containerd/config.toml
grep -q '^root = "/opt/dlami/nvme/containerd"' /etc/containerd/config.toml || exit 1
systemctl start containerd docker || exit 1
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
  if has "models/$dir.complete"; then aws s3 cp --only-show-errors --recursive "s3://$B/models/$dir/" "$D/m/$dir/" || return 1
  else
    /opt/v/bin/hf download "$repo" "$@" --local-dir "$D/m/$dir" >/dev/null || return 1
    rm -rf "$D/m/$dir/.cache"
    aws s3 cp --only-show-errors --recursive "$D/m/$dir/" "s3://$B/models/$dir/" && echo ok | aws s3 cp - "s3://$B/models/$dir.complete" || return 1
  fi
  echo "MODEL $dir $(date +%T)"
}
if ! has models/H3.complete || ! has models/H3-Image.complete || ! has models/FastH3-Omni.complete || ! has models/FastH3-VAE.complete; then
  python3 -m venv /opt/v && /opt/v/bin/pip -q install -U huggingface_hub hf_xet || exit 1
fi
get_image & image=$!
get_model FastH3-VAE FastVideo/FastH3-NVFP4-VAE-Decoder --revision ddd17469cab7e490b1a04baaf26b247f0f0dcf0e --include 'fast-8L/*' || exit 1
get_model FastH3-Omni FastVideo/FastH3-Omni-NVFP4-QAD --exclude 'transformer/*' || exit 1
get_model H3-Image MiniMaxAI/MiniMax-H3-Image --exclude 'transformer_diffusers/*' --exclude 'vae_diffusers/*' --exclude 'assets/*' || exit 1
get_model H3 MiniMaxAI/MiniMax-H3 --include 'Ref2VA/*' || exit 1
# FastH3 also takes a few components of the base model from the Hugging Face cache (about 11 GB)
if has hfcache.tar; then aws s3 cp --only-show-errors s3://$B/hfcache.tar - | tar -C $D/hfcache -xf -; fi
wait $image || exit 1
bash /opt/h3/serve.sh draft
for _ in $(seq 240); do
  up=0; for p in 8001 8002; do curl -fsS -o /dev/null http://127.0.0.1:$p/health 2>/dev/null && up=$((up + 1)); done
  [ $up = 2 ] && {
    echo "HEALTHY $(date +%T)"; ok=1
    has hfcache.tar || tar -C $D/hfcache -cf - . | aws s3 cp --only-show-errors - s3://$B/hfcache.tar --expected-size 20000000000
    exit 0
  }
  [ "$(docker ps -q --filter name=h3- | wc -l)" = 2 ] || { docker logs --tail 60 h3-image; docker logs --tail 60 h3-video; echo "FAILED a server exited"; exit 1; }
  sleep 5
done; echo "FAILED not healthy after 20 minutes"; exit 1
