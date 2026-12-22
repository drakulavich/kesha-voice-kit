## 1. The change

- [x] 1.1 `performInstall` prints the line after a GigaAM install (D1)
- [x] 1.2 `kesha init` offers GigaAM in the overview and as a question, and passes the answer to the plan, the printed command and the install (D2)
- [x] 1.3 `kesha serve --install` prints the model line (D3)
- [x] 1.4 `docs/languages.md`, `docs/serve.md`, README, CHANGELOG

## 2. Definition of Done

- [x] 2.1 Tests assert every row of design Examples with its exact string, on a fake Engine: `kesha install` and `kesha init` as commands, `init` on a pseudo-terminal, `kesha serve --install` with a fake `launchctl` or `systemctl`
- [x] 2.2 Those tests go red under `just mutate` of each: the line's text, its `gigaam` condition, the `gigaam` that `init` passes on, the name in the model line, its by-language form and its GigaAM condition
- [x] 2.3 `bunx openspec validate gigaam-asr-hint --strict` and `just check` pass, and the spec is synced and archived
