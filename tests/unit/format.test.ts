import { describe, expect, test } from "bun:test";
import { formatJsonOutput, formatTextOutput, formatTranscriptOutput, formatVerboseDiagnostics, humanBytes } from "../../src/format";
import { hasErrorRecords } from "../../src/lib";
import type { TranscribeJsonOutput, TranscribeResult } from "../../src/types";

function result(overrides: Partial<TranscribeResult>): TranscribeResult {
  return { file: "a.ogg", text: "hello", ...overrides } as TranscribeResult;
}

describe("humanBytes", () => {
  test("bytes below 1000 stay in B", () => {
    expect(humanBytes(0)).toBe("0 B");
    expect(humanBytes(999)).toBe("999 B");
  });

  test("scales through decimal KB/MB/GB/TB", () => {
    expect(humanBytes(1000)).toBe("1.0 KB");
    expect(humanBytes(1500)).toBe("1.5 KB");
    expect(humanBytes(1000 ** 2)).toBe("1.0 MB");
    expect(humanBytes(1000 ** 3)).toBe("1.0 GB");
    expect(humanBytes(1000 ** 4)).toBe("1.0 TB");
  });

  test("drops decimals at 100+ of a unit", () => {
    expect(humanBytes(150 * 1000)).toBe("150 KB");
    expect(humanBytes(245_386_674)).toBe("245 MB");
    expect(humanBytes(99.4 * 1000)).toBe("99.4 KB");
  });

  test("caps at TB instead of inventing units", () => {
    expect(humanBytes(1000 ** 5)).toBe("1000 TB");
  });
});

describe("formatTextOutput", () => {
  test("single result is bare text", () => {
    expect(formatTextOutput([result({})])).toBe("hello\n");
  });

  test("multiple results get file headers", () => {
    const out = formatTextOutput([result({ file: "a.ogg", text: "one" }), result({ file: "b.ogg", text: "two" })]);
    expect(out).toBe("=== a.ogg ===\none\n\n=== b.ogg ===\ntwo\n");
  });
});

describe("formatTranscriptOutput", () => {
  test("appends lang line with confidence", () => {
    const out = formatTranscriptOutput([result({ textLanguage: { code: "ru", confidence: 0.987, source: "engine" } })]);
    expect(out).toBe("hello\n[lang: ru, confidence: 0.99]\n");
  });

  test("labels confident audio outside the ASR set with the audio language, as JSON lang does (#1463)", () => {
    const zh = result({
      lang: "zh",
      audioLanguage: { code: "zh", confidence: 0.999 },
      textLanguage: { code: "vi", confidence: 0.63, source: "engine" },
    });
    expect(formatTranscriptOutput([zh], () => new Set(["en", "ru"]))).toBe("hello\n[lang: zh, confidence: 1.00]\n");
    expect(formatTranscriptOutput([zh], () => new Set(["vi", "zh"]))).toBe("hello\n[lang: vi, confidence: 0.63]\n");
  });

  test("a guess below the floor names no language, as in JSON lang (#1896)", () => {
    const weakText = result({ lang: "", textLanguage: { code: "ber", confidence: 0.333, source: "tinyld" } });
    expect(formatTranscriptOutput([weakText])).toBe("hello\n");
    const sureAudio = { ...weakText, lang: "hi", audioLanguage: { code: "hi", confidence: 0.91 } };
    expect(formatTranscriptOutput([sureAudio])).toBe("hello\n[lang: hi, confidence: 0.91]\n");
  });

  test("omits lang line when no language fields are present", () => {
    expect(formatTranscriptOutput([result({})])).toBe("hello\n");
  });

  test("multiple results get file headers", () => {
    const out = formatTranscriptOutput([
      result({ file: "a.ogg", text: "one", textLanguage: { code: "en", confidence: 0.75, source: "engine" } }),
      result({ file: "b.ogg", text: "два", textLanguage: { code: "ru", confidence: 0.5, source: "engine" } }),
    ]);
    expect(out).toBe("=== a.ogg ===\none\n[lang: en, confidence: 0.75]\n\n=== b.ogg ===\nдва\n[lang: ru, confidence: 0.50]\n");
  });
});

describe("formatVerboseDiagnostics", () => {
  test("renders language and timing lines without the transcript", () => {
    const out = formatVerboseDiagnostics([
      result({
        audioLanguage: { code: "en", confidence: 0.5 },
        textLanguage: { code: "en", confidence: 0.75, source: "engine" },
        sttTimeMs: 120,
      }),
    ]);
    expect(out).toBe("Audio language: en (confidence: 0.50)\n" + "Text language: en (confidence: 0.75)\n" + "STT time: 120ms\n");
  });

  test("names the speech model, with the reason when the Engine gave one (#1784)", () => {
    expect(formatVerboseDiagnostics([result({ lang: "", asr: { model: "gigaam", reason: "text" } })])).toBe("Speech model: gigaam (text)\n");
    expect(formatVerboseDiagnostics([result({ lang: "", asr: { model: "parakeet" } })])).toBe("Speech model: parakeet\n");
  });

  test("falls back to the legacy lang field without confidence", () => {
    const out = formatVerboseDiagnostics([result({ lang: "fr" })]);
    expect(out).toBe("Text language: fr\n");
  });

  test("multiple results get file headers", () => {
    const out = formatVerboseDiagnostics([result({ file: "a.ogg", text: "one", sttTimeMs: 1 }), result({ file: "b.ogg", text: "two", sttTimeMs: 2 })]);
    expect(out).toBe("=== a.ogg ===\nSTT time: 1ms\n\n=== b.ogg ===\nSTT time: 2ms\n");
  });

  test("renders nothing for an empty batch", () => {
    expect(formatVerboseDiagnostics([])).toBe("");
  });

  test("says when a tinyld guess was too weak to name lang (Exploratory S11-2)", () => {
    const out = formatVerboseDiagnostics([result({ lang: "", textLanguage: { code: "ber", confidence: 0.333, source: "tinyld" } })]);
    expect(out).toBe("Text language: ber (confidence: 0.33, below the 0.5 floor, ignored for lang)\n");
  });

  test("says when the audio guess was too weak to name lang (Exploratory S11-4)", () => {
    const out = formatVerboseDiagnostics([result({ lang: "", audioLanguage: { code: "nn", confidence: 0.267 } })]);
    expect(out).toBe("Audio language: nn (confidence: 0.27, below the 0.5 floor, ignored for lang)\n");
  });
});

describe("formatJsonOutput", () => {
  test("keeps the bare result array recognizable after serialization", () => {
    const output = JSON.parse(formatJsonOutput([result({})])) as TranscribeJsonOutput;

    expect(hasErrorRecords(output)).toBe(false);
    expect(output).toEqual([result({})]);
  });

  test("keeps the results-and-errors envelope recognizable after serialization", () => {
    const errors = [{ file: "missing.ogg", code: "E_INPUT_NOT_FOUND", message: "File not found" }];
    const output = JSON.parse(formatJsonOutput([result({})], errors)) as TranscribeJsonOutput;

    expect(hasErrorRecords(output)).toBe(true);
    if (hasErrorRecords(output)) {
      expect(output).toEqual({ results: [result({})], errors });
    }
  });
});
