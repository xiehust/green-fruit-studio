#!/bin/bash
# Runs on the machine. draft: H3-Image on card 0 and FastH3 Omni on card 1. final: full H3 on both cards.
# Both keep the same ports: images 8001, video 8002.
D=/opt/dlami/nvme
run() {
  name=$1 cards=$2; shift 2
  docker run -d --name "$name" --gpus "\"device=$cards\"" --network host --shm-size=32g --ulimit memlock=-1:-1 \
    -e VLLM_WORKER_MULTIPROC_METHOD=spawn -e VLLM_OMNI_VIDEO_SYNC_TIMEOUT=7200 \
    -e VLLM_OMNI_ASYNC_OUTPUT_TIMEOUT=7200 -e VLLM_OMNI_DLO_DP_WAVE_TIMEOUT=7200 \
    -v $D/m:/m:ro -v $D/hfcache:/root/.cache/huggingface -v /opt/h3:/cfg:ro --entrypoint vllm h3:run serve "$@"
}
case ${1:-} in draft|final|stop) ;; *) echo "usage: serve.sh draft|final|stop" >&2; exit 1;; esac
docker rm -f h3-image h3-video >/dev/null 2>&1
case $1 in
draft)
  run h3-image 0 /m/H3-Image --omni --num-gpus 1 --diffusion-offload-config '{"mode":"layer","components":["text_encoder"]}' --host 127.0.0.1 --port 8001
  run h3-video 1 /m/FastH3-Omni --omni --config /cfg/fast.yaml --host 127.0.0.1 --port 8002 ;;
final)
  run h3-video 0,1 /m/H3/Ref2VA --omni --trust-remote-code --num-gpus 2 --tensor-parallel-size 2 --usp 1 --ring 1 \
    --text-encoder-tp-size 2 --vae-patch-parallel-size 2 --vae-parallel-mode tile --vae-use-tiling \
    --diffusion-attention-backend CUDNN_ATTN --host 127.0.0.1 --port 8002 ;;
esac
