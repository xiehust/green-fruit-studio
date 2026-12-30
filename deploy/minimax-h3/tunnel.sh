#!/bin/bash
# Keep two local ports connected to the machine through SSM. Opens nothing inbound.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
command -v session-manager-plugin >/dev/null || { echo "install the AWS session-manager-plugin first" >&2; exit 1; }
ID="$(instance_id)"; [ "$ID" != None ] || { echo "no machine running" >&2; exit 1; }
forward() {
  while [ "$(instance_id)" = "$ID" ]; do
    aws_r ssm start-session --target "$ID" --document-name AWS-StartPortForwardingSession --parameters "{\"portNumber\":[\"$1\"],\"localPortNumber\":[\"$2\"]}" </dev/null || true
    sleep 3
  done
}
trap 'kill 0' INT TERM
echo "images http://127.0.0.1:$IMAGE_PORT  video http://127.0.0.1:$VIDEO_PORT"
forward 8001 "$IMAGE_PORT" & forward 8002 "$VIDEO_PORT" & wait
echo "$ID is gone; run down.sh to remove the NAT gateway"
