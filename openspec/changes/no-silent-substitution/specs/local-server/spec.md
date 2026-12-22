## MODIFIED Requirements

### Requirement: The OpenAI transcription endpoint answers with the routed text

`POST /v1/audio/transcriptions` SHALL take a multipart form with the audio in `file`, run a Transcription on the model `KESHA_ASR` names, or else on the one `kesha <file>` would pick, with Language detection (audio) in the same cases, and answer `{"text": …}`. A `response_format` other than `json` and a form without `file` SHALL get 400, and a Transcription error SHALL get its message and Error code in OpenAI's error shape. The `language` and `model` fields SHALL not change the model picked.

#### Scenario: Orca dictates in Russian

- GIVEN Maks installed GigaAM and set Orca's speech model to OpenAI-compatible at `http://127.0.0.1:9950/v1`
- WHEN Orca uploads a 3 s Russian WAV with `model=kesha` and `language=en`
- THEN the answer is 200 with `{"text": …}` holding the Russian text
- AND the Transcription ran on GigaAM

#### Scenario: Maks dictates only in Russian

- GIVEN `KESHA_ASR=gigaam kesha serve` runs and GigaAM is installed
- WHEN Orca uploads a 3 s Russian WAV as the first request
- THEN the answer holds the Russian text, and the log line has `model=gigaam reason=asked` and no `lang=`
- AND `kesha ps` lists `gigaam` without `lang-id`

#### Scenario: Only Parakeet is installed

- GIVEN neither GigaAM nor Cohere is installed
- WHEN Orca uploads a 3 s Russian WAV
- THEN the answer holds Parakeet's text and no Language detection (audio) runs
- AND the log line has `model=parakeet reason=default` and no `lang=`

#### Scenario: Another response format

- WHEN Sona posts a WAV with `response_format=text`
- THEN the answer is 400 with `{"error":{"message":"response_format text is not supported; use json"}}` and no Engine starts

#### Scenario: Not audio

- WHEN Sona posts a text file in `file`
- THEN the answer is 400 with `{"error":{"message": …, "code":"E_BAD_AUDIO"}}`

#### Scenario: No file

- WHEN Sona posts a form without `file`
- THEN the answer is 400 with `{"error":{"message":"POST a form with the audio in \`file\`"}}` and no Engine starts

> *Technical Note — the handler sends the flags of the model `KESHA_ASR` names, or `--asr auto`, never `--lang-id`, to `src/serve/resident.ts::ResidentEngine` on a temp file in a `0700` directory, removed in `finally`; the shape follows the #1812 bridge.*

### Requirement: Each request leaves one log line

The server SHALL write one line to stderr per upload that reaches the Engine queue: `http`, or `file` for `kesha <file>`, model, routing reason, audio language when it was detected, audio length (from a WAV header, `?` otherwise), time waiting and time in the Engine, or the Error code when it failed; `warnings=<count>` when the Engine warned, as for a segment it left out or a failed detection, without the text. A request refused before the queue leaves no line: the response's status and message carry its reason.

#### Scenario: Maks checks how a note was routed

- WHEN Orca's 3 s Russian upload is transcribed
- THEN stderr shows `serve: http model=gigaam reason=audio lang=ru audio=3.0s wait=0ms run=` followed by the milliseconds

#### Scenario: The detection the routing needs fails

- GIVEN GigaAM is installed and the lang-id model cannot read an upload
- WHEN the upload is transcribed
- THEN the line has `model=parakeet reason=default`, no `lang=`, and `warnings=1`

#### Scenario: A failed request

- WHEN an upload fails with `E_BAD_AUDIO`
- THEN stderr shows `serve: http error=E_BAD_AUDIO` with the audio length and the times

> *Technical Note — fields from `RoutedTranscription.asr` and `audioLanguage` (`src/transcribe.ts::RoutedTranscription`).*
