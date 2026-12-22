## MODIFIED Requirements

### Requirement: The OpenAI transcription endpoint answers with the routed text

`POST /v1/audio/transcriptions` SHALL take a multipart form with the audio in `file`, run a Transcription on the model `KESHA_ASR` names, or else with Language detection (audio), and answer `{"text": …}`. A `response_format` other than `json` and a form without `file` SHALL get 400, and a Transcription error SHALL get its message and Error code in OpenAI's error shape. The `language` and `model` fields SHALL not change the model picked.

#### Scenario: Orca dictates in Russian

- GIVEN Maks installed GigaAM and set Orca's speech model to OpenAI-compatible at `http://127.0.0.1:9950/v1`
- WHEN Orca uploads a 3 s Russian WAV with `model=kesha` and `language=en`
- THEN the answer is 200 with `{"text": …}` holding the Russian text
- AND the Transcription ran on GigaAM

#### Scenario: Maks dictates only in Russian

- GIVEN `KESHA_ASR=gigaam kesha serve` runs and GigaAM is installed
- WHEN Orca uploads a 3 s Russian WAV
- THEN the answer holds the Russian text, and the log line has `model=gigaam reason=asked` and no `lang=`
- AND `kesha ps` lists `gigaam` without `lang-id`

#### Scenario: The named model is missing

- GIVEN `KESHA_ASR=gigaam kesha serve` runs and GigaAM is not installed
- WHEN Orca uploads a WAV
- THEN the answer is 500 with `"code":"E_MODEL_MISSING"` and a message naming `kesha install --gigaam`

#### Scenario: Another response format

- WHEN Sona posts a WAV with `response_format=text`
- THEN the answer is 400 with `{"error":{"message":"response_format text is not supported; use json"}}` and no Engine starts

#### Scenario: Not audio

- WHEN Sona posts a text file in `file`
- THEN the answer is 400 with `{"error":{"message": …, "code":"E_BAD_AUDIO"}}`

#### Scenario: No file

- WHEN Sona posts a form without `file`
- THEN the answer is 400 with `{"error":{"message":"POST a form with the audio in \`file\`"}}` and no Engine starts

> *Technical Note — the handler calls `transcribeWithSegments(path, { langId: true, signal })` (`src/transcribe.ts::transcribeWithSegments`) on a temp file in a `0700` directory, removed in `finally`; the shape follows the #1812 bridge.*
