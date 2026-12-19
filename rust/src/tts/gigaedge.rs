//! Russian text preparation of the GigaEdge voice: the vendored C++ with its three models run by `ort`.

use std::collections::HashMap;
use std::path::Path;

use anyhow::Context;
use gigaedge_text::{Input, Logits, Models, TextPreparer};
use ort::session::{Session, SessionInputValue};
use ort::value::TensorRef;

struct OrtModels(HashMap<&'static str, Session>);

impl OrtModels {
    fn load(directory: &Path) -> anyhow::Result<Self> {
        let mut sessions = HashMap::new();
        for file in ["stress.onnx", "homographs.onnx", "homographs2.onnx"] {
            let builder = crate::ort_env::session_builder()
                .and_then(|builder| Ok(builder.with_intra_threads(1)?));
            let session = super::open_session("GigaEdge text", &directory.join(file), builder)?;
            sessions.insert(file, session);
        }
        Ok(Self(sessions))
    }

    fn logits(&mut self, model: &str, inputs: &[Input]) -> anyhow::Result<Logits> {
        let session = self
            .0
            .get_mut(model)
            .ok_or_else(|| anyhow::anyhow!("unknown GigaEdge text model {model}"))?;
        let mut tensors: Vec<(&str, SessionInputValue)> = Vec::new();
        for input in inputs {
            let tensor = TensorRef::from_array_view((input.shape, input.data))?;
            tensors.push((&input.name, tensor.into()));
        }
        let outputs = session.run(tensors)?;
        let output = outputs.get("logits").context("no output logits")?;
        let (shape, data) = output.try_extract_tensor::<f32>()?;
        Ok(Logits {
            shape: shape
                .iter()
                .map(|&dim| usize::try_from(dim))
                .collect::<Result<_, _>>()?,
            data: data.to_vec(),
        })
    }
}

impl Models for OrtModels {
    fn run(&mut self, model: &str, inputs: &[Input]) -> Result<Logits, String> {
        self.logits(model, inputs).map_err(|e| format!("{e:#}"))
    }
}

/// `directory` holds the files of `tts/model/text/ru`, `alphabet` is `supported_characters` of `voice.json`.
pub fn open_text(directory: &Path, alphabet: &str) -> anyhow::Result<TextPreparer> {
    let models = OrtModels::load(directory)?;
    TextPreparer::open(directory, alphabet, Box::new(models)).map_err(anyhow::Error::msg)
}
