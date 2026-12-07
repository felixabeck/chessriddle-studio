# ChessRiddle Studio patch to tempfile

Upstream: tempfile 3.26.0, from the Cargo registry. The complete crate is retained except for
Cargo.lock and the registry's `.cargo-ok` marker. Dependency resolution uses the application's
lockfile.

The patch is in src/util.rs `create_helper`: the name generator is seeded from system randomness
(`getrandom`, the crate's default feature) before the first attempt, not only before the fourth.
Upstream seeds fastrand's thread-local generator from `Instant::now()` and the thread id alone, so
concurrent processes draw the same names. A probe on a GitHub `windows-latest` runner
(f-20261206-08, run 47760813075) measured 28 and 26 duplicate first names in two rounds of 30,000
short-lived processes. A duplicate of a live file answers `ERROR_FILE_EXISTS` and is retried, but a
duplicate of a name still pending deletion answers `ERROR_ACCESS_DENIED`, which `create_helper`
does not retry: the call fails (2 of 30,000 in the second round, and `tempdir()` once in a
30,000-process round of the unmodified crate). This is what failed
`fs::tests::extract_zip_non_archive_returns_fixed_error` in Test run 47692540170, and it reaches
the application's own temporary files (Chess.com import staging) on Windows as well.

src/lib.rs carries `#![allow(warnings, clippy::all)]` so upstream code stays outside the
application's lint ratchet, as in vendor/pgn-reader. tests/namedtempfile.rs `test_reseed` expects one
attempt instead of four after re-seeding the thread generator, which is the patched behaviour.
All other upstream bytes are unchanged.

Removal: drop this directory and its `[patch.crates-io]` entry (and the matching entry in
scripts/check-rust-release-surface.mjs) once an upstream tempfile release seeds its first name
from system randomness or retries a delete-pending collision.
