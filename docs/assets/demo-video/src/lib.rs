use fframes::{
    AnimateRuntimeInput, AudioMap, AudioTimestamp::*, AudioTrack, Color, Duration,
    FFramesContext, FontQuery, Frame, Overlap, Scene, Scenes, Svgr, Transform, Video,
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
const BLUE: &str = "#2747a6";

const SANS: &str = "IBM Plex Sans";
/// IBM Plex Mono advances every glyph by 600 of its 1000 units per em.
const MONO_ADVANCE: f32 = 0.6;
const INSTALL: &str = "bun add -g kesha-cli";
const MONO: &str = "IBM Plex Mono";

const LEFT: f32 = 160.0;
const TEXT_WIDTH: f32 = 1280.0;

const EN_AUDIO: &str = "01-check-email.ogg";
const RU_AUDIO: &str = "09-ptitsy-kak-dinozavry.ogg";
const SAY_AUDIO: &str = "hello.flac";
const SAY_TEXT: &str = "Hi, I am Kesha. Nice to meet you.";

/// Each scene after the first starts this long before the previous one ends.
const OVERLAP: f32 = 0.3;
const EN_SECONDS: f32 = 6.2;
const RU_SECONDS: f32 = 7.8;
const SAY_SECONDS: f32 = 5.2;
const END_SECONDS: f32 = 3.4;
const RU_START: f32 = EN_SECONDS - OVERLAP;
const SAY_START: f32 = EN_SECONDS + RU_SECONDS - OVERLAP;
const END_START: f32 = EN_SECONDS + RU_SECONDS + SAY_SECONDS - OVERLAP;

const EN_PLAY: f32 = 0.9;
const RU_PLAY: f32 = 0.8;
const SAY_SWEEP: f32 = 0.9;

static WORD_FADE: LazyLock<AnimationRuntime> =
    LazyLock::new(|| AnimationRuntime::new(0.18, &Easing::EaseOut));
static WORD_RISE: LazyLock<AnimationRuntime> = LazyLock::new(|| {
    AnimationRuntime::new(1.0, &Easing::Spring { mass: 1.0, stiffness: 300.0, damping: 26.0 })
});

#[derive(Deserialize)]
struct KeshaResult {
    text: String,
    segments: Vec<KeshaSegment>,
}

#[derive(Deserialize)]
struct KeshaSegment {
    words: Vec<KeshaWord>,
}

#[derive(Deserialize, Clone)]
struct KeshaWord {
    word: String,
    start: f32,
    end: f32,
}

#[derive(Deserialize)]
struct EngineEvent {
    kind: String,
    model: Option<String>,
}

fn transcript(json: &str) -> KeshaResult {
    let mut results: Vec<KeshaResult> = serde_json::from_str(json).expect("kesha --json output");
    results.remove(0)
}

fn asr_model(events: &str) -> String {
    events
        .lines()
        .filter_map(|line| serde_json::from_str::<EngineEvent>(line).ok())
        .find(|event| event.kind == "asr")
        .and_then(|event| event.model)
        .expect("an asr event with a model")
}

pub struct KeshaDemoVideo<'a> {
    pub media: &'a KeshaDemoMedia,
    english: VoiceScene,
    russian: VoiceScene,
    say: SayScene,
    end: EndScene,
}

impl<'a> KeshaDemoVideo<'a> {
    pub fn new(media: &'a KeshaDemoMedia) -> Self {
        let en = transcript(include_str!("../data/en.json"));
        let ru = transcript(include_str!("../data/ru.json"));
        Self {
            media,
            english: VoiceScene::new("English", en, EN_AUDIO, None, EN_SECONDS, EN_PLAY, false),
            russian: VoiceScene::new(
                "Russian",
                ru,
                RU_AUDIO,
                Some(asr_model(include_str!("../data/ru.engine-events.jsonl"))),
                RU_SECONDS + OVERLAP,
                RU_PLAY,
                true,
            ),
            say: SayScene::default(),
            end: EndScene,
        }
    }
}

impl std::fmt::Debug for KeshaDemoVideo<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("KeshaDemoVideo").finish()
    }
}

const COMMAND_SIZE: usize = 30;
const COMMAND_Y: f32 = 200.0;

const COMMANDS: [(f32, &str); 4] = [
    (0.0, "kesha --json --timestamps 01-check-email.ogg"),
    (RU_START, "kesha --json --timestamps 09-ptitsy-kak-dinozavry.ogg"),
    (SAY_START, "kesha say \"Hi, I am Kesha. Nice to meet you.\" --out hello.flac"),
    (END_START, ""),
];
const ERASE_SECONDS: f32 = 0.2;
const TYPE_SECONDS: f32 = 0.55;

fn command_at(t: f32) -> String {
    let stage = COMMANDS.iter().rposition(|(start, _)| t >= *start).unwrap_or(0);
    let (start, next) = COMMANDS[stage];
    let previous = if stage == 0 { "" } else { COMMANDS[stage - 1].1 };
    let shared = previous
        .chars()
        .zip(next.chars())
        .take_while(|(a, b)| a == b)
        .count();
    let previous_len = previous.chars().count();
    let next_len = next.chars().count();
    let local = t - start;
    let erase = if previous_len > shared { ERASE_SECONDS } else { 0.0 };
    if local < erase {
        let keep = previous_len - ((previous_len - shared) as f32 * local / erase) as usize;
        return previous.chars().take(keep).collect();
    }
    let typed = ((local - erase) / TYPE_SECONDS).min(1.0);
    let count = shared + ((next_len - shared) as f32 * typed).round() as usize;
    next.chars().take(count).collect()
}

impl Video for KeshaDemoVideo<'_> {
    const FPS: usize = 30;
    const WIDTH: usize = WIDTH;
    const HEIGHT: usize = HEIGHT;
    const BACKGROUND_COLOR: Color = Color::WHITE;

    fn duration(&self) -> Duration<'_> {
        Duration::Auto
    }

    fn audio(&self) -> AudioMap<'_> {
        AudioMap::from([
            AudioTrack::new(EN_AUDIO, Second(EN_PLAY)..Eof).voice(),
            AudioTrack::new(RU_AUDIO, Second(RU_START + RU_PLAY)..Eof).voice(),
            AudioTrack::new(SAY_AUDIO, Second(SAY_START + SAY_SWEEP)..Eof).voice(),
        ])
    }

    fn define_scenes(&self) -> Scenes<'_> {
        Scenes::from(vec![&self.english as &dyn Scene, &self.russian, &self.say, &self.end])
    }

    fn render_frame<'a>(&'a self, frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let command = command_at(t);
        let advance = COMMAND_SIZE as f32 * MONO_ADVANCE;
        let text_x = LEFT + advance * 2.0;
        let cursor_x = text_x + advance * command.chars().count() as f32;
        let line_opacity = if t >= END_START && command.is_empty() { 0.0 } else { 1.0 };

        fframes::svgr!(
            <svg xmlns="http://www.w3.org/2000/svg" width={WIDTH} height={HEIGHT} viewBox="0 0 1600 900">
                <rect width="1600" height="900" fill={PAPER} />
                <g opacity={line_opacity} font-family={MONO} font-weight="500" font-size={COMMAND_SIZE}>
                    <text x={LEFT} y={COMMAND_Y} fill={RED}>"$"</text>
                    <text x={text_x} y={COMMAND_Y} fill={MUTED}>{command}</text>
                    <rect x={cursor_x + 2.0} y={COMMAND_Y - 25.0} width={advance - 2.0} height="32"
                        fill={INK} opacity="0.75" />
                </g>
                {ctx.render_scenes(&frame)}
            </svg>
        )
    }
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
    let heights = rms.iter().map(|r| (r / loudest).sqrt().max(0.06)).collect();
    Some((heights, audio.duration_in_seconds()))
}

fn fade_in(frame: &Frame, on_second: f32) -> f32 {
    frame.animate_runtime(AnimateRuntimeInput { on_second, from: 0.0, to: 1.0, animation_runtime: &WORD_FADE })
}

fn rise(frame: &Frame, on_second: f32, from: f32) -> f32 {
    frame.animate_runtime(AnimateRuntimeInput { on_second, from, to: 0.0, animation_runtime: &WORD_RISE })
}

const WORD_SIZE: usize = 58;
const LINE_HEIGHT: f32 = 76.0;
const FIRST_LINE_Y: f32 = 520.0;
const BUBBLE_Y: f32 = 272.0;
const BUBBLE_H: f32 = 128.0;
const BUBBLE_W: f32 = 720.0;
const BARS: usize = 46;

struct PlacedWord {
    text: String,
    x: f32,
    y: f32,
    start: f32,
    end: f32,
}

struct VoiceScene {
    name: &'static str,
    words: Vec<KeshaWord>,
    text: String,
    audio: &'static str,
    model: Option<String>,
    length: f32,
    play: f32,
    from_right: bool,
    layout: OnceLock<Vec<PlacedWord>>,
    wave: OnceLock<(Vec<f32>, f32)>,
}

impl VoiceScene {
    fn new(
        name: &'static str,
        result: KeshaResult,
        audio: &'static str,
        model: Option<String>,
        length: f32,
        play: f32,
        from_right: bool,
    ) -> Self {
        let words = result.segments.into_iter().flat_map(|s| s.words).collect();
        Self {
            name,
            words,
            text: result.text,
            audio,
            model,
            length,
            play,
            from_right,
            layout: OnceLock::new(),
            wave: OnceLock::new(),
        }
    }

    fn layout<'a>(&'a self, frame: &mut Frame, ctx: &FFramesContext<'a, '_>) -> Option<&'a Vec<PlacedWord>> {
        if let Some(layout) = self.layout.get() {
            return Some(layout);
        }
        let font = FontQuery { family: SANS, size: WORD_SIZE, weight: 600, ..Default::default() };
        let space = frame.text_width(ctx, font, "a b")? as f32 - frame.text_width(ctx, font, "ab")? as f32;
        let mut placed = Vec::with_capacity(self.words.len());
        let (mut x, mut y) = (0.0_f32, FIRST_LINE_Y);
        for word in &self.words {
            let width = frame.text_width(ctx, font, word.word.as_str())? as f32;
            if x > 0.0 && x + width > TEXT_WIDTH {
                x = 0.0;
                y += LINE_HEIGHT;
            }
            placed.push(PlacedWord { text: word.word.clone(), x: LEFT + x, y, start: word.start, end: word.end });
            x += width + space;
        }
        Some(self.layout.get_or_init(|| placed))
    }

    fn wave(&self, ctx: &FFramesContext<'_, '_>) -> Option<&(Vec<f32>, f32)> {
        if let Some(wave) = self.wave.get() {
            return Some(wave);
        }
        let wave = wave_bars(ctx, self.audio, BARS)?;
        Some(self.wave.get_or_init(|| wave))
    }
}

impl std::fmt::Debug for VoiceScene {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VoiceScene").field("text", &self.text).finish()
    }
}

impl Scene for VoiceScene {
    fn name(&self) -> &'static str {
        self.name
    }

    fn duration(&self) -> Duration<'_> {
        Duration::Seconds(if self.from_right { self.length - OVERLAP } else { self.length })
    }

    fn overlap(&self) -> Overlap {
        if self.from_right { Overlap::Previous(OVERLAP) } else { Overlap::None }
    }

    fn render_frame<'a>(&'a self, mut frame: Frame, ctx: &FFramesContext<'a, '_>) -> Svgr<'a> {
        let t = frame.seconds();
        let Some(layout) = self.layout(&mut frame, ctx) else { return Svgr::empty() };
        let Some((bars, audio_seconds)) = self.wave(ctx) else { return Svgr::empty() };
        let heard = t - self.play;
        let played = (heard / audio_seconds).clamp(0.0, 1.0);
        let playing = heard >= 0.0 && heard < *audio_seconds;

        let enter = if self.from_right { OVERLAP } else { 0.15 };
        let slide = rise(&frame, enter, if self.from_right { 90.0 } else { -90.0 });
        let shown = fade_in(&frame, enter);
        let exit = self.length - 0.3;
        let leave = ((t - exit) / 0.3).clamp(0.0, 1.0);
        let leave = leave * leave;
        let (exit_x, exit_y) = if self.from_right { (-70.0 * leave, 0.0) } else { (0.0, -40.0 * leave) };

        let wave_x = LEFT + 136.0;
        let bar_step = 10.0;
        let mid = BUBBLE_Y + BUBBLE_H / 2.0;
        let bar_svgs: Vec<Svgr> = bars
            .iter()
            .enumerate()
            .map(|(i, h)| {
                let height = (h * 64.0).max(4.0);
                let lit = (i as f32 + 0.5) / bars.len() as f32 <= played;
                fframes::svgr!(<rect x={wave_x + i as f32 * bar_step} y={mid - height / 2.0} width="5" height={height} rx="2.5"
                    fill={if lit { RED } else { INK }} opacity={if lit { 1.0 } else { 0.28 }} />)
            })
            .collect();
        let icon = if playing {
            fframes::svgr!(<g fill={PAPER}>
                <rect x={LEFT + 52.0} y={mid - 15.0} width="9" height="30" rx="2" />
                <rect x={LEFT + 67.0} y={mid - 15.0} width="9" height="30" rx="2" />
            </g>)
        } else {
            fframes::svgr!(<path d={format!("M{} {} L{} {} L{} {} Z", LEFT + 55.0, mid - 17.0, LEFT + 81.0, mid, LEFT + 55.0, mid + 17.0)} fill={PAPER} />)
        };
        let length_label = format!("0:{:02}", audio_seconds.round() as u32);

        let words: Vec<Svgr> = layout
            .iter()
            .filter(|word| heard >= word.start)
            .map(|word| {
                let on = self.play + word.start;
                let active = heard < word.end;
                fframes::svgr!(<text x={word.x} y={word.y + rise(&frame, on, 18.0)} opacity={fade_in(&frame, on)}
                    fill={if active { RED } else { INK }}>{word.text.as_str()}</text>)
            })
            .collect();

        let badge = self.model.as_deref().map(|model| {
            let on = self.play + layout.first().map(|w| w.start).unwrap_or(0.0);
            let x = LEFT + BUBBLE_W + 36.0;
            let advance = 26.0 * MONO_ADVANCE;
            let width = 56.0 + advance * (model.chars().count() + 6) as f32;
            fframes::svgr!(<g opacity={fade_in(&frame, on)} transform={Transform::translate(rise(&frame, on, -24.0), 0)}>
                <rect x={x} y={mid - 28.0} width={width} height="56" rx="28" fill="none" stroke={BLUE} stroke-width="3" />
                <g font-family={MONO} font-weight="500" font-size="26">
                    <text x={x + 28.0} y={mid + 9.0} fill={MUTED}>"model"</text>
                    <text x={x + 28.0 + advance * 6.0} y={mid + 9.0} fill={BLUE}>{model}</text>
                </g>
            </g>)
        });

        fframes::svgr!(
            <g opacity={shown * (1.0 - leave)} transform={Transform::translate(exit_x, exit_y)}>
                <g transform={Transform::translate(slide, 0)}>
                    <rect x={LEFT} y={BUBBLE_Y} width={BUBBLE_W} height={BUBBLE_H} rx="64" fill={PAPER_DEEP} />
                    <circle cx={LEFT + 64.0} cy={mid} r="42" fill={RED} />
                    {icon}
                    {bar_svgs}
                    <text x={LEFT + BUBBLE_W - 40.0} y={mid + 9.0} text-anchor="end" font-family={MONO} font-weight="500" font-size="26" fill={MUTED}>
                        {length_label}
                    </text>
                </g>
                {badge}
                <g font-family={SANS} font-weight="600" font-size={WORD_SIZE}>{words}</g>
            </g>
        )
    }
}

const SAY_SIZE: usize = 74;
const SAY_Y: f32 = 540.0;
const SAY_BARS: usize = 84;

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
        let (bars, seconds) = wave_bars(ctx, SAY_AUDIO, SAY_BARS)?;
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
        let exit = SAY_SECONDS + OVERLAP - 0.3;
        let collapse = 1.0 - ((t - exit) / 0.3).clamp(0.0, 1.0);

        let bar_svgs: Vec<Svgr> = bars
            .iter()
            .enumerate()
            .filter(|(i, _)| LEFT + (*i as f32 + 0.5) * step <= sweep)
            .map(|(i, h)| {
                let x = LEFT + i as f32 * step;
                let grow = fade_in(&frame, SAY_SWEEP + (i as f32 + 0.5) / bars.len() as f32 * seconds);
                let height = (h * 170.0 * grow * collapse).max(5.0);
                fframes::svgr!(<rect x={x} y={mid - height / 2.0} width={step * 0.55} height={height} rx={step * 0.27} fill={INK} />)
            })
            .collect();
        let sweeping = t >= SAY_SWEEP && progress < 1.0;
        let done = SAY_SWEEP + seconds;

        fframes::svgr!(
            <g opacity={fade_in(&frame, OVERLAP) * collapse.max(0.0)}>
                <defs>
                    <clipPath id="say-unspoken">
                        <rect x={sweep} y="320" width={LEFT + width + 40.0 - sweep} height="300" />
                    </clipPath>
                </defs>
                <g opacity={if progress < 1.0 { 1.0 } else { 0.0 }} transform={Transform::translate(0, rise(&frame, OVERLAP, 50.0))}>
                    <text x={LEFT} y={SAY_Y} clip-path="url(#say-unspoken)" font-family={SANS} font-weight="600" font-size={SAY_SIZE} fill={INK}>
                        {SAY_TEXT}
                    </text>
                </g>
                {bar_svgs}
                <rect x={sweep - 2.0} y={mid - 110.0} width="4" height="220" rx="2" fill={RED} opacity={if sweeping { 1.0 } else { 0.0 }} />
                <g opacity={fade_in(&frame, done)} transform={Transform::translate(0, rise(&frame, done, 20.0))}>
                    <rect x={LEFT} y="680" width="250" height="60" rx="30" fill={INK} />
                    <text x={LEFT + 30.0} y="720" font-family={MONO} font-weight="500" font-size="26" fill={PAPER}>"hello.flac"</text>
                    <text x={LEFT + 276.0} y="720" font-family={MONO} font-weight="500" font-size="26" fill={MUTED}>
                        {format!("{seconds:.1} s")}
                    </text>
                </g>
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
        let (cx, cy, r) = (430.0_f32, 450.0_f32, 190.0_f32);
        let logo_scale = 0.5;
        let pill_advance = 34.0 * MONO_ADVANCE;
        let cursor_x = 736.0 + pill_advance * (INSTALL.chars().count() + 3) as f32;

        fframes::svgr!(
            <g transform="translate(60 0)">
                <defs>
                    <clipPath id="logo-circle"><circle cx={cx} cy={cy} r={r} /></clipPath>
                </defs>
                <g opacity={fade_in(&frame, OVERLAP)}
                    transform={format!("translate({} {}) scale({scale})", cx * (1.0 - scale), cy * (1.0 - scale))}>
                    <image href={logo.href()} x={cx - 500.0 * logo_scale} y={cy - 560.0 * logo_scale}
                        width={1024.0 * logo_scale} height={1536.0 * logo_scale} clip-path="url(#logo-circle)" />
                    <circle cx={cx} cy={cy} r={r} fill="none" stroke={INK} stroke-width="6" />
                </g>
                <g opacity={fade_in(&frame, 0.45)} transform={Transform::translate(0, rise(&frame, 0.45, 36.0))}>
                    <text x="700" y="400" font-family={SANS} font-weight="600" font-size="84" letter-spacing="-2" fill={INK}>"Kesha Voice Kit"</text>
                </g>
                <g opacity={fade_in(&frame, 0.55)} transform={Transform::translate(0, rise(&frame, 0.55, 28.0))}>
                    <text x="704" y="466" font-family={SANS} font-weight="500" font-size="40" fill={MUTED}>"Voice to text on your Mac. No cloud."</text>
                </g>
                <g opacity={fade_in(&frame, 0.7)} transform={Transform::translate(0, rise(&frame, 0.7, 28.0))}>
                    <rect x="700" y="520" width={cursor_x + pill_advance + 36.0 - 700.0} height="84" rx="16" fill={INK} />
                    <g font-family={MONO} font-weight="500" font-size="34">
                        <text x="736" y="574" fill={YELLOW}>"$"</text>
                        <text x={736.0 + 2.0 * pill_advance} y="574" fill={PAPER}>{INSTALL}</text>
                    </g>
                    <rect x={cursor_x} y="546" width={pill_advance - 2.0} height="34" fill={PAPER} opacity={if cursor_on { 0.8 } else { 0.0 }} />
                </g>
            </g>
        )
    }
}
