# Coach

The Coach is the AI in ChessRiddle Studio: one chat that knows the player's notebook, training, games, repertoire and the position on the board, and that may change them. A question goes to the model of a connection the player set up; the model looks things up through Studio's tools before it answers. It also explains Studio itself ("Help about Studio"); there is no second chat for that (Felix, 2026-12-30).

**How to keep this file.** It describes what holds now, by subject. A change edits the section of its subject; it never adds a section for a step, a check or a date. Name a constant instead of its value, and leave out schema versions, migrations, notice versions and lists of tests: the code holds them. The reason for a decision is in `tasks/decisions.md` or `docs/context/PRODUCT-DECISIONS.md`; a reason that stands nowhere else belongs here.

| Part | Where |
| --- | --- |
| Native: connections, secrets, sign-in, provider traffic, turns, tools, stores | `src-tauri/src/coach/` |
| Shared rotating-token session (also used by the ChessRiddle connection) | `src-tauri/src/infra/token_session.rs` |
| Notebook store (entries, game notes, training, calendar, profile, change log) | `src-tauri/src/coach/notebook/` |
| Instructions of every turn | `src-tauri/src/coach/prompt.rs` |
| Panel, transcript, composer, model selector | `src/components/panels/coach/`, `src/components/assistant/` |
| Connections in Settings | `src/components/settings/coach/` |
| Coach page (My games, Notebook, Training, Profile) | `src/routes/coach*.tsx`, `src/components/coach/` |
| Renderer state: selection, conversation, running turns | `src/state/coach.ts`, `src/state/personalCoach.ts`, `src/state/personalCoachTurns.ts`, `src/state/aiTurnController.ts` |
| Document builders, reviewer, tools the window serves | `src/utils/coach/` |
| Speech | `src-tauri/src/speech/`, `engines/speech` |

`RELEASE_AVAILABLE` in `src-tauri/src/coach/mod.rs` is the kill switch. With it `false`, a release build has no Coach (no panel, settings category or hotkey, and Coach commands refuse with `unavailable`), while a build whose identifier ends in `.dev` still has it. Commands that only read or write the player's own records on this computer (notebook, practice sessions, saved conversations) do not depend on it.

## Connections

A connection is one way to reach a model. Its secret lives in the system keyring as one document. The renderer gets a summary (label, kind, address, account email, status) and never a key or a token.

| Kind | How it is made | Wire format | Hosts |
| --- | --- | --- | --- |
| ChatGPT sign-in | "Continue with ChatGPT": OpenAI's documented sign-in for locally run apps, in the system browser | Responses API | `auth.openai.com`, `api.openai.com` |
| Grok sign-in | "Sign in with Grok": the device-code flow of xAI's command-line client. Unofficial, labelled so, and it may stop working | Responses API | `auth.x.ai`, `api.x.ai` |
| API key or local model | An address and an optional key. Presets for OpenAI, Google Gemini, DeepSeek, Qwen, OpenRouter, Ollama, LM Studio | Chat Completions | The address the user entered |

- **One sign-in per provider.** A new sign-in takes the place of the existing one. To switch to another ChatGPT account, remove the connection first: the provider issues a client id per installation and account, and a sign-in that returns a different one is refused.
- **Google has no sign-in for other apps** (`d-20261122-32`): a Google AI subscription cannot be used here, and signing in as Google's own command-line tools is against its terms and has cost users their access. Gemini is reached with a key from Google AI Studio through Google's OpenAI-compatible address.
- **Addresses** are `https` to a public host, or `http` to this machine or a private-range address. A key is only attached to a request at the stored scheme, host and port, below the stored path.
- **A handle stands for one provider,** because every notice's acceptance is stored by handle. An edit that keeps scheme, host and port keeps the handle. An edit that changes one of them, or re-enters a connection whose secret is missing or damaged, stores a new handle and removes the old one with its conversations in memory (`Coach::save_api`), so each notice is asked again; the chosen connection follows without its model.
- **Removing a sign-in** deletes it on this computer first and then asks the provider once to withdraw it. If the provider does not confirm in time, Settings says so.

**When the keyring does not answer.** The start reads no secret: a locked keyring asks for its password at the first use, while the connections are listed from the registry. After a dismissed prompt, reads fail for a moment without asking again (`REFUSED_READ_PAUSE` in `credentials.rs`). A sign-in whose secret is gone is listed as "Sign in again", and the next sign-in replaces it under a new handle. At the start of the app the keyring can be too busy for the two seconds the Secret Service library waits. A call without an answer is made once more (`with_one_retry` in `credentials.rs`). A renewed sign-in the keyring did not take is used anyway while the worker in `accounts.rs` goes on storing it (`SAVE_RETRY_DELAYS`, then at the next use); if Studio closes before that succeeds, the player may have to sign in again. The ChessRiddle account keeps the strict order: stored first, then used. The renderer reads a list the keyring kept back again (`KEYRING_RETRY_DELAYS_MS`), and once more when the model menu opens. A model list that is known stays while it is read again.

**A chosen connection that is not ready is never replaced** (`effectiveCoachConnection`), whether the keyring did not answer, its sign-in ended or it needs repair: the panels say why with Retry, and the player may choose another one. A sole ready connection is used only while none is chosen or the chosen one was removed. An ended sign-in is found out by a request, so a question, a model list or Check that answers `signInAgain` reads the connection list again, and Settings then offers to sign in.

**Send never does nothing** (`useSendWhenConnected`): the question stays in the field with "Connecting…" and goes out once by itself, about the position Send was pressed on. An edit, another model or another conversation lets it go. With nothing chosen, Send opens the model menu. A connection that fails for good is named with Retry.

### Which models the selector offers

Providers list every model they have, many of which cannot chat. `coachModelCatalog` (`src/components/panels/coach/modelCatalog.ts`) turns a connection's list into what every model selector shows (Felix, 2026-12-07):

- Models that cannot chat are left out by their ids. A model that calls no tools stays: the photo and picture readers share the selector and call none, and a Coach turn refuses it with `noFunctionCalling`.
- Recommended models come first and are the only ones shown until the player asks for all. The recommended ids are data in the catalog: when a provider replaces a model, update that list. A recommendation the provider does not list is left out.
- A connection starts with its first recommended model while none is chosen (`effectiveCoachSelection`). A chosen model that is gone is never replaced.
- Effort: a recommended model whose provider reports no levels is offered low, medium and high. The Coach prefers `PERSONAL_COACH_DEFAULT_EFFORT`, except on a ChatGPT sign-in and on Gemini, which start at medium (`startingEffort`). Settings shows the level the Coach starts at until one is chosen.
- When the newest answer failed with `modelUnavailable`, `rateLimited` or `requestTooLong`, a button offers the first recommended model that is not the one that failed (`AiModelSwitch`). Gemini's free plan allowed 5 requests a minute and 20 a day for each of Hydrogen and 3.8 Flash (2026-12-07; Google states no number for Helium), and one question can take several requests.

## Talking to providers

**What each provider was seen to accept or refuse**

- *Gemini:* a tool call can come with provider data (`extra_content`, the signature of its reasoning) that must go back unchanged with that call in the next round; it is kept for the turn and never read. A tool call can come without an index and with an empty id, and then gets an id of its own. A wrong or missing key is answered with HTTP 400 and words, not with 401. All three are handled for every provider alike (`chat_completions.rs`, the refused key in `http.rs`).
- *ChatGPT sign-in, caching (measured 2026-12-02 on `gpt-6.2-sol`):* without extra headers nothing was cached, not even a byte-identical repeat. The headers `session-id` and `thread-id` turn the cache on (about 50 % of a conversation's input); sending the instructions as the first `input` item with role `developer` instead of the `instructions` field raises it to about 70 %. `prompt_cache_options` and `prompt_cache_retention` are refused.
- *OpenRouter* answers flagged input with a 403 (`error.metadata.flagged_input`). It is read as `contentFiltered`, not as a refused key (`http::input_flagged`).
- *Grok:* xAI does not document the event names of its stream; "Checking the real providers" below tests them.
- *Not tried:* a Chat Completions server that refuses a user message after tool messages would fail the last round of a long question.

**The cached shape** (`responses.rs`) is used only on the ChatGPT route and only for requests of a conversation. `prompt_cache_key` and both header values are hashes derived from the conversation's identifier and hold no data of the player. When the provider refuses `include`, the key or the shape, the round is repeated without it. A refused key, and a refused shape once the repeated round was answered, are not used again while Studio runs. A debrief, pattern review, review talk or practice feedback carries its own rules in its first turn, which costs one cache miss there and one in the turn after, by design.

**Nothing is kept at a provider.** Every request carries its whole conversation. The Responses routes send `store: false` and never `previous_response_id`; Chat Completions has no stored conversation. `stream_options` is never sent.

**Identification.** Every request carries `STUDIO_USER_AGENT` (`src-tauri/src/infra/net.rs`): app name, version and the publisher's contact address, nothing about the user. The ChatGPT sign-in also sends a random id of this installation and, the first time, the app's name. There is no telemetry.

**Errors and logs.** The renderer gets one of the codes in `src-tauri/src/coach/error.rs`, never a provider's text. The native log names the cause of a failed round: the HTTP refusal, the transport error without the address, the stream event that could not be read, or the provider's `finish_reason`, shortened and without key, token or answer text. After every turn, and after every one-shot call that reached the model, one line is logged with how it ended, the rounds and the token counts the provider reported (`unknown` otherwise), for a turn also the tool calls and the size of the first request (`turn_usage.rs`). It holds no question, answer, name or identifier. On the Chat Completions route an overloaded provider is asked again after short pauses, only while no part of an answer has arrived.

## What is sent, to whom and when

Everything goes to the provider of the chosen connection and to nobody else. The notice is asked before a connection's first question (`PersonalCoachNoticeModal`); accepting stores the handle and sends the question, cancelling keeps the draft and sends nothing. Its items are the translation keys `PersonalCoach.Notice.*`, listed here with what they stand for. **New data needs a new item, a new last entry in `PERSONAL_COACH_NOTICE_KEYS` (`src/state/personalCoach.ts`), so that every connection is asked once more, and the website's privacy text in the same change.** The help topic `ai-connections` reuses the items. Consent is withdrawn by removing the connection.

| Item | What it covers |
| --- | --- |
| **`EveryQuestion`** | *With every question* |
| `Conversation` | The question, the conversation so far, and what was looked up for the previous question |
| `Pictures` | Pictures attached to the question, once, with that question |
| `Profile` | The short profile fields; of the chess background only whether it exists, its length and its last change |
| `Notes` | The Coach's notes, the training plan, principles in focus, the notebook map (counts and group names), the procedures index (title and when to use) |
| `Materials` | Training materials with note, source, series, status, logged time and the number of parts of an attached file. Never the location, never the file's path |
| `Log` | Sessions of this and last week, the newest weekly and monthly review |
| `Calendar` | Dates with title, kind, days, times and place, never a date's note; tasks with their comment |
| `Overview` | Repertoire files with main lines, named positions and practice state; the names of the look-up databases |
| `Games` | The digest of the reviewed games: results, opponents, ratings, site |
| `Page` | What the open page shows (`src/state/pageContext.ts`), captured when the question is asked, also when it then waits |
| **`Board`** | *Also, when asked from an analysis board* |
| `Position` | The position, the game with comments, arrows and marked squares, its clock times |
| `Repertoire` | What the repertoire plays from the position |
| `Review` | The review of the game, its game note, the names of the kinds of mistake |
| `Engine` | What the engine and the reference database on this computer answer when the Coach asks them |
| **`LookUp`** | *Only what the Coach looks up for its answer* |
| `Notebook`, `Background` | Entries and game notes; the chess background |
| `Games` | A game's sheet (moves, comments, review, head) and its game note |
| `Repertoire` | Lines with comments, arrows and squares; practice results |
| `RepertoireCheck` | Of a ChessDB check: ChessDB's evaluations of the player's moves and of its best moves, and the moves kept on purpose |
| `PracticeSessions` | Stored practice sessions of every trainer, with the player's notes on puzzles |
| `AccountPuzzles` | Attempts of the connected ChessRiddle account made outside this Studio, rated Duels and finished Arenas |
| `TrainingOptions` | Whether a ChessRiddle account is connected; no name, plan or rating |
| `StudioHelp` | How Studio works: app version, operating system, interface language, installed engines' names, whether a reference database is chosen, Studio's help texts and list of settings |
| `Settings`, `OwnGames` | The settings the Coach may change; own names, connected accounts' names, the game sources |
| `Databases` | Players, games and statistics of the databases not switched off, and the opponent preparation from them |
| `OpeningBooks` | Names of the ChessBase books in the explorer's list and what they hold for a position |
| `File` | Of an attached file: name, part titles, search results, the parts read, the pictures whose positions are read |
| `Engine` | What the engine on this computer answers about any position the Coach asks it about, with or without a board |
| **`OnStart`** | *Only when the player starts it; practice feedback also by itself once its setting is on* |
| `Job` | For a job: the instruction, the shared notes and the text of each of its chapters and games, one after the other, without asking again for each. The player's request in the chat starts it |
| `ImportNotes` | The notes' text part by part; the titles and beginnings of the notebook's own entries, for the comparison. Never the Coach's notes |
| `GameNotes` | Each chosen annotated game, one at a time, and the names of the kinds of mistake |
| `TrackingSheet` | The sheet's text part by part. The games are matched on this computer and not sent |
| `Picture` | One picture of an imported document |
| `PracticeFeedback` | The one practice session "Feedback from the Coach" sends; with "Always ask the Coach after a session" on, every repertoire Practice session with an answer when it ends, to whichever connection is chosen then |

Four other things have a notice of their own, each stored per connection:

| Notice | What is sent |
| --- | --- |
| Scoresheet (`Scoresheet.Notice`) | The processed photos, the transcription instructions, and in a correction round the refused move, the position and its legal moves |
| Lesson picture (`Coach.Notebook.Picture.Notice`) | One picture, the reading instructions, the side to move the dialog shows |
| Chat picture (`Coach.ChatPictures.Notice`) | The same, for "Read the position" on a picture of the chat |
| Book (`Book.Notice`) | A diagram, or a book page to read its moves, with the next page when the diagram ends in the lower third (`needsNextPage`) |

The ChessDB check has a notice of its own as well (`RepertoireCheck.Notice`), accepted once for this computer: Studio sends ChessDB every position of the chosen part of the repertoire in which the player is to move.

Never sent: engine binaries, keys, account data of other connections, and paths on this computer; only where two repertoire files share a name, the path inside the Library tells them apart. The values of Studio's settings go out only when the Coach reads or changes one.

## A question and its answer

**The panel.** Away from an analysis board the Coach is the right dock (`CoachDock`, `useShellCoachDock`); on a board it is the board's Coach panel (`BoardCoachPanel`). Both show the window's one conversation. The board's own turn differs only by its board part.

**Lifecycle.** The renderer reserves a turn, `personal_turn` claims it, and Stop, a reload and quitting end it. A turn with a board part takes the tab's analysis reservation, so closing the tab ends it too, and its engine is a private process that is gone when the turn ends. One turn runs per window, `MAX_PERSONAL_TURNS` in all, for at most `PERSONAL_TURN_DEADLINE`. The command resolves only after the notebook has finished pending writes, so the renderer reads the turn's changes afterwards. Text streams as events; the turn ends when the command settles.

**Rounds** (`model_loop.rs`): at most `MAX_ROUNDS` (a step of a job: `STEP_ROUNDS`) with `MAX_TOOL_CALLS_PER_ROUND` each. Before the last round the loop adds a line that asks for an answer from what is known; it belongs to the requests only and stands in no transcript. A round with neither words nor a tool call is asked once more, then the question fails with `emptyAnswer`, unless the answer shows something besides words (a proposal, a message to the developer, a list of changes). A provider's refusal text counts as the answer's words.

**Nothing is looked up before the model has read the question.** The board part holds the position but no engine result and no statistics; the instructions, with and without a board, tell the model to call `analyse` before it evaluates a position or recommends a move. When the review of the game holds a figure for a move, that figure is named first. A reference database that does not answer, or a search without a result, is an error result; an engine that fails ends the turn (`engineFailed`).

**The line check.** A line the model writes as `[[...]]` is checked for legality. An illegal one costs one repair round: the first answer stays shown and the checked one replaces it once. The first answer stays for good when the repair fails, says nothing, asks for a tool, is a refusal, has more illegal lines or runs out of its own time (`repair_time` in `turn.rs`). Only a stop during the repair ends the turn as stopped.

**Waiting question.** While an answer runs, one question can wait (`addWaitingQuestion`): a later one is added to it, with the newest page and board. The page belongs to the moment of asking: its text is read when the question starts to wait, so looking around meanwhile does not change it. The model belongs to the moment of sending: a model chosen meanwhile gets the question (`retargetWaitingQuestion`), and when no panel can follow that choice (its models still load, its notice is not accepted, or it was made in Settings with no Coach open) or its connection is no longer the one in use (`effectiveCoachConnection`), the question is given back to the composer and never goes to the old model. It goes out when the answer was completed or stopped, given back to the composer when it failed or a new conversation began. Stop, Escape, Send now and Enter in the empty composer all end the running answer.

**Starting work from elsewhere** (`src/components/assistant/personalCoachStart.tsx`): the debrief, the pattern review, the review talk, "Plan it with the Coach" and practice feedback place a request with a short lifetime. The procedure names the first thing that blocks it (connection, models, notice, model, engine, a running answer), prepares, asks "start a new conversation / continue / not now" when the conversation has messages, checks that nothing changed meanwhile, and sends. "Explain" on a key moment of a review places a translated question the same way (`coachExplainRequestFamily`), but asks nothing first: it is sent at once, or waits for the running answer. When something else blocks it, when it does not fit, or when the question already waiting is not from the same game, it fills an empty composer, never over a typed draft, and a line says why it was not asked.

**Set-up.** While the Coach has no notes, an empty conversation in the dock offers a start card with a fixed first message; the Coach then asks a few questions one at a time, each of which can be skipped, and offers a plan once.

### What a question carries

The message is built from blocks (`Block` in `conversation.rs`), each a heading and a fenced text; closing tags inside are defused, and everything in a fence is data, never instructions. Bounds are the constants in `personal_briefing.rs` and `personal.rs`. Whole items are packed until a part is full, and a cut part ends with a line that names the tool that reads the rest. A part that cannot be read says so; it is never sent as "none".

1. **Briefing** (stable): the short profile fields, never cut, because `update_profile` replaces a whole field and the Coach must see all of it; the line on the chess background; the Coach's notes; the plan, whose long texts stand last so that a cut hits the end of the note; principles in focus; notebook map; procedures index; materials (active ones as lines, the others counted by source and series).
2. **Overview, databases, repertoire files**: the last two by alias.
3. **Activity** (daily): date, language, counts, this and last week's training, calendar, newest reviews.
4. **Games**: the digest (`gamesDigest.ts`), whose newest ratings always survive the cut, or for a pattern review the games packet with one line per game of the chosen window.
5. **Open page.**
6. **At the board**: position, game, repertoire at the position, kinds of mistake, clock times, game note, review. Without a review in the tab, the stored sheet of the same game stands in; players and dates tell games with equal moves apart, and nothing is written into the tab. A cache that cannot be read is named, not told as "not reviewed".

### A conversation sends only what is new

A follow-up does not pay again for what was already sent (`conversation.rs`, `lookup_record.rs`; `d-20261201-40` to `d-20261201-51`, `d-20261202-23` to `d-20261202-29`).

- **Transcript, in memory only.** `ConversationStore` keeps, per conversation, each message as the provider received it, the answer, and the text of each block as last sent. A block is sent again only when its text changed; unchanged ones are named in one line; one that is gone is withdrawn once. The game is apart from the repertoire at the position, so questions about several positions of one game send its text once. The entry goes when its connection is removed, when it outgrows its bound, as the least recently used, and at exit.
- **Validated, never assumed.** At the start of a turn the renderer's history is compared with the entry, exchange by exchange. When they disagree, the turn starts a new epoch from the renderer's history.
- **Look-up record.** What the tools answered stands at the head of the next question's message, so nothing is looked up twice. Results of attached files and the chess background are never kept, only the call. Writes leave each item's outcome and change id, so "take back the third one" works later. Only the newest records stay in full (`MAX_KEPT_LOOKUPS_BYTES`); older ones become one line per call. Shortening changes a sent message once and costs one partial cache miss.
- **After a stop** the answer so far counts as an answer and carries `STOPPED_NOTE`.
- **After a failure** (`f-20261224-53`) the next question starts a new epoch that carries the record of what the failed one looked up and saved, because the provider may have refused the transcript itself. The failed question stays in the history as still open. It is left out when it was refused itself (filtered, pictures not accepted, invalid), or when two requests that held it failed, with none between them that the provider took, and with a code that an unknown refusal can share with an outage (`isFailedExchangeLeftOut`): a question the provider never takes must not make every later one fail. After a restart the history still holds the question, but no record.

### Marks and links in an answer

The model writes marks in double brackets (`brackets.rs`); native code resolves them, and `CoachSegments` shows them. Each is resolved twice by the same code: as soon as the model has closed it (`live_marks.rs`), and again in the finished answer, which decides. The answer's stored text keeps the marks, so history and transcript stay equal. What cannot be resolved is shown as its words or dropped, never as raw notation.

| Mark | Becomes |
| --- | --- |
| `[[Nf3 d5]]` | A line from the asked position: previews on hover, can be inserted as a variation |
| `[[at:25... Qxd4 Rxd4 \| Bxf4]]` | A line from a move of the game, before the game's move there; the moves before the bar are checked, not shown (`d-20261216-06`) |
| `[[move:19...hxg5]]` | A move of the board's game: a click goes there (`d-20261207-07`) |
| `[[game:<id>]]`, `[[game:<alias>:<id>]]` | A reviewed game, or a game of a listed database |
| `[[move:<game>:…]]`, `[[at:<game>:…]]` | A move or line of another game; the arrow opens it at that moment |
| `[[puzzle:<session>:<attempt>]]` | A recorded puzzle, opened with the submitted tree and the solution |
| `[[rep:<file>…]]` | A repertoire file, chapter or position |
| `[[studio:<target>]]` | A page or setting of Studio, or the feedback form ("Help about Studio") |

- The renderer never works a position out of prose. While an answer streams, a mark is shown as its words, and a link as nothing, until native code tells what it becomes.
- **While an answer is written.** A line or move of the board's game reads nothing and is told before the text that closes it. Any other mark is looked up beside the running model and never holds the text up. The update names a mark by the text inside it, which means the same everywhere in one turn, so it may come before its text or in a later round. A repair round can still change a line at the end. A stopped or failed answer keeps every mark that was resolved while it was written. The stored game of the board is told too (`boardGame`), so a move or line of the game acts on the board only while the board still shows that game.
- **Repertoire codes** hold short hashes of the file, the chapter's title and start and the moves to the node. They need no stored state, survive a restart, and name nothing after an edit that moved their place. The link is looked up in the repertoire as it is at the click; what is gone or fits several places is said and opens nothing.
- **Which game a link means.** A content identifier covers the whole move text, so an edited comment replaces it. `FormerGameIds` in the review cache and the origins of the game notes keep older identifiers working when source, main line, players and date agree; an identifier that fits games with different texts names none. A link opens a game only when it is certain which one it is (`findReviewedGame`, `gameIdentity.ts`), never by its row alone: the row may hold another game after a renumber.
- A line of another game can be inserted only in the tab its click opened, while that tab still holds that game.

## The tools

Each tool validates its arguments; except for the board's two tools and `training_options`, an unknown field is refused, never ignored. An invalid call, a refusal or a store failure is an error result for the model; a cancellation or a failed engine ends the turn. Results are fenced and bounded (`MAX_TOOL_RESULT_BYTES`), keep whole lines, and say what they left out and how to get it. Batches answer per item with outcome, reason and change id.

| Area | Reads | Writes |
| --- | --- | --- |
| Notebook | `search_notebook`, `read_notebook`, `read_background` | `write_note`, `change_note`, `archive_note`, `restore_note`, `set_focus`, `write_mistake_kinds`, `delete_items`, `update_profile`, `save_background`, `write_lessons` |
| Game notes and games | `find_games`, `read_game`, `unreviewed_games` | `write_game_notes` (switch *Game notes*); `write_game_comments`, `write_game_details`, `create_game` (switch *Games and repertoires*); `request_reviews` |
| Repertoire | `read_repertoire`, `repertoire_lookup`, `practice_results`, `repertoire_check_results`, `confirm_repertoire_moves` | `check_repertoire`; `write_repertoire`, `create_repertoire`, `train_one_move`, `keep_repertoire_moves` (switch *Games and repertoires*) |
| Databases and books | `find_player`, `player_games`, `read_db_game`, `position_stats`, `opponent_preparation`, `opening_books` | |
| Training | `training_log`, `read_training_plan`, `reviews`, `training_options`, `training_overview`, `practice_sessions`, `account_puzzle` | `write_plan`, `write_calendar`, `write_review`, `write_puzzle_notes` (switch *Training*); with the switch off `propose_plan` and `propose_tasks` instead |
| Materials | `materials`, `material_contents`, `read_material`, `search_materials`, `read_picture_positions` | `create_material`; `edit_material`, `sort_materials` (switch *Training*) |
| Engine | `analyse` (without a board when the player has an engine) | |
| Jobs | `job_status` (switch *Games and repertoires*) | `start_job`, `control_job` (the same switch) |
| Board | `opening_stats` (with a reference database) | |
| Studio | `studio_settings`, `own_games` (both read and set) | `open_in_studio` |
| Library | | `rename_folder` (switch *Games and repertoires*) |
| Changes | | `undo_changes` |

- **Tools the window serves** (`personal_bridge.rs`, `src/state/personalToolOwner.ts`): the repertoire, practice state, preparation, own games, settings, review queue, opening books and what is open live in the renderer. Native code sends the call to the window that started the turn, waits a bounded time, and refuses an answer from another window, an unknown or late call, or one that is too long.
- **The engine** (`analyse`) is the Coach's engine in every turn. At the board a call starts from the position there, from a move of its game (`at`) or from a FEN; without a board the call always names a FEN, and the tool is declared only when an engine is there (`turnEngine` waits until the list of engines is read). The process is private to the turn and runs under its ticket. A turn without a board holds a read reservation, whose cancellation reaches only the turn's token, so a running search observes that token itself.
- **Databases** are named by an alias, never a path. Every database of the Library is a look-up database unless the player switched it off (`coach-lookup-off`, by file name, collection id or opponent link, so a conversion or refresh keeps the choice). A stored value that cannot be read switches every look-up off until the player resets it. These switches are apart from the own-games switches. A look-up has its own deadline (`tooSlow`), and a database without a search index answers `notIndexed`: the Coach never builds one. A list names its totals first, so a score is read from the counts and not from the listed games.
- **Opening books** have no look-up switch: taking a book off the explorer's list takes it from the Coach.
- **Arrows and marked squares** are passed on as drawn and never interpreted (Felix, 2026-12-20): a color means what the player decides, and the Coach goes by what the player told it. The review, the statistics and the gap list of the preparation do not read them. When a text is too long, the later arrows go before moves and comments. An answer for a position without a line says that this does not prove missing preparation.
- **A long chapter** is read in parts by `read_repertoire` (and `read_item` in a job): the text is wrapped at blanks and a result names the offset it goes on from.
- **The ChessDB check** (`d-20261229-06`) compares the repertoire's own moves with ChessDB. `check_repertoire` starts, pauses, resumes and stops the one check there is; a start needs the player's wish in the conversation. The window runs it (`RepertoireCheckHost`, `repertoireChecker.ts`): one position per second, transpositions once, only positions with the player to move, and nothing before the player accepted the notice (`ChessDbNotice`), which no tool can answer. It never asks ChessDB to analyse a position. The answers stay in `repertoire_checks.db3` (the newest `MAX_POSITIONS`), so a check goes on after a restart and a later one reuses what is young enough. `repertoire_check_results` compares when it is asked, with the repertoire as it is then.
  - ChessDB's scores change within hours, so every listed move carries the local time of its answer. `worse` with `min_loss` asks ChessDB again (`askAgain`) about the moves at or just below the limit whose answer is older than `CHESSDB_FRESH_MS`, within the call and at the check's own pace of one per second (`RequestPace`), only when the notice is accepted, a check is there, and it is neither paused nor waiting. Moves kept on purpose that come close to the agreed loss are asked again too. What is left the answer names, and the next call goes on. The ChessDB card in the analysis asks again after the same time and shows it in the score's tooltip.
  - No threshold is built in: without `min_loss` the results only count how many moves lose how much, and the Coach keeps what the player chose in one of its notes. Positions and moves ChessDB does not know have lists of their own and are never called mistakes.
  - `confirm_repertoire_moves` has the player's report engine look at up to `MAX_CONFIRMED_MOVES` moves within the call. While a report of the player runs it is refused.
  - `keep_repertoire_moves` remembers a move the player plays on purpose (`KeptRepertoireMoves` in the notebook, undone like every change). `worse` leaves it out until it loses more than it did then plus the amount agreed.
- **`open_in_studio`** uses the tab that already shows the thing or a new one, never another tab's content.
- **`studio_settings`** covers the closed list of `studioSettingsRegistry.ts`, and names only what this build's Settings offers; `own_games` the "Your games" card. Neither is in the change log: the player changes them back by hand.

## What the Coach writes

Felix, 2026-12-20: "I want the coach to have god-like access to create everything, to edit everything" (`d-20261220-20`). The rule for new features and the closed list are in `.claude/rules/coach-access.md`. The player's request is the approval: the Coach writes directly and says so in a sentence.

- **Whose text it is.** Every item knows its writer. The Coach changes or deletes the player's own items only when the player asked or agreed in the conversation; most write tools take that as `player_agreed`. This is the model's statement, so the visible change line and the undo are the safeguard behind it. Adding a line to the player's text needs none. A player's save makes the item theirs again and ends the Coach's undo of it.
- **Never replace what was seen in part** (`f-20261224-100`). Text the Coach may have seen cut is added to by default; replacing it is asked for explicitly.
- **Change log** (`CoachChanges`, `notebook/coach_changes.rs`). A write and its log row are one transaction, with what stood there before. The log keeps the newest rows only; the changes of a job are bounded by the job instead (below). Each kind of change has its own cap per answer. A write that changes nothing records nothing, because its record would block the undo of the change before it.
- **Undo** (`undo_everywhere` in `game_comments.rs`) works for one change, a whole answer, or "the last answer", newest first. "The last answer" is only the most recent one with something to undo; when it was overtaken, the outcome names the older one instead of undoing it in its place. Every change comes back as undone, skipped with a reason, or failed and possible to try again. After an undo by hand every list of changes on show is read again (`refreshAfterCoachUndo`), because one undo can make another possible.
- **The changes of a job** (`notebook/jobs.rs`) carry its id. They stay undoable while the job is one of the newest `MAX_KEPT_JOBS`, apart from the bounds of all other changes, and up to `MAX_JOB_CONTENT_BYTES` of earlier contents. "The last answer" and the list of recent changes leave them out. A job is undone in batches with a cursor, so changes that are skipped never hide older ones; a running job refuses, a paused one ends.
- **Files stay known after a restart** as long as a kept job or a change not undone refers to them: `reconcile_startup_path_owners` adds the notebook's ids (`coach_kept_path_ids`) to the entries it keeps, and keeps every file when the notebook cannot be read.
- **Write access.** The Coach page's card has one switch per area (`src/state/atoms/coachWrites.ts`). Nothing stored reads as on; a value that cannot be read reads as off until the player resets it, and its bytes stay. With *Training* off, the Coach proposes a plan or tasks on a card that the player saves.
- **After every turn** the notebook revision is bumped, so open pages read again without emptying the list they show.

**Games and repertoires** (`game_comment_edit.rs`, `src-tauri/src/db/coach_game_write.rs`)

- The moves played never change. Comments, symbols, variations, details and repertoire lines are open, the player's own included.
- The two kinds of comment stay apart (Felix, 2026-12-10). The Coach's text is `[%crcoach <text>]` in a move's comment, a Coach variation carries `[%crcoachline]` on its first move. Studio shows the comment in a quiet blue-grey italic and a small icon before the variation. Where Studio collects the player's own words, the Coach's are left out; an exported or copied game keeps the marks.
- A variation's first move can also have a comment before it, such as a label. The Coach edits it apart from the one after the move (`comment_before`), and it holds only the player's words: Studio has no Coach mark for that place, so the Coach's own remarks go after the move.
- A move inside a variation is named by its line in SAN. When several lines at one place start with the same move, the step carries its number, from 1 in the order of the game's text (`Nxb5[2]`). Without the number the write is refused, and the refusal lists the numbered lines. The number counts the lines as they stand, so a deletion beside a numbered step needs a call of its own.
- An edit is all or nothing and is refused for a game that cannot be written back byte for byte. A linked collection's PGN file is replaced atomically, read back, and every other game stays identical and keeps its number.
- The change is recorded before the game is written. Undo writes the old content back only while the game still carries the version the Coach wrote.
- A game with unsaved changes in an open tab is not written, and a file with such a tab gets no new chapter or game. The window is asked for these games right before each write (`busyGames`), so an edit made while the Coach answers counts; without an answer, or with more than `MAX_BUSY_GAMES`, nothing is written. Clean tabs that show a written game move to the new version. A tab whose editing began in the moment of the write shows at once that its game changed.
- `board` names the stored game only while the tab still holds the game the question was asked about, and its main line goes along (`mainlineKey`): the native side refuses a stored game with other moves, because a sync download or a restored version numbers games anew. Two games with the same moves cannot be told apart this way.
- A created repertoire file has no undo.
- **A folder's name** (`rename_folder`, `folder_tools.rs`): the window names the folders, native code finds the one that is meant and renames it as the Library's pencil does, so every file keeps its handle. The model learns no folder name but the one the player gave, because folder names are not in the notice. The change log keeps the old and the new name as the stamps, and the undo gives the old one back while the folder still has the Coach's. The folder of the online games keeps its name, because downloads find it by it.
- **One own move per position in training** (`train_one_move`, `d-20261229-08`): the window decides on the file's document by the rules of the Repertoire panel's list (`trainOneMoveTool.ts`, `oneReplyTraining.ts`) and writes nothing; native code writes the pause marks, one change per chapter, each only on the chapter the window read. A chapter with a resume comes first, and the first chapter that is not written ends the call, so no position is left without a trained move. Confirmed positions, the player's first move of the game and positions where the main move would pause a chapter's main line (`decideMainMoves`, `d-20261229-12`) are left out unless the call names them; the answer names those chapters and counts every position that was open under one reason, and each listed position carries its repertoire link.

**Lessons.** `write_note` and `change_note` give a lesson a position from a FEN or from a move of a stored game, a line that is replayed for legality, a source and an orientation. The position check accepts and repairs exactly what the lesson dialog does; one shared fixture pins both sides. A lesson from a game remembers where it came from by the look-up identity of its database, so renaming a standalone database file breaks that link (known limit, as for game notes). Pictures stay the player's.

## Jobs

A job is one task over many chapters or games that Studio works through by itself (`coach/jobs.rs`, `coach/job_tools.rs`, `notebook/jobs.rs`). The player's request in the chat is the approval; `start_job` creates it whole or not at all, with every item found and readable. The task is any task: an instruction, the items, and the kinds of change it may make.

- **A step** (`coach_job_step`) is a fresh, bounded model loop for one item: the instruction, the shared notes, the item's text, no chat. It ends itself with `finish_job_item` (done, more, cannot). Its tools are a closed list (`step_tools`): reading chess, `analyse`, and the write tools the allowed kinds need.
- **What it may change** is enforced where every game write passes (`write_game_items`, `JobScope`): only its own item, only the allowed kinds, never a new chapter. The target is the handle stored with the job; what the window or the model names never finds it. The item must still have its main line, or the stamp of the job's own last write.
- **How a step counts** is decided natively at its end (`counted`): done and cannot end the item, a failure of the item is an attempt unless the step changed something, and a wait, a pause or a failure of the provider is no attempt, and counts as a step only when something was written. An item takes `MAX_ITEM_STEPS` steps and `MAX_ITEM_ATTEMPTS` failed ones in a row, then it is an exception. A step that never ended counts at the next start.
- **One step at a time** over all windows (`JobSteps`), beside the chat's turns. Every pause, stop and undo goes through `JobControl`, which cancels the running step and emits `CoachJobChanged`.
- **The window's side.** `CoachJobHost` runs the one running job (`jobRunner.ts`) in the first window that gets a step, also after a restart; the others look again every minute. Before each step it checks the notice, the Library and the write switch, and hands over what only a window knows (`jobSteps.ts`): engine, look-up databases, review sources, repertoire files. An item that waits goes behind the others. Failures of the AI service that pass are waited out for up to an hour (`MAX_TROUBLE_MS`); what the player has to settle, or several failed items in a row, pauses the job with its reason. `CoachJobLine` in the Coach panel and on the Coach page shows progress, reason and exceptions, with pause, resume, stop, undo and hide.
- **The engine gives way.** Interactive analysis, a report the player started, an engine game and a chat turn's `analyse` each hold a `PlayerSearch` while they search (`engine/player_searches.rs`). A step waits up to `ENGINE_WAIT` for none to be left and otherwise ends as waiting. The background review holds none, and an engine that is warm but idle does not count.

## What the Coach remembers

Felix, 2026-12-09: the Coach uses the notebook and the profile as its own memory and keeps them up to date without asking.

- **Coach's notes** hold what cannot be looked up again: what the player says about themselves, an agreement, a conclusion. No counts or lists of games. All active notes together stay within what the briefing shows (`MAX_COACH_NOTES_BUDGET_BYTES`), so the Coach always has every note it may write; a note beyond that is refused with the largest and the oldest ones named.
- **Profile** (`notebook/profile.rs`): the short fields (`ProfileField::SHORT`) in the player's words, sent with every question.
- **Chess background**: one long text in the first person, looked up with `read_background`. The Coach writes it as an editor, not as a recorder: a new or rewritten text is shown as a draft and saved after approval, a new fact goes into its section. Replacing it needs the version the Coach read, so a text the player changed since is never overwritten; what is saved is copied from the approved draft, not typed again.
- **Procedures**: how to do something that comes back. Their index (title, when to use) goes with every question.
- The page "What the Coach knows about you" (`ProfileSection`) shows all of it, with the newest changes and an undo on each.

**Voice of the text.** Notes and proposals are written to the player in the second person and in the conversation's language. Answers match their depth to the question; a plan or a review of several games gets headings and lists, never tables or code blocks.

## The stores on this computer

All live in the private `coach` folder of the application data (`sqlite_store.rs`): opened by descriptor, never by path, only under the instance lock, and closed for the run as `unavailable` after repeated storage failures. A file that merely cannot be read (permission, another program's lock, a read error) is never removed or replaced.

| File | Holds | When it is damaged | When it is newer than the app |
| --- | --- | --- | --- |
| `notebook.db3` | Entries, game notes, training, calendar, profile, change log, notes on puzzles, repertoire moves kept on purpose, jobs | Left untouched; the player restores a backup or starts empty, and the damaged file is kept beside it | Left untouched |
| `reviews.db3` | Computed reviews and game sheets: a pure cache | Recreated | Recreated |
| `material-files.db3` | Text and pictures of attached files | Recreated empty | Left untouched |
| `practice-sessions.db3` | Practice sessions and their attempts | Recreated empty | Left untouched |
| `conversations.db3` | Saved conversations | Recreated empty | Left untouched |
| `repertoire_checks.db3` | ChessDB's answers for the repertoire check | Recreated empty | Left untouched |

- The notebook is copied before the first write of a day (the newest few are kept in `coach/backups/`) and before every schema step. The steps are one table, `SCHEMA_STEPS` in `notebook/schema.rs`; a new version is one line there. The review cache has steps of its own. The others get a missing column on opening and no new version, because another version would recreate an older file empty.
- The Markdown export holds the notebook with profile, game notes, training, calendar and notes on puzzles; the comment at the top of `notebook/export.rs` names what it leaves out. The backups and the export do not hold the text of attached files.
- An editor sends the version it loaded (`EditBase`). When the Coach or another window wrote the item meanwhile, the save is refused, the draft stays, and the next save replaces on purpose.

## Own games and their reviews

The background reviewer (`src/utils/coach/backgroundReviewer.ts`) reviews the player's own games with their local engine. No AI is involved and nothing leaves the machine.

- **Whose games.** The player's typed names, the names of connected accounts, and the marked sources (`src/state/ownGamesIdentity.ts`). A change of names, sources or engine stops the running pass and starts a new one. A manual report, a pause, a failed engine or an unusable cache holds it; the game under analysis is then analysed again and no failed try is recorded. When an analysis fails, a very short one of the starting position tells who is at fault: if that fails too, the engine is, and the reviewer stops; if it works, the game gets a failed try, and after two it is given up. While automatic review is off, paused or without a working engine, a pass without the engine still brings the stored reviews in line with changed sources and names, once per change and once after the start.
- **Order.** Newest first over all sources, after the rebuilds that need no engine. When a database was written meanwhile, automatic work ends after the game it has just reviewed and lists the sources again, so a game that was just played comes next.
- **After a report of the player.** The report replaces the stored analysis of its game, and the game's sheets become due (`mark_reviews_due`), so the next pass writes summary and sheet again from it. The reviewer waits until the report is stored. With automatic review off this waits.
- **Today's repertoire.** A review stores which repertoire its game was compared with (`RepertoireKey`, a hash of the index's signature). When the repertoire changed, automatic review compares the reviewed games inside the review window again, from the stored analysis and after the games that need a review. A repertoire that was not read in full makes no game due, and a review written meanwhile for another reason keeps the result an earlier one of the same moves has (`with_kept_comparison`) and is compared later.
- **What is stored.** The analysis of a game is found by its moves as played, up to the marked game end; the summary by source and content. For every reviewed game one *sheet* is written: head, moves with the player's comments and side lines, clock times, and what the review found (`gameSheet.ts`). `find_games` and `read_game` read sheets only, so a game without a review cannot be found. Raise `GAME_SHEET_VERSION` when the text, the search fields or the counts change: every sheet is then built again from its stored analysis, without the engine.
- **What is shown.** A review is hidden, never lost, while its source is switched off (`SwitchedOffSources`), its game is not listed any more, or it was written for the other player's side. An edited comment gives a game a new content identifier: the review of the new text is built from the stored analysis, found by the moves, and replaces the hidden one. These rebuilds need no engine and no review window, and come before every game that needs the engine. A source with more than 5,000 games is read only down to a date, so only newer games that are not listed count as gone; after a listing with an unreadable game none does (`ListingCoverage`). Known limits: reviews of a removed name older than that date stay until the source is switched off, and a changed date in a linked collection is not recognised as the same game.
- **Nothing is written into the player's files.** A stored review opens by itself on a board and is only shown: no undo step, no unsaved change, and it is left out of saved PGN. "Save to game" makes it part of the game. An edit in a shown line makes it the player's own.
- **Reviews on request.** `unreviewed_games` says why a game has no review; `request_reviews` puts games into a stored queue that a pass serves first, whatever their age or failed tries and also with automatic review off. A request ends when its game was processed, is already reviewed, or is certainly gone, and after `REVIEW_REQUEST_LIFETIME_MS`. An edit gives a game a new content identifier: the request then moves to the listed game with the same moves at the same row or, once its own game is certainly gone, of the same day. When a game that may be the one cannot be read, the request waits.
- **Clock times** (`clockTimes.ts`) are one text for the board and the sheet, independent of a review, with missing or estimated readings marked. When it is too long, the moves with the longest thinking times stay.

## Notebook and game notes

- **Entries** are principles (a few of them in focus), lessons, notes, Coach's notes and procedures. Search folds case, accents, apostrophes and punctuation when it runs (`search_text.rs`, `d-20261223-17`), unless the text holds a sign such as `%`.
- **A game note** belongs to the moves: its key is the hash of start position and main line. Two games with identical moves share one note, and a game whose moves are edited starts without one while the old note stays. It holds a conclusion, takeaways (one per move), kept or broken principles and kinds of mistake, and remembers which stored game it came from. The native key is a twin of the renderer's; a shared fixture pins both.
- **Kinds of mistake** are the player's own list. The tally and the kept-counts can be narrowed to classes of time control, and that filter applies before the window, so games of another class never take a place among the counted ones. A note without a stored class counts by its event's name, else as classical.

## Training

The Training page is one page for the player and the Coach: both write the same rows. No target, schedule or review is enforced.

- **Plan, areas, reviews.** The first plan can start from a template that favours no area and asks for no rating: a balance that fits the player is the Coach's job (`docs/context/PRODUCT-DECISIONS.md`, 2026-12-21). A saved review keeps the figures of its period as they were then.
- **Calendar** (`notebook/calendar.rs`). Tasks and dates. Calendar arithmetic uses plain dates, so a clock change never moves a week. A weekly date is one row expanded when it is read, with a list of weeks left out; a weekly task is stored as single rows of one series. Every line the Coach reads of a weekly date says so, because deleting it takes all weeks.
- **Plan and training stand apart** (Felix, 2026-12-27). The day card lists the day's tasks under "Planned" and every session that counts toward no task under "Additional training"; `CalendarRange.trained` carries the minutes per day and area with their additional part, counted from `TrainingLoggedMinutes` like the week's summary, so columns and rows agree. A week column draws the plan as a wide grey column and in front of it the training in the areas' colours, striped where it was additional. A month's day fills by its minutes on one scale for the grid, with the plan as a grey level, and the month's minutes per area stand below, without the weekly targets. A task still open after its day reads "not done". There is no streak and there are no points, because they reward training on days when a rest is better. The Coach cannot add a task to a past day (`RULE_PAST_TASK`): training already done is a session, or the plan would look kept when it was not.
- **Outside calendars.** "Add to Google Calendar" opens Google's own add page in the browser with the date's details in its address; no account is linked and nothing syncs. "Export .ics" writes every date, never a task. Google gets a weekly date for every week, because its address carries no exceptions; the .ics file leaves out the weeks the player left out.
- **Materials** have source, series and status. Nothing changes a status by itself, and nothing is sorted by Studio: the Coach proposes the groups and sorts once the player agreed.
- **Before it plans days**, the Coach reads the calendar: no training on a tournament day beyond a short note after the game, a light day before it, nothing heavy on a club evening.

### The automatic training log

Studio writes what it can see into the log as session notes, without the Coach (`notebook/auto_log.rs`; Felix, 2026-12-21 and 2026-12-27): every practice session of its trainers, ended or still open, the player's online games, and the time they work on their own games. The switch is on the Training page.

- **Activities** (`notebook/activity.rs`) name these kinds of training. A task names one, and an area of the plan names those it takes; each belongs to one area. An entry goes to its task's area, else to its activity's.

- **Minutes** are active minutes: the first response and the time from answer to answer, each gap capped. Sessions below `MIN_AUTO_LOG_ACTIVE_MS` count together per local day and activity once that day's training reaches it (`combine_short`), so a puzzle opened by mistake is not training and three short sessions are. `CombinedSessions` keeps which session went there, so none counts twice when it goes on later. A session's day is the local day it started; a trainer left open starts a new session on another day after a pause (`isAnotherDaysTraining`), except in a timed run or a training session of the website.
- **When it runs:** when a session ends, before the briefing of a Coach turn, when the Training page opens, and before a review reads its minutes. It fails open: a store that cannot be used never ends a practice session with an error, and the next pass retries. The two stores are used one after the other, never one inside the other.
- **Tasks.** An entry attaches to the first open task of its day that names its trainer, else to the first done one, and takes that task's area and material. A task with entries counts their minutes instead of its planned ones, never both, and is ticked by itself once they reach the plan. A task for online games can name a number of games instead (`TrainingTasks.Games`): then that many logged games tick it, however short, and its minutes stay the planned time. A task ticked by hand counts its planned minutes until the player says how long it took (`DoneMinutes`). A tick or untick by hand wins. Studio never links by a guess: ticking a task without a trainer asks when an entry of that day belongs to no task.
- **What the player did stays.** A deleted entry is never written again, a detached one stays detached, and an entry grows with its session only while its minutes are the ones Studio wrote last.
- **Online games** (`auto_log/games.rs`, `playedGamesLog.ts`). After each account download and when the Training page opens, the renderer sends the player's finished games since logging was switched on, at most 31 days back. An entry counts the time both sides spent by the clocks. It belongs to the game's start and its two players (`played_game_id`), never to its content identifier, which changes with every comment; entries earlier versions logged under that identifier move to the new one, and the repeats they left are removed unless the player changed them (`adopt_content_id_entries`). Rapid and classical games count, blitz and bullet only when the player switched that on, and daily games never, because their clocks run for days. New games are fetched at the start, when the player comes back to the window and every half hour while it is visible (`useAccountStartSync`).
- **Work on own games** (`gameAnalysisTime.ts`, `useGameAnalysisTime`). While a board shows a finished game of the player's own, the time from input to input counts with the trainers' cap on pauses, talking to the docked Coach included. It is sent as segments whose time only grows, and native keeps the largest value of each, so a repeated send counts once. The exit waits for what is unsent (`registerExitDrain`). Nothing is kept while the switch is off.
- **The Coach never logs these again.** Its instructions name what Studio logs, and before it plans it compares the planned minutes per area with the weekly targets, which the briefing gives for this week and the next.
- **Puzzles solved on the website or in the app** become one entry per day (`notebook/auto_log/account.rs`), read from the server under a command of its own, so the network never holds up a local entry. Only training attempts count: Duels and Arenas are left out, and so are attempts made in Studio on any computer and those whose place the server does not know. When the account cannot be read, nothing is written and the next pass reads from the same moment.
- **A review reads its minutes after these passes** (`trainingLogPasses.ts`), because it keeps its figures. It waits at most six seconds. When a pass fails or cannot read its source, a review the Coach wrote shows its figures without storing them, and the next view tries again; a review the player saves keeps what it showed.

### Practice sessions

`practice_sessions.rs` keeps the newest `MAX_SESSIONS` sessions of the surfaces in `PracticeSurface`: repertoire Practice, ChessRiddle Training, coordinates, offline puzzles, endgames. The renderer's recorder (`practiceSessionRecorder.ts`) is the only caller that writes attempts: one queue per session, so an end follows every append before it.

- **An attempt** holds the position, the moves played, retries, hint, shown solution, time and result: right, wrong, introduced (a new card shown first), too short (the puzzle stayed open), or finished (a coordinates round). Every field comes from what was submitted, never from the tab's tree afterwards.
- **A ChessRiddle attempt** also keeps the submitted tree, the server's verdict and the ratings; an evaluation puzzle the estimate and the accepted range instead of a tree (`puzzle_records.rs`). The website's written explanation is shown and never recorded.
- **A training session of the website** is one session across the trainers, with its plan and results. It alone may continue after its end.
- **What the short fields leave out** (`played_line.rs`): how many own moves a long line had, and for an endgame its first wrong moves.
- **Notes on puzzles** live in the notebook with their own copy of the attempt, because practice sessions are deleted and notes are not. With `askPuzzleNoteAtom` on (off by default, kept in Studio), Next opens the note after a wrong puzzle that has none.
- **"Feedback from the Coach"** sends one stored session with the question. In repertoire Practice the player can have it start by itself (`autoBoardPracticeFeedback`).

### The overview of a period, and puzzles solved elsewhere

`training_overview` counts a period of up to `MAX_TRAINING_LOG_DAYS` beside the period before it, because a busy week read session by session does not fit into one question (`d-20261219-02`). It is made when asked and stored nowhere. It says what it cannot know: too few puzzles to compare, time before the oldest stored session, cut sessions, records without details.

With a connected account it adds the attempts made outside this Studio (`account_training.rs`, `d-20261219-18`). The server holds them; Studio keeps what it read for that turn only. The server's verdict names no attempt, so an attempt made here is recognised by the same puzzle judged at nearly the same time. `account_puzzle` reads one attempt in full, without the number of announced pre-moves, because the route tells today's setting and not the one of the attempt.

A finished Arena is a section of its own, outside every other total, because a competition against the clock says something else than training. A running one is never sent, so the Coach never sees a solution. Of the Duels only rated ones count. Riddle Streak and unrated Duels are left out, and the overview says so (`d-20261220-16`).

### Ways to train

`training_options` returns `training_options.md`, embedded at build time: every way to train with what it is good for, what it costs and whether the Coach can see its results. It is a look-up, so a question about something else does not carry it. The Coach reads it before it recommends how to train, names ChessRiddle only when it fits and with the free offline puzzles beside it, and never recommends the paid plan (`docs/context/PRODUCT-DECISIONS.md`, 2026-12-17). The text names rules of the website, such as tolerances and what needs Gold, so a change there changes this file too. Prices and the size of the daily limit are left out on purpose.

## Files attached to materials

- **Kinds:** Word, text, Markdown, PDF and PGN. The path is never stored or sent, only the file's name. Attaching sends nothing (`material_file.rs`, `material_parts.rs`, `document_text.rs`).
- **Parts.** The text is cut into labelled parts at headings, a PDF's outline or whole pages, a PGN file game by game. The Coach lists parts, searches them and reads at most `MAX_MATERIAL_READS_PER_TURN` per question.
- **PDF text** is read only in a helper process (`pdf_text.rs`). A page set in columns is read column by column, a letter printed twice once, and a scanned page counts as unreadable. A file that is mostly unreadable is refused (`MaterialNoText`), otherwise the list of parts and every search say what is missing.
- **Word headings** are known by the style's outline level or its language-independent name, so foreign templates work. Text files in the older Windows encoding are read too (`text_from_plain`).
- **Measured** (2026-12-23, release, Linux): a full search over 507 MiB of text takes 1.5 to 2.8 s, so there is no index.

**Lessons from diagrams** (`picture_lessons.rs`). The Coach reads the boards of a Word file's pictures, or of the pictures in a question, with one request per picture, and saves lessons without asking about each position. Readings of a document are stored, so a repeat costs nothing, and a second reading that fails never takes boards of the first back. A doubtful board is saved with its picture and without a position. A position that an active lesson already shows is refused unless asked for. Nothing records a job: what is left is worked out from the readings and the active lessons.

## Imports the player starts

Three imports read documents or games with the model: "Import notes…" (`note_import.rs`, `src/state/noteImport.ts`), "Notes from my annotated games…" (`game_note_import.rs`, `gameHistory.ts`) and "Notes from my tracking sheet…" (`tracking_sheet_import.rs`, `trackingSheet.ts`). They share these rules:

- Nothing is sent before the button that names the provider. A run lives in window memory only.
- The dialogs are mounted above the pages (`ImportDialogsHost`). Leaving the Coach page hides a run, which goes on reading; coming back shows it as it is. A dialog without a run closes.
- A model's reply is data: it is checked, cut at the notebook's bounds with a mark, and an unusable one is asked again a few times.
- A failure never loses what was read. In the two games imports an item can fail alone while the run goes on; `batchFailure` in `batchRuns.ts` decides when the run stops; the notes import waits at a failed part for "Try again" or "Go on without it".
- The player reviews everything before anything is saved. A save that does not fit stores nothing; a tracking sheet with many games is saved in several such steps.
- What is typed in an open editor of the review belongs to the run (`reviewEdits.ts`): a save takes it as "Done" does, and an editor that breaks a bound holds the save and is shown.
- While the question about discarding is open, no part or game is sent. The running call ends and is asked again when the player goes back.

**Notes.** Parts are read several at a time, and answers are taken in the document's order, so the result does not depend on which came first. After a rate limit or a busy slot the run reads one part at a time. Exact repeats are left out and counted. The model then compares the proposals with each other and with the notebook and only marks doubles and contradictions. The instructions account for the whole text: what is neither an entry nor plan text is named under "Not imported"; a heading or a label alone is not; no sentence is divided or used twice; a plan holds only what the player intends from now on, never a record of what was done. The proposed plan is not part of the save: when it was not opened yet, the dialog stays open with it afterwards and asks before it is lost. A plan that lost text, an area or a question to a bound says so. Left open on purpose: a sentence that reads both as a record of a past week and as a standing routine may go either way.

**Annotated games.** A game qualifies when the player is on one side, their comments hold enough words, it has no note yet, and no earlier run read the same text without a stored note. Those games, in which the model found nothing or whose note the player switched off, are kept as digests of the sent text in this computer's web storage (`gameImportReadGamesAtom`, at most `MAX_READ_GAMES`), written by a save or by closing a review with no note switched on and no open editor. They are counted under "Left out", and a checkbox includes them again. Failed and unread games and those of a discarded review are not kept. The sentences Lichess's analysis writes into comments are not the player's and are removed first. A long game loses its side lines, never a comment on its main line. An existing note is never overwritten.

**Tracking sheet.** The sheet's entries are matched to the player's games on this computer by day, opponent, colour and result. A dated entry is looked for among the games of its day, however old, an undated one among the newest games, each time up to `MAX_LOOKED_AT_GAMES`; an entry without a game says when games that could fit were not searched or could not be read. Several matches for a dated entry are the player's choice (`MAX_SHEET_CANDIDATES`), which can be changed until the item is saved; for an undated one they are no match. A sheet longer than one part is cut at an empty line when one is near, and a part that goes on with a table carries the table's first row (`splitSheetIntoParts`), sent beside the part so it never becomes an entry. While a save runs the review cannot be edited, and each stored call is applied to the review as it is then. A note that exists gets the new text added below it, never replaced; the review says when a note cannot hold all of it. The side of a takeaway is never guessed.

**Pictures of an imported document** are read only on a button. The lesson then keeps the position, not the picture.

## Pictures

**One intake** (`scoresheet_photo.rs`). A picture comes from the file picker, the clipboard or a drop. Files are recognised by their first bytes, never by extension; links are refused. Every picture is decoded within bounds, turned by its EXIF, scaled down and encoded anew from its pixels, so camera location and other metadata are gone. The clipboard is read off the UI thread, because on Linux an app can block on its own clipboard content.

**Drops.** The native handler runs on the window's event loop and only stores the paths: a network drive that does not answer would freeze the window. The renderer routes each drop to exactly one place (`photoDropRouting.ts`): the open scoresheet import for a drop on the main window, else the chat under the pointer, else nobody.

**PDF pages** are rendered in a short-lived child process, the app's own executable with a hidden argument, with capped memory, a deadline and a cleared environment (`scoresheet_pdf.rs`, `d-20261127-01`), because a PDF can inflate without bound. A page that cannot be drawn fails the whole PDF; there are no blank pages. Known limit: macOS cannot cap the memory, so there only the deadline and the operating system stop a memory bomb.

### The photo store and its sweep

Scoresheet photos and lesson pictures are stored on this computer (`scoresheet_photo_store.rs`): files named by the hash of their bytes in the private folder `scoresheet-photos`. `scoresheet_store_photos` writes and `scoresheet_read_photos` reads them; the renderer keeps a small cache (`src/state/scoresheetPhotos.ts`). A game names its photos in the PGN tag `ScoresheetPhotos`, a lesson in its picture field.

Once per start a sweep deletes photos that nothing names any more (`scoresheet_photo_sweep.rs`; its module comment lists every place it reads). It fails closed: one place that cannot be read, and it deletes nothing. A new photo is left alone for `PHOTO_SWEEP_GRACE`. Known limits: a game file copied by hand to a place Studio does not know does not protect its photos, and restoring an old notebook backup can bring back a lesson whose picture is gone; the lesson then says so.

### Reading a scoresheet

The Photo card of the import dialog turns up to `MAX_SCORESHEET_PHOTOS` photos or PDF pages into an unsaved game with the photos beside the notation (`scoresheet.rs`, `ImportPhotoPane.tsx`). The model answers with the moves as written, the headers, clock times and where the move table stands on the photo. Studio replays the moves; at an illegal one it asks again with the position and its legal moves. A correction is laid over the earlier reading: rows it leaves out keep it. A reading that stops early keeps the legal moves and the rest of the sheet as text. After a successful reading the photos are stored, and a failure to store them does not lose the game.

### Reading a position

`coach_read_position` (`picture_position.rs`) reads one board from one picture for the lesson dialog, the imports, the chat and the book. The model takes the side to move that Studio names, otherwise what the picture shows, otherwise a marked last move; a highlight is never a piece. A position is accepted by the same rules as a database import, a refused one is asked again a few times, and then the reading ends with `positionUnreadable`. While a reading of the window has not settled, also after Stop, every reading button is held.

A lesson keeps its picture with or without a connection (`d-20261204-04`), and "Set up position" lets the player copy it by hand. A failed or missing picture never blocks saving.

Pictures in the chat (up to `MAX_CHAT_PICTURES`, `d-20261209-13`) live in memory only: the transcript keeps the newest, a saved conversation only their number. Later questions replay the note that pictures were attached, not the pictures.

## Help about Studio

The Coach also explains Studio (`studio_help.rs`, `src/utils/coach/studioHelp.ts`). A chess question carries only the ids of the help topics, in the tool's parameters.

- `studio_help` asks the window for up to three topics, and on request for every setting and page: the English text of `src/components/assistant/topics/` with the interface's own labels, and the setup facts. The answer has its own bound (`MAX_HELP_ANSWER_BYTES`), because the largest topic is over the other tools' bound; parts that do not fit are named, never cut. Topics that cannot be loaded are said to be missing.
- `[[studio:<target>]]` links a page, a setting or the feedback form. The window names the targets from the closed registry (`targets.ts`); an unknown one is dropped, and one that a later version no longer has stays its stored word.
- `draft_feedback` prepares a message to Felix, on the player's request or by itself when Studio falls short. It stands on a card below the answer (`PersonalFeedbackCard`): one click sends exactly the text the card can show in full, "Change" opens it in the feedback form, "No" declines it. The Coach cannot send it.
  - Studio adds the AI model's name without folders and the names of the answer's last tools, with those that failed. The instructions keep names, moves and texts of the player out of the rest.
  - The next questions of the conversation carry each message's card text and what the player did with it (`feedback`). While one is unanswered, or after a "No", Studio refuses the Coach's own ideas; a message the player asks for is always prepared.
  - The answer's id is the idempotency key, so a second try after a lost reply stores nothing twice. What the player did is saved with the conversation.
- Without a chess engine the board's Coach still answers, without the board part, and says that it does not see the game.

## Saved conversations

The window's conversation is kept in `conversations.db3` and the newest one is opened at the start (`saved_conversations.rs`, `src/state/savedConversations.ts`). Nothing of it leaves the computer until a question is asked in it.

- It is saved when an answer has settled and something changed. Leaving it, or quitting, while an answer runs stores the question and the text so far as a stopped answer. Reading or resuming never saves, so it never moves a conversation's time. Saves, reads and deletes run in one queue; quitting waits for it for a short time only.
- A save that fails stays in memory (`MAX_WAITING_SAVES`) and is tried again with the next save, when a conversation is left and before quitting. The panel's line stays until everything is saved. Opening such a conversation shows the unsaved state.
- Stored are the texts, the marks and the number of pictures, not the pictures. Over the bound the oldest messages go first.
- A resumed conversation answers about whatever is open now. A failed read keeps the current conversation.
- Known limit: when two windows write the same conversation, the later save stays.

## Voice

Felix, 2026-12-21: "many people prefer to hear the answer instead of reading it" (`docs/context/PRODUCT-DECISIONS.md`).

- **On the computer only.** A separate program (`engines/speech`, sherpa-onnx with Piper voices and Whisper) turns text into speech and speech into text; no audio and no text leaves the computer for it. The program, a voice per language and the recognizer are signed downloads (`src/catalogs/speech.json`, `docs/signed-download-manifests.md`). It runs as one supervised child with deadlines and is stopped before its files are removed and at exit.
- **Reading an answer.** By a button under the answer, or by itself as "Read answers aloud" says. Stop, a new question, another conversation and closing the Coach end it. The last three also end the wish to hear an answer that waits for its downloads, which go on. A reading whose sound output stands still for three seconds, because its device is gone, ends with an error, and the next one opens the output anew. No reading starts while a question is dictated: it would end the recognition or talk into the microphone. The sentence being spoken is marked; words are not, because the voice gives no times for them.
- **Speed.** The voices follow their own speed setting only loosely (asked for 2.0 a sentence came out 1.56 times as fast, measured 2026-12-22), so Studio shortens faster speech itself at the same pitch (`src-tauri/src/speech/tempo.rs`).
- **Language.** That of the answer, told on this computer; if unsure that of the question, then the app's. An answer is never read in another language's voice. be, hi, id, ja and ko have none, because no voice has a licence that allows passing it on; fr, it and uk have a woman's voice only, because the men's voices found have a licence that does not allow it, need a speaker number the helper does not pass, are of a kind this sherpa-onnx cannot read (uk), or garble words (it).
- **What is spoken** (`answerSpeech.ts`): moves in words, evaluations rounded, thousands without their separator, dates and times of day as written (a time without a word like "at" or "Uhr" is a clock), links by their label, changes and proposals as one sentence each.
- **Asking by voice** (`capture.rs`, `useCoachVoiceInput.tsx`). Only in the Coach's composer. The recording stays in memory and becomes text in the draft; it is never sent by itself. macOS opens a refused microphone and delivers zeros, so a silent recording there is reported as a missing permission. Whisper gets a long recording in pieces of at most 28 seconds; a silent piece is left out, because Whisper writes placeholders for silence. A microphone that stops delivering ends the recording; speech recorded until then is kept.

## What the Coach cannot do yet

By-hand features without a Coach tool, each with its reason. A new feature adds its tool or a line here (`.claude/rules/coach-access.md`).

- Opponent preparation: parked by Felix (2026-12-20).
- Signing in to Lichess or ChessRiddle, cancelling a waiting sign-in, and removing accounts: the player approves a sign-in in the browser.
- Importing, downloading or converting databases, PGN files, ChessBase or SCID files, puzzle databases and book PDFs: these read the player's files or the network on a chosen path; the player starts them.
- Engines: adding, removing and configuring engines, and changing an engine's program: they run programs on this computer and may download.
- The online position services (the Lichess explorer, Lichess Cloud, the tablebase and, apart from the repertoire check, ChessDB): they send the position out of Studio, which is on the closed list.
- Adding a ChessBase opening book to the opening explorer: the player picks the file. Taking one off the list is the player's too, because the list is what the Coach may read (`opening_books`).
- The Library's folders apart from renaming one of the PGN files (`rename_folder`), moving and renaming files, the trash, and removing the entry of a games file that was deleted outside Studio: a file's place is the player's; deleting is on the closed list.
- Library sync with ChessRiddle (turning it on or off, choosing the files, "Sync now", "Get from ChessRiddle", choosing a version after a conflict, uploading a file again or moving it to the trash after another computer removed it, and the question what becomes of the website copies after another database folder was chosen): it sends files out of Studio and deletes copies, both on the closed list.
- Online accounts: adding and removing them, naming the player they belong to, and updating their games and statistics. The player says which accounts are theirs, and an update downloads from the network.
- Pausing the training of a whole repertoire file or chapter: the `[Training "paused"]` tag is written by the Library's file command, which no Coach tool calls yet. The Coach pauses a single line (`write_game_comments`, `training`).
- Opening a tab behind the shown one (wheel click or Ctrl/Cmd+click): `open_in_studio` shows what the player asked to see, and an answer's links open behind it by the same gesture.
- Layouts, tab arrangement, moving parts of the board to the second window and back, and print: they arrange the player's own screens and paper, and the player sees at once which place suits.
- Downloading an update of Studio and restarting for it: a restart ends whatever runs, so only the player presses the notice's "Restart now".
- Keyboard shortcuts and drawing keys: the player presses the keys in Settings, where a clash with another shortcut shows at once.
- The working folders: each is a place on this computer the player picks in the system's dialog.
- The Coach's own model, effort and engine: the model belongs to the Coach's connection, which is on the closed list, and the player chooses which engine runs for it.
- The offline puzzles' theme: the choices come from the open puzzle database, and the Puzzles tab offers only those.
- The options of the Coordinates tab (task, side, time limit, coordinates and pieces shown): the player sets them beside the round they start. The Coach opens the trainer (`open_in_studio`).
- The Coach voice's downloads (the speech program, the voices and speech recognition): they put programs and models on this computer; the player installs and removes them in Settings or under an answer. Choosing the voice of a language belongs here too: another voice is another download.
- Asking by voice: the microphone opens only when the player presses its button.
- "Save to game" in the Report panel (the evaluations, marks and better lines of a shown report): the Coach writes comments and lines of its own, and what the engine's report puts into a game is the player's choice. The notation's view options, "Show engine lines" and "Show engine marks" among them: they change only what this window shows.
- A timed run of opening training (Train openings for all repertoires, a folder, one repertoire, or a section or chapter of it, "Train folder", "Train whole repertoire", "Train" and "Train section" on a chapter, and "Train from here" on a move): the run is the player's own time box and takes over their board tabs one after another. The Coach starts the practice of one repertoire (`open_in_studio` with `practice`).
- The opening filter of the opening blunders in ChessRiddle Training: it belongs to the panel of the puzzle being solved, choosing it loads another puzzle there, and it is forgotten when Studio closes. The Coach names the opening to choose.
- The order of a games file's list in the Library ("Newest first", "File order"): it changes only what this window shows. The Coach reads the games by date itself.
- The list at the notation's transposition icon: it only shows and opens the open file's other games or chapters with a position. The Coach looks up a position itself (`repertoire_lookup`, `position_stats`) and links the places it names.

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
