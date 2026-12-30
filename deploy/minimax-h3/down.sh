#!/bin/bash
# Terminate one machine (H3_MACHINE), then delete the NAT gateway and its address. Run this even if the machine
# ended by itself. The models stay in the bucket.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
echo "stopping $NAME in $REGION"
ID="$(instance_id)"
if [ "$ID" != None ]; then aws_r ec2 terminate-instances --instance-ids "$ID" --query 'TerminatingInstances[0].[InstanceId,CurrentState.Name]' --output text; fi
for NAT in $(nat_ids); do
  aws_r ec2 delete-nat-gateway --nat-gateway-id "$NAT" >/dev/null
  aws_r ec2 wait nat-gateway-deleted --nat-gateway-ids "$NAT"
done
TABLE="$(route_table_id machine)"
[ "$TABLE" = None ] || aws_r ec2 delete-route --route-table-id "$TABLE" --destination-cidr-block 0.0.0.0/0 2>/dev/null || true
for EIP in $(aws_r ec2 describe-addresses --filters "$(by_tag)" --query 'Addresses[].AllocationId' --output text); do aws_r ec2 release-address --allocation-id "$EIP"; done
echo "machine, NAT gateway and address are gone"
