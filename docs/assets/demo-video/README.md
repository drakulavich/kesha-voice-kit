# README demo video

The animation at the top of the repository README (`docs/assets/demo.webp`, made from
`docs/assets/demo.mp4`) is this [fframes](https://github.com/dmtrKovalenko/fframes) 1.5.0
crate. It sits outside the Rust workspace in `rust/` and outside CI.

## Render

On an Apple Silicon Mac with Rust and the libraries fframes builds against
(`brew install pkg-config ffmpeg x264 x265 opus nasm ninja webp`), from this directory:

```bash
cargo run --release -- render -o ../demo.mp4
```

The same binary checks the video without encoding it: `cargo run --release -- timeline`,
`cargo run --release -- strip all -n 32 -o strip.png`,
`cargo run --release -- frame LanguagesScene@3s` and `cargo run --release -- inspect --pops`.

Then build the WebP the README shows. This ffmpeg has no libwebp encoder, so the frames go
through the libwebp tools, scaled to 1280 px wide (the README shows it 800 wide); `-d 83` is
the frame delay in ms at 12 fps, and img2webp reads frame options only before the frames they
apply to:

```bash
FRAMES=$(mktemp -d)
ffmpeg -i ../demo.mp4 -vf "fps=12,scale=1280:-1:flags=lanczos" "$FRAMES/f%04d.png"
img2webp -loop 0 -lossy -q 70 -d 83 "$FRAMES"/f*.png -o ../demo.webp
```

Budgets: both files stay under the 1 MiB that `bun run check:file-sizes` allows, the video
under 30 seconds. The WebP is about 980 000 bytes; at 1600 px it was 1 250 000, so an edit
that adds motion can push it over: check the size after each render. The encoder settings in
`src/main.rs` keep the mp4 to one keyframe, and the scenes leave on a cut, because a keyframe
or a fade repaints the whole picture and the WebP then stores that frame whole.

## Data

Every transcript and timestamp on screen is read from `data/` at build time, and the sound
waves are drawn from the audio files themselves. The voice scenes play kesha's timestamps
twice as fast as the recordings (`SPEED` in `src/lib.rs`), so the words keep their order and
spacing at half the duration. The Japanese result carries no word timestamps (Cohere
Transcribe reports one segment), so each of its sentences appears with the whole segment.

The rest is quoted: "25 languages", its fine print and "9 languages" from the repository
README, and the agent snippets from `docs/openclaw.md` and `docs/hermes.md`, shortened with
`…` where a line was cut but otherwise as written there.

The data was made on 2026-12-20 on an Apple M5 Max with the CLI from this repository at
`f0a5eedb` (`kesha --version`: `2.11.0`) and the CoreML engine 2.10.0
(`kesha-engine --version`), from the repository root:

```bash
kesha --json --timestamps tests/fixtures/benchmark-en/01-check-email.ogg > en.json
kesha --json --timestamps tests/fixtures/benchmark/09-ptitsy-kak-dinozavry.ogg > ru.json
kesha --json --timestamps rust/tests/fixtures/cohere-ja-kyoko.wav > ja.json
kesha say "On it, checking the deployment now." --out reply.flac
```

`kesha` was `bun run bin/kesha.js`. The Japanese file needs Cohere Transcribe, installed with
`kesha install --cohere --engine-version 2.10.0`.

## Media

`media/` holds what the binary embeds. The three voice messages and `logo.png` are symbolic
links to `tests/fixtures/`, `rust/tests/fixtures/` and `docs/assets/logo.png`, so the audio
is not committed twice. `reply.flac` is the `kesha say` output above.

The fonts are under the SIL Open Font License: IBM Plex Sans (with the Cyrillic the Russian
transcript needs) and IBM Plex Mono in `OFL.txt`, and two subsets, so each file stays small:
`IBMPlexSansJP-SemiBold-subset.ttf` holds only the glyphs of the Japanese transcript, and
`NotoEmoji-parrot-subset.ttf` only 🦜 for the OpenClaw echo (licence in
`OFL-NotoEmoji.txt`). They were made with fonttools 4.60.1:

```bash
pyftsubset IBMPlexSansJP-SemiBold.ttf --text="今日は良い天気ですね。午後から会議があります。" \
  --layout-features='*' --output-file=IBMPlexSansJP-SemiBold-subset.ttf
fonttools varLib.instancer 'NotoEmoji[wght].ttf' wght=500 -o NotoEmoji-Medium.ttf
pyftsubset NotoEmoji-Medium.ttf --unicodes=U+1F99C --output-file=NotoEmoji-parrot-subset.ttf
```

The sources are `IBMPlexSansJP-SemiBold.ttf` from the `@ibm/plex-sans-jp@3.0.0` release of
IBM/plex and `ofl/notoemoji/NotoEmoji[wght].ttf` from google/fonts. A new Japanese line needs
a new subset.
