use anyhow::Result;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use super::manifest::*;
use crate::coded_bail;
use crate::errors::ErrorCode;
#[cfg(feature = "coreml")]
use crate::protocol::events;

/// Where one FluidAudio subsystem's files live, and the root that puts them there.
pub struct FluidAudioLocation {
    /// The directory the subsystem reads and writes.
    pub dir: PathBuf,
    /// Base to hand `FluidAudio::with_models_dir`. `None` keeps FluidAudio's own defaults.
    pub root: Option<PathBuf>,
}

/// FluidAudio's models root inside Kesha's cache (#688). `with_models_dir` treats this as a
/// base that each subsystem appends its own repo folder to, so Parakeet ASR and the Kokoro ANE
/// chain become siblings here instead of separate home-directory roots FluidAudio picks for itself.
/// Mirrored by `src/fluid-asr-cache.ts`; `fluid-asr-cache.test.ts` reads this value to pin them.
pub const FLUIDAUDIO_ROOT_DIR: &str = "fluidaudio";

/// FluidAudio's repo folder for the Parakeet bundle, mirrored TS-side the same way (#684).
pub const FLUID_ASR_REPO_DIR: &str = "parakeet-tdt-0.6b-v3";

pub fn fluidaudio_models_root() -> Result<PathBuf> {
    Ok(cache_dir()?.join(FLUIDAUDIO_ROOT_DIR))
}

/// Resolve one subsystem, preferring a legacy location that already holds a usable bundle.
///
/// An install predating #688 holds ~2 GB under FluidAudio's own defaults, and injecting a
/// root would make FluidAudio re-download all of it. So `legacy_ready` pins the subsystem
/// where it already is and injects nothing; only what is absent — a fresh install, or a
/// bundle the user deleted — lands under [`fluidaudio_models_root`]. Nothing is ever moved
/// or removed, so the fallback is pure reading.
///
/// Returning both halves of the decision together is the point: `dir` and `root` must agree,
/// or Kesha stages voice packs into a directory FluidAudio never reads.
pub fn fluidaudio_location(
    legacy: &Path,
    legacy_ready: bool,
    repo_subpath: &str,
) -> Result<FluidAudioLocation> {
    if legacy_ready {
        return Ok(FluidAudioLocation {
            dir: legacy.to_path_buf(),
            root: None,
        });
    }
    let root = fluidaudio_models_root()?;
    Ok(FluidAudioLocation {
        dir: root.join(repo_subpath),
        root: Some(root),
    })
}

/// Open a FluidAudio bridge honouring `at`. Routing every construction site through this
/// keeps the directory Kesha reports and the directory FluidAudio writes to from drifting.
#[cfg(any(feature = "coreml", feature = "system_kokoro"))]
pub fn fluidaudio_bridge(
    at: &FluidAudioLocation,
) -> std::result::Result<fluidaudio_rs::FluidAudio, fluidaudio_rs::FluidAudioError> {
    match &at.root {
        Some(root) => fluidaudio_rs::FluidAudio::with_models_dir(root),
        None => fluidaudio_rs::FluidAudio::new(),
    }
}

/// True when `dir` exists and holds at least one entry. Deliberately weak: the cost of a
/// false positive is keeping a legacy directory in use, the cost of a false negative is
/// re-downloading it (#688).
fn dir_has_entries(dir: &Path) -> bool {
    fs::read_dir(dir).is_ok_and(|mut e| e.next().is_some())
}

/// One stderr line for the moment a legacy bundle stops being read, or `None` when there is
/// nothing to say.
///
/// When a probe rejects a directory that still holds files — a fetch that died half-way, or a
/// pin bump that changed the required model set — the subsystem moves under
/// [`fluidaudio_models_root`] and ~461 MB stays behind with nothing pointing at it (#688).
/// Silent otherwise: a legacy bundle that passes its probe is the one in use, and a machine
/// that never had one is the common case, where a warning would name a path the user has
/// never seen. `latched` holds it to once per process — the location is resolved per bridge
/// construction, not once.
///
/// Only the ASR path can reach the firing case. Kokoro probes with
/// [`dir_has_entries`], where a rejection *means* the directory is missing or empty, so by
/// construction it never abandons anything.
pub fn stale_legacy_notice(
    legacy: &Path,
    legacy_ready: bool,
    latched: &AtomicBool,
) -> Option<String> {
    if legacy_ready || !dir_has_entries(legacy) || latched.swap(true, Ordering::Relaxed) {
        return None;
    }
    let root = fluidaudio_models_root().ok()?;
    Some(format!(
        "warning: legacy FluidAudio bundle at {} is no longer read (incomplete, or superseded by a model-set change); models now load from {}, so the old directory can be deleted",
        legacy.display(),
        root.display()
    ))
}

/// FluidAudio's Kokoro CoreML cache root. Each KokoroAne variant gets its own
/// subdirectory of bundles here (`ANE` for English/Latin, `ANE-zh` for the
/// Mandarin variant, and so on per `ModelNames.Repo.subPath`).
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub fn fluidaudio_kokoro_cache_dir() -> Result<PathBuf> {
    Ok(fluidaudio_kokoro_location()?.dir)
}

/// FluidAudio's Kokoro ANE voice-pack cache directory. FluidAudio 0.15.7 reads voice packs
/// from here local-first, so we pre-stage onnx-community packs into it and the full
/// advertised Kokoro catalog (and the male `am_michael` default) resolve without a 404
/// against the ANE bundle. Follows [`fluidaudio_kokoro_location`], so staging always lands
/// wherever the bridge is actually pointed.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub fn fluidaudio_ane_kokoro_dir() -> Result<PathBuf> {
    Ok(fluidaudio_kokoro_cache_dir()?.join("ANE"))
}

/// FluidAudio's Mandarin (`ANE-zh/`) bundle directory, the Kokoro sibling of
/// [`fluidaudio_ane_kokoro_dir`].
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub fn fluidaudio_ane_zh_kokoro_dir() -> Result<PathBuf> {
    Ok(fluidaudio_kokoro_cache_dir()?.join("ANE-zh"))
}

/// Where the shared BART G2P bundle and the Misaki lexicon must be staged.
///
/// FluidAudio 0.18 builds `G2PModel.shared(directory:)` from the Kokoro store's models
/// root and reads `<root>/kokoro`; with no root it falls back to
/// `~/.cache/fluidaudio/Models/kokoro`. Staging anywhere else leaves English synthesis
/// failing with `networkDisabled(operation: "download(kokoro)")`.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub fn fluidaudio_kokoro_g2p_dir() -> Result<PathBuf> {
    let bundle = fluidaudio_kokoro_location()?.dir;
    Ok(bundle.with_file_name("kokoro"))
}

/// Where FluidAudio's Kokoro CoreML bundles live, and the root that puts them there.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub fn fluidaudio_kokoro_location() -> Result<FluidAudioLocation> {
    let legacy = legacy_fluidaudio_kokoro_cache_dir()?;
    let staged = dir_has_entries(&legacy);
    fluidaudio_location(&legacy, staged, "kokoro-82m-coreml")
}

/// The `.cache/fluidaudio` tree FluidAudio picks on its own. Kept as the read-fallback so an
/// upgrade never re-fetches the ~800 MB of ANE bundles already sitting here (#688).
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
fn legacy_fluidaudio_kokoro_cache_dir() -> Result<PathBuf> {
    Ok(require_home_dir()?
        .join(".cache")
        .join("fluidaudio")
        .join("Models")
        .join("kokoro-82m-coreml"))
}

/// FluidAudio's ASR bundle directory — the one `AsrModels` loads from, wherever that
/// currently is. See [`fluidaudio_asr_location`] for which of the two it can be.
#[cfg(feature = "coreml")]
pub fn fluidaudio_asr_dir() -> Result<PathBuf> {
    Ok(fluidaudio_asr_location()?.dir)
}

/// Where the Parakeet bundle lives, and the root that puts it there.
#[cfg(feature = "coreml")]
pub fn fluidaudio_asr_location() -> Result<FluidAudioLocation> {
    static ANNOUNCED: AtomicBool = AtomicBool::new(false);
    let legacy = legacy_fluidaudio_asr_dir()?;
    let complete = fluidaudio_asr_ready_in(&legacy);
    if let Some(notice) = stale_legacy_notice(&legacy, complete, &ANNOUNCED) {
        events::warn(events::W_GENERIC, notice);
    }
    fluidaudio_location(&legacy, complete, FLUID_ASR_REPO_DIR)
}

/// The Application Support tree FluidAudio picks on its own, kept as the read-fallback.
///
/// `AsrModels` resolves it as `<ApplicationSupport>/FluidAudio/Models/<repo.folderName>`,
/// where `folderName` **strips** the `-coreml` suffix from `parakeet-tdt-0.6b-v3-coreml`.
/// Keying on the `…-v3-coreml` sibling that also exists on disk would report a healthy
/// install as broken (#684).
#[cfg(feature = "coreml")]
pub(super) fn legacy_fluidaudio_asr_dir() -> Result<PathBuf> {
    Ok(require_home_dir()?
        .join("Library")
        .join("Application Support")
        .join("FluidAudio")
        .join("Models")
        .join(FLUID_ASR_REPO_DIR))
}

/// What FluidAudio's own `modelsExist` requires. The bridge loads the int8-v2
/// encoder (`Encoder_v2.mlmodelc`, #1705): accepting another encoder build here would
/// pass preflight and then let FluidAudio fetch Encoder_v2 on first transcribe.
/// If the bridge's precision changes, this must follow it.
#[cfg(feature = "coreml")]
pub(super) const FLUID_ASR_REQUIRED: &[&str] = &[
    "Preprocessor.mlmodelc",
    "Encoder_v2.mlmodelc",
    "Decoder.mlmodelc",
    "JointDecisionv3.mlmodelc",
    "parakeet_vocab.json",
];

/// True iff FluidAudio's bundle is complete enough to transcribe. A bare
/// `is_dir()` is not enough: an interrupted fetch leaves the directory present
/// but partial, preflight would pass, and FluidAudio would then download the
/// remainder mid-transcribe — exactly the silent multi-GB download the
/// no-auto-download rule exists to prevent (#684).
#[cfg(feature = "coreml")]
pub fn fluidaudio_asr_ready() -> bool {
    fluidaudio_asr_dir().is_ok_and(|d| fluidaudio_asr_ready_in(&d))
}

#[cfg(feature = "coreml")]
pub(super) fn fluidaudio_asr_ready_in(dir: &Path) -> bool {
    FLUID_ASR_REQUIRED.iter().all(|f| dir.join(f).exists())
}

pub fn cache_dir() -> Result<PathBuf> {
    cache_dir_from(std::env::var("KESHA_CACHE_DIR").ok(), dirs::home_dir())
}

/// The cache root from its two inputs, split out so the null-home path is
/// unit-testable without an unsettable process environment (#953). A set
/// `KESHA_CACHE_DIR` wins even with no resolvable home; otherwise a missing
/// home is a coded `E_INTERNAL` naming the escape hatch, never a panic past
/// the coded-error contract.
pub(crate) fn cache_dir_from(env_cache: Option<String>, home: Option<PathBuf>) -> Result<PathBuf> {
    if let Some(p) = env_cache {
        return Ok(PathBuf::from(p));
    }
    let Some(home) = home else {
        coded_bail!(
            ErrorCode::Internal,
            "cannot determine home directory; set $HOME, or set KESHA_CACHE_DIR to an explicit cache path"
        );
    };
    Ok(home.join(".cache").join("kesha"))
}

/// The home directory, or a coded `E_INTERNAL` naming the `$HOME` remedy. The
/// FluidAudio caches below hardcode `~/.cache/fluidaudio` / `~/Library/...`, so
/// `KESHA_CACHE_DIR` cannot relocate them — the hint must not offer it (#953).
#[cfg(any(feature = "coreml", feature = "system_kokoro"))]
fn require_home_dir() -> Result<PathBuf> {
    require_home(dirs::home_dir())
}

#[cfg(any(feature = "coreml", feature = "system_kokoro"))]
fn require_home(home: Option<PathBuf>) -> Result<PathBuf> {
    let Some(home) = home else {
        coded_bail!(
            ErrorCode::Internal,
            "cannot determine home directory; set $HOME"
        );
    };
    Ok(home)
}

#[cfg(all(test, any(feature = "coreml", feature = "system_kokoro")))]
mod require_home_tests {
    use super::*;
    use crate::errors::code_of;

    // #953: the FluidAudio caches are not KESHA_CACHE_DIR-relocatable, so a null
    // home is coded E_INTERNAL whose hint names only $HOME.
    #[test]
    fn require_home_null_is_coded_internal_without_cache_dir_hint() {
        let err = require_home(None).unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::Internal);
        let msg = format!("{err:#}");
        assert!(msg.contains("$HOME"), "message must name $HOME: {msg}");
        assert!(
            !msg.contains("KESHA_CACHE_DIR"),
            "these paths are not KESHA_CACHE_DIR-relocatable: {msg}"
        );
    }

    #[test]
    fn require_home_passes_through_a_resolved_home() {
        assert_eq!(
            require_home(Some(PathBuf::from("/home/u"))).unwrap(),
            PathBuf::from("/home/u")
        );
    }
}

/// Kinds of model bundle the engine can install, locate, and check. Adding
/// a new backend means adding a variant plus a `subdir` arm and (if the
/// layout isn't flat enough for `has_all_files`) a custom layout helper.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModelKind {
    /// Parakeet TDT ONNX ASR weights.
    Asr,
    /// SpeechBrain ECAPA-TDNN VoxLingua107 audio lang-id ONNX.
    LangId,
    /// Silero VAD v5 ONNX.
    Vad,
    /// GigaEdge Russian voice, in the layout of the vendor's `tts/model`.
    #[cfg(feature = "tts")]
    GigaEdgeRu,
    /// Cohere Transcribe 2.0 Nano Core ML, run through FluidAudio.
    #[cfg(feature = "coreml")]
    Cohere,
    /// GigaAM Multilingual v2: int8 ONNX, with the Core ML encoder on darwin.
    #[cfg(any(portable, darwin_native))]
    GigaAm,
}

impl ModelKind {
    /// Cache-relative subdirectory.
    pub fn subdir(self) -> &'static str {
        match self {
            ModelKind::Asr => "models/parakeet-tdt-v3",
            ModelKind::LangId => "models/lang-id-ecapa",
            ModelKind::Vad => "models/silero-vad",
            #[cfg(feature = "tts")]
            ModelKind::GigaEdgeRu => "models/gigaedge-ru",
            #[cfg(feature = "coreml")]
            ModelKind::Cohere => "models/cohere-transcribe-2.0-nano",
            #[cfg(any(portable, darwin_native))]
            ModelKind::GigaAm => "models/gigaam-multilingual-v2",
        }
    }
}

/// Absolute path to a kind's directory under the active cache (honours
/// `KESHA_CACHE_DIR`).
pub fn model_dir(kind: ModelKind) -> Result<PathBuf> {
    Ok(model_dir_at(kind, &cache_dir()?))
}

/// Same as [`model_dir`] but with a caller-supplied cache root — for the
/// list-voices / resolver paths that already have the root and want to
/// avoid re-reading the env var.
pub fn model_dir_at(kind: ModelKind, cache_root: &Path) -> PathBuf {
    join_rel(cache_root, kind.subdir())
}

/// Joins a `/`-separated cache-relative path component by component, so Windows
/// paths in messages use one separator (#1518).
pub fn join_rel(base: &Path, rel: &str) -> PathBuf {
    let mut path = base.to_path_buf();
    path.extend(rel.split('/'));
    path
}

/// True iff `kind`'s required files are present under the active cache.
pub fn is_cached(kind: ModelKind) -> bool {
    model_dir(kind).is_ok_and(|d| is_cached_in(kind, &d))
}

/// True iff `kind` is usable. `dir` is the Kesha cache location; the coreml `Asr`
/// arm ignores it, since FluidAudio owns that bundle outside the cache entirely.
pub fn is_cached_in(kind: ModelKind, dir: &Path) -> bool {
    match kind {
        #[cfg(not(feature = "coreml"))]
        ModelKind::Asr => has_all_files(dir, ASR_FILES),
        // `dir` is the ONNX layout, which this backend never reads; FluidAudio owns
        // where its weights live, so that is the only thing worth checking here.
        #[cfg(feature = "coreml")]
        ModelKind::Asr => fluidaudio_asr_ready(),
        ModelKind::LangId => has_all_files(dir, LANG_ID_FILES),
        ModelKind::Vad => has_all_files(dir, VAD_FILES),
        #[cfg(feature = "tts")]
        ModelKind::GigaEdgeRu => crate::tts::gigaedge::FILES
            .iter()
            .all(|file| join_rel(dir, file).exists()),
        #[cfg(feature = "coreml")]
        ModelKind::Cohere => has_manifest_layout(dir, ModelKind::Cohere.subdir(), COHERE_FILES),
        #[cfg(portable)]
        ModelKind::GigaAm => has_all_files(dir, GIGAAM_FILES),
        #[cfg(darwin_native)]
        ModelKind::GigaAm => has_manifest_layout(dir, ModelKind::GigaAm.subdir(), GIGAAM_FILES),
    }
}

/// The Cohere model directory FluidAudio loads from, or `E_MODEL_MISSING` until
/// `kesha install --cohere` has put every pinned file there.
#[cfg(feature = "coreml")]
pub fn cohere_model_dir() -> Result<PathBuf> {
    cohere_model_dir_in(cache_dir())
}

/// Whether `--asr cohere` can run here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CohereState {
    Installed,
    Missing,
    Unsupported,
}

impl CohereState {
    pub fn as_str(self) -> &'static str {
        match self {
            CohereState::Installed => "installed",
            CohereState::Missing => "missing",
            CohereState::Unsupported => "unsupported",
        }
    }
}

#[cfg(feature = "coreml")]
pub fn cohere_state() -> CohereState {
    match cache_dir() {
        Ok(cache) if is_cached_in(ModelKind::Cohere, &model_dir_at(ModelKind::Cohere, &cache)) => {
            CohereState::Installed
        }
        _ => CohereState::Missing,
    }
}

#[cfg(not(feature = "coreml"))]
pub fn cohere_state() -> CohereState {
    CohereState::Unsupported
}

/// Whether `--asr auto` may pick GigaAM: its build's files and the VAD model it needs above 30 s.
#[cfg(any(portable, darwin_native))]
pub fn gigaam_installed() -> bool {
    is_cached(ModelKind::Vad) && is_cached(ModelKind::GigaAm)
}

#[cfg(not(any(portable, darwin_native)))]
pub fn gigaam_installed() -> bool {
    false
}

/// Takes the cache-root resolution so a null home stays `E_INTERNAL`, as `lang_id_model_dir` does (#969).
#[cfg(feature = "coreml")]
fn cohere_model_dir_in(cache: Result<PathBuf>) -> Result<PathBuf> {
    let dir = model_dir_at(ModelKind::Cohere, &cache?);
    if !is_cached_in(ModelKind::Cohere, &dir) {
        coded_bail!(
            ErrorCode::ModelMissing,
            "Cohere Transcribe model not installed. Run: kesha install --cohere"
        );
    }
    Ok(dir)
}

/// Every manifest file at its path under `dir`; `has_all_files` would only see basenames,
/// and the two `.mlmodelc` trees share theirs.
#[cfg(feature = "coreml")]
fn has_manifest_layout(dir: &Path, subdir: &str, files: &[ModelFile]) -> bool {
    files.iter().all(|f| {
        f.rel_path
            .strip_prefix(subdir)
            .and_then(|rel| rel.strip_prefix('/'))
            .is_some_and(|rel| join_rel(dir, rel).exists())
    })
}

/// Caller passes the per-model dir (typically [`model_dir`] /
/// [`model_dir_at`]); we pull the basename out of each manifest entry's
/// cache-relative `rel_path` and check it's present. Keeps the per-kind
/// layout check simple while letting the manifest own the full URL + hash
/// for the download path.
fn has_all_files(dir: &Path, files: &[ModelFile]) -> bool {
    files.iter().all(|f| {
        Path::new(f.rel_path)
            .file_name()
            .map(|n| dir.join(n).exists())
            .unwrap_or(false)
    })
}

/// Where each part `component_states` checks is read from: the Kesha cache, and the
/// FluidAudio directories the bridge loads from, which can sit outside it (#688).
pub struct ModelRoots {
    pub cache: PathBuf,
    #[cfg(feature = "coreml")]
    pub fluid_asr: PathBuf,
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    pub ane: PathBuf,
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    pub ane_zh: PathBuf,
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    pub kokoro_g2p: PathBuf,
}

impl ModelRoots {
    pub fn resolve() -> Result<Self> {
        Ok(Self {
            cache: cache_dir()?,
            #[cfg(feature = "coreml")]
            fluid_asr: fluidaudio_asr_dir()?,
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            ane: fluidaudio_ane_kokoro_dir()?,
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            ane_zh: fluidaudio_ane_zh_kokoro_dir()?,
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            kokoro_g2p: fluidaudio_kokoro_g2p_dir()?,
        })
    }

    /// The directories in FluidAudio's trees, keyed like the components read from them.
    pub fn fluid_dirs(&self) -> serde_json::Map<String, serde_json::Value> {
        let dirs: &[(&str, &Path)] = &[
            #[cfg(feature = "coreml")]
            ("asr", &self.fluid_asr),
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            ("aneEn", &self.ane),
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            ("aneZh", &self.ane_zh),
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            ("kokoroG2p", &self.kokoro_g2p),
        ];
        dirs.iter()
            .map(|(key, dir)| (key.to_string(), dir.display().to_string().into()))
            .collect()
    }
}

/// Install state of every `model-plan.json` component this build uses, keyed the same way,
/// each by the check the Engine runs before loading it. Voice packs report per language.
pub fn component_states(at: &ModelRoots) -> serde_json::Map<String, serde_json::Value> {
    use serde_json::Value;
    let cache = &at.cache;
    let kind = |k: ModelKind| Value::Bool(is_cached_in(k, &model_dir_at(k, cache)));
    let mut out = serde_json::Map::new();
    #[cfg(not(feature = "coreml"))]
    out.insert("asr".into(), kind(ModelKind::Asr));
    #[cfg(feature = "coreml")]
    out.insert(
        "asr".into(),
        Value::Bool(fluidaudio_asr_ready_in(&at.fluid_asr)),
    );
    out.insert("langId".into(), kind(ModelKind::LangId));
    out.insert("vad".into(), kind(ModelKind::Vad));
    #[cfg(feature = "tts")]
    out.insert("gigaedgeRu".into(), kind(ModelKind::GigaEdgeRu));
    #[cfg(feature = "coreml")]
    out.insert("cohere".into(), kind(ModelKind::Cohere));
    #[cfg(any(portable, darwin_native))]
    out.insert("gigaam".into(), kind(ModelKind::GigaAm));
    #[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
    {
        out.insert(
            "g2pCharsiu".into(),
            Value::Bool(all_present(cache, G2P_CHARSIU_FILES)),
        );
        out.insert(
            "kokoroGraph".into(),
            Value::Bool(all_present(cache, &[KOKORO_GRAPH])),
        );
        let voices = std::iter::once(("en", KOKORO_EN_VOICE))
            .chain(["es", "fr", "it", "pt"].map(|l| {
                (
                    l,
                    multilang_voice(l).expect("a Kokoro language has a voice"),
                )
            }))
            .map(|(l, f)| (l.to_string(), Value::Bool(all_present(cache, &[f]))))
            .collect();
        out.insert("kokoroVoices".into(), Value::Object(voices));
    }
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    {
        out.insert(
            "aneEn".into(),
            Value::Bool(all_present(&at.ane, ANE_EN_FILES)),
        );
        out.insert(
            "kokoroG2p".into(),
            Value::Bool(all_present(&at.kokoro_g2p, KOKORO_G2P_FILES)),
        );
        let mut voices = serde_json::Map::new();
        for f in ANE_KOKORO_VOICES {
            let lang = ane_voice_lang(f.rel_path).expect("every ANE voice pack has a language");
            let staged = at.ane.join(f.rel_path).exists();
            let others = voices.get(lang).and_then(Value::as_bool).unwrap_or(true);
            voices.insert(lang.into(), Value::Bool(others && staged));
        }
        out.insert("aneVoices".into(), Value::Object(voices));
        out.insert(
            "aneZh".into(),
            Value::Bool(all_present(&at.ane_zh, ANE_ZH_FILES)),
        );
        // The HMM tables are optional to synthesis (#1453), so `missing_kokoro_assets` skips them too.
        out.insert(
            "aneZhG2p".into(),
            Value::Bool(all_present(&at.ane_zh, ANE_ZH_G2P_ASSETS)),
        );
    }
    out
}

/// Every file at its `rel_path` under `base`.
#[cfg(feature = "tts")]
fn all_present(base: &Path, files: &[ModelFile]) -> bool {
    files.iter().all(|f| join_rel(base, f.rel_path).exists())
}

#[cfg(all(test, windows))]
mod join_rel_tests {
    use super::*;

    #[test]
    fn model_paths_use_only_backslashes_on_windows() {
        let path = model_dir_at(ModelKind::Asr, Path::new(r"C:\cache")).join("nemo128.onnx");
        let shown = path.to_string_lossy();
        assert!(!shown.contains('/'), "{shown}");
        assert_eq!(shown, r"C:\cache\models\parakeet-tdt-v3\nemo128.onnx");
    }
}

#[cfg(all(test, feature = "tts"))]
mod tts_tests {
    use super::*;
    use crate::errors::code_of;

    #[test]
    fn cache_dir_honors_env_var() {
        let _lock = crate::util::test_env::lock();
        let guard = EnvGuard::set(&_lock, "KESHA_CACHE_DIR", "/tmp/kesha-test-xyz");
        assert_eq!(cache_dir().unwrap(), PathBuf::from("/tmp/kesha-test-xyz"));
        drop(guard);
    }

    // #953: a null home must surface as a coded E_INTERNAL naming KESHA_CACHE_DIR,
    // not a panic past the coded-error contract.
    #[test]
    fn cache_dir_from_null_home_is_coded_internal() {
        let err = cache_dir_from(None, None).unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::Internal);
        assert!(
            format!("{err:#}").contains("KESHA_CACHE_DIR"),
            "message must name the escape hatch: {err:#}"
        );
    }

    #[test]
    fn cache_dir_from_env_wins_without_home() {
        let dir = cache_dir_from(Some("/tmp/x".into()), None).unwrap();
        assert_eq!(dir, PathBuf::from("/tmp/x"));
    }

    #[test]
    fn cache_dir_from_derives_under_home() {
        let dir = cache_dir_from(None, Some(PathBuf::from("/home/u"))).unwrap();
        assert_eq!(dir, PathBuf::from("/home/u/.cache/kesha"));
    }

    use crate::util::test_env::EnvGuard;
}

#[cfg(all(test, portable))]
mod gigaam_tests {
    use super::*;
    use crate::util::test_env::{self, EnvGuard};

    const FILES: [&str; 6] = [
        "models/gigaam-multilingual-v2/gigaam_v4.onnx",
        "models/gigaam-multilingual-v2/multilingual_v2_rnnt_encoder.int8.onnx",
        "models/gigaam-multilingual-v2/multilingual_v2_rnnt_e2e_decoder.int8.onnx",
        "models/gigaam-multilingual-v2/multilingual_v2_rnnt_e2e_joint.int8.onnx",
        "models/gigaam-multilingual-v2/multilingual_v2_rnnt_e2e_vocab.txt",
        "models/silero-vad/silero_vad.onnx",
    ];

    #[test]
    fn gigaam_is_installed_only_with_its_five_files_and_the_vad_model() {
        let cache = tempfile::tempdir().unwrap();
        let lock = test_env::lock();
        let _env = EnvGuard::set(&lock, "KESHA_CACHE_DIR", cache.path().to_str().unwrap());
        for file in FILES {
            let path = join_rel(cache.path(), file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"x").unwrap();
        }
        assert!(gigaam_installed());
        for file in FILES {
            let path = join_rel(cache.path(), file);
            fs::remove_file(&path).unwrap();
            assert!(!gigaam_installed(), "without {file}");
            fs::write(path, b"x").unwrap();
        }
    }
}

#[cfg(all(test, darwin_native))]
mod gigaam_mac_tests {
    use super::*;
    use crate::util::test_env::{self, EnvGuard};

    #[test]
    fn gigaam_on_a_mac_is_installed_only_with_its_25_files_and_the_vad_model() {
        let files: Vec<&str> = [VAD_FILES, GIGAAM_FILES]
            .concat()
            .iter()
            .map(|f| f.rel_path)
            .collect();
        assert_eq!(files.len(), 26);
        assert!(
            files.contains(&"models/gigaam-multilingual-v2/stage-04.mlmodelc/weights/weight.bin")
        );
        let cache = tempfile::tempdir().unwrap();
        let lock = test_env::lock();
        let _env = EnvGuard::set(&lock, "KESHA_CACHE_DIR", cache.path().to_str().unwrap());
        for file in &files {
            let path = join_rel(cache.path(), file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"x").unwrap();
        }
        assert!(gigaam_installed());
        for file in &files {
            let path = join_rel(cache.path(), file);
            fs::remove_file(&path).unwrap();
            assert!(!gigaam_installed(), "without {file}");
            fs::write(path, b"x").unwrap();
        }
    }
}

#[cfg(all(test, feature = "coreml"))]
mod cohere_tests {
    use super::*;
    use crate::errors::code_of;

    fn stage(dir: &Path, skip: Option<&str>) {
        for f in COHERE_FILES.iter().filter(|f| Some(f.rel_path) != skip) {
            let rel = f
                .rel_path
                .strip_prefix("models/cohere-transcribe-2.0-nano/")
                .unwrap();
            let path = join_rel(dir, rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"x").unwrap();
        }
    }

    #[test]
    fn cohere_model_dir_is_the_staged_directory() {
        let tmp = tempfile::tempdir().unwrap();
        stage(&tmp.path().join("models/cohere-transcribe-2.0-nano"), None);
        assert_eq!(
            cohere_model_dir_in(Ok(tmp.path().to_path_buf())).unwrap(),
            tmp.path().join("models").join("cohere-transcribe-2.0-nano")
        );
    }

    #[test]
    fn cohere_model_dir_needs_every_pinned_file() {
        for missing in COHERE_FILES {
            let tmp = tempfile::tempdir().unwrap();
            stage(
                &tmp.path().join("models/cohere-transcribe-2.0-nano"),
                Some(missing.rel_path),
            );
            let err = cohere_model_dir_in(Ok(tmp.path().to_path_buf())).expect_err(&format!(
                "{} missing must not read as installed",
                missing.rel_path
            ));
            assert_eq!(code_of(&err), ErrorCode::ModelMissing, "{err:#}");
            assert!(
                format!("{err:#}").contains("kesha install --cohere"),
                "hint must name the install flag: {err:#}"
            );
        }
    }

    #[test]
    fn cohere_model_dir_with_unresolvable_home_is_internal() {
        let err = cohere_model_dir_in(cache_dir_from(None, None)).unwrap_err();
        assert_eq!(code_of(&err), ErrorCode::Internal, "{err:#}");
    }
}

#[cfg(test)]
mod models_json_tests {
    use super::*;
    use serde_json::Value;
    use std::collections::BTreeSet;

    fn plan() -> Value {
        serde_json::from_str(include_str!("../../../model-plan.json")).unwrap()
    }

    fn roots(base: &Path) -> ModelRoots {
        ModelRoots {
            cache: base.join("cache"),
            #[cfg(feature = "coreml")]
            fluid_asr: base.join("fluid-asr"),
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            ane: base.join("ane"),
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            ane_zh: base.join("ane-zh"),
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            kokoro_g2p: base.join("g2p"),
        }
    }

    fn stage(base: &Path, files: &[ModelFile]) {
        for f in files {
            let path = join_rel(base, f.rel_path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"x").unwrap();
        }
    }

    /// Every leaf of the report, named `key` or `key.lang`.
    fn leaves(states: &serde_json::Map<String, Value>) -> Vec<(String, Value)> {
        states
            .iter()
            .flat_map(|(key, v)| match v {
                Value::Object(langs) => langs
                    .iter()
                    .map(|(l, s)| (format!("{key}.{l}"), s.clone()))
                    .collect::<Vec<_>>(),
                _ => vec![(key.clone(), v.clone())],
            })
            .collect()
    }

    /// The plan keys whose manifests this build compiles; the rest belong to the other profile.
    fn build_keys() -> BTreeSet<String> {
        let ane = cfg!(all(system_kokoro, target_arch = "aarch64"));
        let tts = cfg!(feature = "tts");
        let skip = |key: &str| match key {
            "gigaedgeRu" => !tts,
            "g2pCharsiu" | "kokoroGraph" | "kokoroVoices" => !tts || ane,
            "aneEn" | "kokoroG2p" | "aneVoices" | "aneZh" | "aneZhG2p" => !ane,
            "cohere" => !cfg!(feature = "coreml"),
            "gigaam" => !cfg!(any(portable, darwin_native)),
            "gigaamCoreml" => true,
            _ => false,
        };
        plan()
            .as_object()
            .unwrap()
            .keys()
            .filter(|k| !skip(k))
            .cloned()
            .collect()
    }

    #[test]
    fn models_json_keys_are_the_builds_model_plan_keys() {
        let tmp = tempfile::tempdir().unwrap();
        let states = component_states(&roots(tmp.path()));
        let keys: BTreeSet<String> = states.keys().cloned().collect();
        assert_eq!(keys, build_keys());

        let plan = plan();
        if let Some(Value::Object(langs)) = states.get("kokoroVoices") {
            let reported: BTreeSet<&String> = langs.keys().collect();
            let planned: BTreeSet<&String> =
                plan["kokoroVoices"].as_object().unwrap().keys().collect();
            assert_eq!(reported, planned, "kokoroVoices languages");
        }
        #[cfg(all(system_kokoro, target_arch = "aarch64"))]
        {
            let reported: BTreeSet<&str> = states["aneVoices"]
                .as_object()
                .unwrap()
                .keys()
                .map(String::as_str)
                .collect();
            let planned: BTreeSet<&str> = plan["aneVoices"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| ane_voice_lang(f["relPath"].as_str().unwrap()).unwrap())
                .collect();
            assert_eq!(reported, planned, "aneVoices languages");
        }
    }

    #[test]
    fn models_json_reports_every_part_of_an_empty_cache_not_installed() {
        let tmp = tempfile::tempdir().unwrap();
        let states = component_states(&roots(tmp.path()));
        let installed: Vec<String> = leaves(&states)
            .into_iter()
            .filter(|(_, v)| v != &Value::Bool(false))
            .map(|(k, _)| k)
            .collect();
        assert!(
            installed.is_empty(),
            "not false on an empty cache: {installed:?}"
        );
    }

    #[test]
    fn models_json_reports_every_part_of_a_staged_cache_installed() {
        let tmp = tempfile::tempdir().unwrap();
        let at = roots(tmp.path());
        stage(&at.cache, LANG_ID_FILES);
        stage(&at.cache, VAD_FILES);
        #[cfg(not(feature = "coreml"))]
        stage(&at.cache, ASR_FILES);
        #[cfg(feature = "coreml")]
        for name in FLUID_ASR_REQUIRED {
            fs::create_dir_all(at.fluid_asr.join(name)).unwrap();
        }
        #[cfg(feature = "tts")]
        stage(&at.cache, GIGAEDGE_RU_FILES);
        #[cfg(feature = "coreml")]
        stage(&at.cache, COHERE_FILES);
        #[cfg(any(portable, darwin_native))]
        stage(&at.cache, GIGAAM_FILES);
        #[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
        {
            stage(&at.cache, G2P_CHARSIU_FILES);
            stage(&at.cache, &[KOKORO_GRAPH, KOKORO_EN_VOICE]);
            for lang in ["es", "fr", "it", "pt"] {
                stage(&at.cache, &[multilang_voice(lang).unwrap()]);
            }
        }
        #[cfg(all(system_kokoro, target_arch = "aarch64"))]
        {
            stage(&at.ane, ANE_EN_FILES);
            stage(&at.ane, ANE_KOKORO_VOICES);
            stage(&at.kokoro_g2p, KOKORO_G2P_FILES);
            stage(&at.ane_zh, ANE_ZH_FILES);
            stage(&at.ane_zh, ANE_ZH_G2P_ASSETS);
        }

        let missing: Vec<String> = leaves(&component_states(&at))
            .into_iter()
            .filter(|(_, v)| v != &Value::Bool(true))
            .map(|(k, _)| k)
            .collect();
        assert!(
            missing.is_empty(),
            "not true on a staged cache: {missing:?}"
        );
    }

    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    #[test]
    fn models_json_reports_each_ane_voice_language_on_its_own() {
        let tmp = tempfile::tempdir().unwrap();
        let at = roots(tmp.path());
        let english: Vec<ModelFile> = ANE_KOKORO_VOICES
            .iter()
            .filter(|f| ane_voice_lang(f.rel_path) == Some("en"))
            .cloned()
            .collect();
        stage(&at.ane, &english);
        let voices = &component_states(&at)["aneVoices"];
        assert_eq!(voices["en"], Value::Bool(true));
        assert_eq!(voices["es"], Value::Bool(false));
    }

    #[cfg(all(feature = "coreml", system_kokoro, target_arch = "aarch64"))]
    fn fluid_dirs_with_home(home: &str) -> Value {
        use crate::util::test_env::{lock, EnvGuard};
        let lock = lock();
        let _home = EnvGuard::set(&lock, "HOME", home);
        let _cache = EnvGuard::set(&lock, "KESHA_CACHE_DIR", &format!("{home}/cache"));
        Value::Object(ModelRoots::resolve().unwrap().fluid_dirs())
    }

    #[cfg(all(feature = "coreml", system_kokoro, target_arch = "aarch64"))]
    #[test]
    fn models_json_names_a_legacy_asr_bundle_and_the_cache_for_kokoro() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().to_str().unwrap();
        let legacy =
            format!("{home}/Library/Application Support/FluidAudio/Models/parakeet-tdt-0.6b-v3");
        for name in FLUID_ASR_REQUIRED {
            fs::create_dir_all(Path::new(&legacy).join(name)).unwrap();
        }
        assert_eq!(
            fluid_dirs_with_home(home),
            serde_json::json!({
                "asr": legacy,
                "aneEn": format!("{home}/cache/fluidaudio/kokoro-82m-coreml/ANE"),
                "aneZh": format!("{home}/cache/fluidaudio/kokoro-82m-coreml/ANE-zh"),
                "kokoroG2p": format!("{home}/cache/fluidaudio/kokoro"),
            })
        );
    }

    #[cfg(all(feature = "coreml", system_kokoro, target_arch = "aarch64"))]
    #[test]
    fn models_json_names_a_legacy_kokoro_tree_and_the_cache_for_asr() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().to_str().unwrap();
        let legacy = format!("{home}/.cache/fluidaudio/Models/kokoro-82m-coreml");
        fs::create_dir_all(format!("{legacy}/ANE")).unwrap();
        assert_eq!(
            fluid_dirs_with_home(home),
            serde_json::json!({
                "asr": format!("{home}/cache/fluidaudio/parakeet-tdt-0.6b-v3"),
                "aneEn": format!("{legacy}/ANE"),
                "aneZh": format!("{legacy}/ANE-zh"),
                "kokoroG2p": format!("{home}/.cache/fluidaudio/Models/kokoro"),
            })
        );
    }
}
