import { describe, expect, it } from "vitest";
import {
  deleteTranscripts,
  listTranscripts,
  saveTranscript,
  search,
} from "../src/lib/history";

function memoryStore(items: Record<string, string> = {}) {
  return {
    items,
    allItems: async () => ({ ...items }),
    setItem: async (key: string, value: string) => {
      items[key] = value;
    },
    removeItem: async (key: string) => {
      delete items[key];
    },
  };
}

const minute = (n: number) => new Date(Date.UTC(2027, 0, 1, 12, n));

describe("the history", () => {
  it("lists the newest transcript first, with its time", async () => {
    const store = memoryStore();
    await saveTranscript(store, "first", minute(1));
    await saveTranscript(store, "second", minute(2));

    expect(await listTranscripts(store)).toEqual([
      {
        key: "transcript:2027-01-01T12:02:00.000Z",
        text: "second",
        dictatedAt: new Date("2027-01-01T12:02:00.000Z"),
      },
      {
        key: "transcript:2027-01-01T12:01:00.000Z",
        text: "first",
        dictatedAt: new Date("2027-01-01T12:01:00.000Z"),
      },
    ]);
  });

  it("drops the oldest transcript when the 201st comes", async () => {
    const store = memoryStore();
    for (let n = 0; n < 201; n++) {
      await saveTranscript(store, `text ${n}`, minute(n));
    }

    const texts = (await listTranscripts(store)).map(({ text }) => text);
    expect(texts).toHaveLength(200);
    expect(texts[0]).toBe("text 200");
    expect(texts.at(-1)).toBe("text 1");
  });

  it("deletes transcripts and leaves other stored items alone", async () => {
    const store = memoryStore({ "another-key": "kept" });
    await saveTranscript(store, "secret", minute(1));

    const listed = await listTranscripts(store);
    expect(listed.map(({ text }) => text)).toEqual(["secret"]);
    await deleteTranscripts(store, listed);

    expect(store.items).toEqual({ "another-key": "kept" });
  });
});

describe("a search in the history", () => {
  const text = "Завтра созвон, потом ещё один созвон про релиз.";

  it("shows a transcript as it is without a query", () => {
    expect(search(text, "  ")).toEqual({ title: text, markdown: text });
  });

  it("marks every place the word is found, in any case", () => {
    expect(search(text, "СОЗВОН")?.markdown).toBe(
      "Завтра `созвон`, потом ещё один `созвон` про релиз.",
    );
  });

  it("marks a part of a word, and finds ё by е", () => {
    expect(search(text, "ел")?.markdown).toBe(
      "Завтра созвон, потом ещё один созвон про р`ел`из.",
    );
    expect(search(text, "еще")?.markdown).toBe(
      "Завтра созвон, потом `ещё` один созвон про релиз.",
    );
  });

  it("finds a transcript only when it holds every word of the query", () => {
    expect(search(text, "релиз завтра")?.markdown).toBe(
      "`Завтра` созвон, потом ещё один созвон про `релиз`.",
    );
    expect(search(text, "релиз вчера")).toBeNull();
  });

  it("takes punctuation in the query literally", () => {
    expect(search("Версия 2.15 (новая)", "2.15 (")?.markdown).toBe(
      "Версия `2.15` `(`новая)",
    );
    expect(search("Версия 2115", "2.15")).toBeNull();
  });

  it("starts the title near a word that is far from the beginning", () => {
    expect(search(text, "релиз")?.title).toBe("…ещё один созвон про релиз.");
    expect(search(text, "завтра")?.title).toBe(text);
    const long = "Смотри raycast-dictation-capsule тут";
    expect(search(long, "capsule")?.title).toBe(long);
  });
});
