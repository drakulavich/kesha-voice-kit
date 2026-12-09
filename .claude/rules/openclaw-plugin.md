---
paths:
  - "openclaw.plugin.json"
  - "openclaw-plugin.cjs"
---

# OpenClaw plugin

The plugin routes audio through a `type: "cli"` entry in `tools.media.models` tagged `capabilities: ["audio"]`; OpenClaw treats `tools.media.audio.models` as a legacy key the gateway refuses to start on. Its `dangerous-exec` scanner is a naive regex that also reads comments — never name a forbidden module substring anywhere in `openclaw-plugin.cjs`, not even in a comment. Runbook: `docs/runbooks/openclaw-plugin.md`.
