#!/bin/bash
# user data of the B200 machine; log: /var/log/magi2.log
shutdown -h +@MINUTES@
# Any exit without ok=1 is a failure, unexpected ones included: power off in 30 minutes,
# which leaves time to read the log, but never later than already scheduled above.
ok=
trap '[ "$ok" ] || { echo "FAILED powering off within 30 minutes"; [ $((SECONDS / 60 + 30)) -ge @MINUTES@ ] || shutdown -h +30; }' EXIT
exec > /var/log/magi2.log 2>&1
set -x
export HOME=/root B=@BUCKET@ AWS_DEFAULT_REGION=@REGION@ IMG=@IMAGE@
D=/opt/dlami/nvme; for _ in $(seq 100); do mountpoint -q $D && break; sleep 3; done; mountpoint $D || { echo FAILED no-nvme; exit 1; }
aws configure set default.s3.preferred_transfer_client crt
aws configure set default.s3.target_bandwidth 150Gb/s
mkdir -p $D/models/MAGI-2 $D/docker
( aws s3 cp --only-show-errors --recursive s3://$B/MAGI-2/ $D/models/MAGI-2/; echo "COPIED rc=$? $(date +%T)" ) & copy=$!
python3 - <<'P'
import json, os
p = "/etc/docker/daemon.json"
d = json.load(open(p)) if os.path.exists(p) else {}
d["data-root"] = "/opt/dlami/nvme/docker"
json.dump(d, open(p, "w"), indent=1)
P
systemctl restart docker
for _ in 1 2 3; do docker pull -q $IMG && break; sleep 10; done; echo "PULLED $(date +%T)"
wait $copy
aws s3 cp --only-show-errors s3://$B/MAGI-2.files.tsv /opt/files.tsv
awk -F'\t' '{print $3"/"$4"\t"$5}' /opt/files.tsv | while IFS=$'\t' read -r f s; do [ "$(stat -c %s "$D/models/MAGI-2/$f" 2>/dev/null)" = "$s" ] || echo "$f"; done > /opt/missing
[ -s /opt/files.tsv ] && [ ! -s /opt/missing ] || { echo "FAILED incomplete model"; cat /opt/missing; exit 1; }
# the pipeline was renamed; use whichever name this image registers
CLS=$(docker run --rm --entrypoint bash $IMG -c 'grep -ohE "Magi2(Video|Base)Pipeline" /usr/local/lib/python3*/dist-packages/vllm_omni/diffusion/registry.py | sort -ru | head -1')
echo "PIPELINE $CLS"
docker run -d --name magi2 --gpus all --network host --shm-size=64g --ulimit memlock=-1:-1 \
  -e VLLM_WORKER_MULTIPROC_METHOD=spawn -e HF_HUB_OFFLINE=1 \
  --mount type=bind,src=$D/models/MAGI-2,dst=/models/MAGI-2,readonly \
  --entrypoint vllm $IMG serve /models/MAGI-2 --omni --model-class-name "$CLS" \
  --host 127.0.0.1 --port 8000 --num-gpus 8 --tensor-parallel-size 1 --text-encoder-tp-size 8 \
  --ulysses-degree 8 --ulysses-a2a-backend auto --vae-patch-parallel-size 8 --vae-parallel-mode tile --vae-use-tiling \
  --dtype bfloat16 --enforce-eager --max-num-seqs 1 --moe-backend flashinfer_cutedsl \
  --init-timeout 2400 --stage-init-timeout 1800
for _ in $(seq 480); do
  curl -fsS -o /dev/null http://127.0.0.1:8000/health 2>/dev/null && { echo "HEALTHY $(date +%T)"; ok=1; exit 0; }
  [ "$(docker inspect -f '{{.State.Running}}' magi2)" = true ] || { docker logs --tail 80 magi2 2>&1; echo "FAILED server exited"; exit 1; }
  sleep 5
done; echo "FAILED not healthy after 40 minutes"; exit 1
