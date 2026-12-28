# Chess Logic Map: ChessRiddle Studio 🥐

Architecture and navigation map for agents: where state lives, how the renderer reaches the Rust
side, how engine output is streamed, how games are stored, and which bottlenecks are still real.

This file is the *only* architecture map in the repository. It replaced `OPUS_HANDOVER.md` on
2026-08-29; that file described the pre-audit tree (an `AppState` full of bare `DashMap`s, engine
logs that grew without a bound) and had drifted far enough to mislead. Verify against the source
before trusting any line here, and correct the line rather than writing a third map.

## 1. Backend state

The backend is two crates of one package: the library (`src-tauri/src/lib.rs`) and the application on
top of it (`main.rs`, with `coach`, `library_sync`, `chessriddle`, `book` and a few small modules).
`AppState` (`app_state.rs`) is the library's state. The application's `StudioState` (`studio_state.rs`)
holds that same `AppState` and adds the Coach's stores and the account owners; `manage_state` registers
both. They hold no bare collections: each concern is behind a type that owns its own cleanup. The
structs are the list of their fields. The ones to know first:

- `DatabaseRepository` (SQLite pools), `SearchCache`, `PgnRepository` (the byte-offset index over PGN
  files) and `SharedPathAuthority` (path grants and the linked collection service).
- `EngineSupervisor` (UCI child processes) and `GameManager` (live games against an engine).
- `OperationRegistry` (accepted native jobs, downloads and their cancellation) and `ProgressStore`.
- `AuthLifecycle` and `CredentialManager`: sign-in and tokens, in the OS keyring, never in the
  renderer.
- The Coach's stores: `ReviewCache` is rebuildable, `NotebookStore` is not.

`SoundServerPort` and `SoundServerLifecycle` are managed separately, because the local sound server
(Linux) may fail to bind and the app must still start.

Modules, by job:

- Analysis and play: `chess` (engine analysis commands), `engine/{process,types,uci}` (UCI
  supervision), `game` (live games).
- Games and positions: `db`, `pgn` and `lexer` (parsing and the offset index), `opening`, `book`,
  `ctg`, `native_databases`.
- Training: `practice` (a repertoire file has one practice deck, built once from the older decks per
  chapter), `puzzle`, `endgame` (positions judged with tablebases), `chessriddle_training` (the
  puzzle modes, coordinates rounds and training history shared with the ChessRiddle account).
- Coach: `coach`, with its connections, turns, tools and stores (`docs/coach.md`), `voice`, `speech`.
- Accounts: `oauth`, `credentials`, `lichess`, `chesscom`, `chessriddle`, `library_sync`.
- Files and system: `fs` (downloads and installs), `file_workspace` (the Library's folders and
  trash), `workspace_commands`, `version_history`, `progress`, `sound`, and `infra/*`
  (`path_authority`, `operations`, `blocking`, `net`, `fs`).

## 2. The renderer boundary

Commands are `#[tauri::command] #[specta::specta]` functions, collected in
`tauri_specta::collect_commands!` in `src-tauri/src/main.rs`; events in `collect_events!` in the same
file. Running the debug binary with `--export-bindings-only` (what
`pnpm bindings:generate` does) rewrites `src/bindings/generated.ts`; compiling alone does not.
The export is behind `#[cfg(debug_assertions)]`, so a release build exports nothing at all.

- The renderer imports `commands` and `events` from `src/bindings/generated.ts`, and reaches Tauri
  only through `src/platform/` (`tauri.ts`, `native.ts`, `errors.ts`).
  `pnpm tauri:boundary:check` enforces both.
- A new event goes into `collect_events!`. Emitting by bare string is how the `search_progress` and
  `convert_progress` incidents happened — see `.claude/rules/ipc-events.md`.
- `pnpm bindings:check` re-runs the exporter and fails if the checked-in file differs by a byte.
  Never hand-edit it.

To find the consumer of a command, search `src/` for its camelCase name.

## 3. Engine connection and the UCI protocol

Implemented under `src-tauri/src/engine/process/`: `child.rs` (UCI I/O, child ownership and
termination), `supervisor.rs` (supervision and admission), `registration.rs` (registration and
launch), `actor.rs` (the actor and its command loop) and `logs.rs` (transcripts and redaction).

An engine search runs in one of three ways. They share the actor and its supervision, not the loop
that reads the output:

- **Interactive** — `WarmEngine` in `src-tauri/src/chess.rs`: the engine of an analysis tab. It stays
  alive between positions and streams `BestMovesPayload`.
- **Report and Coach** — `AnalysisSession` in `src-tauri/src/chess.rs`: one private process for a
  sequence of single-position searches, ended by its owner.
- **Live game** — `src-tauri/src/game.rs` drives an `EngineActor` itself, one per engine player, and
  asks it for one move at a time.

The first two read `info` lines through `ingest_info_line`. The steps of an engine's life:

1. **Spawn** — `tokio::process::Command` with `Stdio::piped()` for `stdin`/`stdout`/`stderr`, under
   a spawn deadline (`deadlines.spawn`).
2. **Handshake** — `init_uci()` writes `uci` and `isready` and waits for `uciok` / `readyok`, each
   behind its own timeout (`deadlines.uciok`, `deadlines.readyok`).
3. **Configuration** — `set_option` (e.g. `UCI_Chess960`, `Threads`), validated in `engine/types.rs`
   (`MAX_ENGINE_LIMIT`, `MAX_ENGINE_OPTION_RESOURCES`).
4. **Search admission** (interactive) — the renderer calls `prepare_engine_search`, which reserves
   one bounded, generation-owned native admission for the exact tab, application engine id and executable
   capability. The opaque generation is serialized as a string. `get_best_moves` consumes it once;
   tab close, exact stop, retirement and shutdown invalidate it before publication.
5. **Search** — `set_position` takes a FEN plus follow-up moves; `go` is parameterised by `GoMode`
   (time, depth, infinite). Every info and terminal payload carries the actor generation, and the
   renderer accepts it only for the current transient attempt fingerprint.

Output handling is asynchronous throughout: a dedicated `tokio::spawn` drains `stderr` line by line
into `log::error!`, `stdout` is read through a `BufReader<ChildStdout>` by
`read_bounded_engine_line`, and each line is parsed by
`vampirc_uci::parse_one` into `UciMessage`. Reads are bounded by `deadlines.search` and
`deadlines.stop`, so a hung engine does not park a task forever.

Two different bounds, easily conflated. **Input is rejected, not trimmed:** a line longer than
`MAX_ENGINE_LINE_BYTES` (64 KiB) makes `read_bounded_engine_line` return
`Err(Error::ResourceLimit)`, and stderr is capped the same way at `MAX_ENGINE_STDERR_BYTES`
(512 KiB). **Retained logs are trimmed:** `BoundedLogs` keeps at most
`MAX_LOG_LINES` (2 000) entries and `MAX_LOG_BYTES` (512 KiB), truncating an oversized entry and
reporting the exact dropped-entry count.

Child cleanup authority lives independently of the protocol task. `ChildOwner` retains the original
child handle and executable/resource leases after an unconfirmed bounded reap, including partial
IO creation. The supervisor's existing generation-keyed pending registry owns retries. Concurrent
terminators attach to an immutable attempt outcome, and later explicit retries preserve earlier
results and actor join failures. A drain visits each generation once per invocation. Successful OS
wait confirms cleanup and releases ownership. Capacity is reserved before spawn, with 4096 slots
shared by active, spawning and unresolved child generations. Failed owners never expire or evict.

`LiveSession` records the actual game loop's cleanup result. Failed natural completion remains
reachable in `GameManager.games` until retirement, replacement or shutdown observes it, even after
a successful supervisor retry. Completed snapshots and game events keep their existing meaning.
The manager reserves one of 4096 unobserved-session slots before launch and releases it on natural
success or completed retirement. Shutdown visits each captured session once. Actor and game join
failures use one safe public conversion, with panic diagnostics confined to native logs.

## 4. Game storage

On Linux and macOS, `db/linked_collections.rs` owns a bounded native collection registry through
`SharedPathAuthority`. Library PGNs categorized as game or tournament are authoritative.
Their UUID caches live in private app data outside the standalone database directory.
Repertoires, puzzles and other PGNs remain plain files. Windows retains standalone databases.

Rebuilds stream source games through the existing importer in one SQLite transaction with source
ordinals, exact byte stamps, generation, digest and DataRevision. Query normalization verifies the
admitted source generation before returning. Linked openings read original PGN bytes and persist
their locators with the tree. All linked writes use the PGN edit owner and atomic replacement.
`db/linked_collections/batch.rs` stages append inputs and reconciles provider IDs with compatible
legacy fingerprints on disk. Migration snapshots include WAL state and expose explicit restore.
Pending inputs retain private read grants for explicit Library/account recovery. Completion
removes the owned staging copy and releases its grant after the durable terminal marker.

`state/linkedCollections.ts` connects Library, home summaries, explorer and reference consumers to
the root freshness clock in `state/fileFreshness.ts`. Shared metadata checks have two-second
deadlines. Native rebuilds retain their operation owner through completion and are bounded
separately, so a large collection can finish rebuilding without extending metadata reads.

SQLite via Diesel, `src-tauri/src/db/{models,schema}.rs`.

- `Game` (Queryable) / `NewGame` (Insertable), with `Player`, `Site`, `Event` alongside.
- Metadata: `white_id`, `black_id`, `event_id`, date, time control, `Outcome` as text (`1-0`, `0-1`),
  ECO code.
- `fen` holds the start position only when it is not the standard one — position identity depends on
  which FEN fields you compare (`.claude/rules/chess-tree-semantics.md`).
- `moves` is a binary blob (`Vec<u8>`), decoded on read. Encode and decode must agree on
  `CastlingMode`; `db/encoding.rs` owns that symmetry.
- `ply_count`, `pawn_home` support the search predicates in `db/search.rs` and the memory-mapped
  index in `db/search_index.rs`. Its signature segments list, per irreversible signature (pawns
  and material, `db/position_signature.rs`), the games that pass it up to a depth bound, so an
  exact position's statistics replay only those games instead of every game.

### Own-game review cache and background reviewer

`src-tauri/src/coach/review_cache.rs` owns a rebuildable SQLite cache (`reviews.db3`) inside the
private application-owned `coach` root (`AppOwnedDefaultRoot::Coach`, `0o700` on Unix). Both
`ReviewCache` and `NotebookStore` share the lifecycle owner `CoachSqliteStore` in
`src-tauri/src/coach/sqlite_store.rs`: opens are descriptor-bound through `AuthorizedDir` and
`BoundDatabase`, require the application-data instance lock, run cancellable statements on
`BLOCKING_GATEWAY`, close for the run after three consecutive runtime storage failures, and cancel
and drop connections on shutdown. `ReviewCache` bounds storage (`20,000` analyses up to `64 KiB`,
`50,000` game summaries up to `4 KiB`, LRU eviction by last write), removes and recreates corrupt or
wrong-version databases with their side files, and exposes a closed error enum (`unavailable`,
`invalidInput`, `tooLarge`, `storage`, `cancelled`). Beside
the analyses and the summaries it keeps the game sheet the personal Coach's `find_games` /
`read_game` read, or the record that a sheet could not be built. An older file migrates in place through
`CACHE_MIGRATION_STEPS`, one transaction per step, so no stored analysis is lost; damaged content or
an unknown version resets the cache, a cancelled or unreadable open leaves the file alone.

The background reviewer is renderer-driven (`src/components/coach/BackgroundReviewHost.tsx` mounted
once in `src/routes/__root.tsx`, dynamically loading `src/utils/coach/backgroundReviewer.ts` after
`20 s` or immediately when `/coach` opens). It resolves active sources (`src/utils/coach/gameSources.ts`)
and own names (`src/state/ownGamesIdentity.ts`), walks sources newest-first via `get_games` (up to
`5,000` rows per pass, falling back row by row on a failing page), reconciles content SHA-256 ids
with the cache, skips games outside `10..=400` plies, reuses stored analyses keyed by the Review
panel's `reportRootFingerprint` SHA-256, and otherwise runs `analyze_game` under `prepare_analysis`
with tab name `"background-review"` (`500 ms` per move, `Threads = 1`, `Hash <= 128 MiB`, no novelty
lookup). Every run carries a cancellation token and aborts immediately when paused, switched off,
when the user starts a manual report (`activeUserReportsAtom`), when the engine changes or retires,
or when the cache becomes unavailable. Stored reviews never modify PGNs or databases: a
board without a current report only shows its game's review (`StoredReviewLoader`,
`showStoredReview`), and `savedAnalysis` keeps it out of everything that is saved.

### Coach notebook store and lesson tree boundary

`src-tauri/src/coach/notebook/` (`mod.rs`) owns `NotebookStore` (`AppState.notebook`), storing user-authored
`principle`, `lesson`, and `note` entries (`Entries`), Coach's notes (`coachNote`, `Writer = 'coach'`),
the Coach change log (`CoachChanges`), game notes and mistake categories
(`NotebookMeta`, `MistakeCategories`, `GameNotes`, `GameNoteTakeaways`, `GameNotePrincipleMarks`),
and training plan, materials, session notes, and reviews (`TrainingPlan`, `TrainingAreas`,
`TrainingReviewQuestions`, `TrainingMaterials`, `TrainingSessionNotes`, `TrainingReviews`)
in `coach/notebook.db3` through `CoachSqliteStore`.
Unlike `reviews.db3`, `notebook.db3` is never deleted or recreated automatically: an unopenable or
corrupt file enters `Damaged` and a newer schema version enters `TooNew`, leaving the file untouched.
Sequential migrations (`SCHEMA_STEPS`) write a staged pre-upgrade backup per step
(`coach/backups/notebook-before-v<n>.db3`) before altering the schema. Before the first validated write
of each local calendar day, `maybe_run_daily_backup` writes an online SQLite snapshot via
`backup_connection_to_target` (`src-tauri/src/db/bound_sqlite.rs`) to
`coach/backups/notebook-<yyyymmdd>.db3` and keeps the newest `7` backups. Explicit recovery commands
(`notebook_restore_backup`, `notebook_start_empty`) close handles, move `notebook.db3` and its side
files to `notebook.damaged-<yyyymmdd-hhmmss>.db3` (with rollback on failure), and install the
replacement. `notebook_export_markdown` writes one Markdown document (entries with writer attribution,
archived appendix, game notes, training plan, materials, session notes by month, and written reviews)
via `workspace_commands::save_native_export`.

Personal Coach turns (`src-tauri/src/coach/personal.rs`, `personal_briefing.rs`, `personal_tools.rs`, `notebook_note_tools.rs`)
run through `coach::personal_turn(id, ticket, turn)` under a window-owned `prepare_native_read`
reservation and `Coach.personal_turns` (`MAX_PERSONAL_TURNS = 2`, 1 per window):
- `personal_briefing::build_briefing` reads `NotebookStore` (date/language, active `coachNote` entries,
  training plan, focus principles, this/last week training, newest weekly/monthly reviews, notebook
  counts) and joins them with the renderer-supplied `PersonalGamesDigest` (`src/utils/coach/gamesDigest.ts`
  and shared `src/utils/coach/reviewedWindow.ts`) inside bounded `<tag>…</tag>` fences (`<= 32 KiB`).
- `PersonalTurnInput` also carries `PersonalPageKind` (`src/utils/coach/pageKind.ts`) and optional
  fenced `<open_page>` text (`<= 6 KiB`) captured at send time from `src/state/pageContext.ts`
  (Coach page providers in `src/components/coach/coachPageContext.ts`).
- `PersonalTools` exposes `search_notebook`, `read_notebook`, `training_log`, `reviews`,
  `write_note`, `change_note`, `archive_note` (at most `6` Coach store changes per turn, atomic with
  `CoachChanges`, reversible via `notebook_undo_coach_change` while untouched by the user), and
  `propose_plan` (returns `PersonalPlanProposal` for `TrainingPlanDialog` without storing).
- After `personal::drive_turn` returns, `personal::wait_for_store` awaits pending `NotebookStore`
  operations before resolving `personal_turn`; `src/state/personalCoachTurns.ts` shares turn
  lifecycle and bounded window-only conversation logic (`src/state/aiTurnController.ts`) with the
  Assistant, ending turns on command settlement and fetching `notebook_list_coach_changes(turnId)`.
- `src/state/dockMode.ts`, `src/state/coachAvailability.ts`, and `src/components/assistant/AssistantPanelHost.tsx`
  render the Coach mode inside the shared right dock on non-analysis pages (with `PersonalCoachPanel`
  lazily loaded) and hide Coach-mode dock on analysis tabs, where "Ask the Coach" focuses the board's
  `coach` strip tab (`selectStripTab`).

Lessons meet the chess tree in `src/utils/coach/notebook.ts`:
- `validateLessonPosition` runs the board's setup validation (`positionFromFen`) and normalises via
  `normalizeFen(makeFen(position.toSetup()))`; `validateLessonLine` and `replayLessonLine` check SAN
  moves sequentially with `parseSan` / `makeSan` (`<= 40` moves, `<= 12` chars each);
  `formatLessonLine` numbers moves from the position's `fullmoves` and `turn` (Black to move at move
  15 starts `15... `).
- Saving from an analysis board (`src/components/boards/SavePositionToNotebookModal.tsx`) calls
  `buildLessonDefaultsFromTree` read-only over `root`, `position`, and `headers`, taking the
  selected node's normalised FEN, `headers.orientation`, up to `10` following `children[0]` moves,
  and a `200`-char-capped source (`buildLessonSourceFromHeaders`) without changing the tree or
  dirty state.
- Opening a lesson (`src/components/coach/NotebookSection.tsx`) calls `buildLessonAnalysisTree`,
  building a `TreeState` via `defaultTree(validated.fen)` with `tree.headers.orientation` and the
  replayed line as the main line, then opens a new analysis tab via `createTab`. Invalid stored
  positions omit the board and open action; lines that no longer replay render as plain text and are
  omitted when opening the board.

## 5. Streaming to the renderer

`src-tauri/src/game.rs` emits typed events through `event.emit(app)`; Tauri serialises to JSON over
IPC and the renderer subscribes through the platform facade.

- `GameState` — full game status (id, FEN, moves, clocks, players).
- `GameMoveEvent` — `game_id`, `session`, `revision`, `moves`, `fen`, `white_time`,
  `black_time`.
- `ClockUpdateEvent` — `game_id`, `session`, `revision`, both clocks.
- `GameOverEvent` — mate, draw, or flag, carrying `GameResult`.

`session` and `revision` are the correlation discriminators. A listener must match on them rather
than assuming the newest payload belongs to the newest request — that assumption is the bug class
`.claude/rules/async-resource-invariants.md` exists to prevent.

## 6. Bottlenecks that are still real

Two entries that stood here before the 2026-08-09 audit — unbounded engine logs and timeout-free
reads — are fixed (§3) and were removed. What remains, each verified on 2026-08-29:

1. **Threefold repetition keyed by FEN string** — `src-tauri/src/game.rs` holds
   `position_history: HashMap<String, u32>`. Building a FEN and hashing a string on every move is
   far more expensive than a Zobrist hash, and it makes position identity depend on exactly which
   FEN fields the key includes.
2. **Moves stored as an opaque blob** — SQLite cannot index into `Vec<u8>`, so searching for a move
   sequence means decoding games or maintaining the separate `MmapSearchIndex`, which costs RAM and
   has to be kept in sync with the table it shadows.
3. **`GameMoveEvent` carries the whole move list on every move** — the JSON payload grows with game
   length, and unthrottled `ClockUpdateEvent`s share the same IPC channel.
