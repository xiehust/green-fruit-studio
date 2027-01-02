#!/bin/bash
# user data; log: /var/log/music.log. Everything comes from the bucket.
shutdown -h +@MINUTES@
# Any exit without ok=1 is a failure: power off in 15 minutes, which leaves time to read the log,
# but never later than already scheduled above.
ok=
say() { echo "$1 after $(cut -d. -f1 /proc/uptime) s"; }
trap '[ "$ok" ] || { say "FAILED powering off within 15 minutes,"; [ $((SECONDS / 60 + 15)) -ge @MINUTES@ ] || shutdown -h +15; }' EXIT
exec > /var/log/music.log 2>&1
set -x
export HOME=/root AWS_DEFAULT_REGION=@REGION@
# Nothing but this machine itself may connect, whatever the security group says
for t in iptables ip6tables; do $t -I INPUT ! -i lo -p tcp --syn -j DROP || exit 1; done
D=/opt/dlami/nvme; for _ in $(seq 100); do mountpoint -q $D && break; sleep 3; done
mountpoint $D || exit 1
say DISK
mkdir -p $D/env $D/model
aws configure set default.s3.preferred_transfer_client crt
aws s3 cp --only-show-errors s3://@BUCKET@/boot/server.py $D/server.py || exit 1
(set -o pipefail; aws s3 cp --only-show-errors s3://@BUCKET@/@ENV@ - | zstd -dc | tar -C $D/env -xf -) & env=$!
aws s3 cp --only-show-errors --recursive s3://@BUCKET@/models/@MODEL@/ $D/model/ || exit 1
say MODEL
wait $env || exit 1
say ENVIRONMENT
chmod -R go+rX $D/env $D/model $D/server.py
# the server runs without root, so make the card's device files for it
nvidia-modprobe -u -c 0; nvidia-smi || exit 1
# Its own user without rights, nothing writable but a private /tmp, and no network beyond this machine
systemd-run --unit music -p DynamicUser=yes -p IPAddressDeny=any -p IPAddressAllow=localhost -p Restart=on-failure \
  -p StandardOutput=append:/var/log/music-server.log -p StandardError=append:/var/log/music-server.log \
  -E HOME=/tmp -E HF_HUB_OFFLINE=1 -E PYTHONUNBUFFERED=1 \
  $D/env/bin/python3.12 $D/server.py $D/model --name @MODEL@ --port 8003 || exit 1
for _ in $(seq 150); do
  if curl -fsS http://127.0.0.1:8003/health; then echo; say HEALTHY; ok=1; exit 0; fi
  sleep 2
done
tail -n 60 /var/log/music-server.log; exit 1
