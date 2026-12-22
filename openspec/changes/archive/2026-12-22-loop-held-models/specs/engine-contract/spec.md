## MODIFIED Requirements

### Requirement: `transcribe --stdin-loop` answers each request as a fresh run would

`kesha-engine transcribe --stdin-loop` SHALL read one JSON request per line, `{"id","args"}`, with `args` parsed as `transcribe` parses its own. It SHALL answer each in order with one stdout line holding all the CLI needs: `{"id","ok","text","asr","warnings","loaded"}` or `{"id","ok":false,"error","loaded"}`. The loop SHALL keep loaded models, and each text SHALL equal a cold `transcribe` of the same file. A failed request SHALL not end the loop. Describe SHALL list `transcribe.stdin_loop`.

#### Scenario: Alternating languages and lengths

- GIVEN GigaAM and Parakeet are installed
- WHEN the loop gets, in order, a 7.5 s Russian file, a 4.2 s English file, a 60 s Russian file built from the fixtures, a 6 s Russian file and the English file again, each with `--asr auto --lang-id`, then a Russian file whose text changes with the language given, with `--asr auto --lang be` and again with `--asr auto --lang ru`, and on a Mac the same file with `--asr cohere --lang en` and then with `--asr cohere --lang de`
- THEN each `text` equals what `kesha-engine transcribe` prints for that file and those flags in a cold run

#### Scenario: Models stay loaded

- WHEN the loop gets two English files in a row
- THEN `loading the speech model` is emitted for the first request only

#### Scenario: A failed request

- WHEN the loop gets a request for a text file and then one for a WAV
- THEN the first answer is `{"id":…,"ok":false,"error":{"code":"E_BAD_AUDIO",…}}` on stdout
- AND the second request gets `ok: true` with its text

#### Scenario: A malformed line

- WHEN the loop reads a line that is not JSON
- THEN it writes `{"id":0,"ok":false,"error":{"code":"E_INVALID_ARG",…}}` and reads the next line

#### Scenario: Stdin closes

- WHEN the CLI closes the loop's stdin
- THEN the Engine exits 0

#### Scenario: Every answer names the loaded models

- GIVEN GigaAM and Parakeet are installed and a new loop runs
- WHEN it gets, with `--asr auto --lang-id`, a 1.2 s Russian file whose language detection is unsure, so Parakeet reads the opening and GigaAM transcribes
- THEN the answer's `loaded` is `["parakeet","gigaam","lang-id"]`

#### Scenario: Language detection fails

- GIVEN Parakeet and the lang-id model are installed
- WHEN a new loop gets 10 ms of silence, on which the opened lang-id model fails, with `--asr auto --lang-id`
- THEN the answer's `asr` has no `language`, and its `loaded` is `["parakeet","lang-id"]`

#### Scenario: A failed request names them too

- GIVEN the loop transcribed an English file with `--asr parakeet`
- WHEN it gets a text file
- THEN the answer has `ok: false` and `loaded` `["parakeet"]`

> *Technical Note — the flag is hidden, as `say --stdin-loop` (`rust/src/say_loop.rs`, #213), which also puts its errors in the stdout frame. Stderr carries only `progress` and `debug` events, and FluidAudio's own log lines as `warn` events that `warnings` leaves out: no answer depends on them, since stdout and stderr are separate pipes with no order between them. `loaded` lists the filled slots of `rust/src/backend/resident.rs::Models` as `parakeet`, `gigaam`, `cohere`, `lang-id`, in that order; `rust/src/transcribe_loop.rs::write_answer` adds it to every line. The VAD model is opened per request and not listed (#1835). The backend cache wraps `create_timed_backend` in `rust/src/transcribe/mod.rs`; GigaAM and Cohere take their language per request (`rust/src/backend/cohere.rs` `CohereBackend::language`; GigaAM's Core ML `lang` row and portable `Encoder::language_vector`), and GigaAM keys its opened Core ML stages by function and compute units (`rust/src/backend/gigaam.rs`); lang-id keeps its session (`rust/src/lang_id.rs::detect_audio_language`).*
