//! Reads an answer aloud: one job at a time, chunk by chunk.
//!
//! A job is the renderer's: its id, the ordered chunks (text, pause after, paragraph, optional
//! marker), the voice, the speed and the volume. The job synthesizes at most one chunk ahead,
//! queues each chunk's speech with its pause on the audio output, and reports through
//! `SpeechPlayback` when a chunk starts and when the job ends. Starting a job ends the running one
//! (`replaced`); pause, resume, stop, skip and a new speed apply only to the job they name. A new
//! speed says the chunk being spoken again from its start. A lookahead that belongs to a stopped,
//! skipped, replaced or restarted part is cancelled at the helper and never played.

use crate::speech::helper::{HelperFailure, Speech};
use crate::speech::session::CurrentSession;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// How often a running job looks at the audio queue and its controls.
const TICK: Duration = Duration::from_millis(30);
/// Looks in a row at an unpaused queue with speech in it that did not move, after which the output
/// counts as gone: three seconds. Counted in looks, because a clock may run on while the computer
/// sleeps.
const STALLED_TICKS: u32 = 100;
/// The longest pause a chunk may ask for after itself.
pub(crate) const MAX_PAUSE_MS: u32 = 5_000;
/// Chunks of one job: a long answer, read sentence by sentence.
pub(crate) const MAX_CHUNKS: usize = 2_000;
const SPEEDS: std::ops::RangeInclusive<f32> = 0.5..=3.0;

/// One piece of an answer to speak.
#[derive(Clone, Debug, PartialEq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpeechChunk {
    pub text: String,
    /// Silence after the chunk, in milliseconds.
    pub pause_after_ms: u32,
    /// The paragraph the chunk belongs to; skipping goes to the next paragraph.
    pub paragraph: u32,
    /// What the renderer marks while the chunk is spoken (a move of a line), if anything.
    #[serde(default)]
    pub marker: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PlaybackControl {
    Pause,
    Resume,
    Stop,
    SkipParagraph,
    /// Reads on at this speed, from the start of the chunk being spoken.
    SetSpeed(f32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PlaybackEndReason {
    Finished,
    Stopped,
    Replaced,
    Failed,
}

/// What a reading job reports; the renderer drops events of other job ids.
#[derive(Clone, Debug, Serialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SpeechPlayback {
    pub job_id: String,
    pub kind: SpeechPlaybackKind,
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum SpeechPlaybackKind {
    /// Chunk `index` started; an unmarked chunk clears the renderer's spoken-move mark.
    #[serde(rename_all = "camelCase")]
    ChunkStarted {
        index: u32,
        #[specta(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        marker: Option<String>,
    },
    /// The job ended; `error` only with `failed`.
    #[serde(rename_all = "camelCase")]
    Ended {
        reason: PlaybackEndReason,
        #[specta(optional)]
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<crate::error::ErrorPayload>,
    },
}

/// The audio output a job plays on; `RodioOutput` in the app, a fake in tests.
pub(crate) trait AudioOutput: Send {
    /// Queues mono samples at `sample_rate`.
    fn append(&mut self, sample_rate: u32, samples: Vec<f32>);
    /// Sources not yet finished, the playing one included.
    fn queued(&self) -> usize;
    /// How far the playing source is. It moves on for as long as a device plays the queue unpaused.
    fn position(&self) -> Duration;
    fn pause(&mut self);
    fn resume(&mut self);
    fn clear(&mut self);
    fn set_volume(&mut self, volume: f32);
}

/// What synthesizes a chunk for a job.
pub(crate) trait Synthesizer: Send + Sync {
    fn synthesize(
        &self,
        text: String,
        speed: f32,
        cancelled: Arc<AtomicBool>,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<Speech, HelperFailure>> + Send + '_>,
    >;
}

/// The controls of the running job, shared with the commands that address it.
#[derive(Default)]
pub(crate) struct JobControls {
    paused: AtomicBool,
    /// Stop or replacement; `replaced` says which.
    ended: AtomicBool,
    replaced: AtomicBool,
    /// Raised once per skip request.
    skips: AtomicU32,
    /// The bits of the speed asked for since the job started; 0 while none was.
    speed: AtomicU32,
}

impl JobControls {
    pub(crate) fn apply(&self, control: PlaybackControl) {
        match control {
            PlaybackControl::Pause => self.paused.store(true, Ordering::SeqCst),
            PlaybackControl::Resume => self.paused.store(false, Ordering::SeqCst),
            PlaybackControl::Stop => self.ended.store(true, Ordering::SeqCst),
            PlaybackControl::SkipParagraph => {
                self.skips.fetch_add(1, Ordering::SeqCst);
            }
            PlaybackControl::SetSpeed(speed) => {
                self.speed.store(speed.to_bits(), Ordering::SeqCst);
            }
        }
    }

    pub(crate) fn replace(&self) {
        self.replaced.store(true, Ordering::SeqCst);
        self.ended.store(true, Ordering::SeqCst);
    }

    /// The speed asked for since the job started, if any.
    fn speed(&self) -> Option<f32> {
        match self.speed.load(Ordering::SeqCst) {
            0 => None,
            bits => Some(f32::from_bits(bits)),
        }
    }

    fn end_reason(&self) -> Option<PlaybackEndReason> {
        self.ended.load(Ordering::SeqCst).then(|| {
            if self.replaced.load(Ordering::SeqCst) {
                PlaybackEndReason::Replaced
            } else {
                PlaybackEndReason::Stopped
            }
        })
    }
}

/// Checks a control the renderer sent: a speed must be in range.
pub(crate) fn validate_control(control: PlaybackControl) -> Result<(), crate::error::Error> {
    match control {
        PlaybackControl::SetSpeed(speed) => validate_speed(speed),
        _ => Ok(()),
    }
}

fn validate_speed(speed: f32) -> Result<(), crate::error::Error> {
    if SPEEDS.contains(&speed) {
        return Ok(());
    }
    Err(crate::error::Error::InvalidInput(format!(
        "{speed} is no speech rate"
    )))
}

/// Checks a job the renderer asked for: bounded, with a speed and volume in range.
pub(crate) fn validate_job(
    chunks: &[SpeechChunk],
    speed: f32,
    volume: f32,
) -> Result<(), crate::error::Error> {
    use crate::error::Error;
    if chunks.is_empty() || chunks.len() > MAX_CHUNKS {
        return Err(Error::InvalidInput(format!(
            "{} chunks are no reading job",
            chunks.len()
        )));
    }
    validate_speed(speed)?;
    if !(0.0..=1.0).contains(&volume) {
        return Err(Error::InvalidInput(format!("{volume} is no volume")));
    }
    if chunks
        .iter()
        .any(|chunk| chunk.pause_after_ms > MAX_PAUSE_MS)
    {
        return Err(Error::InvalidInput("a pause is too long".into()));
    }
    Ok(())
}

/// What one chunk turned into: its speech with the pause appended, or nothing for an empty text.
/// A faster reading pauses as much shorter as it speaks; a slower one keeps the pauses.
fn with_pause(speech: Speech, pause_after_ms: u32, speed: f32) -> (u32, Vec<f32>) {
    let mut samples = speech.samples;
    let pause = f64::from(pause_after_ms) / f64::from(speed.max(1.0));
    let silence = (f64::from(speech.sample_rate) * pause / 1000.0) as usize;
    samples.resize(samples.len() + silence, 0.0);
    (speech.sample_rate, samples)
}

/// A synthesis started for one chunk, with the flag that cancels it.
struct Pending {
    index: usize,
    speed: f32,
    cancelled: Arc<AtomicBool>,
    result: tokio::task::JoinHandle<Result<Speech, HelperFailure>>,
}

/// Runs one job to its end and returns why it ended. `emit` reports chunk starts.
pub(crate) async fn run_job<O: AudioOutput>(
    chunks: Vec<SpeechChunk>,
    mut speed: f32,
    volume: f32,
    output: &mut O,
    synthesizer: Arc<dyn Synthesizer>,
    controls: Arc<JobControls>,
    emit: &(dyn Fn(SpeechPlaybackKind) + Sync),
) -> (PlaybackEndReason, Option<crate::error::Error>) {
    output.set_volume(volume);
    let start = |index: usize, speed: f32| -> Pending {
        let cancelled = Arc::new(AtomicBool::new(false));
        let text = chunks[index].text.clone();
        let synthesizer = synthesizer.clone();
        let flag = cancelled.clone();
        Pending {
            index,
            speed,
            cancelled,
            result: tokio::spawn(async move { synthesizer.synthesize(text, speed, flag).await }),
        }
    };
    // Chunk indexes queued on the output, oldest first; the front one is playing.
    let mut queued: std::collections::VecDeque<usize> = Default::default();
    let mut announced: Option<usize> = None;
    let mut next = 0usize;
    let mut pending: Option<Pending> = None;
    let mut skips_seen = controls.skips.load(Ordering::SeqCst);
    let mut paused = false;
    // What the queue looked like last, and for how many looks it has not moved.
    let mut progress = (0, Duration::ZERO);
    let mut stalled = 0;
    let cancel = |pending: &mut Option<Pending>| {
        if let Some(pending) = pending.take() {
            pending.cancelled.store(true, Ordering::SeqCst);
            pending.result.abort();
        }
    };
    loop {
        if let Some(reason) = controls.end_reason() {
            cancel(&mut pending);
            output.clear();
            return (reason, None);
        }
        // Chunks that finished playing leave the queue.
        while queued.len() > output.queued() {
            queued.pop_front();
        }
        // The chunk being spoken, or about to be.
        let current = queued
            .front()
            .or(pending.as_ref().map(|p| &p.index))
            .copied()
            .unwrap_or(next);
        let mut go_to = None;
        let skips = controls.skips.load(Ordering::SeqCst);
        if skips != skips_seen {
            skips_seen = skips;
            let paragraph = chunks.get(current).map(|chunk| chunk.paragraph);
            go_to = Some(
                chunks
                    .iter()
                    .position(|chunk| Some(chunk.paragraph) > paragraph)
                    .unwrap_or(chunks.len()),
            );
        }
        if let Some(wanted) = controls.speed().filter(|wanted| *wanted != speed) {
            speed = wanted;
            go_to = go_to.or(Some(current));
        }
        if let Some(index) = go_to {
            cancel(&mut pending);
            output.clear();
            queued.clear();
            announced = None;
            next = index;
        }
        let wants_pause = controls.paused.load(Ordering::SeqCst);
        if wants_pause != paused {
            paused = wants_pause;
            if paused {
                output.pause();
            } else {
                output.resume();
            }
        }
        // The system does not say reliably that an output ended, so the queue has to show it.
        let seen = (output.queued(), output.position());
        if paused || seen.0 == 0 || seen != progress {
            progress = seen;
            stalled = 0;
        } else {
            stalled += 1;
        }
        if stalled >= STALLED_TICKS {
            cancel(&mut pending);
            output.clear();
            return (
                PlaybackEndReason::Failed,
                Some(crate::error::Error::Conflict(
                    "the audio output stopped playing".into(),
                )),
            );
        }
        if let Some(&playing) = queued.front() {
            if announced != Some(playing) {
                announced = Some(playing);
                emit(SpeechPlaybackKind::ChunkStarted {
                    index: playing as u32,
                    marker: chunks[playing].marker.clone(),
                });
            }
        }
        // At most one chunk ahead of the one playing.
        if pending.is_none() && next < chunks.len() && queued.len() < 2 {
            pending = Some(start(next, speed));
            next += 1;
        }
        if let Some(job) = pending.as_mut() {
            if job.result.is_finished() {
                let job = pending.take().expect("checked above");
                match job.result.await {
                    Ok(Ok(speech)) => {
                        let pause = chunks[job.index].pause_after_ms;
                        let (rate, samples) = with_pause(speech, pause, job.speed);
                        output.append(rate, samples);
                        queued.push_back(job.index);
                    }
                    Ok(Err(HelperFailure::Cancelled)) => {}
                    Ok(Err(failure)) => {
                        output.clear();
                        return (PlaybackEndReason::Failed, Some(failure.into()));
                    }
                    Err(join) => {
                        output.clear();
                        return (
                            PlaybackEndReason::Failed,
                            Some(crate::error::Error::Conflict(format!(
                                "a synthesis task failed: {join}"
                            ))),
                        );
                    }
                }
                continue;
            }
        }
        if pending.is_none() && next >= chunks.len() && queued.is_empty() && output.queued() == 0 {
            return (PlaybackEndReason::Finished, None);
        }
        tokio::time::sleep(TICK).await;
    }
}

/// The running reading job.
#[derive(Default)]
pub(crate) struct PlaybackRegistry(CurrentSession<JobControls>);

impl PlaybackRegistry {
    /// Makes `job_id` the running job; the one it replaces ends as `replaced`.
    pub(crate) fn begin(&self, job_id: &str, window: &str) -> Arc<JobControls> {
        self.0.begin(job_id, window, JobControls::replace)
    }

    /// Applies `control` if `job_id` is the running job; false otherwise (a stale request).
    pub(crate) fn control(&self, job_id: &str, control: PlaybackControl) -> bool {
        self.0.with(job_id, |job| job.apply(control))
    }

    /// Stops whatever runs (voice input starting, a voice being removed, the app leaving).
    pub(crate) fn stop_all(&self) {
        self.0.with_any(|job| job.apply(PlaybackControl::Stop));
    }

    /// Stops the job a window started: its page is gone.
    pub(crate) fn stop_window(&self, window: &str) {
        self.0
            .with_window(window, |job| job.apply(PlaybackControl::Stop));
    }

    /// Forgets `job_id` once it ended, unless another job already replaced it.
    pub(crate) fn finish(&self, job_id: &str) {
        self.0.finish(job_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    /// An output whose queue the test empties by hand: `finish_one` ends the playing source.
    #[derive(Clone, Default)]
    struct FakeOutput(Arc<Mutex<FakeState>>);

    #[derive(Default)]
    struct FakeState {
        queue: VecDeque<usize>,
        appended: Vec<usize>,
        paused: bool,
        cleared: usize,
        volume: Option<f32>,
        /// The device is gone: the position stands still.
        lost: bool,
        /// The position: one millisecond on per look, while the device plays a source.
        moved: u64,
    }

    impl FakeOutput {
        fn finish_one(&self) {
            self.0.lock().unwrap().queue.pop_front();
        }
        fn state<T>(&self, read: impl FnOnce(&FakeState) -> T) -> T {
            read(&self.0.lock().unwrap())
        }
    }

    impl AudioOutput for FakeOutput {
        fn append(&mut self, _sample_rate: u32, samples: Vec<f32>) {
            let mut state = self.0.lock().unwrap();
            // The tests' speech is one sample whose value is the chunk index.
            let index = samples[0] as usize;
            state.queue.push_back(index);
            state.appended.push(index);
        }
        fn queued(&self) -> usize {
            self.0.lock().unwrap().queue.len()
        }
        fn position(&self) -> Duration {
            let mut state = self.0.lock().unwrap();
            if !state.lost && !state.paused && !state.queue.is_empty() {
                state.moved += 1;
            }
            Duration::from_millis(state.moved)
        }
        fn pause(&mut self) {
            self.0.lock().unwrap().paused = true;
        }
        fn resume(&mut self) {
            self.0.lock().unwrap().paused = false;
        }
        fn clear(&mut self) {
            let mut state = self.0.lock().unwrap();
            state.queue.clear();
            state.cleared += 1;
        }
        fn set_volume(&mut self, volume: f32) {
            self.0.lock().unwrap().volume = Some(volume);
        }
    }

    /// Speaks a chunk as one sample holding its index (the text is the index); "fail" fails.
    /// Records the cancel flags it was given.
    #[derive(Default)]
    struct FakeSynth {
        flags: Mutex<Vec<(String, Arc<AtomicBool>)>>,
        speeds: Mutex<Vec<(String, f32)>>,
        slow: bool,
    }

    impl Synthesizer for FakeSynth {
        fn synthesize(
            &self,
            text: String,
            speed: f32,
            cancelled: Arc<AtomicBool>,
        ) -> std::pin::Pin<
            Box<dyn std::future::Future<Output = Result<Speech, HelperFailure>> + Send + '_>,
        > {
            self.flags
                .lock()
                .unwrap()
                .push((text.clone(), cancelled.clone()));
            self.speeds.lock().unwrap().push((text.clone(), speed));
            let slow = self.slow;
            Box::pin(async move {
                if text == "fail" {
                    return Err(HelperFailure::Failed {
                        code: crate::speech::protocol::ErrorCode::SynthesisFailed,
                        message: "no".into(),
                    });
                }
                if slow {
                    while !cancelled.load(Ordering::SeqCst) {
                        tokio::time::sleep(Duration::from_millis(5)).await;
                    }
                    return Err(HelperFailure::Cancelled);
                }
                Ok(Speech {
                    sample_rate: 1000,
                    samples: vec![text.parse::<f32>().unwrap_or(0.0)],
                })
            })
        }
    }

    fn chunks(paragraphs: &[u32]) -> Vec<SpeechChunk> {
        paragraphs
            .iter()
            .enumerate()
            .map(|(index, &paragraph)| SpeechChunk {
                text: index.to_string(),
                pause_after_ms: 0,
                paragraph,
                marker: (index % 2 == 1).then(|| format!("move-{index}")),
            })
            .collect()
    }

    type Events = Arc<Mutex<Vec<SpeechPlaybackKind>>>;

    fn spawn_job(
        chunks: Vec<SpeechChunk>,
        output: FakeOutput,
        synth: Arc<FakeSynth>,
        controls: Arc<JobControls>,
    ) -> (
        tokio::task::JoinHandle<(PlaybackEndReason, Option<crate::error::Error>)>,
        Events,
    ) {
        let events: Events = Arc::default();
        let recorded = events.clone();
        let handle = tokio::spawn(async move {
            let mut output = output;
            let emit = move |kind: SpeechPlaybackKind| recorded.lock().unwrap().push(kind);
            run_job(chunks, 1.0, 0.4, &mut output, synth, controls, &emit).await
        });
        (handle, events)
    }

    async fn until(mut done: impl FnMut() -> bool) {
        for _ in 0..400 {
            if done() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("the condition never held");
    }

    fn started(events: &Events) -> Vec<(u32, Option<String>)> {
        events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|event| match event {
                SpeechPlaybackKind::ChunkStarted { index, marker } => {
                    Some((*index, marker.clone()))
                }
                SpeechPlaybackKind::Ended { .. } => None,
            })
            .collect()
    }

    #[tokio::test]
    async fn chunks_play_in_order_with_their_markers_and_the_job_finishes() {
        let output = FakeOutput::default();
        let (job, events) = spawn_job(
            chunks(&[0, 0, 1]),
            output.clone(),
            Arc::default(),
            Arc::default(),
        );
        for expected in 0..3 {
            until(|| output.state(|s| s.queue.front() == Some(&expected))).await;
            until(|| started(&events).len() == expected + 1).await;
            output.finish_one();
        }
        let (reason, error) = job.await.unwrap();
        assert_eq!(reason, PlaybackEndReason::Finished);
        assert!(error.is_none());
        assert_eq!(
            started(&events),
            [(0, None), (1, Some("move-1".into())), (2, None)]
        );
        assert_eq!(output.state(|s| s.volume), Some(0.4));
    }

    #[tokio::test]
    async fn at_most_one_chunk_is_synthesized_ahead() {
        let output = FakeOutput::default();
        let (job, _events) = spawn_job(
            chunks(&[0, 0, 0, 0]),
            output.clone(),
            Arc::default(),
            Arc::default(),
        );
        until(|| output.state(|s| s.appended.len() == 2)).await;
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(output.state(|s| s.appended.clone()), [0, 1]);
        job.abort();
    }

    #[tokio::test]
    async fn pause_holds_and_resume_continues_the_same_chunk() {
        let output = FakeOutput::default();
        let controls = Arc::new(JobControls::default());
        let (job, _events) = spawn_job(
            chunks(&[0, 0]),
            output.clone(),
            Arc::default(),
            controls.clone(),
        );
        until(|| output.state(|s| !s.queue.is_empty())).await;
        controls.apply(PlaybackControl::Pause);
        until(|| output.state(|s| s.paused)).await;
        assert_eq!(output.state(|s| s.queue.front().copied()), Some(0));
        controls.apply(PlaybackControl::Resume);
        until(|| output.state(|s| !s.paused)).await;
        assert_eq!(output.state(|s| s.queue.front().copied()), Some(0));
        job.abort();
    }

    #[tokio::test]
    async fn stop_and_replacement_end_the_job_and_cancel_the_lookahead() {
        for replace in [false, true] {
            let output = FakeOutput::default();
            let controls = Arc::new(JobControls::default());
            let synth = Arc::new(FakeSynth {
                slow: true,
                ..Default::default()
            });
            let (job, _events) = spawn_job(
                chunks(&[0, 0]),
                output.clone(),
                synth.clone(),
                controls.clone(),
            );
            until(|| !synth.flags.lock().unwrap().is_empty()).await;
            if replace {
                controls.replace();
            } else {
                controls.apply(PlaybackControl::Stop);
            }
            let (reason, error) = job.await.unwrap();
            // Only a failed job carries an error to the renderer.
            assert!(error.is_none());
            let expected = if replace {
                PlaybackEndReason::Replaced
            } else {
                PlaybackEndReason::Stopped
            };
            assert_eq!(reason, expected);
            assert!(
                synth.flags.lock().unwrap()[0].1.load(Ordering::SeqCst),
                "lookahead cancelled"
            );
            assert!(output.state(|s| s.cleared) > 0);
        }
    }

    #[tokio::test]
    async fn skipping_goes_to_the_next_paragraph_and_drops_what_was_queued() {
        let output = FakeOutput::default();
        let controls = Arc::new(JobControls::default());
        let (job, events) = spawn_job(
            chunks(&[0, 0, 0, 1, 1]),
            output.clone(),
            Arc::default(),
            controls.clone(),
        );
        until(|| output.state(|s| s.appended.len() == 2)).await;
        controls.apply(PlaybackControl::SkipParagraph);
        until(|| output.state(|s| s.queue.front() == Some(&3))).await;
        assert!(output.state(|s| s.cleared) > 0);
        assert!(
            !output.state(|s| s.appended.contains(&2)),
            "chunk 2 of the skipped paragraph never plays"
        );
        until(|| started(&events).iter().any(|(index, _)| *index == 3)).await;
        job.abort();
    }

    #[tokio::test]
    async fn a_new_speed_says_the_running_chunk_again_and_reads_on_at_it() {
        let output = FakeOutput::default();
        let controls = Arc::new(JobControls::default());
        let synth = Arc::new(FakeSynth::default());
        let (job, events) = spawn_job(
            chunks(&[0, 0, 1]),
            output.clone(),
            synth.clone(),
            controls.clone(),
        );
        until(|| output.state(|s| s.queue.front() == Some(&0) && s.queue.len() == 2)).await;
        output.finish_one();
        until(|| started(&events).len() == 2 && output.state(|s| s.queue.len() == 2)).await;
        // Paused: the chunk is said again only once the reading goes on.
        controls.apply(PlaybackControl::Pause);
        until(|| output.state(|s| s.paused)).await;
        controls.apply(PlaybackControl::SetSpeed(3.0));
        until(|| started(&events).len() == 3).await;
        until(|| output.state(|s| s.queue == [1, 2])).await;
        assert!(output.state(|s| s.paused && s.cleared == 1));
        // The renderer learns of the same chunk, with its marker, again.
        assert_eq!(
            started(&events),
            [
                (0, None),
                (1, Some("move-1".into())),
                (1, Some("move-1".into()))
            ]
        );
        assert_eq!(
            synth.speeds.lock().unwrap().clone(),
            [
                ("0".to_owned(), 1.0),
                ("1".to_owned(), 1.0),
                ("2".to_owned(), 1.0),
                ("1".to_owned(), 3.0),
                ("2".to_owned(), 3.0)
            ]
        );
        // The speed it already has restarts nothing.
        controls.apply(PlaybackControl::SetSpeed(3.0));
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(output.state(|s| s.cleared), 1);
        job.abort();
    }

    #[test]
    fn a_faster_reading_pauses_shorter_and_a_slower_one_as_long() {
        for (speed, silence) in [(3.0, 200), (1.0, 600), (0.5, 600)] {
            let speech = Speech {
                sample_rate: 1000,
                samples: vec![1.0; 10],
            };
            let (_, samples) = with_pause(speech, 600, speed);
            assert_eq!(samples.len(), 10 + silence, "{speed}");
        }
    }

    #[tokio::test]
    async fn a_failed_synthesis_ends_the_job_with_its_error() {
        let output = FakeOutput::default();
        let mut parts = chunks(&[0, 0]);
        parts[0].text = "fail".into();
        let (job, _events) = spawn_job(parts, output, Arc::default(), Arc::default());
        let (reason, error) = job.await.unwrap();
        assert_eq!(reason, PlaybackEndReason::Failed);
        assert!(error.is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn an_output_that_stops_playing_ends_the_job_as_failed() {
        let output = FakeOutput::default();
        let (job, _events) = spawn_job(
            chunks(&[0, 0]),
            output.clone(),
            Arc::default(),
            Arc::default(),
        );
        // The same chunk plays for longer than the limit, which is no stall while it moves on.
        until(|| output.state(|s| s.queue.len() == 2)).await;
        tokio::time::sleep(TICK * STALLED_TICKS * 3).await;
        assert!(!job.is_finished());
        output.0.lock().unwrap().lost = true;
        let (reason, error) = tokio::time::timeout(TICK * STALLED_TICKS * 2, job)
            .await
            .expect("the job ends by itself")
            .unwrap();
        assert_eq!(reason, PlaybackEndReason::Failed);
        assert!(error.is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn a_pause_and_a_wait_for_speech_are_no_stall() {
        let output = FakeOutput::default();
        let controls = Arc::new(JobControls::default());
        let (paused, _events) = spawn_job(
            chunks(&[0, 0]),
            output.clone(),
            Arc::default(),
            controls.clone(),
        );
        until(|| output.state(|s| s.queue.len() == 2)).await;
        controls.apply(PlaybackControl::Pause);
        let slow = Arc::new(FakeSynth {
            slow: true,
            ..Default::default()
        });
        let (waiting, _events) =
            spawn_job(chunks(&[0]), FakeOutput::default(), slow, Arc::default());
        tokio::time::sleep(TICK * STALLED_TICKS * 3).await;
        assert!(!paused.is_finished() && !waiting.is_finished());
        paused.abort();
        waiting.abort();
    }

    #[test]
    fn the_registry_controls_only_the_running_job_and_a_new_job_replaces_it() {
        let registry = PlaybackRegistry::default();
        let first = registry.begin("a", "main");
        assert!(registry.control("a", PlaybackControl::Pause));
        assert!(!registry.control("b", PlaybackControl::Stop));
        assert!(first.paused.load(Ordering::SeqCst));
        let _second = registry.begin("b", "main");
        assert_eq!(first.end_reason(), Some(PlaybackEndReason::Replaced));
        assert!(!registry.control("a", PlaybackControl::Resume));
        registry.finish("a");
        assert!(
            registry.control("b", PlaybackControl::Pause),
            "finishing an old job keeps the new one"
        );
    }

    #[test]
    fn jobs_outside_the_bounds_are_refused() {
        let ok = chunks(&[0]);
        assert!(validate_job(&ok, 1.0, 1.0).is_ok());
        assert!(validate_job(&[], 1.0, 1.0).is_err());
        assert!(validate_job(&ok, 3.0, 1.0).is_ok());
        assert!(validate_job(&ok, 3.1, 1.0).is_err());
        assert!(validate_control(PlaybackControl::SetSpeed(3.0)).is_ok());
        for speed in [0.0, 0.4, 3.1, f32::NAN] {
            assert!(validate_control(PlaybackControl::SetSpeed(speed)).is_err());
        }
        assert!(validate_control(PlaybackControl::Pause).is_ok());
        assert!(validate_job(&ok, 1.0, 1.5).is_err());
        let mut long_pause = chunks(&[0]);
        long_pause[0].pause_after_ms = MAX_PAUSE_MS + 1;
        assert!(validate_job(&long_pause, 1.0, 1.0).is_err());
    }
}
