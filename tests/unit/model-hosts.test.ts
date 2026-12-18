import { expect, test } from "bun:test";
import { parseManifestEntries } from "../../.github/scripts/check-model-plan-sizes";
import { rustModelsSource } from "../helpers/rust-models-source";

test("every model download comes from a drakulavich copy on Hugging Face (#1740, #1747)", () => {
  const urls = parseManifestEntries(rustModelsSource()).map((e) => e.url);
  const foreign = urls.filter((u) => !u.startsWith("https://huggingface.co/drakulavich/"));
  expect(urls.length).toBeGreaterThan(0);
  expect(foreign).toEqual([]);
});
