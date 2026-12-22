import type { AsrModelCapability } from "./engine/describe";
import { type AsrReason, KeshaError } from "./engine/events";

const ASR_MODELS = ["parakeet", "cohere", "gigaam"] as const;
/** The models a Transcription can run on. */
export type AsrModel = (typeof ASR_MODELS)[number];
/** The speech model that ran; `reason` is absent when the Engine is older than 2.12.0. */
export interface RanAsr {
  model: AsrModel;
  reason?: AsrReason;
}

export type CohereState = "installed" | "missing" | "unsupported";

/** The model `--asr` names, or else `KESHA_ASR`; undefined lets the Engine pick it by language. */
export function resolveAsr(flag?: string, env: Record<string, string | undefined> = process.env): AsrModel | undefined {
  const value = flag ?? (env.KESHA_ASR || undefined);
  const model = ASR_MODELS.find((name) => name === value);
  if (value === undefined || model) return model;
  throw new KeshaError(
    "E_INVALID_ARG",
    `${flag === undefined ? "KESHA_ASR" : "--asr"} ${JSON.stringify(value)} is not a speech model; use parakeet, cohere or gigaam.`,
  );
}

/** Whether a run asks for the audio language: naming GigaAM is how a user skips the detection. */
export function wantsAudioLanguage(asr: AsrModel | undefined): boolean {
  return asr !== "gigaam";
}

function languagesOf(models: AsrModelCapability[], name: AsrModel): string[] {
  return models.find((m) => m.name === name)?.languages ?? [];
}

/** What the run could transcribe, from `describe`'s `asr.models`: Parakeet's languages, plus those of the model that ran; undefined when the Engine lists none. */
export function transcribableLanguages(models: AsrModelCapability[] | undefined, asrModel: AsrModel): ReadonlySet<string> | undefined {
  if (!models) return undefined;
  return new Set([...languagesOf(models, "parakeet"), ...languagesOf(models, asrModel)]);
}

/** The unsupported-language warning with an install hint when a missing optional model lists the language and Parakeet does not. */
export function withInstallHint(
  warning: string,
  audioCode: string | undefined,
  models: AsrModelCapability[] | undefined,
  cohere: CohereState | undefined,
): string {
  if (audioCode === undefined || !models || languagesOf(models, "parakeet").includes(audioCode)) return warning;
  if (cohere === "missing" && languagesOf(models, "cohere").includes(audioCode)) {
    return `${warning}; \`kesha install --cohere\` adds it on this Mac`;
  }
  const gigaam = models.find((m) => m.name === "gigaam");
  if (gigaam?.state === "missing" && gigaam.languages.includes(audioCode)) return `${warning}; \`kesha install --gigaam\` adds it`;
  return warning;
}
