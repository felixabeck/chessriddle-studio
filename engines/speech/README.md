# ChessRiddle Studio speech helper

The program behind the Coach's voice: it turns text into speech with a Piper voice and speech into
text with Whisper, on the user's own computer. ChessRiddle Studio downloads it from a signed data
release when the Coach's voice is first used, starts it, and talks to it over stdin and stdout.

The archive holds the program, espeak-ng's pronunciation data (`espeak-ng-data`, shared by every
voice, passed as `data_dir`), this README and the licence. It opens only the model files Studio names, uses no network and no audio device (Studio plays and
records), and writes nothing but protocol frames to stdout. Studio starts it in the folder that holds
the models and names them relative to it: on Windows the libraries cannot read espeak-ng's data
through an absolute path in the `\\?\` form.

## Protocol (version 1)

Every frame is a little-endian `u32` header length, a JSON header of that length, then the payload
the header announces in `payload_bytes` (little-endian `f32` mono samples). Requests:

| `type` | Fields | Answer |
| --- | --- | --- |
| `hello` | `id` | `hello` with `protocol` and `version` |
| `load_voice` | `id`, `model`, `tokens`, and either `data_dir` (espeak-ng data) or `lexicon` with `rule_fsts` (paths) | `ready` |
| `load_recognizer` | `id`, `encoder`, `decoder`, `tokens` | `ready` |
| `synthesize` | `id`, `text` (at most 4096 bytes), `speed` (0.5 to 2.0, 1.0 normal) | `audio` with `sample_rate` and samples, or `cancelled` |
| `recognize` | `id`, `sample_rate`, `payload_bytes` + samples (at most 125 s) | `text` |
| `cancel` | `id` | none; stops the running synthesis only if it has this id |

Any request can be answered with `error` (`id`, `code`, `message`). A header that cannot be read is
answered and the next frame is read; a frame that is too large or cut off ends the helper with exit
code 2. Closing stdin ends it with exit code 0. One request runs at a time.

## Building

```sh
lib=$(bash fetch.sh libs linux-x64 /tmp/speech-libs)   # or osx-x64, osx-arm64, win-x64
SHERPA_ONNX_LIB_DIR="$lib" cargo build --release --locked
```

`fetch.sh` checks every download against its pinned SHA-256. The smoke test in `tests/process.rs`
runs with real models: `bash fetch.sh models /tmp/speech-models`, then set `SPEECH_SMOKE_VOICE`,
`SPEECH_SMOKE_RECOGNIZER`, `SPEECH_SMOKE_WAV=tests/data/question-de.wav` and
`SPEECH_SMOKE_EXPECT="Zug ist nach"`.

## Licences

The helper is GPL-3.0-only, like Studio. It links sherpa-onnx (Apache-2.0), ONNX Runtime (MIT),
espeak-ng (GPL-3.0-or-later) and piper-phonemize (MIT) statically. The voices and the recognizer it
loads are not part of it; each carries its own licence, listed in Studio's speech catalog.
