import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import modelPlan from "../../model-plan.json" with { type: "json" };
import { gigaedgePins, unverified } from "../../.github/scripts/fetch-gigaedge-model";
import { readRepoFile } from "../helpers/repo";

describe("fetch-gigaedge-model.ts", () => {
  test("it fetches every file the install plan counts for the Russian voice", () => {
    const pins = gigaedgePins(readRepoFile("rust/src/models/manifest.rs"));
    expect(pins.map(({ file }) => `models/gigaedge-ru/${file}`).sort()).toEqual(modelPlan.gigaedgeRu.map(({ relPath }) => relPath).sort());
    expect(pins.find(({ file }) => file === "text/ru/yo.dict")).toEqual({
      file: "text/ru/yo.dict",
      url: "https://huggingface.co/drakulavich/gigaedge-tts-ru/resolve/0b6d567ae88685474b1cac4e4b25c5706f50d8c4/text/ru/yo.dict",
      sha256: "2d7af547e7d30393cb85fee248e75b350638d384bba34a4afdd4880bf430c52e",
    });
  });

  test("a missing file and a file with other bytes are both refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "kesha-gigaedge-pins-"));
    const pin = (file: string) => ({ file, url: "", sha256: createHash("sha256").update("pinned").digest("hex") });
    writeFileSync(join(dir, "good"), "pinned");
    writeFileSync(join(dir, "changed"), "other");
    try {
      expect(unverified(dir, [pin("good"), pin("changed"), pin("absent")])).toEqual(["changed", "absent"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
