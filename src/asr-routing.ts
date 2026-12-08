import { existsSync } from "node:fs";
import { join } from "node:path";
import { KeshaError } from "./engine/events";
import { isDarwinArm64 } from "./engine-targets";
import { primaryLanguageSubtag } from "./language-routing";
import { keshaCacheDir } from "./paths";
import modelPlan from "../model-plan.json" with { type: "json" };

/** Every pinned Cohere file, as `kesha install --cohere` lays them out; one missing means not installed. */
export const COHERE_PLAN_PATHS: readonly string[] = modelPlan.cohere.map((file) => file.relPath);

export type AsrModel = "parakeet" | "cohere";

/** Cohere Transcribe 2.0 Nano's languages that Parakeet TDT v3 lacks: these go to Cohere by default. */
const COHERE_ONLY_LANGUAGES = new Set(["ar", "ja", "ko", "vi", "zh"]);

/** Both models transcribe these; Parakeet keeps them unless `--asr cohere` (model card, 14 languages). */
const SHARED_LANGUAGES = new Set(["de", "el", "en", "es", "fr", "it", "nl", "pl", "pt"]);

function isCohereLanguage(code: string): boolean {
  return COHERE_ONLY_LANGUAGES.has(code) || SHARED_LANGUAGES.has(code);
}

const COHERE_LANGUAGE_LIST = [...COHERE_ONLY_LANGUAGES, ...SHARED_LANGUAGES].sort().join(", ");

function isCohereOnlyLanguage(code: string): boolean {
  return COHERE_ONLY_LANGUAGES.has(code);
}

/** The audio lang-id confidence the language-mismatch warning already trusts. */
const ASR_ROUTE_CONFIDENCE = 0.8;

export type CohereAvailability = "installed" | "missing" | "unsupported-platform";

export interface AsrRequest {
  asr?: AsrModel;
  expectedLang?: string;
  cohere: CohereAvailability;
}

export interface AsrRoute {
  model: AsrModel;
  /** The language Cohere is told; absent, Cohere detects it. */
  lang?: string;
}

/** The usage errors `--asr` can raise before anything runs; null when the pair is valid. */
export function asrFlagError(asr: unknown, lang: unknown): string | null {
  if (asr === undefined || asr === "parakeet") return null;
  if (asr !== "cohere") return `--asr ${JSON.stringify(asr)} is not a speech model; pass parakeet or cohere.`;
  if (typeof lang !== "string" || lang === "") return null;
  const code = primaryLanguageSubtag(lang);
  return isCohereLanguage(code) ? null : `--asr cohere: Cohere Transcribe does not transcribe "${code}"; its languages are ${COHERE_LANGUAGE_LIST}.`;
}

/** The unsupported-language warning once Cohere is known: none when Cohere transcribed the language, an install hint when it could. */
export function cohereAwareWarning(warning: string, audioCode: string | undefined, asrModel: AsrModel, cohere: CohereAvailability): string | null {
  if (audioCode === undefined) return warning;
  if (asrModel === "cohere" && isCohereLanguage(audioCode)) return null;
  return isCohereOnlyLanguage(audioCode) && cohere === "missing" ? `${warning}; \`kesha install --cohere\` adds it on this Mac` : warning;
}

export function cohereAvailability(platform: string = process.platform, arch: string = process.arch): CohereAvailability {
  if (!isDarwinArm64(platform, arch)) return "unsupported-platform";
  const cache = keshaCacheDir();
  return COHERE_PLAN_PATHS.every((relPath) => existsSync(join(cache, relPath))) ? "installed" : "missing";
}

/** Lang-id before the Transcription is worth its run only when its answer can change the model. */
export function needsLanguageDetection(req: AsrRequest): boolean {
  return req.cohere === "installed" && req.asr === undefined && !req.expectedLang;
}

function assertCohereUsable(cohere: CohereAvailability): void {
  if (cohere === "unsupported-platform") {
    throw new KeshaError("E_UNSUPPORTED_PLATFORM", "--asr cohere needs the CoreML engine, which ships for darwin-arm64 only", {
      hint: "Cohere Transcribe runs on Apple Silicon Macs; drop --asr to use Parakeet",
    });
  }
  if (cohere === "missing") {
    throw new KeshaError("E_MODEL_MISSING", "--asr cohere: the Cohere Transcribe 2.0 Nano model is not installed", {
      hint: "run `kesha install --cohere`",
    });
  }
}

export function resolveAsrModel(req: AsrRequest, detected?: { code: string; confidence: number }): AsrRoute {
  if (req.asr === "parakeet") return { model: "parakeet" };

  const given = req.expectedLang ? primaryLanguageSubtag(req.expectedLang) : undefined;

  if (req.asr === "cohere") {
    assertCohereUsable(req.cohere);
    if (given === undefined) return { model: "cohere" };
    if (!isCohereLanguage(given)) {
      throw new KeshaError("E_INVALID_ARG", `--asr cohere: Cohere Transcribe does not transcribe "${given}"`, {
        hint: `its languages are ${COHERE_LANGUAGE_LIST}; drop --asr to use Parakeet`,
      });
    }
    return { model: "cohere", lang: given };
  }

  if (req.cohere !== "installed") return { model: "parakeet" };
  const confident = detected && detected.confidence >= ASR_ROUTE_CONFIDENCE ? detected.code : undefined;
  const lang = given ?? confident;
  if (lang !== undefined && COHERE_ONLY_LANGUAGES.has(lang)) return { model: "cohere", lang };
  return { model: "parakeet" };
}
