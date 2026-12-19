// mutations.ts <shard>: each entry breaks one line and names the tests that must go red, by assertion and not by compile error.
type Entry = { file: string; find: string; to: string; tests: string[]; n?: number; mac?: boolean };
const V = "rust/src/tts/voices.rs",
  S = "rust/src/tts/say.rs",
  G = "rust/src/tts/gigaedge.rs",
  C = "rust/src/cli/say.rs";
const R = "rust/src/tts/ru/mod.rs",
  L = "rust/src/tts/ru/letter_table.rs",
  K = "rust/src/tts/script.rs",
  P = "rust/src/models/paths.rs";
const entries: Entry[] = [
  {
    file: V,
    find: '"" | "m01" => Voice::Male',
    to: '"" | "m01" => Voice::VendorMale',
    tests: ["a_russian_voice_resolves_with_or_without_the_giga_infix"],
  },
  {
    file: G,
    find: "VendorMale = 1,\n    Male = 2,",
    to: "VendorMale = 2,\n    Male = 1,",
    tests: [
      "a_russian_voice_resolves_with_or_without_the_giga_infix",
      "the_audio_is_as_long_and_as_loud_as_the_reference",
    ],
  },
  {
    file: L,
    find: "last_was_named = c.is_alphabetic();",
    to: "last_was_named = false;",
    tests: ["latin_letters_stand_apart", "say_as_characters_is_read_one_by_one"],
  },
];

const shard = Bun.argv[2]!;
const mine = entries.filter((e, i) => (shard === "mac" ? e.mac : !e.mac && i % 4 === Number(shard)));
if (mine.length === 0) throw new Error(`no mutations in shard ${shard}`);
let bad = 0;
for (const e of mine) {
  const filter = e.tests.map((t) => `test(/${t}$/)`).join(" + ");
  const command = ["cargo", "nextest", "run", "--manifest-path", "rust/Cargo.toml", "--no-fail-fast", "-E", filter];
  const argv = ["bun", "scripts/mutate.ts", "--timeout", "900", ...(e.n ? ["--occurrences", String(e.n)] : []), e.file, e.find, e.to, ...command];
  const run = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
  const log = Bun.stripANSI(`${run.stdout}${run.stderr}`);
  const mutated = log.slice(log.indexOf("Summary") + 1);
  const red = e.tests.filter((t) => new RegExp(`FAIL .*${t}`).test(mutated));
  const ok = run.exitCode === 0 && red.length === e.tests.length;
  if (!ok) bad++;
  console.log(
    `${ok ? "RED" : "PROBLEM"} exit ${run.exitCode} ${e.file} :: ${e.find.trim()} => ${e.to.trim()}\n    red: ${red.join(", ") || "none"} of ${e.tests.length}`,
  );
  if (!ok) console.log(log.slice(-6000));
  else
    console.log(
      mutated
        .split("\n")
        .filter((l) => /panicked at|left:|right:/.test(l))
        .slice(0, 4)
        .map((l) => `    ${l.trim().slice(0, 200)}`)
        .join("\n"),
    );
}
console.log(`${mine.length - bad} of ${mine.length} mutations turned every named test red`);
process.exit(bad === 0 ? 0 : 1);
