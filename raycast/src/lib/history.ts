const KEY_PREFIX = "transcript:";
export const HISTORY_LIMIT = 200;

/** The part of Raycast's `LocalStorage` that the history uses. */
export interface TranscriptStore {
  allItems: () => Promise<Record<string, unknown>>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
}

export interface Transcript {
  key: string;
  text: string;
  dictatedAt: Date;
}

export async function listTranscripts(
  store: Pick<TranscriptStore, "allItems">,
): Promise<Transcript[]> {
  return Object.entries(await store.allItems())
    .filter(([key]) => key.startsWith(KEY_PREFIX))
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([key, text]) => ({
      key,
      text: String(text),
      dictatedAt: new Date(key.slice(KEY_PREFIX.length)),
    }));
}

export async function saveTranscript(
  store: TranscriptStore,
  text: string,
  now: Date = new Date(),
): Promise<void> {
  await store.setItem(`${KEY_PREFIX}${now.toISOString()}`, text);
  await deleteTranscripts(
    store,
    (await listTranscripts(store)).slice(HISTORY_LIMIT),
  );
}

export async function deleteTranscripts(
  store: Pick<TranscriptStore, "removeItem">,
  transcripts: Transcript[],
): Promise<void> {
  await Promise.all(transcripts.map(({ key }) => store.removeItem(key)));
}

const TITLE_LEAD = 20;

/**
 * How a transcript looks in the list for a query, or null when it lacks one of the words.
 * Raycast has no highlight of its own: a found word is bracketed in the title, which
 * is plain text, and set as code in the full one.
 */
export function search(
  text: string,
  query: string,
): { title: string; markdown: string } | null {
  const words = query
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((word) =>
      word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&").replace(/[её]/gi, "[её]"),
    );
  if (!words.length) return { title: text, markdown: text };
  if (!words.every((word) => new RegExp(word, "iu").test(text))) return null;

  const found = new RegExp(words.join("|"), "giu");
  const lead = Math.max(0, text.search(found) - TITLE_LEAD);
  const start = text.lastIndexOf(" ", lead) + 1;
  return {
    title: (start ? "…" : "") + text.slice(start).replace(found, "【$&】"),
    markdown: text.replace(found, "`$&`"),
  };
}

const UNITS = [
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
] as const;

/** How long ago, as in "15 minutes ago". */
export function ago(at: Date, now: Date = new Date()): string {
  const seconds = (now.getTime() - at.getTime()) / 1000;
  for (const [unit, length] of UNITS) {
    const count = Math.floor(seconds / length);
    if (count >= 1) {
      return new Intl.RelativeTimeFormat("en").format(-count, unit);
    }
  }
  return "Just now";
}

export function dateAndTime(at: Date): string {
  return at.toLocaleString("en-US", {
    dateStyle: "full",
    timeStyle: "short",
    hourCycle: "h23",
  });
}
