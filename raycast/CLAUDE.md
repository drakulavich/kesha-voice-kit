# raycast/ — Raycast extension

Raycast-ecosystem directory: the repo-wide bun rules do NOT apply here. These instructions override any conflicting rule in the root `.claude/rules/` for files in this directory.

- **npm, not bun**: `npm ci`, `npm test` (vitest), `npm run lint` (`ray lint`, which runs no type check). CI runs these in `ci.yml`'s `repo-checks` job on Node 26, except lint goes through `.github/scripts/raycast-lint.sh`, which follows `ray lint` with `tsc --noEmit` (#1333), feeds `ray lint` the vendored `.github/raycast/extension-schema.json` instead of a live fetch (#1292), and stubs the author lookup through `RAY_APIURL` so the lane never calls raycast.com (#1311). A preload fails the lane on any live `www.raycast.com` request. User-facing text about installing the kesha CLI itself still says bun.
- **Upstream mirror**: this extension is synced with `raycast/extensions` (merged as raycast/extensions#29681). Every diff here enlarges the next sync — keep changes focused, no drive-by refactors.
- **Testability convention**: modules take an optional trailing `deps` object for side effects (`spawn`, `kill`, timers, fs); `DictationControllerDeps` carries side effects only — pure helpers are imported directly, never injected. `tests/helpers/fake-process.ts` fakes child processes.
- **UI stays thin**: `dictate-to-clipboard.ts` only wires Raycast's API to `runDictation`, and `dictation-history.tsx` only renders; logic lives in `src/lib/` where vitest can reach it without `@raycast/api`.
- **The Swift helper** (`swift/`) records and draws the capsule; what to do with a recording is decided in `src/lib/dictation-controller.ts`. `ray build` compiles it and needs Xcode; `swift build` in `swift/` needs only the Command Line Tools. CI builds it in `raycast-build`.
