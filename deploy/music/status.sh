#!/bin/bash
# Machine, start-up milestones, server health, and what is still being billed.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
NAT="$(nat_ids)"; [ -z "$NAT" ] || echo "NAT gateway $NAT exists and is billed by the hour"
EIP="$(addresses)"; [ -z "$EIP" ] || echo "address $EIP exists and is billed by the hour"
ID="$(instance_id)"; [ "$ID" != None ] || { echo "no machine running"; exit 0; }
aws_r ec2 describe-instances --instance-ids "$ID" --query 'Reservations[0].Instances[0].[InstanceId,InstanceType,State.Name,LaunchTime]' --output text
remote 'grep -E "^(DISK|ENVIRONMENT|MODEL|HEALTHY|FAILED)" /var/log/music.log; curl -s http://127.0.0.1:8003/health; echo; ss -ltnH "sport = :8003"; tail -n 3 /var/log/music-server.log; nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv,noheader; shutdown --show 2>&1'
