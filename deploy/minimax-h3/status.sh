#!/bin/bash
# Machine, start-up milestones, server health, and what is still being billed.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
NAT="$(nat_ids)"; [ -z "$NAT" ] || echo "NAT gateway $NAT exists and is billed by the hour"
ID="$(instance_id)"; [ "$ID" != None ] || { echo "no machine running"; exit 0; }
aws_r ec2 describe-instances --instance-ids "$ID" --query 'Reservations[0].Instances[0].[InstanceId,State.Name,LaunchTime]' --output text
# shellcheck disable=SC2016
remote 'grep -E "^(RUNTIME|MODEL|HEALTHY|FAILED)" /var/log/h3.log; docker ps -a --format "{{.Names}} {{.Status}}"; for p in 8001 8002; do echo "port $p $(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:$p/health)"; done; shutdown --show 2>&1'
