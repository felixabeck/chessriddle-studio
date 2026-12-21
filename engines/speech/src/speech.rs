//! The two speech models, loaded on request and kept until another one is asked for.

use crate::protocol::{ErrorCode, MAX_TEXT_BYTES};
use sherpa_onnx::{
    GenerationConfig, OfflineRecognizer, OfflineRecognizerConfig, OfflineTts, OfflineTtsConfig,
};
use std::path::Path;

pub type Failure = (ErrorCode, String);

/// The longest recording Studio sends (two minutes) plus a little slack.
const MAX_RECOGNIZED_SECONDS: usize = 125;
/// The speeds Studio sends; 1.0 is the voice's own.
const SPEEDS: std::ops::RangeInclusive<f32> = 0.5..=2.0;
/// At most this many threads speak; more do not make a sentence faster.
const MAX_VOICE_THREADS: usize = 2;
/// At most this many threads listen.
const MAX_RECOGNIZER_THREADS: usize = 4;

#[derive(Default)]
pub struct Engine {
    voice: Option<(Vec<String>, OfflineTts)>,
    recognizer: Option<(Vec<String>, OfflineRecognizer)>,
}

/// The threads a model may use: the computer's cores, at most `cap`.
fn threads(cap: usize) -> i32 {
    std::thread::available_parallelism()
        .map(|n| n.get().min(cap))
        .unwrap_or(1) as i32
}

fn require_files(paths: &[&str]) -> Result<(), Failure> {
    for path in paths {
        if path.contains('\0') {
            return Err((ErrorCode::LoadFailed, format!("{path:?} is no path")));
        }
        if !Path::new(path).exists() {
            return Err((ErrorCode::LoadFailed, format!("{path} does not exist")));
        }
    }
    Ok(())
}

impl Engine {
    /// Loads a voice that reads either espeak-ng's data (`data_dir`) or a lexicon with its text
    /// rules (`rule_fsts`), never both.
    pub fn load_voice(
        &mut self,
        model: &str,
        tokens: &str,
        data_dir: Option<&str>,
        lexicon: Option<&str>,
        rule_fsts: &[String],
    ) -> Result<(), Failure> {
        let pronunciation = match (data_dir, lexicon) {
            (Some(data_dir), None) if rule_fsts.is_empty() => data_dir,
            (None, Some(lexicon)) => lexicon,
            _ => {
                return Err((
                    ErrorCode::BadRequest,
                    "a voice reads either espeak-ng data or a lexicon with its rules".to_owned(),
                ))
            }
        };
        let mut key = vec![
            model.to_owned(),
            tokens.to_owned(),
            pronunciation.to_owned(),
        ];
        key.extend(rule_fsts.iter().cloned());
        if self
            .voice
            .as_ref()
            .is_some_and(|(loaded, _)| *loaded == key)
        {
            return Ok(());
        }
        let mut files = vec![model, tokens, pronunciation];
        files.extend(rule_fsts.iter().map(String::as_str));
        require_files(&files)?;
        if rule_fsts.iter().any(|rule| rule.contains(',')) {
            return Err((
                ErrorCode::LoadFailed,
                "a rule path contains a comma".to_owned(),
            ));
        }
        self.voice = None;
        let mut config = OfflineTtsConfig::default();
        config.model.vits.model = Some(model.to_owned());
        config.model.vits.tokens = Some(tokens.to_owned());
        if lexicon.is_some() {
            config.model.vits.lexicon = Some(pronunciation.to_owned());
            config.rule_fsts = Some(rule_fsts.join(","));
        } else {
            config.model.vits.data_dir = Some(pronunciation.to_owned());
        }
        config.model.num_threads = threads(MAX_VOICE_THREADS);
        config.model.debug = false;
        let tts = OfflineTts::create(&config).ok_or_else(|| {
            (
                ErrorCode::LoadFailed,
                format!("the voice {model} could not be loaded"),
            )
        })?;
        self.voice = Some((key, tts));
        Ok(())
    }

    pub fn load_recognizer(
        &mut self,
        encoder: &str,
        decoder: &str,
        tokens: &str,
    ) -> Result<(), Failure> {
        let key = vec![encoder.to_owned(), decoder.to_owned(), tokens.to_owned()];
        if self
            .recognizer
            .as_ref()
            .is_some_and(|(loaded, _)| *loaded == key)
        {
            return Ok(());
        }
        require_files(&[encoder, decoder, tokens])?;
        self.recognizer = None;
        let mut config = OfflineRecognizerConfig::default();
        config.model_config.whisper.encoder = Some(encoder.to_owned());
        config.model_config.whisper.decoder = Some(decoder.to_owned());
        config.model_config.whisper.task = Some("transcribe".to_owned());
        config.model_config.tokens = Some(tokens.to_owned());
        config.model_config.num_threads = threads(MAX_RECOGNIZER_THREADS);
        config.model_config.debug = false;
        let recognizer = OfflineRecognizer::create(&config).ok_or_else(|| {
            (
                ErrorCode::LoadFailed,
                format!("the recognizer {encoder} could not be loaded"),
            )
        })?;
        self.recognizer = Some((key, recognizer));
        Ok(())
    }

    /// Speaks `text`; `cancelled` is asked while the samples are being generated.
    pub fn synthesize(
        &self,
        text: &str,
        speed: f32,
        cancelled: impl Fn() -> bool + 'static,
    ) -> Result<(u32, Vec<f32>), Failure> {
        let (_, tts) = self
            .voice
            .as_ref()
            .ok_or_else(|| (ErrorCode::NotLoaded, "no voice is loaded".to_owned()))?;
        if text.len() > MAX_TEXT_BYTES {
            return Err((
                ErrorCode::BadRequest,
                format!("a text of {} bytes is too long", text.len()),
            ));
        }
        if text.contains('\0') {
            return Err((
                ErrorCode::BadRequest,
                "the text contains a NUL character".to_owned(),
            ));
        }
        if !SPEEDS.contains(&speed) {
            return Err((
                ErrorCode::BadRequest,
                format!("the speed {speed} is out of range"),
            ));
        }
        let config = GenerationConfig {
            speed,
            ..GenerationConfig::default()
        };
        // Returning false stops the generation early.
        let callback = move |_: &[f32], _: f32| !cancelled();
        let audio = tts
            .generate_with_config(text, &config, Some(callback))
            .ok_or_else(|| {
                (
                    ErrorCode::SynthesisFailed,
                    "no audio was generated".to_owned(),
                )
            })?;
        let rate = u32::try_from(audio.sample_rate()).map_err(|_| {
            (
                ErrorCode::SynthesisFailed,
                "the voice reported no sample rate".to_owned(),
            )
        })?;
        Ok((rate, audio.samples().to_vec()))
    }

    /// Writes down what `samples` say, in the language Whisper hears in them.
    pub fn recognize(&self, sample_rate: u32, samples: &[f32]) -> Result<String, Failure> {
        let (_, recognizer) = self
            .recognizer
            .as_ref()
            .ok_or_else(|| (ErrorCode::NotLoaded, "no recognizer is loaded".to_owned()))?;
        if sample_rate == 0 || i32::try_from(sample_rate).is_err() {
            return Err((
                ErrorCode::BadRequest,
                format!("{sample_rate} is no sample rate"),
            ));
        }
        if samples.len() > sample_rate as usize * MAX_RECOGNIZED_SECONDS {
            return Err((
                ErrorCode::BadRequest,
                "the recording is too long".to_owned(),
            ));
        }
        let stream = recognizer.create_stream();
        stream.accept_waveform(sample_rate as i32, samples);
        recognizer.decode(&stream);
        let result = stream.get_result().ok_or_else(|| {
            (
                ErrorCode::RecognitionFailed,
                "no result was decoded".to_owned(),
            )
        })?;
        Ok(result.text.trim().to_owned())
    }
}
