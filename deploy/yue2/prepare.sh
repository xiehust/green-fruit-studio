#!/bin/bash
# Runs on this computer, once: pack the Python environment for the machine, download the models, and put both
# into the bucket. The machine downloads nothing from elsewhere. Needs uv, git and zstd, and about 35 GB in YUE_WORK.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
WORK="${YUE_WORK:-/var/tmp/$NAME}"
for one in uv git zstd; do command -v "$one" >/dev/null || { echo "install $one first" >&2; exit 1; }; done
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
  cp -R "$WORK/source/src/yue2" "$PACKAGES/"
  # the server may not write next to these files, so compile them now; some files of other projects never compile
  "$LOCAL" -m compileall -q -j 0 --invalidation-mode unchecked-hash "$WORK/env/lib" >/dev/null || true
  tar -C "$WORK/env" -cf - . | zstd -q -T0 -3 -f -o "$WORK/env.tar.zst"
  aws_r s3 cp --only-show-errors "$WORK/env.tar.zst" "s3://$BUCKET/$ENV_KEY"
fi
if ! has "$MODEL_KEY.complete"; then
  for one in $MODELS; do
    echo "downloading ${one%=*}"
    # the code in these repositories is left out: the machine runs the copy packed above
    uvx -q --from huggingface-hub==0.36.2 hf download "m-a-p/${one%=*}" --revision "${one#*=}" --include '*.json' '*.tiktoken' '*.safetensors' '*LICENSE*' '*NOTICES*' --exclude 'examples/*' 'assets/*' --local-dir "$WORK/models/${one%=*}" >/dev/null
    aws_r s3 sync --only-show-errors --exclude '.cache/*' "$WORK/models/${one%=*}" "s3://$BUCKET/$MODEL_KEY/${one%=*}/"
    has "$MODEL_KEY/${one%=*}/model.safetensors" || { echo "${one%=*} did not arrive whole; run this again" >&2; exit 1; }
  done
  echo "$MODELS" | aws_r s3 cp --only-show-errors - "s3://$BUCKET/$MODEL_KEY.complete"
fi
echo "environment and models are in the bucket; next: up.sh. $WORK can be deleted"
