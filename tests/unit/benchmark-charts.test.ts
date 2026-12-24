import { describe, expect, test } from "bun:test";
import results from "../../benchmark-results.json";
import { CHARTS } from "../../scripts/benchmark-charts";

describe("benchmark charts", () => {
  test.each(Object.entries(CHARTS))("%s is drawn from the committed results", async (path, draw) => {
    expect(await Bun.file(path).text()).toBe(draw(results as Parameters<typeof draw>[0]));
  });
});
