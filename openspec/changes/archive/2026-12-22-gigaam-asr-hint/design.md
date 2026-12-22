## Examples

The line, printed on stderr as the last output of the install:

```text
If you only speak GigaAM's languages (Russian and 11 more), set KESHA_ASR=gigaam to skip language detection; speech in other languages then comes out unreliable.
```

| Input | Expected |
|---|---|
| `kesha install --gigaam` | the line ends stderr, after the star prompt; exit 0 |
| `kesha install`, `kesha install --vad` | no line |
| `kesha install --gigaam --plan` | the plan only, no line |
| `kesha install --gigaam` that fails | the error only, no line |
| `kesha --quiet install --gigaam` | no line, as for the other status output |
| `kesha init`, no TTS, No to VAD and diarization, Yes to GigaAM | the plan lists GigaAM and `Run: kesha install --gigaam`; the line after the install, before `Kesha is ready. Try:` |
| `kesha init`, the same with No to GigaAM (the default) | `Run: kesha install`, no line |
| `KESHA_ASR=gigaam kesha serve --install`, GigaAM installed | after the `installed …` line: `kesha serve: speech model: gigaam` |
| `kesha serve --install`, GigaAM installed, `KESHA_ASR` unset or empty | `kesha serve: speech model: picked by language` |
| `KESHA_ASR=parakeet kesha serve --install`, GigaAM installed | `kesha serve: speech model: parakeet` |
| `kesha serve --install` without GigaAM, or without an Engine that answers | no model line; the service is installed, exit 0 |
| `kesha --quiet serve --install`, GigaAM installed | no model line; the `installed …` line as today |
| `kesha serve --install` that `launchctl` or `systemctl` refuses | the error only, no model line |

The question in `kesha init`, after the one about diarization:

```text
Install GigaAM for speech in Russian and 11 more languages? (~804MB, ~786MB on a Mac; installs VAD as well)
```

## Data

Nothing is stored or sent. `kesha serve --install` reads one value the Engine already reports, the `state` of `gigaam` in `describe`'s `asr.models`.

## Decisions

**D1. `performInstall` prints the line, once, for both commands.** `kesha init` already installs through it, so the choice in `init` needs no second copy. It goes through `log.progress`: stderr, and silent with `--quiet`.

**D2. `kesha init` asks with the yes/no prompt it already has, No by default,** since the download doubles the base install. No platform check: every platform with a released Engine can install GigaAM.

**D3. `kesha serve --install` prints the model line only when GigaAM is installed.** Without GigaAM there is no choice to report, and #1848 leaves those users as they are. The name is what `resolveAsr()` returned for the check `kesha serve` already makes before it installs, the value the service will read from its own copy of `KESHA_ASR`. The line comes after the service is installed, so a refused install prints only its error, and through `log.progress`, as in D1.
