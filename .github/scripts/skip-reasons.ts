/**
 * Bun writes no reason for a skipped test (https://github.com/oven-sh/bun/issues/51741), so this reads it
 * from the source: the condition of the gate, and the comment above it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "oxc-parser";

type Annotation = { type: string; description?: string };
type Location = { file: string; line: number };
type Test = { location?: Location; attempts?: { annotations?: Annotation[] }[] };
export type Suite = { location?: Location; suites?: Suite[]; tests?: Test[] };

type Node = {
  type: string;
  start: number;
  end: number;
  name: string;
  id: Node;
  init: Node | null;
  object: Node;
  property: Node;
  callee: Node;
  arguments: Node[];
  consequent: Node;
  alternate: Node;
};
type Gate = { condition: string; at: number };
/** A call that declares a test or a describe: the lines Bun may report for it, and the gates on it and around it. */
type Declaration = { from: number; to: number; gates: Gate[] };
type Source = { declarations: Declaration[]; lines: string[]; lineOf: (offset: number) => number };

const ROOTS = new Set(["test", "it", "describe"]);
const CONDITIONAL = new Set(["skipIf", "todoIf", "if"]);

function children(node: Node): Node[] {
  const values: unknown[] = Object.values(node).flat();
  return values.filter((value): value is Node => typeof (value as Partial<Node> | null)?.type === "string");
}

function parse(file: string, text: string): Source {
  const program = parseSync(file, text, { preserveParens: false }).program as unknown as Node;
  const starts = [0, ...[...text.matchAll(/\n/g)].map((m) => m.index + 1)];
  const lineOf = (offset: number) => starts.findLastIndex((start) => start <= offset) + 1;
  const source = (node: Node) => text.slice(node.start, node.end).replace(/\s+/g, " ");

  const variables: Node[] = [];
  const collect = (node: Node): void => {
    if (node.type === "VariableDeclarator" && node.init) variables.push(node);
    for (const child of children(node)) collect(child);
  };
  collect(program);

  /** The gates of an expression that evaluates to a test function, or nothing when it is not one. */
  const resolve = (node: Node, seen: Set<Node> = new Set()): Gate[] | undefined => {
    if (node.type === "Identifier") {
      if (ROOTS.has(node.name)) return [];
      const variable = variables.findLast((v) => v.id.name === node.name && v.start < node.start);
      if (!variable || seen.has(variable)) return undefined;
      return resolve(variable.init!, new Set([...seen, variable]))?.map((gate) => ({ ...gate, at: variable.start }));
    }
    if (node.type === "MemberExpression") {
      const gates = resolve(node.object, seen);
      const name = node.property.name;
      return gates && (name === "skip" || name === "todo") ? [...gates, { condition: "", at: node.start }] : gates;
    }
    if (node.type === "CallExpression") {
      const { callee } = node;
      if (callee.type === "MemberExpression" && CONDITIONAL.has(callee.property.name)) {
        const gates = resolve(callee.object, seen);
        return gates && [...gates, { condition: `${callee.property.name}(${node.arguments.map(source).join(", ")})`, at: node.start }];
      }
      return resolve(callee, seen);
    }
    if (node.type === "ConditionalExpression") {
      const branches = [resolve(node.consequent, seen), resolve(node.alternate, seen)];
      if (branches.every((gates) => gates === undefined)) return undefined;
      return branches.some((gates) => gates?.length) ? [{ condition: source(node), at: node.start }] : [];
    }
    return undefined;
  };

  const declarations: Declaration[] = [];
  const walk = (node: Node, outer: Gate[]): void => {
    let inner = outer;
    if (node.type === "CallExpression" && node.arguments.some((a) => a.type.endsWith("FunctionExpression"))) {
      const own = resolve(node.callee);
      if (own) {
        inner = [...outer, ...own];
        declarations.push({ from: lineOf(node.callee.end), to: lineOf(node.arguments[0]!.start), gates: inner });
      }
    }
    for (const child of children(node)) walk(child, inner);
  };
  walk(program, []);
  return { declarations, lines: text.split(/\r?\n/), lineOf };
}

function commentAbove(lines: string[], line: number): string {
  const block: string[] = [];
  for (let i = line - 2; i >= 0 && /^\s*(\/\/|\/\*|\*)/.test(lines[i]!); i--) block.unshift(lines[i]!);
  return block
    .map((text) => text.replace(/^\s*(\/\/|\/\*+|\*\/?)\s?|\s*\*\/\s*$/g, ""))
    .join(" ")
    .trim();
}

/** Sets the description of every `skipped` annotation whose gate the source shows; returns how many skips got one. */
export function addSkipReasons(suites: Suite[], root: string = process.cwd()): { explained: number; unexplained: number } {
  const sources = new Map<string, Source | undefined>();
  const read = (file: string): Source | undefined => {
    if (!sources.has(file)) {
      try {
        sources.set(file, parse(file, readFileSync(join(root, file), "utf8")));
      } catch (err) {
        console.error(`No skip reasons from ${file}: ${err instanceof Error ? err.message : String(err)}`);
        sources.set(file, undefined);
      }
    }
    return sources.get(file);
  };
  const counts = { explained: 0, unexplained: 0 };

  const reason = (chain: Location[]): string | undefined => {
    const found = new Map<string, string>();
    for (const { file, line } of chain) {
      const source = read(file);
      for (const gate of source?.declarations.find((d) => d.from <= line && line <= d.to)?.gates ?? []) {
        const comment = commentAbove(source!.lines, source!.lineOf(gate.at));
        found.set(`${file}:${gate.at}`, [gate.condition, comment].filter(Boolean).join(": "));
      }
    }
    // With two gates the source cannot tell which one fired.
    return found.size === 1 ? [...found.values()][0] || undefined : undefined;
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
