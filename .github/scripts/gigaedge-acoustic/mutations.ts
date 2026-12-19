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
  { file: V, find: `"" | "m01" => Voice::Male`, to: `"m01" => Voice::Male`, tests: ["a_russian_voice_resolves_with_or_without_the_giga_infix"] },
  {
    file: V,
    find: `"" | "m01" => Voice::Male`,
    to: `"" | "m01" | "vosk-m02" => Voice::Male`,
    tests: ["the_names_of_the_vosk_release_are_unknown_and_the_error_lists_the_new_ones"],
  },
  {
    file: V,
    find: `valid: ru-giga-f01, ru-giga-m01`,
    to: `valid: ru-giga-m01`,
    tests: ["the_names_of_the_vosk_release_are_unknown_and_the_error_lists_the_new_ones"],
  },
  {
    file: P,
    find: `            .all(|file| join_rel(dir, file).exists())`,
    to: `            .any(|file| join_rel(dir, file).exists())`,
    tests: ["a_russian_model_without_one_of_its_files_is_not_installed", "the_voices_are_listed_only_when_every_file_is_installed"],
  },
  {
    file: V,
    find: `"ru" if darwin && !russian_installed =>`,
    to: `"ru" if darwin =>`,
    tests: ["route_voice_gives_russian_the_gigaedge_voice_wherever_its_model_is_installed"],
  },
  {
    file: V,
    find: `RU_GIGAEDGE_VOICE: &str = "ru-giga-m01"`,
    to: `RU_GIGAEDGE_VOICE: &str = "ru-giga-f01"`,
    tests: [
      "route_voice_maps_every_row_of_the_routing_table",
      "route_voice_routes_every_language_to_a_male_voice_bar_the_documented_exceptions",
      "russian_text_takes_the_gigaedge_voice_on_every_platform_once_it_is_installed",
      "an_auto_voice_without_a_language_routes_cyrillic_text_to_gigaedge_off_macos",
    ],
  },
  {
    file: V,
    find: `not installed. run: kesha install --tts ru"`,
    to: `not installed. run: kesha install --tts"`,
    tests: ["a_missing_model_names_the_install_command_and_downloads_nothing"],
  },
  {
    file: K,
    find: `&[Script::Cyrillic, Script::Latin]`,
    to: `&[Script::Cyrillic]`,
    tests: [
      "the_russian_voices_take_cyrillic_and_latin",
      "both_voices_read_cyrillic_and_latin_without_a_warning",
      "a_refused_text_is_told_to_transliterate_into_the_scripts_of_the_voice",
    ],
  },
  {
    file: S,
    find: `ensure_script_supported(voice_id, &speakable_text(&segments, IpaText::Spoken))?;`,
    to: `ensure_script_supported(voice_id, text)?;`,
    tests: ["gigaedge_refuses_an_unpronounceable_script_before_it_loads_a_model"],
  },
  { file: S, find: `if !out.has_speech() &&`, to: `if out.is_empty() &&`, tests: ["text_with_nothing_to_pronounce_is_refused"] },
  {
    file: "rust/src/tts/seam.rs",
    find: `self.pieces.iter().any(|p| matches!(p, Piece::Synth(_)))`,
    to: `self.pieces.iter().all(|p| matches!(p, Piece::Synth(_)))`,
    tests: ["a_mark_alone_after_a_break_does_not_fail_the_text"],
  },
  { file: S, find: `if segments.is_empty() {`, to: `if false {`, n: 3, tests: ["an_ssml_document_without_text_is_text_empty"] },
  {
    file: S,
    find: `        warn_expand_abbrev_ignored("ru-giga-* voices");`,
    to: ``,
    tests: ["a_flag_or_tag_the_voice_ignores_warns_once_and_the_text_is_spoken"],
  },
  {
    file: S,
    find: `if matches!(seg, Speakable::Ipa { .. }) {`,
    to: `if false {`,
    tests: ["a_flag_or_tag_the_voice_ignores_warns_once_and_the_text_is_spoken"],
  },
  { file: S, find: `    let segments = ru::normalize_segments(segments);\n`, to: ``, tests: ["an_emphasis_with_a_stress_mark_is_spoken_without_a_warning"] },
  { file: S, find: `* sample_rate as f64).round()`, to: `* 0.9 * sample_rate as f64).round()`, tests: ["a_break_lasts_exactly_as_long_as_it_asks"] },
  {
    file: S,
    find: `ssml::Segment::Text(t) => push_unit(sink, &mut run, Speakable::Text(t))?,`,
    to: `ssml::Segment::Text(t) => { push_unit(sink, &mut run, Speakable::Text(t))?; flush_run(sink, &mut run, speed, out)?; }`,
    tests: ["the_sentences_of_neighbouring_tags_keep_their_pause"],
  },
  {
    file: S,
    find: `.synthesize(unit, self.voice, speed)`,
    to: `.synthesize(unit, self.voice, speed.clamp(1.0, 1.0))`,
    tests: ["the_rate_flag_and_prosody_rate_both_change_the_speed"],
  },
  { file: G, find: `.map_err(|e| broken(&models.join("question_rules.json"), &e))?`, to: `?`, tests: ["a_broken_file_is_a_model_load_failure"] },
  {
    file: G,
    find: `        .map_err(|e| super::model_load_failed("GigaEdge text", directory, e))`,
    to: `        .map_err(anyhow::Error::msg)`,
    tests: ["a_broken_file_is_a_model_load_failure"],
  },
  {
    file: G,
    find: `            .map_err(|e| broken(&models.join("voice.json"), &e))?;`,
    to: `?;`,
    tests: ["a_truncated_gigaedge_model_is_a_model_load_failure_with_a_reinstall_hint"],
  },
  {
    file: "rust/src/tts/sessions.rs",
    find: `            Some(engine) => engine,`,
    to: `            Some(engine) => { *engine = GigaEdge::open(model_dir)?; engine }`,
    tests: ["the_loop_loads_the_russian_voice_once"],
  },
  {
    file: L,
    find: `(c.is_alphabetic() && !out.is_empty())`,
    to: `(false && !out.is_empty())`,
    tests: ["latin_letters_stand_apart", "say_as_characters_is_read_one_by_one"],
  },
  {
    file: R,
    find: `            other => other,`,
    to: `            Segment::Text(t) => Segment::Text(numbers::verbalize(&t)),\n            other => other,`,
    tests: ["text_reaches_the_model_as_written"],
  },
  {
    file: C,
    find: `models::is_cached(models::ModelKind::GigaEdgeRu)`,
    to: `false`,
    n: 2,
    mac: true,
    tests: ["russian_text_takes_the_gigaedge_voice_on_every_platform_once_it_is_installed"],
  },
  {
    file: C,
    find: `models::is_cached(models::ModelKind::GigaEdgeRu)`,
    to: `true`,
    n: 2,
    mac: true,
    tests: ["russian_text_takes_milena_on_a_mac_without_the_model"],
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
