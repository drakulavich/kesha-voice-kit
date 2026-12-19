//! The seven graphs in their order, ported from `acoustic_model.cpp` of https://github.com/salute-developers/giga-edge-sdk at 2b6ffad3 (MIT).

use std::path::Path;

use ndarray::{s, Array1, Array2, Array3, ArrayView3, Axis, Ix3, Ix4};
use ort::inputs;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::{DynValue, Tensor, TensorRef};

use super::prosody::Windows;

/// As the vendor configures the voice.
// Throwaway: the measurement picks the number; 0 is every core.
fn threads() -> usize {
    std::env::var("GIGAEDGE_THREADS").map_or(2, |n| n.parse().unwrap())
}

pub struct Acoustic {
    bert: Session,
    pause_predictor: Session,
    text_qf0: Session,
    full_text: Session,
    length_regulator: Session,
    flow: Session,
    decoder: Session,
    windows: Windows,
}

pub struct Utterance<'a> {
    pub text_ids: Vec<i64>,
    pub bert: &'a Array3<f32>,
    pub speaker: i64,
    pub speed: f32,
    pub noise_scale: f32,
    pub noise_scale_w: f32,
}

/// The sentence between the length regulator and the flow.
struct Latent {
    /// `[1, channels, frames]`
    z_p: Array3<f32>,
    /// `[1, 1, frames]`
    mask: Array3<i64>,
}

impl Acoustic {
    pub fn load(models: &Path, windows: Windows) -> anyhow::Result<Self> {
        let open = |file: &str| {
            // The vendor runs every graph at the basic level: its decoder fails to load at a higher one.
            let builder = crate::ort_env::session_builder().and_then(|builder| {
                Ok(builder
                    .with_optimization_level(match std::env::var("GIGAEDGE_LEVEL").as_deref() {
                        Ok("all") => GraphOptimizationLevel::All,
                        _ => GraphOptimizationLevel::Level1,
                    })?
                    .with_intra_threads(threads())?)
            });
            crate::tts::open_session("GigaEdge", &models.join(file), builder)
        };
        Ok(Self {
            bert: open("bert.onnx")?,
            pause_predictor: open("pause_predictor.onnx")?,
            text_qf0: open("text_qf0.onnx")?,
            full_text: open("full_text.onnx")?,
            length_regulator: open("length_regulator.onnx")?,
            flow: open("flow.onnx")?,
            decoder: open("decoder.onnx")?,
            windows,
        })
    }

    /// `[1, tokens, size]`
    pub fn bert(&mut self, ids: Vec<i64>) -> anyhow::Result<Array3<f32>> {
        let mask = ones([1, ids.len()])?;
        let outputs = self.bert.run(inputs![
            "token_ids" => Tensor::from_array(([1, ids.len()], ids))?,
            "attention_mask" => mask,
        ])?;
        let encodings = outputs["encodings"].try_extract_array::<f32>()?;
        Ok(encodings.into_dimensionality::<Ix3>()?.to_owned())
    }

    /// `[tokens, 2]`: no pause and a pause after the token.
    pub fn pause_scores(&mut self, bert: &Array3<f32>) -> anyhow::Result<Array2<f32>> {
        let outputs = self.pause_predictor.run(inputs![
            "bert_embeddings" => TensorRef::from_array_view(bert)?,
        ])?;
        let scores = outputs["pause_scores"].try_extract_array::<f32>()?;
        let scores = scores.into_dimensionality::<Ix3>()?;
        Ok(scores.slice(s![0, .., ..]).to_owned())
    }

    /// `labels` turns `qf0_logits`, `[tokens, classes, features]`, into the prosody labels of the text.
    pub fn speak(
        &mut self,
        utterance: &Utterance,
        labels: impl FnOnce(ArrayView3<f32>) -> anyhow::Result<Array2<i64>>,
    ) -> anyhow::Result<Vec<f32>> {
        let latent = self.latent(utterance, labels)?;
        let frames = self.flow(&latent, utterance.speaker)?;
        self.decode(&frames, latent.z_p.dim().2, utterance.speaker)
    }

    fn latent(
        &mut self,
        utterance: &Utterance,
        labels: impl FnOnce(ArrayView3<f32>) -> anyhow::Result<Array2<i64>>,
    ) -> anyhow::Result<Latent> {
        let length = utterance.text_ids.len();
        let tokens = utterance.bert.dim().1;
        let mut text = self.text_qf0.run(inputs![
            "text_ids" => Tensor::from_array(([1, length], utterance.text_ids.clone()))?,
            "text_mask" => ones([1, length])?,
            "bert_emb" => TensorRef::from_array_view(utterance.bert)?,
            "bert_mask" => ones([1, tokens])?,
            "speaker_ids" => scalar(utterance.speaker)?,
        ])?;
        let labels = {
            let logits = text["qf0_logits"].try_extract_array::<f32>()?;
            let logits = logits.into_dimensionality::<Ix4>()?;
            labels(logits.slice(s![0, .., .., ..]))?
        };
        let mut prior = self.full_text.run(inputs![
            "text_emb" => take(&mut text, "text_emb")?,
            "text_mask" => ones([1, length])?,
            "q_labels" => Tensor::from_array(labels.insert_axis(Axis(0)))?,
            "bert_emb" => TensorRef::from_array_view(utterance.bert)?,
            "bert_mask" => ones([1, tokens])?,
            "speaker_ids" => scalar(utterance.speaker)?,
            "length_scale" => Tensor::from_array(Array2::from_elem((1, length), 1.0 / utterance.speed))?,
            "noise_scale_w" => scalar(utterance.noise_scale_w)?,
        ])?;
        let frames = prior["y_lengths"].try_extract_tensor::<i64>()?.1[0];
        let frames = usize::try_from(frames)?;
        let regulated = self.length_regulator.run(inputs![
            "m_p" => take(&mut prior, "m_p")?,
            "logs_p" => take(&mut prior, "logs_p")?,
            "w_ceil" => take(&mut prior, "w_ceil")?,
            "attn_mask" => ones([1, 1, frames, length])?,
            "noise_scale" => scalar(utterance.noise_scale)?,
        ])?;
        let z_p = regulated["z_p"].try_extract_array::<f32>()?;
        let mask = regulated["y_mask"].try_extract_tensor::<i64>()?.1.to_vec();
        Ok(Latent {
            z_p: z_p.into_dimensionality::<Ix3>()?.to_owned(),
            mask: Array3::from_shape_vec((1, 1, frames), mask)?,
        })
    }

    /// The first step makes `num_frames` frames, the next ones a decoder step each. The output has room for the last
    /// decoder window.
    fn flow(&mut self, latent: &Latent, speaker: i64) -> anyhow::Result<Array3<f32>> {
        let Windows {
            num_frames,
            flow_overlap,
            decoder_overlap,
        } = self.windows;
        let (_, channels, frames) = latent.z_p.dim();
        let mut result = Array3::zeros((1, channels, frames + 2 * num_frames));
        let mut state = initial_state(&self.flow)?;
        let mut begin = 0;
        while begin < frames {
            let step = if begin == 0 {
                num_frames
            } else {
                num_frames - decoder_overlap
            };
            let window = step + flow_overlap;
            let valid = begin..frames.min(begin + window);
            let mut x = Array3::<f32>::zeros((1, channels, window));
            let mut mask = Array3::<i64>::zeros((1, 1, window));
            x.slice_mut(s![.., .., ..valid.len()])
                .assign(&latent.z_p.slice(s![.., .., valid.clone()]));
            mask.slice_mut(s![.., .., ..valid.len()])
                .assign(&latent.mask.slice(s![.., .., valid.clone()]));
            let mut outputs = self.flow.run(inputs![
                "x" => Tensor::from_array(x)?,
                "x_mask" => Tensor::from_array(mask)?,
                "prev_outputs" => state,
                "num_frames" => scalar(window as i64)?,
                "overlap" => scalar(flow_overlap as i64)?,
                "speaker_ids" => scalar(speaker)?,
            ])?;
            let out = outputs["out"].try_extract_array::<f32>()?;
            result
                .slice_mut(s![.., .., begin..begin + step])
                .assign(&out.into_dimensionality::<Ix3>()?.slice(s![.., .., ..step]));
            state = take(&mut outputs, "latents")?;
            begin += step;
        }
        Ok(result)
    }

    fn decode(
        &mut self,
        frames: &Array3<f32>,
        audio_frames: usize,
        speaker: i64,
    ) -> anyhow::Result<Vec<f32>> {
        let Windows {
            num_frames,
            decoder_overlap,
            ..
        } = self.windows;
        let step = num_frames - decoder_overlap;
        let mut audio = Vec::new();
        let mut state = initial_state(&self.decoder)?;
        for begin in (0..audio_frames).step_by(step) {
            let window = frames.slice(s![.., .., begin..begin + num_frames]);
            let mut outputs = self.decoder.run(inputs![
                "x" => Tensor::from_array(window.to_owned())?,
                "prev_outputs" => state,
                "num_frames" => scalar(num_frames as i64)?,
                "overlap" => scalar(decoder_overlap as i64)?,
                "speaker_ids" => scalar(speaker)?,
            ])?;
            let wav = outputs["wav"].try_extract_tensor::<f32>()?.1;
            let frame_samples = wav.len() / num_frames;
            let ready = step.min(audio_frames - begin);
            audio.extend_from_slice(&wav[..ready * frame_samples]);
            state = take(&mut outputs, "latents")?;
        }
        Ok(audio)
    }
}

fn ones<const N: usize>(shape: [usize; N]) -> ort::Result<Tensor<i64>> {
    Tensor::from_array((shape, vec![1_i64; shape.iter().product()]))
}

fn scalar<T: ort::value::PrimitiveTensorElementType + Clone + std::fmt::Debug + 'static>(
    value: T,
) -> ort::Result<Tensor<T>> {
    Tensor::from_array(Array1::from_elem(1, value))
}

fn take(outputs: &mut ort::session::SessionOutputs, name: &str) -> anyhow::Result<DynValue> {
    outputs
        .remove(name)
        .ok_or_else(|| anyhow::anyhow!("the graph has no output {name}"))
}

/// Zeros in the shape of `prev_outputs`, whose batch is dynamic.
fn initial_state(session: &Session) -> anyhow::Result<DynValue> {
    let shape: Vec<usize> = session
        .inputs()
        .iter()
        .find(|input| input.name() == "prev_outputs")
        .and_then(|input| input.dtype().tensor_shape())
        .ok_or_else(|| anyhow::anyhow!("the graph has no input prev_outputs"))?
        .iter()
        .map(|&dim| usize::try_from(dim).unwrap_or(1))
        .collect();
    let zeros = vec![0_f32; shape.iter().product()];
    Ok(Tensor::from_array((shape, zeros))?.into_dyn())
}
