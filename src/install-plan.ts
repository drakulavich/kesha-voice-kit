import { existsSync, statSync } from "node:fs";
import { humanBytes } from "./format";
import { dirname, join } from "node:path";
import { engineModelStatesOrWarn, getEngineBinPath, getEngineCapabilities, type EngineCapabilities, type ModelStates } from "./engine";
import { checkEngineWritable, installedEnginePassesCheck, SIDECARS } from "./engine-install";
import { engineTarget, isDarwinArm64 } from "./engine-targets";
import { readInstalledEngineVersion } from "./engine-version-marker";
import { keshaCacheDir } from "./paths";
import { engineVersion, injectedEnginePins, packageVersion } from "./package-info";
import { KOKORO_ANE_NOTE, kokoroAneComponents, voicePackLanguage } from "./kokoro-ane";
import { kokoroAneDir, kokoroAneZhDir, kokoroG2pDir } from "./fluid-roots";
import modelPlan from "../model-plan.json" with { type: "json" };
import { FLUID_ASR_CACHE_NOTE, fluidAsrCachePath, fluidAsrCacheReady, isCoremlBackend } from "./fluid-asr-cache";

export interface InstallPlanOptions {
  noCache?: boolean;
  backend?: string;
  /** Resolved TTS language codes, e.g. ["en", "ru"]. */
  ttsLangs?: string[];
  vad?: boolean;
  cohere?: boolean;
  gigaam?: boolean;
  /** `--engine-version`; the plan must preview the release the real install would fetch. */
  engineVersion?: string;
}

interface PlanFile {
  relPath: string;
  sizeBytes: number;
}

interface ModelPlan {
  asr: PlanFile[];
  aneEn: PlanFile[];
  kokoroG2p: PlanFile[];
  aneVoices: PlanFile[];
  aneZh: PlanFile[];
  aneZhG2p: PlanFile[];
  langId: PlanFile[];
  vad: PlanFile[];
  g2pCharsiu: PlanFile[];
  kokoroGraph: PlanFile;
  kokoroVoices: Record<string, PlanFile>;
  gigaedgeRu: PlanFile[];
  cohere: PlanFile[];
  gigaam: PlanFile[];
  gigaamCoreml: PlanFile[];
}

interface PlanComponent {
  name: string;
  source: string;
  /** Null for a release asset whose size only a published CLI's Engine pin carries. */
  sizeBytes: number | null;
  cached: boolean;
  /** Of `sizeBytes`, what an install without --no-cache downloads; when absent, `cached` decides between nothing and all. */
  missingBytes?: number;
  refresh: boolean;
  note?: string;
  /** Fetched by a backend into its own cache — excluded from the Kesha-managed totals. */
  external?: boolean;
  bundle?: { root: string; files: PlanFile[]; purged?: boolean };
  /** Not named by the command, so a cold cache would not fetch it. */
  installedEarlier?: boolean;
}

interface PlanWarmup {
  name: string;
  note: string;
}

// Shared plan metadata keeps `kesha install --plan` usable before the engine
// exists. Rust tests guard these cache paths against its pinned manifests.
const plan: ModelPlan = modelPlan;
const {
  asr: ASR_FILES,
  langId: LANG_ID_FILES,
  vad: VAD_FILES,
  g2pCharsiu: G2P_CHARSIU_FILES,
  kokoroGraph: KOKORO_GRAPH_FILE,
  kokoroVoices: KOKORO_VOICE_FILES,
  gigaedgeRu: GIGAEDGE_RU_FILES,
  cohere: COHERE_FILES,
  gigaam: GIGAAM_FILES,
  gigaamCoreml: GIGAAM_COREML_FILES,
  aneEn: ANE_EN_FILES,
  kokoroG2p: KOKORO_G2P_FILES,
  aneVoices: ANE_VOICE_FILES,
  aneZh: ANE_ZH_FILES,
  aneZhG2p: ANE_ZH_G2P_FILES,
} = plan;

/** Languages the English ANE variant serves; mirrors `models/staging.rs::ANE_ENGLISH_VARIANT_LANGS`. */
const ANE_ENGLISH_VARIANT_LANGS = ["en", "es", "fr", "hi", "it", "ja", "pt"];

function aneVoicePacks(langs: string[]): PlanFile[] {
  return ANE_VOICE_FILES.filter((file) => {
    const lang = voicePackLanguage(file.relPath);
    return lang !== undefined && langs.includes(lang);
  });
}

function kokoroPlanFiles(langs: string[]): PlanFile[] {
  const files: PlanFile[] = [KOKORO_GRAPH_FILE];
  for (const l of langs) {
    const v = KOKORO_VOICE_FILES[l];
    if (v) files.push(v);
  }
  return files;
}

function sumFiles(files: PlanFile[]): number {
  return files.reduce((sum, file) => sum + file.sizeBytes, 0);
}

/** Known only for the Engine a published CLI pins: a source checkout, or `--engine-version`, names a release whose sizes it never saw. */
function releaseAssetSize(assetName: string, version: string): number | null {
  return injectedEnginePins?.version === version ? (injectedEnginePins.size[assetName] ?? null) : null;
}

const inPurgedBundle = (path: string) => !existsSync(path.replace(/(\.mlmodelc)[\\/].*/, "$1/model.mil"));

/** By size: a hash would read hundreds of MB for one figure. */
function filesToDownload(root: string, files: PlanFile[], purged = false): PlanFile[] {
  return files.filter((file) => {
    const path = join(root, file.relPath);
    if (purged && inPurgedBundle(path)) return true;
    return !existsSync(path) || statSync(path).size !== file.sizeBytes;
  });
}

/** Mirrors `refresh_present` in `rust/src/models/download.rs`: it replaces changed files and fetches no missing one. */
function replacedEarlierModels(listed: PlanComponent[], every: PlanComponent[]): PlanComponent[] {
  const named = new Set(listed.flatMap(({ bundle }) => bundle?.files.map((f) => join(bundle.root, f.relPath)) ?? []));
  return every.flatMap(({ name, source, bundle }) => {
    if (!bundle) return [];
    const present = bundle.files.filter((file) => {
      const path = join(bundle.root, file.relPath);
      return !named.has(path) && existsSync(path) && !(bundle.purged && inPurgedBundle(path));
    });
    const sizeBytes = sumFiles(filesToDownload(bundle.root, present));
    if (sizeBytes === 0) return [];
    const note = "installed earlier; the install replaces its files that changed";
    return [{ name, source, sizeBytes, cached: false, refresh: false, installedEarlier: true, note }];
  });
}

function runBytes(c: PlanComponent): number {
  const size = c.sizeBytes ?? 0;
  if (c.refresh) return size;
  return c.missingBytes ?? (c.cached ? 0 : size);
}

/** Whether the Engine reports a component installed (#1677); undefined when its answer names no such key, so the file check decides. */
type Verdict = (states: ModelStates) => boolean | undefined;

const whole =
  (key: string): Verdict =>
  (states) => {
    const state = states[key];
    return typeof state === "boolean" ? state : undefined;
  };

const everyLanguage =
  (key: string, langs: string[]): Verdict =>
  (states) => {
    const perLang = states[key];
    return typeof perLang === "object" ? langs.every((l) => perLang[l] === true) : undefined;
  };

const both =
  (a: Verdict, b: Verdict): Verdict =>
  (states) => {
    const [x, y] = [a(states), b(states)];
    return x === undefined || y === undefined ? undefined : x && y;
  };

function bundleComponent(input: {
  root: string;
  name: string;
  source: string;
  files: PlanFile[];
  states: ModelStates | null;
  installed: Verdict;
  /** The install deletes a bundle without `model.mil` here and downloads it whole (`purge_incomplete_ane_bundles`). */
  purged?: boolean;
  refresh: boolean;
  note?: string;
}): PlanComponent {
  const missing = filesToDownload(input.root, input.files, input.purged);
  const cached = (input.states ? input.installed(input.states) : undefined) ?? missing.length === 0;
  return {
    name: input.name,
    source: input.source,
    sizeBytes: sumFiles(input.files),
    cached,
    // Every file here and the Engine still calls it missing: it looks elsewhere, so all of it is fetched there.
    missingBytes: cached || missing.length > 0 ? sumFiles(missing) : undefined,
    refresh: input.refresh,
    note: input.note,
    bundle: input,
  };
}

/**
 * A CoreML engine cannot read the ONNX weights, so quoting their 0.73 GB would
 * promise a download that never happens. FluidAudio fetches its own bundle during
 * the install warm-up instead — still a cost, so it is named rather than dropped (#684).
 *
 * Measured from `parakeet-tdt-0.6b-v3` with the int8-v2 encoder, the directory the bridge actually
 * loads. A `…-v3-coreml` sibling may also exist from earlier versions; counting it here
 * would overstate the plan against what `status --disk` then reports. An estimate, not a
 * manifest sum — rendered as approximate.
 */
const FLUID_ASR_BUNDLE_BYTES = 614 * 1024 * 1024;

/**
 * An explicit `--coreml` / `--onnx` wins. Otherwise ask the engine the install keeps, so a custom
 * `KESHA_ENGINE_BIN` is planned for what it actually is rather than what the host usually
 * ships (#684); one the install replaces has no say (#1777). The probe is optional: `--plan` must still work before any engine exists,
 * and `isCoremlBackend` falls back to the platform when it yields nothing.
 */
function planBackendIsCoreml(options: InstallPlanOptions, probed: EngineCapabilities | null): boolean {
  if (options.backend === "coreml") return true;
  if (options.backend === "onnx") return false;
  return isCoremlBackend(probed?.backend);
}

function fluidAsrComponent(states: ModelStates | null): PlanComponent {
  return {
    name: "ASR Parakeet TDT v3 (CoreML)",
    source: "FluidAudio cache",
    sizeBytes: FLUID_ASR_BUNDLE_BYTES,
    cached: typeof states?.asr === "boolean" ? states.asr : fluidAsrCacheReady(fluidAsrCachePath()),
    // `--no-cache` is a Kesha-cache flag; FluidAudio's bundle is not re-fetched by it.
    refresh: false,
    external: true,
    note: FLUID_ASR_CACHE_NOTE,
  };
}

async function engineIsCached(binPath: string, version: string): Promise<boolean> {
  return existsSync(binPath) && readInstalledEngineVersion(binPath) === version && (await installedEnginePassesCheck(binPath));
}

function buildEngineComponent(noCache: boolean, version: string, engineCached: boolean): PlanComponent {
  const target = engineTarget();
  if (target) {
    return {
      name: `Engine ${target.assetName}`,
      source: `GitHub release v${version}`,
      sizeBytes: releaseAssetSize(target.assetName, version),
      cached: engineCached,
      refresh: noCache,
    };
  }
  return {
    name: `Engine for ${process.platform} ${process.arch}`,
    source: "GitHub release",
    sizeBytes: 0,
    cached: false,
    refresh: false,
    note: "unsupported platform",
  };
}

function buildSidecarComponents(engineDir: string, noCache: boolean, version: string, engineCached: boolean): PlanComponent[] {
  if (!isDarwinArm64()) return [];
  return SIDECARS.map((sidecar) => ({
    name: `Sidecar ${sidecar.assetName}`,
    source: `GitHub release v${version}`,
    sizeBytes: releaseAssetSize(sidecar.assetName, version),
    // A cold engine fetch re-downloads every sidecar; only a cache hit tops up the missing ones.
    cached: engineCached && existsSync(join(engineDir, sidecar.fileBasename)),
    refresh: noCache,
  }));
}

function buildTtsComponents(
  cacheRoot: string,
  ttsLangs: string[],
  noCache: boolean,
  states: ModelStates | null,
): { components: PlanComponent[]; warmups: PlanWarmup[]; wantsAnyKokoro: boolean } {
  if (ttsLangs.length === 0) return { components: [], warmups: [], wantsAnyKokoro: false };

  // Darwin ANE serves every non-ru language through Kokoro (en/es/fr/it/pt + the
  // ANE-only hi/ja/zh), so the warm-up gate mirrors engine-install.ts's
  // `some((l) => l !== "ru")`. The ONNX component, by contrast, only covers the
  // graph-backed en/es/fr/it/pt set (hi/ja/zh are darwin-only and rejected on ONNX).
  const wantsAnyKokoro = ttsLangs.some((l) => l !== "ru");
  const wantsOnnxKokoro = ttsLangs.some((l) => ["en", "es", "fr", "it", "pt"].includes(l));
  const wantsG2p = ttsLangs.some((l) => ["es", "fr", "it", "pt"].includes(l));
  const wantsRu = ttsLangs.includes("ru");

  const components: PlanComponent[] = [];
  const warmups: PlanWarmup[] = [];

  if (isDarwinArm64()) {
    const aneDir = kokoroAneDir({ cacheRoot });
    if (ttsLangs.some((l) => ANE_ENGLISH_VARIANT_LANGS.includes(l))) {
      components.push(
        bundleComponent({
          root: aneDir,
          name: "TTS Kokoro ANE chain",
          source: "FluidAudio bundle",
          files: ANE_EN_FILES,
          states,
          installed: whole("aneEn"),
          purged: true,
          refresh: noCache,
          note: "the 7-stage CoreML chain every non-Mandarin ANE voice runs through",
        }),
      );
      components.push(
        bundleComponent({
          root: kokoroG2pDir({ cacheRoot }),
          name: "TTS Kokoro G2P (ANE)",
          source: "FluidAudio bundle",
          files: KOKORO_G2P_FILES,
          states,
          installed: whole("kokoroG2p"),
          refresh: noCache,
          note: "shared BART G2P and the Misaki lexicon",
        }),
      );
      const packs = aneVoicePacks(ttsLangs);
      if (packs.length > 0) {
        components.push(
          bundleComponent({
            root: aneDir,
            name: "TTS Kokoro ANE voice packs",
            source: "FluidAudio bundle",
            files: packs,
            states,
            installed: everyLanguage("aneVoices", [...new Set(packs.map((f) => voicePackLanguage(f.relPath)!))]),
            refresh: noCache,
            note: `voices for ${ttsLangs.filter((l) => ANE_ENGLISH_VARIANT_LANGS.includes(l)).join(", ")}`,
          }),
        );
      }
    }
    if (ttsLangs.includes("zh")) {
      components.push(
        bundleComponent({
          root: kokoroAneZhDir({ cacheRoot }),
          name: "TTS Kokoro ANE Mandarin bundle",
          source: "FluidAudio bundle",
          files: [...ANE_ZH_FILES, ...ANE_ZH_G2P_FILES],
          states,
          installed: both(whole("aneZh"), whole("aneZhG2p")),
          purged: true,
          refresh: noCache,
          note: "Mandarin runs its own CoreML chain and pinyin dictionaries",
        }),
      );
    }
    if (wantsAnyKokoro) {
      const paths = kokoroAneComponents({ cacheRoot }, states).map((c) => c.path);
      warmups.push({
        name: "TTS Kokoro (ANE)",
        note: `${KOKORO_ANE_NOTE} (${paths.join(", ")})`,
      });
    }
  } else {
    if (wantsOnnxKokoro) {
      components.push(
        bundleComponent({
          root: cacheRoot,
          name: "TTS Kokoro graph + voices",
          source: "model cache",
          files: kokoroPlanFiles(ttsLangs),
          states,
          installed: (s) =>
            whole("kokoroGraph")(s) &&
            everyLanguage(
              "kokoroVoices",
              ttsLangs.filter((l) => KOKORO_VOICE_FILES[l]),
            )(s),
          refresh: noCache,
          note: `voices for ${ttsLangs.filter((l) => l !== "ru").join(", ")}`,
        }),
      );
    }
    if (wantsG2p) {
      components.push(
        bundleComponent({
          root: cacheRoot,
          name: "G2P CharsiuG2P byt5-tiny",
          source: "model cache",
          files: G2P_CHARSIU_FILES,
          states,
          installed: whole("g2pCharsiu"),
          refresh: noCache,
          note: "multilingual G2P for es/fr/it/pt (CC-BY 4.0)",
        }),
      );
    }
  }

  if (wantsRu) {
    components.push(
      bundleComponent({
        root: cacheRoot,
        name: "TTS GigaEdge RU",
        source: "model cache",
        files: GIGAEDGE_RU_FILES,
        states,
        installed: whole("gigaedgeRu"),
        refresh: noCache,
        note: "Russian ru-giga-* voices",
      }),
    );
  }

  return { components, warmups, wantsAnyKokoro };
}

function assembleComponents(input: {
  cacheRoot: string;
  engineCached: boolean;
  engineDir: string;
  noCache: boolean;
  options: InstallPlanOptions;
  coreml: boolean;
  version: string;
  ttsComponents: PlanComponent[];
  states: ModelStates | null;
}): PlanComponent[] {
  const { cacheRoot, noCache, options, states } = input;
  const modelBundle = (name: string, files: PlanFile[], note: string, key: string) =>
    bundleComponent({ root: cacheRoot, name, source: "model cache", files, states, installed: whole(key), refresh: noCache, note });

  const components: PlanComponent[] = [
    buildEngineComponent(noCache, input.version, input.engineCached),
    ...buildSidecarComponents(input.engineDir, noCache, input.version, input.engineCached),
    input.coreml ? fluidAsrComponent(states) : modelBundle("ASR Parakeet TDT Ultra", ASR_FILES, "required for speech-to-text", "asr"),
    modelBundle(
      "Audio language ID ECAPA",
      LANG_ID_FILES,
      "required for --json, --toon, --format transcript, --lang, and --verbose language metadata",
      "langId",
    ),
    ...input.ttsComponents,
  ];
  if (options.vad || options.gigaam) {
    components.push(
      modelBundle(
        "VAD Silero v5",
        VAD_FILES,
        options.vad ? "long-audio preprocessing" : "long-audio preprocessing; --gigaam installs it to cut audio over 30 s",
        "vad",
      ),
    );
  }
  if (options.cohere) {
    components.push(
      modelBundle(
        "ASR Cohere Transcribe 2.0 Nano",
        COHERE_FILES,
        isDarwinArm64()
          ? "Arabic, Chinese, Japanese, Korean and Vietnamese speech"
          : "darwin-arm64 only; install will reject this flag on the current platform",
        "cohere",
      ),
    );
  }
  if (options.gigaam) {
    components.push(
      modelBundle(
        "ASR GigaAM Multilingual v2",
        input.coreml ? GIGAAM_COREML_FILES : GIGAAM_FILES,
        "Russian, Belarusian, Kazakh, Kyrgyz, Uzbek, Tajik, Azerbaijani, Georgian, Armenian, Bashkir, Tatar and Turkmen speech",
        "gigaam",
      ),
    );
  }
  return components;
}

function renderHeader(cacheRoot: string, binPath: string, backend: string | undefined, version: string): string[] {
  const pinNote = version === engineVersion ? "" : ` (overrides the pinned v${engineVersion})`;
  return [
    "Kesha install plan",
    "",
    `Package: @drakulavich/kesha-voice-kit ${packageVersion}`,
    `Engine release: v${version}${pinNote}`,
    `Platform: ${process.platform} ${process.arch}`,
    `Cache: ${cacheRoot}`,
    `Engine binary: ${binPath}`,
    backend ? `Requested backend: ${backend}` : "Requested backend: auto",
    "",
    "Components:",
  ];
}

function renderComponentLines(components: PlanComponent[]): string[] {
  const status = (c: PlanComponent) => (c.refresh ? "refresh" : c.cached ? "cached" : "needed");
  const lines: string[] = [];
  for (const c of components) {
    const size = c.sizeBytes === null ? "size unknown" : c.external ? `~${humanBytes(c.sizeBytes)}` : humanBytes(c.sizeBytes);
    const detail = c.sizeBytes === null ? "not pinned in this build" : c.external ? "approximate" : `${c.sizeBytes} bytes`;
    lines.push(`  - ${c.name}: ${size} (${detail}, ${status(c)}, ${c.source})`);
    const run = runBytes(c);
    if (run > 0 && run !== c.sizeBytes) lines.push(`    this run downloads ${humanBytes(run)} of it`);
    if (c.note) lines.push(`    ${c.note}`);
  }
  return lines;
}

function renderWarmupLines(warmups: PlanWarmup[]): string[] {
  if (warmups.length === 0) return [];
  return ["", "Warm-ups:", ...warmups.map((w) => `  - ${w.name}: ${w.note}`)];
}

function renderTotalLines(components: PlanComponent[]): string[] {
  // External components are fetched by a backend into its own cache, so they cannot
  // sit under a total labelled "Kesha-managed" — they get their own line (#684).
  const managed = components.filter((c) => !c.external);
  const external = components.filter((c) => c.external);
  const bytes = (c: PlanComponent) => c.sizeBytes ?? 0;
  const coldBytes = managed.reduce((sum, c) => (c.installedEarlier ? sum : sum + bytes(c)), 0);
  const expectedNetworkBytes = managed.reduce((sum, c) => sum + runBytes(c), 0);
  const lines = [
    "",
    "Totals:",
    `  Cold-cache Kesha-managed download: ${humanBytes(coldBytes)}`,
    `  Expected Kesha-managed network for this run: ${humanBytes(expectedNetworkBytes)}`,
  ];
  const unknown = managed.filter((c) => c.sizeBytes === null).map((c) => c.name);
  if (unknown.length > 0) lines.push(`  Not counted (size unknown): ${unknown.join(", ")}`);
  const externalPending = external.reduce((sum, c) => sum + runBytes(c), 0);
  if (externalPending > 0) {
    lines.push(`  Additionally fetched by the backend into its own cache: ~${humanBytes(externalPending)}`);
  }
  return lines;
}

function renderBehaviorLines(ttsLangs: string[], wantsAnyKokoro: boolean): string[] {
  const lines = [
    "",
    "Install behavior:",
    "  - No files are downloaded or changed by --plan.",
    "  - install verifies model SHA-256 hashes and reuses matching cached files unless --no-cache is set.",
    isDarwinArm64() ? "  - macOS install signs/unquarantines downloaded binaries for Gatekeeper." : "  - No macOS Gatekeeper signing step on this platform.",
    "  - install warms the ASR backend after downloads; CoreML warm-up typically takes 1-2 min, ONNX warm-up is about 500 ms.",
  ];
  if (ttsLangs.length > 0 && wantsAnyKokoro && isDarwinArm64()) {
    lines.push("  - --tts stages FluidAudio's Kokoro ANE assets during install, then warms the CoreML chain; first synthesis compiles, it does not download.");
  }
  return lines;
}

/** Argv of the `kesha install` invocation a plan describes. Shared with `kesha init`, whose suggestions must stay in step with it. */
export function installCommandTokens(options: InstallPlanOptions, ttsLangs: string[]): string[] {
  return [
    "kesha",
    "install",
    ...(options.engineVersion ? ["--engine-version", options.engineVersion] : []),
    options.noCache ? "--no-cache" : "",
    options.backend === "coreml" ? "--coreml" : "",
    options.backend === "onnx" ? "--onnx" : "",
    ...(ttsLangs.length > 0 ? ["--tts", ...ttsLangs] : []),
    options.vad ? "--vad" : "",
    options.cohere ? "--cohere" : "",
    options.gigaam ? "--gigaam" : "",
  ].filter(Boolean);
}

/** Reconstructs the `kesha install` invocation this plan describes, so users can copy it verbatim. */
export function buildInstallCommand(options: InstallPlanOptions, ttsLangs: string[]): string {
  return installCommandTokens(options, ttsLangs).join(" ");
}

function renderFooter(input: {
  components: PlanComponent[];
  warmups: PlanWarmup[];
  ttsLangs: string[];
  wantsAnyKokoro: boolean;
  options: InstallPlanOptions;
}): string[] {
  return [
    ...renderWarmupLines(input.warmups),
    ...renderTotalLines(input.components),
    ...renderBehaviorLines(input.ttsLangs, input.wantsAnyKokoro),
    "",
    `Run: ${buildInstallCommand(input.options, input.ttsLangs)}`,
    "",
  ];
}

function gigaamWarmups(coreml: boolean, options: InstallPlanOptions): PlanWarmup[] {
  return coreml && options.gigaam ? [{ name: "GigaAM (CoreML)", note: "about 7 s and a few GB of Core ML cache" }] : [];
}

export async function renderInstallPlan(options: InstallPlanOptions = {}): Promise<string> {
  const cacheRoot = keshaCacheDir();
  const binPath = getEngineBinPath();
  const engineDir = dirname(binPath);
  const noCache = options.noCache === true;
  const ttsLangs = options.ttsLangs ?? [];

  const version = options.engineVersion ?? engineVersion;

  const engineCached = await engineIsCached(binPath, version);
  const engineKept = engineCached && !(noCache && checkEngineWritable(engineDir));
  // An Engine this install replaces answers for its own pins, not for those of the one that follows (#1728), and may be altered (#2022).
  const probed = engineKept ? await getEngineCapabilities().catch(() => null) : null;
  const coreml = planBackendIsCoreml(options, probed);
  const engineStates = probed ? await engineModelStatesOrWarn() : null;
  // The Engine's `asr` and `gigaam` are its own backend's files; a plan for the other backend cannot reuse them.
  const states =
    engineStates && isCoremlBackend(probed?.backend) !== coreml
      ? Object.fromEntries(Object.entries(engineStates).filter(([key]) => key !== "asr" && key !== "gigaam"))
      : engineStates;
  const tts = buildTtsComponents(cacheRoot, ttsLangs, noCache, states);
  const context = { cacheRoot, engineCached, engineDir, noCache, coreml, version, states };
  const components = assembleComponents({ ...context, options, ttsComponents: tts.components });
  // Another version's Engine pins its own files; this CLI's sizes cannot tell which of them are stale.
  if (version !== engineVersion) {
    for (const c of components) if (c.cached) c.missingBytes = 0;
  } else {
    const every = assembleComponents({
      ...context,
      options: { vad: true, cohere: coreml, gigaam: true },
      ttsComponents: buildTtsComponents(cacheRoot, [...ANE_ENGLISH_VARIANT_LANGS, "zh", "ru"], noCache, states).components,
    });
    components.push(...replacedEarlierModels(components, every));
  }

  const lines = [
    ...renderHeader(cacheRoot, binPath, options.backend, version),
    ...renderComponentLines(components),
    ...renderFooter({
      components,
      warmups: [...gigaamWarmups(coreml, options), ...tts.warmups],
      ttsLangs,
      wantsAnyKokoro: tts.wantsAnyKokoro,
      options,
    }),
  ];

  return `${lines.join("\n")}\n`;
}
