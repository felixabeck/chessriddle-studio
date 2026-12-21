#!/usr/bin/env bash
# Fetches what the helper's build and smoke test need, each checked against its pinned SHA-256
# before it is unpacked (sherpa-onnx's own build script would download its libraries unchecked).
#
#   fetch.sh libs <linux-x64|osx-x64|osx-arm64|win-x64> <dir>   prints the library directory
#   fetch.sh espeak <dir>                                       espeak-ng's data; prints its path
#   fetch.sh models <dir>                                       a small voice, a lexicon voice
#                                                               and a recognizer
set -euo pipefail
# tar unpacks inside the target from stdin: GNU tar on Windows reads "D:" in any path argument as a remote host.

release=https://github.com/k2-fsa/sherpa-onnx/releases/download
version=1.13.8

fetch() { # <url> <sha256> <file>
  curl -fsSL --retry 3 -o "$3" "$1"
  local actual
  # From stdin: with a backslash in the path (Windows), sha256sum escapes its output line.
  actual=$( (sha256sum < "$3" 2>/dev/null || shasum -a 256 < "$3") | cut -d' ' -f1)
  if [ "$actual" != "$2" ]; then
    echo "fetch.sh: $1 has SHA-256 $actual, expected $2" >&2
    rm -f "$3"
    exit 1
  fi
}

case "${1:-}" in
  libs)
    platform=$2
    dir=$3
    case "$platform" in
      linux-x64) name="sherpa-onnx-v$version-linux-x64-static-lib" sha=e1fdc5b67530e15741ef897fa5ffff297056f3bf0c6d829a27af9225a4c4b5a6 ;;
      osx-x64) name="sherpa-onnx-v$version-osx-x64-static-lib" sha=a3f88da3e54c850a12d61431e73f8affcd1f13738b75b768847dd79541835b4b ;;
      osx-arm64) name="sherpa-onnx-v$version-osx-arm64-static-lib" sha=9091bf160dc7fdacedbc906b212badf53c2993f4e5277a0e03998e96c31d60da ;;
      win-x64) name="sherpa-onnx-v$version-win-x64-static-MT-Release-lib" sha=56ffcf3c454c1f14f7bc9887286cc8143e7e542dc632804e1c447d5f8d534eaf ;;
      *) echo "fetch.sh: unknown platform $platform" >&2; exit 2 ;;
    esac
    mkdir -p "$dir"
    fetch "$release/v$version/$name.tar.bz2" "$sha" "$dir/$name.tar.bz2"
    (cd "$dir" && tar -xjf - < "$name.tar.bz2")
    rm "$dir/$name.tar.bz2"
    echo "$dir/$name/lib"
    ;;
  espeak)
    # Shipped once with the helper: every Piper voice reads the same pronunciation data.
    dir=$2
    mkdir -p "$dir"
    fetch "$release/tts-models/espeak-ng-data.tar.bz2" \
      4135ccf82e1f40613491c0874d4945ae9e9c7840933d8e25a6f9e003d9ebf533 "$dir/espeak-ng-data.tar.bz2"
    (cd "$dir" && tar -xjf - < "espeak-ng-data.tar.bz2")
    rm "$dir/espeak-ng-data.tar.bz2"
    echo "$dir/espeak-ng-data"
    ;;
  models)
    dir=$2
    mkdir -p "$dir/voice" "$dir/recognizer"
    fetch "$release/tts-models/vits-piper-de_DE-thorsten-medium.tar.bz2" \
      50487d9c95fdf2191f31d2588569381063ba1591dcd4c7d4bdd30f12b2191714 "$dir/voice.tar.bz2"
    (cd "$dir" && tar -xjf - < "voice.tar.bz2")
    voice="$dir/vits-piper-de_DE-thorsten-medium"
    mv "$voice/de_DE-thorsten-medium.onnx" "$dir/voice/model.onnx"
    mv "$voice/tokens.txt" "$voice/espeak-ng-data" "$dir/voice/"
    fetch "$release/asr-models/sherpa-onnx-whisper-tiny.tar.bz2" \
      c46116994e539aa165266d96b325252728429c12535eb9d8b6a2b10f129e66b1 "$dir/recognizer.tar.bz2"
    (cd "$dir" && tar -xjf - < "recognizer.tar.bz2")
    recognizer="$dir/sherpa-onnx-whisper-tiny"
    mv "$recognizer/tiny-encoder.int8.onnx" "$dir/recognizer/encoder.onnx"
    mv "$recognizer/tiny-decoder.int8.onnx" "$dir/recognizer/decoder.onnx"
    mv "$recognizer/tiny-tokens.txt" "$dir/recognizer/tokens.txt"
    fetch "$release/tts-models/vits-piper-zh_CN-chaowen-medium.tar.bz2" \
      1b69bdcf10bb6331c7f8a7591940febeb175c6bb86caa3802d96531f8e4ad211 "$dir/lexicon-voice.tar.bz2"
    (cd "$dir" && tar -xjf - < "lexicon-voice.tar.bz2")
    lexicon_voice="$dir/vits-piper-zh_CN-chaowen-medium"
    mkdir -p "$dir/lexicon-voice"
    mv "$lexicon_voice/zh_CN-chaowen-medium.onnx" "$dir/lexicon-voice/model.onnx"
    mv "$lexicon_voice/tokens.txt" "$lexicon_voice/lexicon.txt" "$lexicon_voice/phone.fst" \
      "$lexicon_voice/date.fst" "$lexicon_voice/number.fst" "$dir/lexicon-voice/"
    rm -rf "$voice" "$recognizer" "$lexicon_voice" "$dir/voice.tar.bz2" "$dir/recognizer.tar.bz2" \
      "$dir/lexicon-voice.tar.bz2"
    ;;
  *)
    echo "usage: fetch.sh libs <platform> <dir> | fetch.sh espeak <dir> | fetch.sh models <dir>" >&2
    exit 2
    ;;
esac
