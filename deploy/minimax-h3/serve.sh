#!/bin/bash
# Runs on the machine.
# draft: H3-Image on card 0 and FastH3 Omni on card 1. final: full H3 on both cards.
# image: H3-Image alone on card 0. All of these use the same ports: images 8001, video 8002.
# pool: several video servers on 8011 and up, with dispatch.py in front of them on 8002.
#   full2:N    N servers of full H3, 2 cards each, same settings as final
#   full4:N    N servers of full H3, 4 cards each, attention sequence split 4 ways
#   full4tp:N  N servers of full H3, 4 cards each, weights split 2 ways and sequence 2 ways
#   fast:N     N servers of FastH3 Omni, 1 card each
# "lora" after final or pool starts full H3 ready for the lora field of a request. Nothing is loaded
# until a request names a file under /m, which is $D/m here. See the README.
D=/opt/dlami/nvme
extra=() lora=()
run() {
  name=$1 cards=$2; shift 2
  docker run -d --name "$name" --gpus "\"device=$cards\"" --network host --shm-size=32g --ulimit memlock=-1:-1 \
    -e VLLM_WORKER_MULTIPROC_METHOD=spawn -e VLLM_OMNI_VIDEO_SYNC_TIMEOUT=7200 \
    -e VLLM_OMNI_ASYNC_OUTPUT_TIMEOUT=7200 -e VLLM_OMNI_DLO_DP_WAVE_TIMEOUT=7200 "${extra[@]}" \
    -v $D/m:/m:ro -v $D/hfcache:/root/.cache/huggingface -v /opt/h3:/cfg:ro --entrypoint vllm h3:run serve "$@"
}
image() { run h3-image 0 /m/H3-Image --omni --num-gpus 1 --diffusion-offload-config '{"mode":"layer","components":["text_encoder"]}' --host 127.0.0.1 --port 8001; }
# full <name> <cards> <port> <number of cards> <tensor parallel> <Ulysses>
full() {
  run "$1" "$2" /m/H3/Ref2VA --omni --trust-remote-code --num-gpus "$4" --tensor-parallel-size "$5" --usp "$6" --ring 1 \
    --text-encoder-tp-size "$4" --vae-patch-parallel-size "$4" --vae-parallel-mode tile --vae-use-tiling \
    --diffusion-attention-backend CUDNN_ATTN "${lora[@]}" --host 127.0.0.1 --port "$3"
}

# pool full4:1 full2:1 fast:2
pool() {
  local full4=0 full4tp=0 full2=0 fast=0 one total cards card=0 number=0
  for one in "$@"; do
    if [ "$one" = lora ]; then lora=(--lora-backend peft); continue; fi
    [[ $one =~ ^(full4|full4tp|full2|fast):([0-9])$ ]] || { echo "not understood: $one" >&2; return 1; }
    printf -v "${BASH_REMATCH[1]}" %s "${BASH_REMATCH[2]}"
  done
  total=$((4 * (full4 + full4tp) + 2 * full2 + fast)); cards=$(nvidia-smi -L | wc -l)
  [ $total -ge 1 ] && [ $total -le "$cards" ] || { echo "needs $total cards, this machine has $cards" >&2; return 1; }
  [ ${#lora[@]} = 0 ] || [ $((full4 + full4tp + full2)) -gt 0 ] || { echo "lora is for full H3 only" >&2; return 1; }
  # fetched while the old servers still run, and only when it is not here yet
  if [ $fast -gt 0 ]; then
    # shellcheck source-path=SCRIPTDIR source=fetch.sh
    . /opt/h3/fetch.sh
    fetch FastH3-Omni-BF16 || return 1
  fi
  # nobody hands out work while the servers change
  systemctl stop h3-dispatch 2>/dev/null; systemctl reset-failed h3-dispatch 2>/dev/null
  docker ps -aq --filter name=^h3- | xargs -r docker rm -f >/dev/null
  servers=(); : > /opt/h3/servers
  # Every server needs its own web port and its own port for its cards to meet on. They share the
  # network of the machine. Both are below 32768, where the system never picks ports by itself.
  start() {
    local kind=$1 weights=$2 count=$3 tp=$4 usp=$5 list port=$((8011 + number)) name
    list=$(seq -s, $card $((card + count - 1))) name=h3-$kind-$port
    extra=(-e MASTER_PORT=$((29100 + 100 * number)))
    if [ "$weights" = fast ]; then
      run "$name" "$list" /m/FastH3-Omni-BF16 --omni --config /cfg/fast-h200.yaml --host 127.0.0.1 --port $port
    else
      full "$name" "$list" $port "$count" "$tp" "$usp"
    fi || return 1
    echo "$name $port" >> /opt/h3/servers; servers+=("$weights:$port")
    card=$((card + count)) number=$((number + 1))
    # a little apart, so that two of them do not look for free ports at the same moment
    sleep 3
  }
  # the largest first, so that four cards are always 0-3 or 4-7, on one side of the machine
  for ((i = 0; i < full4; i++)); do start full4 full 4 1 4 || return 1; done
  for ((i = 0; i < full4tp; i++)); do start full4tp full 4 2 2 || return 1; done
  for ((i = 0; i < full2; i++)); do start full2 full 2 2 1 || return 1; done
  for ((i = 0; i < fast; i++)); do start fast fast 1 || return 1; done
  systemd-run --collect --unit=h3-dispatch -p Restart=always -p RestartSec=1 -p DynamicUser=yes \
    /usr/bin/python3 -I /opt/h3/dispatch.py --port 8002 "${servers[@]}"
}

case ${1:-} in draft|final|image|pool|stop) ;; *) echo "usage: serve.sh draft|final [lora]|image|stop, or serve.sh pool full4:2 [lora]" >&2; exit 1;; esac
if [ "$1" = pool ]; then shift; pool "$@"; exit; fi
docker rm -f h3-image h3-video >/dev/null 2>&1
case $1 in
draft)
  image
  run h3-video 1 /m/FastH3-Omni --omni --config /cfg/fast.yaml --host 127.0.0.1 --port 8002 ;;
final)
  [ "${2:-}" != lora ] || lora=(--lora-backend peft)
  full h3-video 0,1 8002 2 2 1 ;;
image) image ;;
esac
