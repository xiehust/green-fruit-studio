#!/bin/bash
# Copy the models one machine needs from the bucket of another region, inside S3, nothing passes
# through this computer. Without --yes it only shows how much there is and what it costs.
# Safe to run again: whatever arrived is skipped.
#   H3_MACHINE=video ./copy-models.sh ca-central-1 [--yes]
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
FROM="${1:-}"; [ "$FROM" ] && [ "$FROM" != --yes ] || { echo "usage: copy-models.sh <region to copy from> [--yes]" >&2; exit 1; }
assert_licensed
SOURCE="${H3_SOURCE_BUCKET:-green-fruit-h3-$ACCOUNT-$FROM}"
[ "$SOURCE" != "$BUCKET" ] || { echo "both are $BUCKET, nothing to copy"; exit 0; }
aws_r s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1 || { echo "run setup.sh first" >&2; exit 1; }
there() { aws --region "$FROM" s3 ls "s3://$SOURCE/$1" >/dev/null 2>&1; }
here() { aws_r s3 ls "s3://$BUCKET/$1" >/dev/null 2>&1; }
bytes() { aws --region "$FROM" s3 ls --recursive --summarize "s3://$SOURCE/$1" | awk '/Total Size:/ {print $3}'; }
# --copy-props none: tags would need more permissions, and there are none
between() { aws s3 "$1" "s3://$SOURCE/$2" "s3://$BUCKET/$2" --source-region "$FROM" --region "$REGION" --copy-props none --only-show-errors; }
TODO=() TOTAL=0
plan() {
  if here "$2"; then echo "$1: already in $BUCKET"
  elif ! there "$2"; then echo "$1: not in $SOURCE either; the machine will get it from its own source when it first needs it"
  else local n; n="$(bytes "$3")"; TODO+=("$3"); TOTAL=$((TOTAL + n)); echo "$1: $((n / 1000000000)) GB to copy"; fi
}
for model in $MODELS $OPTIONAL_MODELS; do plan "$model" "models/$model.complete" "models/$model/"; done
for file in "image-${IMAGE##*:}.tar.zst" $CACHES; do plan "$file" "$file" "$file"; done
[ ${#TODO[@]} -gt 0 ] || exit 0
echo "$((TOTAL / 1000000000)) GB in all, about $(awk -v n="$TOTAL" -v p="${H3_COPY_PRICE:-0.02}" 'BEGIN {printf "%.2f", n / 1e9 * p}') USD for the transfer between regions, then storage every month"
[ "${2:-}" = --yes ] || { echo "nothing copied; add --yes to copy"; exit 0; }
for one in "${TODO[@]}"; do
  echo "copying $one"
  case "$one" in
  # marked complete last, so that a machine never takes half a model for a whole one
  */) between sync "$one"; between cp "${one%/}.complete" ;;
  *) between cp "$one" ;;
  esac
done
echo "copied"
