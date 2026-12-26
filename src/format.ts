import { LANG_CONFIDENCE_FLOOR, routeLanguage, unsupportedAudioLanguageWarning } from "./language-routing";
import type { TranscribeErrorRecord, TranscribeJsonOutput, TranscribeResult } from "./types";

const BELOW_FLOOR_NOTE = `below the ${LANG_CONFIDENCE_FLOOR} floor, ignored for lang`;

/** The line above the block at `index` in a batch, with the blank line that parts it from the block before. */
export function batchHeader(file: string, index: number): string {
  return `${index > 0 ? "\n" : ""}=== ${file} ===`;
}

export function formatTextOutput(results: TranscribeResult[]): string {
  const [first] = results;
  if (first && results.length === 1) {
    return `${first.text}\n`;
  }
  return results.map((r, i) => `${batchHeader(r.file, i)}\n${r.text}\n`).join("");
}

/** The `--verbose` block for stderr: detection details and timing, never the transcript (that is stdout's). */
export function formatVerboseDiagnostics(results: TranscribeResult[]): string {
  if (results.length === 0) return "";
  return `${results
    .map((r, i) => {
      const lines: string[] = [];
      if (results.length > 1) lines.push(batchHeader(r.file, i));
      const route = routeLanguage({ audioLanguage: r.audioLanguage, textLanguage: r.textLanguage });
      if (r.audioLanguage) {
        const note = route.belowFloor.audio ? `, ${BELOW_FLOOR_NOTE}` : "";
        lines.push(`Audio language: ${r.audioLanguage.code} (confidence: ${r.audioLanguage.confidence.toFixed(2)}${note})`);
      }
      const textLang = r.textLanguage ?? (r.lang ? { code: r.lang, confidence: 0 } : null);
      if (textLang) {
        const note = route.belowFloor.text ? `, ${BELOW_FLOOR_NOTE}` : "";
        const confStr = textLang.confidence > 0 ? ` (confidence: ${textLang.confidence.toFixed(2)}${note})` : "";
        lines.push(`Text language: ${textLang.code}${confStr}`);
      }
      if (r.asr) lines.push(`Speech model: ${r.asr.model}${r.asr.reason ? ` (${r.asr.reason})` : ""}`);
      if (r.sttTimeMs !== undefined) {
        lines.push(`STT time: ${r.sttTimeMs}ms`);
      }
      return lines.join("\n");
    })
    .join("\n")}\n`;
}

/** `transcribableFor` gives each result's `transcribableLanguages`, so the label names the language its `lang` came from. */
export function formatTranscriptOutput(
  results: TranscribeResult[],
  transcribableFor: (r: TranscribeResult) => ReadonlySet<string> | undefined = () => undefined,
): string {
  return `${results
    .map((r, i) => {
      const lines: string[] = [];
      if (results.length > 1) lines.push(batchHeader(r.file, i));
      lines.push(r.text);
      const detected = unsupportedAudioLanguageWarning(r.audioLanguage, r.textLanguage, transcribableFor(r))
        ? r.audioLanguage
        : (r.textLanguage ?? r.audioLanguage);
      const lang = detected?.code || r.lang;
      const confidence = detected?.confidence;
      if (lang) lines.push(`[lang: ${lang}${confidence != null ? `, confidence: ${confidence.toFixed(2)}` : ""}]`);
      return lines.join("\n");
    })
    .join("\n")}\n`;
}

export function formatJsonOutput(results: TranscribeResult[], errors?: TranscribeErrorRecord[]): string {
  const payload: TranscribeJsonOutput = errors === undefined ? results : { results, errors };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** Render a byte count as a human-readable decimal size (e.g. "1.5 MB" for 1,500,000 bytes). */
export function humanBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes / 1000;
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n.toFixed(n >= 100 ? 0 : 1)} ${units[i]}`;
}
