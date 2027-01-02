#!/bin/bash
# Start the machine (Spot) and its NAT gateway. Both cost money until down.sh removes them.
# `up.sh --dry-run` shows the prices and checks permission and parameters.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
ID="$(instance_id)"; [ "$ID" = None ] || { echo "already running: $ID"; exit 0; }
SG="$(sg_id)"; [ "$SG" != None ] || { echo "run setup.sh first" >&2; exit 1; }; assert_closed "$SG"
for one in "$ENV_KEY" "$MODEL_KEY.complete"; do has "$one" || { echo "run prepare.sh first: $one is not in the bucket" >&2; exit 1; }; done
# Packed before this was there: it still sings, but does not listen
if has "$LISTEN_KEY"; then LISTEN="$LISTEN_KEY"; else LISTEN=""; echo "what listening needs is not in the bucket: songs come without the times of their lyrics; prepare.sh adds it"; fi
SUBNETS="$(machine_subnets)"; AMI="$(ami_id)"
# "<price> <type> <zone> <subnet>", the types in the order given, each with the cheapest zone first
OFFERS="$(for type in $TYPES; do
  aws_r ec2 describe-spot-price-history --instance-types "$type" --product-descriptions Linux/UNIX --start-time "$(date -u +%FT%TZ)" --query 'SpotPriceHistory[].[AvailabilityZone,SpotPrice]' --output text |
    while read -r zone price; do awk -v z="$zone" -v p="$price" -v t="$type" '$1 == z {print p, t, z, $2}' <<<"$SUBNETS"; done | sort -n
done)"
[ "$OFFERS" ] || { echo "no zone here sells $TYPES" >&2; exit 1; }
echo "Spot now, USD/h; ceiling $MAX_PRICE; terminates itself after $MINUTES minutes, before $BUDGET USD are spent"; cut -d' ' -f1-3 <<<"$OFFERS"
sed -e "s|@BUCKET@|$BUCKET|g" -e "s|@REGION@|$REGION|g" -e "s|@MINUTES@|$MINUTES|g" -e "s|@MODELS@|$MODEL_KEY|g" -e "s|@ENV@|$ENV_KEY|g" -e "s|@LISTEN@|$LISTEN|g" "$HERE/boot.sh" > "$STATE/boot.sh"
launch() { # <type> <subnet> [--dry-run]
  local type=$1 subnet=$2; shift 2
  aws_r ec2 run-instances "$@" --image-id "$AMI" --instance-type "$type" --subnet-id "$subnet" --security-group-ids "$SG" --no-associate-public-ip-address --iam-instance-profile "Name=$NAME" --metadata-options HttpTokens=required,HttpPutResponseHopLimit=1 --instance-initiated-shutdown-behavior terminate --instance-market-options "MarketType=spot,SpotOptions={SpotInstanceType=one-time,InstanceInterruptionBehavior=terminate,MaxPrice=$MAX_PRICE}" --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=80,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}' --user-data "file://$STATE/boot.sh" --tag-specifications "$(tags instance)" "$(tags volume)" --query 'Instances[0].InstanceId' --output text
}
if [ "${1:-}" = --dry-run ]; then
  read -r _ type _ subnet <<<"$OFFERS"
  OUT="$(launch "$type" "$subnet" --dry-run 2>&1 || true)"; case "$OUT" in *DryRunOperation*) echo "dry run ok, nothing started"; exit 0;; *) echo "$OUT" >&2; exit 1;; esac
fi
for one in server.py score.py ears.py listen.py; do aws_r s3 cp --only-show-errors "$HERE/$one" "s3://$BUCKET/boot/$one"; done
# The machine ends itself, but the NAT gateway does not: let this computer clean up in any case
if watch_ends 2>/dev/null; then echo "down.sh runs by itself in $((MINUTES + 15)) minutes, if this computer is on"; else echo "no systemd here: run down.sh yourself, even if the machine ends by itself"; fi
# outbound first: the machine cannot reach SSM without it
NAT="$(nat_ids)"
if [ -z "$NAT" ]; then
  EIP="$(addresses)"
  [ "$EIP" ] || EIP="$(aws_r ec2 allocate-address --domain vpc --tag-specifications "$(tags elastic-ip)" --query AllocationId --output text)"
  NAT="$(aws_r ec2 create-nat-gateway --subnet-id "$(nat_subnet_id)" --allocation-id "$EIP" --tag-specifications "$(tags natgateway)" --query NatGateway.NatGatewayId --output text)"
fi
aws_r ec2 wait nat-gateway-available --nat-gateway-ids "$NAT"
TABLE="$(route_table_id machine)"
aws_r ec2 create-route --route-table-id "$TABLE" --destination-cidr-block 0.0.0.0/0 --nat-gateway-id "$NAT" >/dev/null 2>&1 ||
  aws_r ec2 replace-route --route-table-id "$TABLE" --destination-cidr-block 0.0.0.0/0 --nat-gateway-id "$NAT"
while read -r price type zone subnet; do
  if OUT="$(launch "$type" "$subnet" 2>&1)"; then echo "started $OUT, $type in $zone at $price USD/h; next: status.sh, then tunnel.sh"; exit 0; fi
  case "$OUT" in
  *InsufficientInstanceCapacity*|*SpotMaxPriceTooLow*|*Unsupported*) echo "no $type in $zone" ;;
  *) echo "$OUT" >&2; break ;;
  esac
done <<<"$OFFERS"
echo "not started; run down.sh to remove the NAT gateway, or try again" >&2; exit 1
