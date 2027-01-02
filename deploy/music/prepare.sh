#!/bin/bash
# Runs on this computer, once: pack the Python environment for the machine, download the model with your own
# Hugging Face login, and put both into the bucket. The machine downloads nothing from elsewhere and never
# sees the login. Needs uv, hf, git and zstd, and about 30 GB in MUSIC_WORK.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
WORK="${MUSIC_WORK:-/var/tmp/$NAME}"; HF="${MUSIC_HF:-hf}"
for one in uv git zstd "$HF"; do command -v "$one" >/dev/null || { echo "install $one first" >&2; exit 1; }; done
aws_r s3api head-bucket --bucket "$BUCKET" >/dev/null || { echo "run setup.sh first" >&2; exit 1; }
mkdir -p "$WORK"
if ! has "$ENV_KEY"; then
  echo "packing the environment"
  rm -rf "$WORK/env" "$WORK/source"
  git init -q "$WORK/source"
  git -C "$WORK/source" fetch -q --depth 1 "$SOURCE" "$SOURCE_COMMIT"
  git -C "$WORK/source" checkout -q FETCH_HEAD
  # A Python for the machine, and one of the same version that runs here to fill it, whatever this computer is
  UV_PYTHON_INSTALL_DIR="$WORK/python" uv python install -q --no-bin "cpython-$PYTHON-linux-x86_64-gnu" "$PYTHON"
  LOCAL="$(UV_PYTHON_INSTALL_DIR="$WORK/python" uv python find --managed-python "$PYTHON")"
  cp -a "$WORK/python/cpython-$PYTHON-linux-x86_64-gnu" "$WORK/env"
  PACKAGES="$WORK/env/lib/python${PYTHON%.*}/site-packages"
  uv pip install -q --python "$LOCAL" --target "$PACKAGES" --python-platform x86_64-manylinux_2_28 --python-version "${PYTHON%.*}" --only-binary :all: --index-strategy unsafe-best-match -r "$HERE/requirements.txt"
  cp -R "$WORK/source/stable_audio_3" "$PACKAGES/"
  # the server may not write next to these files, so compile them now; some files of other projects never compile
  "$LOCAL" -m compileall -q -j 0 --invalidation-mode unchecked-hash "$WORK/env/lib" >/dev/null || true
  tar -C "$WORK/env" -cf - . | zstd -q -T0 -3 -f -o "$WORK/env.tar.zst"
  aws_r s3 cp --only-show-errors "$WORK/env.tar.zst" "s3://$BUCKET/$ENV_KEY"
fi
if ! has "models/$MODEL.complete"; then
  echo "downloading stable-audio-3-$MODEL"
  # svd_bases.pt is only for training
  if ! "$HF" download "stabilityai/stable-audio-3-$MODEL" --revision "$MODEL_REVISION" --exclude svd_bases.pt --exclude '*.png' --local-dir "$WORK/models/$MODEL" >/dev/null; then
    echo "accept the license on https://huggingface.co/stabilityai/stable-audio-3-$MODEL and log in with: hf auth login" >&2; exit 1
  fi
  aws_r s3 sync --only-show-errors --exclude '.cache/*' "$WORK/models/$MODEL" "s3://$BUCKET/models/$MODEL/"
  echo "$MODEL_REVISION" | aws_r s3 cp --only-show-errors - "s3://$BUCKET/models/$MODEL.complete"
fi
echo "environment and $MODEL are in the bucket; next: up.sh. $WORK can be deleted"
