# Refreshing a catalog database (Lumbra's Gigabase)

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
2. **Extract.** `7z x "$D/src/LumbrasGigabase_OTB_Complete.7z" -o"$D/pgn"`.
3. **Convert** with Studio's own importer (the ignored test `catalog_conversion` in
   `src-tauri/src/db/catalog_conversion.rs`). Build it optimised through `agent-gate` (a release
   build is OOM-killed in a session scope):

   ```bash
   cd "$W/src-tauri"
   CARGO_PROFILE_TEST_DEBUG=line-tables-only CARGO_PROFILE_TEST_OPT_LEVEL=3 agent-gate cargo test --bins catalog_conversion --no-run
   CATALOG_PGN="$D/pgn/LumbrasGigabase_OTB_Complete.pgn" CATALOG_DB="$D/LumbrasGigabase-$R.db3" CATALOG_TITLE="Lumbra's Gigabase" CATALOG_RELEASE="$R" CATALOG_DESCRIPTION="…" CARGO_PROFILE_TEST_DEBUG=line-tables-only CARGO_PROFILE_TEST_OPT_LEVEL=3 agent-gate cargo test --bins catalog_conversion -- --ignored --nocapture
   ```

   `CATALOG_RELEASE` is written to the `Info` row `CatalogRelease`; the Add database card compares it
   with the catalog's `credit.release` to offer installed copies an update. It must equal the
   `credit.release` you put in the catalog.
4. **Finish and check the file.** The conversion leaves the database in WAL mode, with a large
   `-wal` beside it (observed 2026-12: 4 GB), and a local `.integrity` cache. Delete the `.integrity` file, then fold the WAL in and make it one file:
   `sqlite3 "$D/LumbrasGigabase-$R.db3" "PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;"`
   (Studio switches every connection to WAL itself). Then check: `SELECT * FROM Info;` (Title,
   Description and `CatalogRelease`), `SELECT COUNT(*) FROM Games;` (equal to the PGN's
   `[Event ` count, `LC_ALL=C grep -c '^\[Event ' …`), `SELECT COUNT(*) FROM Players;`,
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
