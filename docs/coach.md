# Coach

The Coach is a chat about the position on the analysis board. The user asks a question, a language model answers, and the model can ask the user's own engine and reference database before it does. Decisions: `d-20261122-18` to `d-20261122-21` in `tasks/decisions.md`.

| Part | Where |
| --- | --- |
| Native: connections, secrets, sign-in, provider traffic, the turn | `src-tauri/src/coach/` |
| Shared rotating-token session (also used by the ChessRiddle connection) | `src-tauri/src/infra/token_session.rs` |
| Panel, transcript, composer | `src/components/panels/coach/` |
| Connections in Settings | `src/components/settings/coach/` |
| Renderer state: selection, conversation per tab, running turns | `src/state/coach.ts`, `src/state/coachSession.ts`, `src/state/coachTurns.ts` |
| Repertoire lines for the position | `src/state/repertoireIndex.ts` |
| Assistant panel, targets, help topics | `src/components/assistant/`, `src/components/assistant/topics/` |
| Assistant state and turns | `src/state/coachAvailability.ts`, `src/state/assistant.ts`, `src/state/assistantTurns.ts` |
| Native scoresheet photo intake and reading | `src-tauri/src/coach/scoresheet_photo.rs`, `src-tauri/src/coach/scoresheet.rs` |
| Scoresheet import pane, review panel, tree builder, photo store | `src/components/tabs/ImportPhotoPane.tsx`, `src/components/panels/scoresheet/`, `src/utils/scoresheet.ts`, `src/state/scoresheetPhotos.ts` |
| Own-game review cache | `src-tauri/src/coach/review_cache.rs`, `src/platform/coach.ts` |
| Shared SQLite store owner | `src-tauri/src/coach/sqlite_store.rs` |
| Coach notebook store, renderer logic, and UI | `src-tauri/src/coach/notebook.rs`, `src/utils/coach/notebook.ts`, `src/components/coach/Notebook*.tsx`, `src/components/boards/SavePositionToNotebookModal.tsx` |
| Game notes dialog, categories, tally, cards, and board modal | `src/components/coach/GameNoteDialog.tsx`, `src/components/coach/MistakeCategoriesDialog.tsx`, `src/components/coach/GameNoteCard.tsx`, `src/components/coach/MistakeTallyCard.tsx`, `src/components/boards/GameNoteModal.tsx`, `src/state/atoms/gameNoteTakeaway.ts` |
| Coach training plan, materials, session notes, and reviews | `src/components/coach/Training*.tsx`, `src/utils/coach/training.ts`, `src/utils/coach/week.ts`, `src/utils/coach/trainingReview.ts` |
| Shared Coach proportional bar marks | `src/components/coach/CoachMarks.tsx`, `src/components/coach/CoachMarks.module.css` |
| Background game reviewer, document builders, insights | `src/utils/coach/`, `src/state/ownGamesIdentity.ts`, `src/state/backgroundReviewSettings.ts` |
| Coach page and background review host | `src/routes/coach*.tsx`, `src/components/coach/` |

## The switch

`RELEASE_AVAILABLE` in `src-tauri/src/coach/mod.rs` is `true` since Felix's release on 2026-11-24, so every build has the Coach. It stays as the kill switch: with it `false`, a release build has no Coach (no panel, no settings category, no hotkey, and every Coach command refuses with `unavailable`), while a build whose identifier ends in `.dev` (`pnpm dev`, or a build made with `--config src-tauri/tauri.dev.conf.json`) still has it.

## Connections

A connection is one way to reach a model. Its secret lives in the system keyring as one document. The renderer gets a summary (label, kind, address, account email, status) and never a key or a token.

| Kind | How it is made | Wire format | Hosts |
| --- | --- | --- | --- |
| ChatGPT sign-in | "Continue with ChatGPT": OpenAI's documented sign-in for locally run apps, in the system browser | Responses API | `auth.openai.com`, `api.openai.com` |
| Grok sign-in | "Sign in with Grok": the device-code flow of xAI's command-line client. Unofficial, labelled so, and it may stop working | Responses API | `auth.x.ai`, `api.x.ai` |
| API key or local model | An address and an optional key. Presets for OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama, LM Studio | Chat Completions | The address the user entered |

There is at most one ChatGPT and one Grok connection. A new sign-in takes the place of the existing one. To switch to another ChatGPT account, remove the connection first and sign in again: the provider issues a client id per installation and account, and a sign-in that returns a different one is refused.

Google has no sign-in for other apps: a Google AI Pro or Ultra subscription cannot be used here, and signing in as Google's own command-line tools is against Google's terms and has cost users their access (`d-20261122-32`). Gemini is reached with an API key from Google AI Studio through Google's OpenAI-compatible address, which the "Google Gemini" preset fills in. Three things differ from other services and are handled in the Chat Completions backend for every provider alike:

- A tool call can come with provider data (`extra_content`; Gemini puts the signature of its reasoning there) that has to go back unchanged with that call in the next round of the turn. It is kept with the call for the turn and never read.
- A tool call can come without an index and with an empty id; it then gets an id of its own so that its result can name it.
- A wrong or missing key is answered with HTTP 400 and words, not with 401.

An API address is `https` to a public host, or `http` to this machine or a private-range address. A key is only ever attached to a request at the stored scheme, host and port, below the stored path.

Removing a sign-in deletes it on this computer first and then asks the provider once to withdraw it. If the provider does not confirm within ten seconds, Settings says so.

## What is sent, and where

A turn sends the following to the provider of the chosen connection, and to nobody else:

- the Coach's instructions and the user's question (at most 4,000 characters),
- the earlier messages of this tab's conversation (the newest 40, at most 96 KiB),
- the position: the start position and the moves that lead to it,
- the game in the tab as PGN, with its comments and variations (at most 24 KiB),
- what the user's engine found: a baseline search of the position, and every line the model asked the engine about,
- move statistics from the reference database, if one is selected,
- the lines the user's repertoire files play from the position (at most 8 KiB).

Not sent: other tabs, files, database contents beyond the move statistics of the positions asked about, engine binaries, account data of other connections. There is no telemetry. Requests to the sign-in providers ask them not to store the conversation (`store: false`).

The ChatGPT sign-in sends OpenAI a random id for this installation (stored beside the Coach's credential registry) and the app's name. The first-use notice in the panel tells the user which data goes to the chosen provider before the first question is sent.

Every request of the Coach carries the app's shared user agent: the app's name and version and the publisher's contact address (`STUDIO_USER_AGENT` in `src-tauri/src/infra/net.rs`). It says nothing about the user.

Provider error texts stay in the native log, shortened and without the connection's key. The renderer gets one of the codes in `src-tauri/src/coach/error.rs`.

## A turn

A turn is an analysis operation: the renderer reserves it with `prepare_analysis`, `coach_turn` claims it, and cancel, closing the tab, a reload and quitting end it like any other analysis. It runs a private engine process of the user's chosen engine, which is gone when the turn ends.

Bounds: 6 model rounds, 4 tool calls per round, 5 minutes in total, a 2-second baseline search and 1.5 seconds per engine call. Moves the model writes as `[[...]]` lines are checked for legality from the turn's position. An illegal line costs one repair round and is shown as plain text if it stays illegal.

The model never changes the game. A line in an answer previews on the board when clicked, and a button inserts it as a variation.

Game Review offers a second entry point into the same path: when at least one AI connection exists (`assistantAvailableAtom`), each key moment marked `?!`, `?` or `??` shows an "Explain" action that focuses the position before the move, places a transient per-tab request (`coachExplainRequestFamily`) holding a translated question about that moment, and opens the Coach tab. `CoachPanel` waits for connections and the effective connection's model list to settle (without waiting for the engine list), drops any request whose document, position or 30-second lifetime no longer matches, and routes the request once through the same typed-question path (draft when busy or missing connection/model/engine, first-use notice when not yet accepted, otherwise `sendCoachMessage`). What is sent is unchanged.

## Assistant

The Assistant is a read-only AI helper that explains how ChessRiddle Studio works, links directly to settings and pages in the app, and can prepare a feedback draft when something is missing or broken. It changes no setting, file, database, or game, and never sends feedback itself.

**Entry points and visibility.** The Assistant is reachable from the Help menu (`Assistant`, in both the macOS native menu and the in-app menu) and from a button beside Feedback in the navigation row. Both entries appear only when the Coach switch is enabled and at least one AI connection exists in the credential registry (`coach_connection_handles`, checked without reading the system keyring; failures fail closed, log, and re-check after connections change). It opens as a docked right panel (or an overlay with a close control below `56em` window width), sharing the Coach's stored connection, model, and effort selection. The conversation lives in memory for that window only.

**What a turn sends.** Built natively from the bounded renderer input and sent only to the provider of the chosen connection:

- the Assistant's instructions, the user's question, and the earlier completed exchanges of this window's conversation,
- the app version and operating system (native facts) and the interface language,
- where the user is: the current page and, on a board tab, its tab kind,
- setup facts already held by the renderer without starting a read: the names of installed engines (fenced as data; sent as "not known" if the engine list has not been read yet) and whether a reference database is chosen,
- the topic index (id, title, one-line summary of every shipped help topic),
- the settings list (target id, category, title, description of every setting shown in this build, in the interface language),
- the link targets (id and label),
- the full text of the help topics the model requests via its `read_topics` tool.

Not sent: games, positions, files, file names and paths, database names, account names, keys, or setting values. A separate first-use notice (stored per connection under `assistant-notice-accepted`, independent of the Coach's acceptance) names this list before the first question is sent.

**Bounds and turn lifecycle.** An Assistant turn runs under a window-owned native read reservation (`prepare_native_read` / `cancel_native_read`), so Stop, closing the window, reloading, or quitting cancels it. It shares the Coach's bounded model loop and turn driver: 6 model rounds, 4 tool calls per round, and a 5-minute deadline, with its own slot pool (`MAX_ASSISTANT_TURNS = 4` overall, at most one per window). Native input bounds (`src-tauri/src/coach/mod.rs` `MAX_ASSISTANT_*`): 4,000-character question, 40 history messages / 96 KiB (shared with Coach), up to 64 topics (32 KiB per body, 512 KiB total, at most 4 topics per `read_topics` call), 256 settings (128 KiB total), 512 link targets, 64 engine names, plus per-field character limits (`128` id/turn-id/page/engine-name, `200` title, `400` summary/description, `64` tab kind, `32` language).

**Links, feedback hand-off, and help topics.** The model writes links as `[[target-id]]`, split by the shared bracket scanner. Only target ids offered in that turn become clickable links, rendered with the app's translated label (never model text); unknown ids and unclosed brackets stay plain text, with no repair round. Clicking a setting or category link navigates to Settings via a one-shot non-persisted request that clears any active search, switches to the category, scrolls to the row, and highlights it. The `draft_feedback` tool validates a feedback type and message against `src-tauri/src/feedback.rs`'s limits (10–5,000 characters) and attaches the draft to the answer; clicking the answer's feedback link opens the feedback form prefilled for the user to review and send. Shipped English help topics live in `src/components/assistant/topics/`, load lazily on first use, and resolve `{{label:...}}` references into the active interface language.

## Reading a scoresheet photo

The scoresheet photo import turns 1 to 4 photographs or PDF pages of a handwritten chess scoresheet into a legal unsaved game on an analysis board, with the photos shown beside the notation for review.

**Entry points and intake.** Shown as the "Photo" card in `ImportModal` whenever the Coach switch is enabled. Without a connection (`coach_connection_handles` in the credential registry, without reading the keyring), the pane links to Settings → AI (`coach`); otherwise it shares the Coach and Assistant's stored connection, model, and effort selection. Three native intake producers feed one bounded processor in `src-tauri/src/coach/scoresheet_photo.rs`:

- **File picker (`scoresheet_pick_photos`)**: opens the native multi-file picker (filter "Images and PDF") on `spawn_blocking` (never inside `BLOCKING_GATEWAY`), listing `jpg`, `jpeg`, `png`, `webp`, and `pdf` in lower and upper case. Dismissing the picker returns `cancelled`.
- **Clipboard (`scoresheet_paste_photo`)**: reads an image from the system clipboard via `arboard` on `BLOCKING_GATEWAY` (always off the UI thread so Linux cannot deadlock on its own clipboard content). No image or a backend error returns `clipboardEmpty`; an unprocessable image returns `photoUnreadable`.
- **Window drop (`ScoresheetPhotosDropped` + `scoresheet_take_dropped_photos`)**: when photo or PDF paths are dropped on a window, the native drop handler obtains up to 4 single-use `ImageRead` path-authority grants, keeps them in a per-window slot (never file bytes), and emits `ScoresheetPhotosDropped { drop }` to that window. `scoresheet_take_dropped_photos(drop)` consumes the slot once for the calling window (`notFound` otherwise); the slot is also cleared on a replacement drop, webview reload, or window close.

Picked and dropped files are read through the path authority with single-use `ImageRead` grants; symlinks and non-regular files are refused. Every input file is recognised by magic bytes (JPEG, PNG, WebP, or `%PDF-` — never by extension). A PDF is rendered page by page in the helper process described below, and every rendered page, like every photo, is decoded under explicit limits, oriented by EXIF, scaled down only to fit the long edge bound, flattened over white if transparent, and re-encoded from pixels as metadata-free JPEG (removing camera location and other EXIF/metadata).

**PDF pages (`src-tauri/src/coach/scoresheet_pdf.rs`, d-20261127-01).** PDFs are rendered with `hayro` (pure Rust, default features with its embedded standard fonts) in a short-lived child process: the app's own executable started with the hidden `--internal-scoresheet-pdf-render` argument, which the first statement of `main` handles before any Tauri, logging, instance-lock, or Specta setup. The parent writes the PDF and the number of wanted pages to stdin; the child returns the total page count and up to 4 JPEG pages on stdout in a length-prefixed format. Before parsing, the child caps its memory (`HELPER_MEMORY_CAP_BYTES`, `512 MiB`: `RLIMIT_DATA` on Linux, a job-object process memory limit on Windows, none enforceable on macOS), makes itself non-dumpable (`PR_SET_DUMPABLE` on Linux, `RLIMIT_CORE` 0 on other Unix, no error dialogs on Windows), and arms a `30 s` self-exit (`HELPER_DEADLINE`); any setup failure exits before parsing. The parent runs inside `BLOCKING_GATEWAY`, clears the child's environment except loader variables (`LD_LIBRARY_PATH`; `SystemRoot`, `WINDIR`), enforces the same deadline, reads at most `MAX_HELPER_STDOUT_BYTES`, kills and reaps the child on every exit path, and passes every page through the photo processor. A page fails the whole PDF when its crop box is degenerate, its contents cannot be read, or an image fails to decode (no blank pages); encrypted PDFs fail. Batches look at no more than 4 files and return no more than 4 images; unrendered pages count in `skipped`, a failed PDF counts once in `failed`. Failures are logged by category, exit code or signal, and I/O error kind, never with paths or content. Measured (release, Linux): a 4-page A4 600-dpi scan renders in `0.67 s` at `200 MB`; a 2 MB PDF inflating to 2 GiB aborts only the child. Known limit: on macOS a memory bomb is stopped only by the deadline and the operating system.

**What a reading sends, and where.** Built natively from the validated request (`scoresheet_read`) and sent only to the provider of the chosen connection (Responses API `input_image` / `input_text`, Chat Completions `image_url` / `text`, with no `detail` field):

- the 1 to 4 processed JPEG photos as `data:image/jpeg;base64,...` URLs (including player names and anything else written on the sheet),
- the transcription instructions (transcribe exactly what is written, convert piece letters to English SAN, return one JSON object with `status`, `headers`, and `moves`),
- in correction rounds (when replaying moves from the standard starting position encounters an illegal move), the failed move number and colour, the failed token, the current position's FEN, and its legal SAN moves (no tools are sent).

Not sent: other files, file names or paths, games, engines, databases, or other connections. A separate first-use notice (`scoresheet-notice-accepted`, stored per connection) names this list before the first read is sent. Processed photos are held in renderer memory only (for at most 4 open tabs, cleared on tab close, replacement game, or finish) and are never written to web storage or disk.

**Bounds and turn lifecycle.**

- **Image processing (`src-tauri/src/coach/scoresheet_photo.rs`):** up to `4` photos or PDF pages (`MAX_SCORESHEET_PHOTOS`; extra files and unrendered pages are counted in `skipped`), input file at most `32 MiB` (`MAX_INPUT_FILE_BYTES`), decoder limits of `12,000 px` per side (`MAX_DECODE_DIMENSION`) and `256 MiB` allocation (`MAX_DECODE_ALLOC_BYTES`), long edge scaled down to at most `2,048 px` (`MAX_LONG_EDGE`), JPEG encoded at quality `85` and retried once at quality `70` if above `1.5 MiB` (`MAX_OUTPUT_JPEG_BYTES = 1_536 * 1024`; still over `1.5 MiB` fails with `photoUnreadable`). `scoresheet_read` re-validates every incoming JPEG data URL natively against the `1.5 MiB` bound and JPEG magic bytes.
- **Reading turn (`src-tauri/src/coach/scoresheet.rs`):** runs under a window-owned native read reservation (`prepare_native_read` / `cancel_native_read`), so Cancel, closing the tab/window, reloading, or quitting cancels it (`cancelled`). Admission allows at most `1` read per window and `2` overall (`MAX_SCORESHEET_READS`, else `busy`). A read runs at most `4` model rounds (`MAX_READ_ROUNDS`, initial reply + malformed retries or illegal-move correction rounds) within `TURN_DEADLINE` (`300` seconds, else `limitExceeded`), with at most `300` rows (`1..=300` ascending), `12`-character move tokens (`MAX_MOVE_TOKEN_CHARS`), `120`-character headers (`MAX_HEADER_CHARS`), and `600` remaining tokens in `stopped` (`MAX_STOPPED_TOKENS`). A provider, transport, or deadline failure in any round fails the whole read.

**Commands, event, and error codes.**

- Commands (all listed in `CLOSED_ERROR_COMMANDS`): `scoresheet_pick_photos`, `scoresheet_paste_photo`, `scoresheet_take_dropped_photos`, `scoresheet_read`.
- Registered event (`collect_events!`): `ScoresheetPhotosDropped`.
- Error codes added to `src-tauri/src/coach/error.rs`: `photoUnreadable`, `clipboardEmpty`, `imagesUnsupported` (including HTTP `400`/`404`/`422` refusals naming images/vision/modalities on requests with images and a `no_image` model reply), and `scoresheetUnreadable` (`not_a_scoresheet` or no legal move read).

## Own games, background review, and the review cache

Step 1 of the Coach platform identifies the user's own games, reviews them in the background with the user's own local engine, shows cross-game insights and the newest 50 reviewed games on `/coach`, and offers stored reviews when opening a matching game in the Review panel. It contains no AI and nothing of this step leaves the machine: no provider requests, no telemetry, and no new network traffic occur.

**What is stored where:**

- **Review cache (`src-tauri/src/coach/review_cache.rs`)**: stored in the private application-owned `coach` root inside application data (`AppOwnedDefaultRoot::Coach` in `src-tauri/src/infra/path_authority/mod.rs`, `0o700` on Unix) in one SQLite database, `reviews.db3`. Opens are descriptor-bound through `AuthorizedDir` and `BoundDatabase` (never by path name), owned by `ReviewCache` in `AppState`, require the application-data instance lock, and run cancellably on `BLOCKING_GATEWAY`.
- **Cache contents and bounds**: `reviews.db3` holds only computed review documents (`StoredAnalysisDocument` keyed by the SHA-256 of `reportRootFingerprint`, bounded at `20,000` rows of at most `64 KiB` each; and `StoredGameSummaryDocument` — whose reviewed variant is `ReviewedGameSummaryDocument` — keyed by source id and content SHA-256, bounded at `50,000` rows of at most `4 KiB` each, least-recently-written evicted first). It is a pure cache: deleting `reviews.db3` loses nothing the user wrote, and any unopenable, corrupt, or wrong-version file is removed together with its SQLite side files (`-wal`, `-shm`, `-journal`) and recreated.
- **User preferences (`documentPreferences.atomWithStorage`)**: hand-entered own player names (up to `16` names of at most `128` characters) and marked game sources (up to `64` sources) live in `own-games-identity` (`ownGamesIdentityAtom`); background-review switches (`enabled`, default `true`; `includeOlderGames`, default `false`) live in `background-review-settings` (`backgroundReviewSettingsAtom`); shared report settings live in `report-settings` (`reportSettingsAtom`).

**Local-only execution and non-destructive behaviour:**

- The background reviewer (`src/utils/coach/backgroundReviewer.ts`, mounted via `src/components/coach/BackgroundReviewHost.tsx`) runs `analyze_game` locally with the user's chosen local engine (`500 ms` per position, `Threads = 1`, `Hash <= 128 MiB`, no novelty lookup) under reservation tab `background-review` after a `20 s` startup delay (or immediately when `/coach` opens). It stops immediately when the user starts a manual report, pauses, switches the setting off, changes/removes the engine, or when the cache becomes unavailable. A pass reads the own names, the connected accounts, the marked and the switched-off sources and the older-games switch once, when it starts; a change of any of them, like a change of the engine, stops the running pass and starts a new one at once. The game under analysis is cancelled without a stored record or a failed attempt and is analysed again.
- Background review never writes into any user PGN file or database. A stored review is applied only when the user explicitly clicks "Show the review from …" in `ReportPanel`, which writes the open tab's evaluations and, as the user's stored marks choice says (`reportSettingsAtom.marks`: only moves the user has not marked by default, all moves, or none), its basic move marks through the shared report mutation core (`applyStoredReview`, with normal undo and unsaved-changes behaviour).

## Notebook

Step 2a of the Coach platform (`d-20261128-26` to `d-20261128-34` in `tasks/decisions.md`) adds a manual Notebook section to `/coach` (`?section=notebook`) for user-authored `principle`, `lesson`, and `note` entries. It contains no AI and nothing leaves the machine: no network requests and no telemetry occur.

**What is stored where (`src-tauri/src/coach/notebook.rs`, `src-tauri/src/coach/sqlite_store.rs`):**

- **Shared SQLite store owner (`src-tauri/src/coach/sqlite_store.rs`):** `CoachSqliteStore` provides the shared lifecycle used by both `ReviewCache` (`reviews.db3`) and `NotebookStore` (`notebook.db3`, owned by `AppState.notebook`) inside the private application-owned `coach` root (`AppOwnedDefaultRoot::Coach`, `0o700` on Unix). Both open lazily via `AuthorizedDir::database_target` and `BoundDatabase` (descriptor-bound, never by path), require the application-data instance lock, run shutdown-cancellable statements on `BLOCKING_GATEWAY`, close for the run as `unavailable` after `3` consecutive runtime storage failures, and cancel and drop handles on application exit.
- **Notebook file and bounds (`coach/notebook.db3`):** bounded at `5,000` entries; title `1..=200` chars; body up to `16 KiB` plain text (rendered via the Guide's shared `PlainMarkupBody` in `src/components/assistant/guide/GuideTopicBody.tsx` without resolving HTML or Guide links); optional group up to `64` chars; optional source up to `200` chars; `inFocus` on up to `5` non-archived principles (archiving clears focus); and for lessons an optional normalised FEN (`<= 128` chars), board orientation, and up to `40` SAN moves (`<= 12` chars each). Search uses a lower-cased `SearchText` column for non-ASCII case-insensitive matching.

**Daily backups, damaged recovery, and Markdown export:**

- **Daily backups (`coach/backups/`):** before the first validated write of each local calendar day, `maybe_run_daily_backup` writes an online SQLite snapshot via the shared `backup_connection_to_target` helper (`src-tauri/src/db/bound_sqlite.rs`) to `coach/backups/notebook-<yyyymmdd>.db3` and prunes matching backup filenames to keep the newest `7` without touching other files. A failed backup or prune is logged once per day with its category and date, does not block the write, and retries on the next day's first write.
- **Damaged and too-new handling:** unlike `reviews.db3`, `notebook.db3` is never deleted or recreated automatically. An unopenable or integrity-failing file leaves `notebook.db3` untouched and answers `damaged`; a newer `PRAGMA user_version` answers `tooNew`. When `damaged`, `notebook_damaged_status` inspects `coach/backups/` read-only for the newest backup passing version and integrity checks. The two no-argument recovery commands (`notebook_restore_backup` and `notebook_start_empty`) close all handles, move `notebook.db3` and its SQLite side files (`-wal`, `-shm`, `-journal`) to `notebook.damaged-<yyyymmdd-hhmmss>.db3` (rolling back all moves if a move or install fails), and never delete damaged copies.
- **Export:** `notebook_export_markdown` formats active entries grouped by kind and group (plus an appendix of archived entries) and writes one `.md` file through the crate-internal `workspace_commands::save_native_export` save dialog / no-follow / durability helper. Dialog dismissal returns `cancelled`; write or durability failures return `writeFailed`.
- **Commands and errors:** `notebook_list_entries`, `notebook_create_entry`, `notebook_update_entry`, `notebook_set_entry_archived`, `notebook_set_principle_focus`, `notebook_delete_entry`, `notebook_export_markdown`, `notebook_damaged_status`, `notebook_restore_backup`, and `notebook_start_empty` — all registered in `CLOSED_ERROR_COMMANDS` with `NotebookCommandError` / `notebookErrorCode` in `src/platform/coach.ts`.

## Game notes

Step 2b of the Coach platform (`d-20261129-02` to `d-20261129-09` for D1–D8, `d-20261129-10` for the legality split, and bundle ceilings `d-20261129-01`, `d-20261129-11`, `d-20261129-12` in `tasks/decisions.md`) adds post-game notes, move takeaways, user-owned mistake categories, hand-set principle marks, the mistake tally, and principle kept-counts on top of `notebook.db3`. It contains no AI and nothing leaves the machine.

**Schema version 2 and migration (`src-tauri/src/coach/notebook.rs`):**

- **Upgrade from version 1:** on open, a version-1 `notebook.db3` is first checked read-only (`validate_existing_readonly` for `PRAGMA integrity_check(1)` and table `Entries`); a corrupt version-1 file stays `Damaged`, untouched and not copied. Otherwise `migrate_notebook_v1_to_v2` writes `coach/backups/notebook-before-v2.tmp` via `backup_bound_database`, validates the copy read-only, and renames it via `entry_identity_at` + `rename_entry_into_child` to `coach/backups/notebook-before-v2.db3` (overwriting any leftover `.tmp`, and keeping an existing `notebook-before-v2.db3` untouched; `parse_backup_filename` ignores both). It then applies `V2_ADDITIONS_SQL` and `PRAGMA user_version = 2` (`SCHEMA_VERSION`) in one transaction. Any copy or rename failure leaves the store `Unavailable` for the run without migrating; a failed migration rolls back so the file remains at version 1 and the store stays `Unavailable`; a cancelled open leaves the store unopened so the next request retries. `notebook_restore_backup` accepts both version 1 and version 2 daily backups and leaves a restored version-1 file unopened so the next request migrates it; a version above `2` returns `TooNew`.
- **Tables (`V2_ADDITIONS_SQL`):** `NotebookMeta` (`Key`, `Value`, holding `default_categories_seeded`), `MistakeCategories` (`Id`, `Name`, unique `NameLower`, `SortOrder`), `GameNotes` (`AnalysisKey` primary key, `White`, `Black`, `Date`, `DateKey`, `Result`, `Event`, `MainlinePlies`, `StartFen`, `Orientation`, `MainlineSan`, `Conclusion`, `SearchText`, `CreatedAt`, `UpdatedAt`; indexed by `GameNotesOrder` on `(DateKey IS NULL) ASC, DateKey DESC, UpdatedAt DESC, AnalysisKey ASC`), `GameNoteTakeaways` (`Id`, `AnalysisKey` `ON DELETE CASCADE`, nullable `MovesBefore` distinguishing `0` before the first move from `NULL` for the whole game, `PositionFen`, `MoveSan`, `MoveLabel`, `CategoryId` `ON DELETE SET NULL`, `Text`, `SortIndex`; indexed by `GameNoteTakeawaysByNote`), and `GameNotePrincipleMarks` (`AnalysisKey` `ON DELETE CASCADE`, `PrincipleId`, `PrincipleTitle`, `Kept` `0 | 1`, `SortIndex`, primary key `(AnalysisKey, PrincipleId)`; indexed by `GameNotePrincipleMarksByPrinciple`). Marks keep `PrincipleTitle` and outlive unfocused or deleted principles.
- **Bounds and validation split:** `MAX_GAME_NOTES = 5,000`; `MAX_CONCLUSION_BYTES = 4 KiB`; `MAX_TAKEAWAYS_PER_NOTE = 30`; `MAX_TAKEAWAY_TEXT_BYTES = 1 KiB`; `MAX_MISTAKE_CATEGORIES = 16`; `MAX_CATEGORY_NAME_CHARS = 64`; `MAX_PRINCIPLE_MARKS_PER_NOTE = 10`; `MAX_GAME_META_CHARS = 200` (names, date, result, event) and `PrincipleTitle` cut to `200` chars; `AnalysisKey` exactly `64` hex chars (`is_valid_sha256_hex`); `MAX_POSITION_FEN_CHARS = 128`; `MAX_LINE_MOVE_CHARS = 12`; `MAX_MOVE_LABEL_CHARS = 16`; `MAX_TAKEAWAY_MOVES_BEFORE = 5,000`; `MAX_GAME_MAINLINE_MOVES = 600` (games above 600 mainline moves omit `MainlineSan`); `MAX_GAME_NOTES_PAGE_LIMIT = 50` per page. The renderer checks chess legality (`validateLessonPosition`, `validateLessonLine`, `validateGameNoteDraft`) and bounds before sending; the native side re-checks all bounds and ASCII/shape constraints (`validate_game_note_input`).
- **Commands (`CLOSED_ERROR_COMMANDS` with `NotebookCommandError`):** `notebook_list_mistake_categories`, `notebook_create_mistake_category`, `notebook_rename_mistake_category`, `notebook_reorder_mistake_categories`, `notebook_delete_mistake_category`, `notebook_get_game_note`, `notebook_save_game_note`, `notebook_delete_game_note`, `notebook_list_game_notes`, `notebook_mistake_tally`, and `notebook_principle_counts`.

**Identity by moves, board entry points, tally, principle counts, and export:**

- **Analysis-key identity and its costs:** each game note is keyed by `computeAnalysisKeyFromRoot(root)` (SHA-256 of `reportRootFingerprint`, the same identity as step 1 without reading or touching `reviews.db3`), and reading or saving never modifies the open game's tree or dirty state. Because identity comes from the start position and mainline moves alone, two games with identical moves share one note (the dialog displays a notice if stored player names or date differ after the 200-char cut), and editing a game's moves changes its analysis key so the edited game starts without a note while the earlier note stays intact in Game notes. Notes store their own game headers, orientation, and mainline SAN so "Open game" (`buildGameNoteAnalysisTree`, mapping non-game results to `*`) and opening a takeaway (`buildTakeawayAnalysisTree`, opening at `movesBefore` when `getBoardState` matches or falling back to `positionFen` alone) open a new analysis tab with a copy of the stored moves rather than the user's annotated game. Saving a note with no conclusion, no principle marks, and no takeaways is refused on create and asks before calling `notebook_delete_game_note` on an existing note.
- **Board entry points and categories:** an analysis board opens the lazy `GameNoteModal` / `GameNoteDialog` through the transient per-tab request atom `gameNoteRequestFamily` (disposed on tab close) from the board's More menu ("Game note…", disabled with no moves, absent on non-analysis boards), a Review panel `KeyMoments` row ("Note", prefilled via `buildKeyMomentNoteText`), or a mainline move's context menu in `CompleteMoveCell` ("Add takeaway", gated by `canAddTakeawayForMove`, absent on side-line moves). On first use, the renderer sends the four translated default category names to `notebook_list_mistake_categories`, which seeds them once when `default_categories_seeded` is absent; `MistakeCategoriesDialog` adds, renames (preserving counts), reorders, and removes (clearing `CategoryId` while keeping takeaway text).
- **Tally, principle counts, and export:** `notebook_mistake_tally` aggregates takeaways over `MistakeTallyWindow` (`last10`, `last30`, `all` ordered by `GameNotesOrder`) with totals across the window and per-game rows for at most the newest `30` (`MISTAKE_TALLY_MAX_ROWS`); `MistakeTallyCard` renders proportional bars (`ProportionBar` in `src/components/coach/CoachMarks.tsx`, shared with `InsightsCard`) beside the counts and shows an error with Retry on failure. `notebook_principle_counts` counts `kept` / `rated` over the newest `10` (`PRINCIPLE_COUNT_WINDOW`) marking game notes per principle in focus; the Principles tab renders "Kept in N of M rated games" with a `ProportionBar` when `rated > 0` and hides only the counts if loading fails. `notebook_export_markdown` calls `build_notebook_markdown` natively to append a `## Game notes` section (conclusion, principle marks, and takeaways with position FEN, move label, and category) after the entries and archived appendix.

**What the tests and the real-app flow prove:**

- **Native unit tests (`src-tauri/src/coach/notebook.rs`):** prove v1→v2 migration (staged copy and rename before schema change, existing `notebook-before-v2.db3` preserved, `.tmp` overwritten, failed copy/rename/SQL rollback leaving v1 intact, cancelled open, corrupt v1 staying `Damaged`, v1 daily backup restore and next-open migration), all G1 bounds, category seeding-once/CRUD/case-insensitive uniqueness, `moves_before = 0` vs `None`, empty-note handling, tally windows above 30 notes, principle counts above 10 marking notes and for deleted principles, and Markdown export with game notes.
- **Renderer unit, component, and e2e tests:** `src/utils/coach/notebook.test.ts` and `src/platform/tauri.test.ts` prove analysis-key parity with step 1, legality/bound checks, `> 600`-move line omission, opening trees, and `CLOSED_ERROR_COMMANDS` registration; `GameNoteDialog.test.tsx`, `GameNotesTab.test.tsx`, `BoardControls.test.tsx`, `GameReview.test.tsx`, and `CompleteMoveCell.test.tsx` prove all three entry points, late-response cancellation tokens, error/retry/damaged/tooNew states, dirty and empty-delete prompts, and proportional bar rendering; Playwright e2e (`e2e/coach-page.spec.ts`, `e2e/saved-layouts.spec.ts`, `e2e/game-report.spec.ts`, `e2e/engine-gap.spec.ts`) pins mocked snapshots for the dialog, More menu, Review key moments, Game notes tally, and Principles counts plus the mainline-only "Add takeaway" check in `e2e/engine-gap.spec.ts`.
- **Real-application flow (`pnpm verify:app --coach-notebook`, `scripts/verify-app.mjs`):** drives the release binary off-screen to write a game note with a conclusion and two takeaways in two categories from an analysis board, verify the note and tally counts on `/coach` before and after a full quit-and-restart on the same profile, and write the post-restart Game notes screenshot.

## Training

Step 2c of the Coach platform adds a Training section to `/coach` (`?section=training&view=week|plan|materials|reviews`) on top of `notebook.db3` for user-owned training plans, study materials, hand-logged session notes in minutes, and weekly and monthly reviews. It contains no AI, enforces no target, schedule, or review, and nothing leaves the machine.

**Schema version 3 and migration (`src-tauri/src/coach/notebook.rs`):**

- **Upgrade to version 3 (`MIGRATION_STEPS` / `run_migration_step` / `migrate_notebook_from`):** on open, a version-2 `notebook.db3` is checked read-only (`validate_existing_readonly` for `PRAGMA integrity_check(1)` and `NOTEBOOK_V2_REQUIRED_TABLES`); a corrupt version-2 file stays `Damaged`, untouched and not copied. Otherwise `run_migration_step` writes `coach/backups/notebook-before-v3.tmp` via `backup_bound_database`, validates the copy read-only, renames it via `entry_identity_at` + `rename_entry_into_child` to `coach/backups/notebook-before-v3.db3` (keeping an existing `notebook-before-v3.db3` untouched), and applies `V3_ADDITIONS_SQL` and `PRAGMA user_version = 3` (`SCHEMA_VERSION`) in one transaction. A version-1 file runs step 1→2 (`notebook-before-v2.db3`) and then step 2→3 (`notebook-before-v3.db3`), each with its own copy and transaction. Any copy or rename failure leaves the store `Unavailable` for the run without migrating; a failed migration rolls back to the version it started from; `notebook_restore_backup` accepts versions `1`, `2`, and `3` and leaves restored older files unopened so the next request migrates them.
- **Tables (`V3_ADDITIONS_SQL`):**
  - `TrainingPlan` (`Id = 1` single row, `Goal`, `Note`, `FirstWeekday` `1..=7`, `CreatedAt`, `UpdatedAt`).
  - `TrainingAreas` (`Id`, `Name`, unique `NameLower`, `WeeklyTargetMinutes` `0..=10080` or `NULL`, `SortOrder`).
  - `TrainingReviewQuestions` (`Id`, `PeriodKind` `'week' | 'month'`, `Text`, `SortOrder`; indexed by `TrainingReviewQuestionsByPeriod`).
  - `TrainingMaterials` (`Id`, `Title`, `Kind`, `AreaId` `ON DELETE SET NULL`, `Location`, `Note`, `Finished` `0 | 1`, `CreatedAt`, `UpdatedAt`; indexed by `TrainingMaterialsOrder` and `TrainingMaterialsByArea`).
  - `TrainingSessionNotes` (`Id`, `Date` `yyyy-mm-dd`, `Minutes` `1..=1440`, `AreaId` `ON DELETE SET NULL`, `MaterialId` `ON DELETE SET NULL`, `Text`, `CreatedAt`, `UpdatedAt`; indexed by `TrainingSessionNotesByDate`, `TrainingSessionNotesByArea`, `TrainingSessionNotesByMaterial`).
  - `TrainingReviews` (`Id`, `PeriodKind` `'week' | 'month'`, `StartDate`, `EndDate`, `Skipped` `0 | 1`, `AnswersJson`, `RatingsJson`, `FactsJson`, `CreatedAt`, `UpdatedAt`, unique `(PeriodKind, StartDate)`; indexed by `TrainingReviewsByKindDate`).
  - `NotebookMeta` also stores `training_setup_dismissed` when the user chooses "Not now".
- **Bounds and validation split:** `MAX_PLAN_GOAL_BYTES = 2 KiB`; `MAX_PLAN_NOTE_BYTES = 4 KiB`; `MAX_TRAINING_AREAS = 12`; `MAX_TRAINING_AREA_NAME_CHARS = 64`; `MAX_WEEKLY_TARGET_MINUTES = 10,080`; `MAX_REVIEW_QUESTIONS_PER_PERIOD = 8`; `MAX_REVIEW_QUESTION_CHARS = 200`; `MAX_TRAINING_MATERIALS = 500` (title `<= 200`, kind `<= 64`, location `<= 500`, note `<= 2 KiB`); `MAX_TRAINING_SESSION_NOTES = 20,000` (`1..=1,440` minutes, text `<= 2 KiB`); `MAX_TRAINING_REVIEWS = 1,000` (answer `<= 4 KiB`, `6` rating lines with label `1..=64` chars and value `0..=4,000`, stored facts JSON `<= 16 KiB`); list page limit `MAX_TRAINING_PAGE_LIMIT = 100`; calendar dates `yyyy-mm-dd` within `1970..=2199`. The renderer checks bounds and dates first (`src/utils/coach/training.ts`, `week.ts`, `trainingReview.ts`); native checks every bound again and maps failures through the closed `NotebookError` enum (without guessing field highlight from a native `invalidInput`).
- **Commands (`CLOSED_ERROR_COMMANDS` with `NotebookCommandError`):** `notebook_get_training_plan`, `notebook_dismiss_training_setup`, `notebook_save_training_plan`, `notebook_list_materials`, `notebook_create_material`, `notebook_update_material`, `notebook_set_material_finished`, `notebook_delete_material`, `notebook_list_session_notes`, `notebook_create_session_note`, `notebook_update_session_note`, `notebook_delete_session_note`, `notebook_training_minutes_summary`, `notebook_training_review_offer_facts`, `notebook_create_training_review`, `notebook_skip_training_review`, `notebook_update_training_review`, `notebook_delete_training_review`, `notebook_list_training_reviews`, `notebook_get_training_review`, `notebook_earlier_monthly_ratings`, and `notebook_game_note_facts_summary`.

**Views, setup, reviews, and export:**

- **Setup and Plan (`TrainingPlanSetupCard`, `TrainingPlanView`, `TrainingPlanDialog`):** when no plan exists and setup has not been dismissed, Training shows one question with "Suggest a starting plan" (1–40 hours/week split `3:3:2:2` in 15-minute units across four areas plus three weekly and three monthly questions in `buildStartingPlanSuggestion`, editable before saving), "I have a plan" (empty editor), and "Not now" (`training_setup_dismissed`, re-openable via "Start a plan" in the Plan view). Areas carry stable store IDs across renames and clear `AreaId` on session notes and materials when removed.
- **Materials and Session notes (`TrainingMaterialsView`, `TrainingMaterialDialog`, `TrainingThisWeekView`, `TrainingSessionNoteDialog`, `TrainingMinutesRows`):** `parseExternalMaterialLocation` renders `http`/`https` locations with a host and no userinfo through `ExternalLink` and all other locations as plain text. Calendar arithmetic (`src/utils/coach/week.ts`) operates purely on `yyyy-mm-dd` UTC calendar dates so DST transitions never shift a week or month boundary. `This week` draws neutral `CoachMeter` bars (`CoachMarks.tsx`) on one shared scale across areas and minutes without an area, with target reference ticks, and the total on its own scale.
- **Weekly and monthly reviews (`TrainingReviewsView`, `TrainingReviewDialog`, `TrainingReviewFactsView`, `TrainingReviewOfferList`):** opening `/coach` runs one tokenized `notebook_training_review_offer_facts` request and offers only the single last ended week and last ended calendar month (`computeReviewOffers`, shown at the top of `/coach` except inside the Reviews view, with "Skip"). The dialog loads plan questions (plus up to 6 earlier monthly rating histories via `CoachTrendPlot`), then loads three independent fact blocks (`Training`, `Own games` via `review_cache_query_reviewed_window` + `sumOwnGamesForReview`, and `Game notes` via `notebook_game_note_facts_summary`, both excluding partial date keys `yyyymm00`/`yyyy0000`) and saves a version-1 `FactsJson` snapshot that edits never overwrite. `build_notebook_markdown` appends the plan, materials, session notes grouped by month newest first, and written reviews after game notes (keeping reviews whose stored facts cannot be read).
- **Verification and real-app flow:** native unit tests in `src-tauri/src/coach/notebook.rs` cover v1→v2→v3 and v2→v3 migrations with fault injection, bounds, area/material deletions, reviews, game-note facts, and export; renderer tests cover `week.ts`, `training.ts`, `trainingReview.ts`, `TrainingSection.test.tsx`, `TrainingReviews.test.tsx`, and `CoachPage.test.tsx`; Playwright e2e in `e2e/coach-page.spec.ts` covers setup, suggestion editor, Plan, Materials, This week, session dialog, and weekly/monthly reviews; `pnpm verify:app --coach-notebook` (CN11+) verifies setup, 5-hour suggestion (90/90/60/60), logging two sessions, This week bars/notes, and persistence across restart.

## Checking the real providers

The unit tests run every sign-in and both wire formats against loopback doubles. A real sign-in needs the account owner in the browser once:

1. Start a `.dev` build (`pnpm dev`).
2. Settings → AI → "Continue with ChatGPT" (or "Sign in with Grok"), approve in the browser.
3. "Check" on the connection lists its models.
4. Open a game, open the Coach panel, pick the connection and a model, ask a question. The answer should name engine lines, and "The engine is checking …" should appear while it works.
5. Remove the connection. No notice means the provider confirmed the sign-out.

For Grok, step 4 is also the check that xAI's stream uses the event names the Responses backend reads (`response.output_text.delta`, `response.output_item.done`, `response.completed`). xAI does not document them.

A local Ollama or LM Studio proves the local address class the same way without an account.

For Google Gemini, create a key at `aistudio.google.com/apikey`, add the connection with the preset, and run steps 3 and 4. An answer that names engine lines proves the second round of a turn, which Gemini refuses when the provider data of a tool call did not come back.
