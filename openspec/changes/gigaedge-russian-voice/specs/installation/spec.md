## ADDED Requirements

### Requirement: An install removes the Vosk voice model

`kesha install` of an Engine with the GigaEdge voice SHALL delete the `models/vosk-ru` directory from the Model
cache before it downloads anything, and SHALL print the freed size. When Russian was not requested, the line
SHALL also name `kesha install --tts ru`. A failed deletion SHALL warn and let the install go on.

#### Scenario: Maks upgrades and asks for Russian

- GIVEN the Model cache holds the Vosk files (~937 MB)
- WHEN Maks runs `kesha install --tts ru`
- THEN the Vosk files are gone before the first byte of the new voice is downloaded
- AND the process exits 0 with the GigaEdge files in the Model cache

#### Scenario: Maks upgrades without asking for Russian

- GIVEN the Model cache holds the Vosk files
- WHEN Maks runs `kesha install`
- THEN the Vosk files are deleted, and stderr names the freed size and `kesha install --tts ru`

#### Scenario: Ira installs an older Engine

- GIVEN the Model cache holds the Vosk files
- WHEN Ira runs `kesha install --engine-version 2.10.0`
- THEN the Vosk files stay, because that Engine speaks Russian with them

#### Scenario: The download fails after the removal

- GIVEN the Vosk files were just deleted
- WHEN the download of the GigaEdge files fails
- THEN the install exits nonzero, and `kesha say --voice ru-giga-m01` fails with `E_MODEL_MISSING` naming `kesha install --tts ru`
- AND on a Mac, Russian with no `--voice` speaks through Milena

> *Technical Note — the same shape as `src/engine-install.ts::removeUnusedAsrEncoder` (#1757), gated on the Engine version.*

## MODIFIED Requirements

### Requirement: TTS install is opt-in and requires `--tts`

The CLI SHALL install TTS models only when `--tts` is passed: bare `--tts` installs
English only and `--tts <lang>…` the listed languages. Language codes given without
`--tts` SHALL fail with `error [E_INVALID_ARG]: …` and exit 2 explaining the required
flag. Unsupported language codes SHALL fail the same way, listing the supported set,
before any download, even under `--plan`. ONNX builds support `en`, `es`,
`fr`, `it`, `pt`, `ru`; darwin-arm64 adds `hi`, `ja`, `zh`. Installs SHALL be additive, the Vosk removal aside.

#### Scenario: Ira installs English TTS

- WHEN Ira runs `kesha install --tts`
- THEN the Kokoro-82M model graph (~326 MB) and the `am_michael` voice file are
  downloaded
- AND the process exits 0

#### Scenario: Maks installs English and Russian TTS

- WHEN Maks runs `kesha install --tts en ru`
- THEN Kokoro files for English (~326 MB) and GigaEdge files for Russian (~280 MB) are
  downloaded
- AND the process exits 0

#### Scenario: Unsupported language code

- GIVEN the machine is linux-x64 (ONNX build)
- WHEN Ira runs `kesha install --tts zh`
- THEN stderr reads `error [E_INVALID_ARG]: Unsupported TTS language(s): zh. …` listing the supported languages for this platform
- AND the process exits 2

#### Scenario: Language codes without the flag

- WHEN Ira runs `kesha install ru`
- THEN stderr reads `error [E_INVALID_ARG]: Language codes (ru) require the --tts flag, …`
- AND the process exits 2 and nothing is downloaded

#### Scenario: Unsupported language code under --plan

- WHEN Maks runs `kesha install --plan --tts xx`
- THEN the same coded line is printed and the process exits 2 with an empty stdout

#### Scenario: Adding Russian keeps English in place

- GIVEN English TTS is already installed
- WHEN Maks runs `kesha install --tts ru`
- THEN the GigaEdge Russian files are downloaded
- AND the English Kokoro files are left in place
- AND the process exits 0

> *Technical Note — the positional-code error uses `E_INVALID_ARG` and exit 2 because
> that is the usage class every other argument error shares. "ONNX builds" covers
> linux-x64 and macOS ONNX. Sources: `src/cli/install.ts::resolveTtsLangs`,
> `src/install-plan.ts` (KOKORO_GRAPH_FILE ~325 MB, per-language KOKORO_VOICE_FILES
> ~522 KB each, the GigaEdge list ~280 MB total, G2P_CHARSIU_FILES ~100 MB for es/fr/it/pt
> on ONNX). Supported language list comes from `getEngineCapabilities()` when the
> Engine is already installed; when it is not, `src/cli/install.ts::installableTtsLangs`
> supplies the platform's static set — `["en", "es", "fr", "it", "pt", "ru"]` plus
> `hi`, `ja`, `zh` on darwin-arm64 — so a bad code is rejected before anything downloads.
> The Engine re-validates authoritatively at download time.*

### Requirement: On darwin-arm64, `--tts` stages FluidAudio's Kokoro assets outside the Model cache

On darwin-arm64 `kesha install --tts` SHALL stage every asset first synthesis
would otherwise fetch, verified against the same Pinned hashes as any other
model, into the directories FluidAudio's CoreML/ANE bundles read from rather than
the Model cache. Staging SHALL be additive and idempotent: an asset already
present and matching its Pinned hash is not downloaded again. Russian is
unaffected; GigaEdge installs into the Model cache on every platform.

#### Scenario: Maks installs Mandarin TTS on Apple Silicon

- GIVEN the machine is darwin-arm64
- WHEN Maks runs `kesha install --tts zh`
- THEN the Mandarin ANE bundle, the `zh` voice packs, and the pinyin
  dictionaries are downloaded, hash-verified, and staged into FluidAudio's
  Mandarin bundle directory
- AND the process exits 0
- AND a later `kesha say --voice zh-zm_050` synthesizes without downloading
  anything

#### Scenario: Ira installs Spanish TTS on Apple Silicon

- GIVEN the machine is darwin-arm64
- WHEN Ira runs `kesha install --tts es`
- THEN the English ANE model chain with its vocab and bundled voice pack, the `es`
  voice pack, and the shared BART G2P bundle with the Misaki lexicon are downloaded,
  hash-verified, and staged into FluidAudio's directories
- AND the process exits 0
- AND the same asset set is staged for any of `en`, `es`, `fr`, `hi`, `it`, `ja`, `pt`,
  with the requested languages' voice packs

#### Scenario: A second language install leaves the first in place

- GIVEN `kesha install --tts en` has already staged the English chain
- WHEN Maks runs `kesha install --tts zh`
- THEN the English assets are left in place and the Mandarin ones are added
- AND the process exits 0

#### Scenario: Russian-only install stages nothing into FluidAudio

- GIVEN the machine is darwin-arm64
- WHEN Ira runs `kesha install --tts ru`
- THEN the GigaEdge files land in the Model cache
- AND no FluidAudio Kokoro asset is downloaded or staged

> *Technical Note — sources: `rust/src/models/download.rs::download_tts` calls
> `stage_fluidaudio_kokoro_assets` (manifests `ANE_EN_FILES`,
> `KOKORO_G2P_FILES`, `ANE_ZH_FILES`, `ANE_ZH_G2P_ASSETS`; the English variant
> serves `ANE_ENGLISH_VARIANT_LANGS` = en/es/fr/hi/it/ja/pt) and
> `stage_ane_kokoro_voices` (`ANE_KOKORO_VOICES`, #475), both under
> `cfg(all(system_kokoro, macos, aarch64))`. Directories:
> `fluidaudio_ane_kokoro_dir()` and `fluidaudio_ane_zh_kokoro_dir()`, which sit
> under `fluidaudio_kokoro_location()`, and `fluidaudio_kokoro_g2p_dir()`,
> pinned because `G2PModel.shared` resolves it itself (fluidaudio-rs 4e488d7,
> still true at upstream 0.15.7). `ANE_ZH_FILES` carries `g2pw/g2pw.mlmodelc`
> because upstream's `requiredModelsZh` checks the whole set before loading
> anything, even though the disambiguator cannot activate at this pin.
> `--plan` and `kesha doctor` preview only the English ANE chain and the
> shared G2P set, via `src/kokoro-ane.ts::kokoroAneComponents`; the Mandarin
> bundle is excluded there on purpose, since `--tts zh` is a separate opt-in
> and its bytes already appear under the cache report's Kokoro ANE root
> (#823, #828, #831). The non-Russian voices on darwin-arm64 are served by
> FluidAudio's CoreML/ANE bundles, which upstream reads from directories of its
> own choosing, which is why staging targets those directories.*

### Requirement: `--plan` shows the download plan without changing local state

The CLI SHALL print a human-readable Install plan when `--plan` is passed, listing all
components with their sizes, cache status (cached / needed / refresh), source, and the
expected network bytes for the current run, then warm-up steps and the equivalent
`kesha install …` command. No files SHALL be downloaded or modified. On darwin-arm64 the
FluidAudio Kokoro ANE chain, the shared G2P bundle and each requested language's voice
pack SHALL appear as components sized from the pinned manifest.

#### Scenario: Ira previews a fresh install

- GIVEN no Engine or models are installed
- WHEN Ira runs `kesha install --plan`
- THEN the plan lists Engine, ASR, and lang-id components with sizes, all marked
  `needed`
- AND states `Expected Kesha-managed network for this run` in bytes
- AND ends with `Run: kesha install`
- AND the process exits 0 with no downloads having occurred

#### Scenario: Plan for an Engine release the CLI does not pin

- WHEN Ira runs `kesha install --plan --engine-version 9.9.9-alpha.1`
- THEN the Engine component reads `size unknown`
- AND the totals name it under `Not counted (size unknown)`

#### Scenario: Plan with TTS and VAD

- WHEN Maks runs `kesha install --plan --tts en ru --vad`
- THEN the plan additionally lists TTS Kokoro, TTS GigaEdge RU, and VAD Silero components
- AND already-cached components are marked `cached`

#### Scenario: Plan for a FluidAudio language that is not staged

- GIVEN darwin-arm64 with English staged and Spanish not
- WHEN Ira runs `kesha install --plan --tts es`
- THEN the plan lists the Spanish voice pack as `needed` with its size
- AND `Expected Kesha-managed network for this run` is that size, not `0 B`

#### Scenario: Plan for a FluidAudio language already staged

- WHEN Ira runs `kesha install --plan --tts en` on the same machine
- THEN the ANE chain and the English pack are marked `cached`
- AND the expected network total is `0 B`

> *Technical Note — sources: `src/install-plan.ts::renderInstallPlan`. The plan is
> rendered entirely client-side from pinned sizes; no network access is required.
> Engine and Sidecar sizes: `src/install-plan.ts::releaseAssetSize`, from the pin
> `.github/scripts/engine-pin.ts::buildEnginePin` injects (openspec unified-release D1).
> Key totals: cold-cache ASR + lang-id ~2.6 GB; VAD ~2.3 MB; Diarize ~245 MB;
> TTS English only ~326 MB; TTS English + Russian ~606 MB. Sizing FluidAudio components
> from the manifest is what makes `--tts <lang>` for an unstaged pack state the bytes it
> will fetch while a staged one counts as cached.*
