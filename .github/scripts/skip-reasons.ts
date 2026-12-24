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
  params: Node[];
  body: Node[] | Node;
  declarations: Node[];
  left: Node;
};
/** `id` tells two gates apart, `at` is where the comment on it sits. */
type Gate = { id: number; condition: string; at: number };
/** Names declared in one lexical scope; a name bound to anything but `const x = …` maps to nothing. */
type Scope = { names: Map<string, Node | undefined>; outer?: Scope };
/** A call that declares a test or a describe: the lines Bun may report for it, and the gates on it and around it. */
type Declaration = { from: number; to: number; gates: Gate[] };
type Source = { declarations: Declaration[]; lines: string[]; lineOf: (offset: number) => number };

const ROOTS = new Set(["test", "it", "describe"]);
const CONDITIONAL = new Set(["skipIf", "todoIf", "if"]);

function children(node: Node): Node[] {
  const values: unknown[] = Object.values(node).flat();
  return values.filter((value): value is Node => typeof (value as Partial<Node> | null)?.type === "string");
}

/** The names a parameter or loop pattern binds. */
function identifiers(node: Node): string[] {
  return node.type === "Identifier" ? [node.name] : children(node).flatMap(identifiers);
}

function parse(file: string, text: string): Source {
  const program = parseSync(file, text, { preserveParens: false }).program as unknown as Node;
  const starts = [0, ...[...text.matchAll(/\n/g)].map((m) => m.index + 1)];
  const lineOf = (offset: number) => starts.findLastIndex((start) => start <= offset) + 1;
  const source = (node: Node) => text.slice(node.start, node.end).replace(/\s+/g, " ");

  const open = (node: Node, outer: Scope): Scope => {
    const statements = node.type === "Program" || node.type === "BlockStatement" ? (node.body as Node[]) : undefined;
    const bound = [...(node.params ?? []), ...(node.type.startsWith("For") && node.left ? [node.left] : [])];
    if (!statements && bound.length === 0) return outer;
    const names: Scope["names"] = new Map();
    for (const pattern of bound) for (const name of identifiers(pattern)) names.set(name, undefined);
    for (const statement of statements ?? []) {
      for (const declared of statement.declarations ?? [])
        if (declared.id.type === "Identifier") names.set(declared.id.name, declared.init ? declared : undefined);
    }
    return { names, outer };
  };

  /** The gates of an expression that evaluates to a test function, or nothing when it is not one. */
  const resolve = (node: Node, scope: Scope, seen: Set<Node> = new Set()): Gate[] | undefined => {
    if (node.type === "Identifier") {
      let holder: Scope | undefined = scope;
      while (holder && !holder.names.has(node.name)) holder = holder.outer;
      if (!holder) return ROOTS.has(node.name) ? [] : undefined;
      const variable = holder.names.get(node.name);
      if (!variable || seen.has(variable)) return undefined;
      return resolve(variable.init!, holder, new Set([...seen, variable]))?.map((gate) => ({ ...gate, at: variable.start }));
    }
    if (node.type === "MemberExpression") {
      const gates = resolve(node.object, scope, seen);
      const name = node.property.name;
      return gates && (name === "skip" || name === "todo") ? [...gates, { id: node.end, condition: "", at: node.start }] : gates;
    }
    if (node.type === "CallExpression") {
      const { callee } = node;
      if (callee.type === "MemberExpression" && CONDITIONAL.has(callee.property.name)) {
        const gates = resolve(callee.object, scope, seen);
        const condition = `${callee.property.name}(${node.arguments.map(source).join(", ")})`;
        return gates && [...gates, { id: node.end, condition, at: node.start }];
      }
      return resolve(callee, scope, seen);
    }
    if (node.type === "ConditionalExpression") {
      const branches = [resolve(node.consequent, scope, seen), resolve(node.alternate, scope, seen)];
      if (branches.every((gates) => gates === undefined)) return undefined;
      return branches.some((gates) => gates?.length) ? [{ id: node.end, condition: source(node), at: node.start }] : [];
    }
    return undefined;
  };

  const declarations: Declaration[] = [];
  const walk = (node: Node, outer: Gate[], around: Scope): void => {
    const scope = open(node, around);
    let inner = outer;
    // A name and something to run, or a bare `test.todo("name")`; `skipIf(x)` and `each(rows)` are neither.
    if (node.type === "CallExpression" && (node.arguments.length > 1 || node.arguments[0]?.type === "Literal")) {
      const own = resolve(node.callee, scope);
      if (own) {
        inner = [...outer, ...own];
        declarations.push({ from: lineOf(node.callee.end), to: lineOf(node.arguments[0]!.start), gates: inner });
      }
    }
    for (const child of children(node)) walk(child, inner, scope);
  };
  walk(program, [], { names: new Map() });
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

  // The test's own declaration must be recognised, and one gate must be on it and around it; else any reason is a guess.
  const reason = (own: Location, suiteChain: Location[]): string | undefined => {
    const found = new Map<string, string>();
    for (const [index, { file, line }] of [own, ...suiteChain].entries()) {
      const source = read(file);
      const matches = source?.declarations.filter((d) => d.from <= line && line <= d.to) ?? [];
      if (index === 0 && matches.length === 0) return undefined;
      // Two declarations on one line carry gates of their own, and the report does not say which this is.
      if (new Set(matches.map((d) => d.gates.map((gate) => gate.id).join())).size > 1) return undefined;
      for (const gate of matches[0]?.gates ?? []) {
        const comment = commentAbove(source!.lines, source!.lineOf(gate.at));
        found.set(`${file}:${gate.id}`, [gate.condition, comment].filter(Boolean).join(": "));
      }
    }
    return found.size === 1 ? [...found.values()][0] || undefined : undefined;
  };

  const walk = (suite: Suite, outer: Location[]): void => {
    const chain = suite.location ? [suite.location, ...outer] : outer;
    for (const child of suite.suites ?? []) walk(child, chain);
    for (const test of suite.tests ?? []) {
      const skips = (test.attempts ?? []).flatMap((a) => a.annotations ?? []).filter((a) => a.type === "skipped" && !a.description);
      if (skips.length === 0) continue;
      const found = test.location && reason(test.location, chain);
      counts[found ? "explained" : "unexplained"]++;
      if (found) for (const skip of skips) skip.description = found;
    }
  };

  for (const suite of suites) walk(suite, []);
  return counts;
}
