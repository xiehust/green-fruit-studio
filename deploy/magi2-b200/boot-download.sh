#!/bin/bash
# user data of the download machine
shutdown -h +180
# Any exit without ok=1 is a failure, unexpected ones included: power off in 30 minutes,
# which leaves time to read the log, but never later than already scheduled above.
ok=
trap '[ "$ok" ] || { echo "FAILED powering off within 30 minutes"; [ $((SECONDS / 60 + 30)) -ge 180 ] || shutdown -h +30; }' EXIT
exec > /var/log/download.log 2>&1
set -x
export HOME=/root B=@BUCKET@ AWS_DEFAULT_REGION=@REGION@ HF_XET_HIGH_PERFORMANCE=1 HF_HUB_DISABLE_PROGRESS_BARS=1
D=/opt/dlami/nvme; for _ in $(seq 60); do mountpoint -q $D && break; sleep 3; done; mountpoint $D || exit 1
export D HF_HOME=$D/hf; mkdir -p $D/m
python3 -m venv /opt/v && /opt/v/bin/pip -q install -U huggingface_hub hf_xet
cat > /opt/list.py <<'P'
from huggingface_hub import HfApi
a = HfApi()
for repo, d, only in [
    ("sand-ai/MAGI-2", "base", None),
    ("sand-ai/MAGI-2-TurboVAED", "turbo_vae", None),
    ("Qwen/Qwen3.5-27B", "text_encoder", None),
    ("Wan-AI/Wan2.2-TI2V-5B", "vae", "Wan2.2_VAE.pth"),
    ("earlab/EAR_VAE", "ear_vae", "pretrained_weight/ear_vae_44k.pyt"),
]:
    i = a.model_info(repo, files_metadata=True)
    for s in i.siblings:
        if only in (None, s.rfilename):
            print(repo, i.sha, d, s.rfilename, s.size, sep="\t")
P
cat > /opt/one.sh <<'O'
#!/bin/bash
IFS=$'\t' read -r repo sha d f size <<< "$1"
for t in 1 2 3 4; do
  /opt/v/bin/hf download "$repo" "$f" --revision "$sha" --local-dir "$D/m/$d" >/dev/null &&
    [ "$(stat -c %s "$D/m/$d/$f")" = "$size" ] &&
    aws s3 cp --only-show-errors "$D/m/$d/$f" "s3://$B/MAGI-2/$d/$f" && { rm "$D/m/$d/$f"; echo "OK $d/$f"; exit 0; }
  echo "RETRY $t $d/$f"; sleep 5
done; echo "FAIL $d/$f"; exit 1
O
chmod +x /opt/one.sh
/opt/v/bin/python /opt/list.py > /opt/files.tsv && [ -s /opt/files.tsv ] || exit 1
tr '\n' '\0' < /opt/files.tsv | xargs -0 -P 10 -n 1 /opt/one.sh; rc=$?
aws s3 cp /var/log/download.log s3://$B/download.log
[ $rc = 0 ] || exit 1
aws s3 cp /opt/files.tsv s3://$B/MAGI-2.files.tsv && echo ok | aws s3 cp - s3://$B/MAGI-2.complete || exit 1
ok=1
shutdown -h now
