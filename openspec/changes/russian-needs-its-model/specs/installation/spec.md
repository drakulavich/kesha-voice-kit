## MODIFIED Requirements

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
