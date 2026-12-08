import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { asrFlagError, COHERE_PLAN_PATHS, cohereAvailability, cohereAwareWarning, needsLanguageDetection, resolveAsrModel } from "../../src/asr-routing";
import { isolateEngineCache } from "../helpers/fake-engine";
import { buildTranscribeArgs } from "../../src/engine";
import { KeshaError } from "../../src/engine/events";

function thrown(fn: () => unknown): KeshaError {
  try {
    fn();
  } catch (err) {
    if (err instanceof KeshaError) return err;
    throw err;
  }
  throw new Error("expected a KeshaError");
}

describe("resolveAsrModel without --asr", () => {
  test.each(["ar", "ja", "ko", "vi", "zh"])("a confident %s detection goes to Cohere with that language", (code) => {
    expect(resolveAsrModel({ cohere: "installed" }, { code, confidence: 0.93 })).toEqual({ model: "cohere", lang: code });
  });

  test.each(["de", "el", "en", "es", "fr", "it", "nl", "pl", "pt"])("shared language %s stays on Parakeet", (code) => {
    expect(resolveAsrModel({ cohere: "installed" }, { code, confidence: 0.99 })).toEqual({ model: "parakeet" });
  });

  test("a language Cohere lacks stays on Parakeet", () => {
    expect(resolveAsrModel({ cohere: "installed" }, { code: "ru", confidence: 0.99 })).toEqual({ model: "parakeet" });
  });

  test("a detection below 0.8 leaves the language unknown, so Parakeet", () => {
    expect(resolveAsrModel({ cohere: "installed" }, { code: "ja", confidence: 0.79 })).toEqual({ model: "parakeet" });
  });

  test("a detection at exactly 0.8 counts", () => {
    expect(resolveAsrModel({ cohere: "installed" }, { code: "ja", confidence: 0.8 })).toEqual({ model: "cohere", lang: "ja" });
  });

  test("--lang wins over the detection and is reduced to its primary subtag", () => {
    expect(resolveAsrModel({ cohere: "installed", expectedLang: "ko-KR" }, { code: "en", confidence: 0.99 })).toEqual({
      model: "cohere",
      lang: "ko",
    });
  });

  test("Cohere not installed keeps Japanese on Parakeet", () => {
    expect(resolveAsrModel({ cohere: "missing", expectedLang: "ja" })).toEqual({ model: "parakeet" });
  });

  test("off darwin-arm64 everything is Parakeet", () => {
    expect(resolveAsrModel({ cohere: "unsupported-platform", expectedLang: "zh" })).toEqual({ model: "parakeet" });
  });
});

describe("resolveAsrModel with --asr", () => {
  test("--asr parakeet keeps a Japanese file on Parakeet", () => {
    expect(resolveAsrModel({ cohere: "installed", asr: "parakeet", expectedLang: "ja" })).toEqual({ model: "parakeet" });
  });

  test("--asr cohere takes a shared language from --lang", () => {
    expect(resolveAsrModel({ cohere: "installed", asr: "cohere", expectedLang: "en" })).toEqual({ model: "cohere", lang: "en" });
  });

  test("--asr cohere without --lang lets the model detect the language", () => {
    expect(resolveAsrModel({ cohere: "installed", asr: "cohere" })).toEqual({ model: "cohere" });
  });

  test("--asr cohere --lang ru is a usage error", () => {
    const err = thrown(() => resolveAsrModel({ cohere: "installed", asr: "cohere", expectedLang: "ru" }));
    expect(err.code).toBe("E_INVALID_ARG");
    expect(err.message).toContain('"ru"');
  });

  test("--asr cohere without the model names the install flag", () => {
    const err = thrown(() => resolveAsrModel({ cohere: "missing", asr: "cohere" }));
    expect(err.code).toBe("E_MODEL_MISSING");
    expect(err.hint).toContain("kesha install --cohere");
  });

  test("--asr cohere off darwin-arm64 is an unsupported platform", () => {
    expect(thrown(() => resolveAsrModel({ cohere: "unsupported-platform", asr: "cohere" })).code).toBe("E_UNSUPPORTED_PLATFORM");
  });
});

describe("asrFlagError", () => {
  test("accepts the two models and absence", () => {
    expect(asrFlagError(undefined, undefined)).toBeNull();
    expect(asrFlagError("parakeet", "ru")).toBeNull();
    expect(asrFlagError("cohere", undefined)).toBeNull();
    expect(asrFlagError("cohere", "ja-JP")).toBeNull();
  });

  test("an unknown model names both accepted values", () => {
    const error = asrFlagError("whisper", undefined) ?? "";
    expect(error).toContain('"whisper"');
    expect(error).toContain("parakeet or cohere");
  });

  test("--asr cohere with a language Cohere lacks names it", () => {
    expect(asrFlagError("cohere", "ru") ?? "").toContain('does not transcribe "ru"');
  });
});

describe("needsLanguageDetection", () => {
  test("runs only when Cohere is installed and neither --asr nor --lang is given", () => {
    expect(needsLanguageDetection({ cohere: "installed" })).toBe(true);
    expect(needsLanguageDetection({ cohere: "installed", asr: "cohere" })).toBe(false);
    expect(needsLanguageDetection({ cohere: "installed", expectedLang: "ja" })).toBe(false);
    expect(needsLanguageDetection({ cohere: "installed", asr: "parakeet" })).toBe(false);
    expect(needsLanguageDetection({ cohere: "missing" })).toBe(false);
    expect(needsLanguageDetection({ cohere: "unsupported-platform" })).toBe(false);
  });
});

describe("buildTranscribeArgs", () => {
  test("Cohere gets --asr and the language before the path; Parakeet keeps the argv older Engines know", () => {
    expect(buildTranscribeArgs("a.wav", { asr: "cohere", lang: "ja" })).toEqual(["transcribe", "--asr", "cohere", "--lang", "ja", "--", "a.wav"]);
    expect(buildTranscribeArgs("a.wav", { asr: "cohere" })).toEqual(["transcribe", "--asr", "cohere", "--", "a.wav"]);
    expect(buildTranscribeArgs("a.wav", { asr: "parakeet", lang: "ja" })).toEqual(["transcribe", "--", "a.wav"]);
  });
});

describe("cohereAvailability", () => {
  test("installed only when every pinned file is in the cache; off darwin-arm64 never", () => {
    const restore = isolateEngineCache();
    try {
      const cache = process.env.KESHA_CACHE_DIR!;
      for (const relPath of COHERE_PLAN_PATHS) {
        mkdirSync(dirname(join(cache, relPath)), { recursive: true });
        writeFileSync(join(cache, relPath), "");
      }
      expect(COHERE_PLAN_PATHS.length).toBe(11);
      expect(cohereAvailability("darwin", "arm64")).toBe("installed");
      expect(cohereAvailability("linux", "x64")).toBe("unsupported-platform");
      rmSync(
        join(
          cache,
          COHERE_PLAN_PATHS.find((p) => p.endsWith("weights/weight.bin"))!,
        ),
      );
      expect(cohereAvailability("darwin", "arm64")).toBe("missing");
    } finally {
      restore();
    }
  });
});

describe("cohereAwareWarning", () => {
  const base = 'warning: audio is "ja"';

  test("silent when Cohere transcribed a language it knows", () => {
    expect(cohereAwareWarning(base, "ja", "cohere", "installed")).toBeNull();
  });

  test("names kesha install --cohere when Cohere would take the language but is missing", () => {
    expect(cohereAwareWarning(base, "ja", "parakeet", "missing")).toBe(`${base}; \`kesha install --cohere\` adds it on this Mac`);
  });

  test("unchanged where Cohere cannot help", () => {
    expect(cohereAwareWarning(base, "ja", "parakeet", "unsupported-platform")).toBe(base);
    expect(cohereAwareWarning(base, "hi", "parakeet", "missing")).toBe(base);
    expect(cohereAwareWarning(base, "hi", "cohere", "installed")).toBe(base);
    expect(cohereAwareWarning(base, undefined, "cohere", "installed")).toBe(base);
  });
});
