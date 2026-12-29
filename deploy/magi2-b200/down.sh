#!/bin/bash
# Terminate the B200. The model stays in the bucket.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
ID="$(instance_id)"; [ "$ID" != None ] || { echo "no B200 running"; exit 0; }
aws_r ec2 terminate-instances --instance-ids "$ID" --query 'TerminatingInstances[0].[InstanceId,CurrentState.Name]' --output text
