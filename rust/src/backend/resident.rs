//! What `transcribe --stdin-loop` keeps between requests: the models, never a request's own state.

use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;

use anyhow::Result;

use super::{SharedTranscribe, TranscribeBackend};
use crate::transcribe::AsrChoice;

#[derive(Default)]
struct Models {
    parakeet: Option<Rc<RefCell<Box<dyn TranscribeBackend>>>>,
    #[cfg(any(portable, darwin_native))]
    gigaam: Option<Rc<RefCell<super::gigaam::GigaAmModels>>>,
    #[cfg(feature = "coreml")]
    cohere: Option<Rc<RefCell<super::cohere::CohereModel>>>,
    lang_id: Option<Rc<crate::lang_id::LangIdModel>>,
}

thread_local! {
    static MODELS: RefCell<Option<Models>> = const { RefCell::new(None) };
}

/// From here on this thread keeps every model it opens.
pub fn enable() {
    MODELS.with(|m| *m.borrow_mut() = Some(Models::default()));
}

/// Whether `asr`'s model is already open, so a request on it loads nothing.
pub fn holds(asr: &AsrChoice) -> bool {
    MODELS.with(|m| {
        let m = m.borrow();
        let Some(m) = m.as_ref() else { return false };
        match asr {
            AsrChoice::Parakeet => m.parakeet.is_some(),
            #[cfg(any(portable, darwin_native))]
            AsrChoice::GigaAm { .. } => m.gigaam.is_some(),
            #[cfg(feature = "coreml")]
            AsrChoice::Cohere { .. } => m.cohere.is_some(),
            #[cfg(not(any(portable, darwin_native)))]
            AsrChoice::GigaAm { .. } => false,
            #[cfg(not(feature = "coreml"))]
            AsrChoice::Cohere { .. } => false,
        }
    })
}

/// The models kept so far, as `kesha ps` names them.
pub fn loaded() -> Vec<&'static str> {
    MODELS.with(|m| {
        let m = m.borrow();
        let Some(m) = m.as_ref() else { return vec![] };
        [
            ("parakeet", m.parakeet.is_some()),
            #[cfg(any(portable, darwin_native))]
            ("gigaam", m.gigaam.is_some()),
            #[cfg(feature = "coreml")]
            ("cohere", m.cohere.is_some()),
            ("lang-id", m.lang_id.is_some()),
        ]
        .into_iter()
        .filter_map(|(name, open)| open.then_some(name))
        .collect()
    })
}

fn enabled() -> bool {
    MODELS.with(|m| m.borrow().is_some())
}

/// The backend for one request: on kept models when the loop runs, else on models of its own.
pub fn backend_for(model_dir: &Path, asr: &AsrChoice) -> Result<Box<dyn TranscribeBackend>> {
    if !enabled() {
        return super::create_backend_for(model_dir, asr);
    }
    match asr {
        AsrChoice::Parakeet => {
            let shared = kept(
                |m| &mut m.parakeet,
                || Ok(RefCell::new(super::create_backend(model_dir)?)),
            )?;
            Ok(Box::new(Shared(shared)))
        }
        #[cfg(any(portable, darwin_native))]
        AsrChoice::GigaAm { hint } => {
            let models = kept(
                |m| &mut m.gigaam,
                || {
                    let dir = crate::models::model_dir(crate::models::ModelKind::GigaAm)?;
                    Ok(RefCell::new(super::gigaam::GigaAmModels::open(&dir)?))
                },
            )?;
            Ok(Box::new(super::gigaam::GigaAmBackend::on(models, hint)?))
        }
        #[cfg(feature = "coreml")]
        AsrChoice::Cohere { language } => {
            let model = kept(
                |m| &mut m.cohere,
                || Ok(RefCell::new(super::cohere::CohereModel::open()?)),
            )?;
            Ok(Box::new(super::cohere::CohereBackend::on(
                model,
                language.clone(),
            )))
        }
        #[cfg(not(any(portable, darwin_native)))]
        AsrChoice::GigaAm { .. } => super::create_backend_for(model_dir, asr),
        #[cfg(not(feature = "coreml"))]
        AsrChoice::Cohere { .. } => super::create_backend_for(model_dir, asr),
    }
}

/// The lang-id model, kept when the loop runs.
pub fn lang_id(
    open: impl FnOnce() -> Result<crate::lang_id::LangIdModel>,
) -> Result<Rc<crate::lang_id::LangIdModel>> {
    if !enabled() {
        return Ok(Rc::new(open()?));
    }
    kept(|m| &mut m.lang_id, open)
}

/// The slot's model, opened into it on first use. A failed open keeps nothing.
fn kept<T>(
    slot: impl Fn(&mut Models) -> &mut Option<Rc<T>>,
    open: impl FnOnce() -> Result<T>,
) -> Result<Rc<T>> {
    let held = MODELS.with(|m| m.borrow_mut().as_mut().and_then(|m| slot(m).clone()));
    if let Some(held) = held {
        return Ok(held);
    }
    let opened = Rc::new(open()?);
    MODELS.with(|m| {
        if let Some(m) = m.borrow_mut().as_mut() {
            *slot(m) = Some(opened.clone());
        }
    });
    Ok(opened)
}

/// Parakeet keeps no state between calls (`fluidaudio.rs`'s second-call test), so requests share it as it is.
pub(super) struct Shared(pub(super) Rc<RefCell<Box<dyn TranscribeBackend>>>);

impl TranscribeBackend for Shared {
    fn transcribe(&mut self, audio_path: &Path) -> Result<String> {
        self.0.borrow_mut().transcribe(audio_path)
    }

    fn transcribe_samples(&mut self, samples: &[f32]) -> Result<String> {
        self.0.borrow_mut().transcribe_samples(samples)
    }

    fn with_shared(&mut self, work: &mut dyn FnMut(&SharedTranscribe)) {
        self.0.borrow_mut().with_shared(work);
    }
}
