## ADDED Requirements

### Requirement: Duration is read from the container and never measured

The Engine SHALL answer duration from container metadata without decoding, and SHALL report the duration as unknown when the container declares no frame count. It SHALL NOT decode the file to count frames.

#### Scenario: Long audio auto-engages VAD

- GIVEN a two-hour MP3 whose container declares its frame count
- WHEN Ira transcribes it
- THEN the duration is known without decoding, and VAD engages per
  [transcription](../transcription/spec.md)

#### Scenario: A streaming OGG that declares no frame count

- GIVEN an OGG/Opus file with no frame count in the container
- WHEN the Engine probes its duration
- THEN the duration is reported as unknown rather than triggering a full decode
  to find out

> *Technical Note — `rust/src/audio.rs::probe_duration_seconds` divides
> `codec_params.n_frames` by the sample rate and returns `Ok(None)` when either
> is absent.*

## REMOVED Requirements

### Requirement: Duration is probed cheaply and measured only when required

**Reason**: only the timestamps of a file without a declared length needed a measured duration (#1864).
**Migration**: "Duration is read from the container and never measured".
