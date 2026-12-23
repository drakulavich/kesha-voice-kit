## ADDED Requirements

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

## MODIFIED Requirements

### Requirement: Windows x64 installs the released ONNX Engine

`kesha install` on win32-x64 SHALL download the published Windows Engine asset, install
it at a path the CLI can spawn, and complete the same install flow as linux-x64, with no
platform-specific refusal. The Install plan SHALL describe that platform in the same
terms it uses for the platforms it installs on. Windows receives the ONNX capability set;
CoreML, Diarization, and Language detection (text) SHALL keep
failing there with their existing platform errors.

#### Scenario: Installing on a Windows build agent

- GIVEN the machine is win32-x64 with no Engine in the Model cache
- AND `KESHA_ENGINE_BIN` is not set, so the download path is the one under test
- WHEN Ira runs `kesha install --tts en`
- THEN the Windows Engine binary and the requested TTS models are downloaded
- AND the installed binary is spawnable at the path the CLI resolves
- AND `kesha say "hello"` writes a playable WAV

#### Scenario: Requesting a macOS-only capability on Windows

- GIVEN the machine is win32-x64 with the Engine installed
- WHEN Ira runs `kesha install --diarize`
- THEN the CLI prints an error stating Diarization requires darwin-arm64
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
