# ChessRiddle Studio patch to scid_parse

Upstream: scid_parse 0.1.0 (GPL-2.0-or-later), from the Cargo registry
(https://github.com/arnsholt/scid_parse). The complete crate is retained except for its
Cargo.lock, `.gitignore` and the registry's VCS marker. Dependency resolution uses the
application's lockfile. ChessRiddle Studio uses it to import SCID databases (`.si4`, `.si5`);
`src-tauri/src/native_databases/scid_reader.rs` renders each game as PGN.

Every patch is marked in the source with "ChessRiddle Studio patch". Each one reaches the
application from a user-picked file, and each is guarded by a test in
`src-tauri/src/native_databases/scid_tests.rs` (the crate's own tests are not run by the
application):

A. Encoding. Names, tags and comments were decoded with `String::from_utf8_lossy`. Scid 4.7 and
   later store UTF-8, but older Scid and Scid vs. PC store the bytes of the imported PGN,
   typically Windows-1252, which came out as "M�ller". `parse::decode_text` keeps valid UTF-8 and
   reads anything else as Windows-1252, with the C1 table of the application's
   `db::decode_pgn_text` (duplicated: the crate cannot depend on the application). Call sites:
   `v4.rs` name table (2), `v5.rs` name table, `parse.rs` `read_string` and `read_cstring`.
   Guards: `windows_1252_names_are_read_as_windows_1252` (0xA0–0xFF),
   `windows_1252_punctuation_and_letters_from_0x80_to_0x9f_are_read` (the C1 table), and
   `parse::decode_tests` in the crate.

B. Bounded allocation. `v5.rs` allocated `vec![0; length]` with a 61-bit length read from `.sn5`
   before reading the string, so one damaged byte could request terabytes and abort the process.
   A length longer than the `.sn5` file is now `Io(InvalidData)`.
   Guard: `an_oversized_name_length_is_unreadable_not_an_allocation`.

C. Bounded recursion. `gamebase.rs` `read_variation` recursed once per nesting level without a
   bound, so a damaged game could overflow the stack (an abort). Nesting deeper than
   `MAX_VARIATION_DEPTH` (256) is the new `ReadError::VariationTooDeep`.
   Guard: `variations_nest_to_the_limit_and_a_deeper_game_alone_is_skipped` (256 levels read,
   257 skipped; fails with the bound removed).

D. Format fixes, checked against Scid 5's `src/codec_scid4.cpp`:
   - `.sn4` frequencies take two bytes from 256 on (`>= 256`, upstream `> 256`), else every name
     after a name used exactly 256 times is misread;
   - an empty name table (`count == 0`) reads no first entry, so an empty database opens;
   - a `.si5` whose length is not a multiple of 56 bytes is `Io(InvalidData)`;
   - a game from a set-up position decodes its first move for the side to move in that position
     (upstream always White), so Black-to-move positions read correctly.
   Guards: `a_name_used_exactly_256_times_keeps_every_name_in_place` (fixture `frequency256.*`),
   `an_empty_database_imports_nothing_without_an_error`, `an_index_of_partial_entries_is_unreadable`,
   `both_scid_versions_import_every_game_with_its_names_moves_and_annotations` (game 4).

E. `pub use v4::IndexEntryV4; pub use v5::IndexEntryV5;` in `lib.rs`, so the application can name
   the two database types.

`src/lib.rs` carries `#![allow(warnings, clippy::all)]`, as in `vendor/pgn-reader`, keeping
upstream code outside the application's lint ratchet. All other upstream bytes are unchanged.

Panics are not patched one by one: the application opens the database and reads each game inside
`catch_unwind` (`scid_reader.rs`), and `damaged_bytes_never_unwind_out_of_the_reader` changes every
byte of both fixture sets to prove it.

Removal: drop this directory, its `[patch.crates-io]` entry in `src-tauri/Cargo.toml` and the
matching entry in `scripts/check-rust-release-surface.mjs` (and its test case) once an upstream
release carries A–E, or replace the reader with another that passes the same tests.
