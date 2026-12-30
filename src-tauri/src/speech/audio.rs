//! The audio device: opened on its own thread while a job plays (the device stream cannot move
//! between threads on every system), released when the last output on it is dropped.

use crate::error::Error;
use crate::speech::playback::AudioOutput;
use std::num::NonZero;
use std::sync::mpsc;
use std::time::Duration;

/// The open device and how many outputs hold it. A job that replaces another opens its output
/// before the old one is dropped, so the device closes only when the last one goes.
struct Device<S> {
    sink: Option<S>,
    users: usize,
}

impl<S> Device<S> {
    const fn new() -> Self {
        Self {
            sink: None,
            users: 0,
        }
    }

    /// The device for one more output, opened first if nothing holds it.
    fn open(&mut self, open: impl FnOnce() -> Result<S, String>) -> Result<&S, String> {
        let sink = match self.sink.take() {
            Some(sink) => sink,
            None => open()?,
        };
        self.users += 1;
        Ok(self.sink.insert(sink))
    }

    /// One output went; the last one closes the device.
    fn close(&mut self) {
        self.users = self.users.saturating_sub(1);
        if self.users == 0 {
            self.sink = None;
        }
    }
}

enum DeviceCommand {
    Open(tokio::sync::oneshot::Sender<Result<rodio::mixer::Mixer, String>>),
    Close,
}

/// The thread that owns the output device.
#[derive(Clone)]
pub(crate) struct AudioDevice {
    commands: mpsc::Sender<DeviceCommand>,
}

impl AudioDevice {
    pub(crate) fn start() -> Self {
        let (commands, receiver) = mpsc::channel::<DeviceCommand>();
        std::thread::Builder::new()
            .name("speech-audio".into())
            .spawn(move || {
                let mut device = Device::new();
                while let Ok(command) = receiver.recv() {
                    match command {
                        DeviceCommand::Open(reply) => {
                            let opened = device.open(|| {
                                let mut sink = rodio::DeviceSinkBuilder::open_default_sink()
                                    .map_err(|error| error.to_string())?;
                                sink.log_on_drop(false);
                                Ok(sink)
                            });
                            match opened {
                                Ok(sink) => {
                                    // An opener that gave up never makes an output, so its count goes.
                                    if reply.send(Ok(sink.mixer().clone())).is_err() {
                                        device.close();
                                    }
                                }
                                Err(error) => {
                                    let _ = reply.send(Err(error));
                                }
                            }
                        }
                        DeviceCommand::Close => device.close(),
                    }
                }
            })
            // A thread that cannot start at app start is an unusable system, not a user input.
            .expect("the speech audio thread starts");
        Self { commands }
    }

    /// An output on the default device; dropping the last output closes the device again.
    pub(crate) async fn open(&self) -> Result<RodioOutput, Error> {
        let (reply, answer) = tokio::sync::oneshot::channel();
        self.commands
            .send(DeviceCommand::Open(reply))
            .map_err(|_| Error::Conflict("the audio thread has ended".into()))?;
        let mixer = answer
            .await
            .map_err(|_| Error::Conflict("the audio thread has ended".into()))?
            .map_err(|error| {
                log::warn!("speech audio output failed to open: {error}");
                Error::Conflict("no audio output is available".into())
            })?;
        Ok(RodioOutput::new(mixer, self.commands.clone()))
    }
}

/// A job's queue on the open device.
pub(crate) struct RodioOutput {
    player: rodio::Player,
    mixer: rodio::mixer::Mixer,
    device: mpsc::Sender<DeviceCommand>,
}

impl RodioOutput {
    fn new(mixer: rodio::mixer::Mixer, device: mpsc::Sender<DeviceCommand>) -> Self {
        Self {
            player: rodio::Player::connect_new(&mixer),
            mixer,
            device,
        }
    }
}

impl AudioOutput for RodioOutput {
    fn append(&mut self, sample_rate: u32, samples: Vec<f32>) {
        let (Some(channels), Some(rate)) = (NonZero::new(1), NonZero::new(sample_rate)) else {
            return;
        };
        self.player
            .append(rodio::buffer::SamplesBuffer::new(channels, rate, samples));
    }

    fn queued(&self) -> usize {
        self.player.len()
    }

    fn position(&self) -> Duration {
        self.player.get_pos()
    }

    fn pause(&mut self) {
        self.player.pause();
    }

    fn resume(&mut self) {
        self.player.play();
    }

    fn clear(&mut self) {
        // A new player, because rodio's own `clear` waits until the device has taken the queue,
        // which a device that is gone never does. Dropping the old player ends its sounds.
        let player = rodio::Player::connect_new(&self.mixer);
        player.set_volume(self.player.volume());
        if self.player.is_paused() {
            player.pause();
        }
        self.player = player;
    }

    fn set_volume(&mut self, volume: f32) {
        self.player.set_volume(volume);
    }
}

impl Drop for RodioOutput {
    fn drop(&mut self) {
        self.player.stop();
        let _ = self.device.send(DeviceCommand::Close);
    }
}

#[cfg(test)]
mod tests {
    use super::{Device, RodioOutput};
    use crate::speech::playback::AudioOutput;
    use std::cell::Cell;
    use std::num::NonZero;
    use std::rc::Rc;
    use std::sync::mpsc;
    use std::time::Duration;

    const RATE: u32 = 48_000;

    /// An output on a mixer that the test reads in place of a device.
    fn output() -> (RodioOutput, rodio::mixer::MixerSource) {
        let (mixer, source) =
            rodio::mixer::mixer(NonZero::new(1).unwrap(), NonZero::new(RATE).unwrap());
        (RodioOutput::new(mixer, mpsc::channel().0), source)
    }

    /// The loudest of the next 100 ms the device would play.
    fn loudest(source: &mut rodio::mixer::MixerSource) -> f32 {
        source
            .take(RATE as usize / 10)
            .fold(0.0, |loudest, sample| loudest.max(sample.abs()))
    }

    /// Clears the output and passes the next 10 ms: rodio looks every 5 ms whether a sound ended.
    fn clear(output: &mut RodioOutput, source: &mut rodio::mixer::MixerSource) {
        output.clear();
        source.take(RATE as usize / 100).for_each(drop);
    }

    #[test]
    fn clearing_returns_when_the_device_is_gone() {
        let (mut output, source) = output();
        output.append(RATE, vec![1.0; 10]);
        output.append(RATE, vec![1.0; 10]);
        drop(source);
        let (cleared, done) = mpsc::channel();
        // On its own thread: a clear that waits for the device would hang the test.
        std::thread::spawn(move || {
            output.clear();
            let _ = cleared.send(output.queued());
        });
        assert_eq!(done.recv_timeout(Duration::from_secs(5)), Ok(0));
    }

    #[test]
    fn clearing_ends_what_was_queued_and_keeps_volume_and_pause() {
        let (mut output, mut source) = output();
        let second = RATE as usize;
        output.set_volume(0.5);
        output.append(RATE, vec![1.0; second]);
        assert_eq!(loudest(&mut source), 0.5);
        assert!(output.position() > Duration::ZERO);

        clear(&mut output, &mut source);
        assert_eq!(loudest(&mut source), 0.0, "the old speech is over");
        output.append(RATE, vec![0.5; second]);
        assert_eq!(loudest(&mut source), 0.25, "it speaks on at the volume");

        output.pause();
        clear(&mut output, &mut source);
        output.append(RATE, vec![1.0; second]);
        assert_eq!(loudest(&mut source), 0.0, "still paused");
        assert_eq!(output.position(), Duration::ZERO);
        output.resume();
        assert_eq!(loudest(&mut source), 0.5);
    }

    /// A sink that keeps count of how many sinks are open.
    struct FakeSink(Rc<Cell<usize>>);

    impl Drop for FakeSink {
        fn drop(&mut self) {
            self.0.set(self.0.get() - 1);
        }
    }

    #[test]
    fn the_device_stays_open_while_a_replacing_job_holds_it() {
        let open = Rc::new(Cell::new(0));
        let opens = Cell::new(0);
        let opener = || {
            opens.set(opens.get() + 1);
            open.set(open.get() + 1);
            Ok(FakeSink(open.clone()))
        };
        let mut device = Device::new();
        assert!(device.open(opener).is_ok(), "the running job");
        assert!(
            device.open(opener).is_ok(),
            "the job replacing it opens first"
        );
        assert_eq!(opens.get(), 1, "the second output shares the open device");
        device.close();
        assert_eq!(
            open.get(),
            1,
            "the old job's drop must not close the new job's device"
        );
        device.close();
        assert_eq!(open.get(), 0, "the last output closes the device");
        // A close with nothing open never underflows, and the next open opens again.
        device.close();
        assert!(device.open(opener).is_ok());
        assert_eq!((opens.get(), open.get()), (2, 1));
    }

    #[test]
    fn a_device_that_fails_to_open_holds_no_output() {
        let mut device = Device::<FakeSink>::new();
        assert!(device.open(|| Err("no device".to_owned())).is_err());
        assert_eq!(device.users, 0);
    }
}
