#!/bin/bash
# Keep the local ports connected to the machine through SSM. Opens nothing inbound.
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
PORTS=()
[ "$MACHINE" = video ] || PORTS+=("images 8001 $IMAGE_PORT")
[ "$MACHINE" = image ] || PORTS+=("video 8002 $VIDEO_PORT")
for one in "${PORTS[@]}"; do
  read -r what _ port <<<"$one"
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then echo "port $port is already in use, perhaps by the tunnel of another machine" >&2; exit 1; fi
  echo "$what http://127.0.0.1:$port"
done
trap 'kill 0' INT TERM
for one in "${PORTS[@]}"; do read -r _ there here <<<"$one"; forward "$there" "$here" & done; wait
echo "$ID is gone; run down.sh to remove the NAT gateway"
