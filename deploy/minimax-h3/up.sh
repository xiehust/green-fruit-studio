#!/bin/bash
# Start the machine (Spot) and its NAT gateway. Both cost money until down.sh removes them.
# `up.sh --dry-run` only checks permission and parameters. H3_MODE picks what the video machine starts with.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
assert_licensed; [ "$MACHINE" != video ] || assert_mode "$MODE"
ID="$(instance_id)"; [ "$ID" = None ] || { echo "already running: $ID"; exit 0; }
SG="$(sg_id)"; [ "$SG" != None ] || { echo "run setup.sh first" >&2; exit 1; }; assert_closed "$SG"
SUBNET="$(subnet_id machine)"
echo "Spot now: $(aws_r ec2 describe-spot-price-history --instance-types "$INSTANCE_TYPE" --product-descriptions Linux/UNIX --start-time "$(date -u +%FT%TZ)" --query 'SpotPriceHistory[].[AvailabilityZone,SpotPrice]' --output text) USD/h, ceiling $MAX_PRICE, terminates itself after $HOURS h"
sed -e "s|@BUCKET@|$BUCKET|g" -e "s|@REGION@|$REGION|g" -e "s|@IMAGE@|$IMAGE|g" -e "s|@MINUTES@|$((HOURS*60-5))|g" \
  -e "s|@MACHINE@|$MACHINE|g" -e "s|@MODE@|$MODE|g" -e "s|@MODELS@|$MODELS|g" -e "s|@FILES@|$FILES|g" -e "s|@SCRIPTS@|$SCRIPTS|g" "$HERE/boot.sh" > "$STATE/boot.sh"
launch() { aws_r ec2 run-instances "$@" --image-id "$(ami_id)" --instance-type "$INSTANCE_TYPE" --subnet-id "$SUBNET" --security-group-ids "$SG" --no-associate-public-ip-address --iam-instance-profile "Name=$NAME" --metadata-options HttpTokens=required,HttpPutResponseHopLimit=1 --instance-initiated-shutdown-behavior terminate --instance-market-options "MarketType=spot,SpotOptions={SpotInstanceType=one-time,InstanceInterruptionBehavior=terminate,MaxPrice=$MAX_PRICE}" --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=150,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}' --user-data "file://$STATE/boot.sh" --tag-specifications "$(tags instance)" --query 'Instances[0].InstanceId' --output text; }
if [ "${1:-}" = --dry-run ]; then
  OUT="$(launch --dry-run 2>&1 || true)"; case "$OUT" in *DryRunOperation*) echo "dry run ok, nothing started"; exit 0;; *) echo "$OUT" >&2; exit 1;; esac
fi
for f in $FILES; do aws_r s3 cp --only-show-errors "$HERE/$f" "s3://$BUCKET/$SCRIPTS$f"; done
# outbound first: the machine cannot reach SSM without it
NAT="$(nat_ids)"
if [ -z "$NAT" ]; then
  EIP="$(aws_r ec2 describe-addresses --filters "$(by_tag)" --query 'Addresses[0].AllocationId' --output text)"
  [ "$EIP" != None ] || EIP="$(aws_r ec2 allocate-address --domain vpc --tag-specifications "$(tags elastic-ip)" --query AllocationId --output text)"
  NAT="$(aws_r ec2 create-nat-gateway --subnet-id "$(subnet_id nat)" --allocation-id "$EIP" --tag-specifications "$(tags natgateway)" --query NatGateway.NatGatewayId --output text)"
fi
aws_r ec2 wait nat-gateway-available --nat-gateway-ids "$NAT"
TABLE="$(route_table_id machine)"
aws_r ec2 create-route --route-table-id "$TABLE" --destination-cidr-block 0.0.0.0/0 --nat-gateway-id "$NAT" >/dev/null 2>&1 ||
  aws_r ec2 replace-route --route-table-id "$TABLE" --destination-cidr-block 0.0.0.0/0 --nat-gateway-id "$NAT"
if ! ID="$(launch)"; then echo "not started; run down.sh to remove the NAT gateway, or try again" >&2; exit 1; fi
echo "started $ID; next: status.sh, then tunnel.sh"
