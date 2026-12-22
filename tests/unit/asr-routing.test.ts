import { describe, expect, test } from "bun:test";
import { resolveAsr, transcribableLanguages, withInstallHint } from "../../src/asr-routing";
import { buildTranscribeArgs } from "../../src/engine";
import { parseEventLine } from "../../src/engine/events";

describe("resolveAsr", () => {
  test.each([
    ["parakeet", undefined, "parakeet"],
    ["cohere", undefined, "cohere"],
    ["gigaam", undefined, "gigaam"],
    [undefined, "gigaam", "gigaam"],
    ["parakeet", "gigaam", "parakeet"],
    ["parakeet", "whisper", "parakeet"],
    [undefined, "", undefined],
    [undefined, undefined, undefined],
  ] as const)("--asr %p with KESHA_ASR=%p gives %p", (flag, KESHA_ASR, want) => {
    expect(resolveAsr(flag, { KESHA_ASR })).toBe(want);
  });

  test("an unknown model names its source and the accepted values", () => {
    expect(() => resolveAsr("whisper", {})).toThrow('--asr "whisper" is not a speech model; use parakeet, cohere or gigaam.');
    expect(() => resolveAsr("", { KESHA_ASR: "gigaam" })).toThrow('--asr "" is not a speech model');
    expect(() => resolveAsr(undefined, { KESHA_ASR: "whisper" })).toThrow('KESHA_ASR "whisper" is not a speech model; use parakeet, cohere or gigaam.');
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
    for (const reason of ["asked", "lang", "audio", "text", "default"] as const) {
      expect(parseEventLine(`{"kind":"asr","model":"gigaam","cohere":"missing","reason":"${reason}"}`)).toEqual({
        ok: true,
        event: { kind: "asr", model: "gigaam", cohere: "missing", reason },
      });
    }
    expect(parseEventLine('{"kind":"asr","model":"parakeet","cohere":"missing","reason":"a later one"}')).toEqual({
      ok: true,
      event: { kind: "asr", model: "parakeet", cohere: "missing" },
    });
    expect(parseEventLine('{"kind":"asr","model":"parakeet","cohere":"missing"}')).toEqual({
      ok: true,
      event: { kind: "asr", model: "parakeet", cohere: "missing" },
    });
    expect(parseEventLine('{"kind":"asr","model":"gigaam","language":{"code":"be","confidence":0.62},"cohere":"unsupported"}')).toEqual({
      ok: true,
      event: { kind: "asr", model: "gigaam", language: { code: "be", confidence: 0.62 }, cohere: "unsupported" },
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
  { name: "gigaam", languages: ["kk", "ru"], state: "missing" as const },
];

describe("transcribableLanguages", () => {
  test("Parakeet's languages, plus those of the model that ran", () => {
    expect(transcribableLanguages(models, "parakeet")).toEqual(new Set(["en", "ru"]));
    expect(transcribableLanguages(models, "cohere")).toEqual(new Set(["en", "ru", "ja"]));
    expect(transcribableLanguages(models, "gigaam")).toEqual(new Set(["en", "ru", "kk"]));
  });

  test("none from an Engine that publishes no asr.models", () => {
    expect(transcribableLanguages(undefined, "parakeet")).toBeUndefined();
  });
});

describe("withInstallHint", () => {
  const base = 'warning: audio is "ja"';

  test("names kesha install --cohere when Cohere lists the language, Parakeet does not and Cohere is missing", () => {
    expect(withInstallHint(base, "ja", models, "missing")).toBe(`${base}; \`kesha install --cohere\` adds it on this Mac`);
  });

  test("names kesha install --gigaam when GigaAM lists the language, Parakeet does not and GigaAM is missing", () => {
    expect(withInstallHint(base, "kk", models, "unsupported")).toBe(`${base}; \`kesha install --gigaam\` adds it`);
    expect(withInstallHint(base, "ru", models, "unsupported")).toBe(base);
    const installed = models.map((m) => ({ ...m, state: "installed" as const }));
    expect(withInstallHint(base, "kk", installed, "unsupported")).toBe(base);
  });

  test("unchanged where Cohere cannot help", () => {
    expect(withInstallHint(base, "ja", models, "unsupported")).toBe(base);
    expect(withInstallHint(base, "ja", models, undefined)).toBe(base);
    expect(withInstallHint(base, "hi", models, "missing")).toBe(base);
    expect(withInstallHint(base, "en", models, "missing")).toBe(base);
    expect(withInstallHint(base, "ja", undefined, "missing")).toBe(base);
    expect(withInstallHint(base, undefined, models, "missing")).toBe(base);
  });
});
