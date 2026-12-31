# Refreshing a catalog database (Lumbra's Gigabase, Lichess broadcasts, TCEC, Ajedrez Data, Lichess puzzles)

Every catalog download comes from our own GitHub data release or from the author's official
release (Stockfish and Leela on GitHub; Maia is our own build), never from the En Croissant server (Felix,
2026-12-02; a test in `src/utils/db.test.ts` refuses an `encroissant.org` link).

`bash scripts/refresh-catalog-database.sh <lumbra|lichess|tcec|ajcorr> <YYYY-MM or YYYY-MM.N> <work dir>` runs every
step after the download — convert, finish and check, compress and size gate, sign the entry — and
stops on the first failed check; for Lichess and TCEC it downloads too. It never publishes: it
prints the `gh release create` command and writes `catalog-entry.json` and `release-notes.md` into
the work directory, so a person starts each release. After merging the entry into
`src/catalogs/databases.json`, `bash scripts/refresh-catalog-database.sh sign-catalog` signs the
catalog. The numbered steps below are what the script does, for checking or doing by hand.

## Every file ships cleaned

Every conversion removes copies of one game and unusable games before the file is hosted (Felix,
2026-12-18: users get a database that needs no cleanup button; plan
`2026-12-18-catalog-same-game-cleanup`). The importer skips games of variants Studio cannot replay;
after the import, one transaction keeps the selected events (TCEC), strips the `[%…]` commands
(Lichess), then runs the same-game rule in build mode (`src-tauri/src/db/same_game.rs`, the rule of
the ChessRiddle website's opponent history): it cleans player names (titles, ratings, federation
codes, a leading comma), drops games with a missing or placeholder player (`NN`, `BYE`, `?`, `*`),
a set-up start position, no moves, or one player on both sides, and merges the copies of each game,
filling one copy's gaps from the others. When the copies name their tournament
differently, the games end up under one name (`same_game/pass/tournaments.rs`): the fuller event's, or
the base database's when it holds at least three quarters of the tournament; groups whose players meet
only each other stay apart. The conversion prints the counts as one
`CATALOG_CLEANUP {…}` JSON line, with the games the import left out as `skipped`; the script checks
the database against it and lists the counts in the release notes. The same rule runs when Studio builds Lumbra + Lichess on the user's computer,
and behind "Remove Duplicates".

The credit says so: `"cleaned": true` in the entry's `credit` shows "converted and cleaned by …
(duplicates and unusable games removed)" (CC BY and BY-NC ask that changes be indicated). Author,
link and licence stay as they are. Only TCEC 2026-06 was built before the cleanup existed and so
carries no `cleaned`; it holds no empty and no repeated game (f-20261230-09), and its next release is
built with the cleanup.

**Re-issuing a release.** A new file of the same source release (for example the first cleaned
file of a release first hosted uncleaned) gets a build id `YYYY-MM.N` with `N` ≥ 2: pass it to the
script instead of `YYYY-MM`. The month stays the credit's `release`; `N` becomes the entry's
`edition`; the tag, the asset and `Info.CatalogRelease` use the build id
(`data-lumbra-2026-12.2`). Installed copies of the first issue are then offered the update, and an
installed Lumbra + Lichess is offered a rebuild.

**A better merge of the same sources.** When Studio's merge itself improves, raise `MERGE_RULE` in
`src-tauri/src/db/merge.rs`. A build records it in the `Info` row `MergeRule`; installed copies with
a lower one, or none, are offered a rebuild on their card.

The Add database → Web cards come in this order: Lumbra's Gigabase, Lichess Broadcasts, Lumbra +
Lichess, Ajedrez Data Correspondence, TCEC Engine Games. The combined card has no hosted file:
Studio builds it on the user's computer from the hosted sources (Lumbra's CC BY-NC and Lichess's
CC BY-SA do not allow distributing a merged file, a local merge for the user's own use is allowed).
A copy still named `Reference Database (Lumbra + Lichess)` stays installed under the new title.

## Lumbra's Gigabase

Studio offers Lumbra's Gigabase in Add database → Web, converted and hosted by us. Michael Jansen
publishes a new release about once a month. A refresh is routine: download, convert, check,
compress, host, sign, test. Hosting and update decisions: `tasks/decisions.md` (search
"Lumbra"). Permission and licence: Studio uses the data under CC BY-NC 4.0 with Michael's written
permission of 2026-12-02 to convert and host it, on condition that Studio names him and links
lumbrasgigabase.com. Keep the catalog `credit` intact.

All paths below are examples; `$R` is the release month (`YYYY-MM`), `$D` a work directory outside
the repository (e.g. `~/.cache/lumbra-catalog/$R`), `$W` the checkout.

1. **Download.** On https://lumbrasgigabase.com/download-area-de/ (PGN files OTB) download
   "OTB Complete" (one 7z with one PGN). The site requires ticking its CC BY-NC 4.0 consent and runs
   a bot check, so this step is done in a browser, never scripted. Note the version date and confirm
   the licence the page states; if it changed, stop and tell Felix.
2. **Extract.** `7z x -y "$D/src/LumbrasGigabase_OTB_Complete.7z" -o"$D/pgn"`, on every run: a
   stopped extraction leaves a partly written PGN that looks finished.
3. **Convert** with Studio's own importer (the ignored test `catalog_conversion` in
   `src-tauri/src/db/catalog_conversion.rs`). Build it optimised through `agent-gate` (a release
   build is OOM-killed in a session scope):

   ```bash
   cd "$W/src-tauri"
   CARGO_PROFILE_TEST_DEBUG=line-tables-only CARGO_PROFILE_TEST_OPT_LEVEL=3 agent-gate cargo test --lib catalog_conversion --no-run
   CATALOG_PGN="$D/pgn/LumbrasGigabase_OTB_Complete.pgn" CATALOG_DB="$D/LumbrasGigabase-$R.db3" CATALOG_TITLE="Lumbra's Gigabase" CATALOG_RELEASE="$R" CATALOG_DESCRIPTION="…" CARGO_PROFILE_TEST_DEBUG=line-tables-only CARGO_PROFILE_TEST_OPT_LEVEL=3 agent-gate cargo test --lib catalog_conversion -- --ignored --exact db::catalog_conversion::catalog_conversion --nocapture
   ```

   `CATALOG_RELEASE` is the build id (`YYYY-MM` or `YYYY-MM.N`, see "Re-issuing a release"). It is
   written to the `Info` row `CatalogRelease`; the Add database card compares it with the catalog
   entry's build id (`credit.release`, with `.edition` when set) to offer installed copies an
   update, so both must name the same build.
4. **Finish and check the file.** The conversion leaves the database in WAL mode, with a large
   `-wal` beside it (observed 2026-12: 4 GB), and a local `.integrity` cache. Delete the `.integrity` file, then fold the WAL in and make it one file:
   `sqlite3 "$D/LumbrasGigabase-$R.db3" "PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;"`
   (Studio switches every connection to WAL itself). Then check: `SELECT * FROM Info;` (Title,
   Description and `CatalogRelease`), `SELECT COUNT(*) FROM Games;` (equal to the
   cleanup report's `games_after`; its `games_before`, the games imported, is at most the PGN's
   number of header blocks with an `[Event ` line (`count_games` in the script; `LC_ALL=C grep -c
   '^\[Event ' …` is higher where a game repeats its Event tag), and falls short of it by at most the
   report's `skipped`, or by nothing when only selected events are kept (TCEC), because `skipped`
   counts the whole file; any other difference stops the refresh for investigation),
   `SELECT COUNT(*) FROM Players;`,
   `PRAGMA integrity_check;` (must print `ok`), and no `-wal` or `-journal` file left.
5. **Compress** and gate the size: `zstd -19 --long=27 -T0 "$D/LumbrasGigabase-$R.db3" -o
   "$D/LumbrasGigabase-$R.db3.zst"`. A GitHub release asset must stay under 2 GiB (2,147,483,648
   bytes). If it does not, stop: the fallback is a Cloudflare R2 bucket (a GitHub issue to Philipp).
6. **Host** as a data release, never as an app release, so the updater's `latest.json` stays on the
   app release:

   ```bash
   gh release create "data-lumbra-$R" "$D/LumbrasGigabase-$R.db3.zst" -R felixabeck/chessriddle-studio --prerelease --latest=false --title "Data: Lumbra's Gigabase $R (for ChessRiddle Studio)" --notes-file "$D/release-notes.md"
   ```

   The notes credit Michael Jansen, lumbrasgigabase.com, CC BY-NC 4.0, the Gigabase version and
   "converted by ChessRiddle Studio", and name the sha256. Then check: `gh release view -R
   felixabeck/chessriddle-studio --json tagName` still names the app release; `curl -sIL` on the
   asset URL ends in 200 with the expected length; the downloaded bytes have the expected sha256.
7. **Catalog entry** in `src/catalogs/databases.json`: `downloadLink` (the asset URL), `sha256` (of
   the `.zst`), `player_count` and `game_count` (from the checked database), `storage_size` (bytes
   of the `.db3`, the size an installed copy occupies), `credit.release` = `$R`. Keep `title`
   ("Lumbra's Gigabase": installed detection uses it as the file name) and the rest of `credit`.
8. **Sign** the entry payload and the catalog with the fork key (`docs/signed-download-manifests.md`):

   ```bash
   printf '%s\n%s' "$URL" "$SHA" > "$D/payload.txt"
   TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat ~/.local/share/chessfable/release.minisign.password)" pnpm exec tauri signer sign -f ~/.local/share/chessfable/release.minisign.key "$D/payload.txt"
   ```

   Put the base64-decoded `.sig` (the whole Minisign text) into the entry's `signature`. After all
   JSON edits, sign a copy of `databases.json` the same way and write its base64-decoded `.sig` to
   `src/catalogs/databases.json.minisig`. Verify both with `minisign -V -p
   src-tauri/keys/release.minisign.pub`.
9. **Test**: `pnpm vitest run src/utils/db.test.ts src/components/databases`, the Rust test
   `catalog_minisign_production_verifies_committed_database_catalog`, `e2e/database-credit.spec.ts`
   (re-record its snapshots only if the credit text changed), and install from the card in the real
   app. Add a CHANGELOG line, commit and push. A release of the app is separate and needs Felix.
10. **Keep old data releases.** Every released app version bundles its catalog, so a data release
    stays as long as any released version points to it; deleting it breaks Install there.

## Lichess broadcasts

The Lichess broadcast archive (https://database.lichess.org/#broadcasts) is published under
CC BY-SA 4.0: attribution required, a shared adaptation must stay CC BY-SA. The hosted
"Lichess Broadcasts" file is such an adaptation and stays under CC BY-SA 4.0; its catalog credit
names Lichess.org, the website and the licence. `$R` is the newest month in
https://database.lichess.org/broadcast/list.txt; one release holds every month.

1. **Download** without a browser (the script): read `list.txt`, fetch each
   `lichess_db_broadcast_YYYY-MM.pgn.zst` **sequentially** with `curl --fail` through a `.part`
   file, up to five attempts with back-off on failure (parallel downloads got HTTP 429 on
   2026-12-05, and without `--fail` the 429 page is saved as the file), `zstd -t` each file, 2 s
   between files. Complete files are kept, so a stopped run resumes.
2. **Convert** all months directly, oldest first, as several `CATALOG_PGN` lines (no
   concatenation), with `CATALOG_STRIP_COMMANDS=1`: the `[%clk]` and `[%eval]` on nearly every
   move are removed from the stored comments, other comment text stays (`d-20261205-04`; with them
   the file measured 5.1 GB for 1.33 million games, against 4.06 GB for Lumbra's 13.5 million).
   The importer keeps a game that repeats its `[Event]` tag once; the script's cross-check counts
   header blocks, not `[Event ` lines, for that reason (three such games on 2026-12-05).
3. **Check** as Lumbra's step 4; the `[Event ` count runs over the decompressed files.
   92,703 games without result (`*`) and the online events stay in (Felix, 2026-12-05).
4. **Compress, host, sign and test** as Lumbra's steps 5–9, tag `data-lichess-broadcast-$R`,
   asset `LichessBroadcasts-$R.db3.zst`, credit `Lichess.org`, `https://database.lichess.org`,
   CC BY-SA 4.0, `release` `$R`, `convertedBy` `ChessRiddle Studio`.

## TCEC engine games

The TCEC games archive (github.com/TCEC-Chess/tcecgames) is released under CC BY-SA 3.0 (its
README); the converted file stays under CC BY-SA 3.0. Studio offers only the top tier (Felix,
2026-12-05): Superfinal and Premier Division games, standard chess. TCEC publishes per season,
so refresh after each Superfinal; `$R` is the month the GitHub release was published (S29-final:
2026-06).

1. **Download** (the script): `TCEC-everything-compact.zip` of the latest release through the
   GitHub API, saved as `TCEC-everything-compact-<release tag>.zip` because every season's file has
   the same name; only `TCEC-everything-compet-traditional.pgn` is used (bonus/test, FRC and DFRC
   files are left out).
2. **Convert** the whole file, with `CATALOG_KEEP_EVENTS` = `Superfinal` and `Division P` (one per
   line): after the import the converter keeps the games whose event name contains one of them and
   that start from the standard position, removes the rest with their unused players, events and
   sites, refreshes the counts and vacuums.
3. **Check** as Lumbra's step 4, with its rule for selected events; only header blocks with a
   matching `Event` line count (S29-final: 6,681).
4. **Compress, host, sign and test** as Lumbra's steps 5–9, tag `data-tcec-$R`, asset
   `TCECEngineGames-$R.db3.zst`, credit `TCEC (Top Chess Engine Championship)`,
   `https://tcec-chess.com`, CC BY-SA 3.0 (`https://creativecommons.org/licenses/by-sa/3.0/`).

## Ajedrez Data correspondence

Mario Lacunza (Ajedrez Data, ajedrezdata.com) gave permission by email (reply to Felix's request
of 2026-12-02, received by 2026-12-05) to convert his correspondence database, host it on our
GitHub and offer it in Studio: "claro que sí puedes usar mis bases para el mismo, te agradezco la
mención y el link". Conditions: his name and a link to ajedrezdata.com. Felix answered on
2026-12-05: Studio shows his name and a link to ajedrezdata.com, his next update will be offered
too, and a licence is added once he names one. He has not named a
licence yet, so the catalog credit carries `"permission": true` instead of a `license` ("Used with
the author's permission"); when he names one, the next refresh switches the entry to `license`.
This database is never a default source of the reference database (Felix, 2026-12-05).

1. **Download** the base `AJ-CORR-PGN-000.7z` and every update (`AJ-CORR-PGN-001.7z`, …) from the
   PGN buttons on https://ajedrezdata.com/databases/corr/ into `$D/src`. The buttons redirect to
   plain files; the server drops long transfers, so resume with `curl -C -` until `7z t` passes.
   `$R` is the month of the newest update included.
2. **Convert** the base and the updates in order (the script extracts them and passes the PGNs as
   several `CATALOG_PGN` lines). Then check as Lumbra's step 4.
3. **Compress, host, sign and test** as Lumbra's steps 5–9, tag `data-ajcorr-$R`, asset
   `AjedrezDataCorrespondence-$R.db3.zst`, credit author `Mario Lacunza (Ajedrez Data)`, website
   `https://ajedrezdata.com`, `"permission": true`.

## Lichess puzzles

The puzzle catalog (`src/catalogs/puzzles.json`) offers "Lichess Puzzles YYYY", converted from
Lichess's puzzle export and hosted by us. Lichess publishes the export under CC0
(https://database.lichess.org/#puzzles), so no credit is required; the description names Lichess.
Lichess refreshes the file often, but puzzles do not age like a game collection: refresh once a
year, under a new title for the new year (installed detection is the leaf `<title>.db3`, so a new
title is a new download and earlier copies keep working). Within the same year keep the title.

1. **Download** without a browser: `curl -fL -o "$D/lichess_db_puzzle.csv.zst"
   https://database.lichess.org/lichess_db_puzzle.csv.zst`. Note the `Last-Modified` date and
   check that the page still states CC0; if not, stop and tell Felix.
2. **Convert** with the ignored test `puzzle_catalog_conversion`
   (`src-tauri/src/puzzle/catalog_conversion.rs`), the same optimised `agent-gate` build as above:

   ```bash
   cd "$W/src-tauri"
   PUZZLE_CSV_ZST="$D/lichess_db_puzzle.csv.zst" PUZZLE_DB="$D/LichessPuzzles-$R.db3" CARGO_PROFILE_TEST_DEBUG=line-tables-only CARGO_PROFILE_TEST_OPT_LEVEL=3 agent-gate cargo test --lib puzzle_catalog_conversion -- --ignored --nocapture
   ```

   It writes the schema `puzzle.rs` reads, checks integrity, vacuums, and prints the puzzle and
   theme counts. The file is in rollback-journal mode, so nothing is left to fold in.
3. **Check**: `SELECT COUNT(*) FROM puzzles;` equals the CSV's data lines (`zstd -dc … | wc -l`
   minus the header), `SELECT COUNT(*) FROM themes;` is about 70 (73 in 2026-12), `PRAGMA integrity_check;` is `ok`.
4. **Compress, host, sign and test** as steps 5–9 above, with tag `data-puzzles-$R`, asset
   `LichessPuzzles-$R.db3.zst`, release notes naming Lichess, CC0, the export date and "converted
   by ChessRiddle Studio", and `src/catalogs/puzzles.json` (`puzzleCount`, `storageSize` of the
   `.db3`, `downloadLink`, `sha256` of the `.zst`, `signature`) with its `.minisig`. The puzzle
   download accepts a zstd stream like the database download. Test with the Rust test
   `catalog_minisign_production_verifies_committed_puzzle_catalog`, `src/utils/db.test.ts`, and an
   install from Puzzles → Add puzzle database in the real app.

## Endgame table sets

The Endgames tab's rook family (rook and pawn against rook) needs Syzygy tables that are too large
to bundle. They travel as one table-set file per family (`src-tauri/src/endgame/table_set.rs`),
hosted as a data release and listed in `src/catalogs/tablebases.json`. The tables are by Ronald de
Man (https://github.com/syzygy1/tb), whose README permits free redistribution; the release notes
and the card credit him. The first set: `krpkr`, release `data-endgames-krpkr-2026-12`, 34,245,396
bytes, sha256 `ffb6404e5836d3d650b2cd69e379af6564632da80bac45bceb97da4f1a619c16`.

1. **Download the tables** from https://tablebase.lichess.ovh/tables/standard/3-4-5-wdl/ and
   `/3-4-5-dtz/` and check each against the sha256 list one level up. The rook set holds
   `KRPvKR.rtbw`, `KRPvKR.rtbz`, `KQRvKR.rtbw`, `KRRvKR.rtbw`, `KRBvKR.rtbw` and `KRNvKR.rtbw`.
2. **Build the set** with the developer test (the same input always gives the same bytes):

   ```bash
   ENDGAME_SET_SOURCE=<dir> ENDGAME_SET_NAMES=KQRvKR.rtbw,KRBvKR.rtbw,KRNvKR.rtbw,KRPvKR.rtbw,KRPvKR.rtbz,KRRvKR.rtbw ENDGAME_SET_OUT=<dir>/krpkr.tables agent-gate cargo test --lib -- --ignored --exact endgame::builder::endgame_build_table_set
   ```

3. **Pools and checks.** The rook pools are built with the set
   (`ENDGAME_ROOK_SET=<file> ENDGAME_POOL_TECHNIQUES=lucena,philidor,vancura,short-side`, see
   `src-tauri/src/endgame/builder.rs`), and the rook verification tests run against it:
   `ENDGAME_ROOK_SET=<file> agent-gate cargo test --lib -- --ignored endgame_rook_`.
4. **Host** it as a data release, never an app release:
   `gh release create data-endgames-<id>-<YYYY-MM> <file> -R felixabeck/chessriddle-studio --prerelease --latest=false --title "Data: … (for ChessRiddle Studio)" --notes-file <notes>`.
   The notes credit Ronald de Man and name the tables, the source and the sha256. Then check that
   `gh release view --json tagName` still names the app release and that the asset URL answers 200
   with the expected length and sha256.
5. **Catalog entry and signatures**: `id`, `title`, `description`, `size`, `downloadLink`,
   `sha256`; sign the entry payload and the catalog exactly as in step 8 of "Lumbra's Gigabase",
   writing `src/catalogs/tablebases.json.minisig`.
6. **Test**: `catalog_minisign_production_verifies_committed_table_set_catalog`,
   `e2e/endgame-training.spec.ts` and `pnpm verify:app --endgame-table-set` (it downloads the
   hosted file). Keep the data release as long as a released app version points to it.

## Maia engine

The "Maia" entries in `src/catalogs/engines.json` are our own build of the Maia 3 (5M) network,
`engines/maia3` (AGPL-3.0, see its README). Publish a new version when the engine changes:

1. Raise `version` in `engines/maia3/Cargo.toml`, push, and start the `Maia engine` workflow by
   hand (`gh workflow run maia-engine.yml -R felixabeck/chessriddle-studio`). It converts the
   weights from the pinned upstream checkpoint, tests on Linux, Windows and macOS, and uploads one
   archive per system. Only a run started by hand has the `apple-silicon` job, which runs the macOS
   file on an arm64 runner. When GitHub assigns none, rerun that job until it has passed once; do
   not release the app before that.
2. **Download** the archives and the weights of that run:
   `gh run download <run id> -R felixabeck/chessriddle-studio -D "$D"`, and run
   `engines/maia3/smoke.sh` on the Linux executable.
3. **Host** them as a data release, never an app release:
   `gh release create engine-maia3-<version> <3 archives> maia3-5m.weights -R felixabeck/chessriddle-studio --prerelease --latest=false --target <commit> --title "Engine: Maia 3 (for ChessRiddle Studio)" --notes-file <notes>`.
   `--target` is the commit the workflow built, so the release's source archive is the source the
   AGPL asks for. The notes credit the authors and the paper, name the licence, that commit, the
   checkpoint and every sha256. Then check as for a database that the latest release is still the
   app release and that the hosted bytes have the expected sha256.
4. **Catalog entries**: one per system and `bmi2` value, `path` `maia3/maia3` (`maia3/maia3.exe` on
   Windows), no `elo`, `"note": "humanLike"`. Sign each entry and `engines.json` as in step 8 of
   "Lumbra's Gigabase".
5. **Test**: `pnpm vitest run src/utils src/components/engines`, the Rust test
   `catalog_minisign_production_verifies_committed_engine_catalog`, and `pnpm
   verify:catalog-engines`. After the push the `Catalog engines` workflow installs and starts the
   entries on every system.

## Speech voices and the speech helper

`src/catalogs/speech.json` lists what the Coach's voice downloads: the speech helper
(`engines/speech`, GPL-3.0, one archive per system), the Whisper recognizer and one Piper voice per
language. `engines/speech/catalog/sources.tsv` pins every voice and the recognizer to a sherpa-onnx
release archive by SHA-256 and names its credit and, where the source says so, whether it is a man's or a woman's voice. A voice is listed only when its dataset licence
allows redistribution (CC0, public domain, CC BY); the voice's `MODEL_CARD` names the licence and
ships inside its archive. A voice whose `.onnx.json` says `"phoneme_type": "text"` (the
multi-speaker Ukrainian one) cannot be read by this sherpa-onnx; Ukrainian uses Lada instead.
Half-precision (`-fp16`) conversions abort the helper's sherpa-onnx
1.13.8, so only the full-precision files are used. `engines/speech/catalog/catalog.sh` does steps 3
to 6.

1. Raise `version` in `engines/speech/Cargo.toml` when the helper changes (and `PROTOCOL_VERSION`
   in `src-tauri/src/speech/protocol.rs`, which both sides compile, when the frames change), push,
   and start
   the `Speech helper` workflow by hand (`gh workflow run speech-helper.yml -R
   felixabeck/chessriddle-studio`). Only that run signs: the macOS file with Developer ID,
   hardened runtime and notarization, smoke-tested on an arm64 runner, and the Windows file with
   the Certum certificate.
2. **Download** that run's archives: `gh run download <run id> -R felixabeck/chessriddle-studio -D
   "$H"`. The release uses `chessriddle-speech-linux-x86-64.tar.gz`,
   `chessriddle-speech-windows-x86-64-signed.zip` and
   `chessriddle-speech-macos-universal-signed.tar.gz`.
3. **Pack**: `bash engines/speech/catalog/catalog.sh pack "$D" "$H"` checks each pinned upstream
   archive, repacks it with fixed names (`model.onnx`, `tokens.txt`, `MODEL_CARD`, and for a voice
   that reads a lexicon instead of espeak-ng's data, as the Chinese one does, `lexicon.txt` with
   `phone.fst`, `date.fst` and `number.fst`; for the recognizer `encoder.onnx`, `decoder.onnx`,
   `tokens.txt`) and republishes each helper archive's `chessriddle-speech/` folder at the root of
   `speech-helper-<os>.tar.gz` (the signatures sit inside the programs, so repacking keeps them),
   all into `"$D/release"`. Every archive has fixed order, owner and times and no `./` entries.
4. **Host** as a data release, never an app release: `bash engines/speech/catalog/catalog.sh
   publish "$D" data-speech-<version>` (prerelease, `--latest=false`, every sha256 in the notes).
   Check that the latest release is still the app release.
   To add voices only, pack just them into an empty `"$D"` (`catalog.sh pack "$D" - <id>…`) and publish
   them under the next tag; step 5 keeps every other entry's download as it is.
5. **Catalog**: `bash engines/speech/catalog/catalog.sh sign "$D" data-speech-<version>` writes
   `speech.json`, signs every entry (URL and sha256) and the document with the fork key.
6. **Check**: `bash engines/speech/catalog/catalog.sh verify` downloads every entry again and
   checks its sha256, its size and both signatures.
7. **Test**: the Rust test `catalog_minisign_production_verifies_committed_speech_catalog`, then
   install a voice from the Coach in the real app and let it read an answer. Keep old data
   releases, as for databases.
