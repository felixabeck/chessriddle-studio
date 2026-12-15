//! Maia 3 as a UCI engine: it plays the move a human of the chosen rating would play.

mod engine;
mod game;
mod net;
mod weights;

use engine::{Engine, Next};
use std::{
    io::{self, BufRead, Write},
    process::ExitCode,
};

const WEIGHTS: &[u8] = include_bytes!(env!("MAIA3_WEIGHTS_FILE"));

fn load() -> Result<net::Net, String> {
    net::Net::new(weights::Weights::parse(WEIGHTS)?)
}

fn run() -> Result<(), String> {
    let net = load()?;
    let mut engine = Engine::new(&net, fastrand::Rng::new());
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().split(b'\n') {
        let line = line.map_err(|error| error.to_string())?;
        match engine.command(&String::from_utf8_lossy(&line), &mut out) {
            Ok(Next::Continue) => {}
            Ok(Next::Quit) => break,
            // The chess program is gone.
            Err(error) if error.kind() == io::ErrorKind::BrokenPipe => break,
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            let _ = writeln!(io::stderr(), "maia3: {error}");
            ExitCode::FAILURE
        }
    }
}
