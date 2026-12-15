//! Finds the converted Maia 3 weights that are compiled into the executable.

use std::{env, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-env-changed=MAIA3_WEIGHTS");
    let package = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("set by cargo"));
    // `join` keeps an absolute path as it is.
    let weights = package
        .join(env::var_os("MAIA3_WEIGHTS").unwrap_or_else(|| "weights/maia3-5m.weights".into()));
    println!("cargo:rerun-if-changed={}", weights.display());
    assert!(
        weights.is_file(),
        "Maia 3 weights not found at {}. Create them with: python3 convert_weights.py weights/maia3-5m.weights (see README.md)",
        weights.display()
    );
    println!("cargo:rustc-env=MAIA3_WEIGHTS_FILE={}", weights.display());
}
