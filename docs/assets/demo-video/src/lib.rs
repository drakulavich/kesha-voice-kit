use fframes::{
    AnimateRuntimeInput, AudioMap, Color, Duration, FFramesContext, FontQuery, Frame, Overlap,
    Scene, Scenes, Svgr, Transform, Video,
    animation::{AnimationRuntime, Easing},
    include_media_dir,
};
use serde::Deserialize;
use std::sync::{LazyLock, OnceLock};

include_media_dir!(pub struct KeshaDemoMedia, "media");

pub const WIDTH: usize = 1600;
pub const HEIGHT: usize = 900;

const PAPER: &str = "#f3ecdc";
const PAPER_DEEP: &str = "#e6dcc4";
const INK: &str = "#1d1b18";
const MUTED: &str = "#6f675b";
const RED: &str = "#d63a2b";
const YELLOW: &str = "#f2c12e";

const SANS: &str = "IBM Plex Sans";
const SANS_JP: &str = "IBM Plex Sans JP SmBld";
const MONO: &str = "IBM Plex Mono";
const EMOJI: &str = "Noto Emoji";
/// IBM Plex Mono advances every glyph by 600 of its 1000 units per em.
const MONO_ADVANCE: f32 = 0.6;

const LEFT: f32 = 160.0;
const INSTALL: &str = "bun add -g kesha-cli";

/// Each scene plays kesha's timestamps this many times faster than the recording.
const SPEED: f32 = 2.0;

/// Each scene after the first starts this long before the previous one ends.
const OVERLAP: f32 = 0.3;
const STT_SECONDS: f32 = 5.0;
const LANG_SECONDS: f32 = 6.8;
const AGENT_SECONDS: f32 = 5.6;
const SAY_SECONDS: f32 = 5.0;
const END_SECONDS: f32 = 3.2;
const LANG_START: f32 = STT_SECONDS - OVERLAP;
const AGENT_START: f32 = LANG_START + LANG_SECONDS;
const SAY_START: f32 = AGENT_START + AGENT_SECONDS;
const END_START: f32 = SAY_START + SAY_SECONDS;

const STT_PLAY: f32 = 0.6;
const RU_PLAY: f32 = 0.6;
const JA_ENTER: f32 = 3.4;
const JA_PLAY: f32 = 3.9;
const SAY_SWEEP: f32 = 0.9;

const SAY_TEXT: &str = "On it, checking the deployment now.";
const SAY_FILE: &str = "reply.flac";
const EN_AUDIO: &str = "01-check-email.ogg";
const RU_AUDIO: &str = "09-ptitsy-kak-dinozavry.ogg";
const JA_AUDIO: &str = "cohere-ja-kyoko.wav";

static FADE: LazyLock<AnimationRuntime> = LazyLock::new(|| AnimationRuntime::new(0.18, &Easing::EaseOut));
static SPRING: LazyLock<AnimationRuntime> = LazyLock::new(|| {
    AnimationRuntime::new(1.0, &Easing::Spring { mass: 1.0, stiffness: 300.0, damping: 26.0 })
});

fn fade_in(frame: &Frame, on_second: f32) -> f32 {
    frame.animate_runtime(AnimateRuntimeInput { on_second, from: 0.0, to: 1.0, animation_runtime: &FADE })
}

fn rise(frame: &Frame, on_second: f32, from: f32) -> f32 {
    frame.animate_runtime(AnimateRuntimeInput { on_second, from, to: 0.0, animation_runtime: &SPRING })
}

/// Scenes leave on a cut: a fade repaints the whole frame, which the WebP then stores whole.
fn leave(t: f32, at: f32) -> f32 {
    if t >= at { 1.0 } else { 0.0 }
}

#[derive(Deserialize)]
struct KeshaResult {
    segments: Vec<KeshaSegment>,
}

#[derive(Deserialize)]
struct KeshaSegment {
    start: f32,
    end: f32,
    text: String,
    #[serde(default)]
    words: Vec<KeshaWord>,
}

#[derive(Deserialize)]
struct KeshaWord {
    word: String,
    start: f32,
    end: f32,
}

struct Timed {
    text: String,
    start: f32,
    end: f32,
    line_break: bool,
}

/// Without word timestamps (Cohere), each sentence takes the whole segment's span.
fn transcript(json: &str) -> Vec<Timed> {
    let results: Vec<KeshaResult> = serde_json::from_str(json).expect("kesha --json output");
    let mut out = Vec::new();
    for segment in results.into_iter().flat_map(|r| r.segments) {
        if segment.words.is_empty() {
            for sentence in segment.text.split_inclusive('。') {
                out.push(Timed { text: sentence.to_owned(), start: segment.start, end: segment.end, line_break: true });
            }
        } else {
            out.extend(segment.words.into_iter().map(|w| Timed { text: w.word, start: w.start, end: w.end, line_break: false }));
        }
    }
    out
}

fn wave_bars(ctx: &FFramesContext<'_, '_>, file: &str, bars: usize) -> Option<(Vec<f32>, f32)> {
    let audio = ctx.get_audio(file)?;
    let samples = audio.get_range(0..audio.duration_in_samples())?;
    let slice = (samples.len() / bars).max(1);
    let rms: Vec<f32> = samples
        .chunks(slice)
        .take(bars)
        .map(|chunk| (chunk.iter().map(|s| s * s).sum::<f32>() / chunk.len() as f32).sqrt())
        .collect();
    let loudest = rms.iter().cloned().fold(f32::EPSILON, f32::max);
    Some((rms.iter().map(|r| (r / loudest).sqrt().max(0.06)).collect(), audio.duration_in_seconds()))
}

struct Placed {
    text: String,
    x: f32,
    y: f32,
    start: f32,
    end: f32,
}

struct Voice {
    audio: &'static str,
    words: Vec<Timed>,
    bubble: (f32, f32, f32, f32),
    bars: usize,
    text: (f32, f32, f32),
    size: usize,
    family: &'static str,
    line_height: f32,
    layout: OnceLock<Vec<Placed>>,
    wave: OnceLock<(Vec<f32>, f32)>,
}

impl Voice {
    fn layout<'a>(&'a self, frame: &mut Frame, ctx: &FFramesContext<'a, '_>) -> Option<&'a Vec<Placed>> {
        if let Some(layout) = self.layout.get() {
            return Some(layout);
        }
        let font = FontQuery { family: self.family, size: self.size, weight: 600, ..Default::default() };
        let latin = FontQuery { family: SANS, ..font };
        let space = frame.text_width(ctx, latin, "a b")? as f32 - frame.text_width(ctx, latin, "ab")? as f32;
        let (left, top, width) = self.text;
        let mut placed = Vec::with_capacity(self.words.len());
        let (mut x, mut y) = (0.0_f32, top);
        for word in &self.words {
            let w = frame.text_width(ctx, font, word.text.as_str())? as f32;
            if x > 0.0 && (word.line_break || x + w > width) {
                x = 0.0;
                y += self.line_height;
            }
            placed.push(Placed { text: word.text.clone(), x: left + x, y, start: word.start, end: word.end });
            x += w + space;
        }
        Some(self.layout.get_or_init(|| placed))
    }

    fn wave(&self, ctx: &FFramesContext<'_, '_>) -> Option<&(Vec<f32>, f32)> {
        if let Some(wave) = self.wave.get() {
            return Some(wave);
        }
        let wave = wave_bars(ctx, self.audio, self.bars)?;
        Some(self.wave.get_or_init(|| wave))
    }

    fn render<'a>(&'a self, frame: &mut Frame, ctx: &FFramesContext<'a, '_>, play: f32) -> Svgr<'a> {
        let t = frame.seconds();
        let Some(layout) = self.layout(frame, ctx) else { return Svgr::empty() };
        let Some((bars, audio_seconds)) = self.wave(ctx) else { return Svgr::empty() };
        let frame = &*frame;
        let heard = (t - play) * SPEED;
        let played = (heard / audio_seconds).clamp(0.0, 1.0);
        let playing = heard >= 0.0 && heard < *audio_seconds;

        let (bx, by, bw, bh) = self.bubble;
        let mid = by + bh / 2.0;
        let r = bh * 0.33;
        let cx = bx + bh / 2.0;
        let wave_x = bx + bh + 8.0;
        let wave_w = bw - bh - 120.0;
        let step = wave_w / bars.len() as f32;
        let bar_svgs: Vec<Svgr> = bars
            .iter()
            .enumerate()
            .map(|(i, h)| {
                let height = (h * bh * 0.5).max(4.0);
                let lit = (i as f32 + 0.5) / bars.len() as f32 <= played;
                fframes::svgr!(<rect x={wave_x + i as f32 * step} y={mid - height / 2.0} width={step * 0.5} height={height} rx={step * 0.25}
                    fill={if lit { RED } else { INK }} opacity={if lit { 1.0 } else { 0.28 }} />)
            })
            .collect();
        let icon = if playing {
            fframes::svgr!(<g fill={PAPER}>
                <rect x={cx - r * 0.38} y={mid - r * 0.36} width={r * 0.22} height={r * 0.72} rx="2" />
                <rect x={cx + r * 0.16} y={mid - r * 0.36} width={r * 0.22} height={r * 0.72} rx="2" />
            </g>)
        } else {
            fframes::svgr!(<path d={format!("M{} {} L{} {} L{} {} Z", cx - r * 0.28, mid - r * 0.42, cx + r * 0.45, mid, cx - r * 0.28, mid + r * 0.42)} fill={PAPER} />)
        };
        let length = format!("0:{:02}", audio_seconds.round() as u32);

        let words: Vec<Svgr> = layout
            .iter()
            .filter(|w| heard >= w.start)
            .map(|w| {
                let on = play + w.start / SPEED;
                fframes::svgr!(<text x={w.x} y={w.y + rise(frame, on, 16.0)} opacity={fade_in(frame, on)}
                    fill={if heard < w.end { RED } else { INK }}>{w.text.as_str()}</text>)
            })
            .collect();

        fframes::svgr!(<g>
            <rect x={bx} y={by} width={bw} height={bh} rx={bh / 2.0} fill={PAPER_DEEP} />
            <circle cx={cx} cy={mid} r={r} fill={RED} />
            {icon}
            {bar_svgs}
            <text x={bx + bw - bh * 0.35} y={mid + 8.0} text-anchor="end" font-family={MONO} font-weight="500" font-size="24" fill={MUTED}>{length}</text>
            <g font-family={self.family} font-weight="600" font-size={self.size}>{words}</g>
        </g>)
    }
}

fn snippet<'a>(x: f32, y: f32, size: f32, line: &'a str) -> Svgr<'a> {
    let advance = size * MONO_ADVANCE;
    let mut pieces = Vec::new();
    let mut from = 0;
    for (at, word) in line.match_indices("kesha").chain([(line.len(), "")]) {
        for (text, fill) in [(&line[from..at], INK), (word, RED)] {
            if !text.trim().is_empty() {
                let lead = text.chars().take_while(|c| *c == ' ').count();
                let column = (line[..from].chars().count() + lead) as f32;
                pieces.push(fframes::svgr!(<text x={x + column * advance} y={y} fill={fill}>{text.trim_start()}</text>));
            }
            from += text.len();
        }
    }
    fframes::svgr!(<g font-family={MONO} font-weight="500" font-size={size}>{pieces}</g>)
}

const COMMAND_SIZE: usize = 30;
const COMMAND_Y: f32 = 200.0;

static COMMANDS: LazyLock<[(f32, String); 6]> = LazyLock::new(|| [
    (0.0, format!("kesha --json --timestamps {EN_AUDIO}")),
    (LANG_START, format!("kesha --json --timestamps {RU_AUDIO}")),
    (LANG_START + JA_ENTER, format!("kesha --json --timestamps {JA_AUDIO}")),
    (AGENT_START, String::new()),
    (SAY_START + OVERLAP, format!("kesha say \"{SAY_TEXT}\" --out {SAY_FILE}")),
    (END_START, String::new()),
]);
const ERASE_SECONDS: f32 = 0.2;
const TYPE_SECONDS: f32 = 0.55;

fn command_at(t: f32) -> String {
    let stage = COMMANDS.iter().rposition(|(start, _)| t >= *start).unwrap_or(0);
    let (start, next) = (COMMANDS[stage].0, COMMANDS[stage].1.as_str());
    let previous = if stage == 0 { "" } else { COMMANDS[stage - 1].1.as_str() };
    let shared = previous.chars().zip(next.chars()).take_while(|(a, b)| a == b).count();
    let previous_len = previous.chars().count();
    let next_len = next.chars().count();
    let local = t - start;
    let erase = if previous_len > shared { ERASE_SECONDS } else { 0.0 };
    if local < erase {
        let keep = previous_len - ((previous_len - shared) as f32 * local / erase) as usize;
        return previous.chars().take(keep).collect();
    }
    let typed = ((local - erase) / TYPE_SECONDS).min(1.0);
    next.chars().take(shared + ((next_len - shared) as f32 * typed).round() as usize).collect()
}

pub struct KeshaDemoVideo {
    stt: SttScene,
    languages: LanguagesScene,
    agents: AgentsScene,
    say: SayScene,
    end: EndScene,
}

impl KeshaDemoVideo {
    pub fn new() -> Self {
        Self {
            stt: SttScene {
                voice: Voice {
                    audio: EN_AUDIO,
                    words: transcript(include_str!("../data/en.json")),
                    bubble: (LEFT, 300.0, 720.0, 128.0),
                    bars: 46,
                    text: (LEFT, 548.0, 1280.0),
                    size: 58,
                    family: SANS,
                    line_height: 76.0,
                    layout: OnceLock::new(),
                    wave: OnceLock::new(),
                },
            },
            languages: LanguagesScene {
                russian: Voice {
                    audio: RU_AUDIO,
                    words: transcript(include_str!("../data/ru.json")),
                    bubble: (LEFT, 262.0, 400.0, 96.0),
                    bars: 26,
                    text: (590.0, 300.0, 850.0),
                    size: 40,
                    family: SANS,
                    line_height: 52.0,
                    layout: OnceLock::new(),
                    wave: OnceLock::new(),
                },
                japanese: Voice {
                    audio: JA_AUDIO,
                    words: transcript(include_str!("../data/ja.json")),
                    bubble: (LEFT, 440.0, 400.0, 96.0),
                    bars: 26,
                    text: (590.0, 478.0, 850.0),
                    size: 40,
                    family: SANS_JP,
                    line_height: 52.0,
                    layout: OnceLock::new(),
                    wave: OnceLock::new(),
                },
            },
            agents: AgentsScene,
            say: SayScene::default(),
            end: EndScene,
        }
    }
}

impl std::fmt::Debug for KeshaDemoVideo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("KeshaDemoVideo")
    }
}

impl Video for KeshaDemoVideo {
    const FPS: usize = 30;
    const WIDTH: usize = WIDTH;
    const HEIGHT: usize = HEIGHT;
    const BACKGROUND_COLOR: Color = Color::WHITE;

    fn duration(&self) -> Duration<'_> {
        Duration::Auto
    }

    fn audio(&self) -> AudioMap<'_> {
        AudioMap::none()
    }

    fn define_scenes(&self) -> Scenes<'_> {
        Scenes::from(vec![&self.stt as &dyn Scene, &self.languages, &self.agents, &self.say, &self.end])
    }

    fn render_frame<'a>(&'a self, frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let command = command_at(t);
        let advance = COMMAND_SIZE as f32 * MONO_ADVANCE;
        let text_x = LEFT + advance * 2.0;
        let cursor_x = text_x + advance * command.chars().count() as f32;
        let line_opacity = if command.is_empty() && (AGENT_START + ERASE_SECONDS..SAY_START + OVERLAP).contains(&t) || t >= END_START + ERASE_SECONDS { 0.0 } else { 1.0 };

        fframes::svgr!(
            <svg xmlns="http://www.w3.org/2000/svg" width={WIDTH} height={HEIGHT} viewBox={format!("0 0 {WIDTH} {HEIGHT}")}>
                <rect width={WIDTH} height={HEIGHT} fill={PAPER} />
                <g opacity={line_opacity} font-family={MONO} font-weight="500" font-size={COMMAND_SIZE}>
                    <text x={LEFT} y={COMMAND_Y} fill={RED}>"$"</text>
                    <text x={text_x} y={COMMAND_Y} fill={MUTED}>{command}</text>
                    <rect x={cursor_x + 2.0} y={COMMAND_Y - 25.0} width={advance - 2.0} height="32" fill={INK} opacity="0.75" />
                </g>
                {ctx.render_scenes(&frame)}
            </svg>
        )
    }
}

fn claim<'a>(frame: &Frame, on: f32, y: f32, big: &'a str, small: &'a str) -> Svgr<'a> {
    fframes::svgr!(<g opacity={fade_in(frame, on)} transform={Transform::translate(0, rise(frame, on, 30.0))}>
        <text x={LEFT} y={y} font-family={SANS} font-weight="600" font-size="64" letter-spacing="-1" fill={INK}>{big}</text>
        <text x={LEFT + 3.0} y={y + 46.0} font-family={SANS} font-weight="500" font-size="28" fill={MUTED}>{small}</text>
    </g>)
}

#[derive(Debug)]
struct SttScene {
    voice: Voice,
}

impl std::fmt::Debug for Voice {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Voice").field("audio", &self.audio).finish()
    }
}

impl Scene for SttScene {
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(STT_SECONDS)
    }

    fn render_frame<'a>(&'a self, mut frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let out = leave(t, STT_SECONDS - 0.3);
        let voice = self.voice.render(&mut frame, ctx, STT_PLAY);
        fframes::svgr!(
            <g opacity={fade_in(&frame, 0.1) * (1.0 - out)} transform={Transform::translate(0, -40.0 * out)}>
                <g transform={Transform::translate(rise(&frame, 0.1, -90.0), 0)}>
                    <text x={LEFT} y="276" font-family={MONO} font-weight="500" font-size="22" fill={MUTED}>"voice message → your agent"</text>
                    {voice}
                </g>
            </g>
        )
    }
}

#[derive(Debug)]
struct LanguagesScene {
    russian: Voice,
    japanese: Voice,
}

impl Scene for LanguagesScene {
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(LANG_SECONDS)
    }

    fn overlap(&self) -> Overlap {
        Overlap::Previous(OVERLAP)
    }

    fn render_frame<'a>(&'a self, mut frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let out = leave(t, LANG_SECONDS + OVERLAP - 0.3);
        let russian = self.russian.render(&mut frame, ctx, RU_PLAY);
        let japanese = self.japanese.render(&mut frame, ctx, JA_PLAY);
        fframes::svgr!(
            <g opacity={1.0 - out} transform={Transform::translate(-70.0 * out, 0)}>
                <g opacity={fade_in(&frame, OVERLAP)} transform={Transform::translate(rise(&frame, OVERLAP, 90.0), 0)}>{russian}</g>
                <g opacity={fade_in(&frame, JA_ENTER)} transform={Transform::translate(rise(&frame, JA_ENTER, 90.0), 0)}>{japanese}</g>
                {claim(&frame, 1.4, 690.0, "25 languages", "plus Arabic, Chinese, Japanese, Korean and Vietnamese on Apple Silicon")}
            </g>
        )
    }
}

const OPENCLAW: [&str; 4] = [
    "type: \"cli\",",
    "command: \"kesha\",",
    "args: [\"{{AttachmentPath}}\"],",
    "capabilities: [\"audio\"],",
];
const HERMES_STT: &str = "HERMES_LOCAL_STT_COMMAND='… kesha \"$1\" > \"$2/transcript.txt\" …'";
const HERMES_TTS: &str = "command: \"kesha say --format ogg-opus --out {output_path} < {input_path}\"";
const HERMES_AT: f32 = 2.2;

/// The two agent integrations, quoted from docs/openclaw.md and docs/hermes.md.
#[derive(Debug)]
struct AgentsScene;

impl Scene for AgentsScene {
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(AGENT_SECONDS)
    }

    fn overlap(&self) -> Overlap {
        Overlap::Previous(OVERLAP)
    }

    fn render_frame<'a>(&'a self, frame: Frame, _ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let out = leave(t, AGENT_SECONDS + OVERLAP - 0.3);
        let openclaw: Vec<Svgr> = OPENCLAW
            .iter()
            .enumerate()
            .map(|(i, line)| {
                let on = 0.7 + i as f32 * 0.09;
                fframes::svgr!(<g opacity={fade_in(&frame, on)} transform={Transform::translate(rise(&frame, on, 24.0), 0)}>
                    {snippet(LEFT + 32.0, 362.0 + i as f32 * 36.0, 26.0, line)}
                </g>)
            })
            .collect();
        let echo_on = 1.3;
        let hermes: Vec<Svgr> = [("STT", HERMES_STT), ("TTS", HERMES_TTS)]
            .into_iter()
            .enumerate()
            .map(|(i, (label, line))| {
                let on = HERMES_AT + 0.4 + i as f32 * 0.12;
                let y = 668.0 + i as f32 * 40.0;
                fframes::svgr!(<g opacity={fade_in(&frame, on)} transform={Transform::translate(rise(&frame, on, 24.0), 0)}>
                    <text x={LEFT + 32.0} y={y} font-family={MONO} font-weight="500" font-size="20" fill={MUTED}>{label}</text>
                    {snippet(LEFT + 96.0, y, 22.0, line)}
                </g>)
            })
            .collect();

        fframes::svgr!(
            <g opacity={1.0 - out} transform={Transform::translate(0, -40.0 * out)}>
                <g opacity={fade_in(&frame, OVERLAP)} transform={Transform::translate(0, rise(&frame, OVERLAP, 30.0))}>
                    <text x={LEFT} y="200" font-family={SANS} font-weight="600" font-size="56" letter-spacing="-1" fill={INK}>"Plug into agents"</text>
                </g>
                <g opacity={fade_in(&frame, 0.5)}>
                    <rect x={LEFT} y="268" width="1280" height="232" rx="20" fill={PAPER_DEEP} />
                    <text x={LEFT + 32.0} y="314" font-family={SANS} font-weight="600" font-size="34" fill={INK}>"OpenClaw"</text>
                </g>
                {openclaw}
                <g opacity={fade_in(&frame, echo_on)} transform={Transform::translate(0, rise(&frame, echo_on, 20.0))}>
                    <rect x="980" y="380" width="400" height="64" rx="32" fill={INK} />
                    <text x="1012" y="422" font-family={EMOJI} font-size="28" fill={YELLOW}>"🦜"</text>
                    <text x="1058" y="421" font-family={MONO} font-weight="500" font-size="24" fill={PAPER}>"\"{transcript}\""</text>
                </g>
                <g opacity={fade_in(&frame, HERMES_AT)} transform={Transform::translate(0, rise(&frame, HERMES_AT, 30.0))}>
                    <rect x={LEFT} y="540" width="1280" height="200" rx="20" fill={PAPER_DEEP} />
                    <text x={LEFT + 32.0} y="606" font-family={SANS} font-weight="600" font-size="34" fill={INK}>"Hermes"</text>
                </g>
                {hermes}
            </g>
        )
    }
}

const SAY_SIZE: usize = 74;
const SAY_Y: f32 = 470.0;
const SAY_BARS: usize = 72;

#[derive(Default)]
struct SayScene {
    measure: OnceLock<(f32, Vec<f32>, f32)>,
}

impl std::fmt::Debug for SayScene {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SayScene")
    }
}

impl SayScene {
    fn measure(&self, frame: &mut Frame, ctx: &FFramesContext<'_, '_>) -> Option<&(f32, Vec<f32>, f32)> {
        if let Some(m) = self.measure.get() {
            return Some(m);
        }
        let font = FontQuery { family: SANS, size: SAY_SIZE, weight: 600, ..Default::default() };
        let width = frame.text_width(ctx, font, SAY_TEXT)? as f32;
        let (bars, seconds) = wave_bars(ctx, SAY_FILE, SAY_BARS)?;
        Some(self.measure.get_or_init(|| (width, bars, seconds)))
    }
}

impl Scene for SayScene {
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(SAY_SECONDS)
    }

    fn overlap(&self) -> Overlap {
        Overlap::Previous(OVERLAP)
    }

    fn render_frame<'a>(&'a self, mut frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let Some((width, bars, seconds)) = self.measure(&mut frame, ctx) else { return Svgr::empty() };
        let progress = ((t - SAY_SWEEP) / seconds).clamp(0.0, 1.0);
        let sweep = LEFT + width * progress;
        let mid = SAY_Y - 26.0;
        let step = width / bars.len() as f32;
        let collapse = 1.0 - leave(t, SAY_SECONDS + OVERLAP - 0.3);

        let bar_svgs: Vec<Svgr> = bars
            .iter()
            .enumerate()
            .filter(|(i, _)| LEFT + (*i as f32 + 0.5) * step <= sweep)
            .map(|(i, h)| {
                let grow = fade_in(&frame, SAY_SWEEP + (i as f32 + 0.5) / bars.len() as f32 * seconds);
                let height = (h * 150.0 * grow * collapse).max(5.0);
                fframes::svgr!(<rect x={LEFT + i as f32 * step} y={mid - height / 2.0} width={step * 0.55} height={height} rx={step * 0.27} fill={INK} />)
            })
            .collect();
        let sweeping = t >= SAY_SWEEP && progress < 1.0;
        let done = SAY_SWEEP + seconds;

        fframes::svgr!(
            <g opacity={fade_in(&frame, OVERLAP) * collapse}>
                <defs>
                    <clipPath id="say-unspoken">
                        <rect x={sweep} y="350" width={LEFT + width + 40.0 - sweep} height="200" />
                    </clipPath>
                </defs>
                <g opacity={if progress < 1.0 { 1.0 } else { 0.0 }} transform={Transform::translate(0, rise(&frame, OVERLAP, 50.0))}>
                    <text x={LEFT} y={SAY_Y} clip-path="url(#say-unspoken)" font-family={SANS} font-weight="600" font-size={SAY_SIZE} fill={INK}>{SAY_TEXT}</text>
                </g>
                {bar_svgs}
                <rect x={sweep - 2.0} y={mid - 100.0} width="4" height="200" rx="2" fill={RED} opacity={if sweeping { 1.0 } else { 0.0 }} />
                <g opacity={fade_in(&frame, done)} transform={Transform::translate(0, rise(&frame, done, 20.0))}>
                    <rect x={LEFT + width - 240.0} y="560" width="240" height="56" rx="28" fill={INK} />
                    <text x={LEFT + width - 120.0} y="597" text-anchor="middle" font-family={MONO} font-weight="500" font-size="24" fill={PAPER}>{SAY_FILE}</text>
                </g>
                {claim(&frame, 1.2, 690.0, "9 languages", "text-to-speech")}
            </g>
        )
    }
}

#[derive(Debug)]
struct EndScene;

impl Scene for EndScene {
    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(END_SECONDS)
    }

    fn overlap(&self) -> Overlap {
        Overlap::Previous(OVERLAP)
    }

    fn render_frame<'a>(&'a self, frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let Some(logo) = ctx.get_image("logo.png") else { return Svgr::empty() };
        let t = frame.seconds();
        let cursor_on = (t % 1.0) < 0.55;
        let scale = 1.0 - rise(&frame, OVERLAP, 0.08);
        let (cx, cy, r) = (370.0_f32, 450.0_f32, 190.0_f32);
        let logo_scale = 0.5;
        let pill_advance = 34.0 * MONO_ADVANCE;
        let cursor_x = 676.0 + pill_advance * (INSTALL.chars().count() + 3) as f32;

        fframes::svgr!(
            <g>
                <defs>
                    <clipPath id="logo-circle"><circle cx={cx} cy={cy} r={r} /></clipPath>
                </defs>
                <g opacity={fade_in(&frame, OVERLAP)} transform={format!("translate({} {}) scale({scale})", cx * (1.0 - scale), cy * (1.0 - scale))}>
                    <image href={logo.href()} x={cx - 500.0 * logo_scale} y={cy - 560.0 * logo_scale}
                        width={1024.0 * logo_scale} height={1536.0 * logo_scale} clip-path="url(#logo-circle)" />
                    <circle cx={cx} cy={cy} r={r} fill="none" stroke={INK} stroke-width="6" />
                </g>
                <g opacity={fade_in(&frame, 0.45)} transform={Transform::translate(0, rise(&frame, 0.45, 36.0))}>
                    <text x="640" y="410" font-family={SANS} font-weight="600" font-size="60" letter-spacing="-1" fill={INK}>"Kesha listens and talks back."</text>
                </g>
                <g opacity={fade_in(&frame, 0.6)} transform={Transform::translate(0, rise(&frame, 0.6, 28.0))}>
                    <rect x="640" y="454" width={cursor_x + pill_advance + 36.0 - 640.0} height="84" rx="16" fill={INK} />
                    <g font-family={MONO} font-weight="500" font-size="34">
                        <text x="676" y="508" fill={YELLOW}>"$"</text>
                        <text x={676.0 + 2.0 * pill_advance} y="508" fill={PAPER}>{INSTALL}</text>
                    </g>
                    <rect x={cursor_x} y="480" width={pill_advance - 2.0} height="34" fill={PAPER} opacity={if cursor_on { 0.8 } else { 0.0 }} />
                </g>
                <g opacity={fade_in(&frame, 0.75)} transform={Transform::translate(0, rise(&frame, 0.75, 20.0))}>
                    <text x="642" y="600" font-family={SANS} font-weight="500" font-size="32" fill={MUTED}>"macOS · Linux · Windows"</text>
                </g>
            </g>
        )
    }
}
