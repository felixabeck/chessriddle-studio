# Chess Logic Map: ChessRiddle Studio 🥐

Architecture and navigation map for agents: where state lives, how the renderer reaches the Rust
side, how engine output is streamed, how games are stored, and which bottlenecks are still real.

This file is the *only* architecture map in the repository. It replaced `OPUS_HANDOVER.md` on
2026-08-29; that file described the pre-audit tree (an `AppState` full of bare `DashMap`s, engine
logs that grew without a bound) and had drifted far enough to mislead. Verify against the source
before trusting any line here, and correct the line rather than writing a third map.

## 1. Backend state

`AppState` — `src-tauri/src/main.rs:618`, registered via `.manage(AppState { … })`.
It holds no bare collections; each concern is behind a type that owns its own cleanup:

| Field | Type | Owns |
| --- | --- | --- |
| `database_repository` | `Arc<db::DatabaseRepository>` | Diesel/r2d2 SQLite pools |
| `search_cache` | `SearchCache` | position-search results |
| `pgn_repository` | `pgn::PgnRepository` | the cached byte-offset index over PGN files |
| `pgn_path_authority` | `infra::path_authority::SharedPathAuthority` | PGN path grants and the linked collection service |
| `engine_supervisor` | `EngineSupervisor` | UCI child processes and their lifetimes |
| `auth` | `Arc<AuthLifecycle>` | OAuth flow state |
| `credentials` | `Arc<CredentialManager>` | tokens, in the OS keyring — never in the renderer |
| `coach` | `Arc<std::sync::OnceLock<coach::Coach>>` | AI Coach runtime state |
| `review_cache` | `Arc<coach::ReviewCache>` | rebuildable SQLite cache (`coach/reviews.db3`) for own-game reviews |
| `notebook` | `Arc<coach::NotebookStore>` | SQLite store (`coach/notebook.db3`, schema v4) for user principles, lessons, notes, Coach's notes (`coachNote`), change log (`CoachChanges`), game notes, mistake categories, training plan, materials, session notes, and reviews, with daily and pre-upgrade backups in `coach/backups/` |
| `game_manager` | `Arc<GameManager>` | active games |
| `progress_state` | `progress::ProgressStore` | background-task progress |
| `puzzle_cache` | `Arc<tokio::sync::Mutex<PuzzleCache>>` | puzzle sets |
| `http_transport` | `Arc<dyn infra::net::DownloadTransport>` | outbound HTTP, swappable in tests |
| `download_registry` | `Arc<fs::DownloadRegistry>` | in-flight downloads |

`sound::SoundServerPort` and `sound::SoundShutdownTx` are managed separately (`main.rs`),
because the local sound server (Linux) may fail to bind and the app must still start.

Modules: `chess` (engine analysis commands), `coach` (AI turns, Assistant, personal Coach (`personal`, `personal_briefing`, `personal_tools`, `game_note_proposal`; at an analysis board the personal turn carries a board part and runs under the tab's analysis reservation), scoresheet reading, `sqlite_store`, `review_cache`, and `notebook`), `engine/{process,types,uci}` (UCI supervision),
`db/{mod,search,repository,ops,encoding,search_index,models,schema,migrations}`, `game` (active game
lifecycle), `pgn` + `lexer` (parsing and the offset index), `opening`, `puzzle`, `fs`, `oauth`,
`credentials`, `lichess`, `chesscom`, `progress`, `sound`, `file_workspace`, and `infra/*`
(`path_authority`, `net`, `fs`, `blocking`, `runtime`, `validation`).

## 2. The renderer boundary

Commands are `#[tauri::command] #[specta::specta]` functions, collected in
`tauri_specta::collect_commands!` at `src-tauri/src/main.rs:1661-1892`; events in `collect_events!` at
`main.rs:1893-1908`. Running the debug binary with `--export-bindings-only` (what
`pnpm bindings:generate` does) rewrites `src/bindings/generated.ts`; compiling alone does not.
The export is behind `#[cfg(debug_assertions)]`, so a release build exports nothing at all.

- The renderer imports `commands` and `events` from `src/bindings/generated.ts`, and reaches Tauri
  only through `src/platform/` (`tauri.ts`, `native.ts`, `errors.ts`).
  `pnpm tauri:boundary:check` enforces both.
- A new event goes into `collect_events!`. Emitting by bare string is how the `search_progress` and
  `convert_progress` incidents happened — see `.claude/rules/ipc-events.md`.
- `pnpm bindings:check` re-runs the exporter and fails if the checked-in file differs by a byte.
  Never hand-edit it.

Where the bindings are consumed:

| Area | Files | Commands / events |
| --- | --- | --- |
| Active game | `src/components/boards/BoardGame.tsx` | `startGame`, `makeGameMove`, `takeBackGameMove`, `abortGame`, `resignGame`, `getGameState`, `getGameEngineLogs`; `gameMoveEvent`, `clockUpdateEvent`, `gameOverEvent` |
| Databases / PGN | `src/components/databases/{DatabasesPage,AddDatabase}.tsx` | `clearGames`, `convertPgn`, `exportToPgn`, `deleteDatabase`, `mergePlayers`, `createIndexes`, `deleteIndexes` |
| Analysis | `src/components/boards/EvalListener.tsx`, `src/components/panels/analysis/ReportPanel.tsx`, `src/components/engines/EngineSettings.tsx` | `getEngineConfig`, `cancelAnalysis`; `bestMovesPayload` |
| Review cache & background review | `src/utils/coach/backgroundReviewer.ts`, `src/components/coach/CoachPage.tsx`, `src/components/panels/analysis/ReportPanel.tsx` | `reviewCacheReconcileSource`, `reviewCachePruneSources`, `reviewCacheGetAnalysis`, `reviewCachePutAnalysis`, `reviewCachePutGameSummary`, `reviewCacheReportInvalid`, `reviewCacheQueryReviewedWindow` (closed error codes via `src/platform/coach.ts`) |
| Coach notebook | `src/components/coach/NotebookSection.tsx`, `src/components/coach/NotebookEntryDialog.tsx`, `src/components/coach/GameNoteDialog.tsx`, `src/components/coach/MistakeCategoriesDialog.tsx`, `src/components/coach/MistakeTallyCard.tsx`, `src/components/boards/SavePositionToNotebookModal.tsx`, `src/components/boards/GameNoteModal.tsx` | `notebookListEntries`, `notebookCreateEntry`, `notebookUpdateEntry`, `notebookSetEntryArchived`, `notebookSetPrincipleFocus`, `notebookDeleteEntry`, `notebookExportMarkdown`, `notebookDamagedStatus`, `notebookRestoreBackup`, `notebookStartEmpty`, `notebookListMistakeCategories`, `notebookCreateMistakeCategory`, `notebookRenameMistakeCategory`, `notebookReorderMistakeCategories`, `notebookDeleteMistakeCategory`, `notebookGetGameNote`, `notebookSaveGameNote`, `notebookDeleteGameNote`, `notebookListGameNotes`, `notebookMistakeTally`, `notebookPrincipleCounts` (closed error codes via `src/platform/coach.ts`) |
| Coach training | `src/components/coach/CoachPage.tsx`, `src/components/coach/TrainingSection.tsx`, `src/components/coach/TrainingPlanDialog.tsx`, `src/components/coach/TrainingMaterialsView.tsx`, `src/components/coach/TrainingMaterialDialog.tsx`, `src/components/coach/TrainingThisWeekView.tsx`, `src/components/coach/TrainingSessionNoteDialog.tsx`, `src/components/coach/TrainingReviewsView.tsx`, `src/components/coach/TrainingReviewDialog.tsx` | `notebookGetTrainingPlan`, `notebookDismissTrainingSetup`, `notebookSaveTrainingPlan`, `notebookListMaterials`, `notebookCreateMaterial`, `notebookUpdateMaterial`, `notebookSetMaterialFinished`, `notebookDeleteMaterial`, `notebookListSessionNotes`, `notebookCreateSessionNote`, `notebookUpdateSessionNote`, `notebookDeleteSessionNote`, `notebookTrainingMinutesSummary`, `notebookTrainingReviewOfferFacts`, `notebookCreateTrainingReview`, `notebookSkipTrainingReview`, `notebookUpdateTrainingReview`, `notebookDeleteTrainingReview`, `notebookListTrainingReviews`, `notebookGetTrainingReview`, `notebookEarlierMonthlyRatings`, `notebookGameNoteFactsSummary` (closed error codes via `src/platform/coach.ts`) |
| Personal Coach | `src/state/personalCoachTurns.ts`, `src/state/personalCoachBoard.ts`, `src/state/coachBoardContext.ts`, `src/state/coachAvailability.ts`, `src/state/dockMode.ts`, `src/components/assistant/PersonalCoachPanel.tsx`, `src/components/assistant/personalCoachStart.tsx`, `src/components/assistant/PersonalCoachTurnListener.tsx`, `src/state/savedConversations.ts`, `src/components/assistant/SavedConversationsHost.tsx`, `src/components/assistant/SavedConversationsMenu.tsx`, `src/components/panels/coach/BoardCoachPanel.tsx`, `src/components/coach/GameNoteProposalCard.tsx`, `src/components/coach/CoachChangeLine.tsx`, `src/components/coach/NotebookSection.tsx`, `src/utils/coach/reviewPacket.ts`, `src/utils/coach/gameNoteProposal.ts`, `src/utils/coach/gamesDigest.ts` | `personalTurn`, `coachConnectionHandles`, `notebookListCoachChanges`, `notebookUndoCoachChange`, `coachConversationsList`, `coachConversationRead`, `coachConversationSave`, `coachConversationDelete`; `personalTurnEvent` (closed error codes via `src/platform/coach.ts`) |
| Progress | `src/hooks/useProgress.ts`, `src/components/home/AccountCard.tsx` | `progressEvent` |

## 3. Engine connection and the UCI protocol

Implemented under `src-tauri/src/engine/process/`: `child.rs` (UCI I/O, child ownership and
termination), `supervisor.rs` (supervision and admission), `registration.rs` (registration and
launch), `actor.rs` (the actor and its command loop) and `logs.rs` (transcripts and redaction).

1. **Spawn** — `tokio::process::Command` with `Stdio::piped()` for `stdin`/`stdout`/`stderr`, under
   a spawn deadline (`deadlines.spawn`).
2. **Handshake** — `init_uci()` writes `uci` and `isready` and waits for `uciok` / `readyok`, each
   behind its own timeout (`deadlines.uciok`, `deadlines.readyok`).
3. **Configuration** — `set_option` (e.g. `UCI_Chess960`, `Threads`), validated in `engine/types.rs`
   (`MAX_ENGINE_LIMIT`, `MAX_ENGINE_OPTION_RESOURCES`).
4. **Search admission** — the renderer calls `prepare_engine_search`, which reserves one bounded,
   generation-owned native admission for the exact tab, application engine id and executable
   capability. The opaque generation is serialized as a string. `get_best_moves` consumes it once;
   tab close, exact stop, retirement and shutdown invalidate it before publication.
5. **Search** — `set_position` takes a FEN plus follow-up moves; `go` is parameterised by `GoMode`
   (time, depth, infinite). Every info and terminal payload carries the actor generation, and the
   renderer accepts it only for the current transient attempt fingerprint.

Output handling is asynchronous throughout: a dedicated `tokio::spawn` drains `stderr` line by line
into `log::error!`, `stdout` is read through a `BufReader<ChildStdout>` by
`read_bounded_engine_line` (`process.rs:149`), and each line is parsed by
`vampirc_uci::parse_one` into `UciMessage`. Reads are bounded by `deadlines.search` and
`deadlines.stop`, so a hung engine does not park a task forever.

Two different bounds, easily conflated. **Input is rejected, not trimmed:** a line longer than
`MAX_ENGINE_LINE_BYTES` (64 KiB) makes `read_bounded_engine_line` return
`Err(Error::ResourceLimit)`, and stderr is capped the same way at `MAX_ENGINE_STDERR_BYTES`
(512 KiB). **Retained logs are trimmed:** `BoundedLogs` (`process.rs:36-39`) keeps at most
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
`invalidInput`, `tooLarge`, `storage`, `cancelled`). Its schema is at version 3: three tables,
`Analyses`, `GameSummaries` and, since step 4b, `GameSheets` (one row per reviewed summary holding
the game sheet the personal Coach's `find_games` / `read_game` read, or the record that the sheet of
a sheet version could not be built; deleted with its summary by an `AFTER DELETE` trigger). An older
file migrates in place through the ordered `CACHE_MIGRATION_STEPS` (`1 → 2` the step-3c rating and
platform columns, `2 → 3` the sheets), one transaction per step on one connection, so no stored
analysis is lost; a failed step resets the cache, any other version resets as before.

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
the Coach change log (`CoachChanges`, schema v4), game notes and mistake categories
(`NotebookMeta`, `MistakeCategories`, `GameNotes`, `GameNoteTakeaways`, `GameNotePrincipleMarks`,
schema v2), and training plan, materials, session notes, and reviews (`TrainingPlan`, `TrainingAreas`,
`TrainingReviewQuestions`, `TrainingMaterials`, `TrainingSessionNotes`, `TrainingReviews`, schema v3)
in `coach/notebook.db3` through `CoachSqliteStore`.
Unlike `reviews.db3`, `notebook.db3` is never deleted or recreated automatically: an unopenable or
corrupt file enters `Damaged` and a newer schema version enters `TooNew`, leaving the file untouched.
Sequential migrations (`MIGRATION_STEPS` for v1→v2, v2→v3, and v3→v4) write staged pre-upgrade backups
(`coach/backups/notebook-before-v2.db3`, `coach/backups/notebook-before-v3.db3`,
`coach/backups/notebook-before-v4.db3`) before altering the schema. Before the first validated write
of each local calendar day, `maybe_run_daily_backup` writes an online SQLite snapshot via
`backup_connection_to_target` (`src-tauri/src/db/bound_sqlite.rs`) to
`coach/backups/notebook-<yyyymmdd>.db3` and keeps the newest `7` backups. Explicit recovery commands
(`notebook_restore_backup`, `notebook_start_empty`) close handles, move `notebook.db3` and its side
files to `notebook.damaged-<yyyymmdd-hhmmss>.db3` (with rollback on failure), and install the
replacement. `notebook_export_markdown` writes one Markdown document (entries with writer attribution,
archived appendix, game notes, training plan, materials, session notes by month, and written reviews)
via `workspace_commands::save_native_export`.

Personal Coach turns (`src-tauri/src/coach/personal.rs`, `personal_briefing.rs`, `personal_tools.rs`)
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
- `GameMoveEvent` (`game.rs:187`) — `game_id`, `session`, `revision`, `moves`, `fen`, `white_time`,
  `black_time`.
- `ClockUpdateEvent` (`game.rs:199`) — `game_id`, `session`, `revision`, both clocks.
- `GameOverEvent` — mate, draw, or flag, carrying `GameResult`.

`session` and `revision` are the correlation discriminators. A listener must match on them rather
than assuming the newest payload belongs to the newest request — that assumption is the bug class
`.claude/rules/async-resource-invariants.md` exists to prevent.

## 6. Bottlenecks that are still real

Two entries that stood here before the 2026-08-09 audit — unbounded engine logs and timeout-free
reads — are fixed (§3) and were removed. What remains, each verified on 2026-08-29:

1. **Threefold repetition keyed by FEN string** — `game.rs:248` holds
   `position_history: HashMap<String, u32>`. Building a FEN and hashing a string on every move is
   far more expensive than a Zobrist hash, and it makes position identity depend on exactly which
   FEN fields the key includes.
2. **Moves stored as an opaque blob** — SQLite cannot index into `Vec<u8>`, so searching for a move
   sequence means decoding games or maintaining the separate `MmapSearchIndex`, which costs RAM and
   has to be kept in sync with the table it shadows.
3. **`GameMoveEvent` carries the whole move list on every move** — the JSON payload grows with game
   length, and unthrottled `ClockUpdateEvent`s share the same IPC channel.
