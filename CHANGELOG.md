# Changelog

All notable changes to `@drakulavich/kesha-voice-kit` are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); the
project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

From 2.0.0 one version names the CLI and the engine, and one `vX.Y.Z` tag
releases both. Before 2.0.0 they were versioned separately, and `-cli` tags
were CLI-only releases that reused the previous engine binary.

## [Unreleased]

### Added
- **Transcribing a long recording takes far less memory.** With the VAD model installed, an hour of 48 kHz stereo needs about 135 MB instead of 1 GB on an Apple M5 Max, and the transcript and the time are the same. Audio past two minutes waits in a temporary file with no name, about 230 MB per hour, which is gone when Kesha ends; when the file cannot be written, the audio stays in memory.
- **`BENCHMARK.md` compares Kesha with Whisper on public speech sets**, with word error rate next to speed, measured on an Apple M5 Max; `scripts/benchmark.ts` regenerates its numbers as `benchmark-results.json` and Markdown tables. The ten-file tables and the "up to 19x faster" line are gone ([#1830](https://github.com/drakulavich/kesha-voice-kit/issues/1830)).
- **`kesha serve` answers OpenAI's `POST /v1/audio/transcriptions` on `127.0.0.1`** (port 9950, `--port` for another), so Orca and other apps that dictate through an OpenAI-compatible server get Kesha's routing. Uploads run one at a time; requests from web pages, unknown `Host` names and uploads over 25 MB are refused, and each request leaves one line on stderr with the model, the reason and the times. Setup: `docs/serve.md` ([#1811](https://github.com/drakulavich/kesha-voice-kit/issues/1811)). `kesha serve --install` keeps it running as a login service, a launchd agent on macOS and a systemd user unit on Linux; `--uninstall` removes it ([#1824](https://github.com/drakulavich/kesha-voice-kit/issues/1824)).
- **`kesha serve` keeps its speech models loaded between requests.** One Engine answers every request and exits once the queue has been empty for `--keep-alive` (`KESHA_KEEP_ALIVE`, default `5m`; `0` frees the models at once, `-1` keeps them). `kesha ps` shows the loaded models, their memory and when they go; `kesha stop` frees them now. Both reach the server over a Unix socket only you can open, so Windows has neither ([#1822](https://github.com/drakulavich/kesha-voice-kit/issues/1822)).
- **`kesha <file>` uses the models a running `kesha serve` holds**, with the same output. Files over 128 MB and debug runs start an Engine of their own, as does any file the server does not answer. An upload that arrives while the server transcribes such a file runs in a second Engine at once, so a dictation never waits for a long recording ([#2048](https://github.com/drakulavich/kesha-voice-kit/issues/2048)); `--no-server` keeps a run off the server. `kesha install` stops the server's Engine, so the next request loads the models now on disk ([#1843](https://github.com/drakulavich/kesha-voice-kit/issues/1843)).
- **`kesha` with several files loads the speech model once, not for each file.** Twenty clips of about 4 to 10 s take 3.1 s instead of 7.1 s on an Apple M5 Max and 17 s instead of 61 s on a 4-core Linux machine. A batch that uses both Parakeet and GigaAM keeps both in memory: 2.4 GB at peak on Linux instead of 1.4 GB. A file the shared Engine cannot transcribe is tried again in an Engine of its own ([#1894](https://github.com/drakulavich/kesha-voice-kit/issues/1894)).
- **`kesha mcp` keeps the speech models loaded between `transcribe_audio` calls.** On an Apple M5 Max a 3 s clip after the first takes about 0.06 s instead of 0.25 s, and about 0.07 s instead of 0.75 s with the ONNX models that Linux and Windows use. The Engine exits 5 minutes after its last call (`KESHA_KEEP_ALIVE`; `0` frees the models after each call), when the client disconnects, or at once when it is idle and holds over 3 GB. The first call and calls made at the same time are as fast as before. Setup: `docs/mcp.md` ([#1941](https://github.com/drakulavich/kesha-voice-kit/pull/1941)).
- **`kesha` with several files prints each transcript as soon as its file is done**, in plain text and `--format transcript`; it used to print them all after the last file. The batch takes as long as before. When only one of several files succeeds, its transcript now has its `=== <file> ===` header too. `--json` and `--toon` still print one document at the end.
- **`--asr gigaam`, and `KESHA_ASR` as the default of `--asr` for `kesha <file>` and `kesha serve`.** With GigaAM named, Kesha does not detect the audio language, which saves about 0.1 s a file on an Apple M5 Max. Without either setting nothing changes ([#1846](https://github.com/drakulavich/kesha-voice-kit/issues/1846)). `kesha install --gigaam` ends with a line about it, `kesha init` now offers GigaAM, and `kesha serve --install` prints the model the service will use when GigaAM is installed ([#1848](https://github.com/drakulavich/kesha-voice-kit/issues/1848)).
- **`kesha install --gigaam` adds GigaAM Multilingual v2 on Linux, Windows and Apple Silicon Macs** (~804 MB, ~786 MB on a Mac, with the VAD model). Speech in Russian, Belarusian, Kazakh, Kyrgyz, Uzbek, Tajik, Azerbaijani, Georgian, Armenian, Bashkir, Tatar and Turkmen then goes to it on its own; everything else stays on Parakeet, and on a Mac Cohere keeps its five languages. On FLEURS ru it makes 3.12% word errors against Parakeet's 4.74%, and Parakeet lacks the other eleven languages. On a Mac the encoder runs on Core ML (the CPU, and the GPU for files over 30 s): on an Apple M5 Max with macOS 27.3 it is 2.4 to 2.8 times faster than all-ONNX, with the same 51 word errors in 1,883 words of Russian FLEURS. Audio over 30 s is cut on pauses, and speech with no pause longer than 30 s goes in equal parts of at most 30 s. `--asr parakeet` keeps a file on Parakeet; the Core API takes `install({ gigaam: true })`. A CLI older than 2.11 that drives the new Mac Engine with GigaAM installed fails on those languages with `E_INTERNAL` until the CLI is updated ([#1762](https://github.com/drakulavich/kesha-voice-kit/issues/1762), [#1772](https://github.com/drakulavich/kesha-voice-kit/issues/1772)).
- **`kesha --json`, `--toon`, `--verbose` and the Core API name the speech model that ran and why** (`"asr": {"model": "gigaam", "reason": "audio"}`; [#1784](https://github.com/drakulavich/kesha-voice-kit/issues/1784)).
- **`kesha install` also downloads a 174-byte `config.json` with the audio language model**, the file Hugging Face counts downloads by, so installs show up in its public number. Nothing else is sent, and a model installed without the file works as before ([#1978](https://github.com/drakulavich/kesha-voice-kit/issues/1978)).

### Fixed
- **`kesha init` offers Cohere on an Apple Silicon Mac.** The guided setup named TTS, VAD and GigaAM only, so Arabic, Chinese, Japanese, Korean and Vietnamese speech could be added only with `kesha install --cohere`.
- **`kesha mcp` tells agents to name a voice for Spanish, French, Italian and Portuguese text on Linux and Windows.** Only Russian is recognized there, so without a voice the English one reads such text; the `synthesize_speech` description promised routing by language everywhere.
- **GigaAM no longer drops phrases around long pauses.** The model loses whole sentences when one pass holds speech on both sides of a long pause, often the quieter one. Kesha now cuts the speech at every pause longer than 1 s, in files of up to 30 s too, which adds at most 0.2 s on an Apple M6. In a 300 s recording of joined clips 6 of 43 phrases were lost; now none is ([#2041](https://github.com/drakulavich/kesha-voice-kit/issues/2041)).
- **`kesha install --plan` prints its plan when the installed engine cannot report its models.** It ended with exit code 1 and no plan. Now it compares the files on disk and says so in a warning, as `kesha doctor` does ([#2026](https://github.com/drakulavich/kesha-voice-kit/issues/2026)).
- **`kesha install --plan` and `kesha init` no longer run an altered engine.** They asked the installed engine for its languages and models without a check, and the plan counted it as installed. Now an engine that matches neither its published SHA-256 nor the record made when macOS signed it counts as a download, as `kesha install` treats it ([#2022](https://github.com/drakulavich/kesha-voice-kit/issues/2022)).
- **`kesha install` no longer prints the password of a model mirror.** With `KESHA_MODEL_MIRROR=https://user:pass@…` the line that names the mirror and the download errors showed the whole address, so the password reached CI logs. They now leave out the user name, the password and the query ([#2019](https://github.com/drakulavich/kesha-voice-kit/issues/2019)), and an address whose host was forgotten, such as `https://user:pass`, is not shown ([#2028](https://github.com/drakulavich/kesha-voice-kit/issues/2028)).
- **`kesha status` no longer prints the password of a model mirror**, nor does `kesha status --json`. Both show the address as `kesha install` does. `kesha doctor --redact` and `kesha support-bundle` left out a password too, but showed part of one with an unescaped `/`, `?` or `#`; such an address is now not shown ([#2025](https://github.com/drakulavich/kesha-voice-kit/issues/2025)).
- **`kesha install` no longer runs an altered engine before it checks its SHA-256.** It asked the installed engine for its voice languages first, and so did `install()` in the Core API. Now they ask only an engine you named in `KESHA_ENGINE_BIN`, which no published SHA-256 describes ([#2015](https://github.com/drakulavich/kesha-voice-kit/issues/2015)).
- **`kesha install --plan` names a model you installed earlier when the install will replace its files.** Every `kesha install` brings GigaAM, Cohere and the voices on disk up to date, and the plan left that download out ([#2011](https://github.com/drakulavich/kesha-voice-kit/issues/2011)).
- **`kesha install --plan --tts` names the ONNX voices for an engine built with Nix on an Apple Silicon Mac.** It named the Core ML ones, which that engine does not download ([#2018](https://github.com/drakulavich/kesha-voice-kit/issues/2018)).
- **An engine download that does not match its SHA-256 no longer deletes the installed engine.** `kesha install` checks the download before it replaces anything, so after the same error the engine you had still works ([#2006](https://github.com/drakulavich/kesha-voice-kit/issues/2006)).
- **`kesha install --plan` counts only the files the install will download.** A model with one missing file counted in full: after an update from 2.14.0 the plan named 86.1 MB for a 174-byte file. A model that is partly there now says how much of it this run downloads ([#2000](https://github.com/drakulavich/kesha-voice-kit/issues/2000)).
- **`kesha install --tts` no longer warms up Core ML voices for an engine built with Nix on an Apple Silicon Mac.** That engine speaks through ONNX, so the work was thrown away ([#2036](https://github.com/drakulavich/kesha-voice-kit/issues/2036)).
- **On a Mac a new version of a speech model takes effect, and old copies no longer pile up.** macOS prepares its own copy of each speech model, several GB with GigaAM, and never deletes it. When only a model's weights changed, macOS could go on using the old copy. When `kesha install` brings a Core ML model, Kesha now deletes these copies, and macOS prepares the current ones again. Once afterwards the install itself takes longer, and so do the first `kesha say` with a Kokoro voice, the first transcription with Cohere and the first long recording with GigaAM. A Parakeet model that is downloaded again outside `kesha install` is not covered. Copies that have already piled up go when an install next brings a Core ML model, such as GigaAM, or at once with `rm -rf ~/Library/Caches/kesha-engine/com.apple.e5rt.e5bundlecache` ([#2002](https://github.com/drakulavich/kesha-voice-kit/issues/2002)).
- **On a Mac `kesha install --tts pt` no longer ends with an error about the English voice.** The warm-up always spoke with it, so an install of other languages without English failed the warm-up, and the first `kesha say` was slow. It now speaks with a voice that was just installed ([#2001](https://github.com/drakulavich/kesha-voice-kit/issues/2001)).
- **On a Mac `kesha install` that fails without a network, for a release that does not exist, or because the download breaks off leaves text language detection working.** Before, it deleted the installed `kesha-textlang`, and `kesha say` then read Spanish text with the English voice ([#1998](https://github.com/drakulavich/kesha-voice-kit/issues/1998)).
- **Russian voices read `й` and `ё` written as a letter and a separate mark.** Text copied from macOS file names has them so, and `Мой чай` came out as «Майчей» ([#1961](https://github.com/drakulavich/kesha-voice-kit/issues/1961)).
- **On Linux and Windows Kokoro reads a letter with a separate accent character as the accented letter.** Text copied from macOS file names or some PDFs has `é` as `e` and an accent after it, and the voice got the two apart ([#1952](https://github.com/drakulavich/kesha-voice-kit/issues/1952)).
- **On Linux and Windows a word no longer breaks where Parakeet's speech without pauses is cut into parts.** With VAD installed, a piece of speech over 5 minutes was cut with no overlap. The parts now overlap by 5 seconds and are joined at the words both heard. The fixed windows used without VAD, on a Mac too, are joined the same way, so they repeat fewer words and leave no piece of a cut word ([#1955](https://github.com/drakulavich/kesha-voice-kit/issues/1955)).
- **An empty `HOME` counts as unset in `kesha uninstall`, `status` and `doctor`.** They looked for some files under the current directory, and `uninstall --yes` could remove Kesha's files from a copy of a home folder there ([#1957](https://github.com/drakulavich/kesha-voice-kit/issues/1957)).
- **`kesha uninstall` on a Mac also removes the speech models macOS compiled for the Engine.** They stayed in `~/Library/Caches/kesha-engine`, 5 GB on one Mac with GigaAM. `kesha status --disk` and `kesha doctor` now count them ([#1934](https://github.com/drakulavich/kesha-voice-kit/issues/1934)).
- **Kokoro reads fraction signs and powers.** English voices say `1½` as "one and a half", `$½` as "one half of a dollar" and `10²` as "10 squared". On Linux and Windows both signs were skipped, so `1½ cups` was "one cups"; on a Mac `10²` was "one hundred and two" and `$½` lost its currency. Mandarin voices now read `1½` as 一又二分之一 instead of "eleven … two" ([#1953](https://github.com/drakulavich/kesha-voice-kit/issues/1953)).
- **On Linux and Windows Parakeet no longer loses speech without pauses when VAD is installed.** A piece of speech over 400 s failed, and the transcript came back empty with exit code 0. Kesha now cuts it into equal parts of at most 5 minutes, and a run where every VAD segment fails ends with an error on every platform ([#1938](https://github.com/drakulavich/kesha-voice-kit/issues/1938)).
- **Kokoro on a Mac reads `1½` as "one and a half", not "eleven two".** The other fraction signs, `¼` to `⅞`, are read the same way in every Kokoro voice there except the Chinese one ([#1947](https://github.com/drakulavich/kesha-voice-kit/issues/1947)).
- **GigaAM on a Mac waits less when macOS has dropped its model from memory.** A 4 s note takes 1.3 s instead of 9 s on an M2 with 16 GB; with the model still in memory nothing changes ([#1904](https://github.com/drakulavich/kesha-voice-kit/issues/1904)).
- **`kesha install` goes on with a model download that broke off.** An install that was killed or lost its connection used to fetch the whole file again (655 MB for the speech model on Linux and Windows); the next one now asks for the missing part only. A connection that drops every 100 MB no longer fails the install. `--no-cache` starts from zero.
- **Updating Kesha on a Mac no longer compiles unchanged speech models again.** macOS took each new Engine for another program, so the first run after an update waited for Core ML. On an Apple M5 Max `kesha install` after an update takes about 5 s instead of 12 s, and the first `kesha say` 1.7 s instead of 6 s. The first update to this version still compiles them once.
- **`kesha install` on a Mac no longer downloads a sound Engine again after a failed signing step.** When `codesign` failed right after a download and worked on the next install, the install after that took the signed file for an altered one ([#1945](https://github.com/drakulavich/kesha-voice-kit/issues/1945)).
- **A batch with a failed file no longer loses output over 64 KB when stdout is a pipe.** `kesha --json long.wav missing.wav | cat` could cut the document in the middle ([#1937](https://github.com/drakulavich/kesha-voice-kit/issues/1937)).
- **On a Mac a long transcript gets its language from the Engine.** Past 20,000 bytes, about 25 minutes of English speech, `kesha --json` warned that text language detection failed and advised a reinstall that could not help; the language came from a weaker guess. Kesha now sends the Engine the start of the transcript ([#1933](https://github.com/drakulavich/kesha-voice-kit/issues/1933)).
- **Stats keep no file names or folders.** An error row could hold the name of the file you passed, or the folders under your home directory. Rows already stored go with `kesha stats reset`, or once they pass the retention limit.
- **Stats record every run when several start at once.** A run that found the database locked was dropped.
- **On Linux and Windows `kesha` no longer starts the Engine for a text language detection it does not have.**
- **A long WebM is cut on pauses like any other long recording.** Kesha did not see its length, so with VAD installed it still went through in one pass, and `--no-vad` was not refused above the single-pass limit.
- **The first GigaAM transcription of each length on a Mac no longer takes about 2 s.** Core ML compiles the encoder on its first run, so `kesha install` now does that itself when GigaAM is installed and says how long it took (about 7 s on an M5 Max); `--plan --gigaam` lists it. It puts all four lengths in the Core ML cache at once, a few GB of disk. Audio over 30 s still compiles on its first run ([#1831](https://github.com/drakulavich/kesha-voice-kit/issues/1831)).
- **`kesha say` says when it reads text with the English voice for want of a better one.** With no `--voice` or `--lang` it prints one line naming `--lang` and `--voice`: on macOS when detection gives no voice, on Linux and Windows when the text has letters outside ASCII ([#1857](https://github.com/drakulavich/kesha-voice-kit/issues/1857)).
- **`FORCE_COLOR=0` turns colour off.** It used to force colour on, `FORCE_COLOR=false` too. `kesha status` now also honours `--no-color` and `CI` ([#1815](https://github.com/drakulavich/kesha-voice-kit/issues/1815)).
- **`nix run` and `nix profile install` build the CLI.** They stopped on a placeholder dependency hash ([#1820](https://github.com/drakulavich/kesha-voice-kit/issues/1820)).
- **`kesha init` opens the voice picker with English checked, as its documentation says.** It was checked only with `--tts`, so pressing Enter skipped text to speech ([#1859](https://github.com/drakulavich/kesha-voice-kit/issues/1859)).
- **An ONNX Engine names only voices it has.** On an Apple Silicon Mac the Nix build picked the Hindi, Japanese and Chinese voices of the Mac Engine and failed, and on Linux and Windows the hint for text in kanji offered `zh-zm_050` ([#1870](https://github.com/drakulavich/kesha-voice-kit/issues/1870)).
- **Short Russian speech goes to GigaAM more often.** Detection splits it between related languages, so most misses were files it gave to Belarusian, Bulgarian or Lithuanian; Kesha now adds up GigaAM's languages and, when still unsure, reads 10 s with Parakeet and looks for Russian letters. Those 10 s start at the first speech when it comes 5 to 60 s in, so Russian after a long pause or music reaches GigaAM too ([#1774](https://github.com/drakulavich/kesha-voice-kit/issues/1774)). On 772 real voice notes 98.2% go to GigaAM instead of 83.2% ([#1784](https://github.com/drakulavich/kesha-voice-kit/issues/1784)).
- **A failed audio language detection is reported when it was to pick the model.** The file goes to Parakeet, now with a warning on stderr, in `warnings` and as `warnings=1` in the `kesha serve` log ([#1856](https://github.com/drakulavich/kesha-voice-kit/issues/1856)).
- **`kesha install --plan` plans the models of the Engine the install leaves behind.** When it replaces a custom ONNX Engine on an Apple Silicon Mac, the plan listed ONNX models while the install downloaded the Core ML ones ([#1777](https://github.com/drakulavich/kesha-voice-kit/issues/1777)).
- **On the ONNX backend (Linux, Windows, the Nix build) a recording over 400 s is transcribed whole without the VAD model.** It failed with `E_TRANSCRIBE_FAILED`, and above 24 minutes most of the text was lost with exit 0. Such audio now goes in 5-minute windows from 5 minutes on, `--no-vad` is refused from there, and on every platform a window that fails ends the run with an error instead of a warning ([#1773](https://github.com/drakulavich/kesha-voice-kit/issues/1773)).
- **Silero VAD and the Kokoro ONNX graph download from byte-identical copies under `drakulavich/` on Hugging Face**, not from a GitHub commit and a GitHub release asset that upstream could move or delete. SHA-256 pins are unchanged, and `KESHA_MODEL_MIRROR` now covers both: mirror `drakulavich/silero-vad` and `drakulavich/kokoro-onnx`. The CoreML speech-to-text model FluidAudio fetches on macOS stays unpinned, an accepted risk noted in `docs/model-mirror.md` ([#1747](https://github.com/drakulavich/kesha-voice-kit/issues/1747)).
- **ONNX transcription decodes greedily, as NeMo and onnx-asr do.** The beam search it replaces ranked hypotheses by raw logits and advanced the decoder state on blanks; on FLEURS ru Parakeet v3's WER drops from 6.8% to 5.5%, and the long-rant clip from 16.2% to 12.8%. The CoreML path through FluidAudio is unchanged ([#1741](https://github.com/drakulavich/kesha-voice-kit/issues/1741)).
- **ONNX transcripts no longer carry `<unk>`.** A model that writes a character its vocabulary lacks emits the `<unk>` token, and kesha copied it into the text verbatim ([#1742](https://github.com/drakulavich/kesha-voice-kit/issues/1742)).
- **`kesha install` updates every model already installed.** After an upgrade, an opt-in model (a voice, VAD, GigaAM, Cohere) kept its old files unless you named its option again, and `kesha status` called it installed.
- **ONNX installs work again.** `istupakov/parakeet-tdt-0.6b-v3-onnx` rewrote its history, so the pinned Parakeet v3 files answered 404. Every Hugging Face model kesha downloads now comes from a byte-identical copy under `drakulavich/`, with the same SHA-256 pins, and a test keeps new pins there. A `KESHA_MODEL_MIRROR` populated from the old repos needs the `drakulavich/` paths ([#1740](https://github.com/drakulavich/kesha-voice-kit/issues/1740)).
- **Several GigaAM transcriptions at once no longer fail on a Mac.** When macOS had not yet prepared the model, processes that prepared it together broke each other's Core ML cache: 36 of 40 runs, four at a time, ended with `E_TRANSCRIBE_FAILED` and the wrong advice to reinstall. A failed attempt is now repeated up to twice, one process at a time ([#1801](https://github.com/drakulavich/kesha-voice-kit/issues/1801)).
- **`kesha stats week` keeps a big batch on one short line and drops figures it never had.** "Slowest anonymous runs" groups stages by name with a total and a count; a batch of 200 files printed over 10,000 characters. The input duration and the realtime factor are gone: nothing recorded them, so they always read `0ms` and `n/a` ([#1896](https://github.com/drakulavich/kesha-voice-kit/issues/1896)).
- **`--format transcript` names the same language as `--json`.** A guess too weak for `lang` still showed in the `[lang: …]` line; now there is no such line ([#1896](https://github.com/drakulavich/kesha-voice-kit/issues/1896)).
- **ONNX Kokoro voices read `ﬁ`, `Ｒｏｏｍ` and other compatibility letters as plain ones.** Kesha accepted such words as Latin, then spelled out or dropped them ([#1896](https://github.com/drakulavich/kesha-voice-kit/issues/1896)).

### Changed
- **This version needs engine 2.15.0 or newer; run `kesha install` after the update.** With an older engine every command that needs it stops and says so: run `kesha install`, or, with `KESHA_ENGINE_BIN` set, point it at a working engine or unset it and run `kesha install`. Also, `kesha install --engine-version` refuses an older version before it downloads anything. The minimum was 1.26.0.
- **On Linux and Windows `kesha <file>` starts about 0.8 s faster.** The speech model is now published already optimised, so ONNX Runtime no longer repeats that work at every start: a 7.5 s clip takes about 1.1 s instead of 1.9 s on Linux and a third less time on Windows, and peak memory on Linux falls from 1180 to 760 MB. Word error rates on FLEURS stay the same. The next `kesha install` downloads the encoder once, 655 MB in place of the old file; a `KESHA_MODEL_MIRROR` needs the new `encoder-model.level2.onnx` and `encoder-model.level2.onnx.data` of `drakulavich/parakeet-tdt-0.6b-ultra-onnx` ([#1976](https://github.com/drakulavich/kesha-voice-kit/issues/1976)).
- **On Linux and Windows Parakeet answers a 10 s request to `kesha serve` 1.3 to 3.7 times faster on processors with VNNI**, and about 1.15 times faster on the others. The next `kesha install` downloads the new encoder once, 655 MB in place of the old file; a `KESHA_MODEL_MIRROR` needs the new `encoder-model.int8.onnx` of `drakulavich/parakeet-tdt-0.6b-ultra-onnx` ([#1907](https://github.com/drakulavich/kesha-voice-kit/issues/1907)).
- **On Linux and Windows the Engine runs ONNX Runtime 1.32 instead of 1.31.** On a 4-core Xeon a Russian sentence is spoken in 1.2 s instead of 1.7 s and a short GigaAM transcription takes 2.3 s instead of 3.4 s; transcripts are the same. ONNX Runtime's telemetry events are off; the Engine never held an address to send them to ([#1909](https://github.com/drakulavich/kesha-voice-kit/issues/1909)).
- **On a Mac a long recording is transcribed about 1.4 times faster.** With VAD installed, Parakeet takes two speech windows at once instead of one. On an Apple M5 Max 10 minutes of speech take 4.2 s instead of 6.1 s and an hour 23 s instead of 33 s, with the same text and about 5 MB more memory ([#1939](https://github.com/drakulavich/kesha-voice-kit/issues/1939)).
- **Kokoro voices on an Apple Silicon Mac load their models once per `kesha say`, not once per piece of text.** On an Apple M5 Max an English script of 4921 characters takes 23.7 s instead of 30.7 s, and English SSML with ten `<break>` tags 1.5 s instead of 8.0 s ([#1895](https://github.com/drakulavich/kesha-voice-kit/issues/1895)).
- **Loading a long recording takes about a third of the memory it did.** The Engine kept the sound three times over while mixing and resampling it.
- **On a Mac, GigaAM transcribes a voice note of a few seconds about twice as fast**, with a fifth of the memory: 3 s of speech take 0.24 s and 43 MB instead of 0.46 s and 227 MB on an M5 Max. A file up to 30 s no longer waits for the GPU to load; longer files use it as before ([#1803](https://github.com/drakulavich/kesha-voice-kit/issues/1803)).
- **BREAKING: timestamps are gone.** `kesha --json --timestamps` ends with `E_INVALID_ARG`, `timestamps were removed in 2.13.0` and exit 2. No result has `segments` or word timings: not `--json`, `--toon`, the Core API or the MCP tool `transcribe_audio`; the last two ignore a `timestamps` they still get. The Engine loses `transcribe --json` and the features `transcribe.segments` and `transcribe.words`. The text is the same as before ([#1864](https://github.com/drakulavich/kesha-voice-kit/issues/1864)).
- **BREAKING: speaker labels are gone.** `--speakers`, `kesha install --diarize` and the diarization choice in `kesha init` are removed: either option now ends with `E_INVALID_ARG`, `speaker labels were removed in 2.13.0` and exit 2. Segments have no `speaker`; the Core API loses the `speakers` and `diarize` options; the `diarize` components, the `transcribe.diarize` feature, `E_DIARIZE_TIMEOUT`, `staleSortformerBytes` in `kesha status --json --disk` and `kesha doctor --json`, and the `KESHA_DIARIZE_*` variables are gone too. The next `kesha install` deletes the model (about 245 MB, and its compiled copies) from the Model cache ([#1862](https://github.com/drakulavich/kesha-voice-kit/issues/1862)).
- **BREAKING: `--lang` names the language of the audio, and Kesha no longer checks it.** The two warnings that compared it with the detected language are gone, and no detection runs. A language that no installed model transcribes ends the run before any model loads, where Parakeet used to print unreliable text: `E_MODEL_MISSING` with `kesha install --gigaam` or `--cohere`, `E_UNSUPPORTED_PLATFORM` for Cohere's five languages off an Apple Silicon Mac, else `E_INVALID_ARG`, three-letter codes such as `eng` included. The same goes for `--asr` or `KESHA_ASR` with a language that model lacks, and for `expectedLang` in the Core API. To check the language, read `lang` in `--json` ([#1854](https://github.com/drakulavich/kesha-voice-kit/issues/1854)).
- **BREAKING: `--json` and `--toon` have `audioLanguage` only when Kesha detected the audio language to pick the model, or when `--verbose` asked.** With Parakeet alone, `kesha --json` and each `kesha serve` upload skip the detection, about 0.19 s with a cold Engine; what goes with it is the warning about speech in a language Parakeet lacks. Add `--verbose` to get both back ([#1856](https://github.com/drakulavich/kesha-voice-kit/issues/1856), [#1851](https://github.com/drakulavich/kesha-voice-kit/issues/1851)).
- **BREAKING: the Core API's `say` without `voice` picks the voice as `kesha say` does**, by `lang` or else by the text. It used to drop `lang` and speak with `en-am_michael`; a `lang` no voice speaks now rejects with `E_VOICE_UNKNOWN`. Pass `voice` to keep one voice ([#1868](https://github.com/drakulavich/kesha-voice-kit/issues/1868)).
- **BREAKING: `kesha say --lang` with a language that has no voice fails with `E_VOICE_UNKNOWN`**, where the English voice used to read the text. The error lists the languages with a voice on this platform; `--voice` still reads any text with the voice you name ([#1854](https://github.com/drakulavich/kesha-voice-kit/issues/1854)).
- **BREAKING: the Mac Engine needs macOS 15.** `kesha install` on macOS 14 fails with `E_UNSUPPORTED_PLATFORM` before any download; an Engine already installed there keeps working ([#1772](https://github.com/drakulavich/kesha-voice-kit/issues/1772)).
- **BREAKING: Russian speaks with Sber's GigaEdge voice instead of Vosk.** The voices are `ru-giga-m01` (male, the default) and `ru-giga-f01` (female). The `ru-vosk-*` names and `ru-m02`, `ru-f02`, `ru-f03` stop working: they fail with `E_VOICE_UNKNOWN`, which lists the new names. Run `kesha install --tts ru` after the update: it deletes the old voice (937 MB) and downloads the new one (280 MB). Until then, Russian fails with `E_MODEL_MISSING`. Latin words, numbers and dates in Russian text are read by the voice itself, and of a link only the host, and 7–10 s of speech takes 1.2–1.7 s on an M2 Mac ([#1763](https://github.com/drakulavich/kesha-voice-kit/issues/1763), [#1759](https://github.com/drakulavich/kesha-voice-kit/issues/1759)).
- **BREAKING: the macOS system voices are gone.** `--voice macos-*` fails with `E_VOICE_UNKNOWN`; pick one of Kesha's own voices from `kesha say --list-voices`. Text that is mostly in Devanagari, kana or kanji and goes to a Hindi or Japanese voice is refused with `E_SCRIPT_UNSUPPORTED`, where a Mac used to read it with an Apple voice; in Latin letters both languages speak as before. The next `kesha install` removes the `say-avspeech` helper, releases no longer carry it, and the error codes `E_SIDECAR_MISSING` and `E_SSML_UNSUPPORTED` go with it ([#1863](https://github.com/drakulavich/kesha-voice-kit/issues/1863)).
- **BREAKING: a Mac speaks Russian with `ru-giga-m01`, never with Milena on its own.** Without the model, `kesha say` and the MCP `synthesize_speech` tool fail with `E_MODEL_MISSING` and `kesha install --tts ru`, as on Linux and Windows ([#1758](https://github.com/drakulavich/kesha-voice-kit/issues/1758)).
- **BREAKING: a phone number in Russian text is read in groups, and `--no-expand-abbrev` no longer affects Russian** (it warns). `<say-as interpret-as="characters">` still reads digit by digit.
- **BREAKING: `modelId` in the MCP `list_voices` reply and `engines` in `kesha-engine describe` say `gigaedge` instead of `vosk`**, and the `tts.ru_acronym_expansion` feature is gone.
- **ONNX builds (Linux, Windows) load an int8 Parakeet TDT Ultra encoder.** Speech-to-text takes 0.73 GB on disk instead of 2.55 GB, peak memory drops from 2.5 GB to 1.1 GB, and a clip takes about 30% less time. On FLEURS ru WER is 4.74% against 4.59%, with Ukrainian letters in one clip of 775 (none before). The next `kesha install` downloads the new encoder (about 655 MB), then deletes the old weights (2.4 GB). A `KESHA_MODEL_MIRROR` needs the new `encoder-model.int8.onnx` of `drakulavich/parakeet-tdt-0.6b-ultra-onnx` ([#1767](https://github.com/drakulavich/kesha-voice-kit/issues/1767)).
- **ONNX builds (Linux, Windows) transcribe with Parakeet TDT Ultra instead of Parakeet v3.** Ultra is moondream's post-trained v3 with the same tokenizer and 25 languages; on FLEURS ru its WER is 4.6% against 5.5%, with no Ukrainian letters (v3 wrote one). The next `kesha install` replaces two of the five files in `models/parakeet-tdt-v3` in place (about 2.5 GB); until then the Engine transcribes with v3's weights, and `kesha install --plan` counts the model as cached because the files keep their sizes. CoreML builds keep Parakeet v3 until Ultra is judged against its new int8 encoder. A `KESHA_MODEL_MIRROR` needs `drakulavich/parakeet-tdt-0.6b-ultra-onnx` ([#1705](https://github.com/drakulavich/kesha-voice-kit/issues/1705)).
- **macOS transcription loads FluidAudio's int8 Parakeet v3 encoder (`Encoder_v2.mlmodelc`) instead of the 6-bit one.** It matches the ONNX reference on every set we measure: FLEURS ru WER drops from 6.1% to 5.5% (0.34 → 0.35 s a clip), while the small own Russian sets move the other way (fixtures 8.5% → 12.2%, long-rant 10.4% → 12.8%, about 80 and 330 words). The next `kesha install` removes the old `Encoder.mlmodelc` (about 445 MB) from the kesha cache, then downloads the new encoder (about 600 MB). In FluidAudio's own directory, which other apps may share, the old encoder stays, and `kesha status --disk` names its path to delete ([#1705](https://github.com/drakulavich/kesha-voice-kit/issues/1705), [#1750](https://github.com/drakulavich/kesha-voice-kit/issues/1750)).
- **BREAKING (`@drakulavich/kesha-voice-kit`):** `pickVoiceForLang` is no longer exported from the package root. Voice routing moved into the Engine, which picks the voice from `--lang` or the text it is given ([#1676](https://github.com/drakulavich/kesha-voice-kit/issues/1676)). Run `kesha say` without `--voice`, or call the MCP `synthesize_speech` tool without a voice: both route in the Engine and report the voice that spoke.
- **The Russian test and benchmark clips are ten recordings of the FLEURS test set** (Google, CC BY 4.0), not the maintainer's voice messages. `BENCHMARK.md` reports Russian accuracy on FLEURS only, and the README demo no longer shows a transcript of one of the messages ([#1766](https://github.com/drakulavich/kesha-voice-kit/pull/1766)).
- **BREAKING: the hidden `kesha-engine say --stdin-loop` mode is gone.** Nothing in Kesha called it, and `kesha say` works as before.

## [2.1.0] — 2026-10-01

### Changed
- **English speech through Kokoro ONNX uses misaki-rs 0.6.** Commas, question marks, colons and semicolons now produce short pauses, where 0.3 emitted spaces. Some vowels change: `fox` is `fˈɑːks`, `May` is `mˈA`, `No` is `nˈO`. misaki 0.6 also put a sentence pause after every period, so the engine drops the periods inside abbreviations: `Mr. Smith`, `Dr. Jones` and `5 p.m. on Monday` are read without a mid-sentence pause, and a single capital initial before a name (`J. Smith`, `U.S. Army`) stays joined to it. A sentence that ends in an initialism right before a proper noun (`I live in the U.S. John left.`) loses its sentence pause as a result. The maintainer compared the output by ear before the bump ([#1276](https://github.com/drakulavich/kesha-voice-kit/issues/1276), [#1350](https://github.com/drakulavich/kesha-voice-kit/pull/1350)).
- **English decimals are read with "point".** `5.5` is "five point five", `3.14` is "three point one four" and `0.05` is "zero point zero five"; the fractional part is read digit by digit. Version strings such as `1.2.3`, IP addresses, identifiers such as `v1.5`, times and a period after a whole number are left alone. An amount followed directly by a letter now gets a space, so `5.5x` reads "five point five x" and `$5M` reads "five dollars M". Known gaps: `-5.5` loses its minus sign, and `version 2.1` is read as a decimal ([#1351](https://github.com/drakulavich/kesha-voice-kit/issues/1351), [#1353](https://github.com/drakulavich/kesha-voice-kit/pull/1353)).
- **`kesha install` prints only its result on stdout.** The step lines ("Engine binary downloaded", "Downloaded X ✓", sidecar and warm-up lines) and the star invitation moved to stderr, so stdout is just `Backend installed successfully (engine vX).` A script that grepped stdout for a step line should read stderr instead. `--quiet` now silences the star invitation without marking it as seen. `kesha init --plan` with a backend the host can't run refuses before printing the overview, with or without `--yes` ([#1282](https://github.com/drakulavich/kesha-voice-kit/issues/1282), [#1344](https://github.com/drakulavich/kesha-voice-kit/pull/1344)).

### Fixed
- **Engine download failures carry error codes.** A network error, an HTTP error status, an empty or broken-off body, or a `SHA256SUMS` that can't be read is `E_MODEL_DOWNLOAD`; a binary that fails its SHA-256 check is `E_CACHE_CORRUPT`. Before, `kesha install` printed an uncoded message and the Core API `install()` rejected with `E_INTERNAL` ([#1261](https://github.com/drakulavich/kesha-voice-kit/issues/1261), [#1330](https://github.com/drakulavich/kesha-voice-kit/pull/1330), [#1336](https://github.com/drakulavich/kesha-voice-kit/pull/1336)).
- **A pinned engine cached in a read-only directory is hashed before it runs.** `kesha install` used to accept a matching version marker there without checking the binary, so a corrupt or tampered engine ran unchecked ([#1304](https://github.com/drakulavich/kesha-voice-kit/issues/1304), [#1335](https://github.com/drakulavich/kesha-voice-kit/pull/1335)).
- **`kesha support-bundle --output` reports a path the disk refuses with a code and a fix.** A file in the way of the output directory, an existing directory, or a permission or read-only error is `E_INVALID_ARG` (exit 2); a full disk and other write errors are `E_INTERNAL` (exit 4). Before, it printed only a raw `ENOTDIR` ([#1345](https://github.com/drakulavich/kesha-voice-kit/issues/1345), [#1348](https://github.com/drakulavich/kesha-voice-kit/pull/1348)).
- **In a source checkout, an engine version with no published release points to one that exists.** The hint used to ask for a bug report about missing checksums ([#1329](https://github.com/drakulavich/kesha-voice-kit/pull/1329)).

## [2.0.0] — 2026-09-28

### Changed
- **BREAKING (Core API, `@drakulavich/kesha-voice-kit/core`):** the programmatic API is v2, for the 2.0.0 CLI release. `transcribe(path, opts?)` resolves to a `TranscribeResult` (`file`, `text`, `lang`, `sttTimeMs`, and `segments` only with `timestamps` or `speakers`) instead of a string. `install(opts?)` replaces `downloadModel`, `downloadEngine`, `downloadCoreML` and `downloadTts`; its options mirror the `kesha install` flags (`tts`, `vad`, `diarize`, `noCache`, `backend`, `engineVersion`) and it makes the same refusals before downloading. `capabilities()` returns the engine's describe document as `EngineDescription`. `transcribeWithTimestamps`, `transcribeWithSegments`, `SayError` and the `TranscriptionOutput` type are removed; every rejection is a `KeshaError` with `code` and, when known, `hint` (`say` keeps `exitCode` and `stderr`), and an uncoded failure becomes `E_INTERNAL`. The CLI, the MCP server and TOON output are unchanged. Every removed name and its replacement: [docs/api.md](docs/api.md#migrating-to-200).
- **`kesha --json` / `kesha --toon` `textLanguage` gains a `source` field** (`"engine"` or `"tinyld"`), and the `tinyld` fallback now reports its own score instead of a hardcoded `confidence: 0`. Text detection runs in the Engine only on macOS; everywhere else the CLI falls back to `tinyld`, and that fallback used to be indistinguishable in the payload from the Engine genuinely returning a 0-confidence detection — so a consumer gating on `confidence > 0` silently discarded **every** Linux/Windows text detection. The two confidences are **not on the same scale** (`NLLanguageRecognizer`'s probability vs `tinyld`'s n-gram accuracy): read `source` first, then apply a per-source policy. Additive for anyone reading `code`/`confidence`; `audioLanguage` is unchanged and carries no `source` because it has only one. A side effect: `--format transcript` and `--verbose` on non-macOS now print the fallback's real confidence where they printed `0.00` or nothing ([#941](https://github.com/drakulavich/kesha-voice-kit/issues/941)).
- **BREAKING (`kesha --json` / `kesha --toon` on a batch where every file failed):** stdout is now empty instead of `[]`. A well-formed empty array is a success-shaped payload emitted on failure — a consumer that ignores the exit code reads it as "ran fine, nothing found", which is how a diarization failure surfaced as a silent empty transcript in [#768](https://github.com/drakulavich/kesha-voice-kit/issues/768). Partial failures are unchanged: files that succeeded still print as the results array. `--include-errors` is unchanged too and remains the way to get failures on stdout — it still prints `{ "results": [], "errors": [...] }`. `--format transcript` and `--verbose` stop emitting a lone newline on this path, so every format now leaves stdout byte-empty where plain text already did ([#773](https://github.com/drakulavich/kesha-voice-kit/issues/773), [#837](https://github.com/drakulavich/kesha-voice-kit/pull/837)).
- **BREAKING (`kesha status --json --disk` and `kesha doctor --json`):** the disk payload now accounts for every FluidAudio root. `disk.fluidAsr` and `disk.fluidKokoro` are **removed** and replaced by `disk.externalRoots` (each entry: `path`, `sizeBytes`, `subsystems[{label, path, sizeBytes}]`, `otherBytes`), `disk.externalTotalBytes` and `disk.grandTotalBytes`; `doctor`'s `cache` object gains the same three keys. The two removed keys pointed at the wrong directories — `fluidKokoro` reported the ~24 MB Kokoro G2P directory as the Kokoro cache while the ~799 MB ANE bundle tree and the ~235 MB compiled-Sortformer cache were not counted at all, so the reported total understated real disk use by gigabytes on a machine that predates the cache consolidation. Each subsystem is now counted once, at the copy the engine actually reads, and every root is printed with its full path ([#688](https://github.com/drakulavich/kesha-voice-kit/issues/688), [#828](https://github.com/drakulavich/kesha-voice-kit/pull/828)).

### Added
- **`kesha --toon --include-errors`:** the error envelope now composes with TOON, not just JSON. Previously `--include-errors` was rejected with exit 2 unless `--json` was given, which left the format recommended for piping into an LLM with no structured way to see per-file failures — after [#837](https://github.com/drakulavich/kesha-voice-kit/pull/837) an all-failed `--toon` batch is empty stdout plus an exit code, and an agent reading only stdout sees nothing at all. `--toon --include-errors` now emits the same `{ results, errors }` envelope `--json --include-errors` does, encoded as TOON and round-tripping through `decode()` to identical data. Plain-text and `--format transcript` output still reject the flag: they have no structured channel to put the errors in ([#839](https://github.com/drakulavich/kesha-voice-kit/issues/839)).
- **`kesha --itn`:** opt-in inverse text normalization on transcript text — `"two hundred thirty two"` → `"232"`, `"five dollars and fifty cents"` → `"$5.50"`, `"four thirty p m"` → `"04:30 p.m."`. Off by default. The pass runs per segment, so `--timestamps` boundaries and `--speakers` labels are unaffected and the transcript stays equal to its segments joined. Available on every backend; the engine advertises `transcribe.itn` in `--capabilities-json` and the CLI validates the flag against it, so an older engine fails with an upgrade hint instead of silently ignoring it. English-only in practice — Russian and other non-English transcripts pass through byte-identical. Known limitation: a spoken `"period"` becomes `"."` with no part-of-speech check ([#710](https://github.com/drakulavich/kesha-voice-kit/issues/710)).

### Fixed
- **`kesha install` no longer fails when FluidAudio retries a download.** On macOS the engine's FluidAudio logger wrote a recovered retry (`[WARN] [FluidAudio.DownloadUtils] Download attempt 1 … Retrying in 1.0s.`) straight to stderr, and the CLI treated that line as a protocol violation and exited 4 with `E_INTERNAL`. The engine now relays FluidAudio's stderr from the ASR init and the diarization warm-up as warning events. The CLI prints such a line as a warning when a model install succeeds, so installs with the already-published engine 1.26.0 are fixed as well. A failed install still reports the line as `E_INTERNAL` ([#1301](https://github.com/drakulavich/kesha-voice-kit/issues/1301)).
- **FluidAudio's own log lines no longer reach stderr raw during `kesha record --live`, `--speakers` or a CoreML transcription.** The engine now relays FluidAudio's stderr as warning events for the whole live session, the diarization run and every transcribe call, the moment each line arrives, so progress is not held back. With `KESHA_DEBUG` set, the diagnostics FluidAudio prints to stdout arrive as debug events instead of raw lines ([#1316](https://github.com/drakulavich/kesha-voice-kit/issues/1316), [#1317](https://github.com/drakulavich/kesha-voice-kit/issues/1317)).
- **A missing TTS model reports `E_MODEL_MISSING` (exit 1) instead of `E_INTERNAL` (exit 4).** `kesha say` with an es/fr/it/pt voice whose CharsiuG2P pack is not installed, and `kesha-engine say --model` with a path that does not exist, now name the fix (`kesha install --tts es`, `kesha install --tts`) instead of asking for a bug report ([#1262](https://github.com/drakulavich/kesha-voice-kit/issues/1262)).

## [1.25.0] — 2026-08-01

CLI-only release; reuses engine v1.24.7. Adds machine-readable `kesha status`
output so consumers stop parsing human-readable text to decide whether the
engine is installed.

### Added
- **`kesha status --json`:** prints a single JSON object to stdout and nothing else — engine presence, binary path, backend, protocol version, features, installed TTS voice ids, Bun runtime, platform, active model mirror, CLI version, and the setup hint that the human path writes to stderr. Every key is always present; absent values are `null` (or `[]`), so a consumer never has to tell a missing key from a null one. `--json --disk` adds the per-component disk breakdown, and reports `null` with no engine installed rather than walking the model cache. Exits 0 either way ([#647](https://github.com/drakulavich/kesha-voice-kit/issues/647), [#664](https://github.com/drakulavich/kesha-voice-kit/pull/664)).

### Changed
- **Raycast extension setup probe:** decides engine availability from the structured payload instead of matching `"not installed"` in `kesha status` output. Older CLIs keep working through the previous check, chosen by the *kind* of output rather than by whether parsing succeeded — output that is JSON but breaks the contract is reported as a CLI/extension version mismatch rather than being passed to the text match, which would have reported a missing engine as healthy. An engine that is installed but cannot report its capabilities is now refused before recording starts, with a repair instruction distinct from a first-time install.
- **`showStatus` split into `collectStatus()` + `renderStatus()`** so the human and JSON renderings share one collector and cannot drift. Human output is unchanged.

### Fixed
- **`getEngineCapabilities` validated the shape of the engine's capabilities JSON.** It previously cast the parsed value unchecked, so syntactically valid but wrong-shaped output survived as a truthy object — and callers reach straight for `.features.join()`, which threw a `TypeError` instead of reporting the problem. It now returns `null` for anything that does not carry the fields callers consume; a newer engine adding fields still validates.

## [1.24.5] — 2026-07-19

Engine release. Fixes corrupted multi-segment transcription on the CoreML (Apple Silicon) backend by picking up the FluidAudio TDT stateless-reset fix in `fluidaudio-rs`.

### Fixed
- **ASR (CoreML / Apple Silicon):** one-shot `transcribe_samples` calls no longer leak decoder state across calls. The VAD and long-audio chunked paths transcribe each speech segment on a single backend instance; before this fix the shared `TdtDecoderState` primed every segment after the first with the previous utterance's terminal token, prepending a spurious `.` — and collapsing short segments to just `.`. Picks up `fluidaudio-rs` `forked-main` (merged upstream [FluidInference/fluidaudio-rs#15](https://github.com/FluidInference/fluidaudio-rs/pull/15)) and adds an on-device (`#[ignore]`) regression test that runs `transcribe_samples` twice and asserts the second call is byte-identical to the first.

## [1.24.2] — 2026-06-12

Engine release. Ships the [#539](https://github.com/drakulavich/kesha-voice-kit/pull/539) Rust refactors in isolation — binaries are intended to be functionally identical to v1.23.0, so any future regression bisects cleanly to this refactor set. CLI and engine versions move together to 1.24.2.

### Changed
- **Internal (engine):** TTS dispatch in `say()` flattened to one exhaustive engine match (no more `unreachable!()` arms); `--stdin-loop` handler chunked into per-engine helpers with a shared SSML parse guard; SSML `<emphasis>` `+`-stripping deduplicated into one helper; the Vosk-RU model manifest normalized to a `const` plus a shared `download_manifest()` ([#539](https://github.com/drakulavich/kesha-voice-kit/pull/539), refs [#538](https://github.com/drakulavich/kesha-voice-kit/issues/538)). No behavior change intended.

## [1.24.1] — 2026-06-12

CLI-only release. Engine binary unchanged at v1.23.0. Marker tag `v1.24.1-cli`.

### Changed
- **Internal (CLI):** ten Tidy First refactors — shared `errorMessage()` / `humanBytes()` helpers, `downloadEngine` split into cached/cold-path helpers, stats-DB open/close scaffolding deduplicated, the install-plan sidecar table derived from the canonical `SIDECARS` spec (with a fail-fast guard for missing asset sizes), and generic global boolean-flag parsing ([#539](https://github.com/drakulavich/kesha-voice-kit/pull/539), closes [#538](https://github.com/drakulavich/kesha-voice-kit/issues/538)). No behavior change intended.

### Fixed
- **Flaky diagnostics contract test** — the doctor/support-bundle test now has a 15 s per-spawn / 30 s per-test budget instead of flaking with SIGTERM under CPU contention; assertions unchanged ([#540](https://github.com/drakulavich/kesha-voice-kit/pull/540)).

## [1.24.0] — 2026-06-09

CLI-only release. Engine binary unchanged at v1.23.0. Marker tag `v1.24.0-cli` (the `-cli` suffix excludes it from `build-engine.yml`'s tag filter — no Rust rebuild fires).

### Added
- **`--quiet` / `-q`** — global flag that silences progress/status output for scripting and CI; results and errors still print. Resolved before the arg parser so it applies to every command ([#526](https://github.com/drakulavich/kesha-voice-kit/issues/526)).
- **`--no-color`** — global flag to disable ANSI colors; the standard `NO_COLOR=1` env var is honored too, and colors switch off automatically when `CI=true` (opt back in with `CI=false` or `--no-color=false`). Propagates to the engine subprocess via `NO_COLOR` ([#531](https://github.com/drakulavich/kesha-voice-kit/issues/531)).
- **Examples block in `kesha --help`** — the top-level help now opens with copy-pasteable invocations ([#522](https://github.com/drakulavich/kesha-voice-kit/issues/522)).
- **Next-steps hint after `kesha init`** — a successful install now ends with runnable follow-ups instead of silence ([#523](https://github.com/drakulavich/kesha-voice-kit/issues/523)).
- **Process exit codes documented** — `docs/errors.md` gains an exit-code table (0/1/2/4/5 + engine-propagated statuses) and the README links it ([#527](https://github.com/drakulavich/kesha-voice-kit/issues/527)).
- **DX:** `.editorconfig`, a pull-request template, and a `test:watch` script (`bun test -t "<pattern>"` documented in CONTRIBUTING) ([#528](https://github.com/drakulavich/kesha-voice-kit/issues/528), [#529](https://github.com/drakulavich/kesha-voice-kit/issues/529), [#530](https://github.com/drakulavich/kesha-voice-kit/issues/530)).

### Changed
- **Language-code help unified** — transcribe and `say` `--lang` descriptions now use the same wording with examples and point to `docs/languages.md` ([#524](https://github.com/drakulavich/kesha-voice-kit/issues/524)).
- **`--speakers` help** drops the raw issue reference and states the `kesha install --diarize` prerequisite in plain language ([#525](https://github.com/drakulavich/kesha-voice-kit/issues/525)).
- **`say --out` status lines** ("Synthesizing…", "Saved…", "TTS time:") now respect `--quiet` and `--no-color`.
- **CI:** the Bun toolchain version is pinned once in a repo-root `.bun-version` file instead of six hardcoded copies across workflows ([#534](https://github.com/drakulavich/kesha-voice-kit/pull/534)).

### Fixed
- **CI: required status checks no longer block unrelated PRs.** `rust-test.yml` and `security.yml` run on every PR with an internal path filter (skipped jobs report success instead of the whole workflow staying pending), and always-running aggregator gate jobs (`🧪 CI`, `🧪 Rust Tests`, `🛡️ Security Audit`) are the branch-protection contexts — docs-only PRs merge without admin override ([#535](https://github.com/drakulavich/kesha-voice-kit/pull/535), [#536](https://github.com/drakulavich/kesha-voice-kit/pull/536)).

### Shipped PRs
- [#532](https://github.com/drakulavich/kesha-voice-kit/pull/532) — chore(dx): .editorconfig, PR template, test:watch
- [#533](https://github.com/drakulavich/kesha-voice-kit/pull/533) — feat(cli): UX polish — help examples, clearer flags, --quiet, --no-color (+CI)
- [#534](https://github.com/drakulavich/kesha-voice-kit/pull/534) — ci: pin Bun version via a .bun-version file
- [#535](https://github.com/drakulavich/kesha-voice-kit/pull/535) — ci: run rust-test + security on every PR, gate work internally
- [#536](https://github.com/drakulavich/kesha-voice-kit/pull/536) — ci: add aggregator gate jobs as the single required status checks

## [1.13.0] (unreleased)

Engine release. Adds SSML `<prosody rate>` support for Vosk + Kokoro voices.

### Added
- **SSML `<prosody rate>` honored on `ru-vosk-*` and `en-*` voices** when it wraps the whole utterance — `<speak><prosody rate="fast">…</prosody></speak>`. Supports W3C named values (`x-slow`/`slow`/`medium`/`fast`/`x-fast`), absolute `N%`, and relative `+N%`/`-N%`. Result is multiplied by the existing `--rate` flag and clamped to 0.5×–2.0×. New capability flag `tts.prosody_rate`. Closes [#236](https://github.com/drakulavich/kesha-voice-kit/issues/236) (rate-only conservative scope; pitch + volume deferred).

### Notes
- Mid-utterance `<prosody>` (anything not whole-utterance) emits a `prosody-mid-utterance` stderr warning and synthesizes the content at default rate. Per-segment splitting is a v2 follow-up — requires the boundary-cut spike from #236.
- AVSpeech (`macos-*`) voices don't accept SSML yet (#141 follow-up); the rejection happens before any prosody handling runs.

## [1.12.0] (unreleased)

Engine release. Adds speaker diarization on Apple Silicon via a Swift sidecar
that drives FluidAudio's Sortformer streaming diarizer.

### Added
- **Speaker diarization on darwin-arm64** via the FluidAudio framework, surfaced as `kesha --json --timestamps --speakers meeting.m4a`. Each segment carries a `speaker: number` cluster ID (stable within one file, not across files). New capability flag `transcribe.diarize` is advertised on darwin-arm64 release builds only. Closes [#199](https://github.com/drakulavich/kesha-voice-kit/issues/199) angle D.
- **New sidecar binary `kesha-diarize-darwin-arm64`** ships next to the engine; `kesha install` (and the cache-valid upgrade path) fetches it as a best-effort step alongside the existing AVSpeech sidecar. `kesha install --diarize` opt-in fetches the Sortformer `balancedV2` model (~245 MB).
- **`transcribeWithTimestamps({ speakers: true })`** programmatic API surfaces the new `segment.speaker` field; existing callers see no shape change.

### Notes
- Linux / Windows: `--speakers` returns a clear "speaker diarization is currently darwin-arm64 only" error pointing at #199 — the feature is gated on the `system_diarize` cargo feature, which build-engine.yml enables only for the macos-14 matrix row.
- The shipped Sortformer model is `SortformerNvidiaLow_v2.mlpackage` (per-file SHA-256 pinned in `models.rs`); CoreML compiles `.mlpackage` → `.mlmodelc` at first call.

## [1.11.0] — 2026-05-08

Engine release. Polish on the timestamped-segments path shipped in v1.9.0, plus a high-severity Dependabot fix for the Raycast extension dependency tree.

### Added
- **`build_vad_output_segments` pure helper** in `rust/src/transcribe.rs` — extracted the VAD-loop transcription step into a closure-driven function so unit tests can assert ordering invariants (`end > start` per segment, monotonic `start[i+1] >= start[i]` across segments) without spinning up the ONNX model. Codifies what manual 45-min/817-segment testing in #247 had verified by hand. Closes [#248](https://github.com/drakulavich/kesha-voice-kit/issues/248).
- **`pub const TRANSCRIBE_SEGMENTS_FEATURE = "transcribe.segments"`** (Rust + TS) — single source of truth for the capability-flag string. Capabilities, the TS CLI gate, and integration tests all import the const.
- **`single_segment(start, end, text)` shared helper** dedupes the trim-and-construct logic between `whole_file_segment` and the VAD-fallback path.
- **`@deprecated transcribeWithSegments`** alias on `src/lib.ts` for one minor-version cycle (removed in v1.12.0). The public API renamed to `transcribeWithTimestamps` to disambiguate from the internal `transcribeWithSegments` in `src/transcribe.ts` (which respects the `timestamps` option flag).

### Changed
- **`--json` Auto path probes duration once, not twice.** `transcribe_inner` now threads its already-probed `Option<f32>` through `transcribe_plain` → `whole_file_segment`, eliminating a redundant symphonia open. Saves <10 ms on the Auto-mode `--json` request.
- **Capability cache invalidates on in-process binary swap.** `getEngineCapabilities` cache key now includes `mtimeMs`. Long-lived library callers (Granola integration, programmatic SDK use) see fresh capabilities after `kesha install` overwrites the binary mid-process.
- Renamed internal flag `whole_file_segment_required` → preserved as `timestamps_required` after a Greptile P1 caught a regression: text-only `pub fn transcribe` callers must skip the duration probe entirely (streaming Ogg/Opus return `Ok(None)` from `probe_duration_seconds`, which would have hard-errored). The gate-shape is unchanged from #247; the rename was a wash.

### Security
- **Dependabot alert [#10](https://github.com/drakulavich/kesha-voice-kit/security/dependabot/10)** — high-severity ReDoS in `minimatch matchOne()` with multiple non-adjacent GLOBSTAR segments. Resolved by `"overrides": { "minimatch": ">=9.0.7" }` in `raycast/package.json`; all 7 transitive minimatch resolutions now dedupe to 10.2.5. `npm audit` clean.

### Shipped PRs
- [#252](https://github.com/drakulavich/kesha-voice-kit/pull/252) — refactor(#248): timestamped-segments path polish
- [#253](https://github.com/drakulavich/kesha-voice-kit/pull/253) — chore(release): v1.11.0 + minimatch security fix

## [1.10.1] — 2026-05-08

CLI-only patch release. Engine binary unchanged at v1.10.0. Marker tag `v1.10.1-cli` (the `-cli` suffix excludes it from `build-engine.yml`'s tag filter — no Rust rebuild fires).

### Added
- **SKILL.md** documents timestamped transcript segments shipped in v1.9.0 ([#247](https://github.com/drakulavich/kesha-voice-kit/pull/247)). Adds `kesha --json --timestamps` example with a `jq` snippet, segment shape (`start`, `end`, `text`), and the `--json`/`--toon`/`--format json` gate.

### Shipped PRs
- [#249](https://github.com/drakulavich/kesha-voice-kit/pull/249) — docs: document timestamped skill output (Timur Khakhalev)
- [#251](https://github.com/drakulavich/kesha-voice-kit/pull/251) — chore(release): v1.10.1 (CLI-only)

## [1.10.0] — 2026-05-08

Engine release. Adds English acronym auto-expansion for Kokoro voices via three cooperating tables (letter-spell rule + stop-list + IPA lexicon).

### Added
- **English acronym auto-expansion for `en-*` (Kokoro) voices**, gated by the existing `--no-expand-abbrev` flag. Three-table mechanism:
  - **Letter-spell rule** — uppercase Latin tokens 2–5 chars get expanded letter-by-letter (`FBI` → "ef bee eye", `HTTP` → "aitch tee tee pee").
  - **`STOP_LIST`** (30 entries) — natural-English caps words pass through verbatim (NASA, NATO, AIDS, OPEC, IKEA, ASCII, NAFTA, LASER, RADAR, SCUBA + 20 emphatic length-2 caps).
  - **`IPA_LEXICON`** (19 entries) — case-sensitive token → IPA-phoneme map that bypasses G2P entirely. Covers industry-pronunciation acronyms (EPAM /ˈiːpæm/, JSON /ˈdʒeɪsən/, JPEG, GIF, SQL, ASAP, CRUD, JWT) AND mixed-case proper nouns (OAuth, Microsoft, Anthropic, Claude, Kubernetes, PostgreSQL, GraphQL, Linux, Tokio, macOS, Granola). IPA hits fire even with `--no-expand-abbrev` (intent-explicit, parallel to `<say-as>`).
- **Engine `--capabilities-json` reports `tts.en_acronym_expansion: true`** in the `features` array. The TS CLI capability gate ORs this with `tts.ru_acronym_expansion` so older engines still drop `--no-expand-abbrev` correctly.
- **`<say-as interpret-as="characters">…</say-as>`** on the Kokoro path now letter-spells via the embedded letter-name table; previously it stripped + warned. Closes [#244](https://github.com/drakulavich/kesha-voice-kit/issues/244).

### Internal
- New `rust/src/tts/en/` module (`mod.rs`, `acronym.rs`, `letter_table.rs`) mirrors the shipped Russian Vosk-TTS module.
- New `rust/tests/tts_en_normalize.rs` integration test using the warm `--stdin-loop` harness — three cases: FBI letter-spell vs raw byte-length, NASA stop-list pass-through, `<say-as>` overrides `--no-expand-abbrev`.
- audio-quality-check agent ran on a 27-phrase corpus before publish: 27/27 PASS.

### Shipped PRs
- [#250](https://github.com/drakulavich/kesha-voice-kit/pull/250) — feat(tts): English acronym auto-expansion for Kokoro

## [1.9.0] — 2026-05-07

Engine release. Adds opt-in timestamped transcript segments for machine-readable transcription output. Default text path (no flag) is unchanged.

### Added
- **`kesha --json --timestamps audio.ogg`** (and `--toon --timestamps`, `--format json --timestamps`) — returns timestamped transcript segments via `--json`/`--toon`/`--format json`. Each segment has `{ start, end, text }`. With VAD active (default for files >200 KB), per-utterance segments; without VAD, a single whole-file segment.
- **`kesha-engine transcribe --json`** — engine subcommand that always returns `{ text, segments[] }`. Gated behind a new `transcribe.segments` capability flag in `--capabilities-json`. The TS CLI checks the flag before forwarding `--timestamps`, so older engines fail loudly.
- **`transcribeWithSegments()`** programmatic API in `@drakulavich/kesha-voice-kit/core` — see #247. (Renamed to `transcribeWithTimestamps` in v1.11.0; deprecated alias kept until v1.12.0.)

### Shipped PRs
- [#247](https://github.com/drakulavich/kesha-voice-kit/pull/247) — feat: add timestamped transcript segments (Timur Khakhalev)

## [1.8.2] — 2026-05-07

### Fixed

- **Mono WAV output now plays in both ears, not just the left one** ([#245](https://github.com/drakulavich/kesha-voice-kit/issues/245)). The previous hound-based encoder wrote `WAVE_FORMAT_EXTENSIBLE` (0xFFFE) with `dwChannelMask=0x4`, which Apple's CoreAudio interpreted as "Front Left" for mono streams — Kokoro and Vosk-TTS playback ended up in the left ear only on AirPods / left speaker only on stereo. Replaced with a hand-rolled writer that emits plain `WAVE_FORMAT_IEEE_FLOAT` (0x0003) without the EXTENSIBLE extension. AVSpeech sidecar and OGG/Opus paths were not affected and remain unchanged.

## [1.8.1] — 2026-05-06

### Fixed

- **`<emphasis level="none">` no longer triggers the "non-ru-vosk" warning** on Kokoro and the defensive Vosk arm. The user explicitly opted out of stress markers via `level="none"`; emitting "stress markers are honored only on ru-vosk-* voices" was technically accurate but misleading. The `warn_once` call is now gated on `!suppress`. Closes [#238](https://github.com/drakulavich/kesha-voice-kit/issues/238).

### Added

- **End-to-end test for warn-once dedup** across multiple `<emphasis>` calls in the same engine process (`emphasis_warn_once_dedups_across_calls` in `rust/tests/tts_ru_normalize.rs`). The `LoopEngine` test wrapper now captures stderr to a tempfile via a new `into_stderr_log()` consuming method so the contract "one warning per process, not per call" is verified at the integration layer. Closes [#237](https://github.com/drakulavich/kesha-voice-kit/issues/237).

## [1.8.0] — 2026-05-05

### Added

- **SSML `<emphasis>` honored on the Russian Vosk path.** Caller-provided `+`-before-vowel markers (`<emphasis>дом+а</emphasis>`) are passed through to vosk-tts-rs, which honors them as a stress hint when they shift stress AWAY from the model's default first-syllable position. `<emphasis level="none">` suppresses inherited emphasis (strips `+`). Once-per-process stderr warning when content lacks any `+` marker. Closes [#233](https://github.com/drakulavich/kesha-voice-kit/issues/233).
- **Engine `--capabilities-json` reports `tts.ru_emphasis_marker`** in the `features` array. Lets future clients gate `<emphasis>` against older engines.
- **`<emphasis>` on non-Russian-Vosk voices (Kokoro, AVSpeech)** silently strips `+` markers before reaching G2P / Swift sidecar, with a once-per-process stderr warning. The text content otherwise synthesizes normally — no caller-visible synth failure.

### Notes

- No new CLI flag. `<emphasis>` is pure SSML, ships via `--ssml`.
- No auto-stress dictionary. Path B (engine guesses ударение without a `+`) is intentionally deferred — see issue #233 for the design rationale.
- `<prosody rate/pitch/volume>` is tracked separately in [#236](https://github.com/drakulavich/kesha-voice-kit/issues/236).

## [1.7.0] — 2026-05-05

### Added
- **Russian abbreviation auto-expansion for `ru-vosk-*` voices.** Detects 2–5 letter all-uppercase Cyrillic tokens and reads them letter-by-letter via the embedded letter-name table. The rule fires when the token cannot be pronounced as a natural Russian syllable — length ≤ 2 (ИП → "и пэ"), 0 vowels (ЖСК → "жэ эс ка"), 2+ consecutive vowels (ОАЭ → "о а э"), or 2+ consecutive consonants (США → "сэ шэ а"). Tokens with strict CVC/CVCV alternation pass through (ВОЗ → "воз", НАТО → "нато", ОПЕК → "опек"). Letter-name forms tuned to user-validated pronunciation: Ф → "эф", Ш → "шэ", Л → "эл", С → "сэ" at start / "эс" elsewhere. Stop-list for common short words (ОН, МЫ, КАК, ЧТО, …) prevents false positives. Tokens containing Ъ/Ь are passed through literally. Opt-out via `--no-expand-abbrev` flag. Closes [#232](https://github.com/drakulavich/kesha-voice-kit/issues/232).
- **SSML `<say-as interpret-as="characters">…</say-as>` honored on the Russian Vosk path.** Always wins, regardless of `--no-expand-abbrev` setting. Other `interpret-as` values (cardinal, ordinal, date, …) continue to warn and strip.
- **Engine `--capabilities-json` reports `tts.ru_acronym_expansion: true`** in the `features` array for compatibility with the TS CLI gate. The CLI uses this to conditionally forward `--no-expand-abbrev` only to engines that support it.

## [1.6.0] — 2026-04-30

Engine release. Adds OGG/Opus voice-note output, restores Windows MSVC builds via a vendored vosk-tts crate, and tightens the Opus hot path. CLI surface is unchanged — npm consumers get the new format flag automatically once the engine binary updates.

### Added
- **`kesha say --format ogg-opus`** — produces OGG/Opus voice notes (mono, 24 kHz @ 32 kbps by default) instead of WAV. The output file is the messenger-friendly format consumed by Telegram `sendVoice` and similar APIs. New flags `--bitrate` and `--sample-rate` tune the encoder; format is also inferred from `--out` extension (`.ogg` / `.opus` / `.oga`). All four engine paths (Kokoro plain/SSML, Vosk-TTS plain/SSML, AVSpeech) flow through the new encoder. WAV output remains the default and is byte-exact with the previous code path. (#224, closes #223)

### Changed
- **Vendored `vosk-tts-rs`** into `rust/vendor/vosk-tts` so Windows builds compile under MSVC again — upstream's `tonic`/`prost` chain pulled in MinGW-only deps that broke the Windows engine artifact. Behaviour and the public Rust API are unchanged. (#225, closes #216)
- npm `homepage` field now points at the project landing page (`https://drakulavich.github.io/kesha-voice-kit/`) instead of the README anchor.

### Performance
- **OGG/Opus encoder hot path:** dropped a redundant `pcm_buf.copy_from_slice` per 20 ms frame (saves N memcpys for an N-frame utterance), and right-sized the output `Vec::with_capacity` from `samples.len()` (≈6× over) to `bitrate × duration / 8 + 4 KiB`. (#226)

## [1.5.0] — 2026-04-29

First engine release since v1.4.1. Catches the binary up to the engine source
that's been sitting in `main` since #209/#211/#214. CLI 1.4.4 features
(Vosk-aware status, male English default, RU darwin auto-route) become
functional once this engine binary is installed.

### Added
- **Vosk-TTS for Russian** (multi-speaker, 5 baked-in voices: `ru-vosk-{f01,f02,f03,m01,m02}`). Uses `vosk-tts-rs` directly — BERT prosody + dictionary G2P, no espeak-ng / no separate G2P model. Default Russian voice on non-darwin platforms is now `ru-vosk-m02` (male, per the brand-voice rule); darwin keeps `Milena` for the zero-install AVSpeech path. (#214, closes #210)
- **misaki-rs G2P for English** in Kokoro — embedded lexicon + POS tagging, OOV words letter-spell. Replaces the ONNX ByT5-tiny G2P pipeline for English specifically. Russian is now handled inside Vosk-TTS. (#211)

### Changed
- **`kesha install --tts`** now downloads Kokoro + Vosk-TTS (~990 MB total) instead of Kokoro + Piper-RU + ONNX G2P. Disk savings on top of removing the FP32 G2P weights.
- **`kesha status`** reports the `vosk-ru` cache directory and the 5 Vosk speakers; Piper / G2P rows removed.
- Russian auto-routing: darwin → AVSpeech `Milena` (zero install); Linux/Windows → `ru-vosk-m02`. (#209, #214)

### Removed
- **Piper-RU** as the Russian backend. Old voice ids (`ru-denis`, `ru-irina`, etc.) no longer resolve. Migration: pass `--voice ru-vosk-m02` (default), or any of `ru-vosk-{f01,f02,f03,m01,m02}`. macOS users can also use `--voice macos-com.apple.voice.compact.ru-RU.Milena` (no model download).
- **CharsiuG2P (ONNX ByT5-tiny)** removed — the model files (`models/g2p/byt5-tiny/*`) are no longer downloaded. Existing caches are dead weight; `rm -rf ~/.cache/kesha/models/{g2p,piper-ru}` to reclaim space.

### Breaking changes
- Russian voice ids changed (`ru-denis` → `ru-vosk-m02`). The change is in source since #214; v1.5.0 is when the engine binary actually enforces it.
- `kesha install --tts` cache layout changed: `models/vosk-ru/` replaces `models/piper-ru/` and `models/g2p/`.

### Internal
- `protoc` install pulled into a reusable composite action (`.github/actions/install-protoc`) shared across `ci.yml`, `rust-test.yml`, and `build-engine.yml`.
- New CI agents: `audio-quality-check` (post-commit WAV stats sanity check) and `ci-feature-matrix-auditor` (verifies every cargo default feature appears in every build-engine matrix row).
- `rust/src/tts/kokoro.rs` — 4 pipeline bugs fixed alongside the misaki-rs swap (#211).

### Upgrade
```bash
bun add -g @drakulavich/kesha-voice-kit@latest
kesha install              # engine v1.5.0 (~22 MB)
kesha install --tts        # Kokoro + Vosk-RU (~990 MB; dedupe with prior cache happens automatically)
```

If you had `models/piper-ru/` or `models/g2p/` in your cache from a previous install, they're orphaned now — `rm -rf ~/.cache/kesha/models/{g2p,piper-ru}` to reclaim ~700 MB.

## [1.4.4] — 2026-04-29

### Changed
- Default voice for English auto-routing flipped from `en-af_heart` (female) to
  `en-am_michael` (male) to match Kesha's brand voice. Pass `--voice` to
  override. (#211)
- `kesha status` reports the `vosk-ru` cache directory and lists Vosk-TTS
  speaker ids (`ru-vosk-{f01,f02,f03,m01,m02}`) instead of the Piper layout.
  Aligns the CLI with the engine work queued for the next engine release.
  (#214)
- Russian auto-routing on darwin now picks AVSpeech `Milena` (zero install);
  Linux/Windows fall through to `ru-vosk-m02`. (#209, #214)

### Internal
- `protoc` install pulled into a reusable composite action and shared across
  `ci.yml`, `rust-test.yml`, and `build-engine.yml`.
- `actions/setup-node` bumped 4 → 6. (#215)
- Raycast extension `CHANGELOG.md` tracked in repo. (#206)

CLI-only release; engine v1.4.1 unchanged. Engine source in `main` carries the
Vosk-TTS / misaki-rs / AVSpeech-routing changes (#209, #211, #214) which will
ship with the next engine bump — Linux/Windows users hitting `ru-vosk-m02`
auto-routing today will get an "unknown voice" error until that release.

## [1.4.3] — 2026-04-24

### Changed
- README trimmed from 247 → 128 lines. Advanced sections (VAD, TTS, OpenClaw
  integration, air-gapped model mirror) moved into dedicated pages under
  `docs/` with one-line pointers from the README. (#203)

CLI-only release; engine v1.4.1 unchanged.

## [1.4.2] — 2026-04-23

### Added
- `kesha status` prints per-component disk usage (engine, ASR, lang-id, VAD,
  Kokoro, Piper, G2P) with a total + `rm -rf` cleanup hint. Missing components
  are skipped so partial installs stay tidy. (#197)

### Changed
- `package.json#description` aligned with the GitHub About blurb — now
  surfaces TTS (Kokoro + Piper + ~180 macOS system voices, SSML) and VAD
  alongside STT + language detection. (#198)

CLI-only release; engine v1.4.1 unchanged.

## [1.4.1] — 2026-04-23

### Added
- SSML `<phoneme alphabet="ipa" ph="…">` override — bypass G2P and feed IPA
  directly to Kokoro / Piper for rare words or proper nouns. (#193)
- G2P parity harness (`rust/tests/g2p_parity.rs`): 40 words × 11 languages
  locked against reference phonemes; catches tokenizer / tie-break drift that
  SHA-256 on the ONNX weights alone wouldn't notice. (#193)
- `BENCHMARK.md` G2P section — 149 ms/word measured end-to-end.

## [1.4.0] — 2026-04-23

### Added
- ONNX G2P (CharsiuG2P ByT5-tiny) shared by Kokoro and Piper. Byte-identical
  IPA vs. the Python reference on in-dictionary English. (#190)
- Smart VAD auto-engages on input ≥ 120 s when `kesha install --vad` is set;
  `--vad` / `--no-vad` override either direction. (#188)
- Manual `--vad` flag via Silero VAD v5 through `ort`. (#186)
- `NOTICES.md` bundled in the npm package (CC-BY 4.0 attribution for
  CharsiuG2P + catalog of bundled / downloaded artifacts). (#189)

### Removed
- `espeak-ng` runtime dependency — no more `brew install` / `apt install` /
  `choco install` step for TTS on any platform.

### Changed
- **Breaking**: `kesha install --tts` grew from ~390 MB to ~490 MB (FP32 G2P
  adds ~100 MB; INT8 quantization tracked as follow-up).
- Public Rust API: `kesha_engine` now exposes `pub mod models` and
  `pub mod util`.

## [1.3.0] — 2026-04-20

### Added
- macOS AVSpeechSynthesizer ships in release binaries. `kesha say --voice
  macos-*` works out of the box on darwin-arm64 with zero model download and
  ~180 system voices. `kesha install` fetches the Swift sidecar alongside the
  engine; falls back gracefully if the download 404s. (#141, #166)
- Windows TTS in release binaries (`--features coreml,tts` / `onnx,tts`
  matrix). Requires `choco install espeak-ng` at runtime. (#136, #159, #162)

### Changed
- Test-suite cleanup per Luca Rossi's contract-vs-implementation framework:
  −130 LOC of liability unit tests, +3 integration tests (net −67 LOC). (#163)

## [1.2.2] — 2026-04-20

### Changed
- `kesha install` GitHub-star prompt now fires only on first install or
  major/minor CLI bumps; patch re-installs and same-version runs stay silent.
  A `.star-seen` marker records the last prompted version. (#154)

CLI-only release; engine v1.2.0 unchanged.

## [1.2.1] — 2026-04-20

### Fixed
- `kesha install` detects a stale cached engine after a CLI upgrade and
  re-downloads automatically. Previously `--no-cache` was required across an
  engine-version bump. Closes #151. (#152)

CLI-only release; engine v1.2.0 unchanged.

## [1.2.0] — 2026-04-20

### Added
- SSML preview (`kesha say --ssml`): `<speak>` root + `<break time="…">`
  silence; unknown tags (`<emphasis>`, `<prosody>`, `<phoneme>`, `<say-as>`)
  strip with a stderr warning. `<!DOCTYPE>` rejected as XXE defense. (#140)
- Latency telemetry — `sttTimeMs` in `--json` output, `STT time: …ms` in
  `--verbose`, `TTS time: …ms` for `kesha say --verbose`. (#142, #143)
- macOS AVSpeechSynthesizer dev-build preview (`--features system_tts`);
  release binaries don't ship the sidecar yet. (#141, #144, #147)
- `--debug` flag / `KESHA_DEBUG=1` env traces engine subprocess calls to
  stderr without polluting the stdout pipe. (#149)

### Fixed
- `integration-tests` CI job installs `espeak-ng` on the macOS runner so the
  dynamic link against `libespeak-ng.1.dylib` resolves.

## [1.1.3] — 2026-04-18

First release with **bidirectional voice** — Kesha speaks back.

### Added
- `kesha say` TTS command with Kokoro-82M (English) + Piper VITS (Russian),
  auto-routed by `NLLanguageRecognizer` on input text. Opt-in via
  `kesha install --tts` (~390 MB). Output: WAV mono f32 (24 kHz Kokoro,
  22.05 kHz Piper) to stdout or `--out`. (#125, #126, #129)
- Programmatic API: `say`, `downloadTts` exported from
  `@drakulavich/kesha-voice-kit/core`.

### Fixed
- Build-engine feature matrix mirrors cargo defaults so released binaries
  include `tts`. (#133)
- `LIBCLANG_PATH` set from `llvm-config --libdir` on Linux CI runners so
  bindgen via `espeakng-sys` loads libclang correctly. (#133)

> **Release-notes note**: this release's GitHub notes body originally shipped
> empty because `gh release edit --notes` silently drops content on already
> published releases. Recovered via a direct API PATCH. See `CLAUDE.md` →
> "RELEASE PROCESS".

## [1.0.10] — 2026-04-16

### Changed
- README update for the npm package. No code changes since v1.0.9.

CLI-only release; engine v1.0.2 unchanged.

## [1.0.9] — 2026-04-16

### Added
- `--format` flag: `--format transcript` emits enriched plain text with a
  `[lang: …, confidence: …]` metadata line; `--format json` mirrors `--json`
  for symmetry. Recommended for OpenClaw `type: "cli"` audio providers.

CLI-only release; engine v1.0.2 unchanged.

## [1.0.8] — 2026-04-15

Rolls up OpenClaw-integration iterations v1.0.3–v1.0.8.

### Added
- OpenClaw `MediaUnderstandingProvider` that actually routes audio through
  the local `kesha` CLI (not the earlier stub + invented `configPatch`
  field). `autoPriority.audio: 50` selects Kesha over groq (20) when
  `tools.media.audio` is enabled.
- CLI-only marker releases via `-cli` tag suffix — excluded from
  `build-engine.yml`'s trigger filter so the Rust build is skipped.

### Changed
- Decoupled CLI and engine versioning. `src/engine-install.ts` reads
  `package.json#keshaEngine.version` (fallback: `package.json#version`) when
  deriving the GitHub release URL.
- Postinstall rewritten to probe for `bun` via pure `node:fs` instead of
  shelling out, so OpenClaw's `dangerous-exec` scanner accepts the tarball.
- `openclaw.plugin.json` cleaned up to use the real required fields (`id`,
  proper JSON Schema `configSchema`, `providers`); dropped the bogus
  `configPatch` block.

CLI-only release; engine v1.0.2 unchanged.

## [1.0.2] — 2026-04-15

Patch release. Engine v1.0.2.

## [1.0.0] — 2026-04-14

First stable release. Renamed from `@drakulavich/parakeet-cli`; the
`parakeet` command remains as a backward-compatible alias.

### Added
- Rust engine as a single binary — replaces `onnxruntime-node`, a separate
  Swift binary, and the `ffmpeg` runtime dependency.
- ~19× faster than Whisper on Apple Silicon (CoreML); ~2.5× faster on CPU
  (ONNX).
- 25 languages for speech-to-text; 107 languages for spoken language
  detection.
- OpenClaw skill: `openclaw plugins install @drakulavich/kesha-voice-kit`.
- "Did you mean?" command suggestion for typos.

### Migration from `@drakulavich/parakeet-cli`

```bash
bun remove -g @drakulavich/parakeet-cli
bun install -g @drakulavich/kesha-voice-kit
kesha install   # re-downloads engine + models
```

## [1.0.0-beta.5] — 2026-04-14

Final beta before the 1.0.0 rename / rewrite.
