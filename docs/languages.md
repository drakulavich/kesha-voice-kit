# Supported languages

Kesha does three language-aware things: **speech-to-text** (ASR), **text-to-speech**, and **audio language detection**. Coverage differs per task — see each section below.

> Flags are indicative regional markers, not a claim about dialect or country; languages aren't countries. Codes are ISO 639-1, the same ones `--lang` accepts.

## Speech-to-text

Kesha transcribes 25 languages out of the box, 36 with GigaAM and 41 on an Apple Silicon Mac with Cohere too. It has three speech models: Parakeet for the 25 below, GigaAM for [Russian and eleven more](#russian-and-eleven-more-languages) after `kesha install --gigaam`, and Cohere for [Arabic, Chinese, Japanese, Korean and Vietnamese](#arabic-chinese-japanese-korean-and-vietnamese-apple-silicon) after `kesha install --cohere` on a Mac. Each file goes to one model, picked by the language:

```mermaid
flowchart TB
  start([audio file]) --> asr{"--asr or KESHA_ASR?"}
  asr -- parakeet --> P1["Parakeet · asked"]
  asr -- cohere --> C1["Cohere · asked"]
  asr -- gigaam --> G0["GigaAM · asked"]
  asr -- not given --> lang{"--lang?"}
  lang -- "one of GigaAM's 12" --> G1["GigaAM · lang"]
  lang -- "ar, zh, ja, ko, vi" --> C2["Cohere · lang"]
  lang -- "one of Parakeet's 25" --> P2["Parakeet · default"]
  lang -- "another code" --> E["error, before any model loads"]
  lang -- not given --> detect["detect the language in the first 10 s"]
  detect --> share{"GigaAM's 12 languages<br/>add up to 0.6 or more?"}
  share -- yes --> G2["GigaAM · audio"]
  share -- no --> cjk{"at least 0.8 sure of<br/>ar, zh, ja, ko or vi?"}
  cjk -- yes --> C3["Cohere · audio"]
  cjk -- no --> draft{"under 0.8 sure, and a 10 s<br/>Parakeet draft is in Russian letters?"}
  draft -- yes --> G3["GigaAM · text"]
  draft -- no --> P3["Parakeet · default"]
```

A branch for GigaAM or Cohere is there only when that model is installed; a `--lang` that needs a missing one fails with `E_MODEL_MISSING` and the install command, or with `E_UNSUPPORTED_PLATFORM` for Cohere's five off an Apple Silicon Mac. `--asr` or `KESHA_ASR` with a `--lang` the named model lacks is an error too. The word after the model is the `reason` that `kesha --verbose` and `--json` report.

Parakeet TDT 0.6B Ultra on ONNX builds (Linux, Windows), NVIDIA Parakeet TDT 0.6B v3 on CoreML (macOS); both cover the same 25 languages. `--lang <code>` is taken as the language of the audio: Kesha detects nothing and compares nothing with it. Case and a region subtag do not matter, so `en-US`, `EN` and `en_us` all mean `en`; a three-letter code such as `eng` is an error.

Kesha detects the audio language when the choice of the model needs it, or when `--verbose` asks. When that detection is at least 0.95 sure the speech is in a language outside this list (Chinese or Japanese, for example) and text detection does not name a language from this list with a confidence of 0.5 or more, Kesha prints a warning on stderr naming that language, and `lang` reports the audio language instead of a text guess on the transcript. The transcript is still printed and the exit code stays 0, but the text is unreliable.

| # | Language | Code | |
|---:|----------|------|---|
| 1 | Bulgarian | `bg` | 🇧🇬 |
| 2 | Croatian | `hr` | 🇭🇷 |
| 3 | Czech | `cs` | 🇨🇿 |
| 4 | Danish | `da` | 🇩🇰 |
| 5 | Dutch | `nl` | 🇳🇱 |
| 6 | English | `en` | 🇬🇧 |
| 7 | Estonian | `et` | 🇪🇪 |
| 8 | Finnish | `fi` | 🇫🇮 |
| 9 | French | `fr` | 🇫🇷 |
| 10 | German | `de` | 🇩🇪 |
| 11 | Greek | `el` | 🇬🇷 |
| 12 | Hungarian | `hu` | 🇭🇺 |
| 13 | Italian | `it` | 🇮🇹 |
| 14 | Latvian | `lv` | 🇱🇻 |
| 15 | Lithuanian | `lt` | 🇱🇹 |
| 16 | Maltese | `mt` | 🇲🇹 |
| 17 | Polish | `pl` | 🇵🇱 |
| 18 | Portuguese | `pt` | 🇵🇹 |
| 19 | Romanian | `ro` | 🇷🇴 |
| 20 | Russian | `ru` | 🇷🇺 |
| 21 | Slovak | `sk` | 🇸🇰 |
| 22 | Slovenian | `sl` | 🇸🇮 |
| 23 | Spanish | `es` | 🇪🇸 |
| 24 | Swedish | `sv` | 🇸🇪 |
| 25 | Ukrainian | `uk` | 🇺🇦 |

### Arabic, Chinese, Japanese, Korean and Vietnamese (Apple Silicon)

On an Apple Silicon Mac, `kesha install --cohere` adds [Cohere Transcribe 2.0 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) (about 530 MB). It transcribes 14 languages, five of them missing from the table above. Once it is installed, Kesha sends speech in those five to Cohere and keeps everything else on Parakeet. The language comes from `--lang`, or from audio language detection when it is at least 0.8 sure.

| # | Language | Code | |
|---:|----------|------|---|
| 1 | Arabic | `ar` | 🇸🇦 |
| 2 | Chinese | `zh` | 🇨🇳 |
| 3 | Japanese | `ja` | 🇯🇵 |
| 4 | Korean | `ko` | 🇰🇷 |
| 5 | Vietnamese | `vi` | 🇻🇳 |

Both models also transcribe Dutch, English, French, German, Greek, Italian, Polish, Portuguese and Spanish. Those stay on Parakeet unless you pass `--asr cohere`; `--asr parakeet` keeps a file on Parakeet whatever its language.

```bash
kesha install --cohere            # Apple Silicon only; or answer Yes to Cohere in kesha init
kesha meeting-ja.m4a              # detected as Japanese, transcribed by Cohere
kesha --asr cohere talk-de.ogg    # German through Cohere instead of Parakeet
```

### Russian and eleven more languages

`kesha install --gigaam` adds [GigaAM Multilingual v2](https://huggingface.co/ai-sage/GigaAM-Multilingual-v2) (about 804 MB on Linux and Windows, 786 MB on an Apple Silicon Mac) and the VAD model it needs. Kesha then sends speech in these twelve languages to GigaAM and keeps everything else on Parakeet; with Cohere installed too, a Mac keeps Cohere's five languages on Cohere. On Russian FLEURS it makes 3.12% word errors against Parakeet's 4.74%; the other eleven languages are missing from Parakeet.

On a Mac the encoder runs on Core ML: on the CPU for a file up to 30 s, on the CPU and GPU for a longer one, where loading the GPU pays off. The rest of the model is the ONNX one the other platforms use. On an Apple M5 Max with macOS 27.3 a 3 s clip takes 0.24 s and a 3-minute file 2.4 s, and on 775 Russian FLEURS clips the CPU alone makes as many word errors as with the GPU (475 and 474 in 15,098 words). The first run after an install is slower (1.5 s for that clip) while macOS prepares the model. Intel Macs have no engine.

| # | Language | Code | |
|---:|----------|------|---|
| 1 | Armenian | `hy` | 🇦🇲 |
| 2 | Azerbaijani | `az` | 🇦🇿 |
| 3 | Bashkir | `ba` | |
| 4 | Belarusian | `be` | 🇧🇾 |
| 5 | Georgian | `ka` | 🇬🇪 |
| 6 | Kazakh | `kk` | 🇰🇿 |
| 7 | Kyrgyz | `ky` | 🇰🇬 |
| 8 | Russian | `ru` | 🇷🇺 |
| 9 | Tajik | `tg` | 🇹🇯 |
| 10 | Tatar | `tt` | |
| 11 | Turkmen | `tk` | 🇹🇲 |
| 12 | Uzbek | `uz` | 🇺🇿 |

The language comes from `--lang`, or from audio language detection. Detection splits short Russian speech between related languages, so Kesha adds up its probabilities for the twelve: from 0.6 the file goes to GigaAM. Below that, unless detection is at least 0.8 sure of another language, Parakeet transcribes 10 s, and Russian letters in that text send the file to GigaAM. Unsure Ukrainian and Bulgarian mostly stay on Parakeet (4 of 750 and 3 of 658 FLEURS clips went to GigaAM); Serbian and Macedonian were not measured. Detection hears the first 10 s. Parakeet's 10 s start at the first speech when that comes 5 to 60 s in, so Russian after a long pause or music can still reach GigaAM; for the other eleven languages, or when the speech is very quiet, name the language. `kesha --verbose` says which model ran and why. Speech is cut at every pause longer than 1 s, in a file of any length, because the model drops phrases around long pauses. Audio longer than 30 s is also cut on pauses into pieces of at most 20 s, because the model loses words on long passes; a piece is longer only where the speech has no pause, and one over 30 s goes in equal parts of at most 30 s. `--asr parakeet` keeps a file on Parakeet whatever its language. Accuracy on Bashkir, Tatar and Turkmen is not measured.

The model itself drops phrases around long pauses, the upstream fp32 version too. Cutting at pauses avoids most of it: a 300 s recording of ten clips joined and repeated lost 6 of 43 phrases before and none now ([#2041](https://github.com/drakulavich/kesha-voice-kit/issues/2041)).

On spontaneous speech GigaAM sometimes drops five or more words in a row and gives no warning. The numbers here are from before Kesha cut at every long pause, and were not measured again. On Common Voice Spontaneous Speech 6.0 Russian that happened in 9 of 483 clips, 8 of them longer than 15 s; Parakeet v3 int8 had none, though it makes more word errors overall (9.41% against 6.54%). In 7 of the 9 the upstream fp32 model loses the words too, and in 2 the int8 quantisation does ([#1828](https://github.com/drakulavich/kesha-voice-kit/issues/1828)). If every phrase matters, compare with `--asr parakeet`.

```bash
kesha install --gigaam            # or answer Yes to GigaAM in kesha init
kesha note.ogg                    # detected as Russian, transcribed by GigaAM
kesha --lang kk call.wav          # Kazakh, without language detection
kesha --asr parakeet note.ogg     # Russian through Parakeet
```

If you only speak these languages, name the model and Kesha skips the detection: `--asr gigaam` for one file, or `KESHA_ASR=gigaam` for every `kesha <file>` and for `kesha serve`. On an Apple M5 Max that saves about 0.1 s a file. Speech in any other language then comes out as unreliable text, mostly without a warning. GigaAM tells its languages apart itself, so a `--lang` of its twelve does not change the text; any other is an error.

`KESHA_ASR` takes what `--asr` takes (`parakeet`, `cohere`, `gigaam`), and `--asr` outranks it. `KESHA_ASR= kesha note.ogg` picks the model by language for one run.

## Text-to-speech

Mostly Cyrillic text gets the Russian voice on every platform (`ru-giga-m01`; `E_MODEL_MISSING` until `kesha install --tts ru`). On macOS, Kesha auto-picks a voice for other text from its language; pass `--voice <id>` to choose. On Linux and Windows, for other languages, pass `--lang <code>` for the language's default voice or `--voice <id>` for a specific one. Run `kesha say --list-voices` to see the installed voices; `kesha install --tts <lang>` adds a language. Full voice catalogue and SSML details: [tts.md](tts.md).

TTS models are installed per-language via `kesha install --tts <codes>`. Bare `--tts` defaults to English only. Re-running adds to what is installed. `kesha init` presents a multi-select of available languages.

```bash
kesha install --tts              # English only (~326 MB on Linux/Windows, ~105 MB on Apple Silicon)
kesha install --tts en ru        # add Russian (~280 MB)
kesha install --tts es fr it pt  # Romance languages (all platforms)
```

Languages marked **darwin-arm64** below require a darwin-arm64 engine build (FluidAudio ANE); requesting them on other platforms is a hard error.

| # | Language | Code | | Engine (voice prefix) | Platform | Notes |
|---:|----------|------|---|------------------------|----------|-------|
| 1 | English | `en` | 🇬🇧 | Kokoro (`en-*`) | all | default `en-am_michael` |
| 2 | Russian | `ru` | 🇷🇺 | GigaEdge (`ru-*`) | all | default `ru-giga-m01`, also `ru-giga-f01` |
| 3 | Spanish | `es` | 🇪🇸 | Kokoro (`es-*`) | all | FluidAudio CoreML on darwin-arm64, CharsiuG2P ONNX elsewhere |
| 4 | French | `fr` | 🇫🇷 | Kokoro (`fr-*`) | all | female voice only (`fr-ff_siwis`) |
| 5 | Italian | `it` | 🇮🇹 | Kokoro (`it-*`) | all | FluidAudio CoreML on darwin-arm64, CharsiuG2P ONNX elsewhere |
| 6 | Portuguese | `pt` | 🇧🇷 | Kokoro (`pt-*`) | all | Brazilian (`pt-pm_alex`) |
| 7 | Hindi | `hi` | 🇮🇳 | Kokoro (`hi-*`) | darwin-arm64 | Kokoro reads romanized (Latin) input only; text that is mostly Devanagari is refused with `E_SCRIPT_UNSUPPORTED` ([#492](https://github.com/drakulavich/kesha-voice-kit/issues/492)) |
| 8 | Japanese | `ja` | 🇯🇵 | Kokoro (`ja-*`) | darwin-arm64 | Kokoro reads romaji (Latin) input only; text that is mostly kana/kanji is refused with `E_SCRIPT_UNSUPPORTED` ([#492](https://github.com/drakulavich/kesha-voice-kit/issues/492)) |
| 9 | Chinese | `zh` | 🇨🇳 | Kokoro (`zh-*`) | darwin-arm64 | native Han supported through FluidAudio's Mandarin KokoroAne variant |

On Linux/Windows, text-to-speech covers English (Kokoro ONNX), Russian (GigaEdge), and the Romance languages es/fr/it/pt (CharsiuG2P ONNX). The FluidAudio Kokoro voices for hi/ja/zh are darwin-arm64 only, so `--lang hi`, `ja` or `zh` there fails with `E_VOICE_UNKNOWN`, as a language without any voice does everywhere, and native Devanagari or kana/kanji without `--lang` falls to the default English voice and is refused with `E_SCRIPT_UNSUPPORTED`.

## Audio language detection (107)

SpeechBrain ECAPA-TDNN identifies the spoken language of audio across 107 languages — broader than the ASR set above. Full list: [speechbrain/lang-id-voxlingua107-ecapa](https://huggingface.co/speechbrain/lang-id-voxlingua107-ecapa).

Text language detection (for TTS voice routing) uses Apple's `NLLanguageRecognizer` on macOS. Off macOS, transcription falls back to a CLI-side `tinyld` guess; a guess scoring below 0.5 stays in the JSON's `textLanguage` field but does not set `lang`, and `--verbose` says so. The same 0.5 floor applies to `audioLanguage`, which backs `lang` only when no text result did; silence returns the model's prior (`nn` at about 0.27), which the floor keeps out of `lang`.
