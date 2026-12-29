#!/bin/bash
# Instance state, boot milestones and server health.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
ID="$(instance_id)"; [ "$ID" != None ] || { echo "no B200 running"; exit 0; }
aws_r ec2 describe-instances --instance-ids "$ID" --query 'Reservations[0].Instances[0].[InstanceId,State.Name,LaunchTime]' --output text
C="$(aws_r ssm send-command --instance-ids "$ID" --document-name AWS-RunShellScript --parameters 'commands=["grep -E \"^(COPIED|PULLED|PIPELINE|HEALTHY|FAILED)\" /var/log/magi2.log; curl -s -o /dev/null -w \"health %{http_code}\\n\" http://127.0.0.1:8000/health; shutdown --show 2>&1"]' --query Command.CommandId --output text)"
sleep 4; aws_r ssm get-command-invocation --command-id "$C" --instance-id "$ID" --query StandardOutputContent --output text
