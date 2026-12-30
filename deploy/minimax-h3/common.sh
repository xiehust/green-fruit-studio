# shellcheck shell=bash
# Shared settings for the scripts that source this file. Override any of these in the environment.
# shellcheck disable=SC2034
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export AWS_PAGER=""
REGION="${H3_REGION:-ca-central-1}"
INSTANCE_TYPE="${H3_INSTANCE_TYPE:-g7e.12xlarge}"   # two 96 GB cards
MAX_PRICE="${H3_MAX_PRICE:-8}"                      # USD per hour, Spot ceiling
HOURS="${H3_HOURS:-3}"                              # the machine terminates itself after this
IMAGE="${H3_IMAGE:-vllm/vllm-omni@sha256:91e0d4f0251ff7b417f34f091aeab47682def7e9448304cb668dacfdc6864a6e}"
VIDEO_PORT="${H3_VIDEO_PORT:-18002}"
IMAGE_PORT="${H3_IMAGE_PORT:-18001}"
NAME="${H3_NAME:-green-fruit-h3}"
STATE="${H3_STATE:-$HOME/.config/$NAME}"; mkdir -p "$STATE"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
BUCKET="${H3_BUCKET:-$NAME-$ACCOUNT-$REGION}"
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
