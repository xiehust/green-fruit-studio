#!/bin/bash
# user data; log: /var/log/yue2.log. Everything comes from the bucket.
shutdown -h +@MINUTES@
# Any exit without ok=1 is a failure: power off in 15 minutes, which leaves time to read the log,
# but never later than already scheduled above.
ok=
say() { echo "$1 after $(cut -d. -f1 /proc/uptime) s"; }
trap '[ "$ok" ] || { say "FAILED powering off within 15 minutes,"; [ $((SECONDS / 60 + 15)) -ge @MINUTES@ ] || shutdown -h +15; }' EXIT
exec > /var/log/yue2.log 2>&1
set -x
export HOME=/root AWS_DEFAULT_REGION=@REGION@
# Nothing but this machine itself may connect, whatever the security group says
for t in iptables ip6tables; do $t -I INPUT ! -i lo -p tcp --syn -j DROP || exit 1; done
D=/opt/dlami/nvme; for _ in $(seq 100); do mountpoint -q $D && break; sleep 3; done
mountpoint $D || exit 1
say DISK
mkdir -p $D/env $D/models
aws configure set default.s3.preferred_transfer_client crt
for one in server.py score.py ears.py listen.py; do aws s3 cp --only-show-errors s3://@BUCKET@/boot/$one $D/$one || exit 1; done
(set -o pipefail; aws s3 cp --only-show-errors s3://@BUCKET@/@ENV@ - | zstd -dc | tar -C $D/env -xf -) & env=$!
# Listening is an extra: without it the machine still sings
listen=; pack="@LISTEN@"; [ -z "$pack" ] || { mkdir -p $D/listen; (set -o pipefail; aws s3 cp --only-show-errors "s3://@BUCKET@/$pack" - | zstd -dc | tar -C $D/listen -xf - || rm -rf $D/listen) & listen=$!; }
aws s3 cp --only-show-errors --recursive s3://@BUCKET@/@MODELS@/ $D/models/ || exit 1
say MODEL
wait $env || exit 1
[ -z "$listen" ] || wait $listen || true
say ENVIRONMENT
chmod -R go+rX $D/env $D/models $D/*.py; [ ! -d $D/listen ] || chmod -R go+rX $D/listen
# the server runs without root, so make the card's device files for it
nvidia-modprobe -u -c 0; nvidia-smi || exit 1
# Its own user without rights, nothing writable but a private /tmp, and no network beyond this machine
systemd-run --unit yue2 -p DynamicUser=yes -p IPAddressDeny=any -p IPAddressAllow=localhost -p Restart=on-failure \
  -p StandardOutput=append:/var/log/yue2-server.log -p StandardError=append:/var/log/yue2-server.log \
  -E HOME=/tmp -E HF_HUB_OFFLINE=1 -E PYTHONUNBUFFERED=1 \
  $D/env/bin/python3.12 $D/server.py $D/models --port 8004 --ears $D/listen || exit 1
for _ in $(seq 150); do
  if curl -fsS http://127.0.0.1:8004/health; then echo; say HEALTHY; ok=1; exit 0; fi
  sleep 2
done
tail -n 60 /var/log/yue2-server.log; exit 1
