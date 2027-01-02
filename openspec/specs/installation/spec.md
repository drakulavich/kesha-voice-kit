# Installation Specification

## Purpose

Installation is how Kesha acquires the Engine binary and all models. `kesha install`
downloads and verifies them explicitly; `kesha init` guides a first-time user through
the same process interactively. Nothing ever downloads automatically — every other
command fails with an actionable hint if a required component is missing. This is the
path Ira relies on in CI pipelines (reproducible, hash-verified, no surprises) and the
path Maks follows when setting up a new machine.

## Non-Goals

- No automatic downloads during transcription, TTS, or any other command
  (Never-auto-download rule). Missing components fail with a `kesha install` hint.
- `kesha install` does not manage the Bun/npm CLI package itself — use
  `bun add -g @drakulavich/kesha-voice-kit` for that.
- No model pruning or cleanup of previously installed optional components, except the
  Vosk files that installing the Russian voice replaces, the model of the removed
  speaker labels, and the copies macOS compiled from Core ML models. No installed
  model is removed with those copies.

## Requirements

### Requirement: Only `kesha install` downloads the Engine and models

The CLI SHALL download the Engine binary and ASR/lang-id models only when `kesha install`
(or `kesha init` leading to an install) is explicitly invoked. Every other command
(`kesha`, `kesha say`, `kesha doctor`, etc.) SHALL fail immediately with an actionable
error message telling the user to run `kesha install` when a required component is
missing.

#### Scenario: Ira runs transcription before installing

- GIVEN no Engine binary is present in the Model cache
- WHEN Ira runs `kesha standup.ogg`
- THEN the CLI prints an error naming the missing component and including a
  `kesha install` hint to stderr
- AND the process exits 1 without attempting a download

#### Scenario: Maks installs for the first time

- GIVEN no Engine is installed
- WHEN Maks runs `kesha install`
- THEN the Engine binary and required ASR/lang-id models are downloaded and verified
- AND the process exits 0
- AND subsequent `kesha audio.ogg` invocations succeed

> *Technical Note — sources: `src/engine-install.ts::installEngine`,
> `src/cli/install.ts::performInstall`. The Engine binary is fetched from
> `https://github.com/drakulavich/kesha-voice-kit/releases/download/v<version>/<asset>`.
> The version is `package.json#kesha.engine.version`, injected at publish, or
> `package.json#version` in a source checkout (`src/package-info.ts::resolveEngine`). Required models are
> installed by delegating `kesha-engine install` to the Rust binary after the binary
> download completes.*

### Requirement: Backend selection is mutex and platform-validated

The CLI SHALL accept `--coreml` and `--onnx` flags to override the auto-detected
backend. Passing both SHALL fail immediately with `E_INVALID_ARG` and exit 2. Requesting a backend that
does not match the platform's release Engine (e.g. `--coreml` on Linux) SHALL also
fail with `E_INVALID_ARG` and exit 2 before any download.

Auto-detection defaults: darwin-arm64 → CoreML; linux-x64 → ONNX; win32-x64 → ONNX. Any
other platform is unsupported and fails.

#### Scenario: Both flags given

- WHEN Ira runs `kesha install --coreml --onnx`
- THEN the CLI prints `error [E_INVALID_ARG]: Choose only one backend: "--coreml" or "--onnx".` to stderr
- AND the process exits 2 without downloading anything

#### Scenario: Wrong backend for platform

- GIVEN the machine is linux-x64 (ONNX release)
- WHEN Ira runs `kesha install --coreml`
- THEN the CLI prints `error [E_INVALID_ARG]: Requested backend "coreml" is not available on this platform; the release engine uses "onnx".` to stderr
- AND the process exits 2 without downloading anything

#### Scenario: Auto-detection on darwin-arm64

- GIVEN the machine is darwin-arm64 and `--coreml`/`--onnx` are not passed
- WHEN Maks runs `kesha install`
- THEN the CoreML Engine binary is downloaded
- AND no backend error is emitted

#### Scenario: Auto-detection on win32-x64

- GIVEN the machine is win32-x64 and `--coreml`/`--onnx` are not passed
- WHEN Ira runs `kesha install` on a Windows build agent
- THEN the ONNX Engine binary is downloaded
- AND no backend error is emitted

#### Scenario: CoreML requested on Windows

- GIVEN the machine is win32-x64
- WHEN Ira runs `kesha install --coreml`
- THEN the CLI prints `error [E_INVALID_ARG]: Requested backend "coreml" is not available on this platform; the release engine uses "onnx".` to stderr
- AND the process exits 2 without downloading anything

> *Technical Note — sources: `src/cli/install.ts::resolveBackendFlag`,
> `src/cli/install.ts::defaultBackendForPlatform` (darwin-arm64 → `coreml`, linux-x64 and
> win32-x64 → `onnx`), `src/engine-install.ts::validateInstallRequest` (post-download
> backend mismatch check against the describe document's `backend`, #1165). The
> pre-flight in `performInstall` only engages when the platform backend is defined, so
> an unshipped platform defers to the post-download check.*

### Requirement: Windows x64 installs the released ONNX Engine

`kesha install` on win32-x64 SHALL download the published Windows Engine asset, install
it at a path the CLI can spawn, and complete the same install flow as linux-x64, with no
platform-specific refusal. The Install plan SHALL describe that platform in the same
terms it uses for the platforms it installs on. Windows receives the ONNX capability set;
CoreML and Language detection (text) SHALL keep failing there with their existing platform errors.

#### Scenario: Installing on a Windows build agent

- GIVEN the machine is win32-x64 with no Engine in the Model cache
- AND `KESHA_ENGINE_BIN` is not set, so the download path is the one under test
- WHEN Ira runs `kesha install --tts en`
- THEN the Windows Engine binary and the requested TTS models are downloaded
- AND the installed binary is spawnable at the path the CLI resolves
- AND `kesha say "hello"` writes a playable WAV

#### Scenario: Requesting a macOS-only capability on Windows

- GIVEN the machine is win32-x64 with the Engine installed
- WHEN Ira runs `kesha install --cohere`
- THEN the CLI prints an error stating `--cohere` requires darwin-arm64
- AND the process exits 1

#### Scenario: Previewing the install before downloading

- GIVEN the machine is win32-x64
- WHEN Ira runs `kesha install --plan`
- THEN the plan lists the Windows Engine asset with its size and cache status
- AND the plan contains no statement that the platform is blocked

> *Technical Note — sources: `src/engine-install.ts::getEngineBinaryName`,
> `src/engine-install.ts::fetchEngineBinary` (its only caller — reached from
> `installEngine` only when the cached-version check fails), `src/paths.ts::defaultEngineBinPath`
> (`.exe` on win32), `src/install-plan.ts::buildEngineComponent`. Built by
> the `build` job of `.github/workflows/release.yml` from the `portable` profile; issue #216's MSVC link
> failure came from the previous Russian runtime; the current one is C++20 compiled with MSVC.
> The ONNX capability set is Transcription, Language detection (audio), VAD, and TTS
> through the Kokoro, GigaEdge, and CharsiuG2P TTS engines. The plan's wording matters
> because a reader must never be told a platform is blocked while the same output lists
> its Engine asset and size. The release asset is a PE, so the installed binary keeps its
> `.exe` suffix rather than the extensionless name used on POSIX platforms.*

### Requirement: Every shipped platform is verified end to end before release

The release pipeline SHALL verify that each stable-Channel platform's built Engine asset performs real synthesis and real Transcription before the release is created, and SHALL refuse to create the release when any platform fails. A platform whose Engine ships without that verification SHALL be documented as unverified. A successful `kesha install` SHALL NOT by itself count as verification. Alpha Engine assets SHALL NOT be presented as verified or change the platform support matrix.

#### Scenario: Smoke on the built asset

- GIVEN the release workflow built the Engine for a platform
- WHEN the smoke job runs on that platform
- THEN it runs `describe`, synthesises through `kesha say`, transcribes the result back
- AND only then does the release job create the GitHub release

#### Scenario: One platform fails the smoke

- GIVEN the linux-x64 asset cannot synthesise
- WHEN the smoke job reports it
- THEN no GitHub release is created and nothing is published
- AND the run names the failing platform

#### Scenario: Engine builds but cannot synthesise

- GIVEN a platform's Engine compiles and its unit tests pass
- AND its synthesis smoke fails
- WHEN Ira consults the platform matrix
- THEN that platform is not presented as supported

#### Scenario: An alpha Engine does not change the support matrix

- GIVEN an Engine alpha is published for a platform
- WHEN Ira consults the platform matrix
- THEN the matrix reflects the stable Channel only
- AND the alpha is not counted as evidence that the platform is supported

#### Scenario: Alpha Engine assets do not gate stable lanes

- GIVEN an Engine alpha has been published more recently than the newest stable Engine
- WHEN a lane that downloads the published Engine runs on an unrelated pull request
- THEN it resolves the stable Engine
- AND the alpha does not affect that lane's outcome

> *Technical Note — verification downloads the just-built asset as a workflow artifact and runs `describe`, `kesha say` and a transcription of the result. A successful `kesha install` does not count because the install-time ASR warm-up is non-fatal by design. Sources: `.github/workflows/release.yml::build` (every row runs `describe`; linux-x64 and windows-x64 synthesise and transcribe back before upload), `.github/workflows/release.yml::roundtrip-smoke` (`.github/scripts/release-install-smoke.sh::run_artifact`: version, `describe`, ASR warm-up, a fixture transcript, a synthesis round trip) and `.github/workflows/release.yml::darwin-synthesis-smoke` (Kokoro; hosted macOS runners have no Neural Engine, so darwin-arm64 is documented as unverified for Transcription, #678, #742). Two earlier scenarios were retired because verification moved ahead of publication: "Smoke on the published asset" and "Warm-up fails but install reports success" described a cold install of an already-published asset.*

### Requirement: Linux packages ship only from a release that publishes the same CLI version

A `.deb` or `.rpm` SHALL be published only by the stable release whose version it carries, and that release SHALL publish the same version to npm in the same run; a run that attaches the packages without publishing that version SHALL fail rather than ship a package naming a CLI version Ira cannot otherwise install. The packaged version is `package.json#version` at the tag, so the release SHALL refuse a tag whose version differs from it. Prerelease tags SHALL ship no packages.

#### Scenario: Maks installs the CLI from apt

- GIVEN a stable tag `vX.Y.Z` is pushed
- WHEN the release workflow runs
- THEN that release carries the `.deb` and the `.rpm`, listed with the Engine assets in its one `SHA256SUMS`
- AND it publishes `X.Y.Z` to npm in the same run
- AND `X.Y.Z` is the version `package.json` carries at that tag

#### Scenario: The tag names a version the commit does not carry

- GIVEN a tag whose version differs from `package.json#version` at that tag
- WHEN the release workflow classifies it
- THEN it fails before building, naming both versions
- AND no package and no GitHub release is produced

#### Scenario: A Prerelease tag is pushed

- GIVEN a tag on the beta or alpha Channel
- WHEN the release workflow runs
- THEN the packages job is skipped and says why

> *Technical Note — sources: `.github/workflows/release.yml::packages` builds through `.github/actions/linux-packages/action.yml` on the stable Channel before `assemble`, because an immutable release refuses assets after publication; `.github/scripts/release-manifest.mjs::buildManifest` names them and the one `SHA256SUMS` lists them; `.github/scripts/check-workflows.ts::requireReleaseJobOrder` keeps npm downstream of the release that carries them. The earlier scenario "An engine release is cut" was retired: every stable tag now publishes both artifacts.*

### Requirement: TTS install is opt-in and requires `--tts`

The CLI SHALL install TTS models only when `--tts` is passed: bare `--tts` installs
English only and `--tts <lang>…` the listed languages. Language codes given without
`--tts` SHALL fail with `error [E_INVALID_ARG]: …` and exit 2 explaining the required
flag. Unsupported language codes SHALL fail the same way, listing the supported set,
before any download, even under `--plan`. ONNX builds support `en`, `es`,
`fr`, `it`, `pt`, `ru`; darwin-arm64 adds `hi`, `ja`, `zh`. Installs SHALL be additive.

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
> on ONNX). The supported language list is the platform's static set from
> `src/cli/install.ts::installableTtsLangs` — `["en", "es", "fr", "it", "pt", "ru"]` plus
> `hi`, `ja`, `zh` on darwin-arm64 — so a bad code is rejected before anything downloads.
> Only an Engine named by `KESHA_ENGINE_BIN` is asked for its own list (`getEngineCapabilities()`):
> the Nix build for darwin-arm64 is an ONNX build without `hi`, `ja`, `zh`.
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

### Requirement: Staged FluidAudio Kokoro assets land where upstream reads them

On darwin-arm64 the staged ANE chain and Mandarin bundle SHALL follow whichever
models root the Engine points FluidAudio at, so relocating the root relocates
them, and the shared G2P assets SHALL be staged to the fixed path upstream's
singleton resolves for itself, which no models root can move.

#### Scenario: Ira installs English TTS into a relocated Model cache

- GIVEN the machine is darwin-arm64 with no Kokoro ANE bundle under FluidAudio's own
  default directory
- AND `KESHA_CACHE_DIR=/Volumes/ci/kesha`
- WHEN Ira runs `kesha install --tts en`
- THEN the English ANE chain is staged under `/Volumes/ci/kesha/fluidaudio`
- AND the shared BART G2P bundle and the Misaki lexicon are staged under
  `~/.cache/fluidaudio/Models/kokoro`
- AND the process exits 0

#### Scenario: Maks moves the Model cache after staging English

- GIVEN English TTS is staged under the Model cache, no Kokoro ANE bundle exists under
  FluidAudio's own default directory, and the shared G2P assets sit at their fixed path
- WHEN Maks points `KESHA_CACHE_DIR` at a new directory and runs `kesha install --tts en`
- THEN the English ANE chain is staged under the new models root
- AND the shared G2P assets stay at their fixed path and are not downloaded again

> *Technical Note — sources: `rust/src/models/paths.rs::fluidaudio_location` (a legacy
> directory that already holds the bundle is kept; otherwise the root is
> `fluidaudio_models_root()`, `<Model cache>/fluidaudio`) and
> `rust/src/models/paths.rs::fluidaudio_kokoro_g2p_dir` (`G2PModel.shared` resolves
> `~/.cache/fluidaudio/Models/kokoro` itself, fluidaudio-rs 4e488d7, still true at
> upstream 0.15.7; staging elsewhere leaves English synthesis failing with
> `G2PModelError.vocabLoadFailed`).*

### Requirement: VAD install is an opt-in flag

The CLI SHALL install the Silero VAD model only when `--vad` or
`--gigaam` is passed (~2.3 MB).

#### Scenario: Ira installs VAD for long-audio CI jobs

- WHEN Ira runs `kesha install --vad`
- THEN the Silero VAD model (~2.3 MB) is downloaded to the Model cache
- AND the process exits 0

> *Technical Note — sources: `src/cli/install.ts::performInstall`,
> `rust/src/cli/install.rs::run`, `src/install-plan.ts` (VAD_FILES ~2.3 MB).*

### Requirement: Every model file has a Pinned hash; mismatches are rejected, not cached

The Engine SHALL verify every downloaded model file against its Pinned hash, whether or
not `KESHA_MODEL_MIRROR` is active. A mismatching file SHALL be deleted, SHALL NOT be
left in the Model cache, and the install SHALL fail with an error. The Model mirror
SHALL rewrite only HuggingFace model download URLs, never GitHub release asset URLs
(Engine binary, Sidecars), and SHALL be announced by a banner on stderr before any
download begins.

#### Scenario: Corrupted download is rejected

- GIVEN `KESHA_MODEL_MIRROR` points to a mirror that serves a modified model file
- WHEN Ira runs `kesha install`
- THEN the install fails with an error indicating the hash mismatch
- AND no corrupted file remains in the Model cache

#### Scenario: Mirror banner is shown

- GIVEN `KESHA_MODEL_MIRROR=https://mirror.example.com/models`
- WHEN Maks runs `kesha install`
- THEN a banner noting the active mirror is printed to stderr before downloads begin
- AND all HuggingFace model URLs are rewritten to use the mirror base
- AND the Engine binary URL is not rewritten

> *Technical Note — sources: `rust/src/models/manifest.rs` (SHA-256 per `ModelFile` entry,
> `download_verified` function, `init_mirror_logging`, `model_mirror()`).
> Error code `E_CACHE_CORRUPT` is used when a cached file fails hash verification.*

### Requirement: An install names the Model mirror without its credentials

The banner and the download errors SHALL name the Model mirror without the user name, password and query of its URL.
The requests SHALL still carry them. A mirror URL that cannot be parsed, whose port is not a port number, or that
has an `@` anywhere past its host, SHALL NOT be printed.

#### Scenario: The mirror URL carries a password

- GIVEN `KESHA_MODEL_MIRROR=https://user:pass@mirror.example.com/models`, and the mirror lacks a model file
- WHEN Maks runs `kesha install`
- THEN the banner reads `Model mirror active: https://mirror.example.com/models`
- AND the error names the file's URL on `https://mirror.example.com/models`
- AND neither `user` nor `pass` is printed

#### Scenario: The password should have been escaped

- GIVEN `KESHA_MODEL_MIRROR=https://user:p/ss@mirror.example.com/models`, or `https://to/ken@mirror.example.com/models`
- WHEN Maks runs `kesha install`
- THEN the banner reads `Model mirror active: <unclear URL, not shown>`, and no part of the URL is printed

#### Scenario: The host was forgotten

- GIVEN `KESHA_MODEL_MIRROR=https://user:s3cret`
- WHEN Maks runs `kesha install`
- THEN the banner reads `Model mirror active: <unclear URL, not shown>`, because a password stands where the port should

#### Scenario: The mirror's path has an `@`

- GIVEN `KESHA_MODEL_MIRROR=https://mirror.example.com/npm/@kesha/models`
- WHEN Maks runs `kesha install`
- THEN the banner reads `Model mirror active: <unclear URL, not shown>`, because such an `@` can also end a password
- AND the files are requested from that mirror

> *Technical Note — `rust/src/models/download.rs::without_credentials`.*

### Requirement: Downloads land atomically and an installed Engine is verified by running it

The CLI SHALL stream every download into a staging file beside its destination and rename
it into place only once complete; a failed or interrupted download SHALL leave the
previous file untouched, or no file when there was none. `kesha install` SHALL re-download
an Engine whose Recorded Engine version matches but which cannot be spawned, and a cached
Sidecar the OS refuses to execute. A Capabilities probe that fails because the Engine
cannot be spawned SHALL NOT abort the install.

#### Scenario: Maks interrupts a download with Ctrl-C

- GIVEN `kesha install` is downloading the Engine binary
- WHEN Maks presses Ctrl-C partway through
- THEN no partial Engine binary is left at the install path
- AND a previously installed Engine binary is still intact and runnable

#### Scenario: Ira re-runs install over a corrupt Engine

- GIVEN the Engine binary is truncated but its `.version` marker names the pinned version
- WHEN Ira runs `kesha install`
- THEN the CLI reports that the installed Engine does not run and re-downloads it
- AND the command completes without surfacing an `E_ENGINE_SPAWN` failure from the
  Capabilities probe

#### Scenario: Sona runs two installs at once

- GIVEN one `kesha install` is streaming the Engine into its staging file
- WHEN Sona starts a second `kesha install` in another terminal
- THEN the second run leaves the first run's staging file alone
- AND a staging file older than 24 hours is removed instead

> *Technical Note — sources: `src/progress.ts::streamResponseToStaging` and `publishStaging` (stage to
> `<dest>.part.<pid>.<n>` — unique per call, since two concurrent calls in one process
> would share a pid — rename once verified, sweep orphans older than `STALE_STAGING_MS`),
> `src/engine-health.ts::probeExecutable`, `src/engine-install.ts::installEngine`
> (health-gated cache validity; skipped on a read-only engine directory, where nothing
> could be repaired anyway), `src/engine-install.ts::sidecarNeedsDownload`,
> `src/cli/install.ts::probeCapabilitiesForInstall` (asks only an Engine named by
> `KESHA_ENGINE_BIN`). Mirrors the staging and the
> age-gated, Unix-only orphan sweep of `rust/src/models/download.rs` (`write_verified`,
> `cleanup_orphan_staging`): Windows keeps last-write time stale while a handle is open,
> so an in-flight download there cannot be told apart from an orphan.*

### Requirement: An install checks an installed Pinned Engine before it runs it

When the installed Engine records the Pinned Engine version being installed, `kesha install`, `kesha init --yes` and
`install()` SHALL NOT run it, not even for its TTS languages, before its SHA-256 has matched the Pinned hash or, once
macOS signing has changed its bytes, the `<file>.signed-sha256` record made for that hash. An Engine named by
`KESHA_ENGINE_BIN` is the user's own build, which no Pinned hash describes: it SHALL still be asked for its TTS languages
before any download.

#### Scenario: Ira installs over an altered Engine

- GIVEN the installed Engine records the pinned version, and its file was replaced by another program, which matches
  neither the Pinned hash nor the signing record
- WHEN Ira runs `kesha install --tts ru`
- THEN the CLI warns that the Engine does not match its pinned SHA-256, and downloads and installs a verified copy
- AND the other program is never run

#### Scenario: The altered Engine is in a read-only directory

- GIVEN the same altered Engine in a directory Ira cannot write
- WHEN Ira runs `kesha install`
- THEN the process exits 1 with `E_CACHE_CORRUPT`
- AND the other program stays in place and is never run

#### Scenario: Maks names his own Engine

- GIVEN `KESHA_ENGINE_BIN` names an ONNX Engine on an Apple Silicon Mac, as the Nix build does
- WHEN Maks runs `kesha install --tts ja`, with or without `--plan`
- THEN the process exits 2 with `E_INVALID_ARG`, listing the languages that Engine names
- AND nothing is downloaded

> *Technical Note — sources: `src/cli/install.ts::probeCapabilitiesForInstall` (the only question before the check),
> `src/engine-install.ts::installLockedEngine` and `verifyCachedAsset` (the check of `checkCachedAsset`, then the repair).
> A cached Engine of another release (`--engine-version`), and any Engine of a source checkout, which carries no pins, is not hashed again: its download was.*

### Requirement: The plan and the language picker check an installed Pinned Engine before they run it

`kesha install --plan`, the plan of `kesha init` and its TTS language picker SHALL NOT run an installed Engine that
records the Pinned Engine version and matches neither the Pinned hash nor its signing record. The plan SHALL count such an
Engine, and on darwin-arm64 its Sidecar, as downloads, and the picker SHALL offer the languages of the platform. Neither
changes a file.

#### Scenario: Ira plans over an altered Engine

- GIVEN an Apple Silicon Mac whose installed Engine records the pinned version, and its file was replaced by another
  program, which matches neither the Pinned hash nor the signing record
- WHEN Ira runs `kesha install --plan`, with or without `--tts ru`
- THEN the process exits 0, the Engine and its Sidecar are marked `needed`, and
  `Expected Kesha-managed network for this run` counts both
- AND the other program is never run and stays in place

#### Scenario: Ira picks languages over an altered Engine

- GIVEN the same altered Engine
- WHEN Ira runs `kesha init` in a terminal
- THEN the TTS language picker offers the languages of her platform
- AND neither the picker nor the plan after it runs the other program

#### Scenario: Maks plans over an Engine macOS signed again

- GIVEN an installed Engine of the pinned version whose bytes macOS signing changed, and whose signing record matches
- WHEN Maks runs `kesha install --plan`
- THEN the Engine is marked `cached` and answers for the models it has

> *Technical Note — sources: `src/engine-install.ts::installedEnginePassesCheck` (the check of an install, `checkCachedAsset`,
> without its repair), `src/install-plan.ts::renderInstallPlan`, `src/cli/init.ts::promptTtsLangs`. What an install does not
> hash, they do not hash either.*

### Requirement: A failed install leaves the installed Engine and Sidecar as they were

An install that ends before the new Engine is in place, because the network is down or breaks off, the release
does not exist, or the Engine download does not match its SHA-256, SHALL leave the installed Engine binary, its
Recorded Engine version and, on darwin-arm64, the Sidecar as they were, byte for byte.

#### Scenario: Maks updates without a network

- GIVEN Engine 2.15.0 and its `kesha-textlang` are installed
- WHEN Maks runs `kesha install` for a newer Engine and the network is down
- THEN the process exits 1, and the Engine and `kesha-textlang` are the same bytes as before
- AND `kesha say "Hola, buenos días"` still detects Spanish

#### Scenario: The Engine download breaks off after the Sidecar arrived

- GIVEN the new `kesha-textlang` is downloaded and verified
- WHEN the Engine download breaks off
- THEN the installed `kesha-textlang` stays, and the new one is deleted

#### Scenario: The Engine download does not match its SHA-256

- GIVEN Engine 2.15.0 is installed and works
- WHEN Maks runs `kesha install` for a newer Engine and the downloaded binary does not match its SHA-256
- THEN the process exits 1 with `E_CACHE_CORRUPT`, and the download is deleted
- AND Engine 2.15.0 and its `kesha-textlang` stay and still run

#### Scenario: A first install downloads an Engine that does not match its SHA-256

- GIVEN no Engine is installed
- WHEN Ira runs `kesha install` and the downloaded binary does not match its SHA-256
- THEN the install fails, and neither an Engine nor a staging file is left

### Requirement: A verified Sidecar replaces the installed one once its Engine is in place

When the Sidecar of a new Engine cannot be downloaded, the installed one SHALL stay and a warning SHALL
say so. When it fails verification (the release lists no SHA-256 for it, or the download does not
match), the installed one SHALL be removed. A cached Sidecar that matches neither its Engine's pin nor
`<file>.signed-sha256` SHALL be removed even when no verified copy can be downloaded.

#### Scenario: Only the Sidecar download fails

- GIVEN the new Engine is in place
- WHEN the download of its `kesha-textlang` breaks off
- THEN the installed `kesha-textlang` stays, and the warning says so
- AND it names `kesha install` as the way to fetch the new one, with `--no-cache` for an `--engine-version` install,
  which a repeat without that flag leaves as it is

#### Scenario: The new release does not vouch for its Sidecar

- GIVEN the new Engine is in place
- WHEN its release's SHA256SUMS does not list `kesha-textlang-darwin-arm64`, or the download does not match
- THEN the installed `kesha-textlang` is removed, and a warning says text language detection will fail
- AND when it cannot be removed, the warning names the file to delete and the install goes on

#### Scenario: Ira re-runs install without a network over a Sidecar that does not run

- GIVEN the installed Engine is the requested version and `kesha-textlang` does not run
- WHEN Ira runs `kesha install --engine-version <version>` and the network is down
- THEN `kesha-textlang` is the same bytes as before, and a warning says text language detection will fail

> *Technical Note — `src/engine-install.ts::stageSidecar` downloads beside the Engine download and touches only
> its staging file; `placeSidecar` runs after the Recorded Engine version is written (#1998, #1263).*

### Requirement: The next install resumes a model download the last one did not finish

The Engine SHALL keep the partial of a model file when the download runs out of attempts or
the process dies, and the next install SHALL request only the bytes that are missing.
`--no-cache` SHALL start from zero. The Engine SHALL give up after 5 attempts in a row that
together added less than 1 MiB.

#### Scenario: Maks re-runs an install that was killed near the end

- GIVEN `kesha install` was killed with 95% of the encoder on disk
- WHEN Maks runs `kesha install` again
- THEN the Engine downloads the remaining 5% and verifies the whole file

#### Scenario: Ira installs over a link that drops every 100 MB

- GIVEN each connection breaks after 100 MB
- WHEN Ira runs `kesha install`
- THEN every file is completed in that one run

### Requirement: A partial belongs to one Pinned hash and one process

A partial SHALL be resumed only for the same Pinned hash, and only by one process at a time:
an install that finds it in use SHALL download into a partial of its own. A file that fails
its Pinned hash SHALL leave no partial.

#### Scenario: Two Engines download the same file

- GIVEN one Engine is filling the partial of a model file
- WHEN a second one needs the same file
- THEN the second downloads into its own partial, and both end with a verified file

> *Technical Note — source: `rust/src/models/download.rs` (`Staging`, `claim`,
> `download_with_retries`). The partial is `<file>.part.<first 16 digits of the hash>`, held
> with `flock` on Unix and an exclusive open on Windows, both of which the system releases
> when the process dies; the fallback is `<file>.part.<pid>`.*

### Requirement: Orphaned staging files are swept only once they are older than 24 hours

Staging files left behind by a killed process SHALL be swept only once they are older
than 24 hours, so a second `kesha install` running concurrently never deletes the staging
file the first one is still streaming into.

#### Scenario: Maks re-runs install a day after a killed download

- GIVEN a staging file from a killed `kesha install` is older than 24 hours
- WHEN Maks runs `kesha install` on macOS
- THEN the orphaned staging file is removed
- AND the install completes

#### Scenario: A recent staging file survives a second install

- GIVEN a staging file younger than 24 hours sits beside the Engine binary
- WHEN Ira runs `kesha install`
- THEN that staging file is left in place

> *Technical Note — sources: `src/progress.ts` (`STALE_STAGING_MS`, the sweep returns
> early on win32) and `rust/src/models/download.rs::cleanup_orphan_staging`. The sweep is
> Unix-only for the reason in the previous requirement's note.*

### Requirement: Concurrent installs into one Model cache are serialised, and a lock nobody holds is cleared

`kesha install` SHALL take a lock on the Engine directory before writing to it, and SHALL wait for a live holder rather than fail. A lock whose owner record does not parse SHALL be cleared by the next waiter within one poll interval; one that cannot be read at all SHALL be treated as a live holder. A waiter that outlasts the wait ceiling SHALL fail with `E_INSTALL_RACE`, naming the holder when it can and the lock path to delete in every case.

#### Scenario: Ira runs two installs at once against a shared cache

- GIVEN one `kesha install` holds the lock on a shared `KESHA_CACHE_DIR`
- WHEN Ira starts a second `kesha install` in another job
- THEN the second run reports that it is waiting and names the lock to delete if no install is running
- AND it proceeds as soon as the first run releases the lock

#### Scenario: The lock's owner record does not parse

- GIVEN the lock directory holds an owner file that is not valid JSON
- WHEN Maks runs `kesha install`
- THEN the install clears that lock on its first poll and proceeds
- AND it does not wait for the stale ceiling or report `E_INSTALL_RACE`

#### Scenario: The lock's owner record cannot be read

- GIVEN the lock directory holds an owner file the current user has no permission to read
- WHEN Ira runs `kesha install` with `KESHA_INSTALL_LOCK_WAIT_SECS` set
- THEN the install waits out that ceiling and fails with `E_INSTALL_RACE`
- AND the owner file is still there

#### Scenario: The lock directory holds something that is not an owner record

- GIVEN the lock directory holds a file that is not an owner record and no owner file
- WHEN Ira runs `kesha install` with `KESHA_INSTALL_LOCK_WAIT_SECS` set
- THEN the install waits out that ceiling and fails with `E_INSTALL_RACE`
- AND the message says the holder cannot be identified and names the lock path to delete

> *Technical Note — `src/install-lock.ts::acquireInstallLock` (#997) publishes an owner
> file inside a staged directory and renames it into place; `readOwner` returns the owner
> record, the owner file's token with no record when the file does not parse, the token
> marked `unreadable` when the file cannot be read, or null when there is no owner file; `clearLock` unlinks the owner by its exact name and then
> removes the directory. `waitTimedOut` is the `E_INSTALL_RACE` (#1018). Pinned by
> `tests/unit/install-lock.test.ts`. The lock exists so two installs sharing one Model cache
> never overwrite each other. An unreadable owner record counts as a live holder
> because a permission or I/O failure says nothing about the install behind it.*

### Requirement: A lock whose owner is gone is cleared within one poll interval

The next waiter SHALL clear a lock within one poll interval, rather than wait it out, when
its owner is a process on this host that has exited, or when its owner, on any host, has
held it past the stale ceiling.

#### Scenario: The lock's owner exited on this host

- GIVEN the lock's owner record names a process on this host that is no longer running
- WHEN Maks runs `kesha install`
- THEN the install clears that lock on its first poll and proceeds
- AND it does not report `E_INSTALL_RACE`

#### Scenario: The lock's owner runs on another host

- GIVEN the lock's owner record names a process on another host, taken less than the
  stale ceiling ago
- WHEN Ira runs `kesha install` with `KESHA_INSTALL_LOCK_WAIT_SECS` shorter than the time
  left before that ceiling
- THEN the install waits out its wait ceiling and fails with `E_INSTALL_RACE` naming that
  holder
- AND the lock is still there

> *Technical Note — an owner on another host cannot be probed, so its death is only known
> once the stale ceiling (`STALE_LOCK_MS`, 6 hours) passes. Sources:
> `src/install-lock.ts` (owner `host` compared with `hostname()`, `pidAlive`).*

### Requirement: `--plan` shows the download plan without changing local state

The CLI SHALL print a human-readable Install plan when `--plan` is passed, listing all
components with their sizes, cache status (cached / needed / refresh), source, and the
expected network bytes for the current run, then warm-up steps and the equivalent
`kesha install …` command. No files SHALL be downloaded or modified. For a CoreML Engine the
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

#### Scenario: Plan for a Nix Engine on a Mac

- GIVEN darwin-arm64 with the Nix build of the Engine, an ONNX build
- WHEN Ira runs `kesha install --plan --tts en`
- THEN the plan lists the ONNX Kokoro graph and voices, as on Linux, and no FluidAudio component

> *Technical Note — sources: `src/install-plan.ts::renderInstallPlan`. The plan is
> rendered entirely client-side from pinned sizes; no network access is required.
> Engine and Sidecar sizes: `src/install-plan.ts::releaseAssetSize`, from the pin
> `.github/scripts/engine-pin.ts::buildEnginePin` injects (openspec unified-release D1).
> Key totals: cold-cache ASR + lang-id ~0.8 GB; VAD ~2.3 MB;
> TTS English only ~326 MB; TTS English + Russian ~606 MB. Sizing FluidAudio components
> from the manifest is what makes `--tts <lang>` for an unstaged pack state the bytes it
> will fetch while a staged one counts as cached.*

### Requirement: The Install plan counts only the files the run downloads

`Expected Kesha-managed network for this run` SHALL count, of each listed component, the files that are missing or
have another size than the pinned one, and with `--no-cache` every file. A component of which only a part is
downloaded SHALL say how much. The plan compares model files by size and hashes none of them: a model file of the
pinned size with other bytes is not counted, though the install replaces it.

#### Scenario: Maks updates from a version that lacked one small file

- GIVEN every speech and language model file is installed except `config.json` of the audio language model, 174 bytes
- WHEN Maks runs `kesha install --plan`
- THEN the audio language model is listed at its full size, with `this run downloads 174 B of it`
- AND `Expected Kesha-managed network for this run` counts 174 B for it

#### Scenario: A model file has the wrong size

- GIVEN the Engine reports a component installed, and one of its files has another size than the pinned one
- WHEN Maks runs `kesha install --plan`
- THEN the component is marked `cached`, and that file is counted, because the install replaces it

#### Scenario: Ira adds a language to an installed one

- GIVEN darwin-arm64 with English staged and Spanish not
- WHEN Ira runs `kesha install --plan --tts en es`
- THEN the voice packs are listed at 11.0 MB, with `this run downloads 522 KB of it`

#### Scenario: Ira plans after an English install that broke off

- GIVEN darwin-arm64 with the Kokoro ANE chain complete except `KokoroVocoder.mlmodelc/model.mil`, 309 KB
- WHEN Ira runs `kesha install --plan --tts en`
- THEN the chain says `this run downloads 49.2 MB of it`, because the install deletes a bundle without `model.mil` and
  downloads all of it

> *Technical Note — sources: `src/install-plan.ts::filesToDownload` and `runBytes`.*

### Requirement: The Install plan compares files when the Engine cannot report its models

When the installed Engine answers `describe` but its `models --json` fails, the Install plan SHALL mark each model
`cached` or `needed` by its files on disk, as it does with no Engine installed. One warning on stderr SHALL name the
Engine's error code and say that the model state comes from the CLI's own file checks.

#### Scenario: Maks plans an install over an Engine that cannot read its models

- GIVEN an installed Engine whose `models --json` fails with `E_CACHE_CORRUPT`
- AND every file of the audio language model is on disk, and no VAD file is
- WHEN Maks runs `kesha install --plan --vad`
- THEN stderr carries the warning with `E_CACHE_CORRUPT`
- AND the audio language model is marked `cached`, and the VAD model `needed`
- AND the process exits 0

> *Technical Note — source: `src/engine.ts::engineModelStatesOrWarn`, which `kesha doctor` also calls.*

### Requirement: The Install plan names an installed model whose files the run replaces

When an opt-in model or voice that the command does not name has a file on disk of another size than the pinned one,
the plan SHALL list it with the size of such files only and count them for this run, but not in the cold-cache total.
Otherwise the plan SHALL NOT mention it: the install fetches no missing file of a model it was not asked for.

#### Scenario: Maks updates to a release with new GigaAM weights

- GIVEN GigaAM is installed, and the new release pins another size for its encoder
- WHEN Maks runs `kesha install --plan`
- THEN the plan lists GigaAM with the encoder's size and `installed earlier; the install replaces its files that changed`
- AND `Expected Kesha-managed network for this run` counts that file

#### Scenario: Nothing of the installed model changes

- GIVEN GigaAM is installed, whole or with a file missing, and every file on disk has its pinned size
- WHEN Maks runs `kesha install --plan`
- THEN the plan is the same as without GigaAM

#### Scenario: Maks plans another release over an installed GigaAM

- WHEN Maks runs `kesha install --plan --engine-version <version>` for a release this CLI does not pin
- THEN the plan does not mention GigaAM, whose sizes in that release the CLI does not know

> *Technical Note — `src/install-plan.ts::replacedEarlierModels` mirrors `refresh_present` in
> `rust/src/models/download.rs`, which `rust/src/models/mod.rs::install` calls. The plan compares sizes and the install
> compares hashes, so the plan does not see a change that keeps a file's size (#2011).*

### Requirement: The Install plan counts nothing for models another release's Engine reports installed

When `--engine-version` names a release other than the one this CLI pins, and the installed Engine reports a
component installed, the plan SHALL count nothing for it, though the install may still fetch a missing or changed file.

#### Scenario: Maks plans the installed Engine of another release

- GIVEN Engine 2.15.0 is installed, reports the audio language model installed, and its `config.json` is missing
- WHEN Maks runs `kesha install --plan --engine-version 2.15.0` from a CLI that pins 2.16.0
- THEN the audio language model is marked `cached` and counts 0 B

### Requirement: The Install plan sizes the Engine only from the release the CLI pins

The Install plan SHALL take Engine and Sidecar sizes from the Engine pin injected into
the published package; for a release that pin does not describe (`--engine-version`, or a
source checkout, which carries no pin) it SHALL state their size as unknown and leave
them out of the totals rather than show another release's size.

#### Scenario: Ira previews an install from the published package

- GIVEN Ira installed the CLI package from npm, which carries the Engine pin
- WHEN Ira runs `kesha install --plan`
- THEN the Engine and Sidecar components show the sizes the pin records
- AND those sizes are counted in `Expected Kesha-managed network for this run`

#### Scenario: Maks previews an install from a source checkout

- GIVEN Maks runs the CLI from a source checkout, which carries no Engine pin
- WHEN Maks runs `kesha install --plan`
- THEN the Engine component reads `size unknown`
- AND the totals name it under `Not counted (size unknown)`

> *Technical Note — sources: `src/install-plan.ts::releaseAssetSize`, fed by
> `.github/scripts/engine-pin.ts::buildEnginePin`. The `--engine-version` case is pinned
> by the scenario "Plan for an Engine release the CLI does not pin" above.*

### Requirement: `--no-cache` forces a re-download; silently ignored on read-only engine directories

The CLI SHALL re-download all components when `--no-cache` is passed, even if they
are already cached and hash-valid. On a read-only engine directory (e.g. a Nix store
install), `--no-cache` for the Engine binary SHALL be silently ignored with a log
message; `--no-cache` is still forwarded to the model install step.

#### Scenario: Ira forces a clean re-download

- GIVEN all components are already cached
- WHEN Ira runs `kesha install --no-cache`
- THEN all components are re-downloaded and re-verified
- AND the process exits 0

#### Scenario: Nix store install ignores `--no-cache` for the binary

- GIVEN the Engine binary is on a read-only Nix store path
- WHEN a user runs `kesha install --no-cache`
- THEN a message is printed explaining the Engine directory is read-only and
  `--no-cache` is skipped for the binary
- AND model downloads still proceed (with `--no-cache` applied)

> *Technical Note — sources: `src/engine-install.ts::installEngine`
> (`canWriteEngineDir` check via `fs.accessSync(engineDir, W_OK)`). The Nix flake
> build stages models at build time; `--no-cache` reaching the model step is still
> valid for user-managed cache overrides.*

### Requirement: macOS binaries are ad-hoc codesigned and unquarantined after download

On macOS, the CLI SHALL run `codesign --force --sign -` and
`xattr -d com.apple.provenance` on every downloaded binary (Engine and Sidecars)
after writing them to disk. Both steps are best-effort: if both fail, a manual
recovery hint is printed to stderr. This prevents Gatekeeper SIGKILL on macOS 15+
Sequoia.

#### Scenario: Maks downloads on macOS 15

- GIVEN the machine is darwin-arm64 running macOS 15 Sequoia
- WHEN Maks runs `kesha install`
- THEN the Engine binary and Sidecars are codesigned and unquarantined
- AND `kesha audio.ogg` runs without a Gatekeeper kill

#### Scenario: Both codesign and xattr fail

- GIVEN neither `codesign` nor `xattr` is available
- WHEN the install completes
- THEN the CLI prints a warning with manual `codesign` and `xattr` commands to stderr
- AND the install itself does not fail (the binary is still on disk)

#### Scenario: Signing fails after the download and works on the next install

- GIVEN `codesign` failed when Maks installed the pinned Engine
- WHEN he runs `kesha install` again and `codesign` signs the cached Engine and Sidecars
- THEN `<file>.signed-sha256` holds the pin and the hash of each file after signing
- AND the install after that downloads none of them again

#### Scenario: The record of a cached file cannot be written

- GIVEN `<file>.signed-sha256` of a verified cached Engine or Sidecar cannot be replaced
- WHEN Maks runs `kesha install`
- THEN a warning names the file, which stays in place, and the install goes on

#### Scenario: Signing a cached file that was not verified

- GIVEN `KESHA_ENGINE_BIN` names Maks's own build, or the Engine came from `--engine-version`
- WHEN `kesha install` signs the cached file
- THEN `<file>.signed-sha256` is neither written nor changed

> *Technical Note — sources: `src/engine-install.ts::darwinTrustBinary`. Two
> independent fixes run in sequence: `codesign --force --sign - --identifier <file name> <path>`
> re-applies the ad-hoc signature (`--preserve-metadata=identifier` for a cached file, whose
> bytes `<file>.signed-sha256` records); `xattr -d com.apple.provenance <path>` strips the download
> quarantine marker. The xattr step treats exit 1 + "No such xattr" as success.
> The darwin-arm64 Sidecar is `kesha-textlang` (text
> language detection), downloaded concurrently with the Engine binary.*

### Requirement: A downloaded binary keeps one signing identifier in every version

On macOS, the signature of a downloaded binary SHALL carry its own file name as the
identifier (`kesha-engine`, `kesha-textlang`), so that Core ML reuses its compiled
models after an Engine upgrade. Re-signing an already installed binary SHALL keep the
identifier it has.

#### Scenario: An Engine upgrade with unchanged models

- GIVEN `kesha install` signed the installed Engine with the identifier `kesha-engine`
- AND its speech models are compiled in Core ML's cache
- WHEN Maks runs `kesha install` from a CLI that pins a newer Engine
- THEN the new Engine is signed with the same identifier
- AND the ASR warm-up loads the compiled models instead of compiling them again

### Requirement: Installing a Core ML model file removes the compiled copies first

Whenever `kesha install` on a Mac puts a Core ML model file in place, new, changed or the same again, the
Engine SHALL first remove `com.apple.e5rt.e5bundlecache` from its own macOS cache, and SHALL report one
removal once. An install that puts no such file in place SHALL leave the copies.

macOS never deletes a compiled copy, and it runs the old one when only the weights of a model changed.

#### Scenario: Only the weights of a model change

- GIVEN the new Engine pins another `weights/weight.bin` and the same `model.mil`
- WHEN Maks runs `kesha install`
- THEN the next transcription runs the new weights

#### Scenario: Another process uses the old model during the download

- GIVEN `kesha serve` compiled the files that are not replaced yet
- WHEN the next of them is replaced
- THEN that copy is removed too

#### Scenario: Ira repairs GigaAM with --no-cache

- GIVEN the compiled copy of GigaAM does not match its files
- WHEN Ira runs `kesha install --gigaam --no-cache`
- THEN the copies are removed, and the next transcription runs the installed files
- AND the same holds for `kesha install --gigaam` after a file of the model was deleted

#### Scenario: Maks adds GigaAM

- GIVEN Parakeet is installed and used
- WHEN Maks runs `kesha install --gigaam`
- THEN the warm-up compiles Parakeet once more, and GigaAM

#### Scenario: Maks updates to a version with the same models

- WHEN Maks runs `kesha install` from a CLI that pins a newer Engine and the same models
- THEN the compiled copies stay, and nothing is compiled again

#### Scenario: The download of a new model breaks off

- GIVEN the new Engine pins other bytes for one Core ML file
- WHEN its download fails
- THEN the old file and the compiled copies stay

#### Scenario: Another install of the same user

- GIVEN two installs of one user under different `KESHA_HOME`
- WHEN one of them puts a Core ML model in place
- THEN the other compiles its models once more on its next run, and works as before

> *Technical Note — `rust/src/models/download.rs::remove_compiled_copies`, called by `write_verified` before the
> rename. macOS names the cache after the executable (`~/Library/Caches/kesha-engine`) (#2002).*

### Requirement: Compiled copies that cannot be removed do not fail the install

When the compiled copies cannot be removed, the install SHALL go on with one warning. It SHALL name the
folder, say that a replaced model may go on running in its old version, and say that deleting the folder helps.

A Parakeet bundle that FluidAudio downloads again by itself is not covered: its old copies stay until the
next Core ML model file is installed or `kesha uninstall`.

#### Scenario: The folder is read-only

- GIVEN `~/Library/Caches/kesha-engine/com.apple.e5rt.e5bundlecache` is read-only
- WHEN Maks runs `kesha install --gigaam`
- THEN the model is installed, and one warning names that folder

### Requirement: Warm-up runs after download; `--no-warmup` skips it; failures are non-fatal

After installing models, the Engine SHALL warm up the ASR Backend once, so its
cold-start cost is paid during install rather than on the first Transcription. Warm-up failures SHALL be non-fatal: the install succeeds and a warning is
printed. `--no-warmup` SHALL skip all warm-up. With a CoreML Engine the CLI SHALL also warm
up Kokoro TTS with a voice this install brought: that of the first requested language other than Russian.
With only `--tts ru` it SHALL NOT warm up Kokoro.

#### Scenario: First install on Apple Silicon

- GIVEN a fresh darwin-arm64 install with no CoreML cache
- WHEN Maks runs `kesha install`
- THEN the ASR warm-up runs and the Engine prints `ASR backend warmed up (dt=<n>ms).`
- AND subsequent `kesha audio.ogg` invocations start without the ANE compile delay

#### Scenario: Ira installs only the Portuguese voice on Apple Silicon

- GIVEN no English voice is installed
- WHEN Ira runs `kesha install --tts pt`
- THEN Kokoro is warmed up with the Portuguese voice
- AND the install ends without a warning about a missing voice

#### Scenario: Ira installs a voice for a Nix Engine on a Mac

- GIVEN darwin-arm64 with the Nix build of the Engine, an ONNX build
- WHEN Ira runs `kesha install --tts en`
- THEN Kokoro is not warmed up, because this Engine has no CoreML cache to prepare

#### Scenario: Warm-up failure does not block install

- GIVEN the CoreML ANE is temporarily unavailable
- WHEN the warm-up step fails
- THEN a warning is printed to stderr explaining the first real invocation will pay
  the cold-start cost
- AND the process still exits 0

#### Scenario: CI install skips warm-up

- WHEN Ira runs `kesha install --no-warmup` in a headless CI image
- THEN no warm-up step runs
- AND the install completes faster

> *Technical Note — cold-start costs: CoreML ANE compile ~20–30 s on darwin-arm64, ORT
> session init ~500 ms on ONNX. The ASR
> warm-up instantiates the Backend once. `--no-warmup` is an Engine-level flag the CLI
> forwards. The Kokoro warm-up calls `kesha-engine say --voice auto --lang <language>` to prime the FluidAudio CoreML
> cache; Russian-only installs skip it because the GigaEdge voice does not need it.
> Sources: `rust/src/cli/install.rs::run` (`no_warmup` flag,
> `backend::create_backend` warm-up); `src/engine-install.ts::warmDarwinKokoro`
> (TTS Kokoro warm-up for a CoreML Engine, timeout 180 s).*

### Requirement: Install on a Mac prepares an installed GigaAM

On a Mac with GigaAM installed the Engine SHALL run every encoder function once after installing models, so
that the first GigaAM Transcription of up to 30 s of audio does not wait for Core ML to compile it. It SHALL
say that it is preparing GigaAM and how long that took. A failure SHALL be non-fatal, and `--no-warmup`
SHALL skip it.

#### Scenario: GigaAM is prepared at install time

- GIVEN Maks's Mac with GigaAM installed
- WHEN Maks runs `kesha install`
- THEN the Engine prints `Preparing GigaAM for this engine...` and `GigaAM prepared (dt=<n>ms).`

### Requirement: `kesha init` is the guided setup

`kesha init` SHALL present a guided setup: a description of optional
features, a multi-select TTS language picker (English pre-checked), yes/no prompts for
VAD, GigaAM and, on darwin-arm64 unless the installed Engine is an ONNX build, Cohere (No by default), then the
Install plan and a confirmation. `--yes` SHALL install the current defaults without prompting, and `--plan`
SHALL print the overview and plan without prompting or downloading.

#### Scenario: Maks runs guided setup on Apple Silicon

- GIVEN the machine is darwin-arm64 with a TTY
- WHEN Maks runs `kesha init`
- THEN the CLI displays available optional features, prompts for TTS language
  selection (English pre-checked), prompts for VAD, GigaAM and Cohere
- AND shows the Install plan for the selected components
- AND asks for confirmation before starting the download

#### Scenario: Maks chooses GigaAM in the guided setup

- GIVEN a TTY
- WHEN Maks runs `kesha init`, answers Yes to `Install GigaAM for speech in Russian and 11 more languages? (~804MB, ~786MB on a Mac; installs VAD as well)` and confirms the plan
- THEN the Install plan lists GigaAM and `kesha install … --gigaam`
- AND the install ends with the line that names `KESHA_ASR=gigaam`, as after `kesha install --gigaam`

#### Scenario: Maks leaves GigaAM out

- GIVEN a TTY
- WHEN Maks runs `kesha init` and answers No to the GigaAM question
- THEN neither the plan nor the install includes GigaAM, and nothing names `KESHA_ASR`

#### Scenario: Maks chooses Cohere in the guided setup

- GIVEN the machine is darwin-arm64 with a TTY
- WHEN Maks runs `kesha init`, answers Yes to `Install Cohere for speech in Arabic, Chinese, Japanese, Korean and Vietnamese? (~530MB)` and confirms the plan
- THEN the Install plan lists Cohere Transcribe and `kesha install … --cohere`

#### Scenario: Cohere is not offered where it cannot run

- GIVEN a Linux or Windows machine, or a Mac with the ONNX Engine of the Nix build, with a TTY
- WHEN Maks runs `kesha init`
- THEN neither the overview nor the prompts name Cohere

#### Scenario: Ira runs init in a CI pipeline (no TTY)

- GIVEN stdin is not a TTY
- WHEN Ira runs `kesha init`
- THEN the CLI prints `error [E_INVALID_ARG]: kesha init is interactive and needs a terminal`
  on stderr, with a hint naming `kesha init --yes` and `kesha init --plan`
- AND exits 2 without blocking on a prompt, printing nothing on stdout or downloading anything

#### Scenario: `--yes` for scripted install with defaults

- WHEN Ira runs `kesha init --yes --tts`
- THEN the CLI runs `kesha install --tts` immediately with no interactive prompts
- AND exits 0 on success

#### Scenario: Maks presses Ctrl-C at a prompt

- GIVEN Maks runs `kesha init && kesha meeting.ogg` in a TTY
- WHEN Maks presses Ctrl-C at the TTS language picker
- THEN the CLI prints `Init cancelled.` and exits 130
- AND nothing is downloaded
- AND `kesha meeting.ogg` does not run

> *Technical Note — sources: `src/cli/init.ts::initCommand`,
> `src/cli/init.ts::promptInitSelection`. The TTS language picker uses
> `@clack/prompts::multiselect` with `required: false` (no-selection = skip TTS).
> TTY check: `process.stdin.isTTY === true && process.stdout.isTTY === true`.
> A cancelled clack prompt returns `isCancel`'s sentinel rather than throwing;
> `src/cli/init.ts::exitIfCancelled` turns it into `process.exit(130)`. Pinned by
> `tests/unit/init.test.ts` (S4-F1).*

### Requirement: `kesha init` refuses to prompt without a terminal

`kesha init` SHALL refuse with `E_INVALID_ARG` (exit 2) when stdin or stdout is not a TTY
and neither `--yes` nor `--plan` is given, with a hint naming `kesha init --yes` and
`kesha init --plan`, print nothing on stdout, and download nothing, so it never hangs
waiting for interactive input.

#### Scenario: Ira previews setup in a CI pipeline

- GIVEN stdin is not a TTY
- WHEN Ira runs `kesha init --plan`
- THEN the overview and the Install plan are printed without any prompt
- AND the process exits 0 and nothing is downloaded

#### Scenario: Maks pipes init's output into a log

- GIVEN stdin is a TTY and stdout is piped
- WHEN Maks runs `kesha init | tee init.log`
- THEN stderr carries `error [E_INVALID_ARG]: kesha init is interactive and needs a terminal`
- AND the process exits 2 with nothing on stdout and nothing downloaded

> *Technical Note — sources: `src/cli/init.ts::initCommand` (`--plan` and `--yes` return
> before the TTY check).*

### Requirement: Cancelling a `kesha init` prompt exits 130

Cancelling any `kesha init` prompt (Ctrl-C or Escape) SHALL end it with `Init cancelled.`
and exit 130, downloading nothing, so a chained `kesha init && …` does not continue as
though setup had succeeded.

#### Scenario: Maks presses Escape at the confirmation

- GIVEN Maks has made his selections in `kesha init` and the Install plan is shown
- WHEN Maks presses Escape at the confirmation prompt
- THEN the CLI prints `Init cancelled.` and exits 130
- AND nothing is downloaded

#### Scenario: Ira presses Ctrl-C at the VAD prompt

- GIVEN Ira runs `kesha init && kesha say "ready"` in a TTY
- WHEN Ira presses Ctrl-C at the VAD prompt
- THEN the CLI exits 130 without downloading anything
- AND `kesha say` does not run

> *Technical Note — 130 is the same code an interrupted `kesha install` reports. Source:
> `src/cli/init.ts::exitIfCancelled`.*

### Requirement: The star prompt is gated to meaningful version bumps and bounded in time

After a successful install the CLI MAY print an invitation to star the repository, and SHALL show it only on a first install or a major/minor bump — never on a patch-only bump — and SHALL bound how long it waits on any external probe before printing. The prompt is cosmetic and SHALL never fail the install: any error it raises — a failed probe, spawn, or logger — is swallowed and the install still exits 0.

#### Scenario: Maks installs for the first time

- GIVEN Maks has never installed Kesha
- WHEN `kesha install` finishes successfully
- THEN the invitation is printed once
- AND running `kesha install` again for the same version prints nothing

#### Scenario: Ira upgrades by a patch version in CI

- GIVEN a previous install recorded version `1.28.0`
- WHEN Ira installs `1.28.1`
- THEN no invitation is printed, because a patch bump is not a meaningful bump

#### Scenario: The environment cannot be probed

- GIVEN `gh` is absent, unauthenticated, or wedged
- WHEN the invitation would be shown
- THEN the plain invitation is printed anyway, without waiting indefinitely on
  the probe
- AND the install still exits 0

#### Scenario: The marker cannot be written

- GIVEN the engine directory is read-only, so the marker write fails
- WHEN the invitation would be shown
- THEN nothing is printed and the install still succeeds, because the prompt is
  skipped when it cannot be recorded, so a read-only directory never nags

#### Scenario: The star prompt throws after a completed install

- GIVEN the engine and models are downloaded and verified on disk
- AND the star prompt raises — `Bun.which`, either `gh` spawn, or the logger throws
- WHEN `maybeAskForStar` runs
- THEN the throw is swallowed to a warning, the install is recorded as
  `success`, and the CLI exits 0

#### Scenario: The repository is already starred

- GIVEN an authenticated `gh` reports the repository is already starred
- WHEN the invitation would be shown
- THEN nothing is printed, and the slot is still consumed so the same version
  never asks again

> *Technical Note — `src/star.ts::maybeAskForStar` is called after
> `installEngine` succeeds, from `src/cli/install.ts::performInstall`.
> `src/star.ts::shouldShowStarPrompt` returns true for an absent marker
> and for a major-or-minor increase only. The marker is `<engine-bin>.star-seen`
> (`src/star.ts::starSeenPath`) and is written *before* printing, so one run never
> prompts twice and a write failure is non-fatal.
> `src/star.ts::GH_PROBE_TIMEOUT_MS` is 2 000 ms, sized to clear a healthy
> `gh auth status` (0.77–1.21 s
> measured) but not a wedged one that blocked install 11–25 s (#810).
> `maybeAskForStar` is total: its whole body sits in a try that swallows any
> throw to `log.warn`, so a failing probe, spawn, or logger cannot escape into
> `performInstall`'s catch (#936). A marker-write failure returns without
> printing, so a read-only engine directory is silently skipped rather than
> nagging every install. Covered by `tests/unit/star.test.ts`.*

### Requirement: Install cost is stated before download

User-facing install documentation SHALL state the approximate download and disk cost of `kesha install` for each Backend, and the quiet-progress behavior of the model step, next to the command itself, and SHALL present `kesha install --plan` (exact sizes, downloads nothing) and `kesha status --disk` as the cost-inspection commands. `--plan` SHALL quote the compiled Backend's own set and SHALL name weights the Backend fetches outside Kesha's pinned downloader rather than omit them.

#### Scenario: reading Quick Start

- **WHEN** a new user reads the README Quick Start install step
- **THEN** the expected download size, disk footprint, and the `--plan` preview command are visible without leaving the section

#### Scenario: previewing the plan on Apple Silicon

- GIVEN Maks is on darwin-arm64
- WHEN he runs `kesha install --plan`
- THEN the plan does not list the Parakeet ONNX bundle as a download
- AND it lists `ASR Parakeet TDT v3 (CoreML)` with its approximate size, noted as fetched by the backend during warm-up
- AND nothing is downloaded

> *Technical Note — sources: `src/install-plan.ts` (the CoreML row and
> `FLUID_ASR_CACHE_NOTE` from `src/fluid-asr-cache.ts`; the ONNX `ASR_FILES` bundle only
> on an ONNX Engine) and the README Quick Start, which states ~0.8 GB on Linux and
> Windows and ~0.6 GB on Apple Silicon.*

### Requirement: Documented install entry points match interactive hints
Interactive missing-model errors recommend `kesha init`; the Quick Start SHALL mention `kesha init` and state its relationship to `kesha install` so the hint never names an undocumented command.

#### Scenario: user follows an interactive hint
- **WHEN** a TTY user sees "run `kesha init`" after a missing-model error and searches the README
- **THEN** the README explains what `kesha init` is and that it is interchangeable with `kesha install`

### Requirement: A Mandarin install stages the jieba HMM tables, and synthesis does not require them

`kesha install --tts zh` SHALL stage the Mandarin jieba HMM tables (`jieba_hmm_start.bin`, `jieba_hmm_trans.bin`, `jieba_hmm_emit.bin`) into the Mandarin bundle's `g2p/` directory, each downloaded through the verified downloader against a pinned SHA-256. The pre-synthesis asset check SHALL NOT require them: their absence degrades Mandarin segmentation to FMM rather than blocking synthesis, so an install made before the tables were staged keeps working.

#### Scenario: Maks synthesizes Mandarin without the jieba HMM tables

- GIVEN `kesha install --tts zh` has staged the Mandarin bundle on darwin-arm64
- AND the jieba HMM tables are absent
- WHEN Maks runs `kesha say --voice zh-zm_050 "你好"`
- THEN the asset check reports nothing missing and audio is written
- AND the process exits 0

#### Scenario: A Mandarin install stages the jieba HMM tables

- GIVEN the machine is darwin-arm64
- WHEN Ira runs `kesha install --tts zh`
- THEN `jieba_hmm_start.bin`, `jieba_hmm_trans.bin` and `jieba_hmm_emit.bin` are in the Mandarin bundle's `g2p/` directory, each matching its pinned SHA-256
- AND the process exits 0

#### Scenario: Mandarin synthesis uses HMM segmentation after install

- GIVEN `kesha install --tts zh` has run on darwin-arm64
- WHEN Maks runs `kesha say --voice zh-zm_050 "你好世界"`
- THEN stderr does not contain `HMM segmentation disabled`
- AND no network request is made

> *Technical Note — upstream reads the tables from `<repoDir>/g2p/` and publishes them
> under `ANE-zh/assets/` (`KokoroAneConstants.jiebaHmm*File`, FluidAudio 0.15.7).
> kesha lists them in `rust/src/models/manifest.rs::ANE_ZH_HMM_ASSETS`, apart from
> `ANE_ZH_G2P_ASSETS`, because `missing_kokoro_assets` checks the latter. Without them
> `ensureMandarinJiebaHmm` fails on the offline registry base and segmentation falls
> back to FMM (#1433).*

### Requirement: `--engine-version` installs a named Engine without changing the Pinned Engine version

`kesha install --engine-version <version>` SHALL download that Engine release (the binary and, on darwin-arm64, its Sidecars) instead of the Pinned Engine version, SHALL set the Recorded Engine version to it, and SHALL name it in the install summary. The version SHALL apply only to that invocation: nothing under version control changes, and a later `kesha install` without the flag reinstalls the Pinned Engine version.

#### Scenario: Maks tries an Engine prerelease before it is pinned

- GIVEN the Pinned Engine version is `2.3.0`
- AND an Engine prerelease is published as `v2.3.1-alpha.1`
- WHEN Maks runs `kesha install --engine-version 2.3.1-alpha.1`
- THEN the Engine binary and its Sidecars are downloaded from that release
- AND the Recorded Engine version is `2.3.1-alpha.1`
- AND the install summary names `2.3.1-alpha.1`
- AND `package.json` is unchanged
- AND the process exits 0

#### Scenario: Maks adds a voice and loses the override

- GIVEN an Engine installed from `--engine-version 2.3.1-alpha.1`
- WHEN Maks runs `kesha install --tts en` without repeating the flag
- THEN the Pinned Engine version is downloaded, replacing the overridden Engine
- AND the Recorded Engine version is the Pinned Engine version

#### Scenario: Maks keeps the override while adding a voice

- GIVEN an Engine prerelease is published as `v2.3.1-alpha.1`
- WHEN Maks runs `kesha install --engine-version 2.3.1-alpha.1 --tts en`
- THEN the named Engine is installed and the English voices are installed by it
- AND the Recorded Engine version is `2.3.1-alpha.1`

> *Technical Note — sources: `src/cli/install.ts::resolveEngineVersionFlag` and
> `performInstall`; `src/engine-install.ts::installEngine` takes the requested version
> and passes it to the binary URL, the cache comparison, the Recorded Engine version
> write and both Sidecar paths (the first download and the cache-hit top-up in
> `refreshCachedEngine`). Missing any one of them installs the override and then
> replaces it on its own cache check. Models need no separate rule: the model install
> runs through the Engine just installed, so model pins follow the binary. `kesha init`
> does not take the flag; it is the guided first-run path. Covered by
> `tests/unit/engine-version-override.test.ts` (#738).*

### Requirement: `--engine-version` rejects a bad value and never falls back to the pin

A value that is not an exact SemVer 2.0 version, and a version older than the oldest Engine this CLI runs, SHALL be rejected before any network call, with exit 2. A version with no published release SHALL fail with an error naming the release it looked for, with exit 1, and SHALL leave the Engine binary and the Sidecar already installed untouched rather than install the Pinned Engine version in its place.

#### Scenario: Ira names a version that was never released

- GIVEN no release exists for the named version
- WHEN Ira runs `kesha install --engine-version 9.9.9`
- THEN the CLI prints an error naming release `v9.9.9` to stderr
- AND the Pinned Engine version is not installed in its place
- AND the installed Engine and `kesha-textlang` are the same bytes as before
- AND the process exits 1

#### Scenario: Ira names something that is not a version

- WHEN Ira runs `kesha install --engine-version latest`
- THEN the CLI rejects the value with `E_INVALID_ARG` before contacting the network
- AND the process exits 2

#### Scenario: Ira names an Engine this CLI cannot run

- WHEN Ira runs `kesha install --engine-version 2.14.0`
- THEN stderr reads `error [E_INVALID_ARG]: --engine-version 2.14.0 is older than v2.15.0, the oldest engine this CLI supports.`
- AND nothing is downloaded and the process exits 2

> *Technical Note — sources: `src/cli/install.ts::resolveEngineVersionFlag` (a leading
> `v` gets its own hint, since it belongs to the tag), `src/engine-install.ts`, where a
> non-OK release response throws `E_MODEL_DOWNLOAD` naming `release v<version>`.*

### Requirement: An override reaches whatever Engine path is in effect

`kesha install --engine-version` SHALL install to the Engine path actually in use, including one redirected by `KESHA_ENGINE_BIN`, and SHALL replace a binary there whose Recorded Engine version differs. Where the Engine directory cannot be written, the install SHALL fail with an error naming that directory rather than report success against the binary already present.

#### Scenario: Ira overrides a redirected Engine path

- GIVEN `KESHA_ENGINE_BIN` points at a writable path holding a locally built Engine
- WHEN Ira runs `kesha install --engine-version 2.3.1-alpha.1`
- THEN the named Engine replaces the binary at that path
- AND the Recorded Engine version beside it is `2.3.1-alpha.1`

#### Scenario: Maks overrides against a read-only Engine directory

- GIVEN the Engine directory is read-only, as with a Nix-store install
- AND the Recorded Engine version differs from the named version
- WHEN Maks runs `kesha install --engine-version 2.3.1-alpha.1`
- THEN the CLI prints an error naming the directory it could not write
- AND does not report the install as successful

> *Technical Note — sources: `src/engine.ts::getEngineBinPath` (path only) and
> `src/engine-install.ts`, which refuses with `Cannot install engine v<version>: <dir>
> is not writable` before any download. A read-only directory still counts as a valid
> cache when the Recorded Engine version already matches. `flake.nix` and CI write the
> Recorded Engine version on purpose so an install treats a locally built Engine as a
> valid cache; replacing that binary is the documented result of asking for a
> different version.*

### Requirement: `--plan` previews the Engine version the install would fetch

`kesha install --plan` SHALL name the Engine version the corresponding install would download, SHALL judge cached-versus-needed against that version, and SHALL carry `--engine-version` into the `Run:` command it prints. It SHALL NOT download anything.

#### Scenario: Maks previews an override

- WHEN Maks runs `kesha install --plan --engine-version 2.3.1-alpha.1 --tts`
- THEN the plan reads `Engine release: v2.3.1-alpha.1 (overrides the pinned v<pin>)`
- AND it ends with `Run: kesha install --engine-version 2.3.1-alpha.1 --tts en`
- AND no download occurs

#### Scenario: Ira previews an override against an already-installed pin

- GIVEN an Engine installed at the Pinned Engine version
- WHEN Ira runs `kesha install --plan --engine-version 2.3.1-alpha.1`
- THEN the Engine is reported as needing download rather than as already present
- AND no download occurs

#### Scenario: Ira previews an invalid version

- WHEN Ira runs `kesha install --plan --engine-version latest`
- THEN the CLI rejects the value and prints no plan
- AND the process exits 2

> *Technical Note — sources: `src/install-plan.ts` (the plan options carry
> `engineVersion`; the header, the cached check and the Engine and Sidecar sources read
> it, and `buildInstallCommand` adds `--engine-version` to the `Run:` line). Sizes for a
> release the CLI does not pin are covered by "The Install plan sizes the Engine only
> from the release the CLI pins". Covered by `tests/unit/install-plan.test.ts` and the
> `--plan` case in `tests/integration/cli-contracts.test.ts` (#738).*

### Requirement: Install downloads only what the compiled Backend can use

`kesha install` SHALL download the ASR weights of the Backend compiled into the Engine, and SHALL NOT download the weights of the other Backend: the two Backends are compile-time exclusive with no runtime fallback, so weights for the absent one can never be read. On a CoreML Engine the ASR weights are fetched by FluidAudio, not by Kesha's pinned downloader.

#### Scenario: Maks installs on Apple Silicon

- GIVEN Maks is on darwin-arm64, whose released Engine is CoreML
- WHEN he runs `kesha install`
- THEN the Parakeet ONNX weight set is not downloaded
- AND Language ID, VAD and any requested TTS models are downloaded as before

#### Scenario: Ira installs on Linux

- GIVEN Ira is on a platform whose released Engine is ONNX
- WHEN she runs `kesha install`
- THEN the Parakeet ONNX weight set is downloaded, unchanged from before

#### Scenario: Transcription still refuses when its models are absent

- GIVEN an installed Engine whose ASR weights are not present
- WHEN Maks transcribes a file
- THEN the CLI fails with an actionable install hint rather than downloading anything silently

> *Technical Note — sources: `rust/src/models/manifest.rs` (the ONNX ASR manifest is
> compiled out of coreml builds), `rust/src/models/paths.rs::fluidaudio_asr_location`
> (FluidAudio's bundle sits under `<Model cache>/fluidaudio` since #688, or in
> FluidAudio's own Application Support tree when it already holds a complete bundle) and
> `fluidaudio_asr_ready_in`, which requires every file FluidAudio's `modelsExist` checks,
> so a partial fetch fails preflight instead of downloading the rest mid-transcribe
> (#684).*

### Requirement: `kesha uninstall` removes the entries Kesha created, wherever they landed

`kesha uninstall` SHALL remove every entry Kesha creates under its name in the four state locations the state-directories precedence resolves, every FluidAudio subsystem directory Kesha reads or used to read, inside or outside the Model cache, and on macOS what the system cached for the Engine in `~/Library/Caches/kesha-engine`. It SHALL remove a directory itself only when nothing is left in it, and keep stdout empty.

#### Scenario: Maks removes a default macOS install

- GIVEN Maks installed Kesha with `--tts --vad`, set no state variable, and has a recovery recording from an interrupted `kesha record`
- WHEN Maks runs `kesha uninstall` in a terminal and answers yes
- THEN `~/.cache/kesha`, `~/Library/Logs/kesha`, `~/Library/Application Support/kesha` and `<tmpdir>/kesha-mcp` are gone
- AND the Silero VAD and Kokoro G2P directories under the shared FluidAudio roots are gone, and so is every subsystem directory a pre-#688 install left there
- AND stdout is empty and the process exits 0
- AND `kesha status --disk` lists no Kesha component and no Kesha subsystem under an external root

#### Scenario: Maks gets back the space of the compiled models

- GIVEN `~/Library/Caches/kesha-engine` on Maks's Mac holds `com.apple.e5rt.e5bundlecache`, `Cache.db`, `Cache.db-wal`, `Cache.db-shm` and `fsCachedData`
- WHEN Maks runs `kesha uninstall --yes`
- THEN the plan lists each of the five with its size, and they and the directory are gone
- AND `~/Library/Caches/kesha-engine-main`, the cache of an Engine under another file name, remains

#### Scenario: Ira removes a relocated install with a live Stats journal

- GIVEN `KESHA_HOME=/tmp/kesha-ci`, `KESHA_LOG_DIR=/var/log/kesha`, and `/tmp/kesha-ci/stats.sqlite-wal` holds bytes
- WHEN Ira runs `kesha uninstall --yes`
- THEN `/tmp/kesha-ci/cache`, `/tmp/kesha-ci/stats.sqlite`, its `-wal` and `-shm` files, `/tmp/kesha-ci/mcp-audio` and the `kesha*.ndjson` logs in `/var/log/kesha` are gone
- AND `/tmp/kesha-ci` and `/var/log/kesha` are removed only if nothing else is left in them

#### Scenario: Nothing is installed

- GIVEN none of the locations exists
- WHEN Ira runs `kesha uninstall --yes`
- THEN stderr says there is nothing to remove, stdout is empty
- AND the process exits 0

> *Technical Note — locations come from `src/state-paths.ts::resolveStatePaths`,
> `src/mcp/audio-output.ts::audioDir` and `src/fluid-roots.ts` (both the legacy and the
> in-cache candidate of each subsystem, not only the one `fluidSubsystemDirs` resolves).
> Kesha's names: logs `kesha.ndjson`, `kesha.<n>.ndjson` and `diagnostic-logs.json`
> (`src/diagnostic-log.ts::ACTIVE_LOG_FILE`, `STATE_FILE`, `listRotatedLogFiles`), MCP audio `<uuid>.<ext>`
> (`src/mcp/audio-output.ts::allocAudioPath`). The ownership table in
> [design.md](../../changes/archive/2026-11-02-add-uninstall/design.md) lists what is removed, except the
> macOS cache, whose names are in `src/engine-macos-cache.ts` (#1934). macOS names that directory after the
> executable, so all installs of one user share it: after an uninstall the others compile their models again.*

### Requirement: Uninstall keeps what Kesha did not create and names it

`kesha uninstall` SHALL NOT remove an entry Kesha did not create: an unknown entry in any of the four state locations, an entry of a shared FluidAudio root that is not a Kesha subsystem directory, any other entry of `~/Library/Caches/kesha-engine`, an Engine that `KESHA_ENGINE_BIN` points at outside the Model cache, or the CLI package. It SHALL list each kept entry with its size on stderr and print how to remove the CLI package.

#### Scenario: A log variable points at a shared directory

- GIVEN `KESHA_LOG_DIR=$HOME` and `$HOME` holds Maks's own files next to `kesha.ndjson`
- WHEN Maks runs `kesha uninstall --yes`
- THEN only `kesha.ndjson`, any `kesha.<n>.ndjson` and `diagnostic-logs.json` are removed
- AND `$HOME` and everything else in it remain

#### Scenario: Another FluidAudio app shares the root

- GIVEN `~/Library/Application Support/FluidAudio/Models/other-model` was written by another app
- WHEN Maks runs `kesha uninstall --yes`
- THEN Kesha's subsystem directories in that root are gone
- AND `other-model` and the root remain, and stderr names `other-model` as kept

#### Scenario: An unknown file in the Engine's macOS cache

- GIVEN `~/Library/Caches/kesha-engine` holds `com.apple.e5rt.e5bundlecache` and Maks's `notes.txt`
- WHEN Maks runs `kesha uninstall --yes`
- THEN `com.apple.e5rt.e5bundlecache` is gone
- AND `notes.txt` and the directory remain, and stderr names `notes.txt` as kept

#### Scenario: A planted file survives, a recovery recording does not

- GIVEN the Model cache holds `recordings/live-1.wav` and Ira's `notes.txt`
- WHEN Ira runs `kesha uninstall --yes`
- THEN `recordings/live-1.wav` is gone, `notes.txt` remains and is named on stderr as kept
- AND the Model cache directory stays because it is not empty
- AND every other Kesha entry in the Model cache is gone

#### Scenario: A log directory inside the Model cache

- GIVEN `KESHA_LOG_DIR` points inside `<Model cache>/models`, and that log directory also holds Maks's `notes.txt`
- WHEN Maks runs `kesha uninstall --yes`
- THEN `models/` is kept and named on stderr as holding a file Kesha did not create, and `notes.txt` remains

#### Scenario: A custom Engine is left alone

- GIVEN `KESHA_ENGINE_BIN=/opt/kesha/kesha-engine`, outside the Model cache
- WHEN Maks runs `kesha uninstall --yes`
- THEN `/opt/kesha/kesha-engine` remains and stderr names it as kept

### Requirement: Uninstall shows its plan and asks once before removing anything

`kesha uninstall` SHALL print the uninstall plan (each entry with its size and whether it is removed or kept) to stderr before removing anything, and in a terminal SHALL ask once for confirmation. `--yes` SHALL skip the question. When stdin or stdout is not a TTY and `--yes` is not given, it SHALL print the plan, refuse with `E_INVALID_ARG` (exit 2) and a hint naming `kesha uninstall --yes`, and remove nothing.

#### Scenario: Maks confirms

- GIVEN Maks runs `kesha uninstall` in a terminal
- WHEN the plan is shown and Maks answers yes
- THEN the plan listed every removed and kept entry with its size before the question
- AND exactly the entries marked removed are gone, and the process exits 0

#### Scenario: Ira runs it from a script without `--yes`

- GIVEN stdout is a pipe
- WHEN Ira runs `kesha uninstall | cat`
- THEN the plan is printed on stderr and stdout is empty
- AND the process exits 2 with `E_INVALID_ARG` naming `kesha uninstall --yes`
- AND every entry is still on disk

#### Scenario: Maks says no

- GIVEN Maks runs `kesha uninstall` in a terminal
- WHEN Maks answers no, or cancels the question
- THEN nothing is removed
- AND the process exits 0 on no and 130 with `E_INTERRUPTED` on cancel

### Requirement: Uninstall never runs alongside an install of the same Engine path

`kesha uninstall` SHALL take the install lock of the Engine path in effect before it removes anything, without waiting. When an install holds it, uninstall SHALL fail with `E_INSTALL_RACE` naming the lock directory, exit 1, and remove nothing. When the lock cannot be created or read, it SHALL fail the same way instead of continuing unlocked.

#### Scenario: No install is running

- GIVEN no process holds the install lock of the Engine path in effect
- WHEN Ira runs `kesha uninstall --yes`
- THEN uninstall takes the lock, removes the planned entries and releases the lock
- AND no lock directory is left behind and the process exits 0

#### Scenario: An install is still downloading

- GIVEN Maks's `kesha install --tts` holds the install lock
- WHEN Maks runs `kesha uninstall --yes` in another terminal
- THEN the process exits 1 with `E_INSTALL_RACE` naming the lock directory
- AND the Model cache is unchanged

#### Scenario: The lock cannot be created

- GIVEN the Engine path's directory is read-only, so no lock directory can be made
- WHEN Ira runs `kesha uninstall --yes`
- THEN the process exits 1 with `E_INSTALL_RACE` naming the path it could not lock
- AND nothing is removed

### Requirement: An entry that cannot be removed is reported, and the rest are still removed

When an entry cannot be removed, `kesha uninstall` SHALL report it with `E_UNINSTALL_PARTIAL`, the path, the reason and what to do (make the path writable or remove it by hand), continue with the remaining entries, and exit 1.

#### Scenario: Every entry is removable

- GIVEN every planned entry and its parent directory are writable
- WHEN Ira runs `kesha uninstall --yes`
- THEN every entry marked removed is gone and stderr carries no `E_UNINSTALL_PARTIAL`
- AND the process exits 0

#### Scenario: The log directory is read-only

- GIVEN the Diagnostic log directory is not writable
- WHEN Ira runs `kesha uninstall --yes`
- THEN stderr carries `E_UNINSTALL_PARTIAL` naming the log file, why it could not be removed, and the remedy
- AND the Model cache and the Stats DB entries are gone
- AND the process exits 1 and stdout is empty

### Requirement: `kesha install --cohere` installs Cohere Transcribe 2.0 Nano on darwin-arm64

`kesha install --cohere` SHALL download the Cohere Transcribe 2.0 Nano Core ML model (INT8 encoder, FP16 decoder, vocabulary) into the Model cache, every file checked against its Pinned hash, and SHALL refuse on any platform other than darwin-arm64 before downloading anything. No other command downloads it.

#### Scenario: Maks installs Cohere

- GIVEN Maks has the darwin Engine installed on an Apple Silicon Mac
- WHEN Maks runs `kesha install --cohere`
- THEN every Cohere model file is in the Model cache under `models/cohere-transcribe-2.0-nano/` with its Pinned hash verified
- AND `kesha install --plan --cohere` lists the Cohere bundle with its size

#### Scenario: Ira asks for Cohere on Linux

- GIVEN Ira runs on Linux x64
- WHEN Ira runs `kesha install --cohere`
- THEN the error code is `E_UNSUPPORTED_PLATFORM` and nothing is downloaded
- AND the process exits 1

> *Technical Note — `COHERE_FILES` in `rust/src/models/manifest.rs`,
> `download_cohere` in `rust/src/models/download.rs`, `cohere_model_dir` in
> `rust/src/models/paths.rs`; CLI side `src/cli/install.ts`,
> `src/install-plan.ts`, `src/engine-install.ts`.*

### Requirement: Installing the Russian voice removes the Vosk model

When the GigaEdge voice is requested, the Engine SHALL delete the `models/vosk-ru` directory from the Model cache
before it downloads anything, and SHALL print the freed size. A failed deletion SHALL warn and let the install go on.

#### Scenario: Maks upgrades and asks for Russian

- GIVEN the Model cache holds the Vosk files (~937 MB)
- WHEN Maks runs `kesha install --tts ru`
- THEN the Vosk files are gone before the first byte of the new voice is downloaded
- AND the process exits 0 with the GigaEdge files in the Model cache

#### Scenario: The download fails after the removal

- GIVEN the Vosk files were just deleted
- WHEN the download of the GigaEdge files fails
- THEN the install exits nonzero, and `kesha say --voice ru-giga-m01 "Привет"` fails with `E_MODEL_MISSING` naming `kesha install --tts ru`
- AND Russian with no `--voice` fails the same way on every platform

> *Technical Note — `rust/src/models/download.rs::download_tts`. An older Engine has no such step, so nothing checks versions.*

### Requirement: Any install removes the model of the removed speaker labels

A `kesha install` that runs an Engine of 2.13.0 or newer SHALL delete the speaker-label model an earlier version left in the Model cache and its compiled copy there, once the required models are in place, and SHALL print the freed size. A failed deletion SHALL warn and let the install go on.

#### Scenario: Maks upgrades a Mac that labelled speakers

- GIVEN 2.12.0 left `models/diarize` (~245 MB) and its compiled copy in the Model cache
- WHEN Maks runs `kesha install` of 2.13.0
- THEN both directories are gone, and stderr has a line `Removed the unused speaker-label model, freed <n> MB.` for each
- AND the process exits 0

#### Scenario: Nothing to remove

- GIVEN the Model cache never held the speaker-label model
- WHEN Ira runs `kesha install`
- THEN no line about speaker labels is printed

#### Scenario: The directory cannot be deleted

- GIVEN `models/diarize` is not writable
- WHEN Maks runs `kesha install`
- THEN stderr has a warning `could not remove the unused <path>: <reason>`
- AND the install goes on and exits 0

> *Technical Note — `rust/src/models/download.rs::remove_speaker_model`, called by
> `rust/src/models/mod.rs::install`. The compiled copy a version before
> #688 left outside the Model cache stays until `kesha uninstall`; `kesha status --disk` names it
> (`src/fluid-roots.ts`).*

### Requirement: `kesha install --gigaam` installs GigaAM Multilingual v2

`kesha install --gigaam` SHALL download the GigaAM Multilingual v2 model and the VAD model into the Model cache on Linux, Windows and darwin-arm64, every file checked against its Pinned hash. Each platform gets only the files its Engine loads. `kesha init` SHALL download it the same way once chosen and confirmed; no other command downloads the model.

#### Scenario: Ira installs GigaAM on Linux

- WHEN Ira runs `kesha install --gigaam`
- THEN every GigaAM file is in the Model cache under `models/gigaam-multilingual-v2/` with its Pinned hash verified
- AND the VAD model is installed, as by `kesha install --vad`
- AND `kesha status` lists GigaAM as installed

#### Scenario: Maks looks at the size first

- WHEN Maks runs `kesha install --plan --gigaam` on Linux
- THEN the plan lists GigaAM, about 804 MB, and VAD, about 2.3 MB, and downloads nothing

#### Scenario: Maks tries it on a Mac

- WHEN Maks runs `kesha install --gigaam` on an Apple Silicon Mac
- THEN the Core ML encoder, its language table, the preprocessor, the decoder, the joint and the vocabulary are in the Model cache under `models/gigaam-multilingual-v2/`, each with its Pinned hash verified
- AND the ONNX encoder is not downloaded
- AND the VAD model is installed and `kesha status` lists GigaAM as installed

#### Scenario: Maks looks at the size on a Mac

- WHEN Maks runs `kesha install --plan --gigaam` on an Apple Silicon Mac
- THEN the plan lists GigaAM, about 786 MB, and VAD, about 2.3 MB, and downloads nothing

#### Scenario: An Intel Mac

- WHEN Maks runs `kesha install --gigaam` on an Intel Mac
- THEN the error code is `E_UNSUPPORTED_PLATFORM`, as for every install there, and nothing is downloaded

#### Scenario: The download is interrupted

- GIVEN the connection drops before every file of GigaAM and VAD is in place
- WHEN Maks runs `kesha note.ogg` afterwards
- THEN the Transcription runs on Parakeet, as without GigaAM

> *Technical Note — `GIGAAM_FILES` in `rust/src/models/manifest.rs`, one list per build; `gigaam`
> and `gigaamCoreml` in `model-plan.json`; CLI side `src/cli/install.ts`, `src/install-plan.ts`,
> `src/engine-install.ts`. The files and where they come from: design.md D4 of gigaam-on-coreml.*

### Requirement: The darwin-arm64 Engine needs macOS 15

`kesha install` SHALL refuse a Mac whose macOS is older than 15 with `E_UNSUPPORTED_PLATFORM`, before anything is downloaded, and name macOS 15 in the message. An Engine that is already installed there is left in place.

#### Scenario: Maks installs on macOS 15

- GIVEN an Apple Silicon Mac on macOS 15
- WHEN Maks runs `kesha install`
- THEN the Engine is downloaded and `kesha status` reports it

#### Scenario: Maks installs on macOS 14

- GIVEN an Apple Silicon Mac on macOS 14 with Engine 2.10.0 installed
- WHEN Maks runs `kesha install`
- THEN the error code is `E_UNSUPPORTED_PLATFORM` and the message says the Engine needs macOS 15
- AND nothing is downloaded, the process exits 1, and `kesha note.ogg` still runs on the installed Engine
- AND `kesha install --plan` still prints its plan, since it downloads nothing

> *Technical Note — `assertPlatformCanInstall` in `src/engine-install.ts`; the build's floor is
> `MACOSX_DEPLOYMENT_TARGET` in `release.yml`. Why 15: design.md D5 of gigaam-on-coreml.*

### Requirement: Installing GigaAM ends with how to skip language detection

A successful `kesha install --gigaam` SHALL end with one line on stderr: `If you only speak GigaAM's languages (Russian and 11 more), set KESHA_ASR=gigaam to skip language detection; speech in other languages then comes out unreliable.` An install without `--gigaam`, a failed one and `--plan` SHALL not print it, nor one with `--quiet`. Kesha never sets the variable itself.

#### Scenario: Maks installs GigaAM

- WHEN Maks runs `kesha install --gigaam` and it succeeds
- THEN the last line on stderr is `If you only speak GigaAM's languages (Russian and 11 more), set KESHA_ASR=gigaam to skip language detection; speech in other languages then comes out unreliable.`
- AND `KESHA_ASR` is set nowhere: the next Transcription is routed by language

#### Scenario: Ira installs without GigaAM

- WHEN Ira runs `kesha install`
- THEN nothing in the output names `KESHA_ASR`

#### Scenario: Ira installs GigaAM quietly

- WHEN Ira runs `kesha --quiet install --gigaam` and it succeeds
- THEN nothing in the output names `KESHA_ASR`

#### Scenario: The GigaAM download fails

- WHEN `kesha install --gigaam` fails
- THEN the output has the error and does not name `KESHA_ASR`

> *Technical Note — `src/cli/install.ts::performInstall`, which `kesha init` installs through.*

### Requirement: An install removes the system-voice Sidecar

`kesha install` SHALL delete the `say-avspeech` Sidecar that an earlier version left beside the Engine, with
its signature record, and name it on stderr. A file it cannot delete SHALL be a warning, and the install SHALL
still succeed.

#### Scenario: Maks updates from 2.12.0

- GIVEN `say-avspeech` and `say-avspeech.signed-sha256` sit beside the Engine binary
- WHEN Maks runs `kesha install` with the new CLI
- THEN both files are gone, and stderr reads `Removed retired sidecars: say-avspeech, say-avspeech.signed-sha256.`
- AND `kesha-textlang` stays and the process exits 0

#### Scenario: Nothing to remove

- WHEN Ira runs `kesha install` on a fresh machine
- THEN stderr has no such line, and the install plan names one Sidecar, `kesha-textlang`, on darwin-arm64

> *Technical Note — `src/engine-install.ts::cleanupRetiredSidecars` (#438). `kesha uninstall` removes the
> whole `engine` directory of the Model cache, so it needs no change.*

## Open Issues

- `kesha record` has no Windows or Linux microphone capture; `record.rs` gates capture on
  macOS and the README directs other platforms to pass an existing audio file.
