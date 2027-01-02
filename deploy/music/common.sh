# shellcheck shell=bash
# Shared settings for the scripts that source this file. Override any of these in the environment.
# shellcheck disable=SC2034
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export AWS_PAGER=""
NAME="${MUSIC_NAME:-green-fruit-music}"
REGION="${MUSIC_REGION:-us-west-2}"
TYPES="${MUSIC_TYPES:-g7.2xlarge g5.2xlarge}"       # tried in this order, each in its cheapest zone first
MAX_PRICE="${MUSIC_MAX_PRICE:-2}"                   # USD per hour, Spot ceiling
HOURS="${MUSIC_HOURS:-2}"                           # the machine terminates itself after this
PORT="${MUSIC_PORT:-18003}"                         # on this computer
MODEL="${MUSIC_MODEL:-medium}"
case "$MODEL" in
medium) MODEL_REVISION=d4d3579395a8ac0df4ab13b5b1d7138ce7290f81 ;;
medium-base) MODEL_REVISION=c397d9a6912dc8b1f71a80e7b9673f4d307e7f8c ;;
*) echo "MUSIC_MODEL is medium or medium-base, not $MODEL" >&2; exit 1 ;;
esac
[[ $HOURS =~ ^[1-9]$ ]] || { echo "MUSIC_HOURS is a whole number from 1 to 9" >&2; exit 1; }
SOURCE=https://github.com/Stability-AI/stable-audio-3
SOURCE_COMMIT=4007b6f2987bcb760626c2b4ae3e3541753984e9
PYTHON=3.12.16
# What the packed environment is made of; anything else here, and prepare.sh packs a new one.
ENV_KEY="env/$( { cat "$HERE/requirements.txt"; echo "$SOURCE_COMMIT $PYTHON"; } | python3 -c 'import hashlib,sys; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest()[:16])').tar.zst"
STATE="${MUSIC_STATE:-$HOME/.config/$NAME}"; mkdir -p "$STATE"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
BUCKET="${MUSIC_BUCKET:-$NAME-$ACCOUNT-$REGION}"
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
