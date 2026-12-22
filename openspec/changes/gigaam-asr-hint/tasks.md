## 1. The change

- [ ] 1.1 `performInstall` prints the line after a GigaAM install (D1)
- [ ] 1.2 `kesha init` offers GigaAM in the overview and as a question, and passes the answer to the plan, the printed command and the install (D2)
- [ ] 1.3 `kesha serve --install` prints the model line (D3)
- [ ] 1.4 `docs/languages.md`, `docs/serve.md`, README, CHANGELOG

## 2. Definition of Done

What each prints today is in brackets.

- [ ] 2.1 Tests assert every row of design Examples but `--quiet` with its exact string, on a fake Engine: `kesha install` and `kesha init` as commands, `init` on a pseudo-terminal, `kesha serve --install` with a fake `launchctl` or `systemctl`
- [ ] 2.2 Those tests go red under `just mutate` of each: the line's text, its `gigaam` condition, the `gigaam` that `init` passes on, the name in the model line, its by-language form and its GigaAM condition
- [ ] 2.3 `grep -c 'KESHA_ASR=gigaam' src/cli/install.ts` prints 1 (0)
- [ ] 2.4 `grep -c 'speech model: ' src/cli/serve.ts` prints 1 (0)
- [ ] 2.5 `bunx openspec validate gigaam-asr-hint --strict` and `just check` pass, and the spec is synced and archived
