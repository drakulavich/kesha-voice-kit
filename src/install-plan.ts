import { existsSync, statSync } from "node:fs";
import { humanBytes } from "./format";
import { dirname, join } from "node:path";
import { engineModelStates, getEngineBinPath, getEngineCapabilities, type EngineCapabilities, type ModelStates } from "./engine";
import { checkEngineWritable, SIDECARS } from "./engine-install";
import { engineTarget, isDarwinArm64 } from "./engine-targets";
import { predatesV211, predatesV214, predatesV215, readInstalledEngineVersion } from "./engine-version-marker";
import { keshaCacheDir } from "./paths";
import { engineVersion, injectedEnginePins, packageVersion } from "./package-info";
import { KOKORO_ANE_NOTE, kokoroAneComponents, voicePackLanguage } from "./kokoro-ane";
import { kokoroAneDir, kokoroAneZhDir, kokoroG2pDir } from "./fluid-roots";
import modelPlan from "../model-plan.json" with { type: "json" };
import { FLUID_ASR_CACHE_NOTE, fluidAsrCachePath, fluidAsrCacheReady, fluidAsrRequiredFor, isCoremlBackend } from "./fluid-asr-cache";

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
  refresh: boolean;
  note?: string;
  /** Fetched by a backend into its own cache — excluded from the Kesha-managed totals. */
  external?: boolean;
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

const OLDER_ENGINE_VOSK_FILES: PlanFile[] = [
  { relPath: "models/vosk-ru/model.onnx", sizeBytes: 179314533 },
  { relPath: "models/vosk-ru/dictionary", sizeBytes: 101431118 },
  { relPath: "models/vosk-ru/config.json", sizeBytes: 1518 },
  { relPath: "models/vosk-ru/bert/model.onnx", sizeBytes: 654361598 },
  { relPath: "models/vosk-ru/bert/vocab.txt", sizeBytes: 1780720 },
];

function russianVoiceFor(version: string): { name: string; files: PlanFile[]; installed: Verdict; note: string } {
  return predatesV211(version)
    ? { name: "TTS Vosk RU", files: OLDER_ENGINE_VOSK_FILES, installed: whole("voskRu"), note: "Russian ru-vosk-* voices" }
    : { name: "TTS GigaEdge RU", files: GIGAEDGE_RU_FILES, installed: whole("gigaedgeRu"), note: "Russian ru-giga-* voices" };
}

const withoutEncoder = ASR_FILES.filter((file) => !file.relPath.includes("/encoder-model."));

/** Engines before v2.11 load the fp32 encoder: a graph and its 2.4 GB of weights. */
export const OLDER_ENGINE_ASR_FILES: PlanFile[] = [
  { relPath: "models/parakeet-tdt-v3/encoder-model.onnx", sizeBytes: 41770866 },
  { relPath: "models/parakeet-tdt-v3/encoder-model.onnx.data", sizeBytes: 2435420160 },
  ...withoutEncoder,
];

const oneFileEncoder = (sizeBytes: number): PlanFile[] => [{ relPath: "models/parakeet-tdt-v3/encoder-model.onnx", sizeBytes }, ...withoutEncoder];

function onnxAsrFilesFor(version: string): PlanFile[] {
  if (predatesV211(version)) return OLDER_ENGINE_ASR_FILES;
  if (predatesV214(version)) return oneFileEncoder(655248516);
  return predatesV215(version) ? oneFileEncoder(655163241) : ASR_FILES;
}

/** Engines before v2.15 do not fetch the language ID model's config.json (#1978). */
function langIdFilesFor(version: string): PlanFile[] {
  return predatesV215(version) ? LANG_ID_FILES.filter((file) => !file.relPath.endsWith("/config.json")) : LANG_ID_FILES;
}

export function filesCached(cacheRoot: string, files: PlanFile[]): boolean {
  return files.every((file) => {
    const path = join(cacheRoot, file.relPath);
    return existsSync(path) && statSync(path).size === file.sizeBytes;
  });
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
  refresh: boolean;
  note?: string;
}): PlanComponent {
  return {
    name: input.name,
    source: input.source,
    sizeBytes: sumFiles(input.files),
    cached: (input.states ? input.installed(input.states) : undefined) ?? filesCached(input.root, input.files),
    refresh: input.refresh,
    note: input.note,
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

function fluidAsrComponent(states: ModelStates | null, version: string): PlanComponent {
  const required = fluidAsrRequiredFor(version);
  return {
    name: "ASR Parakeet TDT v3 (CoreML)",
    source: "FluidAudio cache",
    sizeBytes: FLUID_ASR_BUNDLE_BYTES,
    cached: typeof states?.asr === "boolean" ? states.asr : fluidAsrCacheReady(fluidAsrCachePath(undefined, undefined, required), required),
    // `--no-cache` is a Kesha-cache flag; FluidAudio's bundle is not re-fetched by it.
    refresh: false,
    external: true,
    note: FLUID_ASR_CACHE_NOTE,
  };
}

function engineIsCached(binPath: string, version: string): boolean {
  return existsSync(binPath) && readInstalledEngineVersion(binPath) === version;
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
  version: string,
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
        ...russianVoiceFor(version),
        source: "model cache",
        states,
        refresh: noCache,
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
    input.coreml
      ? fluidAsrComponent(states, input.version)
      : modelBundle("ASR Parakeet TDT Ultra", onnxAsrFilesFor(input.version), "required for speech-to-text", "asr"),
    modelBundle(
      "Audio language ID ECAPA",
      langIdFilesFor(input.version),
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
  const coldBytes = managed.reduce((sum, c) => sum + bytes(c), 0);
  const expectedNetworkBytes = managed.reduce((sum, c) => (c.cached && !c.refresh ? sum : sum + bytes(c)), 0);
  const lines = [
    "",
    "Totals:",
    `  Cold-cache Kesha-managed download: ${humanBytes(coldBytes)}`,
    `  Expected Kesha-managed network for this run: ${humanBytes(expectedNetworkBytes)}`,
  ];
  const unknown = managed.filter((c) => c.sizeBytes === null).map((c) => c.name);
  if (unknown.length > 0) lines.push(`  Not counted (size unknown): ${unknown.join(", ")}`);
  const externalPending = external.reduce((sum, c) => (c.cached ? sum : sum + bytes(c)), 0);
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

  const probed = await getEngineCapabilities().catch(() => null);
  const engineCached = engineIsCached(binPath, version);
  const engineKept = engineCached && !(noCache && checkEngineWritable(engineDir));
  const coreml = planBackendIsCoreml(options, engineKept ? probed : null);
  // An Engine this install replaces answers for its own pins, not for those of the one that follows (#1728).
  const engineStates = probed && engineKept ? await engineModelStates(probed.features) : null;
  // The Engine's `asr` and `gigaam` are its own backend's files; a plan for the other backend cannot reuse them.
  const states =
    engineStates && isCoremlBackend(probed?.backend) !== coreml
      ? Object.fromEntries(Object.entries(engineStates).filter(([key]) => key !== "asr" && key !== "gigaam"))
      : engineStates;
  const tts = buildTtsComponents(cacheRoot, ttsLangs, noCache, states, version);
  const components = assembleComponents({
    cacheRoot,
    engineCached,
    engineDir,
    noCache,
    options,
    coreml,
    version,
    ttsComponents: tts.components,
    states,
  });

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
