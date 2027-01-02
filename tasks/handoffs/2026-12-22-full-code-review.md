# Full code review, area by area: handoff

Started 2026-12-22. Files and workspace (the pilot), Database and PGN, Engines and analysis, Game tree and notation, Coach backend, Training and practice, Library sync and accounts, Coach UI, Scripts, Remaining UI, and App state and tabs are finished. Only the pass across all areas is left.

## One area per session

Set with the start prompt Felix sent for the database area, 2026-12-22.

Each session reviews exactly one area, files, pushes, updates the table below and ends with the report plus the prompt for the next open area. It never starts the next area itself.

Between two areas Felix runs a drain. Felix, 2026-12-22: "I just want to start a drain, let it finish everything and then continue the review." So:

- Before freezing HEAD, find out whether a drain is running. `./scripts/findings.py drain-status` sees only the checkout it runs in: run it in the main checkout and in every worktree that `git worktree list` shows, and look in the process list for `drain-findings.py` with a `--repo` path of this project. On 2026-12-23 it said "no drain running" in the main checkout while one worked in `chessfable.worktrees/drain`.
- A running drain is no obstacle when its open findings lie in other areas than the one under review. Felix, 2026-12-23: "Can't we just run the review anyway? Because what you are doing is only reviewing and filing findings and the rain is fixing. So if we pick a different area, then this shouldn't be any problem, right?" Then compare the cited files with the drain's commits and its worktree before filing, and file and push everything in one batch. If its findings touch the area under review, stop and say so.
- The findings must sort themselves out for the drain, see "Filing for the drain".

## Mandate

Felix, 2026-12-22: "I want to make a review of my code and I want you to file anything that's worth filing. So, I want you to look at bugs of code quality improvements, refactor opportunities, everything that comes to mind that could somehow improve the code, the readability for you, of course you are the only one reading the code and everything that makes it better and safer." File only, fix nothing during the review.

Felix, 2026-12-22, after the pilot: "I think it's also sensible to continue, since you discovered a lot of valuable things."

## Areas

| Area | State |
| --- | --- |
| Files and workspace | Done at 1e658387: f-20261222-01 to f-20261222-33 |
| Database and PGN | Done at 829f4852c: f-20261222-34 to f-20261222-72 |
| Engines and analysis | Done at 8f7b85b76: f-20261223-09 to f-20261223-36 |
| Game tree and notation | Done at 89eb23963: f-20261224-02 to f-20261224-40 |
| Coach backend | Done at 077e8647e: f-20261224-43 to f-20261224-94 |
| Coach UI | Done at 4e635b25e: f-20261229-01 to f-20261229-52; included the note, game and tracking-sheet imports' state, the conversation store and menu, the Assistant panel and the pages' "save to notebook" and game note dialogs |
| Training and practice | Done at cc962da09: f-20261225-02 to f-20261225-41; included opponent preparation |
| Library sync and accounts | Done at ee767b8ab: f-20261228-05 to f-20261228-39; included the LibrarySync files left out of the pilot and the FIDE rating actions |
| App state and tabs | Done at 95878510b: f-20270102-01 to f-20270102-73; included the shared native helpers in `src-tauri/src/infra/` with the whole path authority and the folder switch, native start and end, the New Tab page with its imports, the second window, `src/state/scoresheetPhotos.ts`, and a census of every storage key |
| Remaining UI | Done at 51cbabf75: f-20261230-33 to f-20261230-122; included all CSS modules of `src/`, all 20 language catalogues, the application menu and page frame, the native side of feedback, the second window, system appearance and dropped PGN files, and the truth of all 25 Guide topics |
| Scripts | Done at f867987a6: f-20261230-01 to f-20261230-26; included the configuration files the gates read, the build-only parts of `src-tauri/`, the application's side of the speech and engine helpers, and the receiving side of game links |
| Pass across all areas | Next, the last one: duplicated logic, wrong-way dependencies and inconsistent patterns between areas |

The database area did not open the CSS modules, most test files, or the parts of `src-tauri/src/infra/` that its files call (`inode_ownership.rs`, the registry side of `path_authority/`); the latter belong to the app state area. The Coach's use of databases (`src-tauri/src/coach/personal_databases.rs`, `src/utils/coach/`) was read only where a candidate led there.

The engines area did not open the CSS modules, most e2e specs, or `src/utils/clock.ts` (the arithmetic behind the time strip). It read `src/state/store/tree.ts`, `src/utils/treeReducer.ts` and `src/components/boards/Board.tsx` only where the report, the scores or the engine arrows led there; they belong to the game tree area. In `src-tauri/src/game.rs` it read the engine and opening book parts, not session retirement and shutdown.

The game tree area covered the tree store, PGN in the renderer, comments, clocks, the notation, the board, the board page with saving and game data, repertoires as trees, printing, scoresheet photos and played games, with `src-tauri/src/game.rs` up to its tests. It did not open the photo stylesheets, `src/state/scoresheetPhotos.ts`, the native photo reading in `src-tauri/src/coach/scoresheet.rs` (Coach backend) or most test files. It read `src/utils/tabs.ts`, `src/state/store/tabStorage.ts` and `src/components/tabs/FileFreshnessGate.tsx` only where a path led there or not at all; they belong to app state and tabs. Practice sessions and scheduling were read only where the tree store led there.

The Coach backend area read the production code of `src-tauri/src/coach/` completely, with the sign-in and secrets code it uses (`src-tauri/src/credentials.rs`, `src-tauri/src/oauth_pkce.rs`, `src-tauri/src/infra/token_session.rs`), and a narrow pass on what is sent against what the notices say. Test files got targeted reads. It did not open `src-tauri/src/ctg/` (ChessBase books) or most of `src-tauri/src/book/`. The renderer (`src/components/coach/`, `src/utils/coach/`, the Coach's state files) was read only where a path led there; it belongs to the Coach UI area. Nobody asked a real provider, so entries that depend on how a model or provider answers say so.

The training area read the production code of practice, puzzles and lessons, ChessRiddle training, endgames, coordinates, training runs and opponent preparation completely, native and interface, with files the start list did not name (`src/utils/puzzles.ts`, `src/state/offlinePuzzleRecords.ts`, `src/components/panels/analysis/mistakeExercises.ts`, `src/utils/startPreparationRun.ts`, `src/utils/opponentSource.ts` and others). It did not open most CSS modules, most test files, the e2e specs and the translated Guide topics. Read only where a path led there: `src/state/store/tabStorage.ts`, `src/utils/tabs.ts`, `src/state/workspace.ts`, `src/state/pathOwners.ts` (app state and tabs), `src-tauri/src/chessriddle.rs`, `src-tauri/src/infra/token_session.rs` and `src-tauri/src/library_sync/` (Library sync and accounts), the deck part of `src-tauri/src/pgn.rs`, `src/components/files/createRepertoireFromPgn.ts`, `src/components/home/` and the recorder in `src/utils/coach/` (Coach UI). The website's side was read from its local code; whether production runs it was not checked. Nothing was run in the real app.

The Library sync and accounts area read the production code of Library sync, the ChessRiddle, Lichess and Chess.com accounts, sign-in, tokens and account downloads completely, with files the start list did not name (`src-tauri/src/infra/operations/accounts.rs`, `src-tauri/src/db/linked_collections/accounts.rs`, `src/utils/chess.com/`, `src/platform/chessriddle.ts`, `src/hooks/useSignInLink.ts`, `src/state/ownGamesIdentity.ts` and others). It did not open most CSS modules, most inline and component tests, most of the e2e specs, the translated Guide topics beyond single lines, `src-tauri/src/infra/second_window.rs`, and the keyring's macOS and Windows backends. Read only where a path led there: `src-tauri/src/fs.rs` (downloads), `src-tauri/src/infra/net.rs`, `src-tauri/src/infra/path_authority/` (folder switch, database listing), the rest of `src-tauri/src/db/linked_collections/`, `src-tauri/src/main.rs`, `src/components/home/PersonalCardPanels/`, `src/components/home/Databases.tsx`. The website's side was read from its local `develop` code; whether production runs it was not checked. Nothing was run in the real app, and no outside service was asked. Two questions stay open for a later check and are not filed: whether Lichess refuses a Masters game at the address for ordinary games (one public request with a rare Masters id decides), and what Library sync does with an online-only OneDrive or iCloud file (one probe on Windows and one on macOS).

The Coach UI area read the production code of the Coach page, chat, notebook, training pages, imports, background reviewer, voice and connections completely, 258 files, with files the start list did not name (`src/state/savedConversations.ts`, `src/state/aiTurnController.ts`, `src/state/assistant.ts`, `src/state/assistantTurns.ts`, `src/state/gameNoteImport.ts`, `src/state/trackingSheetImport.ts`, `src/state/personalToolOwner.ts`, `src/components/boards/SavePositionToNotebookModal.tsx`, `src/components/chessriddle/TrainingNote.tsx` and others). It did not open the CSS modules, most test files, the e2e specs, and most translated Guide topics (two English and German ones were compared with the code statement by statement, the other 17 languages by label count). Read only where a path led there: `src-tauri/src/coach/`, `src-tauri/src/speech/`, `src/state/store/tree.ts`, `src/components/tabs/fileGateShared.tsx`, `src/components/tabs/useIncomingGameLinks.ts`, `src/routes/-appMenu.ts`, `src/routes/__root.tsx`, `src/state/scoresheetPhotos.ts` not at all. `docs/coach.md` was not checked statement by statement, and the search for tests that cannot fail was only a text search. Nothing was run in the real app, with a real provider, voice or microphone; the native side was read, not run.

The Scripts area read the production code of `scripts/`, the workflows and actions, the browser extension, both helper programs, `src-tauri/src/speech/`, the installer and `scripts/verify-app.mjs` (all but about 50 lines), with the root configuration files, `src-tauri/build.rs`, `src-tauri/windows/`, `src-tauri/linux/` and `src-tauri/src/infra/game_link.rs`. It did not open most of the scripts' test files, most e2e specs and most of `e2e/fixtures.ts`, about 2,500 lines of the source scans in `src-tauri/src/main.rs` (most of the migration-gate allowlist), and the vendored crates. The helpers' native install code, `src-tauri/src/infra/appimage_handler.rs` and `src/components/tabs/` were read only where a path led there. `scripts/findings.py` was out of scope and nobody looked for defects in it. Nothing was installed, released or run as a full gate, no `verify:app` flow was run, and no network was used, so these stay unchecked: the present results of the workflows, how GitHub lists runs of forks, the size of the release caches, how today's Chess.com pages look, and everything that depends on Windows (the findings on voices and tablebases rest on reading).

The Remaining UI area read the production code of Settings (without the Coach's connections), the player statistics card, the Library page, the shared components without the notation, the feedback form, the page frame and start, the second window, the Guide with its 25 English topics, the styles, the languages and the shared hooks, with files the start list did not name (`src/routes/-appMenu.ts`, `src/routes/__root.tsx`, `src-tauri/src/feedback.rs`, `src-tauri/src/second_window.rs`, `src-tauri/src/system_appearance.rs`, `src-tauri/src/pgn_drop.rs`, `src/utils/hotkeys.ts` and others). It scanned all CSS modules by script and read the larger ones. It did not open most test files, about 16 dialogs that were only found by search (`BookContents`, `MotifPicker`, `OpeningPicker` and the explorer filters among them), most callers of the layout and formatting hooks, the commit, rollback and recovery code of the folder switch, and `src/components/tabs/QuitConfirmModal.tsx`. The long Coach, Training, Databases and Repertoire texts of the catalogues were checked by script only; German was compared for 18 of the 25 Guide topics (two of them in part), French for part of one, the other languages by script. Read only where a path led there: `src/state/`, `src/components/tabs/`, `src-tauri/src/shutdown.rs` (function list), `src-tauri/src/version_history/`, `src-tauri/src/db/linked_collections/`. Nothing was run in the real app, on Windows or macOS, with a real screen reader or in forced colours; browser results come from Playwright's WebKit and Chromium on a mocked backend, one of them also from the installed WebKitGTK. Open for a later check and not filed: whether logging out of the system with both windows open makes Studio forget the second window's layout, and unplugging a screen while Studio runs.

The App state and tabs area read the production code of `src/state/` (as far as earlier areas had not), `src/components/tabs/`, `src/platform/`, `src/secondWindow/`, `src/utils/tabs.ts` with its neighbours, `src-tauri/src/infra/` and the native start, end and stored state completely, 255 files and about 107,000 lines with their inline tests, with files the start list did not name (`src/utils/backgroundTab.ts`, `src/utils/treeTabSave.ts`, `src/components/CrashView.tsx`, `src/routes/-appMenu.ts`, `src-tauri/src/second_window.rs` and others). It did not open most test files and CSS modules, about half of the source scans in `src-tauri/src/main.rs`, `src-tauri/src/infra/fs/archive.rs` beyond parts, and, in the Library's commands, create, list and emptying the trash end to end. `src-tauri/src/endgame/service.rs`, `src-tauri/src/library_sync/`, `src-tauri/src/file_workspace.rs`, `src-tauri/src/workspace_commands.rs` and `src/components/boards/` were read only where a path led there. Nothing was run in the real app, on Windows or macOS, on a real FAT, exFAT, NTFS or network drive, with a really full disk or through a real crash, logout or update; browser results come from Playwright's WebKit and Chromium on a mocked backend, native results from copied functions in small programs. No area has opened `src-tauri/src/ctg/` (ChessBase opening books) or most of `src-tauri/src/book/` (PDF books). Open for a later check and not filed: whether a report with a time limit per position fails on Windows after the computer slept, and whether `sessionStorage` really ends with the process in WebView2 and WKWebView (it does in Playwright's Chromium and WebKit on Linux).

## Method that worked

1. Freeze HEAD with `git archive` into the session scratchpad. All reviewers read that copy only.
2. Write one shared brief. Start about five reviewers with file-disjoint parts, plus one for structure across the area. Each writes one file with its candidates and an honest coverage section.
3. For each reviewer's file, a second agent tries to DISPROVE every candidate. It opens every cited line, walks the scenario, searches the ledger by mechanism rather than by id, reads the tests that may pin the behaviour, and corrects the fix direction. Verdicts: CONFIRMED, NARROWED, REFUTED.
4. Read all verdicts, merge duplicates, then file with `./scripts/findings.py file <entry>`. One filing takes up to about ten seconds, so file a batch from a script in the background.
5. Run `./scripts/findings.py check`, push through the push skill (records-only range), and update the table above in the same push.

Reviewers and verifiers change no project code, run no builds or tests, start no further agents and never read `.env*`.

## Filing for the drain

- A drain groups findings only by `Root`. Text such as "do this together with" does not group anything. When the code shows one shared cause, give the entries the same `Root` and a `Root evidence` bullet that names the code. Never set a Root only because of a shared area or file.
- Small findings (`inline`, `lens`) also join a cluster when both entries name the same file by its full path. Write full paths in `Where`, never bare file names.
- Two candidates that must be fixed together in one order become one entry.
- An entry with `Entry: build` needs an `Open question` bullet, otherwise `findings.py file` refuses it.
- A product question for Felix is parked with `felix-decision`; the drain goes on without it.

## Bar

- Bug: user action or input leads to a wrong result, traced through the real code.
- Structure: a named, concrete benefit and a proposed cut. The only reader is an AI agent that searches and reads pages of about 25,000 tokens.
- Not filed: style nits, theoretical edge cases without a realistic trigger, missing tests as such, small duplicates of a few dozen lines.
- Entries say "Read from source, not reproduced" unless something was run. State how often a problem realistically happens.
- A question about what users see or who can access their data is parked for Felix with a decision brief and also asked in chat.

## Lessons from the pilot

- 42 candidates became 33 findings: 4 duplicates, 1 refuted by a recorded decision, 4 refactors dropped. About a dozen were narrowed by the second agent, several with a corrected fix. The checking step is worth its cost.
- Moving inline tests out of a Rust file does not shorten the production code, because the large test modules sit after it. It only cleans up searches.
- A Windows-only production file fails the coverage gate, so `mod win` stays inline.
- Source scans can stay green while no longer reading moved code. Every split proposal must name the scans, coverage lists and push-skill globs that pin the path.
- Use: about 4.1 million subagent tokens, 2.35 for finding and 1.75 for checking.

## Lessons from the database area

- Ten reviewers for about 65,000 production lines: 51 candidates, plus 3 that the checkers found. 39 findings, 9 merged as duplicates or parts of another entry, 6 dropped (rare, already decided, or a cut that does not pay).
- A new defect found by a checker needs its own second check before it is filed.
- Checkers often corrected the proposed fix. Take the fix from the verdict, not from the candidate.
- Splitting files rarely pays here: of five structure proposals on `db/mod.rs`, `repository.rs`, `pgn.rs` and `linked_collections.rs`, only a move by job, moves of tests and one shared locking sequence survived.
- Use: about 6.25 million subagent tokens, 3.7 for finding and 2.55 for checking.

## Lessons from the engines area

- Eight reviewers, 44 candidates, 28 findings: 11 merged (4 of them found twice by different reviewers), 6 dropped (no known case, invisible, or a cut that does not pay), 1 split into a defect and a product question.
- Small bounded probes with the real Stockfish binaries settled what reading could not: silence after a solved position, a fractional Hash, `bestmove (none)`. Two reviewers who found the same defect also corrected each other's frequency.
- Two checkers contradicted a reviewer's ledger search. A test that pins a behaviour can rest on an agent's decision that new evidence supersedes.
- Tell reviewers whether they may send requests to outside services. Two of them sent a few made-up positions to ChessDB unasked.
- Use: about 5.15 million subagent tokens, 3.2 for finding and 1.95 for checking.

## Lessons from the game tree area

- Nine reviewers, 52 candidates, 39 findings: 11 merged (4 of them found twice by different reviewers), 2 dropped (cuts of `tree.ts` and `game.rs` that still leave more than one read). The checkers added 4 defects of their own, which got a second check and went into entries that were being filed anyway.
- Bundling the frozen functions with esbuild and running them in Node, or mounting the real component in jsdom, Chromium and WebKit, settled most doubts. About ten entries rest on reading alone and say so.
- Checkers corrected most fix directions; two proposed fixes would have made things worse (gaps inside marked lines, deleted practice history).
- One cause often shows as several small faults. Live engine scores in the tree had already been worked around at four places before the cause was filed.
- Use: about 6.3 million subagent tokens, 3.6 for finding and 2.7 for checking.

## Lessons from the Coach backend area

- Thirteen reviewers (twelve parts and one narrow pass on privacy), 103 candidates, 52 findings: none refuted, about 45 merged or folded into another entry, 5 dropped (cosmetic, not measurable, or a cut that does not pay). One product question was split off for Felix.
- With parts cut by file, the same defect was found up to three times: once in the store, once in the tool, once in the caller. Tell the checkers which candidates overlap and let each check its own side; the merged entry is better for it.
- Checkers corrected most fix directions again. Three obvious fixes would have lost data or made another finding worse (an early exit in the photo sweep, sparing practice sessions that hold notes, ending an open practice session natively).
- A review of code that talks to a model needs a line in the brief on what may be claimed: the code proves the mechanism, never how often a model does it.
- The ledger has two digits per day, so 99 ids. Before filing look at the highest id of the day and leave room for the running drains; join related small candidates first. The first try used the last id of the day and had to be redone before the push.
- File a batch with `./scripts/findings.py file --spool-only <entry>` per entry and one `./scripts/findings.py merge-inbox` at the end: one commit, under two minutes for 52 entries instead of six.
- Use: about 9.1 million subagent tokens, 5.6 for finding and 3.5 for checking.

## Lessons from the training area

- Thirteen reviewers (twelve parts and one on structure), 62 candidates, 40 findings: 14 merged (seven defects were found by two or three reviewers), 7 dropped (no realistic trigger, decided on purpose, or a cut that does not pay), 3 kept as a sentence in another entry, and 2 product questions split off as entries of their own. Four entries wait for an answer from Felix.
- Start each checker as soon as its reviewer is done, and tell it which candidates of other parts overlap. The whole area took under an hour.
- Allow reviewers to read the website's code when a trainer talks to it. Several findings needed both sides, and one can be repaired completely only after a change there.
- "Existing behaviour" is often a side effect of a later change: the endgame levels were even when the draw was chosen, and the rule for replies was written before a file had one deck. Ask for the commit that chose it.
- Checkers corrected many repairs again. Adding the practice bytes to a version's `size` would have broken restore, and marking only the board for the focus return would have left the menus dead.
- `findings.py` accepts only the impact classes `security`, `data-loss`, `behaviour`, `ux` and `tooling`, not the longer list in the checkers' brief so far. Performance is `ux`, clean-up is `tooling`.
- To choose the next area, count the open findings whose `Where` names its files.
- Use: about 8.7 million subagent tokens, 5.1 for finding and 3.6 for checking.

## Lessons from the Library sync and accounts area

- Ten reviewers (eight parts, one narrow pass across the area on secrets and account switches, one on structure), 53 candidates, 35 findings: 17 merged (the same defect was found up to three times), 5 dropped (no realistic trigger, a cost accepted until somebody notices it, a repair in two repositories for something one click fixes, or a guess about another service), 3 added by the checkers, and 1 question split off for Felix. Five entries wait for an answer from him.
- The brief must state the present behaviour, not only the recorded decision. Ours said that sync is one-way, because the product record still says so; the structure reviewer noticed. Check such a sentence against `git log` before the reviewers start, and correct the running checkers with a message.
- The narrow pass that follows whole paths across files found the most important privacy defect; the reviewers of single files had each seen only half of it.
- For anything between two computers, let a checker port the planner to a small script and replay both computers and the server. It showed that one proposed repair would have deleted the other computer's file.
- Additions a checker makes to a verdict need a second check as well: three of four were corrected in timing, scope or repair.
- Name one owner for each overlapping candidate when the checkers start. The merged entry then comes from one hand.
- `tasks/plans/` is git-ignored and old plans disappear. What a plan decided counts only if a decision or the product record says it too.
- Use: about 6.0 million subagent tokens, 3.2 for finding and 2.8 for checking.

## Lessons from the Coach UI area

- Sixteen reviewers (thirteen parts, one pass on privacy and cost, one that follows a question from Send to undo, one on structure), 68 candidates, 52 findings: 18 merged (nine defects were found by two or three reviewers), 1 dropped (rare, one short line of text), none refuted. The checkers added 2, and 1 candidate was split so that its small half does not wait for Felix. Two entries wait for an answer from him.
- Give each overlapping topic one owner when the checkers start, and let that owner answer the general question ("which open editors are reset", "which dialogs ask before discarding"). Both answers turned one candidate into a complete list.
- Two checkers proposed repairs that contradicted each other: one check for two entries, against one check each. A third agent with one narrow question and a probe settled it, and neither proposal was right as written. Compare the repairs of entries that share a root before filing.
- A repair can make another finding the normal case: showing the sign-in button again would have sent every next question to the other provider. Ask each checker what its repair does to the neighbouring candidates.
- "Data loss" in an interface is often a message out of sight. Measuring the real dialog in two browser engines at ordinary window sizes gave the exact number of takeaways at which it starts.
- A repair that follows a rule the same screen already has (a question before discarding, a notice in a dialog) is filed without waiting for Felix and named in the report, so that he can object. Only a change of what is sent, paid or counted was parked.
- The checkers' entries can go into the ledger by a small script that takes their fields and applies named corrections. Look for leftover candidate ids, check that every cited path and line exists, then read the risky entries in full.
- Writing the entries to the spool takes about one second each, one after the other.
- Use: about 8.5 million subagent tokens, 5.2 for finding and 3.4 for checking.

## Lessons from the Scripts area

- Thirteen reviewers (twelve parts and one pass across the area), 54 candidates (3 of them from the checkers), 26 findings: 13 merged, 15 dropped (no known case, a repair that costs more than it saves, or an unproven guess about another service). Two entries wait for an answer from Felix.
- The most important results were outside the scripts' own output: a check that damages the desktop it runs on, and a program that gets a path form only Windows has. Ask what a script does to the computer it runs on, and in which form a path reaches another program.
- Compare all names a long check script waits for (attributes, texts, version numbers) with the product by a small script. It found the complete list of outdated checks in one pass; reading had found three of the four.
- A check that no regular run executes goes out of date unnoticed. Look at those first.
- For gates, ask for the recorded cases: what did it catch, how often was its limit raised, how long does it hold up a push. Git and the kept gate logs answer that. A size alone was never a finding.
- A second check of a checker's own defect paid off again: the proposed repair of the same-game rule would have separated about 9,000 real copies to save about 100 games.
- Small candidates in one script or document belong in one entry. Seven of the 26 entries were built that way.
- Entries were built by a script that takes the fields from the verdicts; it also searched for leftover candidate ids and checked that every cited path and line exists.
- Use: about 6.4 million subagent tokens, 3.6 for finding and 2.9 for checking.

## Lessons from the Remaining UI area

- Seventeen reviewers (thirteen parts, and passes on the effect of every setting, on layouts, on keyboard and dialogs, and on structure), 107 candidates, 90 findings: 23 merged (eleven defects were found by two or three reviewers), 1 dropped, none refuted. The checkers added 5, each with a second check of its own, and 2 candidates were split. Three entries wait for an answer from Felix.
- Build the frozen copy once in the scratchpad, serve it, and give the reviewers a small runner for browser and jsdom probes with a limit on how many run at once and a time limit for each. Most entries of this area rest on a measurement instead of reading. A production build (`vite build`) and `e2e/fixtures.ts` are enough.
- Compare the installed packages of the checkout with its lockfile before that build. The main checkout had an older patch of the board library, because nobody installs there after a drain.
- Test the storage keys a brief names. A wrong key for the theme made the first dark-mode probes run in light mode.
- Synthetic key events hide real defects. Escape on an open list closes the dialog around it only with a real key press, because Mantine removes its marker while the event travels; the existing jsdom test is green.
- When several entries change one shared component (here the dialog and Mantine's focus code), read their repairs side by side before filing and write into each what the others do.
- Ask of every question for Felix whether the same screen or an earlier decision already answers it. Five of eight proposed questions had an answer.
- Text entries (Guide, catalogues) need the replacement written out and checked for all three systems. Three proposed sentences would have been false on Windows or macOS.
- Ledger ids go on after 99 (`f-20261230-100`). The date is no reason to merge entries any more.
- Use: about 10.9 million subagent tokens, 5.9 for finding and 5.0 for checking.

## Lessons from the App state and tabs area

- Nineteen reviewers (sixteen parts, and passes on the life of a game, on races between tabs, files and answers, and on structure), 114 candidates, 73 findings: 30 merged (twelve defects were found by two or more reviewers), 14 dropped, 1 refuted (a read-only PGN is refused, a check of the opening mode two files away). The checkers added 4, each with a second check. No entry waits for an answer from Felix: every question about what the player sees was answered by the same screen or an earlier decision.
- Almost everything filed by the earlier areas was repaired by then, so about 220 commits of repairs were new code. Some of the findings are the gap a repair left: the same rule was needed in a second place. Ask of each repair which other writer, list or path follows the same rule.
- A table kind of tab × event (close, reload, quit, crash, restart) with the deciding line in each cell, and a table of all writers of a database game with who is told, each gave a complete list where single files had shown one case.
- When the same defect is seen from the renderer, the store and the native side, name one owner at once and send later evidence to that checker by message.
- Two repairs can be right alone and harmful in the wrong order: leaving an unreadable session on disk makes the loss of file access the normal result until that is repaired. Entries of one chain got one root and a line on the order.
- A second check is worth it above all for the repair: for the shared folder it confirmed the defect, raised it to data loss and showed that the proposed refusal would have blocked every ordinary move.
- "Simply do not restart the timer" was measured before filing. It would have doubled the writes and put them between two quick steps. Simulate a change of timing with recorded inputs.
- For crates read the version in the lockfile: the cargo registry held two Tauri versions, and one reviewer quoted the wrong one.
- Before the commit seven Antigravity lenses read the finished entries against the code (`records-lens-prompt.md` with four named questions), and one closing round read only the corrections. They found no wrong defect, but about 20 inexact sentences, most of them in repairs: a decision nobody had named, a field that an earlier repair of the same root removes, a library call with the wrong type. A model of another family is worth it for the repair text; it took about ten minutes.
- Before filing look at local commits in the main checkout as well as at the remote. Another session was making a release there, so the entries were filed from a worktree of their own.
- Use: about 12.3 million subagent tokens, 7.1 for finding and 5.2 for checking.

## Report to Felix after each area

In plain language: what matters most to users, what they notice most often, how many candidates became findings and why the others did not, open product questions with a recommendation, token use. End with the copy-paste prompt for the next open area.
