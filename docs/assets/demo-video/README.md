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
`strip all -n 32 -o strip.png`, `frame Russian@3s`, `inspect --pops`.

Then build the WebP the README shows. This ffmpeg has no libwebp encoder, so the frames go
through the libwebp tools; `-d 83` is the frame delay in ms at 12 fps, and img2webp reads
frame options only before the frames they apply to:

```bash
FRAMES=$(mktemp -d)
ffmpeg -i ../demo.mp4 -vf "fps=12" "$FRAMES/f%04d.png"
img2webp -loop 0 -lossy -q 70 -d 83 "$FRAMES"/f*.png -o ../demo.webp
```

Budgets: both files stay under the 1 MiB that `bun run check:file-sizes` allows, the video
under 30 seconds. At `-q 70` the WebP is about 1 030 000 bytes, so an edit that adds motion
can push it over: check the size after each render. The encoder settings in `src/main.rs`
keep the mp4 to one keyframe, because each keyframe repaints the whole picture and the WebP
then stores that frame whole.

## Data

Every word, timestamp and model name on screen is read from `data/` at build time, and the
sound waves are drawn from the audio files themselves. Nothing on screen is typed by hand
except the commands, the file name `hello.flac` and the end card.

The data was made on 2026-12-20 on an Apple M5 Max with the CLI from this repository at
`f0a5eedb` (`kesha --version`: `2.11.0`) and the CoreML engine 2.10.0
(`kesha-engine --version`), from the repository root:

```bash
kesha --json --timestamps tests/fixtures/benchmark-en/01-check-email.ogg > en.json
kesha --json --timestamps tests/fixtures/benchmark/09-ptitsy-kak-dinozavry.ogg > ru.json
kesha-engine transcribe --json --asr auto -- tests/fixtures/benchmark/09-ptitsy-kak-dinozavry.ogg 2> ru.engine-events.jsonl
kesha say "Hi, I am Kesha. Nice to meet you." --out hello.flac
```

`kesha` was `bun run bin/kesha.js`; `kesha-engine` is the binary `kesha install` placed in
`~/.cache/kesha/engine/bin/`. The JSON the CLI prints does not name the speech model, so the
model badge comes from the `asr` event the engine writes on stderr for the same file.

## Media

`media/` holds what the binary embeds. The two voice messages and `logo.png` are symbolic
links to `tests/fixtures/` and `docs/assets/logo.png`, so the audio is not committed twice.
`hello.flac` is the `kesha say` output above. The fonts are IBM Plex Sans and IBM Plex Mono
(Plex Sans has the Cyrillic the Russian transcript needs), under the SIL Open Font License
in `OFL.txt`.
