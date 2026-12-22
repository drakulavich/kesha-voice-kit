## ADDED Requirements

### Requirement: `KESHA_ASR` is the default of `--asr`

`kesha <file>` and `kesha serve` SHALL run the speech model `KESHA_ASR` names as `--asr` would, with the same values and refusals. `--asr` outranks it. Unset or empty, the model SHALL be picked by language.

#### Scenario: Maks sets it once

- GIVEN `KESHA_ASR=gigaam` is in Maks's shell profile and GigaAM is installed
- WHEN Maks runs `kesha --json note.ogg`
- THEN the result is that of `kesha --json --asr gigaam note.ogg` except `sttTimeMs`

#### Scenario: One German file

- GIVEN `KESHA_ASR=gigaam` is set
- WHEN Maks runs `kesha --asr parakeet brief.ogg`
- THEN the Transcription runs on Parakeet

#### Scenario: An unknown model name in the variable

- GIVEN `KESHA_ASR=whisper` is set
- WHEN Ira runs `kesha note.ogg`, or `kesha serve`
- THEN stderr names `KESHA_ASR` and the accepted values, with error code `E_INVALID_ARG`
- AND the process exits 2

> *Technical Note — one function in `src/asr-routing.ts` (design D1), called from `src/cli/main.ts` and `src/cli/serve.ts`.*

## MODIFIED Requirements

### Requirement: `--asr` forces the ASR model

The CLI SHALL accept `--asr parakeet`, `--asr cohere` and `--asr gigaam`; any other value is a usage error. The named model SHALL run without Audio language detection to pick it. Cohere SHALL run any of its 14 languages, including the nine it shares with Parakeet (de, el, en, es, fr, it, nl, pl, pt). Cohere without `--lang`, and GigaAM always, SHALL detect the language themselves. GigaAM SHALL refuse `--speakers`.

#### Scenario: Sona prefers Cohere for English

- GIVEN Cohere is installed and `talk.wav` holds English speech
- WHEN Sona runs `kesha --asr cohere talk.wav`
- THEN the Transcription runs on Cohere
- AND the process exits 0

#### Scenario: Ira forces Cohere on a language it lacks

- WHEN Ira runs `kesha --asr cohere --lang ru note.ogg`
- THEN stderr names `ru` as a language Cohere does not transcribe, with error code `E_INVALID_ARG`
- AND the process exits 2 before any model loads

#### Scenario: Cohere is forced but not installed

- GIVEN Cohere is not installed on darwin-arm64
- WHEN Maks runs `kesha --asr cohere memo.ogg`
- THEN the error code is `E_MODEL_MISSING` and the hint names `kesha install --cohere`
- AND the process exits 1

#### Scenario: Cohere is forced on Linux

- GIVEN Ira runs on Linux
- WHEN Ira runs `kesha --asr cohere memo.ogg`
- THEN the error code is `E_UNSUPPORTED_PLATFORM`
- AND the process exits 1

#### Scenario: An unknown model name

- WHEN Ira runs `kesha --asr whisper memo.ogg`
- THEN stderr names the accepted values `parakeet`, `cohere` and `gigaam`, with error code `E_INVALID_ARG`
- AND the process exits 2

#### Scenario: Maks only speaks Russian

- GIVEN GigaAM is installed and `note.ogg` holds Russian speech
- WHEN Maks runs `kesha --json --asr gigaam note.ogg`
- THEN the text is the one GigaAM gives after Audio language detection
- AND the result holds `"asr": {"model": "gigaam", "reason": "asked"}`

#### Scenario: GigaAM is named but not installed

- GIVEN a file of GigaAM or of the VAD model is missing
- WHEN Ira runs `kesha --asr gigaam note.ogg`
- THEN the error code is `E_MODEL_MISSING` and the message names `kesha install --gigaam`
- AND the process exits 1

#### Scenario: Speaker labels with GigaAM

- GIVEN GigaAM and diarization are installed on an Apple Silicon Mac
- WHEN Sona runs `kesha --json --speakers --asr gigaam call.wav`
- THEN the error code is `E_INVALID_ARG`, and the hint names `--asr parakeet`
- AND the process exits 2 before any model loads

> *Technical Note — the value check: `resolveAsr` in `src/asr-routing.ts`;
> the platform check: `src/transcribe.ts::transcribeWithSegments`; the language check, the `--speakers` check and `E_MODEL_MISSING`: `route` in
> `rust/src/cli/transcribe.rs`, which holds the list of Cohere's languages from
> the model card.*
