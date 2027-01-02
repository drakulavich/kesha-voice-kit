<p align="center">
  <img src="https://github.com/drakulavich/kesha-voice-kit/raw/main/docs/assets/logo.png" alt="Kesha Voice Kit" width="200">
</p>

<h1 align="center">Kesha Voice Kit</h1>

<p align="center">
  <a href="https://flakiness.io/Laputa/kesha-voice-kit"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fflakiness.io%2Fapi%2Fbadge%3Finput%3D%257B%2522badgeToken%2522%253A%2522badge-2IKMRRqUxh9P3w8Ym3Szf0%2522%257D" alt="Tests"></a>
  <a href="https://www.npmjs.com/package/@drakulavich/kesha-voice-kit"><img src="https://img.shields.io/npm/v/@drakulavich/kesha-voice-kit" alt="npm version"></a>
  <a href="https://opensource.org/licenses/MIT"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/runtime-Bun-f9f1e1?logo=bun" alt="Bun"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/drakulavich/kesha-voice-kit"><img src="https://api.scorecard.dev/projects/github.com/drakulavich/kesha-voice-kit/badge" alt="OpenSSF Scorecard"></a>
</p>

<p align="center"><b>Kesha listens and talks back.</b><br>Your agent gets a voice message, Kesha turns it into text on your machine, and speaks the reply once you add <code>kesha install --tts</code> (<a href="docs/use-cases.md#sending-voice-replies">voice replies</a>). Or dictate yourself, through <a href="raycast/README.md">Raycast</a> or <a href="docs/serve.md#orca">Orca</a>. Fastest on Apple Silicon with CoreML, and it runs on Linux and Windows through ONNX.</p>

- **Transcribe locally** — [25 languages out of the box](docs/languages.md#speech-to-text), 36 with [GigaAM](docs/languages.md#russian-and-eleven-more-languages) for Russian and eleven more, 41 on a Mac with [Cohere](docs/languages.md#arabic-chinese-japanese-korean-and-vietnamese-apple-silicon) for Arabic, Chinese, Japanese, Korean and Vietnamese; Kesha picks the model by the language it hears
- **Speak back** — text-to-speech in [9 languages](docs/languages.md#text-to-speech) with Kesha's own voices (6 on Linux and Windows)
- **Plug into agents** — ship voice workflows as CLI commands, an MCP server, an <a href="docs/openclaw.md">OpenClaw</a> skill, a <a href="docs/hermes.md">Hermes</a> agent, or an OpenAI-compatible server for dictation apps such as <a href="docs/serve.md">Orca</a> (`kesha serve`)
- **Small Rust engine** — single ~74 MB binary, no ffmpeg, no Python, no native Node addons

<p align="center">
  <img src="https://github.com/drakulavich/kesha-voice-kit/raw/main/docs/assets/demo.webp" alt="kesha demo: a voice message for an agent turns into text word by word; Russian and Japanese ones follow under 25 languages; the OpenClaw and Hermes configs that call kesha; an agent reply turns into a sound wave under 9 languages; end card: Kesha listens and talks back, bun add -g kesha-cli, macOS, Linux, Windows" width="800">
</p>

## Quick start

Runtime: **[Bun](https://bun.sh)** >= 1.4.4. On a Mac, Apple Silicon with macOS 15 or later.

```bash
# 1. Install Bun (skip if you have it)
curl -fsSL https://bun.sh/install | bash        # macOS/Linux — or: brew install bun
powershell -c "irm bun.sh/install.ps1 | iex"    # Windows

# 2. Install Kesha
bun add -g kesha-cli
kesha --version                                 # confirms `kesha` resolved on PATH

# 3. Download the engine and models — pick one path
kesha init                                      # guided: TTS languages and optional VAD / GigaAM, Cohere on Apple Silicon
kesha install --plan && kesha install           # manual: preview the sizes, then download

# 4. Transcribe
kesha audio.ogg                                 # transcript to stdout
```

`kesha install` pulls ~0.8 GB on every platform. It is always explicit — nothing downloads behind your back — and reports download progress on stderr. If `bun --version` fails right after step 1, reload your PATH: `exec $SHELL -l`. To remove the engine, models and everything else Kesha wrote, run `kesha uninstall`.

Prefer Homebrew or Docker? See [Other install methods](#other-install-methods).
Air-gapped or behind a corporate mirror? See [docs/model-mirror.md](docs/model-mirror.md).

### Platform support

All three targets transcribe, detect the spoken language, run VAD, and speak. The macOS-only rows need Apple frameworks — they are not a missing port. Windows is a tested path rather than a published binary nobody ran: CI does a cold `kesha install` on `windows-latest`, transcribes a fixture, and round-trips a synthesis ([#216](https://github.com/drakulavich/kesha-voice-kit/issues/216), [#667](https://github.com/drakulavich/kesha-voice-kit/pull/667)).

| | macOS arm64 | Linux x64 | Windows x64 |
|---|:---:|:---:|:---:|
| Transcribe · audio language ID · [VAD](docs/vad.md) | CoreML / ANE | ONNX CPU | ONNX CPU |
| Arabic, Chinese, Japanese, Korean, Vietnamese speech ([Cohere](docs/languages.md#arabic-chinese-japanese-korean-and-vietnamese-apple-silicon)) | ✅ | — | — |
| Better Russian, and Belarusian, Kazakh and nine more languages ([GigaAM](docs/languages.md#russian-and-eleven-more-languages)) | ✅ | ✅ | ✅ |
| TTS — `en` `ru` `es` `fr` `it` `pt` | ✅ | ✅ | ✅ |
| TTS — `hi` `ja` `zh` | ✅ | — | — |
| Mic capture and live dictation (`kesha record`) | ✅ | — | — |
| Voice auto-routing from the text's language | ✅ | Russian (Cyrillic) only; else pass `--lang` | Russian (Cyrillic) only; else pass `--lang` |

Intel Macs get no published engine binary. Full matrix with maturity labels: [docs/product-positioning.md](docs/product-positioning.md#platform-matrix).

## Plug into your agent

- **MCP server** — `kesha mcp` exposes transcribe/synthesize/list tools to any MCP client (Claude, Cursor, Codex, Gemini). Setup: [docs/mcp.md](docs/mcp.md).
- **Local server** — `kesha serve` answers OpenAI's `POST /v1/audio/transcriptions` on `127.0.0.1`, so Orca and other apps that dictate through an OpenAI-compatible server get Kesha's routing. It keeps the speech models loaded for 5 minutes after the last request (`--keep-alive`); `kesha ps` and `kesha stop` show and free them, and `kesha <file>` uses them too (`--no-server` opts out). Setup: [docs/serve.md](docs/serve.md).
- **OpenClaw** — give your LLM agent ears. Install & config: [docs/openclaw.md](docs/openclaw.md).
- **Hermes Agent** — local STT/TTS through Hermes command providers. Setup: [docs/hermes.md](docs/hermes.md).
- **Raycast** (macOS) — offline dictation into any app: press a hotkey, speak over a small floating capsule, press it again, and the text lands in the active field and on the clipboard. *Dictation History* keeps the last 200 transcripts on your Mac. [Install from the Raycast Store](https://www.raycast.com/drakulavich/kesha-voice-kit) · source: [`raycast/`](raycast/).
- **Programmatic API** — `@drakulavich/kesha-voice-kit/core` for use inside a Bun program. See [docs/api.md](docs/api.md).

## Speech-to-text

```bash
kesha audio.ogg                            # transcribe (plain text)
kesha --format transcript audio.ogg        # text + language/confidence
kesha --format json audio.ogg              # full JSON with lang fields
kesha --itn audio.ogg                      # spelled-out numbers -> digits
kesha --toon audio.ogg                     # compact LLM-friendly TOON
```

Multiple files get `head`-style headers; stdout is the transcript, stderr is errors — pipe-friendly:

```bash
$ kesha freedom.ogg tahiti.ogg
=== freedom.ogg ===
Свободу попугаям! Свободу!

=== tahiti.ogg ===
Таити, Таити! Не были мы ни в какой Таити! Нас и тут неплохо кормят.
```

- **Record from the mic (macOS):** `kesha record --out hello.wav`, then `kesha hello.wav`. Linux and Windows do not capture the microphone; pass an existing audio file instead. See [docs/stt.md](docs/stt.md#recording-from-the-microphone-macos).
- **Live dictation (darwin-arm64):** `kesha record --live | pbcopy` prints the transcript as you speak; `--auto-stop` ends it after silence once VAD is installed. Ctrl-C still prints what you dictated. See [docs/stt.md](docs/stt.md#live-dictation-darwin-arm64).
- **Long / silence-heavy audio:** install VAD (`kesha install --vad`); Kesha auto-uses it past 120 s. Without VAD, long audio falls back to fixed ASR chunks. See [docs/vad.md](docs/vad.md).
- **Arabic, Chinese, Japanese, Korean and Vietnamese speech (darwin-arm64):** `kesha install --cohere` adds Cohere Transcribe 2.0 Nano (~530 MB). The engine then sends speech in those five languages to Cohere on its own, from `--lang` or the detected language; `--asr cohere` or `--asr parakeet` picks the model yourself. See [docs/languages.md](docs/languages.md#arabic-chinese-japanese-korean-and-vietnamese-apple-silicon).
- **Russian and eleven more languages:** `kesha install --gigaam` adds GigaAM Multilingual v2 (~804 MB, ~786 MB on Apple Silicon, where its encoder runs on Core ML) and VAD. The engine then sends speech in those languages to GigaAM on its own; `--asr parakeet` keeps a file on Parakeet, and `--asr gigaam` or `KESHA_ASR=gigaam` skips the language detection. See [docs/languages.md](docs/languages.md#russian-and-eleven-more-languages).
- **Text-language detection:** JSON and TOON results include `textLanguage`, separate from the spoken `audioLanguage`, which is there when the routing listened to the audio or `--verbose` asked. See [docs/stt.md](docs/stt.md#text-language-detection).
- **Written-form numbers:** `--itn` turns spelled-out English numbers into digits (`"two hundred thirty two"` → `"232"`). See [docs/stt.md](docs/stt.md#written-form-numbers---itn).
- **A file name starting with `-`:** write it as `./-file.wav`. See [docs/stt.md](docs/stt.md#a-file-name-starting-with--).

## Text-to-speech

Kesha speaks back in [9 languages](docs/languages.md#text-to-speech). Kokoro runs natively through FluidAudio CoreML/ANE on Apple Silicon and through ONNX on Linux and Windows; Russian uses Sber's GigaEdge voice. Mostly Cyrillic text gets the Russian voice everywhere. On macOS Kesha picks the voice for other text from its own language; on Linux and Windows, for any other language you state it with `--lang <code>` (or the voice with `--voice <id>`), otherwise the engine default speaks.

```bash
kesha install --tts                              # English voices; sizes differ per platform — preview: kesha install --plan
kesha install --tts en ru                        # + Russian (+~280 MB, GigaEdge)
kesha say "Hello, world" > hello.wav
kesha say "Привет, мир" > privet.wav             # auto-routes by language (macOS)
kesha say --lang ru "Привет, мир" > privet.wav   # explicit — the Linux/Windows path
kesha say --voice ru-giga-m01 "Голос в текст." > ru.wav
```

**Output formats** (`--format`, or inferred from the `--out` extension):

```bash
kesha say "Hello" --out hi.wav                    # WAV (default, uncompressed)
kesha say "Hello" --format ogg-opus --out hi.ogg  # OGG/Opus — messenger voice notes
kesha say "Hello" --format flac --out hi.flac     # FLAC — lossless, plays in every browser incl. Safari/iOS
```

`kesha say --list-voices` lists the installed voices; `kesha install --tts <lang>` adds a language. Voices, the full catalogue, SSML, speaking rate (`--rate`, `<prosody>`), Russian word stress, and Russian/English abbreviation handling are all in **[docs/tts.md](docs/tts.md)**.

## Languages

**Speech-to-text** covers 25 languages out of the box, 36 after `kesha install --gigaam` (eleven more, from Belarusian to Uzbek), and 41 on a Mac after `kesha install --cohere` (Arabic, Chinese, Japanese, Korean and Vietnamese). **Text-to-speech** covers 9 with Kesha's own voices. Tables with codes, flags and platforms, and a diagram of which model gets a file: **[docs/languages.md](docs/languages.md)**. Audio language detection identifies [107 languages](https://huggingface.co/speechbrain/lang-id-voxlingua107-ecapa).

## Performance

Against Whisper `large-v3-turbo` on an Apple M5 Max, on public speech sets. WER is word errors per 100 reference words, lower is better; "faster" is Kesha against mlx-whisper and openai-whisper.

| Set | WER: Kesha (Parakeet) / mlx / openai | Faster, a process per file | Faster, model loaded (`kesha serve`) |
|---|---|---|---|
| Russian, spontaneous | 10.2% / 11.4% / 10.9% | 4.1x / 22x | 2.6x / 31x |
| English, spontaneous | 10.3% / 12.7% / 15.2% | 4.2x / 23x | 1.8x / 24x |
| Russian, read | 5.6% / 4.7% / 4.7% | 4.8x / 26x | 4.5x / 63x |
| English, read | 5.7% / 5.1% / 5.1% | 5.0x / 25x | 4.7x / 69x |

With `kesha install --gigaam`, Russian WER drops to 6.9% spontaneous and 3.2% read, at a lower speed. All numbers, the sets and the method: [BENCHMARK.md](BENCHMARK.md).

## Other install methods

All of them install the Bun CLI; models still download explicitly via `kesha install`, which also fetches the engine except under Nix.

- **Homebrew** — `brew install drakulavich/tap/kesha-voice-kit` · [docs/distribution.md](docs/distribution.md#homebrew)
- **Linux packages** (`.deb`/`.rpm`, x64) — published on stable releases, see [docs/distribution.md](docs/distribution.md#linux-packages)
- **Docker** (GHCR image) — [docs/docker.md](docs/docker.md)
- **Nix** (`aarch64-darwin` / `x86_64-linux`) — `nix profile install github:drakulavich/kesha-voice-kit` installs the CLI and builds the engine from source. · [docs/distribution.md](docs/distribution.md#nix)
- **Shell completions + manpage** — `kesha completions bash|zsh|fish` and `kesha manpage` print the packaged files to install wherever your shell expects them.

## More

- [Architecture](docs/architecture.md) — runtime data flow, the models that ship, the CLI ↔ Rust engine boundary, model pinning, and where tests live.
- [Use cases](docs/use-cases.md) — copy-paste recipes (transcribe a meeting, speak from OpenClaw, run offline, move the cache).
- [Product positioning](docs/product-positioning.md) — supported workflows, non-goals, maturity labels, platform matrix.
- [Changelog](CHANGELOG.md) — every release, with the behaviour changes spelled out.
- **Diagnostics:** `kesha status` (`--disk` for cache usage, `--json` for scripts, `--check` exits 1 unless the engine and ASR model are installed), `kesha doctor`, `kesha support-bundle` (redacted `.tar.gz` for issues), and `kesha logs` produce local, content-free diagnostics — see [docs/diagnostic-logs.md](docs/diagnostic-logs.md). Every failure prints a stable `error [CODE]: …` line and a documented [process exit code](docs/errors.md#process-exit-codes).
- **Moving the files:** one variable, `KESHA_HOME`, moves everything Kesha writes (models, logs, stats) into a directory of your choice — see [where Kesha keeps its files](docs/diagnostic-logs.md#where-kesha-keeps-its-files).
- **Scripting & CI:** `--json` (or `--toon`) for machine-readable output (each file's `warnings` repeats what stderr warned about it), `--include-errors` (with either) to get per-file failures on stdout alongside the results, `--quiet`/`-q` to silence progress, and `--no-color` (or `NO_COLOR=1`) for plain logs. Colors switch off automatically when `CI=true`.
- **Privacy / Local Stats:** Stats are **off by default** and fully local. Opt in with `kesha stats enable` to record content-free operational metrics in a local SQLite database — never networked, never storing audio, transcripts, text, or paths. `kesha install` downloads the models from Hugging Face, which counts those downloads; one 174-byte `config.json` is fetched only for that count. Full commands & lifecycle: [docs/local-stats.md](docs/local-stats.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Decision log](docs/decision-log.md) (why platform/model choices were made — and reversed). Dev setup: `just dev-setup` (Bun, Rust, nextest, platform libs).

## License

Made with 💛🩵 and 🥤 energy under MIT License
