/**
 * Bun writes no reason for a skipped test (https://github.com/oven-sh/bun/issues/51741), so this reads it
 * from the source: the condition of the gate, and the comment above it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Annotation = { type: string; description?: string };
type Location = { file: string; line: number };
type Test = { location?: Location; attempts?: { annotations?: Annotation[] }[] };
export type Suite = { location?: Location; suites?: Suite[]; tests?: Test[] };

const GATE = /\b(?:test|it|describe)\.(skipIf|todoIf|if|skip|todo)\b/;
const CHOICE = /\?\s*(?:test|it|describe)(?:\.skip)?\s*:/;

/** The parenthesised group that starts at `at`, or nothing when `at` opens none. */
function group(text: string, at: number): string {
  let end = at;
  let depth = 0;
  while (text[end] === "(" || (depth > 0 && end < text.length)) {
    if (text[end] === "(") depth++;
    else if (text[end] === ")") depth--;
    end++;
    if (depth === 0) break;
  }
  return text.slice(at, end);
}

function condition(lines: string[], at: number): string {
  const text = lines
    .slice(at, at + 5)
    .join(" ")
    .trim();
  if (CHOICE.test(lines[at]!)) return text.startsWith("(") ? group(text, 0) : /=\s*([^;]+)/.exec(text)![1]!.trim();
  const gate = GATE.exec(text)!;
  const after = gate.index + gate[0].length;
  return gate[1] + group(text, after);
}

function commentAbove(lines: string[], at: number): string {
  const block: string[] = [];
  for (let i = at - 1; i >= 0 && /^\s*(\/\/|\/\*|\*)/.test(lines[i]!); i--) block.unshift(lines[i]!);
  return block
    .map((line) => line.replace(/^\s*(\/\/|\/\*+|\*\/?)\s?|\s*\*\/\s*$/g, ""))
    .join(" ")
    .trim();
}

/** The line that gates the test at `line`: that line, or the declaration of the alias it calls (`posixTest`). */
function gateLine(lines: string[], line: number): number | undefined {
  // Bun reports the line of the test's name when the gate call is split over lines.
  if (/^\s*["'`]/.test(lines[line - 1] ?? "")) line--;
  const text = lines[line - 1] ?? "";
  if (GATE.test(text)) return line - 1;
  const alias = /^\s*(\w+)[.(]/.exec(text)?.[1];
  if (!alias) return undefined;
  const at = lines.findIndex((l) => new RegExp(`\\bconst ${alias} =`).test(l) && GATE.test(l));
  return at === -1 ? undefined : at;
}

/** Sets the description of every `skipped` annotation whose gate the source shows; returns how many skips got one. */
export function addSkipReasons(suites: Suite[], root: string = process.cwd()): { explained: number; unexplained: number } {
  const sources = new Map<string, string[]>();
  const read = (file: string): string[] => {
    const path = join(root, file);
    if (!sources.has(file)) {
      let lines: string[] = [];
      try {
        lines = readFileSync(path, "utf8").split(/\r?\n/);
      } catch (err) {
        console.error(`No skip reasons from ${file}: ${err instanceof Error ? err.message : String(err)}`);
      }
      sources.set(file, lines);
    }
    return sources.get(file)!;
  };
  const counts = { explained: 0, unexplained: 0 };

  // With two gates in the chain the source cannot tell which one fired.
  const reason = (chain: Location[]): string | undefined => {
    const gates = chain.flatMap(({ file, line }) => {
      const lines = read(file);
      const at = gateLine(lines, line);
      return at === undefined ? [] : [{ lines, at }];
    });
    if (gates.length !== 1) return undefined;
    const { lines, at } = gates[0]!;
    const comment = commentAbove(lines, at);
    return comment ? `${condition(lines, at)}: ${comment}` : condition(lines, at);
  };

  const walk = (suite: Suite, outer: Location[]): void => {
    const chain = suite.location ? [suite.location, ...outer] : outer;
    for (const child of suite.suites ?? []) walk(child, chain);
    for (const test of suite.tests ?? []) {
      const skips = (test.attempts ?? []).flatMap((a) => a.annotations ?? []).filter((a) => a.type === "skipped" && !a.description);
      if (skips.length === 0) continue;
      const found = reason(test.location ? [test.location, ...chain] : chain);
      counts[found ? "explained" : "unexplained"]++;
      if (found) for (const skip of skips) skip.description = found;
    }
  };

  for (const suite of suites) walk(suite, []);
  return counts;
}
