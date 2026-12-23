import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fleursClips, speedSample, spsClips } from "../../scripts/benchmark-sets";
import { tempDir } from "../helpers/temp-dir";

describe("benchmark sets", () => {
  // Source shape: google/fleurs at 70bb2e84, headerless test.tsv.
  test("reads FLEURS rows: raw transcription as reference, seconds from 16 kHz samples", () => {
    const dir = tempDir("kesha-bench-fleurs-");
    writeFileSync(join(dir, "test.tsv"), '7\tb.wav\tHe said "no".\the said no\th i\t48000\tMALE\n7\ta.wav\tHi.\thi\th ai\t16000\tFEMALE\n');

    expect(fleursClips(dir, join(dir, "audio"))).toEqual([
      { id: "a.wav", path: join(dir, "audio", "a.wav"), reference: "Hi.", seconds: 1 },
      { id: "b.wav", path: join(dir, "audio", "b.wav"), reference: 'He said "no".', seconds: 3 },
    ]);
  });

  // Source shape: Common Voice Spontaneous Speech 6.0 ss-corpus-<lang>.tsv, columns found by name.
  test("reads one split of Spontaneous Speech with its speakers, ordered by file name", () => {
    const dir = tempDir("kesha-bench-sps-");
    writeFileSync(
      join(dir, "ss-corpus-ru.tsv"),
      "client_id\taudio_file\tduration_ms\ttranscription\tsplit\n" +
        "s2\tb.mp3\t2500\tдва\ttest\ns1\tc.mp3\t1000\tтри\tdev\ns1\ta.mp3\t1500\tраз\ttest\n",
    );

    expect(spsClips(dir, "ru", "test")).toEqual([
      { id: "a.mp3", path: join(dir, "audios", "a.mp3"), reference: "раз", seconds: 1.5, speaker: "s1" },
      { id: "b.mp3", path: join(dir, "audios", "b.mp3"), reference: "два", seconds: 2.5, speaker: "s2" },
    ]);
  });

  test("a speed sample is the first clips by file name", () => {
    expect(speedSample([{ id: "a" }, { id: "b" }, { id: "c" }], 2)).toEqual([{ id: "a" }, { id: "b" }]);
  });
});
