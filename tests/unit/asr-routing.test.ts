import { describe, expect, test } from "bun:test";
import { asrFlagError, cohereAwareWarning, transcribableLanguages } from "../../src/asr-routing";
import { buildTranscribeArgs } from "../../src/engine";
import { parseEventLine } from "../../src/engine/events";

describe("asrFlagError", () => {
  test("accepts the two models and absence", () => {
    expect(asrFlagError(undefined)).toBeNull();
    expect(asrFlagError("parakeet")).toBeNull();
    expect(asrFlagError("cohere")).toBeNull();
  });

  test("an unknown model names both accepted values", () => {
    const error = asrFlagError("whisper") ?? "";
    expect(error).toContain('"whisper"');
    expect(error).toContain("parakeet or cohere");
  });
});

describe("buildTranscribeArgs", () => {
  test("--asr and --lang go before the path only when given", () => {
    expect(buildTranscribeArgs("a.wav", { asr: "cohere", lang: "ja" })).toEqual(["transcribe", "--asr", "cohere", "--lang", "ja", "--", "a.wav"]);
    expect(buildTranscribeArgs("a.wav", { lang: "ja" })).toEqual(["transcribe", "--lang", "ja", "--", "a.wav"]);
    expect(buildTranscribeArgs("a.wav", {})).toEqual(["transcribe", "--", "a.wav"]);
    expect(buildTranscribeArgs("a.wav", { langId: true })).toEqual(["transcribe", "--lang-id", "--", "a.wav"]);
  });
});

describe("the asr event", () => {
  test("carries the model, the Cohere state and the detected language when there is one", () => {
    expect(parseEventLine('{"kind":"asr","model":"cohere","language":{"code":"ja","confidence":0.93},"cohere":"installed"}')).toEqual({
      ok: true,
      event: { kind: "asr", model: "cohere", language: { code: "ja", confidence: 0.93 }, cohere: "installed" },
    });
    expect(parseEventLine('{"kind":"asr","model":"parakeet","cohere":"missing"}')).toEqual({
      ok: true,
      event: { kind: "asr", model: "parakeet", cohere: "missing" },
    });
  });

  test("an unknown model or Cohere state is off-protocol", () => {
    expect(parseEventLine('{"kind":"asr","model":"whisper","cohere":"installed"}').ok).toBe(false);
    expect(parseEventLine('{"kind":"asr","model":"cohere","cohere":"maybe"}').ok).toBe(false);
  });
});

const models = [
  { name: "parakeet", languages: ["en", "ru"] },
  { name: "cohere", languages: ["en", "ja"], state: "missing" as const },
];

describe("transcribableLanguages", () => {
  test("Parakeet's languages, plus Cohere's when Cohere ran", () => {
    expect(transcribableLanguages(models, "parakeet")).toEqual(new Set(["en", "ru"]));
    expect(transcribableLanguages(models, "cohere")).toEqual(new Set(["en", "ru", "ja"]));
  });

  test("none from an Engine that publishes no asr.models", () => {
    expect(transcribableLanguages(undefined, "parakeet")).toBeUndefined();
  });
});

describe("cohereAwareWarning", () => {
  const base = 'warning: audio is "ja"';

  test("names kesha install --cohere when Cohere lists the language, Parakeet does not and Cohere is missing", () => {
    expect(cohereAwareWarning(base, "ja", models, "missing")).toBe(`${base}; \`kesha install --cohere\` adds it on this Mac`);
  });

  test("unchanged where Cohere cannot help", () => {
    expect(cohereAwareWarning(base, "ja", models, "unsupported")).toBe(base);
    expect(cohereAwareWarning(base, "ja", models, undefined)).toBe(base);
    expect(cohereAwareWarning(base, "hi", models, "missing")).toBe(base);
    expect(cohereAwareWarning(base, "en", models, "missing")).toBe(base);
    expect(cohereAwareWarning(base, "ja", undefined, "missing")).toBe(base);
    expect(cohereAwareWarning(base, undefined, models, "missing")).toBe(base);
  });
});
