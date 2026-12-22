#!/usr/bin/env bash
# Builds, hosts and signs the speech data release that src/catalogs/speech.json lists:
# docs/catalog-databases.md "Speech voices and the speech helper" has the steps.
#
#   catalog.sh pack <work-dir> <helper-dir> [id...]
#                                             repacks the voices and the recognizer from
#                                             sources.tsv and copies the signed helper archives
#                                             (the Speech helper workflow's artifacts) into
#                                             <work-dir>/release. With ids it packs only those
#                                             voices and no helper (<helper-dir> is then -)
#   catalog.sh publish <work-dir> <tag>       creates the prerelease <tag> with those archives
#   catalog.sh sign <work-dir> <tag>          writes src/catalogs/speech.json and its .minisig;
#                                             an entry without an archive in <work-dir>/release
#                                             keeps the download the catalog has for it
#   catalog.sh verify <tag>                   downloads every listed archive again and checks its
#                                             SHA-256 and both signatures
# Packing needs GNU tar (fixed owner, times and order); run it on Linux, as the release steps do.
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo=$(cd -- "$here/../../.." && pwd -P)
upstream=https://github.com/k2-fsa/sherpa-onnx/releases/download
slug=felixabeck/chessriddle-studio
catalog="$repo/src/catalogs/speech.json"
public_key="$repo/src-tauri/keys/release.minisign.pub"
key="$HOME/.local/share/chessfable/release.minisign.key"
password_file="$HOME/.local/share/chessfable/release.minisign.password"
# The helper version and the protocol it speaks, as engines/speech/Cargo.toml and
# src-tauri/src/speech/protocol.rs say; the app refuses a helper that answers otherwise.
helper_version=$(awk -F'"' '/^version = /{ print $2; exit }' "$repo/engines/speech/Cargo.toml")
helper_protocol=$(awk '/^pub const PROTOCOL_VERSION: u32 = /{ gsub(/;/, "", $NF); print $NF; exit }' \
  "$repo/src-tauri/src/speech/protocol.rs")
# The Speech helper workflow's archives per system (signed where the system checks signatures).
# Each holds one folder chessriddle-speech/; pack republishes its contents at the archive's root
# as speech-helper-<os>.tar.gz, the layout Studio installs. The signatures live inside the
# programs, so repacking keeps them.
helper_archives=(
  "linux chessriddle-speech-linux-x86-64.tar.gz"
  "windows chessriddle-speech-windows-x86-64-signed.zip"
  "macos chessriddle-speech-macos-universal-signed.tar.gz"
)

# Fixed order, owner and times: the same contents give the same bytes.
# Entries are named without a leading "./" and the archive has no entry for its root.
deterministic_tar() { # <dir> <out.tar.gz>
  (cd "$1" && find . -mindepth 1 | sed 's|^\./||' | LC_ALL=C sort \
    | tar --owner=0 --group=0 --numeric-owner --mtime='2026-12-21 00:00Z' --no-recursion -T - -cf -) \
    | gzip -n -9 > "$2"
}

sha256() { (sha256sum < "$1" 2>/dev/null || shasum -a 256 < "$1") | cut -d' ' -f1; }

sources() { grep -v '^#' "$here/sources.tsv" | grep -v '^[[:space:]]*$'; }

pack() {
  local work=$1 helpers=$2
  shift 2
  local only=" $* "
  mkdir -p "$work/upstream" "$work/stage" "$work/release"
  while IFS=$'\t' read -r id kind _language _gender archive sha _rest; do
    if [ $# -gt 0 ] && [[ "$only" != *" $id "* ]]; then continue; fi
    local download="$work/upstream/$archive"
    if [ ! -f "$download" ] || [ "$(sha256 "$download")" != "$sha" ]; then
      local folder=tts-models
      [ "$kind" = recognizer ] && folder=asr-models
      curl -fsSL --retry 3 -o "$download" "$upstream/$folder/$archive"
    fi
    if [ "$(sha256 "$download")" != "$sha" ]; then
      echo "catalog.sh: $archive does not have the pinned SHA-256 $sha" >&2
      exit 1
    fi
    local unpacked="$work/stage/unpacked-$id" out="$work/stage/$id"
    rm -rf "${unpacked:?}" "${out:?}"
    mkdir -p "$unpacked" "$out"
    tar -xjf "$download" -C "$unpacked"
    local top
    top=$(find "$unpacked" -mindepth 1 -maxdepth 1 -type d)
    if [ "$kind" = voice ]; then
      local models=("$top"/*.onnx)
      [ "${#models[@]}" -eq 1 ] || { echo "catalog.sh: $archive holds ${#models[@]} models" >&2; exit 1; }
      cp "${models[0]}" "$out/model.onnx"
      cp "$top/tokens.txt" "$out/tokens.txt"
      cp "$top/MODEL_CARD" "$out/MODEL_CARD"
      # A voice with a lexicon (Chinese) reads it and its text rules instead of espeak-ng's data.
      if [ -f "$top/lexicon.txt" ]; then
        cp "$top/lexicon.txt" "$top/phone.fst" "$top/date.fst" "$top/number.fst" "$out/"
      fi
    else
      cp "$top"/*-encoder.int8.onnx "$out/encoder.onnx"
      cp "$top"/*-decoder.int8.onnx "$out/decoder.onnx"
      cp "$top"/*-tokens.txt "$out/tokens.txt"
    fi
    deterministic_tar "$out" "$work/release/speech-$id.tar.gz"
    rm -rf "${unpacked:?}"
  done < <(sources)
  if [ $# -gt 0 ]; then
    ls -l "$work/release"
    return
  fi
  for line in "${helper_archives[@]}"; do
    read -r os name <<< "$line"
    local unpacked="$work/stage/helper-$os"
    rm -rf "${unpacked:?}"
    mkdir -p "$unpacked"
    case "$name" in
      *.zip) unzip -q "$helpers/$name" -d "$unpacked" ;;
      *) tar -xzf "$helpers/$name" -C "$unpacked" ;;
    esac
    local program=chessriddle-speech
    [ "$os" = windows ] && program=chessriddle-speech.exe
    [ -f "$unpacked/chessriddle-speech/$program" ] && [ -d "$unpacked/chessriddle-speech/espeak-ng-data" ] \
      || { echo "catalog.sh: $name has no chessriddle-speech/$program with espeak-ng-data" >&2; exit 1; }
    chmod 0755 "$unpacked/chessriddle-speech/$program"
    deterministic_tar "$unpacked/chessriddle-speech" "$work/release/speech-helper-$os.tar.gz"
    rm -rf "${unpacked:?}"
  done
  ls -l "$work/release"
}

publish() {
  local work=$1 tag=$2
  {
    echo "Speech downloads for ChessRiddle Studio's Coach."
    echo
    echo "| File | SHA-256 |"
    echo "| --- | --- |"
    for file in "$work"/release/*; do
      echo "| $(basename "$file") | $(sha256 "$file") |"
    done
    echo
    echo "Voices: Piper models as converted by sherpa-onnx (k2-fsa); each archive's MODEL_CARD names its dataset and licence. Recognizer: OpenAI Whisper small (MIT), int8 as converted by sherpa-onnx. Helper: engines/speech, GPL-3.0-only."
  } > "$work/release-notes.md"
  gh release create "$tag" "$work"/release/* -R "$slug" --prerelease --latest=false \
    --title "Data: speech downloads ${tag#data-speech-} (for ChessRiddle Studio)" \
    --notes-file "$work/release-notes.md"
  gh release view "$tag" -R "$slug" --json tagName,isPrerelease
}

sign_file() { # <file> → the whole Minisign signature text over its exact bytes
  local dir
  dir=$(mktemp -d)
  cp "$1" "$dir/payload"
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat "$password_file")" \
    pnpm --dir "$repo" exec tauri signer sign -f "$key" "$dir/payload" > /dev/null
  base64 --decode < "$dir/payload.sig"
  rm -r "${dir:?}"
}

sign_payload() { # <text> → the whole Minisign signature text over the text without a newline
  local dir
  dir=$(mktemp -d)
  printf '%s' "$1" > "$dir/payload.txt"
  sign_file "$dir/payload.txt"
  rm -r "${dir:?}"
}

# The signed download of an entry: of its archive in <work-dir>/release, else the catalog's own.
download_of() { # <work-dir> <base-url> <id>
  local file="$1/release/speech-$3.tar.gz" url="$2/speech-$3.tar.gz" sha
  if [ ! -f "$file" ]; then
    jq -e --arg id "$3" '.[] | select(.id == $id) | {size, downloadLink, sha256, signature}' "$catalog" \
      || { echo "catalog.sh: $3 has neither an archive nor a catalog entry" >&2; return 1; }
    return
  fi
  sha=$(sha256 "$file")
  jq -n --arg url "$url" --arg sha "$sha" --argjson size "$(wc -c < "$file")" \
    --arg signature "$(sign_payload "$url"$'\n'"$sha")" \
    '{size: $size, downloadLink: $url, sha256: $sha, signature: $signature}'
}

sign() {
  local work=$1 tag=$2 base="https://github.com/$slug/releases/download/$2"
  local entries=()
  for line in "${helper_archives[@]}"; do
    read -r os _name <<< "$line"
    local download
    download=$(download_of "$work" "$base" "helper-$os")
    entries+=("$(jq -n --arg os "$os" --arg version "$helper_version" \
      --argjson protocol "$helper_protocol" --argjson download "$download" \
      '{kind: "helper", id: ("helper-" + $os), os: $os, version: $version, protocol: $protocol}
        + $download')")
  done
  while IFS=$'\t' read -r id kind language gender _archive _sha name author website licence licence_url; do
    local download
    download=$(download_of "$work" "$base" "$id")
    entries+=("$(jq -n --arg kind "$kind" --arg id "$id" --arg language "$language" --arg gender "$gender" \
      --arg name "$name" --arg author "$author" --arg website "$website" --arg licence "$licence" \
      --arg licence_url "$licence_url" --argjson download "$download" \
      '{kind: $kind, id: $id}
        + (if $kind == "voice" then {language: $language} else {} end)
        + (if $gender == "-" then {} else {gender: $gender} end)
        + {name: $name} + $download
        + {credit: {author: $author, website: $website, license: {name: $licence, url: $licence_url}}}')")
  done < <(sources)
  # Formatted like the other bundled catalogs, which oxfmt leaves alone.
  printf '%s\n' "${entries[@]}" | jq -s --indent 4 . > "$catalog"
  sign_file "$catalog" > "$catalog.minisig"
  minisign -V -q -p "$public_key" -m "$catalog" -x "$catalog.minisig"
  echo "wrote $catalog and its signature"
}

verify() {
  local dir
  dir=$(mktemp -d)
  minisign -V -q -p "$public_key" -m "$catalog" -x "$catalog.minisig"
  local count
  count=$(jq length "$catalog")
  for ((i = 0; i < count; i++)); do
    local url sha
    url=$(jq -r ".[$i].downloadLink" "$catalog")
    sha=$(jq -r ".[$i].sha256" "$catalog")
    printf '%s\n%s' "$url" "$sha" > "$dir/payload.txt"
    jq -r ".[$i].signature" "$catalog" > "$dir/payload.txt.minisig"
    minisign -V -q -p "$public_key" -m "$dir/payload.txt" -x "$dir/payload.txt.minisig"
    curl -fsSL --retry 3 -o "$dir/download" "$url"
    [ "$(sha256 "$dir/download")" = "$sha" ] || { echo "catalog.sh: $url differs from its SHA-256" >&2; exit 1; }
    [ "$(wc -c < "$dir/download")" = "$(jq -r ".[$i].size" "$catalog")" ] || { echo "catalog.sh: $url differs in size" >&2; exit 1; }
    echo "ok $(jq -r ".[$i].id" "$catalog")"
  done
  rm -r "${dir:?}"
}

case "${1:-}" in
  pack) pack "${@:2}" ;;
  publish) publish "$2" "$3" ;;
  sign) sign "$2" "$3" ;;
  verify) verify ;;
  *)
    echo "usage: catalog.sh pack <work-dir> <helper-dir> [id...] | publish <work-dir> <tag> | sign <work-dir> <tag> | verify" >&2
    exit 2
    ;;
esac
