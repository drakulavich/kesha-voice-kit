import type { AsrModelCapability } from "./engine/describe";
import type { AsrReason } from "./engine/events";

/** The models `--asr` forces. */
export type AsrModel = "parakeet" | "cohere";
/** The models a Transcription can run on. */
export type RanAsrModel = AsrModel | "gigaam";
/** The speech model that ran; `reason` is absent when the Engine is older than 2.12.0. */
export interface RanAsr {
  model: RanAsrModel;
  reason?: AsrReason;
}

export type CohereState = "installed" | "missing" | "unsupported";

/** The usage error `--asr` raises before anything runs; null when the value is valid. The Engine checks `--lang`. */
export function asrFlagError(asr: unknown): string | null {
  if (asr === undefined || asr === "parakeet" || asr === "cohere") return null;
  return `--asr ${JSON.stringify(asr)} is not a speech model; pass parakeet or cohere.`;
}

function languagesOf(models: AsrModelCapability[], name: RanAsrModel): string[] {
  return models.find((m) => m.name === name)?.languages ?? [];
}

/** What the run could transcribe, from `describe`'s `asr.models`: Parakeet's languages, plus those of the model that ran; undefined when the Engine lists none. */
export function transcribableLanguages(models: AsrModelCapability[] | undefined, asrModel: RanAsrModel): ReadonlySet<string> | undefined {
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
