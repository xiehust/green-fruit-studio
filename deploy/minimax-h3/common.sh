# shellcheck shell=bash
# Shared settings for the scripts that source this file. Override any of these in the environment.
# shellcheck disable=SC2034
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export AWS_PAGER=""
# Which machine a script is about. Each has its own name, role, network, state directory and clock,
# and every script only touches the one it is told.
MACHINE="${H3_MACHINE:-pair}"
case "$MACHINE" in
pair)  # two 96 GB cards: images and fast video, or full video
  NAME=green-fruit-h3 REGION=ca-central-1 INSTANCE_TYPE=g7e.12xlarge MAX_PRICE=8 MODE=draft
  MODELS="FastH3-VAE FastH3-Omni H3-Image H3" CACHES=hfcache.tar ;;
video) # eight 141 GB cards: several video servers behind one port
  NAME=green-fruit-h3-video REGION=ap-northeast-1 INSTANCE_TYPE=p5en.48xlarge MAX_PRICE=40 MODE="${H3_MODE:-full4:2}"
  MODELS=H3 CACHES= ;;
image) # one 96 GB card: images only
  NAME=green-fruit-h3-image REGION=ca-central-1 INSTANCE_TYPE=g7e.4xlarge MAX_PRICE=4 MODE=image
  MODELS=H3-Image CACHES= ;;
*) echo "H3_MACHINE is pair, video or image, not $MACHINE" >&2; exit 1 ;;
esac
OPTIONAL_MODELS=; [ "$MACHINE" != video ] || OPTIONAL_MODELS=FastH3-Omni-BF16   # fetched when a mode needs it
INSTANCE_TYPE="${H3_INSTANCE_TYPE:-$INSTANCE_TYPE}"
MAX_PRICE="${H3_MAX_PRICE:-$MAX_PRICE}"             # USD per hour, Spot ceiling
HOURS="${H3_HOURS:-3}"                              # the machine terminates itself after this
IMAGE="${H3_IMAGE:-vllm/vllm-omni@sha256:91e0d4f0251ff7b417f34f091aeab47682def7e9448304cb668dacfdc6864a6e}"
VIDEO_PORT="${H3_VIDEO_PORT:-18002}"
IMAGE_PORT="${H3_IMAGE_PORT:-18001}"
if [ "$MACHINE" != pair ] && [ "${H3_NAME:-}" = green-fruit-h3 ]; then echo "green-fruit-h3 is the name of the two-card machine" >&2; exit 1; fi
NAME="${H3_NAME:-$NAME}"
STATE="${H3_STATE:-$HOME/.config/$NAME}"; mkdir -p "$STATE"
# setup.sh notes where a machine other than the default one lives, so that no later command looks in
# the wrong region, finds nothing there, and leaves the machine running.
KNOWN_REGION="$(cat "$STATE/region" 2>/dev/null || true)"
REGION="${H3_REGION:-${KNOWN_REGION:-$REGION}}"
if [ "$KNOWN_REGION" ] && [ "$KNOWN_REGION" != "$REGION" ] && [ -z "${IS_SETUP:-}" ]; then
  echo "$NAME was set up in $KNOWN_REGION, not $REGION; to move it, run setup.sh with the new region" >&2; exit 1
fi
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
# One bucket per region, shared by the machines there, so each model is stored once. The role of each
# machine only reaches the models it uses, see role_policy.
if [ "$MACHINE" = pair ]; then BUCKET="$NAME-$ACCOUNT-$REGION"; else BUCKET="green-fruit-h3-$ACCOUNT-$REGION"; fi
BUCKET="${H3_BUCKET:-$BUCKET}"
FILES="serve.sh fetch.sh fast.yaml fast-h200.yaml dispatch.py"
SCRIPTS=; [ "$MACHINE" = pair ] || SCRIPTS="boot/$NAME/"   # where in the bucket boot.sh finds them
aws_r() { aws --region "$REGION" "$@"; }
tags() { echo "ResourceType=$1,Tags=[{Key=Name,Value=$NAME},{Key=Project,Value=$NAME}]"; }
by_tag() { echo "Name=tag:Project,Values=$NAME"; }
vpc_id() { aws_r ec2 describe-vpcs --filters "$(by_tag)" --query 'Vpcs[0].VpcId' --output text; }
subnet_id() { aws_r ec2 describe-subnets --filters "Name=tag:Name,Values=$NAME-$1" --query 'Subnets[0].SubnetId' --output text; }
route_table_id() { aws_r ec2 describe-route-tables --filters "Name=tag:Name,Values=$NAME-$1" --query 'RouteTables[0].RouteTableId' --output text; }
sg_id() { aws_r ec2 describe-security-groups --filters "$(by_tag)" --query 'SecurityGroups[0].GroupId' --output text; }
nat_ids() { aws_r ec2 describe-nat-gateways --filter "$(by_tag)" Name=state,Values=pending,available --query 'NatGateways[].NatGatewayId' --output text; }
ami_id() { aws_r ec2 describe-images --owners amazon --filters 'Name=name,Values=Deep Learning Base OSS Nvidia Driver GPU AMI (Ubuntu 24.04)*' Name=state,Values=available --query 'sort_by(Images,&CreationDate)[-1].ImageId' --output text; }
instance_id() { aws_r ec2 describe-instances --filters "$(by_tag)" Name=instance-state-name,Values=pending,running --query 'Reservations[0].Instances[0].InstanceId' --output text; }
# refuse to continue if anyone added an inbound rule
assert_closed() { local n; n="$(aws_r ec2 describe-security-groups --group-ids "$1" --query 'length(SecurityGroups[0].IpPermissions)' --output text)"; [ "$n" = 0 ] || { echo "security group $1 has $n inbound rule(s); remove them first" >&2; exit 1; }; }
# the weights are not licensed for the United States, the European Union, the United Kingdom and Korea
assert_licensed() {
  case "$REGION" in us-*|eu-central-1|eu-north-*|eu-south-*|eu-west-*|eusc-*|ap-northeast-2)
    echo "the H3 license does not cover $REGION" >&2; exit 1 ;;
  esac
}
# "full2:3 fast:2", "full4:2 lora" and so on; what each means is in serve.sh
assert_mode() {
  local one cards=0
  for one in $1; do
    [ "$one" != lora ] || continue
    [[ $one =~ ^(full4|full4tp|full2|fast):([0-9])$ ]] || { echo "not understood: $one; write for example full4:2, full2:4 or 'full2:3 fast:2'" >&2; exit 1; }
    case "${BASH_REMATCH[1]}" in fast) cards=$((cards + BASH_REMATCH[2]));; full2) cards=$((cards + 2 * BASH_REMATCH[2]));; *) cards=$((cards + 4 * BASH_REMATCH[2]));; esac
  done
  [ $cards -ge 1 ] && [ $cards -le 8 ] || { echo "'$1' needs $cards cards; there are 8" >&2; exit 1; }
  [[ " $1 " != *" lora "* || $1 =~ full[24a-z]*:[1-9] ]] || { echo "lora is for full H3 only" >&2; exit 1; }
}
# What the machine may do in the bucket: read its own scripts, read and first store the models it uses.
role_policy() {
  # shellcheck disable=SC2086
  python3 - "$BUCKET" "$SCRIPTS" "$FILES" "$MODELS $OPTIONAL_MODELS" "$CACHES" <<'P'
import json, sys
bucket, scripts, files, models, caches = sys.argv[1:]
arn = f"arn:aws:s3:::{bucket}"
kept = [f"models/{m}{end}" for m in models.split() for end in ("/*", ".complete")] + ["image-*.tar.zst"] + caches.split()
print(json.dumps({"Version": "2012-10-17", "Statement": [
    {"Effect": "Allow", "Action": "s3:GetBucketLocation", "Resource": arn},
    {"Effect": "Allow", "Action": "s3:ListBucket", "Resource": arn, "Condition": {"StringLike": {"s3:prefix": kept}}},
    {"Effect": "Allow", "Action": "s3:GetObject", "Resource": [f"{arn}/{scripts}{f}" for f in files.split()]},
    {"Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:AbortMultipartUpload"], "Resource": [f"{arn}/{k}" for k in kept]},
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
