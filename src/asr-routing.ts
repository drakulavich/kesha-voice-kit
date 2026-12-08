import type { AsrModelCapability } from "./engine/describe";

export type AsrModel = "parakeet" | "cohere";
export type CohereState = "installed" | "missing" | "unsupported";

/** The usage error `--asr` raises before anything runs; null when the value is valid. The Engine checks `--lang`. */
export function asrFlagError(asr: unknown): string | null {
  if (asr === undefined || asr === "parakeet" || asr === "cohere") return null;
  return `--asr ${JSON.stringify(asr)} is not a speech model; pass parakeet or cohere.`;
}

function languagesOf(models: AsrModelCapability[], name: AsrModel): string[] {
  return models.find((m) => m.name === name)?.languages ?? [];
}

/** What the run could transcribe, from `describe`'s `asr.models`: Parakeet's languages, plus Cohere's when Cohere ran; undefined when the Engine lists none. */
export function transcribableLanguages(models: AsrModelCapability[] | undefined, asrModel: AsrModel): ReadonlySet<string> | undefined {
  if (!models) return undefined;
  return new Set([...languagesOf(models, "parakeet"), ...(asrModel === "cohere" ? languagesOf(models, "cohere") : [])]);
}

/** The unsupported-language warning with an install hint when Cohere lists the language, Parakeet does not, and Cohere is missing. */
export function cohereAwareWarning(
  warning: string,
  audioCode: string | undefined,
  models: AsrModelCapability[] | undefined,
  cohere: CohereState | undefined,
): string {
  if (audioCode === undefined || !models || cohere !== "missing") return warning;
  const cohereOnly = languagesOf(models, "cohere").includes(audioCode) && !languagesOf(models, "parakeet").includes(audioCode);
  return cohereOnly ? `${warning}; \`kesha install --cohere\` adds it on this Mac` : warning;
}
