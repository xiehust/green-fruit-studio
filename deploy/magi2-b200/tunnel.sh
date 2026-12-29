#!/bin/bash
# Keep 127.0.0.1:$LOCAL_PORT here connected to 127.0.0.1:8000 on the B200 through SSM. Opens nothing inbound.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
command -v session-manager-plugin >/dev/null || { echo "install the AWS session-manager-plugin first" >&2; exit 1; }
ID="$(instance_id)"; [ "$ID" != None ] || { echo "no B200 running" >&2; exit 1; }
while [ "$(instance_id)" = "$ID" ]; do
  aws_r ssm start-session --target "$ID" --document-name AWS-StartPortForwardingSession --parameters "{\"portNumber\":[\"8000\"],\"localPortNumber\":[\"$LOCAL_PORT\"]}" </dev/null || true
  sleep 3
done; echo "$ID is gone"
