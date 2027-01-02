#!/bin/bash
# Terminate the machine, then delete the NAT gateway and its address, and look again that all are gone.
# Run this even if the machine ended by itself. The models stay in the bucket.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
echo "stopping $NAME in $REGION"
ending_ids() { aws_r ec2 describe-instances --filters "$(by_tag)" Name=instance-state-name,Values=shutting-down,stopping --query 'Reservations[].Instances[].InstanceId' --output text; }
ID="$(instance_id)"
if [ "$ID" != None ]; then aws_r ec2 terminate-instances --instance-ids "$ID" --query 'TerminatingInstances[0].[InstanceId,CurrentState.Name]' --output text; fi
for NAT in $(nat_ids); do
  aws_r ec2 delete-nat-gateway --nat-gateway-id "$NAT" >/dev/null
  aws_r ec2 wait nat-gateway-deleted --nat-gateway-ids "$NAT"
done
TABLE="$(route_table_id machine)"
[ "$TABLE" = None ] || aws_r ec2 delete-route --route-table-id "$TABLE" --destination-cidr-block 0.0.0.0/0 2>/dev/null || true
for EIP in $(addresses); do aws_r ec2 release-address --allocation-id "$EIP"; done
# also one that was already on its way out
for ID in $(ending_ids); do aws_r ec2 wait instance-terminated --instance-ids "$ID"; done
LEFT="$(instance_id) $(nat_ids) $(addresses)$(ending_ids)"
[ "$LEFT" = "None  " ] || { echo "still there, run down.sh again: $LEFT" >&2; exit 1; }
systemctl --user stop "$NAME-down.timer" 2>/dev/null || true # nothing left for it to do
echo "machine, NAT gateway and address are gone"
