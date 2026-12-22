## MODIFIED Requirements

### Requirement: The Nix flake is an alternate build path, and never a release gate

The Nix flake SHALL define a from-source Engine build for `aarch64-darwin` and `x86_64-linux` from the `portable` profile, and MAY define the CLI pointed at the Engine the same flake built. Only the Engine derivation (`.#kesha-engine`) SHALL be presented as a usable Nix path; the CLI derivation (`.#kesha`) SHALL NOT be documented as a working install method while its dependency derivation's output hash is an unpopulated placeholder.

#### Scenario: Maks builds the Engine through Nix

- GIVEN Maks has Nix with flakes enabled on Apple Silicon
- WHEN Maks runs `nix build .#kesha-engine`
- THEN the Engine is built from source from the `portable` profile, carrying the
  Pinned Engine version in a file beside the binary
- AND no Sidecar is beside it: Language detection (text) falls back to `swift -e`

#### Scenario: The CLI Nix path is not presented as an install method

- GIVEN the CLI's dependency derivation carries a placeholder output hash that
  no one has populated, so `nix run` / `nix build .#kesha` fail with a hash
  mismatch
- WHEN a user reads the README or `docs/distribution.md`
- THEN no doc presents `nix run` / `nix profile install .#kesha` as a working
  install method — the only documented Nix path is `nix build .#kesha-engine`
- AND the flake still exposes `.#kesha`, so a maintainer with Nix can populate
  the hash (or adopt `bun2nix`) and re-document the CLI path
- AND no release lane fails as a result

> *Technical Note — `flake.nix` exposes `packages.kesha` and
> `packages.kesha-engine`; `kesha-engine` is built with naersk and records
> `package.json#version`, the one version the CLI and the Engine share, into `bin/kesha-engine.version`
> (`flake.nix::kesha-engine`), and the `kesha` wrapper sets `KESHA_ENGINE_BIN`
> to it (`flake.nix::kesha`). The comment above `rustFeatures` in `flake.nix` records why the
> flake cannot build the `darwin` profile (SwiftPM clones offline). `flake.nix::keshaNodeModules` has
> `outputHash = lib.fakeHash`, and the comment above it states
> plainly that `packages.default`, `apps.default`, and any `nix run` /
> `nix profile install .#kesha` invocation fail until it is populated — so the
> docs (README "Other install methods", `docs/distribution.md`) present only
> `nix build .#kesha-engine` as usable and mark the CLI path as not yet
> available (#946). CLAUDE.md states the flake is not a CI gate; `nix-build.yml`
> builds `.#kesha-engine` only, on a pull request that touches the flake and
> weekly, and stays a standalone workflow outside the required checks.*
