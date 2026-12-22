import { describe, test, expect } from "bun:test";
import { parseArgs, renderUsage } from "citty";
import { decode as decodeToon } from "@toon-format/toon";
import {
  createMainCommand,
  completionsCommand,
  doctorCommand,
  initCommand,
  installCommand,
  logsCommand,
  manpageCommand,
  recordCommand,
  statusCommand,
  statsCommand,
  supportBundleCommand,
  sayCommand,
  formatJsonOutput,
  formatToonOutput,
  detectLanguage,
  detectTextLanguageFallback,
  checkLanguageMismatch,
  estimateTranscriptDurationSeconds,
  isDirectoryPath,
  noRecordingBackendMessage,
  resolveOutputFormat,
  resolveRecordArgs,
  shouldReportTranscribeProgress,
  shouldRunAudioLanguageDetection,
  validateTranscribeArgs,
} from "../../src/cli";
import type { ResolvedOutputFormat, TranscribeResult } from "../../src/cli";
import { folderGlobHint, MAIN_VAD_ARGS, normalizeMainCommandArgs } from "../../src/cli/main";
import { getEngineBinPath } from "../../src/engine";
import type { AsrModelCapability } from "../../src/engine/describe";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describeJson } from "../helpers/fake-engine";
import { tempDir } from "../helpers/temp-dir";

function normalizeUsage(usage: string): string {
  return (
    usage
      // Strip ANSI SGR escapes (color/bold/underline). citty colorizes usage when
      // it detects a TTY or a color-forcing env (FORCE_COLOR), so the raw output
      // differs between CI (NO_COLOR) and a local color terminal. The golden
      // strings are plain text — normalize both to that.
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-9;]*m/g, "")
      .replace(/\(kesha v\d+\.\d+\.\d+(?:[-+][^)]+)?\)/g, "(kesha v<version>)")
      .split("\n")
      .map((line) => line.trimEnd())
      .join("\n")
      .trim()
  );
}

type MainCommandArgs = Parameters<typeof validateTranscribeArgs>[0];

function defaultMainArgs(overrides: Partial<MainCommandArgs> = {}): MainCommandArgs {
  return {
    _: [],
    json: false,
    toon: false,
    verbose: false,
    debug: false,
    vad: false,
    "no-vad": false,
    timestamps: false,
    speakers: false,
    itn: false,
    "include-errors": false,
    quiet: false,
    "no-color": false,
    ...overrides,
  };
}

describe("citty negated flags", () => {
  test("production VAD args distinguish exact and camel-case no-vad spellings", () => {
    const exactRawArgs = ["--no-vad"];
    const exact = parseArgs<typeof MAIN_VAD_ARGS>(exactRawArgs, MAIN_VAD_ARGS);
    const camelRawArgs = ["--noVad"];
    const camel = parseArgs<typeof MAIN_VAD_ARGS>(camelRawArgs, MAIN_VAD_ARGS);

    expect(exact.vad).toBe(false);
    expect(exact["no-vad"]).toBe(false);
    expect(normalizeMainCommandArgs(exact, exactRawArgs).noVad).toBe(true);
    expect(camel["no-vad"]).toBe(true);
    expect(normalizeMainCommandArgs(camel, camelRawArgs).noVad).toBe(true);
  });
});

describe("CLI help", () => {
  test("init help contains onboarding and feature options", async () => {
    const usage = await renderUsage(initCommand);
    expect(usage).toContain("Interactive setup guide");
    expect(usage).toContain("--yes");
    expect(usage).toContain("--tts");
    expect(usage).toContain("--vad");
    expect(usage).toContain("--diarize");
  });

  test("doctor help contains JSON and redaction options (#345 P0)", async () => {
    const usage = await renderUsage(doctorCommand);
    expect(usage).toContain("--json");
    expect(usage).toContain("--redact");
    expect(usage).toContain("support diagnostics");
  });

  test("support-bundle help contains archive output option (#345 P0)", async () => {
    const usage = await renderUsage(supportBundleCommand);
    expect(usage).toContain("support-bundle");
    expect(usage).toContain("--output");
    expect(usage).toContain("--include-logs");
    expect(usage).toContain("redacted diagnostics archive");
  });

  test("completions help contains supported shells (#344 P2)", async () => {
    const usage = await renderUsage(completionsCommand);
    expect(usage).toContain("completions");
    expect(usage).toContain("bash | zsh | fish");
  });

  test("manpage help contains command description (#344 P2)", async () => {
    const usage = await renderUsage(manpageCommand);
    expect(usage).toContain("manpage");
    expect(usage).toContain("kesha(1)");
  });

  test("logs help has command description", async () => {
    const usage = await renderUsage(logsCommand);
    expect(usage).toContain("logs");
    expect(usage).toContain("enable");
    expect(usage).toContain("privacy-safe diagnostic logs");
  });

  test("record help contains output and duration options", async () => {
    const usage = await renderUsage(recordCommand);
    expect(usage).toContain("record");
    expect(usage).toContain("--out");
    expect(usage).toContain("--max-seconds");
  });

  test("stats help has command description", async () => {
    const usage = await renderUsage(statsCommand);
    expect(usage).toContain("stats");
    expect(usage).toContain("enable");
  });
});

describe("transcription progress reporting", () => {
  test("reports progress on terminals and redirected stdout unless debug is enabled", () => {
    expect(
      shouldReportTranscribeProgress({
        stderrIsTty: true,
        stdoutIsTty: true,
        debugEnabled: false,
      }),
    ).toBe(true);
    expect(
      shouldReportTranscribeProgress({
        stderrIsTty: false,
        stdoutIsTty: false,
        debugEnabled: false,
      }),
    ).toBe(true);
    expect(
      shouldReportTranscribeProgress({
        stderrIsTty: true,
        stdoutIsTty: true,
        debugEnabled: true,
      }),
    ).toBe(false);
  });
});

describe("audio language detection routing", () => {
  test("estimates transcript duration from segment ends", () => {
    expect(
      estimateTranscriptDurationSeconds([
        { start: 0, end: 2.5, text: "short" },
        { start: 2.5, end: 601, text: "long" },
      ]),
    ).toBe(601);
    expect(estimateTranscriptDurationSeconds([])).toBeNull();
  });

  test("skips whole-file audio language detection for long ASR timelines", () => {
    expect(
      shouldRunAudioLanguageDetection({
        wantsLangId: true,
        transcriptDurationSeconds: 600,
      }),
    ).toBe(true);
    expect(
      shouldRunAudioLanguageDetection({
        wantsLangId: true,
        transcriptDurationSeconds: 601,
      }),
    ).toBe(false);
    expect(
      shouldRunAudioLanguageDetection({
        wantsLangId: false,
        transcriptDurationSeconds: 601,
      }),
    ).toBe(false);
    expect(
      shouldRunAudioLanguageDetection({
        wantsLangId: true,
        transcriptDurationSeconds: null,
      }),
    ).toBe(true);
  });
});

describe("record command validation", () => {
  test("requires --out or --live", () => {
    expect(resolveRecordArgs({})).toEqual({
      ok: false,
      error: "kesha record requires --out <path> (or --live).",
    });
  });

  test("rejects --live combined with --out", () => {
    expect(resolveRecordArgs({ live: true, out: "mic.wav" })).toEqual({
      ok: false,
      error: "kesha record cannot combine --live with --out; --live prints the transcript to stdout.",
    });
  });

  test("accepts --live on its own", () => {
    expect(resolveRecordArgs({ live: true })).toEqual({
      ok: true,
      target: { live: true },
      maxSeconds: 120,
    });
  });

  test("--live still honours --max-seconds validation", () => {
    expect(resolveRecordArgs({ live: true, "max-seconds": "0" })).toEqual({
      ok: false,
      error: "--max-seconds must be an integer between 1 and 3600.",
    });
  });

  test("normalizes default max seconds", () => {
    expect(resolveRecordArgs({ out: "mic.wav" })).toEqual({
      ok: true,
      target: { out: "mic.wav" },
      maxSeconds: 120,
    });
  });

  test("rejects invalid max seconds", () => {
    expect(resolveRecordArgs({ out: "mic.wav", "max-seconds": "0" })).toEqual({
      ok: false,
      error: "--max-seconds must be an integer between 1 and 3600.",
    });
    expect(resolveRecordArgs({ out: "mic.wav", "max-seconds": "1.5" })).toEqual({
      ok: false,
      error: "--max-seconds must be an integer between 1 and 3600.",
    });
    expect(resolveRecordArgs({ out: "mic.wav", "max-seconds": "nope" })).toEqual({
      ok: false,
      error: "--max-seconds must be a finite number.",
    });
  });

  test("noRecordingBackendMessage is E_ENGINE_SPAWN naming the missing engine path and an install hint", () => {
    const message = noRecordingBackendMessage();
    expect(message).toStartWith(`error [E_ENGINE_SPAWN]: No recording backend is installed: no kesha-engine at ${getEngineBinPath()}\n  hint: `);
    expect(message).toMatch(/kesha (install|init)/);
  });
});

describe("directory input rejection (#directory-check)", () => {
  test("isDirectoryPath is true for a directory", () => {
    expect(isDirectoryPath(import.meta.dir)).toBe(true);
  });

  test("isDirectoryPath is false for a regular file", () => {
    expect(isDirectoryPath(import.meta.path)).toBe(false);
  });

  test("isDirectoryPath is false for a nonexistent path", () => {
    expect(isDirectoryPath("/nonexistent/path/does-not-exist")).toBe(false);
  });
});

describe("CLI help golden contracts (#324 P1)", () => {
  test("main help matches the normalized golden output", async () => {
    expect(normalizeUsage(await renderUsage(createMainCommand()))).toBe(`Kesha Voice Kit listens and talks back: local speech for agents and scripts.

Examples:
  kesha audio.ogg          Transcribe an audio file.
  kesha --json audio.ogg   Transcribe with machine-readable output.
  kesha say "hello"        Speak text (text-to-speech).
  kesha init               Guided first-time setup.

Commands:
  completions     Print shell completion script.
  doctor          Collect support diagnostics.
  init            Interactive setup guide for Kesha features.
  install         Download engine and models.
  logs            Manage local privacy-safe diagnostic logs.
  manpage         Print the kesha(1) manpage.
  mcp             Run an MCP server over stdio.
  record          Record microphone audio to a WAV file.
  status          Inspect installed backend.
  say             Synthesize speech from text.
  stats           Manage local anonymous performance stats.
  support-bundle  Create a redacted diagnostics archive.
  uninstall       Remove the engine, models and state Kesha wrote.
 (kesha v<version>)

USAGE kesha [OPTIONS] [AUDIO_FILE]

ARGUMENTS

  AUDIO_FILE    Audio file(s) to transcribe

OPTIONS

             --json    Output results as JSON (Default: false)
             --toon    Output results as TOON (compact, LLM-friendly encoding of the same data as --json) (Default: false)
       --timestamps    Include timestamped transcript segments in JSON/TOON output (Default: false)
         --speakers    Include speaker labels in segments. Needs --json/--toon and darwin-arm64; run \`kesha install --diarize\` first (it installs VAD too). Implies --timestamps, and engages VAD windowing at any duration (so it cannot be combined with --no-vad). (Default: false)
              --itn    Rewrite spoken-form numbers, money, dates and times to written form ("two hundred thirty two" -> "232"). English-only; other languages pass through unchanged. (Default: false)
   --include-errors    With --json or --toon, output { results, errors } so scripts can read per-file failures without parsing stderr (Default: false)
          --verbose    Show language detection details (Default: false)
  --format=<format>    Output format: transcript | json | toon (long-form alias for --json / --toon)
      --lang=<lang>    Expected language code, e.g. en or en-us (see docs/languages.md); warn if mismatch
        --asr=<asr>    Speech model: parakeet | cohere | gigaam (default: KESHA_ASR, else picked by language; cohere and gigaam need kesha install --<model>)
            --debug    Trace engine subprocess calls on stderr (or KESHA_DEBUG=1) (Default: false)
              --vad    Force Silero VAD preprocessing (kesha install --vad first). Without this, VAD auto-engages on audio ≥ 120s. (Default: false)
           --no-vad    Skip VAD and transcribe the whole file in one pass; audio of 5 minutes or more (24 on CoreML) is refused. Incompatible with --speakers (Default: false)
        --no-server    Transcribe in an Engine of its own even while \`kesha serve\` runs (Default: false)
        -q, --quiet    Suppress progress output; print only results and errors (Default: false)
         --no-color    Disable ANSI colors (also via NO_COLOR=1; auto-off when CI=true) (Default: false)`);
  });

  test("install help matches the normalized golden output", async () => {
    expect(normalizeUsage(await renderUsage(installCommand))).toBe(`Download inference engine and models (install)

USAGE install [OPTIONS]

OPTIONS

                           --coreml    Force CoreML backend (macOS arm64) (Default: false)
                             --onnx    Force ONNX backend (Default: false)
                         --no-cache    Re-download even if cached (Default: false)
                             --plan    Show download, disk, and warm-up plan without changing local state (Default: false)
                              --tts    Also install TTS models (English only; add codes for more, e.g. --tts en ru (preview sizes: kesha install --plan)) (Default: false)
                              --vad    Also install Silero VAD (~2.3MB) for long-audio preprocessing (Default: false)
                          --diarize    Also install the Sortformer streaming-diarization model (~245MB, darwin-arm64 only — #199) (Default: false)
                           --cohere    Also install Cohere Transcribe 2.0 Nano (~530MB, darwin-arm64 only): Arabic, Chinese, Japanese, Korean and Vietnamese speech (Default: false)
                           --gigaam    Also install GigaAM Multilingual v2 (~804MB, ~786MB on a Mac) and VAD: Russian and 11 more languages (Default: false)
  --engine-version=<engine_version>    Install this exact engine release instead of the pinned one (expert; the next install returns to the pin)`);
  });

  test("status help matches the normalized golden output", async () => {
    expect(normalizeUsage(await renderUsage(statusCommand))).toBe(`Show backend installation status (status)

USAGE status [OPTIONS]

OPTIONS

  --check    Print nothing; exit 1 with E_MODEL_MISSING unless the engine and ASR model are installed (Default: false)
   --disk    Include recursive cache disk usage (Default: false)
   --json    Output status as JSON (Default: false)`);
  });

  test("say help matches the normalized golden output", async () => {
    expect(normalizeUsage(await renderUsage(sayCommand)))
      .toBe(`Synthesize speech from text (TTS). Writes audio to stdout (or --out file). Defaults to WAV; use --format ogg-opus for messenger-ready voice notes. (say)

USAGE say [OPTIONS] [TEXT]

ARGUMENTS

  TEXT    Text to speak (stdin if omitted)

OPTIONS

              --voice=<voice>    Voice id, e.g. en-am_michael
                --lang=<lang>    Language code, e.g. en-us (default en-us; see docs/languages.md). With no --voice, routes to that language's default voice and skips text-language detection.
                  --out=<out>    Write audio to file instead of stdout (- for stdout)
                --rate=<rate>    Speaking rate 0.5–2.0 (Default: 1.0)
                --list-voices    List the installed voices and exit; kesha install --tts <lang> adds a language
                       --ssml    Parse input as SSML (supports <speak>, <break>; strips unknown tags)
            --format=<format>    Output format: wav (default), ogg-opus (Telegram-ready voice note), or flac (lossless, plays in all browsers incl. Safari). Inferred from --out extension when omitted.
          --bitrate=<bitrate>    Opus bitrate in bits/sec (e.g. 32000). Only with --format ogg-opus.
  --sample-rate=<sample_rate>    Opus encoder sample rate (8000/12000/16000/24000/48000). Only with --format ogg-opus.
           --no-expand-abbrev    Disable acronym auto-expansion for English on ONNX engine builds (FBI → 'ef bee eye'). No effect on macOS arm64 FluidAudio, macos-* or non-English voices, which spell initialisms in their own G2P; the engine warns when the flag is ignored. <say-as interpret-as='characters'> still works.
                    --verbose    Log TTS synthesis time to stderr (Default: false)
                      --debug    Trace engine subprocess calls on stderr (or KESHA_DEBUG=1) (Default: false)`);
  });
});

describe("output formatting", () => {
  test("JSON output: always array, pretty-printed", () => {
    const output = formatJsonOutput([{ file: "a.ogg", text: "Hello", lang: "en" }]);
    const parsed = JSON.parse(output);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toEqual([{ file: "a.ogg", text: "Hello", lang: "en" }]);
    expect(output).toContain("\n");
  });

  test("JSON output: multiple files", () => {
    const output = formatJsonOutput([
      { file: "a.ogg", text: "Hello", lang: "en" },
      { file: "b.mp3", text: "World", lang: "en" },
    ]);
    const parsed = JSON.parse(output);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].file).toBe("a.ogg");
    expect(parsed[1].file).toBe("b.mp3");
  });

  test("JSON output: empty array when no results", () => {
    const output = formatJsonOutput([]);
    expect(JSON.parse(output)).toEqual([]);
  });

  test("JSON output can opt into structured file errors (#324 P1)", () => {
    const output = formatJsonOutput(
      [{ file: "ok.ogg", text: "Hello", lang: "en" }],
      [{ file: "missing.ogg", code: "E_INPUT_NOT_FOUND", message: "File not found" }],
    );
    expect(JSON.parse(output)).toEqual({
      results: [{ file: "ok.ogg", text: "Hello", lang: "en" }],
      errors: [{ file: "missing.ogg", code: "E_INPUT_NOT_FOUND", message: "File not found" }],
    });
  });

  test("JSON output with --include-errors and no errors still uses envelope shape", () => {
    const output = formatJsonOutput([{ file: "ok.ogg", text: "Hello", lang: "en" }], []);
    expect(JSON.parse(output)).toEqual({
      results: [{ file: "ok.ogg", text: "Hello", lang: "en" }],
      errors: [],
    });
  });

  test("JSON output preserves timestamped segments", () => {
    const output = formatJsonOutput([
      {
        file: "a.ogg",
        text: "Hello",
        lang: "en",
        segments: [{ start: 0, end: 1.25, text: "Hello" }],
      },
    ]);
    const parsed = JSON.parse(output);
    expect(parsed[0].segments).toEqual([{ start: 0, end: 1.25, text: "Hello" }]);
  });
});

describe("TOON output (#138)", () => {
  test("round-trips multi-file through decode", () => {
    const input = [
      { file: "a.ogg", text: "Hello", lang: "en" },
      { file: "b.ogg", text: "Hola", lang: "es" },
    ];
    const output = formatToonOutput(input);
    const decoded = decodeToon(output);
    expect(decoded).toEqual(input);
  });

  test("ends with a trailing newline so it composes in pipelines", () => {
    const output = formatToonOutput([{ file: "a.ogg", text: "Hi", lang: "en" }]);
    expect(output.endsWith("\n")).toBe(true);
  });

  test("round-trips the error envelope through decode (#839)", () => {
    const results = [{ file: "a.ogg", text: "Hello", lang: "en" }];
    const errors = [{ file: "b.ogg", code: "E_INPUT_NOT_FOUND", message: "File not found" }];
    expect(decodeToon(formatToonOutput(results, errors))).toEqual({ results, errors });
  });

  test("keeps the envelope shape when there are no errors (#839)", () => {
    const results = [{ file: "a.ogg", text: "Hello", lang: "en" }];
    expect(decodeToon(formatToonOutput(results, []))).toEqual({ results, errors: [] });
  });

  test("decodes to the same data as --json for every mix of optional fields (#1366)", () => {
    const audioLanguage = [{}, { audioLanguage: undefined }, { audioLanguage: { code: "ru", confidence: 0.99 } }];
    const textLanguage = [{}, { textLanguage: undefined }, { textLanguage: { code: "ru", confidence: 0.98, source: "engine" as const } }];
    const segments = [{}, { segments: [] }, { segments: [{ start: 0, end: 1.2, text: "Привет", speaker: 0 }] }];
    const rows: TranscribeResult[] = [];
    for (const a of audioLanguage) {
      for (const t of textLanguage) {
        for (const s of segments) {
          rows.push({ file: `${rows.length}.wav`, text: "", lang: "", ...a, ...t, asr: { model: "gigaam", reason: "text" }, sttTimeMs: 16, ...s });
        }
      }
    }
    const errors = [{ file: "missing.wav", code: "E_INPUT_NOT_FOUND", message: "File not found" }];
    const batches = [...rows.map((r) => [r]), ...rows.flatMap((a) => rows.map((b) => [a, b])), rows, []];

    for (const batch of batches) {
      expect(decodeToon(formatToonOutput(batch))).toStrictEqual(JSON.parse(formatJsonOutput(batch)));
      expect(decodeToon(formatToonOutput(batch, errors))).toStrictEqual(JSON.parse(formatJsonOutput(batch, errors)));
    }
  });
});

describe("output formatting with lang", () => {
  test("JSON output includes empty lang when not detected", () => {
    const output = formatJsonOutput([{ file: "a.ogg", text: "", lang: "" }]);
    const parsed = JSON.parse(output);
    expect(parsed[0].lang).toBe("");
  });
});

describe("language detection", () => {
  test("detects English text", () => {
    const lang = detectLanguage("This is a simple English sentence for testing.");
    expect(lang).toBe("en");
  });

  test("detects Russian text", () => {
    const lang = detectLanguage("Это простое предложение на русском языке для тестирования.");
    expect(lang).toBe("ru");
  });

  test("returns empty string for empty text", () => {
    const lang = detectLanguage("");
    expect(lang).toBe("");
  });

  test("fallback detection reports tinyld's own score and names its source (#941)", () => {
    expect(detectTextLanguageFallback("Это простое предложение на русском языке для тестирования.")).toEqual({
      code: "ru",
      confidence: 1,
      source: "tinyld",
    });
  });

  test("fallback confidence is tinyld's scale, not the Engine's (#941)", () => {
    // A short sample the Engine scores ~0.98 scores 0.2 here — the gap that makes
    // a cross-source confidence threshold wrong, and the reason `source` exists.
    expect(detectTextLanguageFallback("Привет с воркшопа")).toEqual({
      code: "ru",
      confidence: 0.2,
      source: "tinyld",
    });
  });

  test("fallback detection returns undefined for empty text", () => {
    expect(detectTextLanguageFallback("")).toBeUndefined();
  });

  test("checkLanguageMismatch returns null when no expected lang", () => {
    const warning = checkLanguageMismatch(undefined, "en");
    expect(warning).toBeNull();
  });

  test("checkLanguageMismatch returns null when languages match", () => {
    const warning = checkLanguageMismatch("en", "en");
    expect(warning).toBeNull();
  });

  test("checkLanguageMismatch returns warning when languages differ", () => {
    const warning = checkLanguageMismatch("ru", "en");
    expect(warning).toContain("expected language");
    expect(warning).toContain("ru");
    expect(warning).toContain("en");
  });

  test("checkLanguageMismatch returns null when detected is empty", () => {
    const warning = checkLanguageMismatch("en", "");
    expect(warning).toBeNull();
  });

  test("--lang matches case-insensitively and ignores the region subtag (Exploratory S11-1)", () => {
    for (const expected of ["en-us", "EN", "en_US", "en-GB"]) {
      expect(checkLanguageMismatch(expected, "en")).toBeNull();
    }
    expect(checkLanguageMismatch("en", "EN-us")).toBeNull();
  });

  test("--lang still warns on a different primary language, quoting the code as typed", () => {
    expect(checkLanguageMismatch("en-US", "ru")).toBe('warning: expected language "en-US" but detected "ru"');
  });

  test("a three-letter code is compared as a whole subtag, not as a prefix", () => {
    expect(checkLanguageMismatch("eng", "en")).not.toBeNull();
  });
});

describe("sttTimeMs field (#139)", () => {
  test("JSON output preserves sttTimeMs when set", () => {
    const results = [{ file: "a.ogg", text: "Hello", lang: "en", sttTimeMs: 427 }];
    const parsed = JSON.parse(formatJsonOutput(results));
    expect(parsed[0].sttTimeMs).toBe(427);
  });

  test("JSON output omits sttTimeMs when undefined", () => {
    const parsed = JSON.parse(formatJsonOutput([{ file: "a.ogg", text: "Hello", lang: "en" }]));
    expect(parsed[0].sttTimeMs).toBeUndefined();
  });
});

describe("JSON output with lang-id fields", () => {
  test("JSON includes audioLanguage and textLanguage when present", () => {
    const results = [
      {
        file: "a.ogg",
        text: "Hello",
        lang: "en",
        audioLanguage: { code: "en", confidence: 0.94 },
        textLanguage: { code: "en", confidence: 0.98, source: "engine" as const },
      },
    ];
    const parsed = JSON.parse(formatJsonOutput(results));
    expect(parsed[0].audioLanguage).toEqual({ code: "en", confidence: 0.94 });
    expect(parsed[0].textLanguage).toEqual({ code: "en", confidence: 0.98, source: "engine" });
    expect(parsed[0].lang).toBe("en");
  });

  test("JSON omits audioLanguage when not detected", () => {
    const results = [{ file: "a.ogg", text: "Hello", lang: "en" }];
    const parsed = JSON.parse(formatJsonOutput(results));
    expect(parsed[0].audioLanguage).toBeUndefined();
    expect(parsed[0].lang).toBe("en");
  });
});

describe("resolveOutputFormat (#300 regression)", () => {
  // #300: `--format toon` silently fell through to plain text; these lock in the contract.

  describe("boolean flags route to their format", () => {
    test("--json resolves to json", () => {
      const r = resolveOutputFormat({ json: true });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.format).toBe("json");
    });

    test("--toon resolves to toon", () => {
      const r = resolveOutputFormat({ toon: true });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.format).toBe("toon");
    });

    test("no flags resolve to plain text", () => {
      const r = resolveOutputFormat({});
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.format).toBe("text");
    });
  });

  describe("--format string is an alias for the boolean", () => {
    test("--format json resolves to json", () => {
      const r = resolveOutputFormat({ format: "json" });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.format).toBe("json");
    });

    test("--format toon (the bug fixed in #300)", () => {
      const r = resolveOutputFormat({ format: "toon" });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.format).toBe("toon");
    });

    test("--format transcript", () => {
      const r = resolveOutputFormat({ format: "transcript" });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.format).toBe("transcript");
    });
  });

  describe("mutex: --json + --toon are exclusive", () => {
    test("both booleans → error", () => {
      const r = resolveOutputFormat({ json: true, toon: true });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("mutually exclusive");
    });

    test("boolean --json + --format toon → error naming the flags typed (#1473 S1-3)", () => {
      const r = resolveOutputFormat({ json: true, format: "toon" });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("--json and --format toon are mutually exclusive");
    });

    test("boolean --toon + --format json → error naming the flags typed (#1473 S1-3)", () => {
      const r = resolveOutputFormat({ toon: true, format: "json" });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("--format json and --toon are mutually exclusive");
    });

    test("--format transcript + --json → error (Greptile P2 on #300)", () => {
      // Pre-#300: wantsTranscript set but wantsJson checked first → silent JSON.
      const r = resolveOutputFormat({ json: true, format: "transcript" });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error).toContain("--format transcript");
        expect(r.error).toContain("mutually exclusive");
      }
    });

    test("--format transcript + --toon → error", () => {
      const r = resolveOutputFormat({ toon: true, format: "transcript" });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("mutually exclusive");
    });
  });

  describe("unknown --format values are rejected", () => {
    test("--format gibberish → error", () => {
      const r = resolveOutputFormat({ format: "gibberish" });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error).toContain("unknown --format 'gibberish'");
        expect(r.error).toContain("supported: transcript, json, toon");
      }
    });

    test('--format "" → error (empty string is not a valid value)', () => {
      const r = resolveOutputFormat({ format: "" });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("unknown --format");
    });

    test("unknown format wins over mutex (clearer error first)", () => {
      const r = resolveOutputFormat({ json: true, format: "gibberish" });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("unknown --format");
    });
  });

  describe("boolean + --format same value is harmless (idempotent)", () => {
    test("--json --format json resolves to json without a mutex", () => {
      const r = resolveOutputFormat({ json: true, format: "json" });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.format).toBe("json");
    });

    test("--toon --format toon resolves to toon without a mutex", () => {
      const r = resolveOutputFormat({ toon: true, format: "toon" });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.format).toBe("toon");
    });
  });
});

function okFmt(format: "json" | "toon" | "transcript" | "text" = "text"): ResolvedOutputFormat & { ok: true } {
  return { ok: true, format };
}

describe("validateTranscribeArgs guards", () => {
  function validate(argsOverrides: Partial<MainCommandArgs>, rawArgs: string[], fmt: ResolvedOutputFormat & { ok: true }) {
    const parsedVadArgs = parseArgs<typeof MAIN_VAD_ARGS>(rawArgs, MAIN_VAD_ARGS);
    return validateTranscribeArgs(
      defaultMainArgs({
        vad: parsedVadArgs.vad,
        "no-vad": parsedVadArgs["no-vad"],
        ...argsOverrides,
      }),
      rawArgs,
      fmt,
    );
  }

  function expectRejected(argsOverrides: Partial<MainCommandArgs>, rawArgs: string[], fmt: ResolvedOutputFormat & { ok: true }): string {
    const result = validate(argsOverrides, rawArgs, fmt);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected validateTranscribeArgs to reject");
    return result.error;
  }

  function expectAccepted(argsOverrides: Partial<MainCommandArgs>, rawArgs: string[], fmt: ResolvedOutputFormat & { ok: true }) {
    const result = validate(argsOverrides, rawArgs, fmt);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`expected acceptance, got: ${result.error}`);
    return result;
  }

  test("--lang must name a language (#1581)", () => {
    expect(expectRejected({ lang: "xx" }, ["--lang", "xx"], okFmt())).toBe('--lang "xx" is not a language code; pass one such as en, ru or pt-BR.');
    expect(expectRejected({ lang: "" }, ["--lang", ""], okFmt())).toBe('--lang "" is not a language code; pass one such as en, ru or pt-BR.');
    for (const lang of ["en", "EN", "en-US", "en_US", "yue"]) expectAccepted({ lang }, ["--lang", lang], okFmt());
  });

  test("--asr passes with any --lang; the Engine checks the language", () => {
    expectAccepted({ asr: "cohere", lang: "ja" }, ["--asr", "cohere", "--lang", "ja"], okFmt());
    expectAccepted({ asr: "parakeet", lang: "ru" }, ["--asr", "parakeet", "--lang", "ru"], okFmt());
  });

  test("--timestamps without machine-readable output is rejected", () => {
    expect(expectRejected({ timestamps: true }, ["--timestamps"], okFmt())).toContain("--timestamps requires --json");
  });

  test("--timestamps with --json is accepted", () => {
    expect(expectAccepted({ timestamps: true, json: true }, ["--timestamps", "--json"], okFmt("json")).outputFormat).toBe("json");
  });

  test("--speakers without machine-readable output is rejected", () => {
    expect(expectRejected({ speakers: true }, ["--speakers"], okFmt())).toContain("--speakers requires --json");
  });

  test("--speakers with --toon is accepted", () => {
    expect(expectAccepted({ speakers: true, toon: true }, ["--speakers", "--toon"], okFmt("toon")).outputFormat).toBe("toon");
  });

  test("--include-errors without a machine-readable format is rejected", () => {
    expect(expectRejected({ "include-errors": true }, ["--include-errors"], okFmt())).toContain("--include-errors requires --json");
  });

  test("--include-errors with --json is accepted", () => {
    expect(expectAccepted({ "include-errors": true, json: true }, ["--include-errors", "--json"], okFmt("json")).outputFormat).toBe("json");
  });

  test("--include-errors with --toon is accepted (#839)", () => {
    expect(expectAccepted({ "include-errors": true, toon: true }, ["--include-errors", "--toon"], okFmt("toon")).outputFormat).toBe("toon");
  });

  test("--vad and --no-vad are mutually exclusive", () => {
    expect(expectRejected({}, ["--vad", "--no-vad"], okFmt())).toContain("mutually exclusive");
    expect(expectRejected({}, ["--no-vad", "--vad"], okFmt())).toContain("mutually exclusive");
  });

  test("vadMode derives from the production parse and normalization boundary", () => {
    expect(expectAccepted({}, [], okFmt()).vadMode).toBe("auto");
    expect(expectAccepted({}, ["--vad"], okFmt()).vadMode).toBe("on");
    expect(expectAccepted({}, ["--no-vad"], okFmt()).vadMode).toBe("off");
    expect(expectAccepted({}, ["--noVad"], okFmt()).vadMode).toBe("off");
  });

  test("--speakers with --no-vad is rejected (#768)", () => {
    expect(expectRejected({ speakers: true, json: true }, ["--speakers", "--no-vad"], okFmt("json"))).toContain("--speakers cannot be combined with --no-vad");
  });

  test("--speakers alone still routes through auto VAD", () => {
    expect(expectAccepted({ speakers: true, json: true }, ["--speakers", "--json"], okFmt("json")).vadMode).toBe("auto");
  });
});

describe("folderGlobHint (#1385)", () => {
  test("a plain folder is suggested as is, without its trailing slash", () => {
    expect(folderGlobHint("voice-notes/")).toBe("kesha voice-notes/*.ogg");
  });

  test("a folder starting with - gets ./ so the pasted path is not read as a flag", () => {
    expect(folderGlobHint("-notes")).toBe("kesha ./-notes/*.ogg");
  });

  test.skipIf(process.platform === "win32")("a trailing backslash is part of the name outside Windows", () => {
    expect(folderGlobHint("notes\\")).toBe("kesha 'notes\\'/*.ogg");
  });

  test("quotes spaces and escapes apostrophes", () => {
    expect(folderGlobHint("voice notes")).toBe("kesha 'voice notes'/*.ogg");
    expect(folderGlobHint("it's")).toBe("kesha 'it'\\''s'/*.ogg");
  });
});

describe("audio language from the transcribing Engine (asr-languages-from-engine)", () => {
  const posixTest = process.platform === "win32" ? test.skip : test;
  const BE_EVENT = '{"kind":"asr","model":"parakeet","language":{"code":"be","confidence":0.99},"cohere":"unsupported"}';

  /** Runs `kesha <args> note.ogg` against a fake Engine that logs each argv; Belarusian speech at 0.99, text detection says ru at 0.4. */
  async function runKesha(
    args: string[],
    engine: { features: string[]; asr?: { models: AsrModelCapability[] } },
    asrEvent = BE_EVENT,
    extra: Record<string, string> = {},
  ) {
    const dir = tempDir("kesha-lang-id-");
    const log = join(dir, "argv.log");
    const bin = join(dir, "kesha-engine");
    writeFileSync(
      bin,
      `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$1" in
  describe) printf '%s\\n' '${describeJson(engine)}' ;;
  transcribe)
    case " $* " in
      *" --lang-id "*) printf '%s\\n' '${asrEvent}' >&2 ;;
      *" --asr gigaam "*) printf '%s\\n' '{"kind":"asr","model":"gigaam","cohere":"unsupported","reason":"asked"}' >&2 ;;
    esac
    printf 'dobry dzien\\n' ;;
  detect-lang) printf '%s\\n' '{"code":"be","confidence":0.99}' ;;
  detect-text-lang) cat > /dev/null; printf '%s\\n' '{"code":"ru","confidence":0.4}' ;;
  *) exit 2 ;;
esac
`,
    );
    chmodSync(bin, 0o755);
    const audio = join(dir, "note.ogg");
    writeFileSync(audio, "OggS");
    const proc = Bun.spawn([process.execPath, "bin/kesha.js", ...args, audio], {
      stdout: "pipe",
      stderr: "pipe",
      cwd: `${import.meta.dir}/../..`,
      env: {
        ...process.env,
        KESHA_ENGINE_BIN: bin,
        KESHA_CACHE_DIR: join(dir, "cache"),
        HOME: dir,
        KESHA_STATS_DB: join(dir, "stats.sqlite"),
        NO_COLOR: "1",
        KESHA_ASR: undefined,
        ...extra,
      },
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const spawns = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter((line) => !line.startsWith("describe"));
    return { stdout, stderr, exitCode, spawns };
  }

  const parakeet = (languages: string[]) => ({ models: [{ name: "parakeet", languages }] });

  posixTest("kesha --json note.ogg asks the Engine for the language and starts no detect-lang process", async () => {
    const run = await runKesha(["--json"], { features: ["transcribe", "transcribe.lang_id"], asr: parakeet(["en", "ru"]) });
    expect(run.exitCode).toBe(0);
    expect(run.spawns.filter((argv) => argv.startsWith("transcribe"))).toEqual([expect.stringContaining("--lang-id")]);
    expect(run.spawns.filter((argv) => argv.startsWith("detect-lang"))).toEqual([]);
    const [result] = JSON.parse(run.stdout);
    expect(result.audioLanguage).toEqual({ code: "be", confidence: 0.99 });
    expect(result.lang).toBe("be");
    expect(run.stderr).toContain('audio language "be" is not one kesha can transcribe');
  });

  // The rows of the Examples table in openspec/changes/force-gigaam/design.md that need no server.
  const optional = ["transcribe", "transcribe.gigaam", "transcribe.lang_id"];
  posixTest.each([
    ["--asr gigaam", ["--json", "--asr", "gigaam"], {}, optional, "--asr gigaam"],
    ["KESHA_ASR=gigaam", ["--json"], { KESHA_ASR: "gigaam" }, optional, "--asr gigaam"],
    ["--asr gigaam on an Engine without transcribe.lang_id", ["--json", "--asr", "gigaam"], {}, optional.slice(0, 2), "--asr gigaam"],
  ])("%s runs no audio language detection", async (_, args, env, features, sent) => {
    const run = await runKesha(args, { features, asr: parakeet(["en", "ru"]) }, BE_EVENT, env);
    expect(run.exitCode).toBe(0);
    expect(run.spawns.filter((argv) => !argv.startsWith("detect-text-lang"))).toEqual([expect.stringMatching(new RegExp(`^transcribe ${sent} -- `))]);
    const [result] = JSON.parse(run.stdout);
    expect(result.asr).toEqual({ model: "gigaam", reason: "asked" });
    expect(result.lang).toBe("ru");
    expect(result.audioLanguage).toBeUndefined();
  });

  posixTest("--asr gigaam --lang en on Russian speech warns from the text", async () => {
    const run = await runKesha(["--asr", "gigaam", "--lang", "en"], { features: optional, asr: parakeet(["en", "ru"]) });
    expect(run).toMatchObject({ exitCode: 0, stdout: "dobry dzien\n" });
    expect(run.stderr).toContain('expected language "en" but detected "ru"');
    expect(run.stderr).not.toContain("(from audio)");
  });

  posixTest.each([
    ["--asr parakeet over KESHA_ASR=gigaam", ["--json", "--asr", "parakeet"], "gigaam", "--asr parakeet --lang-id"],
    ["an empty KESHA_ASR", ["--json"], "", "--asr auto --lang-id"],
  ])("%s still reports the audio language", async (_, args, KESHA_ASR, sent) => {
    const run = await runKesha(args, { features: optional, asr: parakeet(["en", "ru"]) }, BE_EVENT, { KESHA_ASR });
    expect(run.spawns.filter((argv) => argv.startsWith("transcribe"))).toEqual([expect.stringMatching(new RegExp(`^transcribe ${sent} -- `))]);
    expect(JSON.parse(run.stdout)[0].audioLanguage).toEqual({ code: "be", confidence: 0.99 });
  });

  posixTest("an Engine whose lang-id found nothing gets no detect-lang process either", async () => {
    const run = await runKesha(
      ["--json"],
      { features: ["transcribe", "transcribe.lang_id"], asr: parakeet(["en", "ru"]) },
      '{"kind":"asr","model":"parakeet","cohere":"unsupported"}',
    );
    expect(run.exitCode).toBe(0);
    expect(run.spawns.filter((argv) => argv.startsWith("detect-lang"))).toEqual([]);
    expect(JSON.parse(run.stdout)[0].audioLanguage).toBeUndefined();
  });

  posixTest("a language the Engine's describe adds gets no unsupported-language warning", async () => {
    const run = await runKesha(["--json"], { features: ["transcribe", "transcribe.lang_id"], asr: parakeet(["be", "en", "ru"]) });
    expect(run.exitCode).toBe(0);
    expect(run.stderr).not.toContain("is not one kesha can transcribe");
    expect(JSON.parse(run.stdout)[0].lang).toBe("ru");
  });

  posixTest("a failed --lang-id detection reaches stderr and the warnings with its remedy", async () => {
    const warning = JSON.stringify({
      kind: "warn",
      code: "W_GENERIC",
      message: "Audio language detection failed: lang-id model not installed\n  Fix: run `kesha install` to reinstall the engine and its language-ID model.",
    });
    const run = await runKesha(["--json"], { features: ["transcribe", "transcribe.lang_id"], asr: parakeet(["en", "ru"]) }, warning);
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toContain("Audio language detection failed: lang-id model not installed");
    expect(JSON.parse(run.stdout)[0].warnings).toContain(
      "Audio language detection failed: lang-id model not installed\n  Fix: run `kesha install` to reinstall the engine and its language-ID model.",
    );
  });

  posixTest("Japanese audio on a Mac without Cohere names kesha install --cohere", async () => {
    const run = await runKesha(
      ["--json"],
      {
        features: ["transcribe", "transcribe.lang_id", "transcribe.cohere"],
        asr: {
          models: [
            { name: "parakeet", languages: ["en", "ru"] },
            { name: "cohere", languages: ["en", "ja"], state: "missing" },
          ],
        },
      },
      '{"kind":"asr","model":"parakeet","language":{"code":"ja","confidence":0.99},"cohere":"missing"}',
    );
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toContain('audio language "ja" is not one kesha can transcribe');
    expect(run.stderr).toContain("`kesha install --cohere` adds it on this Mac");
  });

  posixTest("Kazakh audio without GigaAM names kesha install --gigaam, and with it draws no warning", async () => {
    const onGigaam = (model: "parakeet" | "gigaam", state: "missing" | "installed") =>
      runKesha(
        ["--json"],
        {
          features: ["transcribe", "transcribe.lang_id", "transcribe.gigaam"],
          asr: {
            models: [
              { name: "parakeet", languages: ["en", "ru"] },
              { name: "gigaam", languages: ["kk", "ru"], state },
            ],
          },
        },
        `{"kind":"asr","model":"${model}","language":{"code":"kk","confidence":0.99},"cohere":"unsupported"}`,
      );
    const missing = await onGigaam("parakeet", "missing");
    expect(missing.exitCode).toBe(0);
    expect(missing.stderr).toContain('audio language "kk" is not one kesha can transcribe');
    expect(missing.stderr).toContain("`kesha install --gigaam` adds it");
    const installed = await onGigaam("gigaam", "installed");
    expect(installed.exitCode).toBe(0);
    expect(installed.stderr).not.toContain("is not one kesha can transcribe");
  });

  posixTest("a plain kesha note.ogg runs no lang-id", async () => {
    const run = await runKesha([], { features: ["transcribe", "transcribe.lang_id"], asr: parakeet(["en", "ru"]) });
    expect(run.exitCode).toBe(0);
    expect(run.spawns).toEqual([expect.not.stringContaining("--lang-id")]);
  });

  posixTest("an Engine without transcribe.lang_id keeps the detect-lang process", async () => {
    const run = await runKesha(["--json"], { features: ["transcribe"] });
    expect(run.exitCode).toBe(0);
    expect(run.spawns.filter((argv) => argv.startsWith("transcribe"))).toEqual([expect.not.stringContaining("--lang-id")]);
    expect(run.spawns.filter((argv) => argv.startsWith("detect-lang"))).toHaveLength(1);
  });
});
