#!/bin/bash
# Keep the local port connected to the machine through SSM. Opens nothing inbound.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
command -v session-manager-plugin >/dev/null || { echo "install the AWS session-manager-plugin first" >&2; exit 1; }
ID="$(instance_id)"; [ "$ID" != None ] || { echo "no machine running" >&2; exit 1; }
if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then echo "port $PORT is already in use; set MUSIC_PORT to another one" >&2; exit 1; fi
echo "music http://127.0.0.1:$PORT"
trap 'kill 0' INT TERM
while [ "$(instance_id)" = "$ID" ]; do
  aws_r ssm start-session --target "$ID" --document-name AWS-StartPortForwardingSession --parameters "{\"portNumber\":[\"8003\"],\"localPortNumber\":[\"$PORT\"]}" </dev/null &
  wait $! || true # in the background, so that whatever ends this script also ends the connection
  sleep 3
done
echo "$ID is gone; run down.sh to remove the NAT gateway"
