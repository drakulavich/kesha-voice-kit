#[cfg(all(
    not(test),
    feature = "dynamic-linking",
    any(target_os = "macos", target_os = "linux"), not(target_feature = "crt-static"),
))]
use fframes_dylib as _;
use fframes::{EncoderOptions, RenderOptions, StaticMediaProvider, cli};
use fframes_skia_renderer::{
    SkiaFFramesRenderer, SkiaPipelineConcurrencyPolicy, SkiaPipelineConfig,
    metal::SkiaMetalCtx,
};
use kesha_demo::{ KeshaDemoMedia, KeshaDemoVideo, HEIGHT, WIDTH };
use std::process::ExitCode;

fn main() -> ExitCode {
    let media = KeshaDemoMedia::prepare().expect("media");
    let video = KeshaDemoVideo::new(&media);
    let gpu = SkiaMetalCtx::new(WIDTH, HEIGHT).expect("GPU context");

    cli::new(
        &video,
        RenderOptions {
            media: Some(&media),
            video_encoder_options: EncoderOptions {
                preferred_encoder: Some("libx264"),
                codec_params: Some(&[("crf", "20"), ("preset", "slow"), ("tune", "animation")]),
                // One keyframe: each keyframe repaints the frame, which the WebP stores whole.
                gop_size: 999,
                segment_frames: Some(999),
                ..Default::default()
            },
            audio_encoder_options: EncoderOptions { codec_params: Some(&[("b", "64k")]), ..Default::default() },
            ..Default::default()
        },
    )
    .backend(
        SkiaFFramesRenderer::new_metal(
            &gpu,
            SkiaPipelineConfig {
                concurrency_policy: SkiaPipelineConcurrencyPolicy::MaxPerformance,
                ..Default::default()
            },
        )
        .expect("skia renderer"),
    )
    .preview(fframes_native_player::cli_preview)
    .run()
}
