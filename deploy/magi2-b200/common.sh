# shellcheck shell=bash
# The scripts that source this file use these variables.
# shellcheck disable=SC2034

# Shared settings. Override any of these in the environment.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export AWS_PAGER=""
REGION="${MAGI2_REGION:-ap-south-2}"
INSTANCE_TYPE="${MAGI2_INSTANCE_TYPE:-p6-b200.48xlarge}"
MAX_PRICE="${MAGI2_MAX_PRICE:-60}"          # USD per hour, Spot ceiling
HOURS="${MAGI2_HOURS:-4}"                   # the machine terminates itself after this
IMAGE="${MAGI2_IMAGE:-vllm/vllm-omni@sha256:8b750f4b0c2e45433eac7f3b3f8b01ab5ddbc8c11016379b8e8122f2c8e4cd6d}"
LOCAL_PORT="${MAGI2_LOCAL_PORT:-18000}"
NAME=magi2-test
STATE="${MAGI2_STATE:-$HOME/.config/magi2-b200}"; mkdir -p "$STATE"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
BUCKET="${MAGI2_BUCKET:-$NAME-$ACCOUNT-aps2}"
aws_r() { aws --region "$REGION" "$@"; }
sg_id() { aws_r ec2 describe-security-groups --filters "Name=group-name,Values=$NAME-no-ingress" --query 'SecurityGroups[0].GroupId' --output text; }
ami_id() { aws_r ec2 describe-images --owners amazon --filters 'Name=name,Values=Deep Learning Base OSS Nvidia Driver GPU AMI (Ubuntu 24.04)*' Name=state,Values=available --query 'sort_by(Images,&CreationDate)[-1].ImageId' --output text; }
# a default subnet in a zone that sells the given instance type
subnet_for() { local z; z="$(aws_r ec2 describe-instance-type-offerings --location-type availability-zone --filters "Name=instance-type,Values=$1" --query 'InstanceTypeOfferings[0].Location' --output text)"; aws_r ec2 describe-subnets --filters "Name=availability-zone,Values=$z" Name=default-for-az,Values=true --query 'Subnets[0].SubnetId' --output text; }
instance_id() { aws_r ec2 describe-instances --filters "Name=tag:Name,Values=$NAME-b200" Name=instance-state-name,Values=pending,running --query 'Reservations[0].Instances[0].InstanceId' --output text; }
# refuse to continue if anyone added an inbound rule
assert_closed() { local n; n="$(aws_r ec2 describe-security-groups --group-ids "$1" --query 'length(SecurityGroups[0].IpPermissions)' --output text)"; [ "$n" = 0 ] || { echo "security group $1 has $n inbound rule(s); remove them first" >&2; exit 1; }; }
