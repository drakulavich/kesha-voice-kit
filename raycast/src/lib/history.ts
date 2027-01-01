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
