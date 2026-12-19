// mutations.ts <shard>: each entry breaks one line and names the tests that must go red, by assertion and not by compile error.
type Entry = { file: string; find: string; to: string; tests: string[]; n?: number; mac?: boolean };
const V = "rust/src/tts/voices.rs", S = "rust/src/tts/say.rs", G = "rust/src/tts/gigaedge.rs", C = "rust/src/cli/say.rs";
const R = "rust/src/tts/ru/mod.rs", L = "rust/src/tts/ru/letter_table.rs", K = "rust/src/tts/script.rs", P = "rust/src/models/paths.rs";
const DL = "rust/src/models/download.rs", MF = "rust/src/models/manifest.rs";
const entries: Entry[] = [
  { file: MF, find: '"text/ru/yo.dict",', to: '"text/ru/yo.dic",', tests: ["every_file_the_russian_voice_reads_is_pinned", "install_plan_model_paths_match_runtime_manifests"] },
  { file: MF, find: "gigaedge-tts-ru/resolve/0b6d567ae88685474b1cac4e4b25c5706f50d8c4/\",\n                $rel", to: "gigaedge-tts-ru/resolve/0b6d567ae88685474b1cac4e4b25c5706f50d8c5/\",\n                $rel", tests: ["the_russian_voice_is_pinned_whole_at_one_revision"] },
  { file: MF, find: '"ru" => "gigaedge"', to: '"ru" => "vosk"', tests: ["capabilities_expose_tts_languages"] },
  { file: P, find: "kind(ModelKind::GigaEdgeRu)", to: "kind(ModelKind::VoskRu)", tests: ["models_json_reports_every_part_of_a_staged_cache_installed"] },
  { file: DL, find: 'if langs.contains(&"ru") {\n        if let Some(event)', to: "if true {\n        if let Some(event)", tests: ["a_request_without_russian_keeps_the_vosk_model"] },
  { file: DL, find: 'if langs.contains(&"ru") {\n        if let Some(event)', to: "if false {\n        if let Some(event)", tests: ["the_vosk_model_is_gone_before_the_russian_voice_is_requested"] },
  { file: DL, find: "dir_bytes(&dir) as f64 / 1e6", to: "dir_bytes(&dir) as f64 / 1e5", tests: ["the_removal_reports_the_freed_size_once"] },
  { file: DL, find: "Err(e) if e.kind() == io::ErrorKind::NotFound => None,\n        Err(e) => Some(events::Event::warn(\n            events::W_INSTALL", to: "Err(e) if e.kind() == io::ErrorKind::NotFound => None,\n        Err(e) => Some(events::Event::warn(\n            events::W_GENERIC", tests: ["a_vosk_model_that_cannot_be_deleted_is_a_warning_and_the_download_goes_on"] },
  { file: R, find: "Segment::Text(t) => Segment::Text(fold_fullwidth(&t)),", to: "Segment::Text(t) => Segment::Text(t),", tests: ["fullwidth_forms_become_ascii_and_other_signs_stay", "a_fullwidth_word_is_spoken_alone_and_inside_a_russian_sentence"] },
  { file: R, find: "            other => other,\n        })\n        .collect()\n}\n\n/// Turn", to: "            '№' => 'N',\n            other => other,\n        })\n        .collect()\n}\n\n/// Turn", tests: ["fullwidth_forms_become_ascii_and_other_signs_stay"] },
];

const shard = Bun.argv[2]!;
const mine = entries.filter((e, i) => (shard === "mac" ? e.mac : !e.mac && i % 3 === Number(shard)));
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
  console.log(`${ok ? "RED" : "PROBLEM"} exit ${run.exitCode} ${e.file} :: ${e.find.trim()} => ${e.to.trim()}\n    red: ${red.join(", ") || "none"} of ${e.tests.length}`);
  if (!ok) console.log(log.slice(-6000));
  else console.log(mutated.split("\n").filter((l) => /panicked at|left:|right:/.test(l)).slice(0, 4).map((l) => `    ${l.trim().slice(0, 200)}`).join("\n"));
}
console.log(`${mine.length - bad} of ${mine.length} mutations turned every named test red`);
process.exit(bad === 0 ? 0 : 1);
