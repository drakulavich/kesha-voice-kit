export type AsrModel = "parakeet" | "cohere";
export type CohereState = "installed" | "missing" | "unsupported";

// Mirror the Engine's lists in rust/src/cli/transcribe.rs; here they only shape the language warning.
const COHERE_ONLY_LANGUAGES = new Set(["ar", "ja", "ko", "vi", "zh"]);
const SHARED_LANGUAGES = new Set(["de", "el", "en", "es", "fr", "it", "nl", "pl", "pt"]);

/** The usage error `--asr` raises before anything runs; null when the value is valid. The Engine checks `--lang`. */
export function asrFlagError(asr: unknown): string | null {
  if (asr === undefined || asr === "parakeet" || asr === "cohere") return null;
  return `--asr ${JSON.stringify(asr)} is not a speech model; pass parakeet or cohere.`;
}

/** The unsupported-language warning once the model is known: none when Cohere transcribed a language it knows, an install hint when it could. */
export function cohereAwareWarning(warning: string, audioCode: string | undefined, asrModel: AsrModel, cohere: CohereState | undefined): string | null {
  if (audioCode === undefined) return warning;
  if (asrModel === "cohere" && (COHERE_ONLY_LANGUAGES.has(audioCode) || SHARED_LANGUAGES.has(audioCode))) return null;
  return COHERE_ONLY_LANGUAGES.has(audioCode) && cohere === "missing" ? `${warning}; \`kesha install --cohere\` adds it on this Mac` : warning;
}
