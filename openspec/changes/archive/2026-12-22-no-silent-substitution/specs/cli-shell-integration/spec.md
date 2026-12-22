## MODIFIED Requirements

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
