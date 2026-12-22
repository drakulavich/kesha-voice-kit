## ADDED Requirements

### Requirement: `kesha serve --install` names the speech model of the service

With GigaAM installed, `kesha serve --install` SHALL print on stderr, after the line that names the service, `kesha serve: speech model: <model>` with the model `KESHA_ASR` names, or `kesha serve: speech model: picked by language` when it is unset or empty. Without GigaAM or with `--quiet` it SHALL print neither.

#### Scenario: Maks installs the service with GigaAM named

- GIVEN GigaAM is installed and `KESHA_ASR=gigaam` is set
- WHEN Maks runs `kesha serve --install`
- THEN stderr has `kesha serve: speech model: gigaam`

#### Scenario: Maks installs the service without naming a model

- GIVEN GigaAM is installed and `KESHA_ASR` is not set
- WHEN Maks runs `kesha serve --install`
- THEN stderr has `kesha serve: speech model: picked by language`

#### Scenario: Ira has no GigaAM

- GIVEN only Parakeet is installed
- WHEN Ira runs `kesha serve --install`
- THEN the output names the service and its URL, and no speech model

#### Scenario: Ira installs the service quietly

- GIVEN GigaAM is installed
- WHEN Ira runs `kesha --quiet serve --install`
- THEN the output names the service and its URL, and no speech model

> *Technical Note — `src/cli/serve.ts`; the model comes from `src/asr-routing.ts::resolveAsr`, and whether GigaAM is installed from `asr.models` of the Engine's `describe`.*
