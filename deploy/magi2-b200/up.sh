#!/bin/bash
# Start the B200 (Spot). Costs money from the moment it starts. `up.sh --dry-run` only checks permission and parameters.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
ID="$(instance_id)"; [ "$ID" = None ] || { echo "already running: $ID"; exit 0; }
SG="$(sg_id)"; [ "$SG" != None ] || { echo "run setup.sh first" >&2; exit 1; }; assert_closed "$SG"
aws_r s3 ls "s3://$BUCKET/MAGI-2.complete" >/dev/null || { echo "model missing; run setup.sh first" >&2; exit 1; }
SUBNET="$(subnet_for "$INSTANCE_TYPE")"
echo "Spot now: $(aws_r ec2 describe-spot-price-history --instance-types "$INSTANCE_TYPE" --product-descriptions Linux/UNIX --start-time "$(date -u +%FT%TZ)" --query 'SpotPriceHistory[].[AvailabilityZone,SpotPrice]' --output text) USD/h, ceiling $MAX_PRICE, terminates itself after $HOURS h"
sed -e "s|@BUCKET@|$BUCKET|g" -e "s|@REGION@|$REGION|g" -e "s|@IMAGE@|$IMAGE|g" -e "s|@MINUTES@|$((HOURS*60-5))|g" "$HERE/boot-b200.sh" > "$STATE/boot-b200.sh"
launch() { aws_r ec2 run-instances "$@" --image-id "$(ami_id)" --instance-type "$INSTANCE_TYPE" --subnet-id "$SUBNET" --security-group-ids "$SG" --associate-public-ip-address --iam-instance-profile "Name=$NAME-ec2" --metadata-options HttpTokens=required,HttpPutResponseHopLimit=1 --instance-initiated-shutdown-behavior terminate --instance-market-options "MarketType=spot,SpotOptions={SpotInstanceType=one-time,InstanceInterruptionBehavior=terminate,MaxPrice=$MAX_PRICE}" --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=200,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}' --user-data "file://$STATE/boot-b200.sh" --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$NAME-b200}]" --query 'Instances[0].InstanceId' --output text; }
if [ "${1:-}" = --dry-run ]; then
  OUT="$(launch --dry-run 2>&1 || true)"; case "$OUT" in *DryRunOperation*) echo "dry run ok, nothing started"; exit 0;; *) echo "$OUT" >&2; exit 1;; esac
fi
ID="$(launch)"
echo "started $ID; next: tunnel.sh"
