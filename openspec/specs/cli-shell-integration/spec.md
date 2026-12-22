# CLI Shell Integration Specification

## Purpose

This spec covers the surface of `kesha` that makes it pleasant to use in shells
and pipelines: global flags that apply to every subcommand (`--quiet`,
`--no-color`), color-disable rules tied to environment variables, the
unknown-command handler that suggests corrections, `kesha completions` for
shell tab-completion, and `kesha manpage` for the bundled man page. Ira relies
on these for scriptable, colorless output in CI. Maks relies on them for a clean
terminal experience on his Mac.

## Non-Goals

- Per-subcommand flag parsing is handled by citty inside each subcommand, not
  by this layer.
- `KESHA_DEBUG` and debug-log output are not covered here; they are detailed in
  the diagnostics spec.
- Color/quiet semantics inside the Engine subprocess are the Engine contract's
  concern; this spec covers propagation from the CLI.

## Requirements

### Requirement: `--quiet` / `-q` suppresses progress output globally

The CLI SHALL strip `--quiet` and `-q` (and `--quiet=<value>`) from `rawArgs`
before passing them to citty, so the flag is effective for every subcommand
without each one declaring it. When quiet is active, `log.progress` and
`log.status` calls produce no output. `log.warn` and `log.error` always print
regardless of quiet.

#### Scenario: Ira runs a transcription in quiet mode

- GIVEN the Engine and models are installed
- WHEN Ira runs `kesha --quiet standup.ogg`
- THEN stdout contains only the transcript text
- AND no spinner or progress lines appear on stderr
- AND the process exits 0

#### Scenario: Quiet applied to a subcommand

- WHEN Ira runs `kesha -q say --voice en-am_michael "hello"`
- THEN no progress lines appear on stderr
- AND the synthesized audio still goes to stdout

#### Scenario: Warnings still appear under quiet

- GIVEN GigaAM is installed and the lang-id model fails on `note.ogg`
- WHEN Ira runs `kesha --quiet note.ogg`
- THEN the warning that Audio language detection failed still appears on stderr
- AND the process exits 0

> *Technical Note — `src/cli/context.ts::resolveQuietMode` strips
> `--quiet` / `-q` from `rawArgs` pre-parse and `src/cli/context.ts::applyCliContext`
> sets `log.quietEnabled`. `log.progress` and `log.status` check
> `log.quietEnabled` before writing; `log.warn` and `log.error` do not. Source:
> `src/log.ts::log`.*

### Requirement: `--no-color` disables ANSI color universally

The CLI SHALL resolve color mode from `--no-color`, the `CI` environment
variable, and the `NO_COLOR` environment variable before any subcommand runs.
A bare or truthy `--no-color`, or a truthy `CI`, SHALL disable color, and
`--no-color=false` SHALL re-enable it even when `CI=true`. A non-empty `NO_COLOR`
exported before the process started SHALL keep color off: a later
`--no-color=false` cannot override it.

#### Scenario: Ira pipes output in CI

- GIVEN `CI=true` is set in the environment
- WHEN Ira runs `kesha status`
- THEN all output is plain text with no ANSI escape codes
- AND `process.env.NO_COLOR` is `"1"` when the Engine is spawned

#### Scenario: Developer explicitly re-enables color in CI

- GIVEN `CI=true` in the environment
- WHEN Maks runs `kesha --no-color=false say "hello"`
- THEN ANSI color sequences appear in the output
- AND `NO_COLOR` is cleared from the process environment

#### Scenario: User-exported NO_COLOR is never cleared

- GIVEN `NO_COLOR=1` was exported before the process started
- WHEN a subcommand completes and the CLI processes a second invocation with
  `--no-color=false`
- THEN `process.env.NO_COLOR` is still set (not deleted by the CLI)

#### Scenario: `--no-color=0` re-opts in from a flag value

- WHEN Maks runs `kesha --no-color=0 say "hello"`
- THEN color is enabled (falsey grammar treats `"0"` as false)

> *Technical Note — `src/cli/context.ts::resolveColorMode` evaluates
> only the `--no-color` flag and `CI`; the `NO_COLOR` env var is honored by
> picocolors at import time (`src/log.ts::colors`), not inside `resolveColorMode`.
> The `src/log.ts::FALSEY_VALUES` set is `{"", "0", "false",
> "no", "off"}`. `src/cli/context.ts::USER_FORCED_NO_COLOR` is captured once at
> module import and is used by `src/cli/context.ts::applyColorEnv` to decide
> whether re-enabling may clear `NO_COLOR` from `process.env`. The
> `src/log.ts::setColorEnabled` toggle swaps picocolors between its full and
> no-op colorizers. `--no-color` is stripped from `rawArgs` so citty never sees
> it. A truthy `CI` covers GitHub Actions, GitLab, CircleCI and any CI system that
> sets `CI=true`. A user-exported `NO_COLOR` is a user-level preference decided at
> import, which is why no flag read later can override it.*

### Requirement: Color flag and environment values share one falsey grammar

The CLI SHALL read the empty string, `"0"`, `"false"`, `"no"` and `"off"` (case-insensitive, trimmed) as false in a `--no-color=<value>` flag and in the `CI` environment variable, and any other non-empty value as true. `NO_COLOR` follows no-color.org instead: any non-empty value, `"0"` included, disables color.

#### Scenario: A falsey CI value leaves color on

- GIVEN `CI=" Off "` is set in Maks's terminal
- WHEN Maks runs `kesha status`
- THEN the CLI does not disable color on account of `CI`

#### Scenario: An unrecognised flag value counts as true

- WHEN Ira runs `kesha --no-color=maybe status`
- THEN all output is plain text with no ANSI escape codes

#### Scenario: NO_COLOR=0 still disables color

- GIVEN `NO_COLOR=0` is exported in Maks's terminal
- WHEN Maks runs `kesha status`
- THEN all output is plain text with no ANSI escape codes

> *Technical Note — `src/log.ts::isFalsey` trims and lower-cases the value
> before looking it up in `src/log.ts::FALSEY_VALUES`; the flag parser and
> `resolveColorMode` (for `CI`) call it. picocolors decides `NO_COLOR` at import
> with `!!env.NO_COLOR`, which is the no-color.org rule. `USER_FORCED_NO_COLOR`
> still runs `NO_COLOR` through `isFalsey`, so a falsey user value such as `"0"`
> counts as not forced and `applyColorEnv` may clear it; the Engine reads no
> `NO_COLOR`, so nothing a user sees changes.*

### Requirement: The CLI's color decision reaches Engine subprocesses

When the CLI disables color, it SHALL set `NO_COLOR=1` in `process.env` so that Engine subprocesses spawned later in the same process also see it. When it re-enables color, it SHALL clear `NO_COLOR` from `process.env` only if the CLI itself set it; a user-exported `NO_COLOR` SHALL never be cleared.

#### Scenario: Maks's `--no-color` reaches the Engine

- GIVEN `NO_COLOR` is not exported
- WHEN Maks runs `kesha --no-color say "hello"`
- THEN the Engine subprocess is spawned with `NO_COLOR=1` in its environment

#### Scenario: Re-enabling color keeps Ira's exported NO_COLOR

- GIVEN Ira exported `NO_COLOR=1` before the process started
- WHEN Ira runs `kesha --no-color=false say "hello"`
- THEN the Engine subprocess still sees `NO_COLOR=1`

> *Technical Note — `src/cli/context.ts::applyColorEnv` sets or clears
> `NO_COLOR`, guarded by `src/cli/context.ts::USER_FORCED_NO_COLOR`, which is
> captured once at module import.*

### Requirement: Unknown non-path tokens produce a Levenshtein suggestion and exit 2

The CLI SHALL print an `E_INVALID_ARG` "unknown command" error when the first non-flag,
non-path argument matches no known subcommand, suggest the closest known
command by Levenshtein distance when one is within distance ≤ 3 and ≤ 40% of the
candidate length, always print a hint that audio files need a path-like form, and
exit 2 without spawning the Engine.

A token is path-like if it contains `.` or `/` or names an existing file; a
path-like first argument SHALL route to transcription.

#### Scenario: Maks typos a subcommand

- WHEN Maks runs `kesha instal`
- THEN stderr contains `error [E_INVALID_ARG]: unknown command 'instal'`
- AND stderr contains `(Did you mean install?)`
- AND stderr contains `If this is an audio file, pass a path like './instal'.`
- AND the process exits 2

#### Scenario: Completely unrecognised token with no close match

- WHEN Ira runs `kesha xyzzy`
- THEN stderr contains `error [E_INVALID_ARG]: unknown command 'xyzzy'`
- AND no "Did you mean" line appears (distance exceeds threshold)
- AND the path hint still appears
- AND the process exits 2

#### Scenario: Extensionless file that exists routes to transcription

- GIVEN a file named `meeting` exists in the working directory
- WHEN Maks runs `kesha meeting`
- THEN the CLI routes to the main transcription command (not the unknown-command
  handler)

#### Scenario: Path-like token with extension routes to transcription

- WHEN Ira runs `kesha standup.ogg`
- THEN the CLI routes to the main transcription command (not the unknown-command
  handler), even though `standup.ogg` is not a known subcommand

> *Technical Note — `src/cli/dispatch.ts::isPathLike` returns true when
> the token contains `.` or `/` or `existsSync` returns true.
> `src/suggest-command.ts::suggestCommand` uses `fastest-levenshtein`; its
> threshold is `Math.min(3, Math.ceil(match.length * 0.4))`.
> The suggestion is suppressed when `suggestion === firstArg` (exact case-fold
> match already returned by the handler).*

### Requirement: Unknown options are rejected before any command runs

The CLI SHALL reject an option that the invoked command (the transcription form or a subcommand) does not declare with one stderr line, `error [E_INVALID_ARG]: unknown option <flag>`, naming what was removed for `--speakers`, `--diarize` and `--timestamps`, else the closest declared flag within the unknown-command edit-distance threshold, exit 2, and nothing on stdout, before any input is opened or any Engine is spawned. The value following an unknown option is never promoted to an input path.

#### Scenario: Ira misspells a flag that has a near miss

- WHEN Ira runs `kesha --include-error --json call.ogg`
- THEN stderr is exactly `error [E_INVALID_ARG]: unknown option --include-error (did you mean --include-errors?)`
- AND stdout is empty
- AND the process exits 2 without opening `call.ogg` or spawning the Engine

#### Scenario: Maks passes an unknown option with a value

- WHEN Maks runs `kesha --languge en call.ogg`
- THEN stderr names `--languge` as an unknown option
- AND `en` is not reported as a missing file
- AND the process exits 2

#### Scenario: A subcommand rejects the same way

- WHEN Ira runs `kesha say --voic en-am_michael "hello"`
- THEN stderr is `error [E_INVALID_ARG]: unknown option --voic (did you mean --voice?)`
- AND the process exits 2 without spawning the Engine

#### Scenario: Maks still asks for speaker labels

- WHEN Maks runs `kesha --json --speakers call.ogg`
- THEN stderr is exactly `error [E_INVALID_ARG]: unknown option --speakers (speaker labels were removed in 2.13.0)`
- AND stdout is empty
- AND the process exits 2 without opening `call.ogg` or spawning the Engine

#### Scenario: Ira's setup script still installs the speaker-label model

- WHEN Ira runs `kesha install --diarize` or `kesha init --yes --diarize`
- THEN stderr is exactly `error [E_INVALID_ARG]: unknown option --diarize (speaker labels were removed in 2.13.0)`
- AND the process exits 2 and nothing is downloaded

#### Scenario: Sona's script still asks for timestamps

- WHEN Sona runs `kesha --json --timestamps call.ogg`
- THEN stderr is exactly `error [E_INVALID_ARG]: unknown option --timestamps (timestamps were removed in 2.13.0)`
- AND stdout is empty
- AND the process exits 2 without opening `call.ogg` or spawning the Engine

#### Scenario: Declared spellings stay legal

- WHEN Maks runs `kesha --no-vad --lang en call.ogg`
- THEN no unknown-option error is raised, because `--no-vad` and `--lang` are declared and `en` is `--lang`'s value

> *Technical Note — `src/cli/options.ts::findUnknownOption` walks the raw argv
> against the invoked command's citty `args` (long names, their camelCase
> spellings, `--no-<boolean>`, single-letter aliases, `--help`/`--version`), skipping
> the value of a declared string flag and everything after `--`;
> `src/cli/dispatch.ts::runCli` calls `rejectUnknownOptions` after loading the
> command and before `runMain`. The suggestion reuses
> `src/suggest-command.ts::suggestCommand`. Pinned by the "unknown option"
> case in `tests/integration/cli-contracts.test.ts` and
> `tests/unit/cli-options.test.ts`. Rejecting before any input is opened keeps the
> cost of the error independent of the input.*

### Requirement: Usage errors the CLI refuses carry the `E_INVALID_ARG` code

Every usage error the CLI answers before doing any work — a contradictory or malformed flag combination, a value out of range, a missing required argument, an unrecognised action name — SHALL print one stderr line of the form `error [E_INVALID_ARG]: <message>` and exit 2, on the transcription form and on every subcommand, so a script can match the stable code rather than the wording.

#### Scenario: Ira's script matches the code on a transcription flag conflict

- WHEN Ira runs `kesha --json --toon call.ogg`
- THEN stderr contains `error [E_INVALID_ARG]: --json and --toon are mutually exclusive`
- AND the process exits 2

#### Scenario: A subcommand's own usage error is coded the same way

- WHEN Maks runs `kesha say --rate 9 "hello"`
- THEN stderr contains `error [E_INVALID_ARG]: --rate must be between 0.5 and 2.0.`
- AND the process exits 2 without spawning the Engine

#### Scenario: An action-style subcommand is coded the same way

- WHEN Ira runs `kesha stats retention soon`
- THEN stderr contains `error [E_INVALID_ARG]: usage: kesha stats retention <days|off>`
- AND the process exits 2

> *Technical Note — `src/cli/options.ts::renderInvalidArg` renders the line;
> the callers are the two validators in `src/cli/main.ts::createMainCommand`,
> `src/cli/say.ts` (flag resolution and the missing-text refusal),
> `src/cli/record.ts` (argument resolution) and
> `src/cli/action-result.ts::emitActionResult` for `logs` and `stats`. Pinned
> by `tests/integration/error-codes-cli.test.ts` and the "validation errors"
> case in `tests/integration/cli-contracts.test.ts`.*

### Requirement: Global flags typed before a subcommand name reach the subcommand

The CLI SHALL treat flag-shaped tokens that precede a subcommand name as that subcommand's flags, so a flag the subcommand does not declare is reported as an unknown option. When a leading flag carries a separate value, so the subcommand name is not the first non-flag token, the CLI SHALL refuse with `error [E_INVALID_ARG]: put global flags after the subcommand: kesha <name> ...` and exit 2. In neither case SHALL the subcommand name be read as an input file.

#### Scenario: Maks types the global flag first

- WHEN Maks runs `kesha --debug record --out take.wav --max-seconds 0`
- THEN the `record` subcommand answers, rejecting `--max-seconds 0` with its own coded usage error
- AND stderr never says `record: ... File not found`

#### Scenario: The leading flag is one the subcommand does not have

- WHEN Ira runs `kesha --json record --out take.wav`
- THEN stderr is `error [E_INVALID_ARG]: unknown option --json`
- AND the process exits 2

#### Scenario: A valued leading flag hides the subcommand name

- WHEN Ira runs `kesha --lang en record --out take.wav`
- THEN stderr contains `error [E_INVALID_ARG]: put global flags after the subcommand: kesha record ...`
- AND the process exits 2 without spawning the Engine

> *Technical Note — `src/cli/dispatch.ts::hoistLeadingFlags` moves the leading
> flag-shaped tokens (anything starting with `-` other than `--`) behind the
> first token when that token is a dispatchable subcommand name;
> `src/cli/dispatch.ts::runCli` refuses, before the transcription form parses,
> a token that names a subcommand and is not an existing file. Pinned by the S3-F3 case in
> `tests/integration/cli-contracts.test.ts` and `tests/unit/dispatch.test.ts`.*

### Requirement: `kesha completions <shell>` prints a bundled completion script

The CLI SHALL print the bundled shell completion script for `bash`, `zsh`, or
`fish` to stdout and exit 0. A missing or unknown shell argument SHALL leave
stdout empty, print `error [E_INVALID_ARG]: <message>` and the usage line to
stderr, and exit 2.

Each script SHALL keep the shell's own file-path completion for the positional
audio file: where the script has no candidate of its own (a word that is not a
subcommand or option), the shell SHALL fall back to filename completion.

#### Scenario: Maks installs zsh completions

- WHEN Maks runs `kesha completions zsh`
- THEN stdout contains the zsh completion script
- AND the process exits 0

#### Scenario: Unknown shell

- WHEN Ira runs `kesha completions powershell`
- THEN stderr contains `error [E_INVALID_ARG]: unknown shell 'powershell' (bash, zsh or fish)` and `usage: kesha completions <bash|zsh|fish>`
- AND stdout is empty
- AND the process exits 2

#### Scenario: Forgotten shell name in the install gesture

- WHEN Maks runs `kesha completions > ~/.zsh/_kesha`
- THEN stderr contains `error [E_INVALID_ARG]: missing shell (bash, zsh or fish)` and the usage line
- AND `~/.zsh/_kesha` is left empty
- AND the process exits 2

#### Scenario: Maks completes an audio path after installing the script

- GIVEN the bundled script for Maks's shell is installed and `meeting.ogg` is in the working directory
- WHEN Maks types `kesha mee` and presses Tab
- THEN the shell completes `meeting.ogg`, as it would with no kesha script installed
- AND `kesha ins` + Tab still completes the `install` subcommand

> *Technical Note — `src/cli/completions.ts::completionsCommand`. The script is the
> bundled `completions/kesha.<shell>` file. An empty stdout on a usage error means a
> redirected install gesture never writes a partial script that a shell would try to
> source. `kesha <audio_file>` is the primary invocation, so keeping file-path
> completion means installing the completions never completes less than the bare
> shell did. `src/cli/completions.ts::SHELL_SCRIPTS` maps `bash → kesha.bash`,
> `zsh → kesha.zsh`, `fish → kesha.fish`. Each script is inlined at build time
> with an `import … with { type: "text" }` declaration rather than read through
> `import.meta.url`, because that URL escapes the embedded filesystem in the
> compiled `.deb`/`.rpm` binary (#914). The positional is optional to citty so a
> missing shell reaches the same `run` as an unknown one and exits 2 with the coded
> line, instead of citty's own usage on stdout and exit 1 (S10-1). The
> file-path fallback is `complete -o default` in bash, `_files` beside the
> command list and a `'*:audio file:_files'` spec in zsh, and no global
> `complete -c kesha -f` in fish (S10-2); `src/shell-artifacts.ts` renders all
> three and `tests/unit/shell-artifacts.test.ts` pins the generated text rather
> than spawning a shell.*

### Requirement: `kesha manpage` prints the bundled kesha(1) man page

The CLI SHALL print the content of the bundled `man/kesha.1` file to stdout
and exit 0. No arguments are accepted.

#### Scenario: Maks reads the man page

- WHEN Maks runs `kesha manpage`
- THEN stdout contains the kesha(1) man-page in troff/groff format
- AND the process exits 0

> *Technical Note — `src/cli/manpage.ts::manpageCommand`. The page is inlined
> at build time with an `import … with { type: "text" }` declaration rather than
> read through `import.meta.url` (#914), and written directly to
> `process.stdout` — no colorization.*

### Requirement: `--version` prints the CLI version and nothing else

The CLI SHALL print its own version — the version of the installed CLI package, not the Engine's — to stdout as a bare SemVer string, write nothing to stderr, and exit 0.

#### Scenario: Ira pins a version in a CI script

- WHEN Ira runs `kesha --version`
- THEN stdout is a bare SemVer string such as `1.28.0`, optionally with a
  prerelease suffix
- AND stderr is empty
- AND the process exits 0

#### Scenario: The Engine is not installed

- GIVEN no Engine binary is present
- WHEN Ira runs `kesha --version`
- THEN it still prints the CLI version and exits 0, because the CLI version does
  not depend on the Engine

> *Technical Note — citty renders `meta.version`, set from `packageVersion`
> in `src/cli/main.ts::createMainCommand`, which reads `package.json#version`
> via `src/package-info.ts::packageVersion`. The Pinned Engine version is a separate field and is
> surfaced by `kesha status`, not here. Asserted by the "entrypoint help,
> version, and empty invocation keep stable stream contracts" test in
> `tests/integration/cli-contracts.test.ts`.*

### Requirement: `--help` prints usage to stdout, a bare invocation prints it to stderr, and they differ in Exit code

The CLI SHALL print usage to stdout with an empty stderr when help was asked for, exiting 0. When the CLI was invoked with no input at all — no arguments, or output flags such as `--json` with no files — it SHALL leave stdout empty, print `error [E_INVALID_ARG]: no input file` followed by the same usage block on stderr, and exit 2, so a script that lost its argument fails as a usage error and a consumer that asked for JSON never receives prose on stdout.

#### Scenario: Maks asks what the CLI can do

- WHEN Maks runs `kesha --help`
- THEN stdout names the product, the transcription form, and the flags of the
  top-level transcription command
- AND stderr is empty
- AND the process exits 0

#### Scenario: Ira invokes the CLI with no arguments in a script

- WHEN `kesha` runs with no arguments
- THEN stderr carries `error [E_INVALID_ARG]: no input file` and a usage block starting with the
  `kesha <audio_file> [audio_file ...]` form
- AND stdout is empty
- AND the process exits 2

#### Scenario: The usage block names every dispatchable subcommand

- GIVEN every subcommand `SUBCOMMANDS` dispatches
- WHEN Ira reads the bare-invocation block on stderr to discover the command set
- THEN each dispatchable subcommand — including `init` and `mcp` — is named in
  the listing
- AND adding a subcommand without listing it fails a unit test (#938)

> *Technical Note — the no-argument usage block is a hand-maintained string,
> `USAGE_MESSAGE` in `src/cli/main.ts`, which must mirror the `SUBCOMMANDS`
> registry in `src/cli/dispatch.ts`; `src/cli/main.ts` writes the coded line and then the
> block to stderr, followed by `process.exit(2)` (S1-1). `tests/integration/cli-contracts.test.ts` iterates
> `SUBCOMMAND_NAMES` and asserts each appears in the bare-invocation usage, so the two
> lists can no longer drift apart (#938). `--help` is citty's own renderer over
> the main command's `meta` and `args`, so it shows the transcription flags, not
> each subcommand's. Both stream contracts are asserted in
> `tests/integration/cli-contracts.test.ts`.*

### Requirement: Result-producing commands follow the stdout-purity principle

The CLI SHALL write only the primary result to stdout for commands whose
stdout is the deliverable (transcription, `say` without `--out`, JSON/TOON
output, completion scripts, the man page); spinner, status, warning, error,
and debug output SHALL go to stderr so the result can be piped without
filtering.

#### Scenario: Ira pipes a JSON transcript to jq

- WHEN Ira runs `kesha --json call.ogg | jq '.[] | .text'`
- THEN `jq` receives clean JSON on stdin with no interleaved progress text
- AND stderr carries any spinner or warning lines

> *Technical Note — `log.info` and `log.success` use `console.log` (stdout);
> `log.warn`, `log.error`, `log.status`, and `log.progress` use
> `process.stderr.write` to avoid Bun's startup-frozen TTY auto-red that
> `console.error` would apply. `log.progress` is used only in install flows
> (`src/progress.ts`, `src/engine-install.ts`); it writes to stderr (#945) so
> that no non-result output reaches stdout even once install grows a
> machine-readable mode. Source: `src/log.ts::log`.*

### Requirement: Directory arguments are rejected before work starts
When a positional argument is a directory, the CLI SHALL print `<path>: error [E_INVALID_ARG]: is a directory (expected an audio file)` and exit 2 before any progress output or engine spawn, because the rejection is the CLI's own argument check rather than a runtime failure.

#### Scenario: passing a directory
- **WHEN** a user runs `kesha /tmp`
- **THEN** the CLI prints the is-a-directory message, exits 2, and no progress bar or engine invocation occurs

#### Scenario: a directory among real files
- **WHEN** Ira runs `kesha /tmp good.ogg` with the Engine installed
- **THEN** `good.ogg` is still transcribed, the directory is reported with `E_INVALID_ARG`, and the process exits 2

### Requirement: Unknown commands suggest near misses
When the first positional token is not a file and not a known subcommand, the CLI SHALL suggest the closest subcommand name when one is within edit distance, and for near-misses of "transcribe" SHALL additionally state that transcription is invoked by passing the audio path directly.

#### Scenario: typo of a subcommand
- **WHEN** a user runs `kesha statsu`
- **THEN** the output suggests `stats`

#### Scenario: typo of transcribe
- **WHEN** a user runs `kesha transcrib`
- **THEN** the output explains transcription is invoked as `kesha <audio-file>` in addition to the existing file hint

## Open Issues

- `--no-color` is not forwarded to the Engine subprocess explicitly; it relies
  on `process.env.NO_COLOR` propagation. If the Engine is spawned via a shell
  wrapper that resets the environment, the Engine may still produce ANSI codes.
- There is no `--color` flag to force color on when stdout is not a TTY (e.g.
  inside tmux with `TERM=dumb`); `FORCE_COLOR` from picocolors is the current
  workaround.
