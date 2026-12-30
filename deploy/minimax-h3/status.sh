#!/bin/bash
# Machine, start-up milestones, server health, and what is still being billed.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
[ "$MACHINE" = pair ] || echo "$NAME in $REGION"
NAT="$(nat_ids)"; [ -z "$NAT" ] || echo "NAT gateway $NAT exists and is billed by the hour"
ID="$(instance_id)"; [ "$ID" != None ] || { echo "no machine running"; exit 0; }
aws_r ec2 describe-instances --instance-ids "$ID" --query 'Reservations[0].Instances[0].[InstanceId,State.Name,LaunchTime]' --output text
case "$MACHINE" in pair) PORTS="8001 8002";; image) PORTS=8001;; video) PORTS="8002 \$(cut -d\" \" -f2 /opt/h3/servers)";; esac
CHECK="grep -E \"^(DISK|RUNTIME|MODEL|HEALTHY|PARTLY|FAILED)\" /var/log/h3.log; docker ps -a --format \"{{.Names}} {{.Status}}\"; for p in $PORTS; do echo \"port \$p \$(curl -s -o /dev/null -w \"%{http_code}\" http://127.0.0.1:\$p/health)\"; done"
if [ "$MACHINE" = video ]; then CHECK="$CHECK; curl -s http://127.0.0.1:8002/health; echo; ! systemctl is-active -q h3-mode || echo \"still switching\"; tail -n 3 /var/log/h3-mode.log 2>/dev/null"; fi
remote "$CHECK; shutdown --show 2>&1"
