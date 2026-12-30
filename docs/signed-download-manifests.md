# Signed download artifacts — and the unsigned manifest around them

## Authentication scope

One fork-owned Minisign key signs both layers. Its public key is the tracked file
`src-tauri/keys/release.minisign.pub`; `src-tauri/src/fs.rs` reads the `RW…` line from that file
at compile time. The private key never enters this repository.

**Engine catalog document.** The engine catalog is not fetched over HTTP. It ships in the app bundle
as `src/catalogs/engines.json` with a detached Minisign signature over that file's exact bytes in
`src/catalogs/engines.json.minisig` (no canonicalization, no JSON re-serialization). The renderer
passes both strings to the `verify_signed_bytes` command and parses the JSON only after the backend
verified it; a verification failure surfaces as a distinct error, not as an empty list. Changing a
single byte of `engines.json` requires re-signing the document.

**Database and puzzle catalog documents.** The default database and puzzle catalogs are bundled
the same way: `src/catalogs/databases.json` with `src/catalogs/databases.json.minisig`, and
`src/catalogs/puzzles.json` with `src/catalogs/puzzles.json.minisig`. Each detached Minisign
signature covers the exact file bytes (no canonicalization, no JSON re-serialization). Both go
through the same verify-then-parse path as the engine catalog, and a verification failure surfaces
as a distinct error, not as an empty list. The renderer no longer fetches any catalog from
`https://www.encroissant.org`; the artifacts themselves are downloaded natively from their
`downloadLink`.

**Endgame table-set catalog document.** The downloadable endgame table sets are listed in
`src/catalogs/tablebases.json` with `src/catalogs/tablebases.json.minisig`, signed and verified the
same way. The native test `catalog_minisign_production_verifies_committed_table_set_catalog` checks
the document and every entry under the production key and that the catalog lists exactly the sets
the endgame catalogue downloads.

**Speech catalog document.** The Coach voice's downloads (the speech helper per system, the voices
and the speech recognizer) are listed in `src/catalogs/speech.json` with
`src/catalogs/speech.json.minisig`, signed and verified the same way. The native test
`catalog_minisign_production_verifies_committed_speech_catalog` checks the document and every entry
under the production key, that every id and digest makes a valid install directory, and that each
system has a helper for the app's protocol.

**Per-entry payload.** For each entry, `signature` authenticates only `downloadLink` together with
`sha256`; `path`, `name`, `version`, `os`, `bmi2`, and image fields are covered only by the engine
document signature, not by the entry signature. The backend's `register_installed_engine`
`Component::Normal` check (`engine_relative_components`) and `validate_components` in
`src-tauri/src/infra/path_authority/mod.rs` remain the containment boundary.
For databases and puzzle databases, `title`, `description`, `credit`, and the count and size
fields are likewise covered only by the catalog document signature, not by the entry signature. The native
filename is `${title}.db3`, so it is document-signed in the same way the engine `path` is.

Every downloadable entry must contain:

- `sha256`: exactly 64 hexadecimal characters for the downloaded bytes.
- `signature`: a Minisign signature created by the fork release key whose public key is `src-tauri/keys/release.minisign.pub`.

The signed payload is the UTF-8 byte sequence below, with no trailing newline:

```text
${downloadLink}\n${sha256.toLowerCase()}
```

The signature authenticates the exact raw `downloadLink` text, including its spelling and escaping,
before URL parsing. It does not authenticate a canonicalized replacement. The initial transport
request uses the representation produced by `reqwest::Url` parsing, which can normalize that text,
for example by removing an explicit default port or lowercasing the hostname. Redirect locations
are resolved against the current parsed URL, individually checked against the download URL policy,
and followed within the redirect limit. Redirect targets are not separately signed by the entry
signature. The application validates the manifest schema before showing an entry, verifies the
Minisign signature before starting the transfer, streams the final response payload through SHA-256,
and commits it only when the downloaded digest matches the authenticated digest. These parser and
redirect behaviors do not change the signed payload or require existing catalogs to be re-signed.

Existing manifest fields remain required by their consumers. In addition to `sha256` and `signature`:

- Engines require `type: "local"`, `name`, `version`, `path`, `downloadLink`, `os`, and `bmi2`. The optional `note` (`humanLike` or `needsNvidia`) selects the translated sentence on the card; `elo` is left out for an engine without one fixed strength.
- Downloadable databases require `title`, `player_count`, `game_count`, `storage_size`, and `downloadLink`. The downloaded file is either the `.db3` itself or one zstd stream of it (a hosted asset must stay under its host's per-file limit); `sha256` and the signature cover the bytes as downloaded, the zstd stream must decode to a SQLite header before anything is installed, and it is decompressed into the private temporary file of the atomic install under the database expansion and ratio limits. Archives (zip, tar, gzip) stay refused. `storage_size` is the size of the installed `.db3`. Refreshing the Lumbra entry is described in `docs/catalog-databases.md`; `description` is optional and defaults to an empty string. The optional `credit` object is the attribution the source's licence requires: `author`, `website` (https), `license` (`name`, https `url`), and optionally `release` (`YYYY-MM`), `edition` (2 or higher, the re-issue of that release), `convertedBy` and `cleaned: true` (duplicates and unusable games were removed); `permission: true` replaces `license` when the author gave permission instead, and exactly one of the two is set. Unknown keys are rejected. The Add Database card and the Library detail of the installed copy (matched by its `${title}.db3` leaf) show it with translated labels. An entry of `kind: "combined"` has no download fields, digest or signature of its own: Studio builds it on the user's computer from the entries named in `sources` (required) and `optionalSources`, and `formerTitles` lists earlier titles of an installed copy. The schemas are `databaseCreditSchema` and `combinedDatabaseSchema` in `src/utils/db.ts`.
- Endgame table sets require `id`, `title`, `description`, `size`, and `downloadLink`. They are their own download class: the destination is the app-owned `endgame-tables` directory (issued by `issue_endgame_table_download_destination`, recognised by its `endgameTableInstall` operation, never a switchable folder), the signature and digest are mandatory, a bearer token is refused, the download is capped at 64 MiB, the file name must be `<id>.tables` for a set the endgame catalogue downloads, the install is create-only, and the payload is accepted only if it is a valid table-set file. That format is `CFTBSET\0`, a u16 version (1), a u16 table count, then per table its Syzygy file name (one length byte), offset and length (u64, little-endian), then the tables; every name is a Syzygy table of at most five pieces and occurs once, every range lies inside the file after the index without overlap, every table length is 16 modulo 64, and every table starts with the magic of its kind (`src-tauri/src/endgame/table_set.rs`). Hosting a set is described in `docs/catalog-databases.md`.
- Speech entries require `kind` (`helper`, `voice` or `recognizer`), `id` (lowercase letters, digits and inner hyphens, at most 64), `size` and `downloadLink`; a helper also `os` (`linux`, `windows`, `macos`), `version` and `protocol`, a voice `language` (ISO 639-1, with a region where the catalog has a voice per region) and optionally `gender` (`male` or `female`), and voices and the recognizer `name` and `credit` (`author`, `website`, `license` with `name` and `url`). They are their own download class: the destination is the app-owned `speech` directory (its grant carries the archive download with the `speechInstall` and `speechExecute` operations, never `DownloadFile` alone), the signature and digest are mandatory, a bearer token is refused, the download is an archive (the catalog's are gzip tar) of at most 768 MiB (1.5 GiB unpacked), extracted through the engine archive path's digest-gated, no-symlink staging, then published whole as `speech/<id>-<first 16 hex digits of sha256>` with the full digest in `.sha256` inside; a failed or cancelled install publishes nothing. The renderer names the entry by its id and signed fields only, never a path. A helper's program gets its execute bit and is started only through the `speechExecute` grant; the app refuses a helper that reports another version or protocol than its catalog entry. Building, hosting and signing the archives is described in `docs/catalog-databases.md`.
- Puzzle databases require `title`, `description`, `puzzleCount`, `storageSize`, and `downloadLink`. Like a database, the downloaded file is either the `.db3` itself or one zstd stream of it, checked and decompressed the same way under the puzzle limits; `storageSize` is the size of the installed `.db3`. Refreshing the Lichess entry is described in `docs/catalog-databases.md`.

Release automation must calculate the digest from the final hosted artifact, construct the exact payload, sign it with the protected release private key, JSON-escape the complete Minisign signature, and publish the manifest only after the artifact is immutable and reachable. The private key must never enter this repository or CI logs. For the engine, database, puzzle, table-set and speech catalogs, the signed entries and the detached document signature are committed together. Unsigned legacy entries are deliberately rejected rather than downloaded.
