import { afterEach, expect, test } from "bun:test";
import { homedir } from "node:os";
import { diagnosticHomeDir } from "../../src/diagnostic-paths";

const savedHome = process.env.HOME;

afterEach(() => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
});

test("an empty HOME counts as unset, so status and doctor read the account's home (#1957)", () => {
  process.env.HOME = "";

  expect(diagnosticHomeDir()).toBe(homedir());
});
