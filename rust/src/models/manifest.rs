#[cfg(any(feature = "tts", test))]
use anyhow::Result;

#[cfg(feature = "tts")]
use crate::coded_bail;
#[cfg(feature = "tts")]
use crate::errors::ErrorCode;

/// A file in a model manifest. `rel_path` is relative to `cache_dir()`,
/// uniform across ASR / lang-id / TTS. Every entry carries a pinned
/// SHA-256 so an upstream rehost or a compromised `KESHA_MODEL_MIRROR`
/// produces a clear hash mismatch rather than silently delivering
/// unverified weights (#174).
#[derive(Debug, Clone)]
pub struct ModelFile {
    pub rel_path: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
}

/// Parakeet TDT Ultra ONNX weights (moondream's post-trained Parakeet v3) from
/// `drakulavich/parakeet-tdt-0.6b-ultra-onnx`, a byte-identical copy of
/// `Masterx/parakeet-tdt-0.6b-ultra-onnx` at 99b09f0. Ultra keeps v3's tokenizer and
/// preprocessor, so `nemo128.onnx` and `vocab.txt` come from the v3 copy. The encoder is
/// int8, quantized from that copy's fp32 one (#1767; recipe in its model card). The files
/// keep the `parakeet-tdt-v3` directory: `kesha install` hash-verifies and replaces them.
///
/// Absent on `coreml` builds: that backend transcribes through FluidAudio's own
/// bundle and `create_backend` discards the ONNX dir outright, so downloading
/// these 0.73 GB would be pure waste (#684).
#[cfg(not(feature = "coreml"))]
pub(super) const ASR_FILES: &[ModelFile] = &[
    ModelFile {
        rel_path: "models/parakeet-tdt-v3/encoder-model.onnx",
        url: "https://huggingface.co/drakulavich/parakeet-tdt-0.6b-ultra-onnx/resolve/2358d15a9854003c81547067b9f619c64c2696cd/encoder-model.int8.onnx",
        sha256: "8124da5362adb8d340a02c0a7a4d5f02946592401651a3f3e75beb6f245181f1",
    },
    ModelFile {
        rel_path: "models/parakeet-tdt-v3/decoder_joint-model.onnx",
        url: "https://huggingface.co/drakulavich/parakeet-tdt-0.6b-ultra-onnx/resolve/b3c63950364a06a20adaf2916fa3d95e8583c647/decoder_joint-model.onnx",
        sha256: "87cdaae0a1102f6be1cb2bb45d6a7d4d914b23b764d5fba704a82960f988f958",
    },
    ModelFile {
        rel_path: "models/parakeet-tdt-v3/nemo128.onnx",
        url: "https://huggingface.co/drakulavich/parakeet-tdt-0.6b-v3-onnx/resolve/f877faf64cc7b798be01c0fe07d1db7117d9bbdf/nemo128.onnx",
        sha256: "a9fde1486ebfcc08f328d75ad4610c67835fea58c73ba57e3209a6f6cf019e9f",
    },
    ModelFile {
        rel_path: "models/parakeet-tdt-v3/vocab.txt",
        url: "https://huggingface.co/drakulavich/parakeet-tdt-0.6b-v3-onnx/resolve/f877faf64cc7b798be01c0fe07d1db7117d9bbdf/vocab.txt",
        sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
    },
];

/// Silero VAD v5 ONNX, a byte-identical copy of snakers4/silero-vad at commit
/// 7e30209a (#1747). Single 2.3 MB file.
pub(super) const VAD_FILES: &[ModelFile] = &[ModelFile {
    rel_path: "models/silero-vad/silero_vad.onnx",
    url: "https://huggingface.co/drakulavich/silero-vad/resolve/f13f33ca7e42562a5642a1530749afdffb93a8ea/silero_vad.onnx",
    sha256: "1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3",
}];

/// FluidAudio Sortformer streaming diarizer (`balancedV2` /
/// `SortformerNvidiaLow_v2.mlpackage`). 4 files totalling ~245 MB. Opt-in
/// via `kesha install --diarize` (#199) on darwin-arm64 only — the
/// `system_diarize` cargo feature gates the engine, so non-darwin builds
/// never reach this manifest.
///
/// `.mlpackage` is a directory; CoreML compiles it to `.mlmodelc` at first
/// load via `MLModel.compileModel(at:)`. We pin the source-of-truth `.mlpackage`
/// (Manifest.json + model.mlmodel + 2 weight blobs) rather than the
/// alternative pre-compiled `.mlmodelc` form, since the upstream HF tree
/// ships both and the .mlpackage is roughly half the bytes.
#[cfg(any(feature = "system_diarize", test))]
pub(super) const DIARIZE_FILES: &[ModelFile] = &[
    ModelFile {
        rel_path: "models/diarize/SortformerNvidiaLow_v2.mlpackage/Manifest.json",
        url: "https://huggingface.co/drakulavich/diar-streaming-sortformer-coreml/resolve/b4b5a4ecf1bceb1dee35ac61482d980e3e677c3f/SortformerNvidiaLow_v2.mlpackage/Manifest.json",
        sha256: "48005880c54b1b7f5b0ae81a33fead3a36e3e2a773eb3fbf1f61ebe08515bba6",
    },
    ModelFile {
        rel_path: "models/diarize/SortformerNvidiaLow_v2.mlpackage/Data/com.apple.CoreML/model.mlmodel",
        url: "https://huggingface.co/drakulavich/diar-streaming-sortformer-coreml/resolve/b4b5a4ecf1bceb1dee35ac61482d980e3e677c3f/SortformerNvidiaLow_v2.mlpackage/Data/com.apple.CoreML/model.mlmodel",
        sha256: "478267113144c0292a3db41fb22148b6c052d2399ae3dab0ca20cd3687880358",
    },
    ModelFile {
        rel_path: "models/diarize/SortformerNvidiaLow_v2.mlpackage/Data/com.apple.CoreML/weights/0-weight.bin",
        url: "https://huggingface.co/drakulavich/diar-streaming-sortformer-coreml/resolve/b4b5a4ecf1bceb1dee35ac61482d980e3e677c3f/SortformerNvidiaLow_v2.mlpackage/Data/com.apple.CoreML/weights/0-weight.bin",
        sha256: "ad40d62ccd7a0943d2cd9cc8eeee7f27116e58cf6532ab43196b34142fc86583",
    },
    ModelFile {
        rel_path: "models/diarize/SortformerNvidiaLow_v2.mlpackage/Data/com.apple.CoreML/weights/1-weight.bin",
        url: "https://huggingface.co/drakulavich/diar-streaming-sortformer-coreml/resolve/b4b5a4ecf1bceb1dee35ac61482d980e3e677c3f/SortformerNvidiaLow_v2.mlpackage/Data/com.apple.CoreML/weights/1-weight.bin",
        sha256: "e8ebd6767429fd224671b79ad2a3e3cd8bd34f83373ff84fca2f5387414191a0",
    },
];

/// Cohere Transcribe 2.0 Nano (`q8/`), opt-in via `kesha install --cohere`.
/// FluidAudio 0.18.7 `CoherePipeline.loadModels` opens the compiled `.mlmodelc`
/// files, so unlike Sortformer these are not the `.mlpackage` copies.
#[cfg(any(feature = "coreml", test))]
pub(super) const COHERE_FILES: &[ModelFile] = &[
    ModelFile {
        rel_path: "models/cohere-transcribe-2.0-nano/cohere_decoder_cache_external_v4.mlmodelc/analytics/coremldata.bin",
        url: "https://huggingface.co/drakulavich/cohere-transcribe-2.0-nano-coreml/resolve/f423848ba91948d18a0fb3ba6e3f3527f816240d/q8/cohere_decoder_cache_external_v4.mlmodelc/analytics/coremldata.bin",
        sha256: "a41164899ccfa5303fe62d87796f4bf5df43bb415d72abc46f7b88c8b9d0cb08",
    },
    ModelFile {
        rel_path: "models/cohere-transcribe-2.0-nano/cohere_decoder_cache_external_v4.mlmodelc/coremldata.bin",
        url: "https://huggingface.co/drakulavich/cohere-transcribe-2.0-nano-coreml/resolve/f423848ba91948d18a0fb3ba6e3f3527f816240d/q8/cohere_decoder_cache_external_v4.mlmodelc/coremldata.bin",
        sha256: "00c43be36ed504cc3a3b32c1e7b16e8ed41c9d8e55fdcf4a16f7def5a191cbba",
    },
    ModelFile {
        rel_path: "models/cohere-transcribe-2.0-nano/cohere_decoder_cache_external_v4.mlmodelc/metadata.json",
        url: "https://huggingface.co/drakulavich/cohere-transcribe-2.0-nano-coreml/resolve/f423848ba91948d18a0fb3ba6e3f3527f816240d/q8/cohere_decoder_cache_external_v4.mlmodelc/metadata.json",
        sha256: "75d4b5b4eaa8b5f590ec34092cb14fbf9b48de09f726930c09ddceb14c357008",
    },
    ModelFile {
        rel_path: "models/cohere-transcribe-2.0-nano/cohere_decoder_cache_external_v4.mlmodelc/model.mil",
        url: "https://huggingface.co/drakulavich/cohere-transcribe-2.0-nano-coreml/resolve/f423848ba91948d18a0fb3ba6e3f3527f816240d/q8/cohere_decoder_cache_external_v4.mlmodelc/model.mil",
        sha256: "e01bc229146924fb5a8f5aa72f104dfd263ebe360189cc4a99815296ce29d386",
    },
    ModelFile {
        rel_path: "models/cohere-transcribe-2.0-nano/cohere_decoder_cache_external_v4.mlmodelc/weights/weight.bin",
        url: "https://huggingface.co/drakulavich/cohere-transcribe-2.0-nano-coreml/resolve/f423848ba91948d18a0fb3ba6e3f3527f816240d/q8/cohere_decoder_cache_external_v4.mlmodelc/weights/weight.bin",
        sha256: "466109cd7329c4c821a9dcd6fe100280aa07a64c7f2882a40788243d6403417f",
    },
    ModelFile {
        rel_path: "models/cohere-transcribe-2.0-nano/cohere_encoder_v3.mlmodelc/analytics/coremldata.bin",
        url: "https://huggingface.co/drakulavich/cohere-transcribe-2.0-nano-coreml/resolve/f423848ba91948d18a0fb3ba6e3f3527f816240d/q8/cohere_encoder_v3.mlmodelc/analytics/coremldata.bin",
        sha256: "c467108ec9242bedfdc18019cd433fd7af1aeaeee579b1ca7282f7cb78cc0287",
    },
    ModelFile {
        rel_path: "models/cohere-transcribe-2.0-nano/cohere_encoder_v3.mlmodelc/coremldata.bin",
        url: "https://huggingface.co/drakulavich/cohere-transcribe-2.0-nano-coreml/resolve/f423848ba91948d18a0fb3ba6e3f3527f816240d/q8/cohere_encoder_v3.mlmodelc/coremldata.bin",
        sha256: "a8a91233101c67e7cf5b20651960075b78cb84ddfefe5ddcbf2ff364c1505192",
    },
    ModelFile {
        rel_path: "models/cohere-transcribe-2.0-nano/cohere_encoder_v3.mlmodelc/metadata.json",
        url: "https://huggingface.co/drakulavich/cohere-transcribe-2.0-nano-coreml/resolve/f423848ba91948d18a0fb3ba6e3f3527f816240d/q8/cohere_encoder_v3.mlmodelc/metadata.json",
        sha256: "35483b73da322692e7900ed793e8aa8430a89da6bc436f021fee4d32a2e4a5ab",
    },
    ModelFile {
        rel_path: "models/cohere-transcribe-2.0-nano/cohere_encoder_v3.mlmodelc/model.mil",
        url: "https://huggingface.co/drakulavich/cohere-transcribe-2.0-nano-coreml/resolve/f423848ba91948d18a0fb3ba6e3f3527f816240d/q8/cohere_encoder_v3.mlmodelc/model.mil",
        sha256: "f3e39a468d1056b3aaab655dc1d4a56fc51052c50f5ca75c647e4e72e7b1461a",
    },
    ModelFile {
        rel_path: "models/cohere-transcribe-2.0-nano/cohere_encoder_v3.mlmodelc/weights/weight.bin",
        url: "https://huggingface.co/drakulavich/cohere-transcribe-2.0-nano-coreml/resolve/f423848ba91948d18a0fb3ba6e3f3527f816240d/q8/cohere_encoder_v3.mlmodelc/weights/weight.bin",
        sha256: "6c7432dab450c7ada136c3b7efaceaac68cbddfba32c0cf664b07e79c8229475",
    },
    ModelFile {
        rel_path: "models/cohere-transcribe-2.0-nano/vocab.json",
        url: "https://huggingface.co/drakulavich/cohere-transcribe-2.0-nano-coreml/resolve/f423848ba91948d18a0fb3ba6e3f3527f816240d/q8/vocab.json",
        sha256: "43439bf10b6818ed8df748a119abd0c8bd8d4d783baf5fa470d3a16903311076",
    },
];

/// GigaAM Multilingual v2 (int8 ONNX), opt-in via `kesha install --gigaam`.
#[cfg(any(portable, test))]
pub(super) const GIGAAM_ONNX_FILES: &[ModelFile] = &[
    ModelFile {
        rel_path: "models/gigaam-multilingual-v2/gigaam_v4.onnx",
        url: "https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx/resolve/788cdd586e55a3f3dfb5883af90c42549d77b83f/gigaam_v4.onnx",
        sha256: "0196a5ba14af53db9ed37b8647d2c8f10ecdedaf643c758e30fbd9f1fa84b56f",
    },
    ModelFile {
        rel_path: "models/gigaam-multilingual-v2/multilingual_v2_rnnt_encoder.int8.onnx",
        url: "https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx/resolve/788cdd586e55a3f3dfb5883af90c42549d77b83f/multilingual_v2_rnnt_encoder.int8.onnx",
        sha256: "587d8ef7ff9932d5054aefaf3f5d572cc3ca9b0a52b32c0e180894f6c914a73e",
    },
    ModelFile {
        rel_path: "models/gigaam-multilingual-v2/multilingual_v2_rnnt_e2e_decoder.int8.onnx",
        url: "https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx/resolve/788cdd586e55a3f3dfb5883af90c42549d77b83f/multilingual_v2_rnnt_e2e_decoder.int8.onnx",
        sha256: "bab697d6896760c718170934b1ab1ff607457041e52730691042b89270b8e122",
    },
    ModelFile {
        rel_path: "models/gigaam-multilingual-v2/multilingual_v2_rnnt_e2e_joint.int8.onnx",
        url: "https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx/resolve/788cdd586e55a3f3dfb5883af90c42549d77b83f/multilingual_v2_rnnt_e2e_joint.int8.onnx",
        sha256: "67cbbafbd22625012f25bce351add925f62cff7bfb7b73238676a5a57374cd92",
    },
    ModelFile {
        rel_path: "models/gigaam-multilingual-v2/multilingual_v2_rnnt_e2e_vocab.txt",
        url: "https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx/resolve/788cdd586e55a3f3dfb5883af90c42549d77b83f/multilingual_v2_rnnt_e2e_vocab.txt",
        sha256: "0d6873073f5ba056dcd2ecd57654f27ff84c2474c7b399b6d39a9dfecdf533f1",
    },
];

#[cfg(any(darwin_native, test))]
macro_rules! gigaam_coreml_file {
    ($rel:literal, $sha:literal) => {
        ModelFile {
            rel_path: concat!("models/gigaam-multilingual-v2/", $rel),
            url: concat!(
                "https://huggingface.co/drakulavich/gigaam-multilingual-v2-coreml/resolve/e4384996d59ec84d1d786d9dc5c82de3a6bacc1e/",
                $rel
            ),
            sha256: $sha,
        }
    };
}

/// GigaAM on darwin: the ONNX list without its encoder, and the staged Core ML encoder with
/// its language table, compiled once on macOS 15 (design.md D4 of gigaam-on-coreml).
#[cfg(any(darwin_native, test))]
pub(super) const GIGAAM_COREML_FILES: &[ModelFile] = &[
    ModelFile {
        rel_path: "models/gigaam-multilingual-v2/gigaam_v4.onnx",
        url: "https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx/resolve/788cdd586e55a3f3dfb5883af90c42549d77b83f/gigaam_v4.onnx",
        sha256: "0196a5ba14af53db9ed37b8647d2c8f10ecdedaf643c758e30fbd9f1fa84b56f",
    },
    ModelFile {
        rel_path: "models/gigaam-multilingual-v2/multilingual_v2_rnnt_e2e_decoder.int8.onnx",
        url: "https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx/resolve/788cdd586e55a3f3dfb5883af90c42549d77b83f/multilingual_v2_rnnt_e2e_decoder.int8.onnx",
        sha256: "bab697d6896760c718170934b1ab1ff607457041e52730691042b89270b8e122",
    },
    ModelFile {
        rel_path: "models/gigaam-multilingual-v2/multilingual_v2_rnnt_e2e_joint.int8.onnx",
        url: "https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx/resolve/788cdd586e55a3f3dfb5883af90c42549d77b83f/multilingual_v2_rnnt_e2e_joint.int8.onnx",
        sha256: "67cbbafbd22625012f25bce351add925f62cff7bfb7b73238676a5a57374cd92",
    },
    ModelFile {
        rel_path: "models/gigaam-multilingual-v2/multilingual_v2_rnnt_e2e_vocab.txt",
        url: "https://huggingface.co/drakulavich/gigaam-multilingual-v2-onnx/resolve/788cdd586e55a3f3dfb5883af90c42549d77b83f/multilingual_v2_rnnt_e2e_vocab.txt",
        sha256: "0d6873073f5ba056dcd2ecd57654f27ff84c2474c7b399b6d39a9dfecdf533f1",
    },
    gigaam_coreml_file!(
        "languages.f32",
        "c3832a5da4f39814562ac910b5802f86a4b2e29754594543c43b22158dd86a1d"
    ),
    gigaam_coreml_file!(
        "stage-00.mlmodelc/analytics/coremldata.bin",
        "d11a8e027b9da0622ddc361f284ee2eff4a70c8265f2e535e4a2acb4a7c8292a"
    ),
    gigaam_coreml_file!(
        "stage-00.mlmodelc/coremldata.bin",
        "29f171182ea475b4c6fa46f5881202865db506a290a94540e4cfb228b5f4d594"
    ),
    gigaam_coreml_file!(
        "stage-00.mlmodelc/model.mil",
        "11648ce9c190faed285af28249a444784ffa4630c124547115fb86f915fce29a"
    ),
    gigaam_coreml_file!(
        "stage-00.mlmodelc/weights/weight.bin",
        "95d056fcd6a7da55c8bb6fa00c1175b8d22159093531c9ca92879007e21a5ce2"
    ),
    gigaam_coreml_file!(
        "stage-01.mlmodelc/analytics/coremldata.bin",
        "1928d305b38920635ab79dbd784b1a0624cd7b4677a97e5df52f2a6d2cb29467"
    ),
    gigaam_coreml_file!(
        "stage-01.mlmodelc/coremldata.bin",
        "bb7775d4aa32077699f793cbaf845aa90ee5e9c0ad56e4fcef9a75e59b889b1b"
    ),
    gigaam_coreml_file!(
        "stage-01.mlmodelc/model.mil",
        "6567e3302314b08993e7f7eaa71d2f1632f8c30ddf672011b5583fdd815a638f"
    ),
    gigaam_coreml_file!(
        "stage-01.mlmodelc/weights/weight.bin",
        "99f60b8a0dbf1b9a91643e9f5eddc2571f755dc1a96171cbe974587c4623dd45"
    ),
    gigaam_coreml_file!(
        "stage-02.mlmodelc/analytics/coremldata.bin",
        "b51a04a744aa48147d8a7366bbe1b00ef70585946388417a88069b0127b28a84"
    ),
    gigaam_coreml_file!(
        "stage-02.mlmodelc/coremldata.bin",
        "209de1485dd6a61095ee1b7aa2049f566ab297055d518b81804a7594bbde94e4"
    ),
    gigaam_coreml_file!(
        "stage-02.mlmodelc/model.mil",
        "b1ece0b2ef9b9013a365a0f92131b93a9d9b7054212fe38f3875882c613fb56d"
    ),
    gigaam_coreml_file!(
        "stage-02.mlmodelc/weights/weight.bin",
        "38f89c4a2c4f739c6ab9be9bd648f871630e5798390693474a82c9d473f08f6e"
    ),
    gigaam_coreml_file!(
        "stage-03.mlmodelc/analytics/coremldata.bin",
        "5d0597a5fdff3cea2236f0ee5b1b546a370d5db64e31bcdc751936d7161888ea"
    ),
    gigaam_coreml_file!(
        "stage-03.mlmodelc/coremldata.bin",
        "019cecaab895a1dee83ffc4ec1b513001b56e646a197e4c6bff3f183fdaee3e1"
    ),
    gigaam_coreml_file!(
        "stage-03.mlmodelc/model.mil",
        "e876ba8b622d06c136356e63b8d2ac52fd905255ec908cabc28a8ff0fb4c1817"
    ),
    gigaam_coreml_file!(
        "stage-03.mlmodelc/weights/weight.bin",
        "ccb9764c39cc2ac2fa0d248624867b6951974a869b8d355d368dc5b58355ed98"
    ),
    gigaam_coreml_file!(
        "stage-04.mlmodelc/analytics/coremldata.bin",
        "79a4f563102bbc757100805ca3d7d11d7ec3f185d23ee33d528e3d52eb5c716d"
    ),
    gigaam_coreml_file!(
        "stage-04.mlmodelc/coremldata.bin",
        "bf47c8d51e790ac5a92994255fe3fcb78f73f88ffd854df2f264e21b1dcb6488"
    ),
    gigaam_coreml_file!(
        "stage-04.mlmodelc/model.mil",
        "4eeae2a818150c03e2582a895e20d064b0b2c72a588a13b76e48228d7d70557a"
    ),
    gigaam_coreml_file!(
        "stage-04.mlmodelc/weights/weight.bin",
        "3526fcf163a01fb9e34e1eab9bd0f211e542ecc594614c1d132d5d4b157237e2"
    ),
];

#[cfg(portable)]
pub(super) const GIGAAM_FILES: &[ModelFile] = GIGAAM_ONNX_FILES;
#[cfg(darwin_native)]
pub(super) const GIGAAM_FILES: &[ModelFile] = GIGAAM_COREML_FILES;

/// SpeechBrain ECAPA-TDNN VoxLingua107 lang-id ONNX. Hashes pinned from
/// `huggingface.co/drakulavich/SpeechBrain-coreml`.
pub(super) const LANG_ID_FILES: &[ModelFile] = &[
    ModelFile {
        rel_path: "models/lang-id-ecapa/lang-id-ecapa.onnx",
        url: "https://huggingface.co/drakulavich/SpeechBrain-coreml/resolve/41e60dea31b80ea5d4f9d9d9e818501ea184e568/lang-id-ecapa.onnx",
        sha256: "4af3b6a5b4165f78715fe363ed6b7650d5f77ed0a6e2966c500eadc46252a288",
    },
    ModelFile {
        rel_path: "models/lang-id-ecapa/lang-id-ecapa.onnx.data",
        url: "https://huggingface.co/drakulavich/SpeechBrain-coreml/resolve/41e60dea31b80ea5d4f9d9d9e818501ea184e568/lang-id-ecapa.onnx.data",
        sha256: "78fefd776536f4a686bcf705dedb8e9a497b924a2107a949b42a24b2b90174a2",
    },
    ModelFile {
        rel_path: "models/lang-id-ecapa/labels.json",
        url: "https://huggingface.co/drakulavich/SpeechBrain-coreml/resolve/41e60dea31b80ea5d4f9d9d9e818501ea184e568/labels.json",
        sha256: "9e515c3c7932659fd1e6c3febc395529d0a8092328adb9f5e75185a04bb523d0",
    },
];

/// Parakeet TDT v3's languages, the `asr.models` row `describe` publishes for it.
pub fn asr_languages() -> &'static [&'static str] {
    &[
        "bg", "cs", "da", "de", "el", "en", "es", "et", "fi", "fr", "hr", "hu", "it", "lt", "lv",
        "mt", "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "uk",
    ]
}

/// TTS languages installable on THIS build, in maintainer-curated order.
/// Source of truth for `kesha-engine install --tts <lang>` validation and the
/// `tts.languages` capabilities rows. `es/fr/it/pt` exist on both the ONNX
/// (CharsiuG2P) and darwin ANE builds; `hi/ja/zh` exist only on the
/// `system_kokoro` feature (darwin arm64 ANE).
/// `macos-*` AVSpeech is NOT listed — it needs no install.
#[cfg(feature = "tts")]
pub fn tts_languages() -> Vec<&'static str> {
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    {
        vec!["en", "es", "fr", "hi", "it", "ja", "pt", "zh", "ru"]
    }
    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    {
        vec!["en", "es", "fr", "it", "pt", "ru"]
    }
}

/// Default downloadable engine for a TTS language code. One engine per
/// language today; the capabilities `engines` list is a Vec to allow more later.
#[cfg(feature = "tts")]
pub fn tts_engine_for(lang: &str) -> &'static str {
    match lang {
        "ru" => "gigaedge",
        _ => "kokoro",
    }
}

/// Validate requested TTS language codes against what THIS build supports.
/// Hard error (download nothing) naming the offending code and supported set.
#[cfg(feature = "tts")]
pub fn validate_tts_langs(langs: &[&str]) -> Result<()> {
    let supported = tts_languages();
    for &l in langs {
        if !supported.contains(&l) {
            coded_bail!(
                ErrorCode::VoiceUnknown,
                "TTS language '{l}' is not available on this build (supported: {})",
                supported.join(", ")
            );
        }
    }
    Ok(())
}

/// The Kokoro-82M ONNX graph (~326 MB). Single copy regardless of how many
/// Kokoro languages are installed — all voices share this graph.
///
/// The HF onnx-community variant produces unintelligible audio with
/// `af_heart` — confirmed by audio bisection, see #207. Use the
/// official kokoro-onnx project release, which uses different IO
/// tensor names (`tokens`/`audio` vs `input_ids`/`waveform`) but
/// same dtypes/shapes — handled in `kokoro::Kokoro::infer`.
///
/// Served from a byte-identical copy of its kokoro-onnx release asset (#1747).
#[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
pub(super) const KOKORO_GRAPH: ModelFile = ModelFile {
    rel_path: "models/kokoro-82m/model.onnx",
    url: "https://huggingface.co/drakulavich/kokoro-onnx/resolve/be3c15e03d2902ee0477911359853905ea1f930d/kokoro-v1.0.onnx",
    sha256: "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5",
};

/// Default English male voice pack (Кеша is a male name — CLAUDE.md brand rule).
/// Switched from `af_heart` (female) in #210.
/// One pinned ONNX-path Kokoro voice under `models/kokoro-82m/voices/`;
/// same drift-proofing as `ane_kokoro_voice!`.
#[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
macro_rules! kokoro_voice {
    ($name:literal, $sha:literal) => {
        ModelFile {
            rel_path: concat!("models/kokoro-82m/voices/", $name, ".bin"),
            url: concat!(
                "https://huggingface.co/drakulavich/Kokoro-82M-v1.0-ONNX/resolve/dcf563040b480571e8e444031f7ef6d505838035/voices/",
                $name,
                ".bin"
            ),
            sha256: $sha,
        }
    };
}

#[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
pub(super) const KOKORO_EN_VOICE: ModelFile = kokoro_voice!(
    "am_michael",
    "1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1"
);

/// klebster CharsiuG2P byt5-tiny ONNX export (CC-BY 4.0).
/// Pinned hashes from #185 (see NOTICES.md for attribution).
/// These 3 files enable multilingual G2P for es/fr/it/pt voices.
#[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
pub(super) const G2P_CHARSIU_FILES: &[ModelFile] = &[
    ModelFile {
        rel_path: "models/g2p/byt5-tiny/encoder_model.onnx",
        url: "https://huggingface.co/drakulavich/g2p_multilingual_byT5_tiny_onnx/resolve/9bf23ffa0188e7abe2c8fd32009d1e70c425a0fd/encoder_model.onnx",
        sha256: "1ac7aca11845527873f9e0e870fbe1e3c3ac2cb009d8852230332d10541aab04",
    },
    ModelFile {
        rel_path: "models/g2p/byt5-tiny/decoder_model.onnx",
        url: "https://huggingface.co/drakulavich/g2p_multilingual_byT5_tiny_onnx/resolve/9bf23ffa0188e7abe2c8fd32009d1e70c425a0fd/decoder_model.onnx",
        sha256: "de32477aae14e254d4a7dee4b2c324fb39f93a0dc254181c5bfdd8fc67492919",
    },
    ModelFile {
        rel_path: "models/g2p/byt5-tiny/decoder_with_past_model.onnx",
        url: "https://huggingface.co/drakulavich/g2p_multilingual_byT5_tiny_onnx/resolve/9bf23ffa0188e7abe2c8fd32009d1e70c425a0fd/decoder_with_past_model.onnx",
        sha256: "fae30b9f3a8d935be01b32af851bae6d54f330813167073e84caf6d0a1890fcb",
    },
];

/// Multilingual Kokoro voice packs (es/fr/it/pt). All from
/// onnx-community/Kokoro-82M-v1.0-ONNX on HuggingFace.
/// em_alex (es, male), im_nicola (it, male), pm_alex (pt, male)
/// satisfy the brand male-default rule. ff_siwis (fr, female) is
/// the sole French voice Kokoro v1.0 ships — see voices.rs comment.
#[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
pub(super) fn multilang_voice(lang: &str) -> Option<ModelFile> {
    Some(match lang {
        "es" => kokoro_voice!(
            "em_alex",
            "27809e9eafdcbcfff90a3016c697568676531de2a2c39cee29c96c7bd6b83e95"
        ),
        "fr" => kokoro_voice!(
            "ff_siwis",
            "a35f5675ad08948e326ae75fd0ea16ba5d0042e4f76b5f3d1df77d0a48c54861"
        ),
        "it" => kokoro_voice!(
            "im_nicola",
            "bc578e510d52a96d6940d46f12e96d7b3df00905dbea075113226d100e6e1ab0"
        ),
        "pt" => kokoro_voice!(
            "pm_alex",
            "0175c753f59c54e7fd5a995bedef0c5ff2fb67e0043dd3dcb2ae74ec2acbeb2a"
        ),
        _ => return None,
    })
}

/// ONNX-path Kokoro files needed for `langs`. Graph included if any Kokoro
/// language is selected; G2P only if a multilingual lang (es/fr/it/pt) is
/// selected; per-language voices added individually.
///
/// An English-only install skips the ~100 MB CharsiuG2P pack and a Russian-only
/// install skips Kokoro entirely. Consumed by [`super::download::download_tts`].
#[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
pub(super) fn kokoro_manifest_for(langs: &[&str]) -> Vec<ModelFile> {
    const KOKORO_LANGS: [&str; 5] = ["en", "es", "fr", "it", "pt"];
    const MULTILANG: [&str; 4] = ["es", "fr", "it", "pt"];
    let mut out = Vec::new();
    if langs.iter().any(|l| KOKORO_LANGS.contains(l)) {
        out.push(KOKORO_GRAPH.clone());
    }
    if langs.contains(&"en") {
        out.push(KOKORO_EN_VOICE.clone());
    }
    if langs.iter().any(|l| MULTILANG.contains(l)) {
        out.extend(G2P_CHARSIU_FILES.iter().cloned());
    }
    for l in langs {
        if let Some(v) = multilang_voice(l) {
            out.push(v);
        }
    }
    out
}

/// FluidAudio ANE Kokoro voice packs (`system_kokoro` darwin path, #475).
///
/// FluidAudio 0.15.7's `KokoroAneManager` resolves `<voice>.bin` LOCAL-FIRST
/// from its own cache (`~/.cache/fluidaudio/Models/kokoro-82m-coreml/ANE/`)
/// before any download. The ANE bundle only ships `af_heart`, so `am_michael`
/// (kesha's male brand default) and the rest of the advertised Kokoro catalog
/// 404 from the bundle. These packs are 510×256 f32 `.bin` — byte-identical to
/// the standard onnx-community Kokoro packs kesha used on the ONNX path — so we
/// download them from the drakulavich copy of onnx-community's repo and stage
/// them into the ANE cache at install time (see [`stage_ane_kokoro_voices`]).
/// `af_heart` is not here because it belongs to the bundle's own required set
/// and is staged by [`ANE_EN_FILES`] instead — see there for why the conflict
/// this list once feared never existed.
///
/// SHA-256 pins computed from `onnx-community/Kokoro-82M-v1.0-ONNX` — an
/// upstream rehost becomes a deliberate PR to bump (CLAUDE.md MODEL HASHES).
/// One pinned ANE Kokoro voice: rel_path and URL derive from the basename,
/// so name/path/URL cannot drift — the SHA-256 stays the only per-entry fact.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
macro_rules! ane_kokoro_voice {
    ($name:literal, $sha:literal) => {
        ModelFile {
            rel_path: concat!($name, ".bin"),
            url: concat!(
                "https://huggingface.co/drakulavich/Kokoro-82M-v1.0-ONNX/resolve/dcf563040b480571e8e444031f7ef6d505838035/voices/",
                $name,
                ".bin"
            ),
            sha256: $sha,
        }
    };
}

#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub(super) const ANE_KOKORO_VOICES: &[ModelFile] = &[
    ane_kokoro_voice!(
        "af_alloy",
        "c4a6b876047fd7fb472edf4ebd63cfac7c3b958a7cae7c106e8f038ca6308c45"
    ),
    ane_kokoro_voice!(
        "af_aoede",
        "4a004c33430762e2461eedb2013fad808ef4ab3121f5300f554476caf58d8361"
    ),
    ane_kokoro_voice!(
        "af_bella",
        "f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b"
    ),
    // `af_heart` is staged by `ANE_EN_FILES` instead — it is part of the ANE
    // bundle's required set, not an addition to it.
    ane_kokoro_voice!(
        "af_jessica",
        "a240a5e3c15b43563d6e923bdca8ef5613a23471d9b77653694012435df23bd8"
    ),
    ane_kokoro_voice!(
        "af_kore",
        "9be5221b6a941c04b561959b8ff0b06e809444dcc4ab7e75a7b23606f691819e"
    ),
    ane_kokoro_voice!(
        "af_nicole",
        "cd2191ab31b914ed7b318416b0e4440fdf392ddad9106a060819aa600a64f59a"
    ),
    ane_kokoro_voice!(
        "af_nova",
        "18778272caa0d0eebaea251c35fd635f038434f9eee5e691d02a174bd328414f"
    ),
    ane_kokoro_voice!(
        "af_river",
        "00a2bcf82b1d86e8f19902ede58c65ccf6c0e43b44b7d74fad54e5d8933c9c30"
    ),
    ane_kokoro_voice!(
        "af_sarah",
        "4409fbc125afabacc615d94db5398d847006a737b0247d6892b7a9a0007a2f0a"
    ),
    ane_kokoro_voice!(
        "af_sky",
        "4435255c9744f3f31659e0d714ab7689bf65d9e77ec1cce060f083912614f0b9"
    ),
    ane_kokoro_voice!(
        "am_adam",
        "162b035ed91cfc48b6046982184c645f72edcdd1b82843347f605d7bf7b15716"
    ),
    ane_kokoro_voice!(
        "am_echo",
        "3968b92c3c4cd1c4416dbded36c13eaa388a90d5788d02a13e4d781f5f8cf3c3"
    ),
    ane_kokoro_voice!(
        "am_eric",
        "e8b5be17edd1e3636901ce7598baafe2dc8dd8ff707a0c23bf9e461add7e2832"
    ),
    ane_kokoro_voice!(
        "am_fenrir",
        "c27989f741f7ee34d273a39d8a595cc0837d35f5ced9a29b7cc162614616df43"
    ),
    ane_kokoro_voice!(
        "am_liam",
        "52403be32fd047c6a44517cb0bcd6b134f2a18baa73e70ef41651e0eab921ade"
    ),
    ane_kokoro_voice!(
        "am_michael",
        "1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1"
    ),
    ane_kokoro_voice!(
        "am_onyx",
        "da5d135b424164916d75a68ffb4c2abce3d7d5ccc82dd1ee6cf447ce286145e6"
    ),
    ane_kokoro_voice!(
        "am_puck",
        "fcf73c989033e9233e0b98713eca600c8c74dcc1614b37009d5450ff4a2274a0"
    ),
    ane_kokoro_voice!(
        "am_santa",
        "61150cf726ab6c5ed7a99f90a304f91f5a72c00c592e89ec94e5df11c319227a"
    ),
    ane_kokoro_voice!(
        "bm_lewis",
        "b8f671cef828c30e66fdf0b0756a76bba58f6bb3398cbbf27058642acbcedb97"
    ),
    ane_kokoro_voice!(
        "em_alex",
        "27809e9eafdcbcfff90a3016c697568676531de2a2c39cee29c96c7bd6b83e95"
    ),
    ane_kokoro_voice!(
        "ff_siwis",
        "a35f5675ad08948e326ae75fd0ea16ba5d0042e4f76b5f3d1df77d0a48c54861"
    ),
    ane_kokoro_voice!(
        "hm_omega",
        "b02d9222d9ed00ce26b302173a862c2c93f96cc40b5c422b8d14910b9ff34137"
    ),
    ane_kokoro_voice!(
        "im_nicola",
        "bc578e510d52a96d6940d46f12e96d7b3df00905dbea075113226d100e6e1ab0"
    ),
    ane_kokoro_voice!(
        "jm_kumo",
        "09e959d239724c734d65661f06f14cdabcddfd476bfaaad905a937099ae9e64f"
    ),
    ane_kokoro_voice!(
        "pm_alex",
        "0175c753f59c54e7fd5a995bedef0c5ff2fb67e0043dd3dcb2ae74ec2acbeb2a"
    ),
    // re-pinned (#492): removed the flat `zm_yunjian.bin`
    // (was sha de48a00bdbf3649f07162269a2b6e0513604389bfac8a2e6c75cb34b323ad6fa).
    // zh (Mandarin) voices are NOT staged here — the FluidAudio 0.15.7 `.mandarin`
    // KokoroAne variant fetches its own `ANE-zh/` bundle (nested `voices/<id>.bin`)
    // on first synth, and those ids are numbered (e.g. zm_050), not the
    // onnx-community names. A flat kesha-staged pack would be unused. See
    // `tts::fluid_kokoro` zh-* voices.
];

/// Everything FluidAudio 0.15.7 fetches for itself on a first `kesha say`, so
/// that `kesha install --tts` can put it there instead (#823).
///
/// Without this, `KokoroAneManager.initialize` pulls the 7-stage ANE chain, the
/// shared G2P bundle and the Misaki lexicon at *synthesis* time — a download on
/// a command the user did not think was one, which is what NEVER AUTO-DOWNLOAD
/// exists to prevent. Once these are staged, upstream's presence checks
/// short-circuit before any network call, and `set_offline_mode` turns any gap
/// that remains into a loud error instead of a silent fetch.
///
/// Pinned SHA-256s like every other staged artifact; a rehost or a re-export
/// upstream becomes a deliberate bump (CLAUDE.md MODEL HASHES ARE PINNED).
/// `rel_path` doubles as the remote path under each repo prefix, so a name,
/// path or URL cannot drift independently of the hash.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
macro_rules! ane_en_file {
    ($rel:literal, $sha:literal) => {
        ModelFile {
            rel_path: $rel,
            url: concat!(
                "https://huggingface.co/drakulavich/kokoro-82m-coreml/resolve/ee4de28afe839daa77aa9505a407cbbe46c99fa9/",
                "ANE/",
                $rel
            ),
            sha256: $sha,
        }
    };
}

/// The English (`ANE/`) 7-stage chain, its vocab, and `af_heart`.
///
/// `af_heart` is staged here and NOT among [`ANE_KOKORO_VOICES`]: it belongs to
/// this bundle's required set, so a missing copy makes upstream re-fetch the
/// whole repo. Taking it from the FluidInference bundle's drakulavich copy
/// rather than onnx-community also settles the conflict the old exclusion note
/// guessed at — the two are byte-identical (sha256 d583ccff…), and this is the
/// authoritative copy.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub(super) const ANE_EN_FILES: &[ModelFile] = &[
    ane_en_file!(
        "KokoroAlbert.mlmodelc/analytics/coremldata.bin",
        "14a61873d8759a38b79c93f9021ae865f408f56301209a0168dbfc2283265ccd"
    ),
    ane_en_file!(
        "KokoroAlbert.mlmodelc/coremldata.bin",
        "70b6d2f8429229f6800dda9480341669f7ac0eabf05a82934d8632ab2b4b63a6"
    ),
    ane_en_file!(
        "KokoroAlbert.mlmodelc/metadata.json",
        "fe1d005481f646707a948267ac089dfb2cd2ccea7d5827a14c28587eb4c89930"
    ),
    ane_en_file!(
        "KokoroAlbert.mlmodelc/model.mil",
        "2038154d06a20e399a8ae35ec5c9242702cb23db8dd24dde7679cd53708e4eae"
    ),
    ane_en_file!(
        "KokoroAlbert.mlmodelc/weights/weight.bin",
        "36089a39359b800d3e2c60e5e8ac9217d8f2d1010a8b9273192290e621f1fabc"
    ),
    ane_en_file!(
        "KokoroPostAlbert.mlmodelc/analytics/coremldata.bin",
        "6640044c875505382edbc361cdd56f3f1c30f082953e0f9473a31ae3f71e6c43"
    ),
    ane_en_file!(
        "KokoroPostAlbert.mlmodelc/coremldata.bin",
        "86de3ab0c1e8c6f8842b57bc24695a5099590c49b864e3fa2737b1fb5b15ba3b"
    ),
    ane_en_file!(
        "KokoroPostAlbert.mlmodelc/metadata.json",
        "2e3be1af412a76e340120a01cd04a502666371ada86b1fdaf5a622896e0bf979"
    ),
    ane_en_file!(
        "KokoroPostAlbert.mlmodelc/model.mil",
        "450b73a3b179e1702e7b2210bad008eac20d58b2d6076e3c2de76290a66e5fef"
    ),
    ane_en_file!(
        "KokoroPostAlbert.mlmodelc/weights/weight.bin",
        "e4f300a23cc2e05d38680d9fc94681cc722d445076d1d248f83255122ba091c8"
    ),
    ane_en_file!(
        "KokoroAlignment.mlmodelc/analytics/coremldata.bin",
        "f6074d1039a9151d0f97dc6ec9ee0cd9c7b865f1af646d718ab38b659fa84f3f"
    ),
    ane_en_file!(
        "KokoroAlignment.mlmodelc/coremldata.bin",
        "9a0fb4a536f665a052914d7f17b0e6ac80a3614f702e4be87ac0302c1143a4ea"
    ),
    ane_en_file!(
        "KokoroAlignment.mlmodelc/metadata.json",
        "6f610d23b9f93c7f1a968d6a861efa99725a191de696bf1c3be334ead39b7f00"
    ),
    ane_en_file!(
        "KokoroAlignment.mlmodelc/model.mil",
        "eb3a618bda0cdf95cdffab586ef5c76333d0d0a1dcb881190b3ef414f3421b3e"
    ),
    ane_en_file!(
        "KokoroAlignment.mlmodelc/weights/weight.bin",
        "2e7d69128b59d615fc3d3cf85637a687235fc086b1eb136359adb11a61615f6b"
    ),
    ane_en_file!(
        "KokoroProsody_v2.mlmodelc/analytics/coremldata.bin",
        "804d7d2e9a8fed345cedb57da61bd27fdd95db22a070cfa7d42ccd4f8e80a443"
    ),
    ane_en_file!(
        "KokoroProsody_v2.mlmodelc/coremldata.bin",
        "db8776a4896f690fd254cdb68a4551c168411c9b3fb98219630215bc3c357986"
    ),
    ane_en_file!(
        "KokoroProsody_v2.mlmodelc/model.mil",
        "e6acad9f44d70b1dba0aea6a5d25ee4edf68fe8f2933399ee81f70ace61cbc8b"
    ),
    ane_en_file!(
        "KokoroProsody_v2.mlmodelc/weights/weight.bin",
        "70eea4cd2523992fa1fea840e31ab6f4fdd69c1598e220985a2ae6ea5da1e944"
    ),
    ane_en_file!(
        "KokoroNoise_v2.mlmodelc/analytics/coremldata.bin",
        "53af6bf61482f6002bdb6e3a62f30774cde6e96411aebd888222a34b369f3d04"
    ),
    ane_en_file!(
        "KokoroNoise_v2.mlmodelc/coremldata.bin",
        "9911047f924b41f8b92811c32c50b7c718bd7b0c14842b3bc1b66b9ffe341a19"
    ),
    ane_en_file!(
        "KokoroNoise_v2.mlmodelc/metadata.json",
        "eb3102217532d952479c6f1b04d26d7ac4cdbc59875b6a23e8aae86e5e02c2bc"
    ),
    ane_en_file!(
        "KokoroNoise_v2.mlmodelc/model.mil",
        "60233949d896f15ef38aea19afda558935d7569fa77a3ca4babddd3ffe845a36"
    ),
    ane_en_file!(
        "KokoroNoise_v2.mlmodelc/weights/weight.bin",
        "1102fc2d31dfcfe3de3978a4c78b65202ff8b0a4d55a9304213bd4e8bda66bc2"
    ),
    ane_en_file!(
        "KokoroVocoder.mlmodelc/analytics/coremldata.bin",
        "1cc4f1e6436597c6d458a845570d9d0ace458813ff90f225d08e0e713496b463"
    ),
    ane_en_file!(
        "KokoroVocoder.mlmodelc/coremldata.bin",
        "71bac80d2f2f077fefc0d66cdc39c0faaa96540b3a6149093ef29de01b1f8764"
    ),
    ane_en_file!(
        "KokoroVocoder.mlmodelc/metadata.json",
        "a8e768f151225a52476d35f6ab90805ae00f1f78b83be4ca21327029c800c183"
    ),
    ane_en_file!(
        "KokoroVocoder.mlmodelc/model.mil",
        "52f2febec45094e78a5948a3a47f023be8fc57cfd48cc99e8d4c358a13674ef2"
    ),
    ane_en_file!(
        "KokoroVocoder.mlmodelc/weights/weight.bin",
        "6d1f96eb50218ab687b12d6d862d2ae854c12b7165c3cd9b6b5cef261ef02ff1"
    ),
    ane_en_file!(
        "KokoroVocoder_v2.mlmodelc/analytics/coremldata.bin",
        "adef3747bd00e98eb1835a6d4f5d3255f0e7b8a4fb2c9978fd25f23f164f489b"
    ),
    ane_en_file!(
        "KokoroVocoder_v2.mlmodelc/coremldata.bin",
        "25bfff2648761222286f9030cd961a617ab877e5e46d7d609645db2496c5e447"
    ),
    ane_en_file!(
        "KokoroVocoder_v2.mlmodelc/metadata.json",
        "2e7a96ceb2ed6c639117972069a6cca3bc09580de6dfad23e001cc03f2a63913"
    ),
    ane_en_file!(
        "KokoroVocoder_v2.mlmodelc/model.mil",
        "3553255bc5a7a5236518f1a59d5725e4c79a0189b6121af3e39716febbcc4444"
    ),
    ane_en_file!(
        "KokoroVocoder_v2.mlmodelc/weights/weight.bin",
        "0a923a2f471764073d584ac9eea41b74f6e92ad39a746b3222121a2aed0eb3aa"
    ),
    ane_en_file!(
        "KokoroTail_v2.mlmodelc/analytics/coremldata.bin",
        "a06e4b91c2b8a8be3ff701558a5f1f6484921f948202663fe6df78f248d42222"
    ),
    ane_en_file!(
        "KokoroTail_v2.mlmodelc/coremldata.bin",
        "527271f6df56cc308a5f89374c92108aef7b837ab15f0ba4900d555588dbd905"
    ),
    ane_en_file!(
        "KokoroTail_v2.mlmodelc/metadata.json",
        "7708ecc145eecf8e3ef5ef8979ea7a4f77d04c8da787454c6d9190e5300fc50b"
    ),
    ane_en_file!(
        "KokoroTail_v2.mlmodelc/model.mil",
        "b0b8fd573bac76ba7eb85730eeb25538fc7f1c666ecbf939fd4b3a4ad4495ad7"
    ),
    ane_en_file!(
        "KokoroTail_v2.mlmodelc/weights/weight.bin",
        "8ede31ec20df7d86a124287ac12d13507651e2a693e9d4f35f0e7f92cba422c7"
    ),
    ane_en_file!(
        "vocab.json",
        "8d65b0188b77eafc60751dac42bbac7ab5f5685074af44db91d1877b42dc1d7c"
    ),
    ane_en_file!(
        "af_heart.bin",
        "d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b"
    ),
];

#[cfg(all(system_kokoro, target_arch = "aarch64"))]
macro_rules! kokoro_g2p_file {
    ($rel:literal, $sha:literal) => {
        ModelFile {
            rel_path: $rel,
            url: concat!(
                "https://huggingface.co/drakulavich/kokoro-82m-coreml/resolve/ee4de28afe839daa77aa9505a407cbbe46c99fa9/",
                "",
                $rel
            ),
            sha256: $sha,
        }
    };
}

/// The shared BART G2P bundle plus the Misaki lexicon cache, staged into
/// `<models root>/kokoro`, where FluidAudio's `G2PModel` reads them.
///
/// The lexicon is 10 MB of Misaki weak forms — best-effort upstream, a
/// pronunciation-quality booster rather than a hard dependency, but staging it
/// is what stops it downloading behind the user's back.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub(super) const KOKORO_G2P_FILES: &[ModelFile] = &[
    kokoro_g2p_file!(
        "G2PEncoder.mlmodelc/analytics/coremldata.bin",
        "cf7fbd7e7a65529b2d2bf3941e458a0ab6dff7a298bf48e205a1727c81c26a99"
    ),
    kokoro_g2p_file!(
        "G2PEncoder.mlmodelc/coremldata.bin",
        "0f14d46ca9fd06c68b4717294575b2b99449e67d40b7a2c56f926bf05cd90b11"
    ),
    kokoro_g2p_file!(
        "G2PEncoder.mlmodelc/metadata.json",
        "c8e0cfd7f494ac1b3662ff8f1914b2b45f79ffb2791724cdc0576981996732e1"
    ),
    kokoro_g2p_file!(
        "G2PEncoder.mlmodelc/model.mil",
        "8c617e569f37286b056dad800d862dc145be9a95fa9ed43857bb646ba199d7da"
    ),
    kokoro_g2p_file!(
        "G2PEncoder.mlmodelc/weights/weight.bin",
        "6926bcd2827d21fec82839487b987e06f85fd8a6a5bb896bc4f6062461d014ec"
    ),
    kokoro_g2p_file!(
        "G2PDecoder.mlmodelc/analytics/coremldata.bin",
        "dbf1767747fdc188222d467a45b04608b396c76c71db3abb18a5fb3680ef9827"
    ),
    kokoro_g2p_file!(
        "G2PDecoder.mlmodelc/coremldata.bin",
        "607e960f19b4d9a30317a5a11869fcce84b300a909fcab2cc756c0d98e2dacd9"
    ),
    kokoro_g2p_file!(
        "G2PDecoder.mlmodelc/metadata.json",
        "e54e98484fd60d26f22fd3c4e7fe87b0d92a5d2de1f958cc3c4bb36d4ae06a44"
    ),
    kokoro_g2p_file!(
        "G2PDecoder.mlmodelc/model.mil",
        "fe647c598e0d9454d360b8ee49a59ae57ca147fc5330863ba84ccb90dce482ad"
    ),
    kokoro_g2p_file!(
        "G2PDecoder.mlmodelc/weights/weight.bin",
        "cbaeb4e743359f607ab161af0c6d8a817462fdaec622ee788ef8ef952c5f8214"
    ),
    kokoro_g2p_file!(
        "g2p_vocab.json",
        "295ed64b86c2820cd665b0602ae50c6947c0e82ac643082873e0be87dca282ce"
    ),
    kokoro_g2p_file!(
        "us_lexicon_cache.json",
        "6b36ba313202227d6914ad32cd684a0304bd2757e9ec4158ea7bc36ec40e224e"
    ),
];

#[cfg(all(system_kokoro, target_arch = "aarch64"))]
macro_rules! ane_zh_file {
    ($rel:literal, $sha:literal) => {
        ModelFile {
            rel_path: $rel,
            url: concat!(
                "https://huggingface.co/drakulavich/kokoro-82m-coreml/resolve/ee4de28afe839daa77aa9505a407cbbe46c99fa9/",
                "ANE-zh/",
                $rel
            ),
            sha256: $sha,
        }
    };
}

/// The Mandarin (`ANE-zh/`) chain, staged only when `zh` is requested.
///
/// Carries `g2pw/g2pw.mlmodelc` (159 MB) and `g2pw/vocab.txt`: upstream lists the
/// bundle in `requiredModelsZh`, and `ensureMandarinG2pw` fetches the vocab when
/// it is missing, so both are staged to keep synthesis offline. `ensureModels`
/// checks the whole required set before it will load anything: omit the bundle
/// and Mandarin stops working entirely under offline mode. Staging an empty directory would satisfy that
/// check and then be purged by the next `kesha install`, which repairs
/// `.mlmodelc` bundles missing `model.mil` (#709).
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub(super) const ANE_ZH_FILES: &[ModelFile] = &[
    ane_zh_file!(
        "KokoroAlbert.mlmodelc/analytics/coremldata.bin",
        "e3b66851b7a61e9b2f2fb17a5050a46f5d98acaec46b3822b65c3e509c15c94e"
    ),
    ane_zh_file!(
        "KokoroAlbert.mlmodelc/coremldata.bin",
        "bae8190320b079bc995d69b19c2247c2e66faf5ebefe0cfb99bddf4efa98a86c"
    ),
    ane_zh_file!(
        "KokoroAlbert.mlmodelc/metadata.json",
        "d5fbc004f1b6eb8e15efe4392e702b7d064e704536e1b585e7cd910a62680fd2"
    ),
    ane_zh_file!(
        "KokoroAlbert.mlmodelc/model.mil",
        "3af07f753779fdd7d81cf482098a2a94feda50f677b8ce606c14596c2f44e732"
    ),
    ane_zh_file!(
        "KokoroAlbert.mlmodelc/weights/weight.bin",
        "8c3d8458f357f2e60380de284139af566c6c22e3719bb985524616d0a4f57e5b"
    ),
    ane_zh_file!(
        "KokoroPostAlbert.mlmodelc/analytics/coremldata.bin",
        "9ac50dad158a0dc349a240675d84ad920ae3202f282fc70fb2b833d78eb6829f"
    ),
    ane_zh_file!(
        "KokoroPostAlbert.mlmodelc/coremldata.bin",
        "c9246412170c6118149ccf412efafbb76db5bd47946776a1897b046ca2576f95"
    ),
    ane_zh_file!(
        "KokoroPostAlbert.mlmodelc/metadata.json",
        "fdc356568fef6d2a7a88a31d1934498c9466da48e95822e7176d9ec055b8be5c"
    ),
    ane_zh_file!(
        "KokoroPostAlbert.mlmodelc/model.mil",
        "325c79e75c3f883b575dbef00efd22a9cee523bdd6a556efe5506c505c2a624d"
    ),
    ane_zh_file!(
        "KokoroPostAlbert.mlmodelc/weights/weight.bin",
        "bca73c9f402ccd18052fe8cc418741caa196c3caceeb3637187cdc5d67d8daf7"
    ),
    ane_zh_file!(
        "KokoroAlignment.mlmodelc/analytics/coremldata.bin",
        "7c84c8820e2e6f1b27229db6ce4ec2cc2817c546aa31d2d2f677d35be5445443"
    ),
    ane_zh_file!(
        "KokoroAlignment.mlmodelc/coremldata.bin",
        "8bede89325746a1b540c3350a473ceeaea39a5cea7a641c340e9013655865936"
    ),
    ane_zh_file!(
        "KokoroAlignment.mlmodelc/metadata.json",
        "a1e61d00267f01da2ea32fea44a2c1c04e1a04533b1464bdbc48de03f69e3099"
    ),
    ane_zh_file!(
        "KokoroAlignment.mlmodelc/model.mil",
        "107daf70364aab37665fd29509c3be81a1b046c04a368d780ec43b0afe5b5064"
    ),
    ane_zh_file!(
        "KokoroAlignment.mlmodelc/weights/weight.bin",
        "2e7d69128b59d615fc3d3cf85637a687235fc086b1eb136359adb11a61615f6b"
    ),
    ane_zh_file!(
        "KokoroProsody_v2.mlmodelc/analytics/coremldata.bin",
        "623c7ad069ba684c8d58d545de23e72456d66deeb5ce84c59ae2f70ccbaa37a2"
    ),
    ane_zh_file!(
        "KokoroProsody_v2.mlmodelc/coremldata.bin",
        "ae6eb6035b2e24124753a6fe42a66972723da55630d966def4dc3fc655f3e1ff"
    ),
    ane_zh_file!(
        "KokoroProsody_v2.mlmodelc/model.mil",
        "b44105f7428f17dcb8f0b1544f08b3ce038927610180ad726c3ff5aec693fa7e"
    ),
    ane_zh_file!(
        "KokoroProsody_v2.mlmodelc/weights/weight.bin",
        "9835a7d16162985bbac5cde1ad206b1092e935ffc958146a4d137ab83eeae82f"
    ),
    ane_zh_file!(
        "KokoroNoise_v2.mlmodelc/analytics/coremldata.bin",
        "7eacfc0eb5b0f576ccc38e6ac8c1746e740dab1459cb9a3408542576723cc012"
    ),
    ane_zh_file!(
        "KokoroNoise_v2.mlmodelc/coremldata.bin",
        "3d8f933a62fc1d0b08f97bd776afa61d887bca7c3f93a21b5ff3d92cb88099ee"
    ),
    ane_zh_file!(
        "KokoroNoise_v2.mlmodelc/metadata.json",
        "44e7cab52849d84da4b603e17b2b6ab61ee31f5ea5645b4765b5160942b63afa"
    ),
    ane_zh_file!(
        "KokoroNoise_v2.mlmodelc/model.mil",
        "58b78ba89d89e1e3aacecabd2ad5f504f6eae5ae1796b11b819598452afb1dc3"
    ),
    ane_zh_file!(
        "KokoroNoise_v2.mlmodelc/weights/weight.bin",
        "2bf3f47ba8851668634ae7e28e0df8854c0f56add4177ca38054036a846de24a"
    ),
    ane_zh_file!(
        "KokoroVocoder.mlmodelc/analytics/coremldata.bin",
        "80953c7c1509d2f2d16e822a1a64e173addf98810e34df868c340bd184e10d56"
    ),
    ane_zh_file!(
        "KokoroVocoder.mlmodelc/coremldata.bin",
        "64c49e62863d689ca4482681373e6466cc6cdb02edadd30c5a33ab19dc9e7ab3"
    ),
    ane_zh_file!(
        "KokoroVocoder.mlmodelc/metadata.json",
        "9275b838abe7ca664ecfe3822c9c1f1c116b5ecc992a69f649b1b619243300fc"
    ),
    ane_zh_file!(
        "KokoroVocoder.mlmodelc/model.mil",
        "50da6295d0bebec8bba55bdc07ce15d774b9041c95fd2178c0f601f579e3e965"
    ),
    ane_zh_file!(
        "KokoroVocoder.mlmodelc/weights/weight.bin",
        "daa560673b32e3efce3ca99299d083c42c5844dd8022a8a847c23f2d00b20c6b"
    ),
    ane_zh_file!(
        "KokoroVocoder_v2.mlmodelc/analytics/coremldata.bin",
        "6e71e554b33c99af3c5751b0f37275e5fe824bf255c14c984db4b65882f34d60"
    ),
    ane_zh_file!(
        "KokoroVocoder_v2.mlmodelc/coremldata.bin",
        "b37798b3b5336325c7d4170fcd1b03a652513124a394cd0ed05105f5ba56b2ff"
    ),
    ane_zh_file!(
        "KokoroVocoder_v2.mlmodelc/metadata.json",
        "2e7a96ceb2ed6c639117972069a6cca3bc09580de6dfad23e001cc03f2a63913"
    ),
    ane_zh_file!(
        "KokoroVocoder_v2.mlmodelc/model.mil",
        "693d8ef9b8032c91ed0108b8208dd1bed117f6e7d14712b0c5f6e5158006fa05"
    ),
    ane_zh_file!(
        "KokoroVocoder_v2.mlmodelc/weights/weight.bin",
        "cfbf00f898a9bcb71863f5b4ad264b2483ec3757b401722c2d20e2e7e946e983"
    ),
    ane_zh_file!(
        "KokoroTail_v2.mlmodelc/analytics/coremldata.bin",
        "cbffea509dfcba72fae7a9dc7ae424e19f8af08eabc70360fe30fd7c1de09151"
    ),
    ane_zh_file!(
        "KokoroTail_v2.mlmodelc/coremldata.bin",
        "94e611a84f91c7b135b031a0f978cc47b0edab42912e68a86c3f3e78f9edf6a0"
    ),
    ane_zh_file!(
        "KokoroTail_v2.mlmodelc/metadata.json",
        "d3c8a18ae48455281d614c098658c606174c2f02f594022232d427ac7070c899"
    ),
    ane_zh_file!(
        "KokoroTail_v2.mlmodelc/model.mil",
        "05abf10a8c6fdc77a614948a1d2a8b2374ac71daf2b24aaee077044067fde15f"
    ),
    ane_zh_file!(
        "KokoroTail_v2.mlmodelc/weights/weight.bin",
        "242d455874b12c81bd09919d22cbd3d863242dc7a19b726dfff08142d59f2971"
    ),
    ane_zh_file!(
        "vocab.json",
        "3c4eb3ae5080b67c6ddae731f35e1bad0a3dd7d7afc9c356f906284ae0f9e6f3"
    ),
    ane_zh_file!(
        "voices/zf_001.bin",
        "0a89ec12bb93fb9c74077924daf02568baad64e1f869389f5aaee01a386035f8"
    ),
    // The one Mandarin voice kesha advertises (`zh-zm_050`, the male brand
    // default). Upstream would fetch it through `ensureVoicePack`, which is not
    // covered by offline mode, so staging is the only thing that stops it.
    ane_zh_file!(
        "voices/zm_050.bin",
        "7869f25a5e71ea9b67a1893777e375ac411bdbfb75feff5efe25fad2fc766c8d"
    ),
    ane_zh_file!(
        "g2pw/g2pw.mlmodelc/analytics/coremldata.bin",
        "b5697bf7c53b3ef37aed797c91ba198ff8804fe04858131710644023e62f15c7"
    ),
    ane_zh_file!(
        "g2pw/g2pw.mlmodelc/coremldata.bin",
        "3a4aa20b8e59a846f0946f8213e41e121294866218716c3c670ad0371ef1e06e"
    ),
    ane_zh_file!(
        "g2pw/g2pw.mlmodelc/metadata.json",
        "c938ccdebac94bce1a72dfb0e96eb86caa8b4ec530382e1a530fd164e39b2bbc"
    ),
    ane_zh_file!(
        "g2pw/g2pw.mlmodelc/model.mil",
        "168f7e71f7501c33583ec3fa4c61fe725e42493b73660f8369f5e38328f0388b"
    ),
    ane_zh_file!(
        "g2pw/g2pw.mlmodelc/weights/weight.bin",
        "95b5d709600e2133f8ea5139268ed2b5e539787d37e1f69d8bed37ba2cdc5aaa"
    ),
    // Published at 2568276; FluidAudio 0.18 fetches it in `ensureMandarinG2pw` when absent.
    ane_zh_file!(
        "g2pw/vocab.txt",
        "45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c"
    ),
];

#[cfg(all(system_kokoro, target_arch = "aarch64"))]
macro_rules! ane_zh_asset {
    ($rel:literal, $remote:literal, $sha:literal) => {
        ModelFile {
            rel_path: $rel,
            url: concat!(
                "https://huggingface.co/drakulavich/kokoro-82m-coreml/resolve/ee4de28afe839daa77aa9505a407cbbe46c99fa9/",
                $remote
            ),
            sha256: $sha,
        }
    };
}

/// The Mandarin pinyin dictionaries. Split from [`ANE_ZH_FILES`] because they
/// are the one group whose local path differs from its remote path: upstream
/// publishes them under `ANE-zh/assets/` and reads them from `<repoDir>/g2p/`.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub(super) const ANE_ZH_G2P_ASSETS: &[ModelFile] = &[
    ane_zh_asset!(
        "g2p/pinyin_phrases.bin",
        "ANE-zh/assets/pinyin_phrases.bin",
        "ee86607bd17bee526a2a503c9aa99e87adfe61f336707531ba7eec866f796049"
    ),
    ane_zh_asset!(
        "g2p/pinyin_single.bin",
        "ANE-zh/assets/pinyin_single.bin",
        "6afc4165be18718ab64ca623044ea1dfef30e7b652e59917967bd752b7c9d73f"
    ),
];

/// The jieba HMM tables, staged beside the pinyin dictionaries but kept out of
/// [`ANE_ZH_G2P_ASSETS`] so `missing_kokoro_assets` does not require them: a zh
/// install from before #1453 lacks them and still synthesizes, on FMM.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub(super) const ANE_ZH_HMM_ASSETS: &[ModelFile] = &[
    ane_zh_asset!(
        "g2p/jieba_hmm_emit.bin",
        "ANE-zh/assets/jieba_hmm_emit.bin",
        "40462d336a6cd0b28cf644e1953c5b1f51791f60af8573dbdfbbf2241bc9f8bd"
    ),
    ane_zh_asset!(
        "g2p/jieba_hmm_start.bin",
        "ANE-zh/assets/jieba_hmm_start.bin",
        "2520ce1008bb3803a000998d623b3fdb487a07309426e129567ce4e8dcc9a7c8"
    ),
    ane_zh_asset!(
        "g2p/jieba_hmm_trans.bin",
        "ANE-zh/assets/jieba_hmm_trans.bin",
        "c70b88ddbe0416844bd742861c5d3d339c4356212c477ab9096f74e2209091a7"
    ),
];

/// Map a flat ANE voice-pack basename (`<x><gender>_name.bin`) to its Kokoro
/// language code. The first character of a Kokoro voice id selects language
/// (`a`/`b` = English, `e` = Spanish, etc.); the second is the gender prefix.
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub(super) fn ane_voice_lang(rel_path: &str) -> Option<&'static str> {
    // Kokoro voice files are `<x><gender>_name.bin`; first char picks language.
    match rel_path.chars().next() {
        Some('a') | Some('b') => Some("en"),
        Some('e') => Some("es"),
        Some('f') => Some("fr"),
        Some('h') => Some("hi"),
        Some('i') => Some("it"),
        Some('j') => Some("ja"),
        Some('p') => Some("pt"),
        Some('z') => Some("zh"),
        _ => None,
    }
}

/// Subset of [`ANE_KOKORO_VOICES`] whose language is in `langs`. Drives the
/// language-aware ANE staging so an English-only install skips the es/it/pt/…
/// packs (and a Russian-only install stages nothing here).
#[cfg(all(system_kokoro, target_arch = "aarch64"))]
pub(super) fn ane_voices_for(langs: &[&str]) -> Vec<&'static ModelFile> {
    ANE_KOKORO_VOICES
        .iter()
        .filter(|f| ane_voice_lang(f.rel_path).is_some_and(|l| langs.contains(&l)))
        .collect()
}

#[cfg(feature = "tts")]
macro_rules! gigaedge_file {
    ($rel:literal, $sha:literal) => {
        ModelFile {
            rel_path: concat!("models/gigaedge-ru/", $rel),
            url: concat!(
                "https://huggingface.co/drakulavich/gigaedge-tts-ru/resolve/0b6d567ae88685474b1cac4e4b25c5706f50d8c4/",
                $rel
            ),
            sha256: $sha,
        }
    };
}

/// The GigaEdge Russian voice with the licenses of its parts. The engine reads
/// [`crate::tts::gigaedge::FILES`] of them.
#[cfg(feature = "tts")]
pub(super) const GIGAEDGE_RU_FILES: &[ModelFile] = &[
    gigaedge_file!(
        "LICENSE.txt",
        "d02ed0afc408cb4ed5eb34b233096ad8c3db8b6751cd9385276a6725dbf92925"
    ),
    gigaedge_file!(
        "NOTICE",
        "ce26f710784acbdb6a736ce1dd93ade8bf0c0e8857db6e75bc202287a973d378"
    ),
    gigaedge_file!(
        "config.yaml",
        "5c74d9d21102c541eb1dc945e90c39b8f81b052d6be22beeac76c51f7bc762e8"
    ),
    gigaedge_file!(
        "licenses/Apache-2.0.txt",
        "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
    ),
    gigaedge_file!(
        "licenses/CC-BY-SA-3.0.txt",
        "3f941b3b89cf7b8370ceb83cc76d2120d471b58735d8ca60238a751a48d7f72f"
    ),
    gigaedge_file!(
        "licenses/CC-BY-SA-4.0.txt",
        "28a9529c7d0bb4dc51f4bf5c116a3d16ef247a052f7591466768ddf563fd1cf5"
    ),
    gigaedge_file!(
        "licenses/CC0-1.0.txt",
        "a2010f343487d3f7618affe54f789f5487602331c0a8d03f49e9a7c547cf0499"
    ),
    gigaedge_file!(
        "licenses/CMUdict-BSD.txt",
        "bd4ce8e44170a5f9f481310ca85c51de3c4f851a65e679b40e603b143bd3542a"
    ),
    gigaedge_file!(
        "licenses/Hunspell-ru_RU-Lebedev.txt",
        "262af2f6ad70a61e5ee1332ff44fa8ee50edca819cf33207d8ad6ba6a0c9be52"
    ),
    gigaedge_file!(
        "licenses/RUAccent-MIT.txt",
        "5ccb796d1fa25aeec0cc7d3ada4915963cec3b7cacfa2cb39ce00c65761e7ad6"
    ),
    gigaedge_file!(
        "licenses/Silero-Stress-MIT.txt",
        "2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b"
    ),
    gigaedge_file!(
        "models/bert.onnx",
        "68627e573b85382b287f2763e6c8fc80b57196242edf6e4edbb378e6071155a0"
    ),
    gigaedge_file!(
        "models/bert.onnx.data",
        "bc20ebee4ee82f74f5cb987b483e903cbcf91eb38cb0c3cfacb8e8e48d515a15"
    ),
    gigaedge_file!(
        "models/bert_vocab.txt",
        "3cf7f243ae58831a68c28d641eadfcc108d50b87effb867c4f8cec2be765555b"
    ),
    gigaedge_file!(
        "models/decoder.onnx",
        "5495a89cad4dbfc3f1427215e62432fcdb418808c07df381d27b85008edf4494"
    ),
    gigaedge_file!(
        "models/decoder.onnx.data",
        "006f3a0ddf92bf265b81626c0e3a9e0bced6521f8e22101095feb6e8941feffe"
    ),
    gigaedge_file!(
        "models/flow.onnx",
        "33eece13b99253bea14d7bbba71a28e56c062f6421f798cae809903adde92b8c"
    ),
    gigaedge_file!(
        "models/flow.onnx.data",
        "fd53655455cdd440e3b2f3b50632cd9be9092447a8eadfd84f6cbe3f787803db"
    ),
    gigaedge_file!(
        "models/full_text.onnx",
        "d370aa3c5d84befb1500c32dafdcdbba0f0211384946758cffea3356b68bbf58"
    ),
    gigaedge_file!(
        "models/full_text.onnx.data",
        "6e61847dea9793fbc03a99d5e8548fe804ba94c4274acf079e875707be2bcb67"
    ),
    gigaedge_file!(
        "models/length_regulator.onnx",
        "02f3b08e9da0e6a604b665f10897a3b43636d1c926a24740a1a6f90339bdc579"
    ),
    gigaedge_file!(
        "models/pause_predictor.onnx",
        "bac5d34356427f381745a3db2553f814eb3f60473714595afbbd8d5b581d54ee"
    ),
    gigaedge_file!(
        "models/pause_predictor.onnx.data",
        "5d05351e0c5b1d892433669db84876a77be9b6a1c2d94d0cc153ce10229cb79c"
    ),
    gigaedge_file!(
        "models/question_rules.json",
        "8eee7ad64aea54a89a79e7d50c2280541297b6eddd4a96444c79bd56a7c2f9dc"
    ),
    gigaedge_file!(
        "models/text_qf0.onnx",
        "65b5aaafc335e7f8361452b7b77defd83a47addb19d0368ecb39ddaacc991ea0"
    ),
    gigaedge_file!(
        "models/text_qf0.onnx.data",
        "49cacdd19a16aecb08d31f93ad8c5a4a263541e55a210fd1c8912905f259e652"
    ),
    gigaedge_file!(
        "models/voice.json",
        "8d346e01f2b2d633a777d823eb6515b33a3cb18fb056236d9e5de3dc5c20cee2"
    ),
    gigaedge_file!(
        "text/ru/abbreviations.tsv",
        "ba7db902b727a29d599d8c836f669e69959966128fc9d665a6ebcccb105821df"
    ),
    gigaedge_file!(
        "text/ru/e_to_eh.tsv",
        "dc51ac76b5a5ac186098bd4ddf5ae3eb7b667fa04395c2b5c219a1b3ec582afa"
    ),
    gigaedge_file!(
        "text/ru/english.dict",
        "dd8042bd9009fc6016767485094f45d5ef77c4c1094210e9fe6b0b1f733dfc90"
    ),
    gigaedge_file!(
        "text/ru/government.tsv",
        "ebe7e6ce2cf826c7b149acf185c2627421b77cac44db48a716b5f811638be563"
    ),
    gigaedge_file!(
        "text/ru/homographs.data",
        "c016b0fbb19bed8af91aa29845ef38f6f9ebc76fbf9e0236c973f382c6184088"
    ),
    gigaedge_file!(
        "text/ru/homographs.dict",
        "b674083e5090c7eb438c3fc652e05758dae8014c82d2d116aa2a9633b394796a"
    ),
    gigaedge_file!(
        "text/ru/homographs.onnx",
        "2630bca188ce89f68ed8f00f5311d47012678f86425b667da10ca1bab2385480"
    ),
    gigaedge_file!(
        "text/ru/homographs.tsv",
        "65f60340bb5abdb49f974289b861a0751e4b132b8bc4b265b139af738bf6fb64"
    ),
    gigaedge_file!(
        "text/ru/homographs2.onnx",
        "9d70a7d09ad2ba178ac0f79b890dc89d166bde52aa99f3c312c7ccdbb3337edd"
    ),
    gigaedge_file!(
        "text/ru/homographs2_vocab.txt",
        "95ef80aed7bbe5059f06ac16bde783414895953ef8fe275df28ac380efa79cb3"
    ),
    gigaedge_file!(
        "text/ru/homographs_priors.tsv",
        "e631c1888b24c5fdd9a1ea157e24a66fce379cfd757dd044e726736bd7123a31"
    ),
    gigaedge_file!(
        "text/ru/homographs_variants.tsv",
        "c885c9e76319d2e0f8586090d0a655ccbcf01d4c17a56eff095e37bb5f4f8ae3"
    ),
    gigaedge_file!(
        "text/ru/homographs_vocab.txt",
        "a1b10cb48af9707651b105351defadb289dbc3b9aa0015d2d92a14a532c01208"
    ),
    gigaedge_file!(
        "text/ru/hyphen.tsv",
        "b4fc6f3950f3eb9d447993db8c641cf29e6bc0f2f6f67c25b12829f4121e369d"
    ),
    gigaedge_file!(
        "text/ru/morph.dict",
        "20aa9dcf1d0d7fe0c6df78287933f0bdc577e50e01a021e43823e1bd79a04380"
    ),
    gigaedge_file!(
        "text/ru/no_pause_words.txt",
        "cc3ecb61b44e7f7888eaec2d8ac211544c00309b1434d694b60f1eb334ad343f"
    ),
    gigaedge_file!(
        "text/ru/nouns.tsv",
        "a54833381b15c16ddd799283044e7c7e0f2d822411d8082f0d38100b0a4bd613"
    ),
    gigaedge_file!(
        "text/ru/readings.tsv",
        "96fff4baaea24821363c1c2200bc3e5763df988e4ba48b115e0d06df69445489"
    ),
    gigaedge_file!(
        "text/ru/stress.dict",
        "1d14b20dd8edcc0042021a2337c0a1ba4fdc09a9bac048f0251b01146cd889ee"
    ),
    gigaedge_file!(
        "text/ru/stress.onnx",
        "4e393144e45626f6f1062a0784ef06f921b97321a8e7b87ac2a09a892286500a"
    ),
    gigaedge_file!(
        "text/ru/stress_overrides.tsv",
        "966a4f66f4161c9c766eb66d41471d514e2e3c14315c7ab9c85541cf77618f25"
    ),
    gigaedge_file!(
        "text/ru/stress_vocab.txt",
        "960dc0de656774d4201c694a2af57441d088b577d6d0b47a7e3ebd3b4e169137"
    ),
    gigaedge_file!(
        "text/ru/units.tsv",
        "94e6a5d6d18ea309c6991db86d8cba6a0464f0366c2dfc7421657eef0c87c721"
    ),
    gigaedge_file!(
        "text/ru/words.tsv",
        "6b9b86aa523b2cf3fdd1cf4f6f28327f24a7de5a2d84b387487e04935b4190d3"
    ),
    gigaedge_file!(
        "text/ru/yo.dict",
        "2d7af547e7d30393cb85fee248e75b350638d384bba34a4afdd4880bf430c52e"
    ),
    gigaedge_file!(
        "text/ru/yo_extra.tsv",
        "bd19ab9afeff770a79f33c53e4653705628d111f6a09d4a67ed2698f16aacccc"
    ),
];

#[cfg(test)]
mod manifest_tests {
    use super::*;
    use crate::models::download::{staging_path, verify_sha256, write_verified};
    use std::fs;
    use std::io;
    use std::path::PathBuf;

    fn assert_plan_paths(plan: &serde_json::Value, key: &str, files: &[ModelFile]) {
        let plan_paths = plan[key]
            .as_array()
            .unwrap_or_else(|| panic!("install plan {key} must be an array"))
            .iter()
            .map(|file| {
                file["relPath"]
                    .as_str()
                    .unwrap_or_else(|| panic!("install plan {key} entry needs relPath"))
            })
            .collect::<Vec<_>>();
        let runtime_paths = files.iter().map(|file| file.rel_path).collect::<Vec<_>>();
        assert_eq!(
            plan_paths, runtime_paths,
            "install plan {key} drifted from runtime manifest"
        );
    }

    #[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
    fn assert_plan_path(plan: &serde_json::Value, key: &str, file: &ModelFile) {
        let plan_path = plan[key]["relPath"]
            .as_str()
            .unwrap_or_else(|| panic!("install plan {key} needs relPath"));
        assert_eq!(
            plan_path, file.rel_path,
            "install plan {key} drifted from runtime manifest"
        );
    }

    #[test]
    fn install_plan_model_paths_match_runtime_manifests() {
        let plan: serde_json::Value =
            serde_json::from_str(include_str!("../../../model-plan.json"))
                .expect("model plan JSON must parse");

        #[cfg(not(feature = "coreml"))]
        assert_plan_paths(&plan, "asr", ASR_FILES);
        assert_plan_paths(&plan, "langId", LANG_ID_FILES);
        assert_plan_paths(&plan, "vad", VAD_FILES);

        assert_plan_paths(&plan, "diarize", DIARIZE_FILES);
        assert_plan_paths(&plan, "cohere", COHERE_FILES);
        assert_plan_paths(&plan, "gigaam", GIGAAM_ONNX_FILES);
        assert_plan_paths(&plan, "gigaamCoreml", GIGAAM_COREML_FILES);

        #[cfg(feature = "tts")]
        assert_plan_paths(&plan, "gigaedgeRu", GIGAEDGE_RU_FILES);

        #[cfg(all(system_kokoro, target_arch = "aarch64"))]
        {
            assert_plan_paths(&plan, "aneEn", ANE_EN_FILES);
            assert_plan_paths(&plan, "kokoroG2p", KOKORO_G2P_FILES);
            assert_plan_paths(&plan, "aneVoices", ANE_KOKORO_VOICES);
            assert_plan_paths(&plan, "aneZh", ANE_ZH_FILES);
            assert_plan_paths(
                &plan,
                "aneZhG2p",
                &[ANE_ZH_HMM_ASSETS, ANE_ZH_G2P_ASSETS].concat(),
            );
        }

        #[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
        {
            assert_plan_paths(&plan, "g2pCharsiu", G2P_CHARSIU_FILES);
            assert_plan_path(&plan, "kokoroGraph", &KOKORO_GRAPH);
            assert_plan_path(&plan["kokoroVoices"], "en", &KOKORO_EN_VOICE);
            for lang in ["es", "fr", "it", "pt"] {
                assert_plan_path(
                    &plan["kokoroVoices"],
                    lang,
                    &multilang_voice(lang).expect("known Kokoro language"),
                );
            }
        }
    }

    #[test]
    #[cfg(not(feature = "coreml"))]
    fn asr_manifest_has_expected_files_and_hashes() {
        assert_eq!(ASR_FILES.len(), 4);
        assert!(ASR_FILES.iter().any(|f| f.rel_path.ends_with("/vocab.txt")));
        assert!(ASR_FILES
            .iter()
            .any(|f| f.rel_path.ends_with("/encoder-model.onnx")));
        for f in ASR_FILES {
            assert_eq!(f.sha256.len(), 64, "{:?} sha256 not 64 hex chars", f);
            assert!(
                f.url.starts_with("https://huggingface.co/"),
                "{f:?} url not on huggingface.co — mirror rewrite relies on that prefix"
            );
            assert!(
                f.rel_path.starts_with("models/parakeet-tdt-v3/"),
                "{f:?} rel_path must live under the per-model cache dir"
            );
        }
    }

    #[test]
    #[cfg(not(feature = "coreml"))]
    fn asr_manifest_ships_ultra_weights() {
        let pin = |name: &str| {
            ASR_FILES
                .iter()
                .find(|f| f.rel_path.ends_with(name))
                .map(|f| (f.url, f.sha256))
                .unwrap()
        };
        let ultra = "https://huggingface.co/drakulavich/parakeet-tdt-0.6b-ultra-onnx/resolve";
        assert_eq!(
            pin("/encoder-model.onnx"),
            (
                format!("{ultra}/2358d15a9854003c81547067b9f619c64c2696cd/encoder-model.int8.onnx")
                    .as_str(),
                "8124da5362adb8d340a02c0a7a4d5f02946592401651a3f3e75beb6f245181f1"
            )
        );
        assert_eq!(
            pin("/decoder_joint-model.onnx"),
            (
                format!(
                    "{ultra}/b3c63950364a06a20adaf2916fa3d95e8583c647/decoder_joint-model.onnx"
                )
                .as_str(),
                "87cdaae0a1102f6be1cb2bb45d6a7d4d914b23b764d5fba704a82960f988f958"
            )
        );
    }

    #[test]
    fn the_mac_gigaam_list_is_the_core_ml_copy_and_the_onnx_list_without_its_encoder() {
        let coreml = "https://huggingface.co/drakulavich/gigaam-multilingual-v2-coreml/resolve/e4384996d59ec84d1d786d9dc5c82de3a6bacc1e/";
        let mut from_onnx = Vec::new();
        for f in GIGAAM_COREML_FILES {
            let rel = f
                .rel_path
                .strip_prefix("models/gigaam-multilingual-v2/")
                .unwrap_or_else(|| panic!("{f:?} is outside the GigaAM dir"));
            if f.url.strip_prefix(coreml) == Some(rel) {
                continue;
            }
            let onnx = GIGAAM_ONNX_FILES
                .iter()
                .find(|o| o.rel_path == f.rel_path)
                .unwrap_or_else(|| {
                    panic!("{f:?} is neither in the Core ML copy nor the ONNX list")
                });
            assert_eq!((f.url, f.sha256), (onnx.url, onnx.sha256), "{rel}");
            from_onnx.push(rel);
        }
        assert_eq!(
            from_onnx,
            [
                "gigaam_v4.onnx",
                "multilingual_v2_rnnt_e2e_decoder.int8.onnx",
                "multilingual_v2_rnnt_e2e_joint.int8.onnx",
                "multilingual_v2_rnnt_e2e_vocab.txt",
            ]
        );
        assert_eq!(GIGAAM_COREML_FILES.len(), 25);
        let unique: std::collections::BTreeSet<&str> =
            GIGAAM_COREML_FILES.iter().map(|f| f.rel_path).collect();
        assert_eq!(unique.len(), 25, "a relPath repeats");
    }

    #[test]
    #[cfg(darwin_native)]
    fn the_mac_gigaam_manifest_is_what_the_backend_loads() {
        let pinned: Vec<&str> = GIGAAM_FILES.iter().map(|f| f.rel_path).collect();
        let loaded =
            crate::backend::gigaam::FILES.map(|f| format!("models/gigaam-multilingual-v2/{f}"));
        assert_eq!(pinned[..4], loaded);
        assert_eq!(pinned[4], "models/gigaam-multilingual-v2/languages.f32");
        for stage in 0..5 {
            for part in [
                "analytics/coremldata.bin",
                "coremldata.bin",
                "model.mil",
                "weights/weight.bin",
            ] {
                let path =
                    format!("models/gigaam-multilingual-v2/stage-{stage:02}.mlmodelc/{part}");
                assert!(pinned.contains(&path.as_str()), "{path} is not pinned");
            }
        }
    }

    #[test]
    #[cfg(portable)]
    fn gigaam_manifest_is_what_the_backend_loads() {
        let pinned: Vec<&str> = GIGAAM_FILES.iter().map(|f| f.rel_path).collect();
        let loaded =
            crate::backend::gigaam::FILES.map(|f| format!("models/gigaam-multilingual-v2/{f}"));
        assert_eq!(pinned, loaded);
    }

    #[test]
    fn vad_manifest_has_expected_files_and_hashes() {
        assert_eq!(VAD_FILES.len(), 1);
        let f = &VAD_FILES[0];
        assert!(f.rel_path.ends_with("/silero_vad.onnx"));
        assert_eq!(f.sha256.len(), 64);
        assert!(f
            .url
            .starts_with("https://huggingface.co/drakulavich/silero-vad/"));
    }

    /// Reads the literal `VAR="value"` assignment line for `var`, ignoring comments —
    /// `script.contains(needle)` would pass on a decoy value reassigned in code while the
    /// real one sits in a `# pinned: ...` comment. Requires exactly one such line rather than
    /// taking the first: bash itself resolves a shadowed reassignment to the *last* one, so
    /// "first" matching a decoy and "last" being real would still stage the wrong pin silently.
    fn shell_assignment<'a>(script: &'a str, var: &str) -> &'a str {
        let prefix = format!("{var}=\"");
        let matches: Vec<&str> = script
            .lines()
            .filter_map(|line| line.trim().strip_prefix(prefix.as_str()))
            .filter_map(|rest| rest.strip_suffix('"'))
            .collect();
        assert_eq!(
            matches.len(),
            1,
            "expected exactly one `{prefix}...\"` assignment in download-vad.sh, found {}",
            matches.len()
        );
        matches[0]
    }

    /// The CI staging script carries its own copy of the URL and hash, because a
    /// shell script cannot read a Rust const. Two copies of a pin drift, and the
    /// drift is invisible: CI would keep staging the old weights and the span
    /// goldens would keep passing against a model the engine no longer uses.
    #[test]
    fn ci_download_script_matches_the_pinned_vad_manifest() {
        let script = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("ci/download-vad.sh"),
        )
        .expect("read rust/ci/download-vad.sh");
        let f = &VAD_FILES[0];
        assert_eq!(
            shell_assignment(&script, "URL"),
            f.url,
            "download-vad.sh's URL= assignment does not match the pinned URL"
        );
        assert_eq!(
            shell_assignment(&script, "SHA256"),
            f.sha256,
            "download-vad.sh's SHA256= assignment does not match the pinned sha256"
        );
    }

    // FluidAudio 0.18.7 `ModelNames.CohereTranscribe.requiredModels`, all read from one directory.
    #[test]
    fn cohere_manifest_holds_what_fluidaudio_loads_in_one_dir() {
        let dir = "models/cohere-transcribe-2.0-nano/";
        for f in COHERE_FILES {
            let rel = f
                .rel_path
                .strip_prefix(dir)
                .unwrap_or_else(|| panic!("{f:?} is outside {dir}"));
            assert!(
                rel == "vocab.json"
                    || rel.starts_with("cohere_encoder_v3.mlmodelc/")
                    || rel.starts_with("cohere_decoder_cache_external_v4.mlmodelc/"),
                "{rel} is not a file FluidAudio loads"
            );
        }
        for weights in [
            "cohere_encoder_v3.mlmodelc/weights/weight.bin",
            "cohere_decoder_cache_external_v4.mlmodelc/weights/weight.bin",
            "vocab.json",
        ] {
            assert!(
                COHERE_FILES
                    .iter()
                    .any(|f| f.rel_path == format!("{dir}{weights}")),
                "{weights} missing from COHERE_FILES"
            );
        }
    }

    #[test]
    fn lang_id_manifest_has_expected_files_and_hashes() {
        assert_eq!(LANG_ID_FILES.len(), 3);
        assert!(LANG_ID_FILES
            .iter()
            .any(|f| f.rel_path.ends_with("/labels.json")));
        for f in LANG_ID_FILES {
            assert_eq!(f.sha256.len(), 64);
            assert!(f.url.starts_with("https://huggingface.co/"));
            assert!(f.rel_path.starts_with("models/lang-id-ecapa/"));
        }
    }

    #[test]
    fn verify_sha256_matches_and_mismatches() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let tmp = dir.path().join("kesha-sha256-test.bin");
        fs::write(&tmp, b"hello world")?;
        // `echo -n 'hello world' | shasum -a 256`
        let expected = "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9";
        assert!(verify_sha256(&tmp, expected)?);
        assert!(!verify_sha256(&tmp, &"0".repeat(64))?);
        // Uppercase hashes in the manifest would still match (case-insensitive).
        assert!(verify_sha256(&tmp, &expected.to_uppercase())?);
        Ok(())
    }

    // `echo -n 'hello world' | shasum -a 256`
    const HELLO_SHA: &str = "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9";

    struct FailingReader {
        served: bool,
    }

    impl io::Read for FailingReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.served {
                Err(io::Error::other("connection reset mid-stream"))
            } else {
                self.served = true;
                buf[..5].copy_from_slice(b"hello");
                Ok(5)
            }
        }
    }

    fn write_verified_target(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "kesha-write-verified-{name}-{}",
            std::process::id()
        ))
    }

    #[test]
    fn write_verified_places_good_bytes_at_target() -> Result<()> {
        let target = write_verified_target("ok.bin");
        write_verified(&mut &b"hello world"[..], &target, "ok.bin", HELLO_SHA, None)?;
        assert_eq!(fs::read(&target)?, b"hello world");
        let _ = fs::remove_file(&target);
        Ok(())
    }

    // Runs on the windows-latest CI leg too, pinning that the final rename
    // replaces an existing destination there (MOVEFILE_REPLACE_EXISTING).
    #[test]
    fn write_verified_replaces_existing_target() -> Result<()> {
        let target = write_verified_target("replace.bin");
        fs::write(&target, b"previous verified weights")?;
        write_verified(
            &mut &b"hello world"[..],
            &target,
            "replace.bin",
            HELLO_SHA,
            None,
        )?;
        assert_eq!(fs::read(&target)?, b"hello world");
        assert!(!staging_path(&target).exists());
        let _ = fs::remove_file(&target);
        Ok(())
    }

    #[test]
    fn write_verified_leaves_nothing_on_hash_mismatch() {
        let target = write_verified_target("mismatch.bin");
        let err = write_verified(
            &mut &b"tampered bytes"[..],
            &target,
            "mismatch.bin",
            HELLO_SHA,
            None,
        )
        .expect_err("wrong hash must fail");
        assert!(err.to_string().contains("sha256 mismatch"), "{err}");
        assert!(!target.exists());
        assert!(!staging_path(&target).exists());
    }

    #[test]
    fn write_verified_failure_leaves_existing_target_untouched() -> Result<()> {
        let target = write_verified_target("refresh.bin");
        fs::write(&target, b"previously verified weights")?;
        let err = write_verified(
            &mut FailingReader { served: false },
            &target,
            "refresh.bin",
            HELLO_SHA,
            None,
        )
        .expect_err("mid-stream read error must fail");
        assert!(err.to_string().contains("refresh.bin"), "{err}");
        assert_eq!(
            fs::read(&target)?,
            b"previously verified weights",
            "a failed refresh must not lose the working install"
        );
        assert!(!staging_path(&target).exists());
        let _ = fs::remove_file(&target);
        Ok(())
    }

    /// Every `huggingface.co` URL must resolve a 40-hex commit, never a mutable
    /// ref like `main` — upstream republishing under `main` silently invalidates
    /// every hash pinned against it in one shot (#1093).
    fn assert_pins_immutable_revision(f: &ModelFile) {
        let Some(rest) = f.url.strip_prefix("https://huggingface.co/") else {
            return;
        };
        let Some((_, after_resolve)) = rest.split_once("/resolve/") else {
            panic!("{f:?} huggingface.co url has no /resolve/<ref>/ segment");
        };
        let ref_segment = after_resolve.split('/').next().unwrap_or("");
        assert!(
            ref_segment.len() == 40 && ref_segment.chars().all(|c| c.is_ascii_hexdigit()),
            "{f:?} pins mutable ref {ref_segment:?} instead of a 40-hex commit — an \
             upstream republish under it breaks every hash already pinned against it (#1093)"
        );
    }

    #[test]
    fn every_huggingface_url_pins_an_immutable_revision() {
        #[cfg(not(feature = "coreml"))]
        for f in ASR_FILES {
            assert_pins_immutable_revision(f);
        }
        for f in DIARIZE_FILES {
            assert_pins_immutable_revision(f);
        }
        for f in COHERE_FILES {
            assert_pins_immutable_revision(f);
        }
        for f in [GIGAAM_ONNX_FILES, GIGAAM_COREML_FILES].concat() {
            assert_pins_immutable_revision(&f);
        }
        for f in LANG_ID_FILES {
            assert_pins_immutable_revision(f);
        }
        #[cfg(feature = "tts")]
        for f in GIGAEDGE_RU_FILES {
            assert_pins_immutable_revision(f);
        }
        #[cfg(all(feature = "tts", not(all(system_kokoro, target_arch = "aarch64"))))]
        {
            for f in G2P_CHARSIU_FILES {
                assert_pins_immutable_revision(f);
            }
            assert_pins_immutable_revision(&KOKORO_EN_VOICE);
            for lang in ["es", "fr", "it", "pt"] {
                assert_pins_immutable_revision(
                    &multilang_voice(lang).expect("known Kokoro language"),
                );
            }
        }
        #[cfg(all(system_kokoro, target_arch = "aarch64"))]
        {
            for f in ANE_KOKORO_VOICES {
                assert_pins_immutable_revision(f);
            }
            for manifest in [
                ANE_EN_FILES,
                ANE_ZH_FILES,
                ANE_ZH_G2P_ASSETS,
                ANE_ZH_HMM_ASSETS,
                KOKORO_G2P_FILES,
            ] {
                for f in manifest {
                    assert_pins_immutable_revision(f);
                }
            }
        }
    }
}

#[cfg(all(test, feature = "tts"))]
mod tts_tests {
    use super::*;
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    use std::path::Path;

    #[test]
    fn the_russian_voice_is_pinned_whole_at_one_revision() {
        assert_eq!(GIGAEDGE_RU_FILES.len(), 53);
        for f in GIGAEDGE_RU_FILES {
            let rel = f.rel_path.strip_prefix("models/gigaedge-ru/").unwrap();
            assert_eq!(
                f.url,
                format!("https://huggingface.co/drakulavich/gigaedge-tts-ru/resolve/0b6d567ae88685474b1cac4e4b25c5706f50d8c4/{rel}")
            );
            assert_eq!(f.sha256.len(), 64, "{rel}");
        }
    }

    #[test]
    fn every_file_the_russian_voice_reads_is_pinned() {
        for file in crate::tts::gigaedge::FILES {
            assert!(
                GIGAEDGE_RU_FILES
                    .iter()
                    .any(|f| f.rel_path == format!("models/gigaedge-ru/{file}")),
                "{file} is not pinned"
            );
        }
    }

    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    #[test]
    fn ane_kokoro_voices_shape_and_male_default() {
        // Pins must stay 64 hex chars on huggingface.co so the mirror rewrite
        // and hash gate keep working; rel_path is a flat `<voice>.bin` because
        // it lands directly in the ANE cache dir.
        assert!(!ANE_KOKORO_VOICES.is_empty());
        let names: std::collections::HashSet<&str> =
            ANE_KOKORO_VOICES.iter().map(|f| f.rel_path).collect();
        // The male brand default must be staged (CLAUDE.md DEFAULT TTS VOICES).
        assert!(
            names.contains("am_michael.bin"),
            "missing male default pack"
        );
        for f in ANE_KOKORO_VOICES {
            assert_eq!(f.sha256.len(), 64, "{:?} sha256 not 64 hex chars", f);
            assert!(
                f.url.starts_with("https://huggingface.co/"),
                "{f:?} url not on huggingface.co — mirror rewrite relies on that prefix"
            );
            assert!(
                f.rel_path.ends_with(".bin") && !f.rel_path.contains('/'),
                "{f:?} rel_path must be a flat <voice>.bin for the ANE cache"
            );
        }
        // Every FluidAudio Kokoro voice kesha advertises must have a staged
        // pack, or `--voice <lang>-<x>` resolves and then reaches for the
        // network under a flag that forbids it. Three manifests can supply one:
        // the English catalog here, the ANE bundle's own `af_heart`, and the
        // Mandarin bundle's nested `voices/`.
        let staged_anywhere = |bare: &str| {
            names.contains(format!("{bare}.bin").as_str())
                || ANE_EN_FILES
                    .iter()
                    .any(|f| f.rel_path == format!("{bare}.bin"))
                || ANE_ZH_FILES
                    .iter()
                    .any(|f| f.rel_path == format!("voices/{bare}.bin"))
        };
        for v in crate::tts::fluid_kokoro::available_voice_ids() {
            let bare = v
                .split_once('-')
                .map(|(_, bare)| bare)
                .unwrap_or(v.as_str());
            assert!(staged_anywhere(bare), "advertised voice {v} is not staged");
        }
    }

    /// Every file `KokoroAneManager.initialize` requires has to be in one of the
    /// staging manifests, or offline mode turns a working install into an error
    /// (#823). Names come from upstream's `ModelNames.KokoroAne` /
    /// `ModelNames.G2P`; a pin bump that renames a stage fails here.
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    #[test]
    fn staged_manifests_cover_what_fluidaudio_requires() {
        const CHAIN: [&str; 8] = [
            "KokoroAlbert.mlmodelc",
            "KokoroPostAlbert.mlmodelc",
            "KokoroAlignment.mlmodelc",
            "KokoroProsody_v2.mlmodelc",
            "KokoroNoise_v2.mlmodelc",
            "KokoroVocoder.mlmodelc",
            "KokoroVocoder_v2.mlmodelc",
            "KokoroTail_v2.mlmodelc",
        ];
        // A CoreML ML Program bundle is only loadable with all five of these;
        // `model.mil` missing is exactly the half-fetch #709 was about.
        const PARTS: [&str; 5] = [
            "analytics/coremldata.bin",
            "coremldata.bin",
            "metadata.json",
            "model.mil",
            "weights/weight.bin",
        ];
        let has = |m: &[ModelFile], p: &str| m.iter().any(|f| f.rel_path == p);

        for bundle in CHAIN {
            // Upstream publishes KokoroProsody_v2 without metadata.json.
            for part in PARTS
                .iter()
                .filter(|p| !(bundle == "KokoroProsody_v2.mlmodelc" && **p == "metadata.json"))
            {
                let rel = format!("{bundle}/{part}");
                assert!(has(ANE_EN_FILES, &rel), "English chain is missing {rel}");
                assert!(has(ANE_ZH_FILES, &rel), "Mandarin chain is missing {rel}");
            }
        }
        for required in ["vocab.json", "af_heart.bin"] {
            assert!(
                has(ANE_EN_FILES, required),
                "English set is missing {required}"
            );
        }
        for required in ["vocab.json", "voices/zf_001.bin"] {
            assert!(
                has(ANE_ZH_FILES, required),
                "Mandarin set is missing {required}"
            );
        }
        for part in PARTS {
            assert!(
                has(ANE_ZH_FILES, &format!("g2pw/g2pw.mlmodelc/{part}")),
                "requiredModelsZh lists g2pw.mlmodelc, so it must be staged whole"
            );
        }
        assert!(
            has(ANE_ZH_FILES, "g2pw/vocab.txt"),
            "ensureMandarinG2pw fetches g2pw/vocab.txt at synthesis unless it is staged"
        );
        for required in [
            "G2PEncoder.mlmodelc/model.mil",
            "G2PDecoder.mlmodelc/model.mil",
            "g2p_vocab.json",
            "us_lexicon_cache.json",
        ] {
            assert!(
                has(KOKORO_G2P_FILES, required),
                "G2P set is missing {required}"
            );
        }
        for required in ["g2p/pinyin_phrases.bin", "g2p/pinyin_single.bin"] {
            assert!(
                has(ANE_ZH_G2P_ASSETS, required),
                "Mandarin G2P is missing {required}"
            );
        }
        for required in [
            "g2p/jieba_hmm_emit.bin",
            "g2p/jieba_hmm_start.bin",
            "g2p/jieba_hmm_trans.bin",
        ] {
            assert!(
                has(ANE_ZH_HMM_ASSETS, required),
                "Mandarin HMM set is missing {required}"
            );
        }
    }

    /// Same pin discipline the rest of the manifest gets: 64 hex chars, on
    /// huggingface.co so `KESHA_MODEL_MIRROR` can rewrite it, and a relative
    /// path that stays inside the directory it is staged into.
    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    #[test]
    fn staged_manifests_are_pinned_and_contained() {
        for manifest in [
            ANE_EN_FILES,
            ANE_ZH_FILES,
            ANE_ZH_G2P_ASSETS,
            ANE_ZH_HMM_ASSETS,
            KOKORO_G2P_FILES,
        ] {
            assert!(!manifest.is_empty());
            for f in manifest {
                assert_eq!(f.sha256.len(), 64, "{f:?} sha256 not 64 hex chars");
                assert!(
                    f.sha256.chars().all(|c| c.is_ascii_hexdigit()),
                    "{f:?} sha256 is not hex"
                );
                assert!(
                    f.url.starts_with(
                        "https://huggingface.co/drakulavich/kokoro-82m-coreml/resolve/ee4de28afe839daa77aa9505a407cbbe46c99fa9/"
                    ),
                    "{f:?} must come from the drakulavich copy of the FluidInference repo FluidAudio uses"
                );
                let rel = Path::new(f.rel_path);
                assert!(
                    rel.is_relative()
                        && !rel
                            .components()
                            .any(|c| matches!(c, std::path::Component::ParentDir)),
                    "{f:?} rel_path must stay inside its staging directory"
                );
            }
        }
    }

    #[test]
    fn tts_languages_includes_en_and_ru_everywhere() {
        let langs = tts_languages();
        assert!(langs.contains(&"en"), "en missing: {langs:?}");
        assert!(langs.contains(&"ru"), "ru missing: {langs:?}");
        for l in ["es", "fr", "it", "pt"] {
            assert!(langs.contains(&l), "{l} missing: {langs:?}");
        }
    }

    #[test]
    fn tts_languages_gates_ane_only_langs() {
        let langs = tts_languages();
        let ane_only = ["hi", "ja", "zh"];
        #[cfg(all(system_kokoro, target_arch = "aarch64"))]
        for l in ane_only {
            assert!(
                langs.contains(&l),
                "{l} should be present on system_kokoro build"
            );
        }
        #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
        for l in ane_only {
            assert!(
                !langs.contains(&l),
                "{l} must NOT be present on the ONNX build"
            );
        }
    }

    #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
    #[test]
    fn kokoro_manifest_for_selects_per_language() {
        let ends = |m: &[ModelFile], suffix: &str| m.iter().any(|f| f.rel_path.ends_with(suffix));

        let en = kokoro_manifest_for(&["en"]);
        assert!(ends(&en, "model.onnx"));
        assert!(ends(&en, "am_michael.bin"));
        assert!(
            !en.iter().any(|f| f.rel_path.contains("g2p")),
            "en must not pull g2p"
        );

        let es = kokoro_manifest_for(&["es"]);
        assert!(ends(&es, "model.onnx"));
        assert!(ends(&es, "em_alex.bin"));
        assert!(
            es.iter().any(|f| f.rel_path.contains("g2p")),
            "es needs g2p"
        );
        assert!(!ends(&es, "am_michael.bin"));

        let both = kokoro_manifest_for(&["en", "es"]);
        assert_eq!(
            both.iter()
                .filter(|f| f.rel_path.ends_with("kokoro-82m/model.onnx"))
                .count(),
            1,
            "Kokoro graph must appear exactly once even when both en and es are selected"
        );
        assert!(ends(&both, "am_michael.bin") && ends(&both, "em_alex.bin"));

        assert!(kokoro_manifest_for(&["ru"]).is_empty());
    }

    #[cfg(all(system_kokoro, target_arch = "aarch64"))]
    #[test]
    fn ane_voices_for_filters_by_language_prefix() {
        let names = |langs: &[&str]| {
            ane_voices_for(langs)
                .iter()
                .map(|f| f.rel_path.to_string())
                .collect::<Vec<_>>()
        };
        let en = names(&["en"]);
        assert!(en.iter().any(|n| n.starts_with("am_")));
        assert!(en
            .iter()
            .all(|n| n.starts_with("am_") || n.starts_with("af_") || n.starts_with("bm_")));
        let es = names(&["es"]);
        assert!(!es.is_empty() && es.iter().all(|n| n.starts_with("e")));
        // af_alloy IS in ANE_KOKORO_VOICES and is en-prefixed — the filter must return it for "en".
        assert!(names(&["en"]).iter().any(|n| n == "af_alloy.bin"));
    }

    #[test]
    fn validate_tts_langs_accepts_known_rejects_unknown() {
        assert!(validate_tts_langs(&["en"]).is_ok());
        let err = validate_tts_langs(&["en", "klingon"])
            .unwrap_err()
            .to_string();
        assert!(err.contains("klingon"), "err names the bad code: {err}");
        #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
        {
            let err = validate_tts_langs(&["ja"]).unwrap_err().to_string();
            assert!(err.contains("ja"), "ja unavailable on ONNX build: {err}");
        }
    }
}
