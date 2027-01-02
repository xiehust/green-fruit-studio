# shellcheck shell=bash
# Shared settings for the scripts that source this file. Override any of these in the environment.
# shellcheck disable=SC2034
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export AWS_PAGER=""
NAME="${YUE_NAME:-green-fruit-yue2}"
REGION="${YUE_REGION:-us-west-2}"
TYPES="${YUE_TYPES:-g7.2xlarge g5.2xlarge}"       # tried in this order, each in its cheapest zone first
MAX_PRICE="${YUE_MAX_PRICE:-2}"                   # USD per hour, Spot ceiling
HOURS="${YUE_HOURS:-2}"                           # the machine terminates itself after this
PORT="${YUE_PORT:-18004}"                         # on this computer
# More than this cannot be spent on one start: the machine ends itself before the ceiling price could get there.
BUDGET="${YUE_BUDGET:-4}"                           # USD
[[ $HOURS =~ ^[1-9]$ ]] || { echo "YUE_HOURS is a whole number from 1 to 9" >&2; exit 1; }
for one in "$BUDGET" "$MAX_PRICE"; do [[ $one =~ ^[0-9]+(\.[0-9]+)?$ ]] || { echo "YUE_BUDGET and YUE_MAX_PRICE are amounts in USD" >&2; exit 1; }; done
# 0.06 USD/h for the disk, the NAT gateway and its address; one hour more of it, because it is billed by the full hour
MINUTES="$(awk -v h="$HOURS" -v b="$BUDGET" -v p="$MAX_PRICE" 'BEGIN { m = int((b - 0.06) / (p + 0.06) * 60); most = h * 60 - 5; print m < most ? m : most }')"
[ "$MINUTES" -ge 20 ] || { echo "YUE_BUDGET=$BUDGET does not even pay for 20 minutes at $MAX_PRICE USD/h" >&2; exit 1; }
MODELS="YuE2-3B=8f24312f187763b9854adeec87e437e2b03bbff1 YuE2-Vae=9a63959a7e34304bd31ef7bf9940ba03ee978c51"
SOURCE=https://github.com/multimodal-art-projection/YuE
SOURCE_COMMIT=1116bea76032bee5668e5f097294d082fa0b84f0
PYTHON=3.12.16
digest() { python3 -c 'import hashlib,sys; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest()[:16])'; }
# of a large file, with whatever python3 this computer has: 3.9 on many, and no sha256sum on a Mac
sha256() { python3 -c 'import hashlib,sys
found = hashlib.sha256()
with open(sys.argv[1], "rb") as file:
    for part in iter(lambda: file.read(1 << 20), b""):
        found.update(part)
print(found.hexdigest())' "$1"; }
# What the packed environment and the models are made of; anything else here, and prepare.sh makes new ones.
ENV_KEY="env/$( { cat "$HERE/requirements.txt"; echo "$SOURCE_COMMIT $PYTHON"; } | digest).tar.zst"
MODEL_KEY="models/$(echo "$MODELS" | digest)"
# What listen.py needs, with its models in the layout their libraries look for. Kept apart from the singing.
LISTEN_MODELS="Qwen/Qwen3-ASR-1.7B=7278e1e70fe206f11671096ffdd38061171dd6e5 adefossez/HTDemucs-ft=d74ac89c3a1e874fc78f152555cf4d8533f06cd4"
LISTEN_FILES="model.pt=20ef12963ab4924bef49ac4fc7f58ad5da2ee43b2c11bc8c853c9b90ecdbc680=https://dl.fbaipublicfiles.com/mms/torchaudio/ctc_alignment_mling_uroman/model.pt
beat_this-final0.ckpt=8c328b45f59d8dd3dff219253ff6a8d6482be57d0133a29140e2febbf8eb8331=https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp/final0.ckpt"
LISTEN_KEY="env/listen-$( { cat "$HERE/requirements-listen.txt"; echo "$LISTEN_MODELS $LISTEN_FILES $PYTHON"; } | digest).tar.zst"
STATE="${YUE_STATE:-$HOME/.config/$NAME}"; mkdir -p "$STATE"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
BUCKET="${YUE_BUCKET:-$NAME-$ACCOUNT-$REGION}"
aws_r() { aws --region "$REGION" "$@"; }
tags() { echo "ResourceType=$1,Tags=[{Key=Name,Value=${2:-$NAME}},{Key=Project,Value=$NAME}]"; }
by_tag() { echo "Name=tag:Project,Values=$NAME"; }
named() { echo "Name=tag:Name,Values=$NAME-$1"; }
vpc_id() { aws_r ec2 describe-vpcs --filters "$(by_tag)" --query 'Vpcs[0].VpcId' --output text; }
nat_subnet_id() { aws_r ec2 describe-subnets --filters "$(by_tag)" "$(named nat)" --query 'Subnets[0].SubnetId' --output text; }
machine_subnets() { aws_r ec2 describe-subnets --filters "$(by_tag)" "$(named machine)" --query 'Subnets[].[AvailabilityZone,SubnetId]' --output text; }
route_table_id() { aws_r ec2 describe-route-tables --filters "$(by_tag)" "$(named "$1")" --query 'RouteTables[0].RouteTableId' --output text; }
sg_id() { aws_r ec2 describe-security-groups --filters "$(by_tag)" --query 'SecurityGroups[0].GroupId' --output text; }
nat_ids() { aws_r ec2 describe-nat-gateways --filter "$(by_tag)" Name=state,Values=pending,available,failed --query 'NatGateways[].NatGatewayId' --output text; }
addresses() { aws_r ec2 describe-addresses --filters "$(by_tag)" --query 'Addresses[].AllocationId' --output text; }
# on this computer, after the machine must have ended by itself: run down.sh
watch_ends() {
  systemctl --user stop "$NAME-down.timer" || true
  systemd-run --user --quiet --collect --unit "$NAME-down" --on-active="$((MINUTES + 15))m" -E "PATH=$PATH" -E "YUE_NAME=$NAME" -E "YUE_REGION=$REGION" -E "YUE_STATE=$STATE" -p "StandardOutput=append:$STATE/down.log" -p "StandardError=append:$STATE/down.log" bash "$HERE/down.sh"
}
instance_id() { aws_r ec2 describe-instances --filters "$(by_tag)" Name=instance-state-name,Values=pending,running --query 'Reservations[0].Instances[0].InstanceId' --output text; }
ami_id() { aws_r ec2 describe-images --owners amazon --filters 'Name=name,Values=Deep Learning Base OSS Nvidia Driver GPU AMI (Ubuntu 24.04)*' Name=state,Values=available --query 'sort_by(Images,&CreationDate)[-1].ImageId' --output text; }
has() { aws_r s3api head-object --bucket "$BUCKET" --key "$1" >/dev/null 2>&1; }
# refuse to continue if anyone added an inbound rule
assert_closed() { local n; n="$(aws_r ec2 describe-security-groups --group-ids "$1" --query 'length(SecurityGroups[0].IpPermissions)' --output text)"; [ "$n" = 0 ] || { echo "security group $1 has $n inbound rule(s); remove them first" >&2; exit 1; }; }
# The machine only reads, and only what prepare.sh and up.sh put there.
role_policy() {
  python3 - "arn:aws:s3:::$BUCKET" <<'P'
import json, sys
bucket = sys.argv[1]
print(json.dumps({"Version": "2012-10-17", "Statement": [
    {"Effect": "Allow", "Action": "s3:ListBucket", "Resource": bucket, "Condition": {"StringLike": {"s3:prefix": "models/*"}}},
    {"Effect": "Allow", "Action": "s3:GetObject", "Resource": [f"{bucket}/{one}/*" for one in ("boot", "env", "models")]},
    # What the SSM agent needs for a tunnel and a command. The ready-made AmazonSSMManagedInstanceCore
    # would also let the machine read every parameter kept in this account.
    {"Effect": "Allow", "Resource": "*", "Action": ["ssm:UpdateInstanceInformation"]
        + [f"ssmmessages:{one}Channel" for one in ("CreateControl", "CreateData", "OpenControl", "OpenData")]
        + [f"ec2messages:{one}" for one in ("AcknowledgeMessage", "DeleteMessage", "FailMessage", "GetEndpoint", "GetMessages", "SendReply")]},
]}))
P
}
# run a command on the machine through SSM and print its output
remote() {
  local id c s params
  id="$(instance_id)"; [ "$id" != None ] || { echo "no machine running" >&2; return 1; }
  params="$(python3 -c 'import json,sys; print(json.dumps({"commands":[sys.argv[1]]}))' "$1")"
  c="$(aws_r ssm send-command --instance-ids "$id" --document-name AWS-RunShellScript --parameters "$params" --query Command.CommandId --output text)"
  for _ in $(seq 30); do
    sleep 2; s="$(aws_r ssm get-command-invocation --command-id "$c" --instance-id "$id" --query Status --output text 2>/dev/null || true)"
    case "$s" in Success|Failed|Cancelled|TimedOut) break;; esac
  done
  aws_r ssm get-command-invocation --command-id "$c" --instance-id "$id" --query '[StandardOutputContent,StandardErrorContent]' --output text
}
