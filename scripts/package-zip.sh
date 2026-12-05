#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'Usage: %s [--include-env <path>]\n' "${0##*/}" >&2
  exit 2
}

env_file=
case $# in
  0) ;;
  2)
    [[ $1 == --include-env && -f $2 && -r $2 ]] || usage
    env_file=$(realpath -- "$2")
    ;;
  *) usage ;;
esac

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
root=$PWD
output_dir=$root/dist-submission
archive=$output_dir/night-companion-$(date +%F).zip

umask 077
mkdir -p -- "$output_dir"
scratch=$(mktemp -d /tmp/night-companion-package.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT

# Keep the fixture WAVs in e2e/ and screenshots in docs/.
excludes=(
  ':(exclude,glob)**/node_modules/**'
  ':(exclude,glob)**/dist/**'
  ':(exclude,glob)**/dist-submission/**'
  ':(exclude,glob)**/data/**'
  ':(exclude,glob)**/.env'
  ':(exclude,glob)**/.env.*'
)
for extension in wav mp3 ogg opus pcm raw m4a aac flac webm aiff aif; do
  excludes+=(":(exclude,glob,icase)spikes/voice/**/*.$extension")
done

# Include the public template even though the other dotenv files are excluded.
git archive --format=zip -o "$scratch/submission.zip" HEAD -- . "${excludes[@]}"
git show HEAD:.env.example > "$scratch/.env.example"
# Update the archive in one pass so an explicit .env cannot be included accidentally.
include=(.env.example)
if [[ -n $env_file ]]; then
  printf 'WARNING: This ZIP will contain a secret (.env). Share it only with authorized recipients.\n' >&2
  cp -- "$env_file" "$scratch/.env"
  include+=(.env)
fi
(cd -- "$scratch" && zip -q submission.zip "${include[@]}")

file_count=$(unzip -Z -1 "$scratch/submission.zip" | awk '!/\/$/ {count++} END {print count+0}')
mv -f -- "$scratch/submission.zip" "$archive"
printf '%s\n%s bytes, %s files\n' "$archive" "$(wc -c < "$archive")" "$file_count"
