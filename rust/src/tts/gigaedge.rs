//! The GigaEdge voice: Russian text prepared by the vendored C++, then spoken by seven graphs run by `ort`.

use std::collections::HashMap;
use std::path::Path;

use anyhow::Context;
use gigaedge_text::{Input, Logits, Models, Sentence, TextPreparer, Token, WordPiece};
use ndarray::Array3;
use ort::session::{Session, SessionInputValue};
use ort::value::TensorRef;

use acoustic::{Acoustic, Utterance};
use prosody::{QuestionRules, VoiceConfig};

mod acoustic;
mod prosody;

pub const SAMPLE_RATE: usize = 24_000;

/// The row of the voice in the speaker table of the graphs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Voice {
    Female = 0,
    Male = 1,
}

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
        let (shape, data) = outputs["logits"].try_extract_tensor::<f32>()?;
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

pub struct GigaEdge {
    text: TextPreparer,
    wordpiece: WordPiece,
    config: VoiceConfig,
    rules: QuestionRules,
    acoustic: Acoustic,
    /// How much the sound and the timing vary from run to run; at 0 a text always gives the same audio.
    pub noise_scale: f32,
    pub noise_scale_w: f32,
}

/// A sentence with its pauses, and what BERT makes of it.
pub struct Prepared {
    pub sentence: Sentence,
    tokens: Vec<Token>,
    bert: Array3<f32>,
}

impl GigaEdge {
    /// `directory` is `tts/model` of ai-sage/GigaEdge-Models: the graphs in `models`, the text files in `text/ru`.
    pub fn open(directory: &Path) -> anyhow::Result<Self> {
        let models = directory.join("models");
        let read = |name: &str| {
            let path = models.join(name);
            std::fs::read_to_string(&path)
                .with_context(|| format!("cannot read {}", path.display()))
        };
        let config: VoiceConfig = serde_json::from_str(&read("voice.json")?)?;
        Ok(Self {
            text: open_text(&directory.join("text/ru"), &config.supported_characters)?,
            wordpiece: WordPiece::new(&read("bert_vocab.txt")?).map_err(anyhow::Error::msg)?,
            rules: QuestionRules::parse(&read("question_rules.json")?)?,
            acoustic: Acoustic::load(&models, config.cpu_vits_configuration)?,
            noise_scale: config.noise_scale,
            noise_scale_w: config.noise_scale_w,
            config,
        })
    }

    /// The sentences of `text` that have something to say.
    pub fn prepare(&mut self, text: &str) -> anyhow::Result<Vec<Prepared>> {
        let mut prepared = Vec::new();
        for mut sentence in self.text.prepare(text).map_err(anyhow::Error::msg)? {
            if !sentence.marked.contains(prosody::is_letter) {
                continue;
            }
            let tokens = self
                .wordpiece
                .tokenize(&sentence.plain)
                .map_err(anyhow::Error::msg)?;
            let ids = tokens.iter().map(|token| token.id).collect();
            let bert = self.acoustic.bert(ids)?;
            let scores = self.acoustic.pause_scores(&bert)?;
            prosody::add_pauses(
                &mut sentence,
                &tokens,
                scores.view(),
                self.config.pause_threshold,
            );
            prepared.push(Prepared {
                sentence,
                tokens,
                bert,
            });
        }
        Ok(prepared)
    }

    /// Mono samples at [`SAMPLE_RATE`]; `speed` 2 speaks twice as fast.
    pub fn synthesize(&mut self, text: &str, voice: Voice, speed: f32) -> anyhow::Result<Vec<f32>> {
        let mut audio = Vec::new();
        let mut pause_ms = 0;
        for prepared in self.prepare(text)? {
            audio.resize(audio.len() + pause_ms * SAMPLE_RATE / 1000, 0.0);
            audio.extend(self.speak(&prepared, voice, speed)?);
            pause_ms = usize::try_from(prepared.sentence.pause_after_ms)?;
        }
        Ok(audio)
    }

    fn speak(&mut self, prepared: &Prepared, voice: Voice, speed: f32) -> anyhow::Result<Vec<f32>> {
        let Prepared {
            sentence,
            tokens,
            bert,
        } = prepared;
        let utterance = Utterance {
            text_ids: self.config.text_ids(&sentence.marked)?,
            bert,
            speaker: voice as i64,
            speed,
            noise_scale: self.noise_scale,
            noise_scale_w: self.noise_scale_w,
        };
        let audio = self.acoustic.speak(&utterance, |logits| {
            prosody::labels(sentence, tokens, logits, &self.config, &self.rules)
        })?;
        // The graphs speak at a level of 20 dB.
        let gain = 10_f32.powf((self.config.gain_db - 20.0) / 20.0);
        Ok(audio
            .into_iter()
            .map(|sample| (sample * gain).clamp(-1.0, 1.0))
            .collect())
    }
}
