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
MACHINE=@MACHINE@ MODE="@MODE@"
D=/opt/dlami/nvme; for _ in $(seq 100); do mountpoint -q $D && break; sleep 3; done
if [ $MACHINE != pair ]; then
  # Nothing but this machine itself may connect, also to the ports the cards use among themselves,
  # which the servers open on every address.
  for t in iptables ip6tables; do $t -I INPUT ! -i lo -p tcp --syn -j DROP || exit 1; done
  # The AMI joins all local disks at $D. Join whatever it left out, or everything if it did nothing.
  free=()
  for disk in $(lsblk -dnpo NAME,MODEL | awk '/Instance Storage/ {print $1}'); do
    [ "$(lsblk -nro NAME "$disk" | wc -l)" = 1 ] && ! blkid "$disk" >/dev/null && ! grep -q "^$disk " /proc/mounts && free+=("$disk")
  done
  if [ ${#free[@]} -ge 2 ]; then
    mdadm --create /dev/md0 --run --level=0 --raid-devices=${#free[@]} "${free[@]}" && free=(/dev/md0) || exit 1
  elif mountpoint -q $D; then free=()
  fi
  if [ ${#free[@]} = 1 ]; then mkfs.ext4 -qF -E lazy_itable_init=1,nodiscard "${free[0]}" && mkdir -p $D && mount "${free[0]}" $D || exit 1; fi
  echo "DISK $(df -h --output=size $D | tail -1)"
fi
mountpoint $D || exit 1
mkdir -p $D/m $D/docker $D/containerd $D/hfcache /opt/h3
if [ $MACHINE = image ] && [ "$(awk '/^MemTotal/ {print $2}' /proc/meminfo)" -lt 200000000 ]; then
  # While loading, all of H3-Image (about 124 GiB) sits in main memory before the larger half moves to the card
  fallocate -l 96G $D/swap && chmod 600 $D/swap && mkswap $D/swap && swapon $D/swap || exit 1
fi
aws configure set default.s3.preferred_transfer_client crt
aws configure set default.s3.target_bandwidth 100Gb/s
# shellcheck disable=SC2043
for f in @FILES@; do aws s3 cp --only-show-errors "s3://$B/@SCRIPTS@$f" /opt/h3/$f || exit 1; done
echo "$IMG" > /opt/h3/image
printf 'export HOME=/root B=%q AWS_DEFAULT_REGION=%q IMG=%q HF_XET_HIGH_PERFORMANCE=1 HF_HUB_DISABLE_PROGRESS_BARS=1\n' "$B" "$AWS_DEFAULT_REGION" "$IMG" > /opt/h3/env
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

# shellcheck source-path=SCRIPTDIR source=fetch.sh
. /opt/h3/fetch.sh || exit 1
get_image & image=$!
# shellcheck disable=SC2043
for model in @MODELS@; do fetch "$model" || exit 1; done
if [ $MACHINE = pair ]; then
  # FastH3 also takes a few components of the base model from the Hugging Face cache (about 11 GB)
  if has hfcache.tar; then aws s3 cp --only-show-errors s3://$B/hfcache.tar - | tar -C $D/hfcache -xf -; fi
fi
wait $image || exit 1
case $MACHINE in
pair) bash /opt/h3/serve.sh draft; printf '%s\n' 'h3-image 8001' 'h3-video 8002' > /opt/h3/servers ;;
image) bash /opt/h3/serve.sh image; echo 'h3-image 8001' > /opt/h3/servers ;;
video) # shellcheck disable=SC2086
  bash /opt/h3/serve.sh pool $MODE || exit 1 ;;
esac
for _ in $(seq 240); do
  up=0 waiting=0 lost=
  while read -r name port; do
    if [ -z "$(docker ps -q --filter "name=^$name\$")" ]; then lost="$lost $name"
    elif curl -fsS -o /dev/null "http://127.0.0.1:$port/health" 2>/dev/null; then up=$((up + 1))
    else waiting=$((waiting + 1)); fi
  done < /opt/h3/servers
  # Several video servers can do without one of them; the others stay useful.
  if [ "$lost" ] && { [ $MACHINE != video ] || [ $((up + waiting)) = 0 ]; }; then
    for name in $lost; do docker logs --tail 60 "$name"; done; echo "FAILED a server exited"; exit 1
  fi
  if [ $waiting = 0 ] && { [ $MACHINE != video ] || curl -fsS -o /dev/null http://127.0.0.1:8002/health; }; then
    for name in $lost; do docker logs --tail 60 "$name"; done
    if [ "$lost" ]; then echo "PARTLY $(date +%T) working: $up, exited:$lost"; else echo "HEALTHY $(date +%T)"; fi
    ok=1
    [ $MACHINE != pair ] || has hfcache.tar || tar -C $D/hfcache -cf - . | aws s3 cp --only-show-errors - s3://$B/hfcache.tar --expected-size 20000000000
    exit 0
  fi
  sleep 5
done; echo "FAILED not healthy after 20 minutes"; exit 1
