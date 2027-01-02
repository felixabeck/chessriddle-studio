# Product decisions

This record holds product precedent: what ChessRiddle Studio is for and how it behaves.
Technical precedent lives in `tasks/decisions.md`. `/decide` writes product decisions
here per `~/.claude/skills/decide/SKILL.md` section 4.

Use one entry per decision, with the question, choice, Felix's reason in his terms,
finding ids and date.

## 2026-10-04 — One Library with linked collections

- **Question:** Should games and opening material live in one Library instead of
  separate Files and Databases pages organised by storage format?
- **Choice:** One Library, in two phases.
  - **Phase 1:** One Library sidebar entry replaces Files and Databases, with one
    searchable list of files and databases, type badges and a detail pane by item
    type. `/files` and `/databases` redirect to the Library.
  - **Phase 2:** Every collection exists exactly once. A user's own PGN file in the
    library folder is the truth. A database is either the search index of such a
    file or a standalone reference collection.
    - Game collections in the library folder get automatically maintained linked
      search indexes, including after external rewrites. Edits go to the file.
    - Repertoires and studies remain plain files without indexes. Position search
      inside repertoire variations is not promised.
    - Account sync appends only games not already present to one accumulated PGN
      per account in the library folder, linked like any game collection.
    - Large collections imported from outside the library folder remain
      standalone databases.
    - Existing unlinked file/database pairs are offered a one-time link, without
      silent merging or losing edits made on either side since import.
    - Working editing must be preserved. Linked collections ship where PGN
      write-back works (Linux, macOS). Windows keeps unlinked databases until PGN
      atomic replacement is ported.
- **Ruled out:** Converting everything to one storage format. Converting
  repertoires to databases loses free-form editing and repertoire practice.
  Converting databases to PGN loses indexed position search and the opening
  explorer over large collections.
- **Felix's reason:** "in chess space this is all in one list". Users organise by
  purpose, not storage format.
- **Findings:** `f-20261001-11` (phase 1), `f-20261004-15` (phase 2, linked collections).
- **Date:** 2026-10-04.
- **Later state (noted 2026-11-26):** the Library is no longer a sidebar entry; since
  2026-11-20 it is the first tab of the one navigation row ("2026-11-20 — One navigation row
  replaces the title row, the tab row and the rail").
  Linked collections still ship only on Linux and macOS (`linked_collections::supported` in
  `src-tauri/src/db/linked_collections.rs`), although PGN writes on Windows work since
  `d-20261124-22`; the reason given above for leaving Windows out is out of date.

## 2026-11-05 — The board tab stacks its tiles in narrow windows

- **Question:** How should the board tab (board, side panel, notation) adapt when the
  window is too narrow for the desktop side-by-side split, for example 320px wide or a
  small screen at 200% font scale?
- **Choice:** Stack vertically. Board at full width on top, side panel and notation
  below, the page scrolls vertically. The saved desktop split is untouched and returns
  when the window is wide again.
- **Ruled out:** A single-tile switcher (board and notation never visible together) and
  minimum tile widths with horizontal scrolling (sideways scrolling is awkward).
- **Felix's reason:** chose the recommended option. It matches how the settings and
  database screens already behave at narrow widths.
- **Findings:** `f-20261104-07`.
- **Date:** 2026-11-05.

## 2026-11-05 — Games reopen from the remembered side

- **Question:** Should a game remember the board orientation the user chose, and should the
  user's own black games open from Black's side without a flip?
- **Choice:** Memory plus inference. A manual flip is remembered per game, in PGN files through
  the `[Orientation]` tag and in databases through a stored per-game value. When nothing is
  stored, a database game opens from Black's side if its Black player appears in nearly every
  game of that database. A stored orientation always wins. Default on, no setting, no account
  required.
- **Ruled out:** Matching connected Lichess/Chess.com account names only (Felix has none
  connected), a "my name" setting, and flip memory without inference (61 manual first flips in
  "Meine Partien").
- **Felix's reason:** "what's really annoying is that I have to do this every time again.
  Because when I review a game I open it several times and then I have to do this every time.
  That's what's annoying, not the first time."
- **Date:** 2026-11-05.

## 2026-11-09 — New Tab is one searchable Library list

- **Question:** New Tab showed only the last ten files and a separate due card, so
  opening anything else meant a detour through the Library. How should the page work?
- **Choice:** A compact row of actions, then one list of the whole Library sorted by
  last opened, with a search field and the filters All, Repertoires, Games and Due. Every
  row has the same layout and is clickable across its full width.
  - The Games filter lists each game from the user's own collections, newest first, and a
    player's name finds them. Large reference databases stay one row each and open their
    game table. All shows each collection as one row plus recently opened games.
  - Clicking a row turns this New Tab into that file.
  - Due counts only overdue positions across every repertoire, never untrained ones. (Replaced on
    2026-12-26: "One number for everything there is to train".)
  - A repertoire opens on Practice only from the Due filter, otherwise on Info.
- **Ruled out:** Three cards (Library, Recent, Due), and two cards with Recent and Due
  merged, both of which keep two starting points. Collections only under Games, which
  keeps the detour.
- **Felix's reason:** "because currently I can't really use the feature new tab, because
  new tab doesn't help me, because anyway I have to click on library and then open the
  files there." The two old cards "doesn't feel consistent".
- **Date:** 2026-11-09.

## 2026-11-09 — One Puzzles entry, ChessRiddle first

- **Question:** Should ChessRiddle puzzles and the offline puzzle databases be two
  separate options on New Tab, or should Studio offer only ChessRiddle puzzles?
- **Choice:** One "Puzzles" entry. Inside the puzzle tab ChessRiddle is the default
  when the connection is available. A connected user starts ChessRiddle tactics
  directly, with retry-your-mistakes. A user who is not connected sees the prompt to
  connect a ChessRiddle account first, with the offline databases as a smaller second
  choice. The offline databases stay.
- **Ruled out:** Two New Tab buttons side by side. Removing the offline databases
  now: without an account or internet the entry would only show a login wall, and a
  free user at the daily limit would have nothing left to solve.
- **Felix's reason:** He opened Puzzles and saw no ChessRiddle puzzles: "is it
  sensible to have those two options or should I just only use the chess riddle
  puzzles here?" On the recommendation above: "Yes, I will definitely, I want to
  build this."
- **Date:** 2026-11-09. Technical record: `d-20261110-01`.

## 2026-11-10 — Studio offers tactics only, made complete in itself

- **Question:** Should Studio cover all ChessRiddle puzzle modes, so that it is an
  alternative to the browser, or only tactics?
- **Choice:** Tactics only, plus the mistakes queue, and no further puzzle modes.
  The tactics mode gets difficulty and motif and a timer, all synced with the
  ChessRiddle account, the browser's keyboard shortcuts (Enter or A, the arrows, ?),
  a "This session" summary with the rating, Analyse after the verdict with the local
  engine, and a link to the other training modes on chessriddle.com. The puzzle tab
  is a way into ChessRiddle for Studio users, not a replacement for the website.
- **Ruled out:** Rebuilding the browser's other modes in Studio: each needs its own
  solving interface and every later change would be built twice. Zen mode. Saving a
  puzzle to a local file ("I would wait with that until people ask for it").
  The wrong-piece hint ("I would also leave this out for now"). A counter of the
  remaining free puzzles and the motif shown after solving, because both need the
  server to return new information.
- **Felix's reason:** "So let's just focus on tactics, no more puzzle modes, but make
  these really well so that the user is really inclined to check chess riddle out."
  On the timer: "I think the timer is something valuable and easy to build." On the
  keys: "I would use the same keyboards that we use in the browser."
- **Date:** 2026-11-10. Technical record: `d-20261110-08`.

## 2026-11-10 — Arrow down at a line end stays at its own fork

- **Question:** Where does arrow down go at the end of a line, so that variations can
  be walked from the board alone, without reading the notation?
- **Choice:** At the end of a variation, arrow down goes to the next sibling variation
  of the same fork. After the last sibling it goes to the main move those variations
  are alternatives to. At the end of the main line it does nothing. Inside a line it
  still jumps to the line's end, and the variation selector stays the way into a
  variation.
- **Ruled out:** Walking variation starts in notation order (the earlier behaviour):
  the end of a nested variation jumped to an unrelated variation further down.
  Arrow down inside a line entering the next variation below: it only works when the
  notation shows that a variation exists. Landing on the move after the main move:
  the main move itself is never shown as its own step.
- **Felix's reason:** "I don't want to look at the right side. I just want to look at
  the board and then navigate through it." On landing on the main move: "that would
  skip a move which is not ideal", and, although arrow down then jumps up in the
  notation, "logically it's still the best solution".
- **Date:** 2026-11-10.

## 2026-11-10 — Library rows: selected beats hover, a folder is highlighted only while open

- **Question:** How do Library file rows show hover and selection? Felix saw the selected
  fill only after the pointer left the row, and a folder stayed dark after he closed it.
- **Choice:** The selected look shows immediately on click, also while the pointer is on
  the row. Selected is a soft gold tint with the gold bar, not the darker fill. Hover is
  slightly stronger. A folder is not highlighted once it is closed.
- **Agent adaptation, not Felix's wording:** Felix approved "folders no longer get
  selected by clicking". The build found that Create file and Create folder create
  inside the selected folder, so dropping folder selection would have removed that
  route. Implemented instead: opening a folder selects it, closing it (or a folder
  above it) clears that selection. Reversal: make `toggleDirectory` in
  `src/components/files/DirectoryTree.tsx` stop calling `setSelectedFile`, and give
  Create file/folder another way to target a folder.
- **Ruled out:** Keeping the selection on a closed folder: it reads as "still open".
- **Felix's reason:** "when I then close it again it stays highlighted in dark. This is
  I think a bit strange because I no longer opened it so this should no longer be
  highlighted." On the recommendation: "Do everything as you recommend."
- **Date:** 2026-11-10.

## 2026-11-10 — File tabs show the current chapter

- **Question:** When a file contains several chapters, should the tab name follow the
  chapter currently shown, and where should the file name appear?
- **Choice:** Chapter name in the tab, file › chapter in the tooltip. The tab name
  follows chapter switches and title edits. The Library chapter picker is also part
  of the agreed design.
- **Ruled out:** File name only.
- **Felix's reason:** "When I just show white moragambit then I have the same problem
  that I can't distinguish between different moragambit files". Also: "The chapter
  picker should definitely be part of it."
- **Date:** 2026-11-10.

## 2026-11-20 — Which upstream En Croissant 0.16 features Studio adopts

- **Question:** Upstream shipped 96 commits since the fork point. Which of its
  user-visible features does Studio take, in what form, and which does it leave out?
- **Choice:** Adopt four: the material display can be switched off; a "Default panel"
  setting chooses the side panel a board opens on (default Info, repertoires still
  open Practice only on request); the analysis-panel control for the engine's Threads
  option is called "CPU threads" like the Engines page; two humans playing on one
  board get a takeback, and deleting the last move of such a game acts as a takeback.
  All four shipped on 2026-11-20. Deleting any other move while a game is running is
  not offered, because the game's moves belong to the backend. The agent applied the
  same rule to games against an engine, where deleting the last move runs the
  existing engine takeback; Felix was told and can restrict it to two humans.
  Upstream's hide toggles for the sidebar and tab bar are not adopted as
  such: Felix chose a one-row navigation redesign instead, which is being planned in
  its own run and gets its own entry once he has picked a variant.
- **Ruled out:** Long algebraic notation; engine Elo in the PGN headers of engine
  games; the colour square beside "White/Black to move" in puzzles; the Kiwen Suwi
  piece set and the blue4 board. The database game preview keeps opening on the
  starting position, with no setting for it.
- **Felix's reason:** Material: "Yes, adopt this." Default panel: "Yes, adopt this as
  a setting. Seems sensible." Threads: "Number of threads, yes, also adopt." Takeback:
  "adopt this", and on deleting the last move: "Act as a take back. Yes, I'm fine
  with it." Long algebraic notation: "I don't even know what this is, so maybe…
  we can just skip it." Engine Elo: "I don't understand the clear benefit behind
  this, so maybe we can just skip the engine ELO." Preview: "I would definitely keep
  it on the starting position". The agent recommended against a setting for the
  preview (no evidence of demand, "go to end" is one click away) and Felix did not
  ask for one.
- **Findings:** f-20261120-03 to f-20261120-06 are the upstream bug fixes taken in
  the same run; they needed no product decision.
- **Later state (noted 2026-11-26):** the one-row navigation got its own entry, "2026-11-20 —
  One navigation row replaces the title row, the tab row and the rail" (variant B).
- **Date:** 2026-11-20.

## 2026-11-20 — One navigation row replaces the title row, the tab row and the rail

- **Question:** The title row, the tab row and the left rail each take space while
  showing little. How should navigation be arranged?
- **Choice:** One row at the top of the window.
  - The title row, the tab row and the left rail merge into one row. No hide toggle
    and no window per game.
  - Tabs look like browser tabs on a tinted bar, and the current one merges into the
    page (variant B of the three rendered mockups).
  - Every tab carries its own close X. The separate close button at the right edge
    goes.
  - The "..." button next to the tabs goes. Its actions stay on the tab's right-click
    menu.
  - File, View and Help collapse into one menu button. Settings, Accounts and Engines
    move into it as entries that open their own pages.
  - The Board icon of the rail disappears because the tabs are the boards. Library is
    the only destination left in the row, shown with its label as the pinned first
    tab.
  - Send feedback stays one click away: a small labelled "Feedback" button at the
    right end of the row, before the window buttons, in addition to its menu entry.
- **Agent proposals Felix confirmed, not his wording** (asked as four details, answered
  "yes to all"):
  - Reload, Clear saved data and Open logs move into a new Advanced section of
    Settings.
  - On the Settings, Accounts and Engines pages the page appears in the row as a
    temporary item with its own X. Closing it returns to the tab the user came from.
  - A button lists every open tab when the tabs overflow.
  - F2 renames a tab.
- **Shown on the mockup sheets of the options he chose, not confirmed item by item:**
  - The menu holds New tab, Open file, Save, Save to file or database, Accounts,
    Engines, Settings, Fullscreen, Send feedback, About and Exit.
  - With many tabs open, tabs shrink to a minimum width and then the strip scrolls.
    Only the current tab keeps its X then; the others show it on hover.
- **Supersedes in part:** the 2026-10-04 entry "One Library with linked collections"
  places Library as a sidebar entry. Library stays the one entry for files and
  databases; its place becomes the first tab of the row.
- **Ruled out:** A hide toggle for the bars. One window per game. Accounts and Engines
  as sections of the Settings page. Variant A (today's pill tabs in a strip) and
  variant C (flat labels with a gold line).
- **Felix's reason:** With one or two tabs open "the whole tab bar on top is wasted",
  the left bar has "only the four items on top", and in the header line "a lot of
  space is wasted". He uses the navigation a lot between files, but not while working
  inside one. The only things he uses all the time are board and library; accounts and
  engines are set up once and do not deserve a prominent spot. If feedback is hidden
  and a user has to click too much first, he might not send it. On the mockups and the
  proposals: "B Browser Taps, 2 menue entries, yes to all".
- **Superseded in part (2026-11-21):** Settings, Accounts and Engines no longer appear as a
  temporary item; they stay open as tabs until closed ("2026-11-21 — Accounts, Engines and
  Settings stay open as tabs until closed").
- **Later state (noted 2026-11-27):** the File menu item "Save to file or database" was renamed
  to "Save a copy…" ("2026-11-27 — Save-to of the current game updates it; copy is named a copy").
- **Later state (noted 2026-12-23):** View and Help are submenus of the menu button, and Coach left
  the menu ("2026-12-23 — The application menu groups View and Help").
- **Date:** 2026-11-20.

## 2026-11-21 — Accounts, Engines and Settings stay open as tabs until closed

- **Question:** The Accounts page appeared in the navigation row with its own X, but it
  vanished as soon as Felix switched to a board tab. Should it stay, and should users be
  able to pin Accounts or Engines to the header?
- **Choice:** Accounts, Engines and Settings open as tabs that stay until their X closes
  them. They sit at the front of the row, right after Library, in the order they were
  opened. Opening a page that is already open goes to its tab. Open page tabs come back
  with the board tabs. There is no pin setting.
- **Supersedes in part:** the 2026-11-20 entry's "temporary item with its own X. Closing
  it returns to the tab the user came from". Closing still returns there; leaving the
  page no longer closes it.
- **Felix's reason:** "when I then switch the tab, for example, to the next one, then it
  suddenly disappears. And this is of course very strange." On the proposal (agent's,
  confirmed): "Yes, let's put them at the front. And alright, let's do what you suggest
  first, only making them as tabs but without the setting or without the option to fix
  them, as you recommend."
- **Date:** 2026-11-21.

## 2026-11-21 — The last tab can be closed; the Library takes its place

- **Question:** Closing the only open tab brought a fresh New Tab straight back, so the
  last tab could never be closed. Should a closed last tab stay closed?
- **Choice:** Yes. The workspace may hold no tabs. With none open, the board view sends
  the user to the Library, right after the last close and when the app opens with a
  restored empty workspace. "+" and the New Tab hotkey open a fresh tab. A first start
  without a saved workspace still opens one New Tab.
- **Reason:** Felix reported that the closed tab "disappears for a fraction of a second
  and then opens again" and approved this recommendation: the Library is now its own
  page in the navigation row, so an empty tab row has a clear place to go.
- **Date:** 2026-11-21.

## 2026-11-22 — The analysis board can show its panels beside the notation

- **Question:** A user asked for Annotate next to the notation instead of above it, with
  the Database on top across both. Should the analysis board offer that, for which
  boards, and what happens in a narrow window?
- **Choice:** A switch in Settings, Board: "Panels beside the notation", off by default.
  On, the analysis board shows its tab panels (Practice, Analysis, Database, Annotate,
  Info) to the right of the notation. What is pinned "Above the tabs" (the Database
  strip, the engine bar) then spans the notation and the panels, and that place is named
  "Above the notation and tabs" there. Play, puzzle and ChessRiddle training tabs keep
  their layout. In a window too narrow for board, notation and panels the panels show
  above the notation again; the choice is kept and returns with the room.
- **Agent proposals Felix confirmed, not his wording** (scope, default, the narrow-window
  fallback and the label, presented as four decisions): "Yes, I like all your decisions."
- **Not confirmed item by item:** In this arrangement a divider stops where board,
  notation or panels would get narrower than the 20rem the narrow-window rule already
  uses. The arrangement has its own divider positions; the panels-above layout keeps its.
- **Felix's reason:** "I think it makes quite a lot of sense because the notation doesn't
  need to be that wide and the annotate is more compact and better visualized on the
  right side next to the moves."
- **Date:** 2026-11-22.
- **Superseded (2026-11-25):** the switch "Panels beside the notation" is replaced by dragging
  areas into place on the analysis board, and the place "Above the notation and tabs" is gone
  (the engine bar's "Above the tabs" is the top of the tab strip area); see "2026-11-25 — The
  analysis board is arranged by dragging; the Assistant gets a draggable width", Felix's answer 1.
  A beside arrangement a user had is carried over.

## 2026-11-22 — Game report: marks option, backward analysis, saved-only numbers, Lichess-style accuracy, key moments

- **Question:** The game-report plan (`tasks/plans/2026-11-22-game-report-improvements.md`)
  presented five changes to what the user sees beyond repairing defects, each with a
  recommendation.
- **Choice:** All five as recommended.
  - **P1:** A "Mark moves" option, on by default. When on, a report replaces the existing
    `??`, `?`, `?!`, `!`, `!!`, `!?` on the main line (one undo brings them back); when off,
    a report writes evaluations only.
  - **P2:** The "Reversed analysis" option is removed; a report always analyses from the
    last move backwards.
  - **P3:** Accuracy and ACPL ignore the live engine and use saved evaluations only.
  - **P4:** Game accuracy per side is the mean of a volatility-weighted mean and the
    harmonic mean, as on Lichess.
  - **P5:** A "Key moments" list on the Report tab shows the marked mainline moves.
- **Reasons (the plan's, confirmed by Felix):** P1: a re-run must not leave the previous
  report's marks behind, and a user with hand-made marks needs a way to keep them. P2:
  backwards is the better technique (the engine's hash carries over from later positions)
  and the option means nothing to a club player. P3: today the numbers drift while
  browsing with the engine on. P4: one disastrous move in an otherwise clean game no
  longer halves the number, and users compare with Lichess. P5: today the only way to see
  the mistakes is to click the count buttons one move at a time.
- **How Felix decided:** by sending the handover prompt with the decision line "P1 yes,
  P2 yes, P3 yes, P4 yes, P5 yes".
- **Findings:** none; the plan is the record. Related known limit: `f-20261122-04`.
- **Date:** 2026-11-22.

## 2026-11-22 — An opponent's online accounts are linked on the database player

- **Question:** When preparing against an opponent found in a reference database, can their
  Lichess and Chess.com games be added, where do those accounts live, and how are the online
  games shown next to the over-the-board games?
- **Choice:**
  - The accounts are linked on the database player's card, not on the Accounts page. An
    account is added by site and username; the site's answer (spelling, title, real name,
    country, rated games) is shown for confirmation before it is linked. Neither site offers
    a search by real name, so the username has to be known.
  - Period and time controls are chosen before the download. Default: the last three years,
    every time control except bullet. Only rated standard chess is downloaded.
  - The Lichess download needs no login of the opponent: it uses the user's own Lichess login
    when there is one and runs anonymously otherwise.
  - Lichess and Chess.com games of one opponent are kept together as that opponent's online
    games, apart from the over-the-board games.
  - No merged opening tree. "Prepare on board" opens the board with two columns: the
    database the player was found in, and the online games. Both follow the moves on the
    board; colour, dates, result, Elo and the fast-events switch are shared.
  - Removing the online games keeps the usernames on the player. A separate "Unlink
    accounts" forgets them. The link is stored by the player's name, so it survives a
    replaced reference database.
  - Suggestions for titled players' handles and a search by name are left out for now.
  - Requests to Lichess and Chess.com carry a contact address, the one published on the
    ChessRiddle site.
- **Felix's reasons:**
  - Where the accounts live: "the accounts page, I consider it more for my own accounts and
    for my analysis. And the other players that I look forward to prepare against, I just
    need them once in combination with their saved games in the database. And then I don't
    need them any longer because I just play them once."
  - Two columns instead of a merged tree: "it would even be interesting to see them all side
    by side. For example, like I currently … show two databases … So separate for over the
    board and for online. Because that would always give a clear distinction. And I could
    just … click through the moves and there's no need in merging". This replaced his
    earlier wish for a filter "to turn the only over-the-board or only online games".
  - One online column for both sites: "I think it's sensible to merge the Chess.com and the
    Leechess online games because as you say they are both online games … and separate them
    from the over the board games."
  - Period and time controls: "choosing period and time control is also sensible."
  - Titled players: "let's leave title players out for now."
  - Contact address: "of course, I can include my contact address to the chest.com.
    reqests" and "My business address is the same as my private address, so just take it
    from the chess riddle page."
- **Agent proposals Felix confirmed, not his wording:** removing the games keeps the
  username and unlinking is separate ("Yes, point three as well"); the default filter, the
  confirmation by profile, the download without the opponent's login and rated standard
  chess only (confirmed with "as you recommend" on the summary).
- **Not confirmed item by item:** the opponent's online games are an ordinary database and
  appear in the Library while they exist. The opening tree on the card itself stays
  over-the-board only; the two columns are the board's. An account that cannot be found
  stops the whole download instead of being skipped, so a mistyped username is noticed.
- **Finding filed on the way:** f-20261122-03 (a Lichess account added without login on the
  Accounts page can never download its games).
- **Later state (noted 2026-11-26):** "Prepare on board" now builds on the user's repertoire
  and can show up to three columns, the reference database and Lichess included ("2026-11-24 —
  Opponent preparation against the user's own repertoire, without AI" and "2026-11-25 — Lichess
  All and Lichess Masters are normal sources of the board's Database panel").
  The opening tree on the card itself also shows an Online section beside Over the board when
  online games are linked (`src/components/databases/PlayerOpeningTree.tsx`), so it is no longer
  over-the-board only.
- **Date:** 2026-11-22.

## 2026-11-24 — Transposition markers span all chapters of a file up to a limit and switch chapter in the same tab

- **Question:** When a move reaches a position that exists in another chapter of the same PGN
  file, how should the notation mark it, which files should be indexed, and what should clicking
  the marker do?
- **Choice:**
  - Every multi-chapter file up to a size limit is indexed per verified revision (`"All files up
    to a limit"`), not repertoire files only. Files exceeding the chapter, byte, or position limit
    are skipped silently, keeping in-chapter markers only.
  - The marker keeps the Merge icon with no text in the notation or PGN. An in-chapter target
    keeps the `Transposition` label; a target in another chapter names that chapter in its
    accessible label (`Transposition in <chapter>`).
  - Clicking a marker targeting another chapter switches the chapter in the same tab (`"Switch
    chapter in same tab"`) and lands the cursor on the matching position; unsaved changes follow
    the normal chapter-switch confirmation prompt.
  - Occurrences reached by the same moves from the same starting position in another chapter are
    not marked as transpositions, so shared opening moves across chapters stay unmarked.
  - If the target chapter or position is gone when clicked (before the revision poll retires the
    stale index), nothing is switched and an error notice tells the user that the position is no
    longer in that chapter.
- **Agent proposals Felix confirmed, not his wording:**
  - Confirmed in Felix's handover on 2026-11-24: `"The three agent proposals (shared opening
    moves are no transposition, the silent limit, the \"position is no longer in that chapter\"
    notice) are confirmed unless struck here: none struck."`
- **Ruled out:** Adding text markers in the notation or PGN. Limiting the check to repertoire files.
  Opening the target chapter in a new tab instead of switching in the same tab. Marking shared
  opening move orders as transpositions.
- **Felix's reason:** For the icon-only presentation: `"The icon is fine. I don't need a text for
  this."` For file scope and click behaviour: `"All files up to a limit"` and `"Switch chapter in
  same tab"`. Builds on the in-chapter transposition precedent (`d-20261124-06`).
- **Date:** 2026-11-24.

## 2026-11-24 — Opponent preparation against the user's own repertoire, without AI

- **Question:** How should Studio help prepare against an opponent: with AI, with a generated
  preparation file, or with the user's own repertoire files? Which games count, how is recency
  handled, do the training answers count for the normal schedule, where does it live, and should
  the preparation board also show the general database?
- **Choice:**
  - No AI in this step: "we keep AI for later as a second step."
  - The user's own repertoire files, with the irrelevant lines collapsed, instead of a generated
    file: "using my own files also is very good, because I might be tempted to look at some other
    lines. […] So it's definitely better, as you suggest, to use the normal files. […] We can just
    collapse all the lines that are irrelevant."
  - Recency through the period control, 3 years by default: "And yes, recency is also good."
  - Games used: a switch "Over the board | Online | Both", starting on Over the board (answer
    "Switch, 3 ways").
  - Answers in "Train these lines" reschedule the cards like any practice (answer "Yes, counts").
  - Place: a new fourth tab "Preparation" on the database player's card (answer "New tab
    \"Preparation\"").
  - The general database shown in addition on the board that "Prepare on board" opens, from a
    user's feedback Felix forwarded: "Ich vermisse im Vorbereitungsfenster die Möglichkeit die
    normale Datenbank zusätzlich anzuzeigen, dass ich nicht nur sehe, was er OTB macht und was er
    online macht, sondern auch was die häufigsten Züge sind. […] Can we implement this in the
    same run?"
- **Agent proposals Felix confirmed, not his wording:** the whole recommendation ("Yes, that
  sounds very good, everything."): lines ranked by how often this opponent reached them, a list of
  gaps (his moves the repertoire does not cover), positions compared instead of move orders,
  opening a line in the user's file, a training run limited to these positions, and finding
  online accounts kept manual.
- **Ruled out:** an AI summary in this step; a generated preparation file or a bare pointer to a
  file; finding online accounts by name.
- **Felix's reason:** "I don't want to review all of my files for a certain variation but only the
  moves he plays. So It's not enough to just point me to one of my opening files, because they
  have a lot of different variations in it."
- **Agent decisions of the plan:** d-20261124-24 to d-20261124-34. "Vorbereitungsfenster" is read
  as the board "Prepare on board" opens (plan "Risks / open questions").
- **Date:** 2026-11-24.

## 2026-11-24 — Library files sync one-way to the private Library on the ChessRiddle website

- **Question:** How do Studio's PGN files reach the private Library on the ChessRiddle website,
  so that nobody has to upload PGN files by hand?
- **Choice:** Felix's decisions, relayed on 2026-11-24 in a handover brief written in a
  chess-tactics-app chat (the brief's summary wording, not verbatim quotes):
  - Sync is one-way, from Studio to the website. The website Library only reads files and never
    writes back.
  - The Library gets one "Sync with ChessRiddle" action, available once the ChessRiddle account is
    connected.
  - Every PGN file is selected by default, including files created later. Single files can be
    deselected.
  - After sync is turned on, saving a selected file updates its website copy automatically. A
    manual "sync now" stays available.
  - Only PGN files sync (repertoires, annotated games). Game databases (downloaded Lichess and
    Chess.com histories) do not.
- **Answers Felix picked from agent-proposed options on 2026-11-24 (option labels, not his
  wording):**
  - `"Yes, remove it"`: a synced file that is deselected, moved to the trash or removed from the
    Library folder is removed from the website. Restoring or reselecting it uploads it again.
    Files uploaded by hand on the website are never touched.
  - `"Marked, delete only"`: on the website a synced file is labelled "Synced from ChessRiddle
    Studio", cannot be replaced or edited there, and can be deleted with a note that it comes back
    at the next sync unless it is deselected in Studio.
  - `"Ask: keep or remove"`: turning sync off asks whether the synced files stay on the website or
    are removed, with "keep" preselected.
- **Agent decisions inside that frame, not Felix's wording:** a file over the website's limits is
  shown per file with its reason and never fails silently. A changed Library folder pauses sync
  and offers only turning it off. Sync belongs to the connected ChessRiddle account; another
  account starts with sync off.
- **Ruled out:** two-way sync. Syncing game databases. Changing or deleting files that were
  uploaded on the website by hand.
- **Felix's reason:** from the brief: "so nobody has to upload PGNs by hand".
- **Technical record:** `d-20261124-23` and `d-20261125-05` in `tasks/decisions.md`; the website's half is
  `p-20261124-01`, `d-20261124-14` and `d-20261125-01` in the ChessRiddle repository.
- **Date:** 2026-11-24.
- **Superseded in part (2026-12-07):** sync also brings files and newer versions from the website to this computer, see "Library sync on several devices (feedback sheet row 50)". "One-way" and "Ruled out: two-way sync" no longer hold; the website still only reads.

## 2026-11-25 — Minimum games in the Preparation tab and an entry for online-only opponents

- **Question:** The two points the opponent preparation plan left open: should the Preparation
  tab get a minimum number of games per line, and how does a user prepare against an opponent who
  has only an online account and no game in a database?
- **Choice:** Felix ordered both as recommended: "Do all of those now. Full auto execute
  anti-gravity. Everything that you think needs to be built, build this now. You can build one
  after the other, but don't stop when the first one is done. Just build everything."
- **Agent proposals Felix confirmed, not his wording:**
  - A "Minimum games" choice with 1, 2, 3 and 5, starting at 1, which limits the lines, the gaps,
    the folding in the opened file and the training run together. Rejected: a minimum that adapts
    to the number of games.
  - An "Online opponent" entry: choose Lichess or Chess.com, type the username, the games are
    downloaded the way the player card downloads them today, and the opponent's card opens with
    its Preparation tab. Finding accounts by a person's name stays out (his decision of
    2026-11-22).
- **Date:** 2026-11-25.

## 2026-11-25 — Lichess All and Lichess Masters are normal sources of the board's Database panel

- **Question:** A friend asked to see his Mega database on the left and the Lichess database on
  the right without downloading Lichess. Felix: "So is there a way to include leaches? Maybe to
  include it into one of the databases that are already open." Should Lichess become a source in
  the same drop-downs as the local databases, and what happens to the Local / Lichess All /
  Lichess Masters switch and to the column limits?
- **Choice:** Felix accepted the recommendation: Lichess All and Lichess Masters appear in the
  database drop-down and in the "+ Compare" menu, in an "Online" group below the local databases;
  each Lichess column has its own filter button with the existing Lichess filters; the
  preparation board can show Lichess as a further column. His words: "And yes, let's go with your
  approach above to not download leeches." and, to the two open questions, "Both questions go
  with your recommendation." That means:
  - The Local / Lichess All / Lichess Masters switch is removed entirely, not kept as a shortcut.
  - At most two columns on a normal board and three on the preparation board.
- **Agent proposals Felix confirmed, not his wording:**
  - The starred "Reference database" in the Library stays a local database; picking Lichess as
    the first source is a choice of the board tab, exactly as the switch is today.
  - Lichess is not offered as a download.
  - The limits he was told: a Lichess column needs a signed-in Lichess account and shows the
    sign-in hint without one while the other columns keep working; Lichess returns only its most
    common moves, so a rare move shows "–" in the Lichess column while the total stays correct;
    the Games view gets only a handful of top and recent games from Lichess; a partial position
    search has no Lichess answer.
- **Consequences recorded as agent decisions d-20261125-24 to d-20261125-36 (tasks/decisions.md):** Lichess alone on
  a preparation board is no longer possible, there it is a further column; a failed Lichess
  request is not retried by itself, moving to another position asks again; a column that cannot
  answer shows empty cells instead of dashes.
- **Date:** 2026-11-25.

## 2026-11-25 — Importing a game from a scoresheet photo

- **Question:** How should a user with an AI connection turn a photo of a handwritten scoresheet
  into a game, and which product points of the reviewed plan
  (`tasks/plans/2026-11-24-scoresheet-photo-import.md`) apply?
- **Choice:** Felix, 2026-11-24: "yes the entry point is fine from photo Everything else as you
  recommend." A "From photo" option in the import dialog plus drag and drop and paste; the game
  opens as a new unsaved tab with the photo beside the board and unclear moves marked, and the
  user corrects and saves it into the file they choose; several photos per game; without an AI
  connection the option is shown with a hint to connect one; names, date, event and result are
  read from the sheet too. On 2026-11-25 he confirmed the plan's six product points by sending
  the build order ("P1 yes, P2 yes, P3 yes, P4 yes, P5 yes, P6 yes"):
  - **P1** "Continue with the rest of the sheet": after a stop or a corrected wrong move the
    sheet's own moves are put back. Reason in the plan: without it a wrong move in the middle
    means typing the rest of the game again.
  - **P2** Photos are kept in memory only: after a restart the game and its marks are back, the
    photo has to be loaded again.
  - **P3** Up to 4 photos per game; JPEG, PNG and WebP; no HEIC and no PDF.
  - **P4** Standard chess from the starting position only.
  - **P5** Dropping a photo works on the open "From photo" pane, not anywhere in the window.
  - **P6** The wording of the first-use notice: what is sent (the photos, with names and whatever
    else is written on the sheet) and to whom (the provider of the chosen connection), that
    photo metadata such as location is removed first, and that nothing else of the user's data
    goes with it.
- **Felix's reason:** from the original question: "I saw it in another app that they provide this
  feature to directly upload a photo of your notation and then it gets converted into a file".
- **Technical record:** `d-20261125-40` to `d-20261125-49` (DA1 to DA10 of the plan) and the
  bundle decisions `d-20261125-37` to `d-20261125-39` and `d-20261125-50` in `tasks/decisions.md`; the privacy text is
  ChessRiddle commit `7757a40b7`.
- **Date:** 2026-11-25.
- **Later state (noted 2026-11-27):** P2 no longer holds: scoresheet photos persist with the
  game (`d-20261126-34`). P3: PDF scoresheet pages are in scope; Felix ordered PDF support on
  2026-11-26 (`d-20261127-01`). HEIC remains out.

## 2026-11-25 — The analysis board is arranged by dragging; the Assistant gets a draggable width

- **Question:** Felix: "do you think it's worth building the whole new architecture now with the
  movable windows? or even to show those windows and to extract them maybe so that a user with
  two screens can set them on two, for example two different monitors, or is this too much and
  not something for the first session?" He also said the Assistant "currently always sits on the
  whole right side of the board. takes a lot of space which is not ideal in my estimation."
- **Choice:** One drag-to-arrange mechanism inside the analysis board: the panels Analysis,
  Database, Annotate, Coach and Info can be taken out of the tab strip and placed left, right,
  above or below another area with a preview; the notation and the tab strip move the same way;
  "Return to the tabs" and "Reset layout". The Assistant stays docked and gets a draggable,
  remembered width. Felix ordered the plan ("Make a plan for both of those and review the plan
  with anti-gravity.") and chose, by question dialog:
  1. "Replace both (Recommended)": dragging replaces the Database "Pin" menu and the Settings
     switch "Panels beside the notation" (his 2026-11-22 decision, superseded). "One way to
     arrange things. A pinned Database and a beside arrangement are carried over automatically.
     Two small losses: a dragged Database strip height resets once, and an engine bar pinned
     across notation and tabs then sits above the tabs only."
  2. "Keep it as it is (Recommended)": the compact engine bar keeps its position menu (above
     tabs, above or below notation, below board); the full Analysis panel becomes draggable like
     every other panel.
  3. "Analysis board only (Recommended)": play, puzzle and ChessRiddle training boards keep their
     layout with movable dividers.
- **Agent proposals Felix confirmed by ordering the build, not his wording:** tabs stay the
  default so a new user sees the simple screen; no free-floating windows; "Second monitor: not
  now."; the Assistant stays docked because it must stay visible while it takes the user to a
  setting.
- **Consequences told to Felix:** the Assistant's narrowest width is 20rem; an arrangement that no
  longer fits the window (for example after opening the Assistant) shows the plain tab layout
  until there is room again.
- **Technical record:** the plan's agent decisions 1 to 13 as `d-20261125-53` to
  `d-20261125-65`, and the Photo tab staying in the tab strip as `d-20261125-66`, in
  `tasks/decisions.md`; plan `tasks/plans/2026-11-25-board-layout-arrange.md`.
- **Date:** 2026-11-25.
- **Later state (noted 2026-11-27):** Photo joins the arranged analysis-board areas;
  `d-20261126-36` supersedes `d-20261125-66`.

## 2026-11-27 — Settings remembers its view while its tab stays open

- **Question:** Switching from Settings to another tab and clicking the still-open Settings tab
  reset Settings to Board at the top. Should Settings remember where the user left off, and what
  should reset it?
- **Choice:** While the Settings tab stays open in this run, switching to another tab (a board or
  Library) and returning to Settings restores the same category, search query, and scroll offset.
  Closing the Settings tab with its X and opening Settings again starts at Board with an empty
  search at the top. Restarting the app (even when the Settings tab comes back with
  restore-open-tabs) starts at Board. A deep link from the Assistant, Guide, Coach, or photo import
  wins over the remembered view. Highlight is one-shot and is not restored.
- **Felix's reason:** Agreed lifetimes on 2026-11-27: switching away from Settings and back to the
  still-open Settings tab must remember the place he left; closing the tab and opening Settings
  again starts at Board. He accepted putting category and search on the Settings URL so the
  existing in-run page-tab last-location path restores them, matching Engines' `selected` search
  param.
- **Technical record:** plan `tasks/plans/2026-11-27-settings-view-restore.md` and `d-20261127-06`
  in `tasks/decisions.md` (alongside `d-20261121-02`).
- **Date:** 2026-11-27.

## 2026-11-27 — Game review works without AI; Coach Explain is hidden without a connection

- **Question:** How should AI explanations relate to the redesigned Game Review page, and should the "Explain" action on mistake moments appear when no AI connection is configured?
- **Choice:** The Game Review works completely without AI as an engine-based review. An "Explain" action on `?!`, `?`, and `??` key moments opens Coach with a question about that moment and is hidden when no AI connection is configured.
- **Ruled out:** Making AI part of generating the report itself, or showing a disabled or upsell "Explain" button without an AI connection.
- **Felix's reason:** The agent recommended "the report works completely without AI, and AI is an optional layer on top that only explains"; Felix chose "Yes, hidden without a connection" for Explain.
- **Technical record:** agent decisions D1–D8 in
  `tasks/decisions.md`; plan `tasks/plans/2026-11-27-game-review.md`.
- **Date:** 2026-11-27.

## 2026-11-27 — Game review scope: step one plus an informational repertoire note only

- **Question:** Should the Game Review include follow-up repertoire workflows, personal puzzle decks, or cross-game insights right away, or stay focused on single-game review with an informational repertoire comparison?
- **Choice:** Step one (single-game guided review) plus an informational note showing where the game left the user's repertoire or how far it followed it, with no follow-up workflows or personal puzzles.
- **Ruled out:** Follow-up repertoire editing or training flows, personal mistake puzzle decks ("step 2"), and cross-game insights ("step 3").
- **Felix's reason:** "I only want step one for now. Maybe the only thing you could mark is where the repertoire was left, because this is an important information. … this should just be an information here without any follow-up any without any personal puzzles and stuff like this"
- **Date:** 2026-11-27.

## 2026-11-27 — Repertoire note covers the user's side only

- **Question:** When comparing the game to the user's repertoire files, should the review show repertoire notes for both players or only for the user's side?
- **Choice:** Only the user's side (matched by player name against connected Lichess, Chess.com, or alias accounts; falling back to the side at the bottom of the board when neither or both match).
- **Ruled out:** Checking repertoire notes for both White and Black.
- **Felix's reason:** "Only my side"
- **Date:** 2026-11-27.

## 2026-11-27 — Time-per-move strip and time-trouble tag included

- **Question:** Should Game Review show a time-per-move strip under the chart, a "time trouble" tag on key moments, neither, or both?
- **Choice:** Both: a time-per-move strip under the chart (when at least half the moves have clock times) and a "Time trouble" tag on key moments played in time trouble.
- **Ruled out:** Leaving out either the time strip or the time-trouble tag.
- **Felix's reason:** "Yes, both"
- **Date:** 2026-11-27.

## 2026-11-27 — No live fill-in while the report analysis runs

- **Question:** Should the chart and key moments fill in live while the engine analysis is still running, or appear only once the finished report is applied?
- **Choice:** Leave live fill-in out; show progress while the report runs and render the finished review once complete.
- **Ruled out:** Streaming partial chart points and key moments into the review page during analysis.
- **Felix's reason:** "Leave it out"
- **Date:** 2026-11-27.

## 2026-11-27 — Skip a separate mockup and judge the built page directly

- **Question:** Should a mockup be built and reviewed before implementing the Game Review redesign, or should the redesign be built directly from the reviewed plan?
- **Choice:** Build the page directly without a separate mockup first, and evaluate the finished page in practice afterwards.
- **Ruled out:** Creating a standalone UI mockup before implementation.
- **Felix's reason:** "I'm not sure if it's worth it because maybe it's better to just build it and then in the end I can still correct it when I see how it works in practice."
- **Date:** 2026-11-27.

## 2026-11-27 — Unified panel headers and collapsible Database games region

- **Question:** How should analysis-board panel windows lay out their headers, where should Database's settings gear live, and how should users give move statistics more height?
- **Choice:** Every analysis-board panel window uses one shared `PanelHeader` component:
  - Database puts its settings gear and a new games-region collapse control on the first header line via a `PanelArea` chrome slot when shown as a tile, and keeps both icons on its top control row when shown inside the tab strip. Position/Compare/AddColumn stay as a left-packed cluster above `.sources`, never inside the multi-source column alignment grid.
  - The Database matching-games region can be collapsed so move statistics use the full panel height, remembered app-wide (`explorer-games-collapsed`, default expanded, hydrated before first paint) without rewriting the saved split height. Partial search always keeps the games list visible.
  - Engine (`BestMoves`) joins `PanelHeader` in this run's second phase (`d-20261127-28`).
- **Ruled out:** Leaving Database's gear on a sparse second line under the tile header, hiding only the Notation column, restoring the old Statistics/Games switch, or adding a Settings-page toggle for the games list.
- **Felix's reason:** Database was inconsistent with Engine and Notation, leaving empty space on the top header line; he asked for one central header component reused across panel windows, putting settings and header options on the first line, and collapsing the whole games region so move statistics can use the full height ("Yes, I think it's sensible to unify all of this. And then also make the changes to the database window that we talked about before.").
- **Technical record:** `d-20261127-26`, `d-20261127-27`, `d-20261127-28`, and `d-20261127-30` in `tasks/decisions.md`; plan `tasks/plans/2026-11-27-panel-header-unify.md`.
- **Date:** 2026-11-27.

## 2026-11-27 — Dark-mode notation marks stay ChessRiddle gold, not a picker

- **Question:** Should Dark mode let the user pick the accent colour, and the unfinished-variation dash, because the gold current-move wash is too quiet and the blue dashed open-variation mark does not fit?
- **Choice:** No picker. ChessRiddle gold stays the accent. Dark and Dim find the current move with a solid gold ring on the existing 10% fill. The unfinished-variation dash uses the warm brown `chart-4` token instead of the info blue, still distinct from gold so a move that is both current and unfinished stays readable.
- **Ruled out:** A user-facing accent picker, a second colour control for open variations, painting the dash in gold, and raising the current-move fill (annotation text would fall below 4.5:1).
- **Felix's reason:** He called a picker a nice-to-have and chose option A (fix the defaults) after Grok and Antigravity agreed that the demand is the two marks being hard to see, which a better default answers for every dark-mode user.
- **Technical record:** `d-20261127-32`.
- **Date:** 2026-11-27.

## 2026-11-27 — Save-to of the current game updates it; copy is named a copy

- **Question:** Opening a database game, editing info, and using “In Datenbank speichern” produced a second identical game because autosave had already written the origin silently. Should that be fixed, and how, given a suggestion of an “Infos gespeichert” popup?
- **Choice:** Fix it. The copy action becomes “Save a copy…” / “Als Kopie speichern…” (keybind name “Save a copy” / “Als Kopie speichern”). Picking the current origin database or file in that dialog updates the existing game. File → Save stays in-place. Autosave stays on with silent success. A quiet Saved / Saving… state lives in the board chrome Save slot. FileFreshnessGate “Save my version as a new game” stays the explicit duplicate.
- **Ruled out:** A popup or toast on every autosave or header keystroke. A second “add as a new game” button inside the copy dialog.
- **Felix's reason:** User feedback described the duplicate-game trap. Felix: “Alright, do everything as you recommend.” The recommendation was the copy rename, same-origin in-place update, and quiet chrome indicator.
- **Technical record:** `d-20261127-33` through `d-20261127-37` in `tasks/decisions.md`; plan `tasks/plans/2026-11-27-save-copy-and-saved-indicator.md`.
- **Date:** 2026-11-27.

## 2026-11-27 — Library sync includes standalone game databases

- **Question:** How should standalone game databases (such as a personal game collection of ~150–200 games) sync to the private Library on the ChessRiddle website?
- **Choice:** Standalone game databases appear in the same "Sync with ChessRiddle" checkbox list as PGN files, with the same select/deselect and Turn on flow. Native code exports selected in-cap databases to PGN and uploads them as `kind=games` with no visible export step; huge databases stay local with the existing "Too many games" status. This supersedes the 2026-11-24 line that standalone game databases do not sync; downloaded Lichess and Chess.com histories (account-linked collections) stay excluded.
- **Agent decisions inside that frame (`full auto`, not Felix's wording):**
  - Databases that fail the cheap gate (over 5,000 games, over 5 MB, or empty) default to unselected so huge reference databases (such as Mega Database) do not raise Attention on every launch; the user may still tick them, in which case Attention is intended.
  - Additive `source` field on persisted sync entries with default `File` and no `STATE_VERSION` bump, so existing v1 sync state stays active across upgrade.
  - List only standalone databases under `active_database_root` (skip Collections indexes so account-linked histories are not duplicated).
  - No website API or privacy-text edit in this run (privacy already states Studio sends PGN; updating the stale website product line is a follow-up in `chess-tactics-app`).
- **Ruled out:** A separate export/convert UI step; syncing downloaded Lichess/Chess.com account histories or Collections indexes; two-way sync; bumping `STATE_VERSION`.
- **Felix's reason:** Users should tick databases in the same "Sync with ChessRiddle" dialog as repertoires, click sync, and be done, with huge databases staying local under the existing "too many games" status.
- **Technical record:** `d-20261128-01` to `d-20261128-04` in `tasks/decisions.md`; plan `tasks/plans/2026-11-27-library-sync-databases.md`.
- **Date:** 2026-11-27.
- **Superseded in part (2026-12-07):** "Ruled out: two-way sync" no longer holds, see "Library sync on several devices (feedback sheet row 50)".

## 2026-11-28 — Coach platform step 1 — own games, stored reviews and insights

- **Question:** How should the first step of the Coach platform identify the user's own games, review them, store those reviews, and present cross-game insights — including for users with no AI connection?
- **Choice:** Studio identifies the user's own games from connected accounts (`sessionsAtom`) plus hand-entered player names and marked sources (`ownGamesIdentityAtom`), reviews own games in the background one at a time using the user's local engine (on by default, 12-month window by default, visible status, pause/resume, and off-switch), keeps computed analyses and per-game summaries in a rebuildable private SQLite cache (`coach/reviews.db3`), shows cross-game insights (accuracy, mistakes by kind and phase, time management, and repertoire departures, requiring at least 5 matching reviewed games) and a list of the newest 50 reviewed games on a new pinned `/coach` page, and offers stored reviews in the Review panel on open without running the engine again or modifying user files/databases from the background. This step contains no AI and sends nothing off the computer.
- **Ruled out:** AI debriefs or step-2 notebook/plan features in this step; showing ratings, win rates, or game results on the Coach page; writing background reviews into user PGN files or databases automatically; requiring an AI connection for the Coach page or background review.
- **Felix's reason (MANDATE items 1–9 from the plan):**
  1. "I think about a very big new feature … My idea is to unify all chess training with AI into Studio. … the coach should really know my playing style. He should know my last games, he should know my mistakes, he should know my training plan and so on to analyze a game really well and to point me to certain things I want to improve. So I want to make this the platform, the overall platform for my AI training."
  2. Agent's proposal, which Felix accepted ("Yes, that sounds reasonable"): "**Facts are computed, not remembered** … 'Your time management improved' or 'you played this opening better in March' must come from numbers Studio calculated." and "**1. Stored game reviews and a player profile.** Game Review computes key moments, mistake types and time trouble only for the open game and stores nothing across games. A background queue reviews your own new games and saves the results. This also gives you the cross-game Insights postponed from Game Review, useful without any AI."
  3. Fast games: "for some short rapid games or blitz games, I just run the report to tell me where my biggest mistakes were. Here I don't do some in-depth analysis because it's not worth it" — and the agent's proposal inside the frame Felix accepted: "There is no debrief per game. The report runs automatically in the background and its results go into the computed profile. Where you left your repertoire is also marked without AI."
  4. Coach page: "a coach home, a dedicated coach page is definitely correct."
  5. Own games: "yes, my games. This is – I connect my account and I put my name in here. I have … a database called my games, but maybe other people don't have this, so it should work for all people."
  6. Working without an AI connection (Question 2 of 11): "As you recommend." (yes).
  7. Process before results (Question 9 of 11) — agent's proposal accepted by Felix ("As you recommend."): "the page leads with what you control … Ratings and results are not on the front. They appear in the monthly review … Game results stay visible in your databases as always."
  8. Process: "I want you to do everything autonomously and I don't need a switch. I just want everything to be installed and working here and then I can also change it later on. … decide everything that comes up on your own".
  9. Agent's decision announced to Felix before he left, not contradicted: "the automatic game analysis in the background: on by default, with a visible status and an off-switch".
- **Technical record:** agent decisions D1–D11 as `d-20261128-12` to `d-20261128-22`, bundle ceilings `d-20261128-09` to `d-20261128-11`, in `tasks/decisions.md`; plan `tasks/plans/2026-11-28-coach-1-own-games.md`.
- **Date:** 2026-11-28.

## 2026-11-28 — Coach: a connected account's games can be switched off as a source

- **Question:** Step 1 always included the games of a connected account in the background review (switch shown on, not usable). Should the user be able to leave an account out?
- **Choice:** Every source has a working switch. A connected account's games are on by default and the user can switch them off; the choice is remembered. A switched-off account is not reviewed and its stored reviews leave the insights, as for any source that is switched off. The same change lists each collection once, under the name the user gave it (the collection's search index was listed a second time under the name the file was created with), and no longer offers an opponent's downloaded online games as a source of own games.
- **Ruled out:** Disconnecting the account as the only way to leave its games out.
- **Felix's reason:** "why are the connected accounts, why can't I turn them off? Because I would like to turn my chess.com account off, because this is not a real, those are not serious games. I have this account connected, but I don't want it for the coach review and I can't turn it off currently." On the doubled rows: "Why does the coach show my LeadChess and myChess.com account twice? First with the name above and then with the number name. The name with the long numbers is the one that was set when it was created and then I renamed it. But it's still strange that this name appears here."
- **Date:** 2026-11-28.

## 2026-11-28 — Coach insights are shown as bars and marks, not as number tiles

- **Question:** The Insights card on the Coach page showed every value as a plain number tile. How should the same values be shown so they can be grasped without reading number by number?
- **Choice:** Felix ordered a visual presentation, with bars for the accuracy by game phase as his example. The design below is the agents' answer to that order (not Felix's wording); he judges the built page afterwards. The card keeps its filters, its values and its states and shows them as marks with the number small beside each one. Each game phase is one row with its accuracy as a bar on a 0–100 scale (the overall accuracy marked on it) and its mistakes per game as a bar on a shared scale; the phase with the lowest accuracy and the phase with the most mistakes stand out. Overall accuracy is the one headline figure, with a small line of the accuracy across the window's games. The six named mistake kinds are a bar list sorted by frequency, with "Other mistakes" apart as a plain figure. Changes against the previous games are an arrow with the amount, green for better and red for worse. Time management names how many games have clock times as its basis and shows the two time-trouble shares as meters. The repertoire list is set in columns. Accuracy bars are gold, bars for mistakes and time trouble are blue, and the trend line averages runs of consecutive games once a window has more than ten games.
- **Ruled out (agent decisions):** Removing any value shown before; a chart library; advice or judgement text beyond better and worse against the user's own earlier numbers; ratings, results or win rates (already ruled out for the Coach page in step 1).
- **Felix's reason:** "Can we somehow make this visually more appealing? This is just a big numbers which is very confusing. For example, for the accuracy, you could show some bars which indicate at one glance at what phase of the game I was better and were not mistakes. Just make this more beautiful. I don't want to read number by number. I want to have some visualization to grasp better what those numbers mean."
- **Date:** 2026-11-28.

## 2026-11-28 — Coach: the unmatched-games warning names the player and offers to add the name

- **Question:** A user types his name as "Felix Beck" while his database stores "Beck, Felix". The warning only said that 120 games did not match his names and that he should add a player name; it did not say which. How does the Coach page keep users out of that confusion?
- **Choice:** Both spellings of a name match ("Last, First" and "First Last", `85d537959`). The warning names the player who appears in most of the unmatched games of a source and offers to add that name with one click; with suggestions from several sources it offers at most two names. A name is suggested only when it appears in at least half of a source's unmatched games and in at least three of them, so a personal database names its owner and a reference database names nobody. A game in which both players carry one of the user's names is not counted as unmatched: no name the user could add would ever clear it.
- **Ruled out:** Leaving the warning as it was and explaining the exact-spelling rule in text only.
- **Felix's reason:** "I somehow want to make this clearer for users. Yes, either by suggesting it directly or by also allowing it in the order that I wrote my name or somehow telling that it has to match exactly the name I put in the leeches in the pgn files. something we have to do to avoid the confusion for users that they have the same problem that I just had."
- **Date:** 2026-11-28.

## 2026-11-28 — The user chooses which move marks a game review writes

- **Question:** A game review replaced every move-quality mark (!, ?, !!, ??, !?, ?!) on the main line with the engine's, including marks the user had set. Should it, and who decides?
- **Choice:** One stored choice with three options, valid for a report the user runs and for "Show the review from …" alike, set in Settings → Analysis & notation and in the report dialog (in place of the on/off switch for marks):
  - **Only moves I have not marked** (default): the review marks main-line moves that carry no move-quality mark; the user's own marks stay.
  - **All moves:** the earlier behaviour; the review sets every mark and replaces the user's.
  - **None:** the review writes no marks into the game.

  In all three the evaluations are still written. Comments, variations and other symbols (position assessments) are never touched; the engine's better lines and the novelty mark keep their own switches. A stored "on" becomes the default, a stored "off" becomes None.
- **Ruled out:** Keeping the on/off switch (all marks or none); always replacing the user's marks; never writing marks.
- **Felix's reason:** "I also am not fine with this, those marks by the engine anyway because the engine evaluates purely by numbers and for example when there is a forced checkmate or let's say a move that leads to a complicated position with plus 5 and I select a move that goes into a completely practical winning endgame with plus 3.5, then I get a notation like a question mark for this, which is completely inappropriate because it's a practical decision and a better practical one. … some users would say that they always want those marks because otherwise that's what they expect and what they know from chess.com and other platforms. So, maybe we should, this, it should be up to the user what to do here. Suppose for example I want to set those marks completely myself. I would set all of them and I don't want to have any added later on. But other people want it differently." On the three options and the default: "I like your decision and I would also make only moves I have not marked as default."
- **Agent decisions inside that frame (not Felix's wording):** a mark an earlier review wrote counts as the review's while the game stays open, so a later review replaces or removes it; once the user changes or removes it, it is the user's. Nothing is written into the PGN to remember this, so after a game is loaded from its file again every mark in it counts as the user's. The Review panel, the chart and the key moments read the marks in the game, as before.
- **Technical record:** `d-20261128-35` in `tasks/decisions.md`.
- **Date:** 2026-11-28.

## 2026-11-28 — Coach platform step 2a — the notebook

- **Question:** How should the Coach page's manual notebook structure principles, position lessons, and free notes, store and protect the user's writing, and connect with the analysis board — without AI yet?
- **Choice:** Add a Notebook section on `/coach` (`?section=notebook`) holding structured entries of three kinds (`principle`, `lesson`, `note`), starting completely empty with no built-in samples or training presets, working fully by hand without AI, and keeping all data on this computer (`coach/notebook.db3` in application data, separate from the rebuildable `reviews.db3` cache). Up to five principles can be put in focus (three recommended). Bodies use plain text with the Guide's light markup (paragraphs, `- ` and `1. ` lists, bold, italic, inline code). Entries can be grouped by a free label, searched, archived/restored, or permanently deleted. Lessons can carry a validated chess position, board orientation, and move line, can be saved straight from an analysis board's More menu without altering the game, and open back onto a new analysis tab. Studio takes an automatic daily backup before the first validated write of each day (keeping the newest seven), never deletes or overwrites a damaged file automatically (offering explicit "Restore the backup from <date>" and "Start an empty notebook" recovery that keep the damaged file as a separate copy), and exports the whole notebook as one Markdown document at any time.
- **Ruled out:** Unstructured rich-text documents; pre-populated principles, lessons, or groups; letting failure paths overwrite or remove `notebook.db3` automatically; requiring AI to use the notebook; mutating the open game when saving a lesson from the board; game notes/takeaways (step 2b), plan/session notes/reviews (step 2c), or Coach-authored entries (step 3).
- **Felix's reason (MANDATE items 1–8 from the plan, verbatim):**
  1. "What I imagine is to no longer keep everything into this Word document, which I don't review or is not very nice to review anyway, but I want to have all of this in a much better surface where the AI can immediately help me and guide me and I can talk to AI about this because currently I handle a lot of this was just growing over the years without a concept and a clear structure. So maybe there's a lot of room to improve and to keep a record like this inside Studio."
  2. Question 1 of 11, the form of the notebook — agent's text: "**Structured entries:** each entry has a kind (principle, lesson, game takeaway, plan item, session note, free note) and a few fixed fields, such as text, date, source, and a link to a game or position. Studio can then count, check and link them. … **I recommend structured entries**, with the free note as one of the kinds, so anything that does not fit still has a place." Felix: "As you recommend."
  3. Question 2 of 11 — agent's text: "everyone gets the notebook, the plan, the session notes and the reviews as plain forms they fill in by hand. Users with a connection get the Coach on top". Felix: "As you recommend."
  4. Question 5 of 11 — agent's text: "out of all your principles, about three are 'in focus' … You can change the focus yourself at any time". Felix: "As you recommend."
  5. Question 6 of 11, lessons with positions — Felix: "I think this is what many coaches recommend doing, to write down some positions and take some notes to them. So yeah, maybe we should include it." Agent's text, accepted: "New lessons will not have this problem, because you save them straight from a board in Studio with your note."
  6. Agent to Felix on his data, inside the frame he accepted: "Years of notes must not be locked in. … with an export to one document at any time."
  7. Felix on the platform: "I just want to offer the platform to do this", not "preset how you should train".
  8. Process: "I want you to do everything autonomously and I don't need a switch. … decide everything that comes up on your own".
- **Technical record:** agent decisions D1–D9 as `d-20261128-26` to `d-20261128-34` in `tasks/decisions.md`; plan `tasks/plans/2026-11-28-coach-2a-notebook.md`.

## 2026-11-28 — The arrow keys always step the game while a board is shown

- **Question:** A user reported: "Wenn ich den Tab in einem Brettfenster wechsel, zB von Analyse zu Kommentieren ist der Fokus nicht mehr auf dem Brett und ich kann mit den Pfeiltasten nicht mehr die Partie steuern, bis ich wieder aufs Brett klicke." The clicked control kept the keyboard, and the board itself used the arrow keys for a keyboard cursor that picked up and dropped pieces. Should keyboard-only piece moves on the board stay, and where does focus belong?
- **Choice:** Focus belongs to the board whenever a board tab is shown: after any click on a panel tab, button, slider, grip, divider or workspace tab, the arrow keys step the game without a click on the board. The board's keyboard cursor (arrow-key square selection, Space/Enter to pick up and drop) is removed; typed move input stays the keyboard way to enter a move. Text fields, dialogs, open menus and Tab-key navigation keep their keys.
- **Ruled out:** Keeping the board's keyboard cursor; keeping focus on the clicked control.
- **Felix's reason:** "I think we don't have to build it like this because no one would use a chess software and move pieces without a mouse. That's completely unrealistic in my estimation. So I think we can just... Yeah, the focus should always be when there is a board, it should be on the board because that's what the user expects and he wants to just be able to click in a new tab with the board." After the agent's recommendation (keyboard-only players use typed moves, as Lichess's accessibility mode does): "Alright, then let's build this."
- **Agent decisions inside that frame (not Felix's wording):** the board's hidden square description stays read-only for screen readers; Library and Database preview boards are unchanged; closing a tab with Ctrl+W also leaves the arrows on the board.
- **Technical record:** `d-20261128-40` in `tasks/decisions.md`.
- **Date:** 2026-11-28.

## 2026-11-28 — Coach platform step 2b — game notes and the mistake tally

- **Question:** After a game the player writes down what to take away from it. How should Studio keep a game's conclusion, its single moments with the kind of mistake each was, and whether the principles in focus were kept — without AI — and continue the tally of kinds of mistake the player keeps by hand?
- **Choice:** A game note per game, written from the analysis board ("Game note…" in the board's More menu, "Note" on a key moment of the Review panel, "Add takeaway" in the menu of a mainline move): a conclusion, takeaways (move, kind of mistake, text) and a mark per principle in focus (kept, broken or not rated). The notebook keeps the notes; a fourth Notebook tab "Game notes" lists them, opens the game or a takeaway's position in a new analysis tab, and shows the tally of kinds of mistake for the last 10, the last 30 or all notes, drawn as bars with the numbers beside them. Each principle in focus shows how often it was kept in the newest ten rated games. The kinds of mistake start as own candidate move missed, opponent's candidate move missed, calculation error and evaluation error, and belong to the user from then on. Everything works by hand; nothing leaves the computer; the game itself never changes.
- **Ruled out:** The Coach writing or proposing takeaways (step 4); measuring a principle from clocks or engine values; carrying a note over to a game whose moves were changed; writing the note into the game. Opening the user's own annotated copy from a note was later chosen (see `d-20261212-01`, superseding `d-20261129-03`).
- **Felix's reason (MANDATE items 1–8 from the plan, verbatim):**
  1. His routine: "I first will go to my database, my games, and then I will upload the game there. And then I will enter some ideas myself without the engine and without an AI coach. … And then in the next run, still without AI, I will turn on the engine and analyze some of my thoughts to find out where I was correct and where I was wrong in my estimation."
  2. Question 1 of 11, structured entries including the kind "game takeaway" with "a link to a game or position": "As you recommend."
  3. The agent after reading his notes, inside the frame he accepted (agent's text, not Felix's): "**Your mistake categories become the Coach's.** You already count four types per game: own candidate missed, opponent's candidate missed, calculation error, evaluation error. The debrief should use exactly these and continue your tally automatically. Other users get a default set they can change."
  4. The agent's notebook table, accepted with "structured entries" (agent's text): "Game takeaway | Your conclusion per game and the mistake tally | Opens the game at that move; trends are counted".
  5. Question 5 of 11, the small current focus "checked after every game": "As you recommend."
  6. Question 2 of 11, everything also works by hand without AI: "As you recommend."
  7. "I just want to offer the platform to do this", not "preset how you should train".
  8. Process: "decide everything that comes up on your own".
- **Also binding:** the tally and the principle counts use the visual language of the Insights card (entry "Coach insights are shown as bars and marks, not as number tiles" above, Felix's words there).
- **Agent decisions inside that frame (not Felix's wording):** D1–D8 of the plan as `d-20261129-02` to `d-20261129-09`, the legality split as `d-20261129-10`, the bundle ceiling as `d-20261129-01` and later raises in `tasks/decisions.md`; plan `tasks/plans/2026-11-28-coach-2b-game-notes.md`.
- **Date:** 2026-11-28.

## 2026-11-28 — Coach platform step 2c — training plan, session notes and reviews

- **Question:** The player keeps their training in a Word document. How should Studio hold a training plan, the materials, a short note after each session wherever it took place, and a weekly and monthly review — without AI, and without presetting how anyone should train?
- **Choice:** A third Coach page section "Training" with four views: This week, Plan, Materials and Reviews. The plan is the user's own: a goal, a free note (for their own rules such as rest days), areas with an optional weekly target in minutes, the weekday the week starts on, and their own review questions. While no plan exists, the section asks whether the user already follows a plan or wants a suggestion from Studio ("Not now" is the third answer). The suggestion asks only the hours per week and fills four areas (own games, tactics and calculation, openings, endgames and strategy, split 3:3:2:2) and three plain questions per period; every part can be changed before saving. Session notes are logged by hand in minutes, for training inside or outside Studio. This week shows the logged minutes per area against the targets as bars, with no rating, result or streak. After a week or month ends, the Coach page offers a review of the last ended period only, with "Skip"; the review shows Studio's facts for the period (training minutes, the user's reviewed games with their mistakes by kind, the game notes with takeaways per category and kept and broken principles) beside the user's answers, and the monthly review takes rating lines the user types. Everything is stored in the notebook file and shares its backup and Markdown export; nothing leaves the computer.
- **Ruled out:** Measuring training time automatically; a schedule or calendar by weekday; notifications or anything outside the Coach page; offering a backlog of missed reviews; computed ratings and a setting to show them on the page; the Coach writing, proposing or judging a plan (steps 3 and 4); importing an existing plan or log (step 5).
- **Felix's reason (MANDATE items 1–10 from the plan, verbatim):**
  1. The frame he accepted ("Yes, that sounds reasonable"), in the agent's words (agent's text, not Felix's): "Training loop around it: weekly plan, two-minute session note (also the log for training outside Studio), weekly and monthly review."
  2. "And training time? … counting the time in studio alone is not enough."
  3. "What I imagine is to no longer keep everything into this Word document … keep a record like this inside Studio."
  4. Question 2 of 11, the notebook, plan, session notes and reviews also work by hand without an AI connection: "As you recommend."
  5. Question 8 of 11, a setup conversation for users without documents, and "a form without AI": "As you recommend."
  6. Question 9 of 11, the Coach page shows process first, ratings in the monthly review, an optional setting to show them: "As you recommend."
  7. Question 10 of 11, weekly and monthly review offered on the Coach page when Studio is opened after the period ends, no notifications: "As you recommend."
  8. "I just want to offer the platform to do this", not "preset how you should train". On a fixed rest day: "This has to be decided by the user".
  9. On a starting plan: "Yes, definitely. In this case, I want to offer a plan." The setup starts "by asking the user if he already has a training plan that he follows or if he wants a suggestion from Studio."
  10. Process: "decide everything that comes up on your own".
- **Also binding:** the minutes, the review's facts and the ratings use the visual language of the Insights card (entry "Coach insights are shown as bars and marks, not as number tiles" above, Felix's words there). Felix, 2026-11-28 evening, on the whole Coach platform (relayed verbatim by the orchestrating session): "this whole feature should be independent of the model I use. So nothing should be saved in the model's memory somewhere in the cloud." Step 2c has no AI and stores everything in the Coach's own local files.
- **Agent decisions inside that frame (not Felix's wording):** D1–D8 of the plan as `d-20261129-13` to `d-20261129-20`, the flat notebook error as `d-20261129-21`, periods holding only full dates as `d-20261129-22`, the bundle ceilings as `d-20261129-23` and later raises in `tasks/decisions.md`; plan `tasks/plans/2026-11-28-coach-2c-training.md`.
- **Date:** 2026-11-28.

## 2026-11-29 — One switch row behaves the same on every page

- **Question:** Felix, testing the installed app: "On this Coach General Overview page, the toggles are not like in the settings. In the settings, the whole field is clickable to switch the toggle on and off. And here this is not the case. Is this on purpose or should we reuse one toggle component that always behaves the same way on every page? I think the second approach is cleaner. What do you suggest?"
- **Choice:** One shared switch row for the whole app (label, optional description, optional badge such as "AUTOMATIC", the switch at the end, the whole row clickable, one switch size), used by Settings and the Coach page: the game sources and the two Review status switches. The rest of the app was swept for other hand-built label-plus-switch rows; small toggles inside toolbars are not rows and stay.
- **Felix's reason:** "I think the second approach is cleaner." To the suggestion above: "Yes, have this build with Opus".
- **Agent decisions inside that frame (not Felix's wording):** where the shared row lives and what the sweep converted and left, in `tasks/decisions.md`.
- **Date:** 2026-11-29.

## 2026-11-29 — The Notebook explains its kinds of entry on every tab

- **Question:** The empty notebook explained what a principle, a lesson and a note are, but that overview disappeared with the first entry. Where should the difference between the kinds stay visible?
- **Choice:** One description per kind, written once and shown in four places: (1) one quiet line under the tab row for the tab that is shown, always visible; (2) the same line as a tooltip on each tab, so the kinds can be compared without switching; (3) in the "New entry" dialog, the description of the chosen kind under the kind choice; (4) a fuller empty tab: the description plus how to create one. The empty notebook's overview uses the same texts.
- **Ruled out:** Tooltips alone.
- **Felix's reason:** "The first time that I entered the new principle, I saw an overview of what principle and lesson and note means. But now, since there already is an entry, I don't see this overview anymore. I think this should be somewhere shown as well, maybe still as a plain view or at least as a hover tooltip on the sessions, because currently it's not very clear what the difference between principle and lesson and note is not even to me." He approved the agent's four-place recommendation above with "y".
- **Agent decisions inside that frame (not Felix's wording):** the final wording of the four descriptions; the board's "Save position to notebook…" dialog shows the Lesson description because it fits and keeps its fixed kind; Game notes keeps its existing empty sentence and gains its description.
- **Date:** 2026-11-29.

## 2026-11-29 — Coach insights: several time controls at once, and a trend chart with axes

- **Question:** Felix, testing the installed app, asked two things about the Insights card. Time control: "When I switch the time control between classical and rapid and blitz, the number always change. One thing I don't know what to do about is that I can't select, let's say, two of them because maybe I want not all of them but only classical and rapid together or only rapid and blitz. This currently is not possible, right?" Trend line: "And what does this small trend line, the yellow one, mean? Should there be at least some kind of timeline and an y-axis telling me what this is about? Or, yeah, some kind of axis maybe to show me what this graph shows. I can somehow imagine it, but a time for the axis I think would be useful".
- **Choice:** The agent proposed, and Felix approved both with "Yes, start both now.":
  1. The Time control filter lets him tick any combination; nothing ticked means all. Window and Color stay single choices.
  2. The trend gets a time axis with the date of the oldest game at the left end and of the newest at the right end, a value axis as two or three faint lines with their percentages so the height of a point can be read, a hover on a point showing its accuracy, the number of games in it and their date range, and a somewhat taller chart so the scale has room.
- **Also binding:** the earlier order on this card, "I don't want to read number by number. I want to have some visualization to grasp better what those numbers mean." (entry "Coach insights are shown as bars and marks, not as number tiles" above).
- **Agent decisions inside that frame (not Felix's wording):** the filter is a drop-down like the other two that stays open while options are ticked, with "All" as its first entry; "last 30 games" with a combination means the last 30 games of those time controls; the value lines are round percentages at least 5 points apart; a point's values are also reachable by keyboard focus and in a list read by screen readers. Technical record in `tasks/decisions.md` (control, scale rule, query contract).
- **Date:** 2026-11-29.

## 2026-11-29 — Coach platform step 3b — the review's findings stand apart from the player's marks

- **Question:** When the user sets the marks option to "None" (or marks moves themselves), should the Review panel still read only the marks written into the notation, or show the engine's findings apart from the player's own marks — and how should the marks setting handle games the player already annotated?
- **Choice:**
  - The Review panel shows the engine's findings (counts, count jump, chart dots, key moments and Explain) whatever the marks setting writes into the notation.
  - Key moments are the engine's findings together with the moves the player marked (not comment-only moves); where the player's mark and the engine's differ in a game the player marked, the row shows both judgements ("You" and "Engine").
  - Opponent's moves appear only for an engine mistake or blunder (`?` or `??`) or the player's own `?`, `??`, `!`, `!!` or `□`, tagged "Opponent" with whether the player punished or missed an engine mistake; Explain is offered on the player's `?!`, `?`, `??` and on the opponent's `?` or `??` only.
  - A fourth choice is added to the marks setting: "Only in games I have not annotated" (leaves a game untouched if it has any written comment or player symbol; behaves as "Only moves I have not marked" otherwise). "None" stays Felix's setting.
- **Ruled out:** Relying only on notation marks for the Review panel; including comment-only moves in Key moments; showing opponent inaccuracies (`?!`) from the engine or offering Explain on opponent moves other than `?` and `??`; tying the fourth marks choice to time controls; overwriting the user's own marks without an explicit setting.
- **Felix's reason (MANDATE items 1–8 from the plan, verbatim):**
  1. On his setting, which is "None": "It is set to none currently and that's what I want."
  2. His two ways of working: "For my classical games I scan the notation, then I click it through, I write some comments before using the engine. Then I write some ideas, what I think about certain positions, what I calculated. … I only switch engine on afterwards and the engine then I go through every move again with the engine on and then I see where I was mistaken, what was good. … and then I set my question mark and exclamation mark. So those values normally align with the engine. It's just that sometimes when an engine says, for example, inaccuracy, sometimes I say no, this is not an inaccuracy because this is completely fine for my level of play to play this move when I think it's irrelevant. Or sometimes the engine says it's still equal but it makes the position much harder to play and then I say this is already a mistake because it is played with the wrong plan." And: "this is even worse for players who set their signs on how they thought during the game because there they can miss very important moments and mark moments that are completely wrong as a mistake … So we can't rely perfectly on those marks to show, to indicate real mistakes and good moves and key moments." And: "in my case, I want to keep my marks and then have a report and then explain the key moments." And: "For rapid games, I don't analyze them beforehand at all. I just play the game, import the game, and then I would create a report that gives me all the mistakes. And then I go through those with the values that the engine said. Here it's completely fine to me if they differ slightly from what I would have said there".
  3. The agent proposed: (a) the player's marks and the engine's findings become two separate things, and the Review panel shows the engine's findings whatever the setting says; (b) the key moments are the engine's findings plus the moves the player marked, and a row shows both judgements where they differ; a move that has only a comment is not a key moment; (c) a fourth choice for the setting, "Only in games I have not annotated": a game with at least one mark or written comment of the player's stays untouched, a game with none gets the engine's marks; not tied to the time control. Felix: "No, your plan is good. I don't want comment-only moves in the key moments, because you are completely right. In a well-commentated game, there is a comment for almost every move, so this would be way too much."
  4. On the opponent's moves: "a question mark in an opponent's move could be a game changing moment where the opponent blundered and I won the game after this. So those are key moments, just not from my side … of course I don't want an analysis for my opponent's thinking, but those could be key moments in the game." Agent's proposal (accepted by Felix): opponent rows are labelled, say whether the player punished or missed the chance, are never counted in the player's statistics, and the Coach never analyses the opponent's thinking; from the engine only the opponent's mistakes and blunders count. Felix: "I like your idea about only mistakes and blunders for opponents. … So I think no matter if I set the mark or the engine, I think we can always focus on mistakes and blunders only."
  5. The agent stated two assumptions: the player's own inaccuracies stay in the list, and an opponent's strong move the player marked `!` or `!!` himself still counts while the engine never adds one for the opponent. Felix's next message began: "Yes, that is very good your plan."
  6. On the only-move mark: "What I also sometimes set is the only move mark. As well for myself as for the opponent. And for myself this normally means that I found a very good move or an only move. … I set it myself only when it's a move that is not obvious but still the only move and I found it. … those are as well somewhat key moments that are not noticed by the engine because for example the evaluation always stays at zero for those moves … So maybe we should include those moves, at least for myself, when I put an only move mark, because that's more or less the same than an explanation mark move. At least that's how I treat it." For the opponent he asked for a suggestion. The agent recommended: the player's own only-move mark counts for both sides, the engine never adds one (his own `!`, `!!` and `□` on an opponent's move count as key moments, his own `□` on his moves too). Felix confirmed it on 2026-11-29 as a trial: "Yes, let's try it this way." His stated worry: "what I fear is that the number of critical moments gets inflated". Recorded as `d-20261129-69`.
  7. Still in force (2026-11-28, recorded in `docs/context/PRODUCT-DECISIONS.md` with the marks setting): nothing the user wrote is overwritten without a setting.
  8. Process (2026-11-28): "decide everything that comes up on your own".
- **Agent decisions inside that frame (not Felix's wording):** D1–D9: the engine's judgement is stored as a sparse list in the review summary (D1), summaries from earlier builds fall back to report notation marks as a stand-in (D2), the user's side comes from player names only without board-orientation fallback (D3), the opponent-blunder reply statement is missed, punished, or silent (D4), dual "You"/"Engine" labels appear only in games where the player set at least one mark (D5), "annotated" covers any written comment or player symbol anywhere in the game outside report lines (D6), the default marks choice remains "Only moves I have not marked" (D7), the six move-quality counts and jump follow the engine's judgement while the chart marks each key moment with its row's mark (D8), and the player's own only-move mark `□` counts for both sides while the engine never gives one (D9). The empty state of the Key moments section (heading plus one line naming the cause) is the orchestrating session's decision, not Felix's.
- **Technical record:** `d-20261129-38` in `tasks/decisions.md` (supersedes item (6) of `d-20261128-35`); plan `tasks/plans/2026-11-29-coach-3b-review-findings.md`.
- **Date:** 2026-11-29.

## 2026-11-29 — Coach platform step 3 — the personal coach

- **Question:** How does the player get one Coach that knows them (their plan, notebook, training log, reviews and game numbers), keeps notes of its own, and is always one click away, without sending anything before the player agreed?
- **Choice:** A personal coach in the docked side panel the Assistant uses, on every page without an arrangeable board layout, with a "Coach | Assistant" switch and a header button "Ask the Coach"; on an analysis tab the button shows the board's Coach panel, which stays today's position Coach until step 4. One conversation per window, in memory only. Every question carries a bounded briefing from the notebook (the Coach's notes, the plan, the principles in focus, this and last week's training, the newest reviews, counts, a digest of the reviewed games) and what the open page shows (on the Coach page: the Insights window, filters and numbers; the Notebook tab with its listed titles; the Training view and period). The Coach looks up entries, game notes, the training log and reviews, writes Coach's notes, principles and notes of its own, changes or archives only what it wrote, and every change is listed under the answer and in the Notebook's "Coach's notes" tab with Undo. It proposes a plan that opens in the plan editor; the player saves it. Nothing is sent before the player accepted a notice for that connection, which names everything a turn sends; before that the Coach page shows an introduction card, and Settings > AI > Personal coach turns it off per connection.
- **Ruled out:** A section of the Coach page for the conversation (the first approved shape); a free-floating Coach window; stored conversations; the Coach changing the plan, focus, materials, session notes or anything the user wrote; the Coach reading single games (a later step); the board's Coach panel joining the one Coach (step 4).
- **Felix's reason (MANDATE items 14 to 21 of the plan, verbatim):**
  14. On a conversation that is not bound to a position: "there should be the ability to chat with the coach so that he doesn't have the context of a specific game and a specific position but just like a chatbot who has all my knowledge."
  15. "shouldn't the coach be somewhere prominent? I mean the chat window, so that I can always reach it. This should be with maybe one click, I want to see my coach and be able to communicate with it. … I always want the coach to be right next to me. Somehow, something like the assistant, I imagine it."
  16. "for players who activated the coach to always show the coach for every page in my assistant, because for example when I want to prepare against an opponent, I also want to talk to my coach and give him the context always of the page that is currently opened. … It would always be the same interaction with the coach, and not two different interactions, one with the general coach and one with the in-game coach."
  17. "I think this is the better solution after all, because as you said, then there is not this split up … So yes, it costs more tokens, but we have to think big here and have to make the coach as capable as possible. I think this is a far better long-term solution."
  18. On the frame: "that's completely fine, because on the first database window there is a lot of space available, so there is actually no need to change this somehow. So I think it's completely fine and we can leave it like this."
  19. "I think if the memory is good enough, then we don't need the old conversations." On the agent's recommendation to leave them out for now and to give the Coach a game look-up as a step of its own: "Yes, that's good. Let's do it like this."
  20. "this whole feature should be independent of the model I use. So nothing should be saved in the model's memory somewhere in the cloud."
  21. "I don't want to read number by number. I want to have some visualization to grasp better what those numbers mean."
- **Also binding (2026-11-28, MANDATE items 1 to 13 of the plan, verbatim where quoted):** "the coach should really know my playing style. He should know my last games, he should know my mistakes, he should know my training plan"; "build something like Hermes … a file system … the AI agent uses to build a memory … he should maintain this memory system by himself"; on the setup: "Yes, definitely. In this case, I want to offer a plan." and it starts "by asking the user if he already has a training plan that he follows or if he wants a suggestion from Studio."; on a plan the user brings: "It shouldn't be completely blind and just accept what the user is telling", his example "did you think about taking one day off?"; "I just want to offer the platform to do this", "This has to be decided by the user". Recorded in the session's memory, not his words: memory writes are automatic, visible and can be undone; training actions are read-only first.
- **Agent decisions inside that frame (not Felix's wording):** D1–D17 of the plan as `d-20261129-46` to `d-20261129-62` in `tasks/decisions.md` (the header button's label "Ask the Coach" is D13, `d-20261129-58`, the agent's wording and Felix's to change), the bundle ceilings as `d-20261129-39`, `d-20261129-44` and `d-20261129-45`; plan `tasks/plans/2026-11-28-coach-3-personal-coach.md`, Felix's full exchange in `tasks/plans/2026-11-29-coach-one-coach-decisions.md`.
- **Date:** 2026-11-29.

## 2026-11-29 — Notebook and Training repairs from Felix's testing

- **Question:** Five things Felix noticed on 2026-11-29 while testing the Coach page's Notebook and Training views.
- **Choice and Felix's words:**
  1. **Principle card and focus.** Felix: "when I click on remove from focus and put in focus, I see that there's a very slight highlight around the target symbol, but it's almost not visible at all in dark mode." and "the card shifts very slightly to the top when I deactivate the focus. This shouldn't happen. It should stay on exactly the same place, no matter if the focus is active or not. And it should be clearer if it's in focus or not." Asked what he meant: "I just meant the slide shift by about one millimeter when activating and deactivating." The orchestrator proposed a filled gold target and an "In focus" badge on the card, with no heading above the card; Felix: "Yes, build it that way." Built so: toggling focus changes no size and no position of the card or of anything in it.
  2. **Group field of the entry dialog.** Felix: "the dropdown is very ugly with the red highlight. I think this is a browser preset, right? but maybe we should use our own drop down here for the group." Built as the app's own suggestion list in the look of its other drop-downs; existing groups are suggested and a new name can still be typed.
  3. **Game note dialog.** Felix: "I just wonder if we could make it a bit bigger. … when I open this, I have my focus only on this panel. So I think it can consume a bit more space because for example the toggle looks very small and the conclusion header looks very small." To the orchestrator's list (the three section headings at one level; the rating control at the normal size with Kept in the success colour and Broken in the danger colour once chosen; taller text fields that grow; slightly larger text and spacing and a somewhat wider dialog on a wide window that does not cover the whole board): "Yes, build all of those."
  4. **The principle chip on a game note card.** It read "Take decisions quicker.: Kept". The orchestrator noticed this in Felix's screenshot and told him; he agreed with the list. Built as the principle's title, then "Kept" or "Broken" as its own coloured mark, without a colon.
  5. **The Training setup card.** Felix, on the 5 h/week starting suggestion: "I clicked on suggest a training plan, and I would expect some more questions first. And then, based on those questions, to suggest a training plan. Isn't there more that you want to know about the user? for example what time control he plays what his goal is … or even the previous games that are already uploaded and that show where this player has some weaknesses and strength." The orchestrator recommended that the tailored plan is the Coach's job and the no-AI path is a plain template that says so; Felix: "I think both of those are sensible... ...like you recommend, right?" Built as three choices: "Plan it with the Coach" (first, only while the personal Coach is on; it opens the Coach in the side panel and sends a starting question into the current conversation), "Start from a simple template" (the hours question, then "Use the template"; the template is unchanged and says it knows nothing about the player) and "I have a plan"; without the personal Coach one line leads to the AI settings. "Not now" stays.
- **Agent decisions inside that frame (not Felix's wording):** the orchestrator's (standing in for Felix during this run, not Felix's words): the starting question goes into the current conversation and is never a reason to clear one; the button is disabled while a turn runs; the starting question is a plain translated sentence ("Help me build a training plan."). The building session's: the "In focus" badge is always laid out and hidden while out of focus, so it reserves its space; a principle's kept count is shown whether it is in focus or not, so toggling focus neither adds nor removes that line; the principle stays in its own group instead of moving under an "In focus" heading, and its focus is toggled in place, so the card does not jump to the top of the list until the list is loaded again; the hint about keeping about three principles in focus sits below the cards; when no question can be sent yet (no model chosen, or the chosen connection lacks the player's agreement), "Plan it with the Coach" opens the Coach and puts the starting question into an empty composer instead of sending it; the game note dialog is 46rem wide.
- **Technical record:** bundle ceiling `d-20261129-68`, re-measured after the rebase as `d-20261129-70`, in `tasks/decisions.md`.
- **Date:** 2026-11-29.

## 2026-11-29 — The player's changed or removed review marks decide the key moments; `!?` and the Inaccuracies switch

- **Question:** Felix now runs a review first so that it sets the marks, corrects the marks he disagrees with, and only then runs the Coach (marks setting "Only moves I did not mark"). His words: "At first I entered the moves by scanning the photo and then I wrote my comments. But I didn't make any marks yet … Instead of now going through every move with the engine one by one and setting the marks myself, I instead will run a report first to scan the whole game and to also set the marks. and only then afterwards I will maybe change the marks if I feel that they are not appropriate. And only then will I run the coach." Until now a review mark he changed or removed still counted through the engine's judgement, `!?` made a key moment, and inaccuracies could not be left out of the list.
- **Choice:**
  - Where the player changed a mark the review wrote, only the player's mark decides whether the move is a key moment; where the player removed it, the move is no key moment, and a later review with "Only moves I did not mark" (or "Only in games I have not annotated") does not write it again. "All moves" writes it again; "None" writes nothing.
  - A mark the player set before the review ran does not override the engine: both count, and the row shows both.
  - The interesting mark `!?` makes no key moment, neither the engine's nor the player's, for either side.
  - Inaccuracies stay key moments for now, with a small "Inaccuracies" switch in the head of the Key moments list (on by default, remembered); off, the list hides moves that are key moments only through `?!`, while the notation, the chart and the counts keep them.
- **Ruled out:** The engine's mark still deciding after the player changed or removed it; leaving inaccuracies out without a choice; the switch as a row in Settings.
- **Felix's reason (verbatim):**
  1. The orchestrator proposed that a mark of the review which he removes counts as his disagreement, and then, after his question, that his mark decides wherever he changed or removed the engine's mark. Felix: "Yes, I think your point one recommendation is good. It should also, for example, if I change from question mark to inaccuracy, this would also mean that the move doesn't get into the game changing moments, right?" and: "about your first point yes this is right i think it's better to just mark my decisions as what counts".
  2. On which marks make a key moment: "Interesting moves should definitely go out. Inaccuracies, they might still stay in. I'm not completely sure, but let's keep them in for the beginning. And if I see there's too annoying, too many comments, then we can leave those out. Or this should be a setting. … Maybe some users want to include inaccuracies and make a deep analysis, and others just want to focus on the big blunders and mistakes".
  3. The orchestrator recommended a small "Inaccuracies" switch in the Key moments list itself, not in Settings (on by default, the last choice remembered; with it off the list hides inaccuracies, while the notation, the chart and the counts stay), built in this job, and stated its two readings: `!?` is out for the engine's and the player's own marks, and a mark the player set before the review ran does not override the engine. Felix: "Yes, I think this sounds very good. If you don't have any objections, then build it like this."
- **Readings that are the orchestrator's, not Felix's words:** "Interesting moves should definitely go out" covers the engine's and the player's own `!?` on both sides; a mark the player set before the review ran does not override the engine (both count).
- **Agent decisions inside that frame (not Felix's wording):** a removed review mark makes the game count as annotated for "Only in games I have not annotated" (the orchestrator's view); a move whose review mark was removed but which carries the player's only-move mark `□` stays a key moment through `□`; setting a mark again after removing the review's one counts as a change, even when it is the same mark; the change or removal is remembered in the open tab only and forgotten once the game is saved and opened again; the switch label reads "Inaccuracies (?!)". Technical record: `d-20261129-71` in `tasks/decisions.md`.
- **Date:** 2026-11-29.

## 2026-11-29 — The Coach page uses a wide window

- **Question:** Felix: "for a coach where just a lot of information is placed, what do you think about making it a bit wider? I'm really not sure, this is an open question."
- **Recommendation he answered (the orchestrator's):** wider Insights; on wide windows two columns for "My games"; lists and running text keep the reading width; narrow windows stack as today.
- **Choice and Felix's words:** "Yes, I think this is better and this is the direction we should go."
- **Agent decisions inside that frame (not Felix's wording):** the orchestrator's design: on a wide page a narrow left column with "Your games" and "Review status" and a wide right column with Insights and "Reviewed games"; the personal Coach's introduction card above both; Insights' charts and tables take the right column's width with a maximum where a part would look stretched; the Notebook and Training keep today's width; the switch follows the width the page really has, so the page stacks earlier beside the open Coach panel; the header aligns with the content's edges; nothing else changes. The building session's: the switch at a page width of 82rem (where Insights keeps its own two-column arrangement in the right column), a 22rem left column, a 100rem page maximum, the trend chart up to 48rem, the repertoire list held at 48rem, and the introduction card's text kept at its reading-column line length. Technical record: `d-20261130-01` in `tasks/decisions.md`.

## 2026-11-29 — Coach platform step 3c — the Coach knows the player's rating and training materials

- **Question:** Should the personal Coach know the player's current rating and the training materials they own or went through, and how?
- **Choice:**
  - The Coach is told the player's newest rating per platform (Lichess, Chess.com, over the board or another site) and time control, each with the date of its game, read from the player's own reviewed games; every game line of its digest carries both players' ratings and the platform.
  - The Coach is told the training materials list (title, kind, area, finished or not, the note, and the time logged with each material), can look the full list up, and a logged session names its material. Opening a material's file is a later step of its own.
- **Ruled out:** A fixed table that maps a rating to a training split; naming any published method, course or author; sending a material's location.
- **Felix's reason (MANDATE items 1–4 of the plan, verbatim):**
  1. On the starting plan of Training, ~13:40: "I think what also plays an important role is the rating because the higher the rating, … the more should go into opening preparation. And the lower you are, the more into tactics and stuff like this."
  2. On the orchestrator's recommendation that the Coach reads the current rating per time control from the player's games into its briefing, ~13:50: "I think both of those are sensible... ...like you recommend, right?"
  3. ~16:25: "most chess players already have some training material, some PDFs, some notes, some courses. Will there be a way to include the training material into the coach? with this I mean as well the training material that I have already gone through so that the coach knows what I have trained in the recent weeks or months and as well the training material that for example I bought the courses I bought and the books so that he knows what's available".
  4. On the orchestrator's two steps (now: the Coach gets the materials list with area, finished or not, the note, and the time logged per material; later, as its own step: the Coach can open a material's file), ~16:35: "Yes to both." Only the first is this step.
- **Still in force (standing):** "I just want to offer the platform to do this", not "preset how you should train"; "this whole feature should be independent of the model I use. So nothing should be saved in the model's memory somewhere in the cloud." The ChessMood study-plan pages he linked are published material of others: their ideas may inform the Coach's instructions in general words; their table, numbers and wording never appear in the product, and Noël Studer's name and course texts stay absent.
- **Decided by the orchestrating session on Felix's behalf (not his words):** the notice text that names the newly sent data, and that the extended notice gets a new acceptance key, so a connection that accepted the earlier text is asked once more (`d-20261130-13`; nothing was released with the earlier text).
- **Agent decisions inside that frame (not Felix's wording):** D1–D11 of the plan as `d-20261130-02` to `d-20261130-12` in `tasks/decisions.md`; plan `tasks/plans/2026-11-29-coach-3c-rating-and-materials.md`.
- **Date:** 2026-11-29.

## 2026-11-29 — Coach platform step P1 — a lesson's position from a picture

- **Question:** Should a lesson in the Notebook take its position from a screenshot, read by the connected AI model, instead of the player converting it to FEN on another website?
- **Choice:** In the lesson dialog the player pastes a screenshot or chooses a picture file, and the connected model reads it into a position. The picture is never stored.
- **Felix's reason (MANDATE items 1 and 2 of the plan, verbatim):**
  1. 2026-11-29, ~06:14, on the lesson dialog: "should there be the option to upload a screenshot? Because I currently only have screenshots, as you know from my Word document, I have it saved with screenshots from books or from online courses, but I don't have the FEN positions. … should we offer an AI conversion of screenshots into FEN to save them all uniformly? I think this would be better. I don't want to have any screenshots in the final files, but what I would do currently is I would open a different website and convert the position there into FEN and then copy it here, but this is a lot of effort. And I think when you watch an online course, you always get just a screenshot from a video and then you want to put it in here. So I think this would be quite useful."
  2. 2026-11-29, ~16:43, on the collected list that names "a position from a picture in the lesson dialog": "Yes, build all of those."
- **Still in force:**
  - MANDATE 3 of the plan, 2026-11-28 (question 6 of 11): Felix's words were "…maybe we should include it. And if we include it, then yes, as you recommend." The decision itself, that old pictures become positions only on confirmation, is the recommendation as the orchestrator recorded it, not his wording.
  - Standing (his words): "this whole feature should be independent of the model I use."
- **Decided by the orchestrating session on Felix's behalf (not his words):** paste and choose a picture, no drop onto the dialog; the picture is never stored; the reading fills the dialog's own position field, with Undo; "Side to move" for every lesson; a notice of its own before the first picture per connection, and its wording; no piece editor in this step (a misread piece is corrected in the position field); without a connection, while the Coach is on, one quiet line with the way to the AI settings; with the Coach switched off nothing of this step appears in the dialog.
- **Agent decisions inside that frame (not Felix's wording):** D1–D10 of the plan as `d-20261130-19` to `d-20261130-28` in `tasks/decisions.md`; the bundle growth as `d-20261130-18`; plan `tasks/plans/2026-11-29-coach-p1-position-from-picture.md`.
- **Date:** 2026-11-29.

## 2026-11-30 — Coach platform step 4 — the one Coach at the board, the debrief and the pattern review

- **Question:** How does the personal Coach reach the analysis board, go through a reviewed game with the player, and look at patterns across the player's games, without a second Coach beside the one the player already talks to?
- **Choice:**
  - For a player with the personal coach on, the board's Coach panel shows the window's one conversation. A question asked there also carries the position, the game with the player's comments, what the repertoire files play from the position, the review of the game and the game note, and the Coach checks lines with the engine and the reference database and can insert its lines as variations. A user without the personal coach keeps today's board Coach exactly as it is.
  - "Debrief with the Coach" in the Review panel goes through a reviewed game on request: the Coach reads the comments as the player's own thoughts from before the engine, chooses the two to four moments that mattered, names them with the player's kinds of mistake, says which principles in focus the game shows kept or broken, and proposes a game note that the player reviews in the game note dialog and saves. Nothing is written into the game.
  - "Ask the Coach about these games" in "My games" starts a pattern review over the section's window and filters, one line per game; "Discuss with the Coach" on the newest weekly and monthly review talks that review through.
  - A connection that accepted the earlier notice is asked once more, because the board sends the game and its comments.
- **Ruled out:** A board Coach at a reduced personal level (the plan as first approved); a Coach window of a third kind; stored conversations; the Coach writing the game note or a lesson itself; a debrief that starts by itself; the Coach reading single other games (a step of its own after this one).
- **Felix's reason (MANDATE items 10 to 15 of the plan, verbatim):**
  10. "someone who has the coach activated, he wants the coach to have full access to everything. So that would maybe mean that even when I'm in the analysis of one game, I still want the coach to have full access to know all the background and stuff like this."
  11. "When I'm in the board game, analyzing my own game, and I chat with the coach, then the coach gets this information from the current tab. It would always be the same interaction with the coach, and not two different interactions, one with the general coach and one with the in-game coach."
  12. "I think this is the better solution after all, because as you said, then there is not this split up and I think people don't really care. Even when I am on the board discussing a certain position, it's an important information that something similar happened in a previous game and stuff like this. So yes, it costs more tokens, but we have to think big here and have to make the coach as capable as possible."
  13. On the frame at the board: "I think it's completely fine and we can leave it like this."
  14. "I think if the memory is good enough, then we don't need the old conversations."
  15. On a game look-up for the Coach as a step of its own after this one: "Yes, that's good. Let's do it like this."
- **Also binding (2026-11-28, MANDATE items 1 to 9, verbatim where quoted):** his routine for a long game, "I first will go to my database, my games, and then I will upload the game there. And then I will enter some ideas myself without the engine and without an AI coach. … And then in the next run, still without AI, I will turn on the engine and analyze some of my thoughts to find out where I was correct and where I was wrong in my estimation.", and "where would AI come in here?"; on the debrief's frequency and the current focus checked in every debrief: "As you recommend."; "the coach should really know my playing style. He should know my last games, he should know my mistakes, he should know my training plan"; "I just want to offer the platform to do this"; "decide everything that comes up on your own". Recorded in the session's memory, not his words: his three passes stay and the debrief is the new third pass that compares his thoughts with the engine; fast games get the automatic report and a pattern review; the player's mistake categories become the Coach's; training actions are read-only first and memory writes are automatic, visible and can be undone.
- **Agent decisions inside that frame (not Felix's wording):** D1–D16 of the plan as `d-20261130-31` to `d-20261130-46` in `tasks/decisions.md` (the wording of the three new buttons is D13, `d-20261130-43`, the agent's and Felix's to change); the bundle ceilings as `d-20261130-29`, `d-20261130-30` and `d-20261130-47` (the final measurement after the rebase onto Coach P1); plan `tasks/plans/2026-11-28-coach-4-debrief.md`.
- **Date:** 2026-11-30.

## 2026-11-30 — Copy and paste PGN in every board window (feedback sheet row 11)

- **Question:** How does a player copy a game from any board window and paste a PGN or FEN into one, without going through New tab → Import?
- **Choice:**
  - Analysis and play boards: "Copy PGN" (Ctrl/Cmd+K, confirmed with "PGN copied") and "Paste PGN or FEN" (Ctrl/Cmd+V while the board has focus) in the board's ⋯ menu. Text fields keep their own copy and paste.
  - A paste into the shown analysis board replaces its game in the same tab like New analysis, asking first about unsaved changes; from a play board it opens a new analysis tab; while a game runs or starts it is refused.
  - Of several games on the clipboard the first opens and a notice names the count and points to Import. Text that is no chess, an illegal move or position, too much text or an unreadable clipboard each show their own message.
  - Game previews (database, Library, opponents) get "Copy PGN" in their right-click menu; puzzles get nothing.
- **Ruled out:** Always a new tab; refusing several games; Ctrl/Cmd+Shift+V; Ctrl/Cmd+C for copy.
- **Felix's reason (verbatim):** the feedback row "PGN einfügen/kopieren in allen Brett Fenstern."; 2026-11-30 on the reviewed recommendations: "Build everything as you recommend. Full auto on a separate worktree."
- **Agent decisions inside that frame (not Felix's wording):** `d-20261130-49` (native clipboard classification), `d-20261130-50` (staged replacement), `d-20261130-51` (visible-preview shortcut); the product record itself is `d-20261130-48`; plan `tasks/plans/2026-11-30-board-pgn-copy-paste.md`.

## 2026-11-30 — Drag and drop of games and PGN files into databases and boards

- **Question:** How should Studio answer a user's wish to drag games into databases in the Library, drop PGN files from outside the app, and drop PGNs onto the board?
- **Choice:**
  - In the Library a PGN file dropped on a database copies all its games, a single game from a file's game list copies that game; games are always copied and the PGN file never changes.
  - PGN files dropped from the file manager onto a database row are imported; dropped anywhere else they open as board tabs at their first game, one tab per file, like File → Open; at most 20 files per drop.
  - Duplicates are added the way "Add games" adds them today; "Delete duplicates" stays the cleanup.
  - One line about drag and drop in Help → Guide, in every Guide language.
- **Ruled out (for now):** dragging games between two databases (the database game table selects one game at a time and has no Library beside it), multi-select of games, moving instead of copying.
- **Felix's reason (verbatim):** feedback sheet row 12 (29.11.2026, Wunsch, a user's words): "In der Bibliothek will ich gerne per Drag+Drop Partien in Datenbanken schieben können. Im Idealfall auch PGNs von außerhalb ChessRiddle Studio. Auch Drag+Drop für PGNs in Brettfenster wäre cool." Felix, 2026-11-30, after the agy-reviewed plan and its three questions (duplicates, several files on the board, Guide line): "Build everything as you recommend."
- **Agent decisions inside that frame (not Felix's wording):** `d-20261130-52` to `d-20261130-55` and `d-20261130-60` in `tasks/decisions.md`; plan `tasks/plans/2026-11-30-library-drag-drop.md`.
- **Date:** 2026-11-30.

## 2026-11-30 — Arrow keys on the player card's opening board

- **Question:** Should the board on a player's Openings tab (player, opponent and account cards) take the arrow keys like a board tab, and how does "forward" choose among several continuations when the card shows only one position and its move table?
- **Choice:**
  - ← goes back one move like the ‹ button. → plays the only continuation at once; with several it highlights a row in the move table itself, the most played one first. ↑/↓ move the highlight, → or Enter play it, ← or Esc clear it. → without continuations does nothing.
  - After ←, the next → starts the highlight on the move just gone back from, so ← → returns.
  - No hidden forward history otherwise: playing a different move wipes the memory.
- **Ruled out:** A popup or drop-down chooser like the board tabs' variation chooser; a forward history beyond the one remembered move.
- **Felix's reason (verbatim):** "I think it would be very nice to have this option to navigate the preview board with the arrow keys."; "playing a different move should wipe the whole history. In the preview at least. We are only talking about this page now. Because I don't see any history here at all. I just see the current position and the move tree."; "And yes, that makes sense to highlight it directly in the table and not in a separate popup. And yes, the small extra that is sensible. Include this as well."
- **Agent decisions inside that frame (not Felix's wording):** `d-20261130-63` (key ownership in the card, the highlight's look); plan `tasks/plans/2026-11-30-opening-card-arrow-keys.md`.

## 2026-11-30 — Coach platform step 4b — the Coach finds and reads the player's reviewed games

- **Question:** When the player talks with the personal Coach about particular games ("my last three games", "this game two months ago"), may the Coach look those games up and read them?
- **Choice:**
  - Two look-ups the Coach uses only when a question needs them: find games among the player's reviewed games by date, opponent, colour, result, time control or opening, and read one game: its moves with the player's comments, what the review found, and the player's game note if there is one.
  - No new engine work: the background review keeps a sheet of each reviewed game, built from the stored analysis; the review cache is migrated without losing an analysis.
  - Only reviewed games can be found. The data of the games the Coach reads goes to the AI provider; the notice says so, and a connection that accepted the earlier notice is asked once more.
- **Ruled out (for now):** games that were not reviewed, games of a reference database or of an opponent, the engine looking at a looked-up game, opening a game on a board from the answer, a search inside comments or by position.
- **Felix's reason (verbatim):** 2026-11-29: "maybe it would be useful when I chat with the coach to when I tell him that's for example when in my last three games I made this mistake and in this game two months ago I I confused this opening and stuff like this should he be at least be able to review those games so not doing it by default but should he be allowed to do so when I ask him about this? I'm not sure here." The agent then recommended two look-ups the Coach uses only when a question needs them, "Find games: among your reviewed games, by date, opponent, colour, result, time control or opening" and "Read one game: its moves and what the review found: key moments with move numbers, mistakes by kind, where you left your repertoire, time use, and your own game note if you wrote one", with no new engine work, quota only when asked, the privacy text naming what is sent, built as a small step after step 4. That recommendation is the agent's wording, which Felix accepted: "Yes, that's good. Let's do it like this."
- **Agent decisions inside that frame (not Felix's wording):** D1–D11 of the plan as `d-20261130-64` to `d-20261130-74` in `tasks/decisions.md`; the wording of the Coach's instruction about games and of the notice sentence; plan `tasks/plans/2026-11-29-coach-4b-game-lookup.md`.
- **Date:** 2026-11-30.

## 2026-11-30 — Folders for game databases in the Library

- **Question:** Should the Library's Databases section get folders, for example to group the online-games databases, and should downloads put themselves into folders?
- **Choice:**
  - Real folders on disk in the Databases folder, not folders only Studio knows: create, rename, move, delete when empty; databases and folders move by drag and drop or a Move dialog; the folder switch in Settings carries them.
  - New downloads file themselves: an opponent's games into `Opponents`, the player's own account games into `Online games` (the PGN folder on Linux and macOS, where account games are PGN collections; the Databases folder on Windows). The folders keep these English names on disk and are shown translated; a renamed or moved one is made again by name for the next download.
  - Existing databases are never moved automatically.
  - One line about folders in Help → Guide, in every Guide language.
- **Ruled out:** Virtual folders kept only in Studio; a one-time automatic move of existing downloads at first start (it could not tell an account database from a user file of the same name, would change sync locators and, on Linux and macOS, move linked collection files); deleting a folder with databases in it; folder paths in drop-downs outside the Library.
- **Felix's reason (verbatim):** feedback sheet row 13 (29.11.2026, Wunsch, a user's words): "Ich hätte gerne eine Ordnerstruktur für die Bibliothek, um zB alle Onlinepartien-Datenbanken zu gruppieren und die Übersichtlichkeit zu verbessern." Felix, 2026-11-30: "What do you think about this? Is it worth building?"; on the plan: "For the plan, go with your recommendations above for the two questions and see if anti-gravity agrees with them."; after the agy-reviewed plan: "I agree with your decisions. Do you want to build it here in this terminal or with a handover prompt in a new terminal? You should build this inline and then at the end use grog lenses for the review."
- **Agent decisions inside that frame (not Felix's wording):** the recommendations Felix accepted (real folders, downloads filing themselves, no automatic move) and `d-20261130-82` to `d-20261130-92` in `tasks/decisions.md`; plan `tasks/plans/2026-11-30-database-folders.md`.
- **Date:** 2026-11-30.

## 2026-11-30 — Coach platform step 5a — importing notes into the notebook

- **Question:** May a player bring the notes they keep elsewhere, such as a Word document with training principles, into the notebook, with the connected AI model sorting them into entries?
- **Choice:**
  - "Import notes…" in the Notebook's menu reads a Word document, a text file, a Markdown file or pasted text. The model reads it part by part and proposes principles, lessons, notes and a training plan in the player's own words.
  - Before anything is saved, a review shows every proposal sorted by kind, marks what is already in the notebook, what appears twice, and what the model calls the same or contradictory, and lists what was left out. The player switches proposals on or off, edits them, and saves.
  - Nothing is sent before the button that names the provider; the personal coach's notice names imports.
- **Ruled out (for now):** PDF files, pictures in a document (step 5c), game notes from a document (step 5b makes game notes from games), lessons with positions from prose, importing a training log.
- **Felix's reason (MANDATE of the plan, 2026-11-28, verbatim):**
  1. "many players have some kind of notes … should be able to import … or a training philosophy".
  2. "What I imagine is to no longer keep everything into this Word document … keep a record like this inside Studio."
  3. On his own document: "it's completely fine for me if you take my notes and import them, because I will import them anyway later … feel free to import them at the end."
  4. "I just want to offer the platform to do this", not "preset how you should train".
  5. Process: "decide everything that comes up on your own".
- **Recorded as his decisions (the plan's MANDATE lines marked "as recorded", not his words):** question 7 of 11, the import shows a review, sorted by kind, with duplicates, contradictions and exclusions, before anything is saved, answered "As you recommend."; question 1 of 11, structured entries (principle, lesson, game takeaway, plan item, session note, free note) rather than free pages, answered "As you recommend."
- **Agent decisions inside that frame (not Felix's wording):** D1–D8 of the plan as `d-20261130-98`; the bundle growth as `d-20261130-81`, `d-20261130-94` and `d-20261130-97`; the wording of the model's instructions, the notice sentence and the review's texts; the acceptance key `personal-coach-notice-accepted-v5`; plan `tasks/plans/2026-11-28-coach-5a-import-notes.md`.
- **Date:** 2026-11-30.

## 2026-11-30 — Tournaments tab: open and edit games, one word for tournaments

- **Question:** In a database's Events tab, should the selected tournament's game list open and edit games like the Games tab, and should the tab be called "Tournaments"?
- **Choice:**
  - The tournament's game list behaves like the Games tab: a click selects a game, Enter or a double-click opens it, the arrow keys move through the games while one of them has focus, and a pencil beside the eye or F2 opens the existing Edit game data dialog for one game. Linked games stay read-only.
  - The tab and the PGN Event field use the tournament word in every language ("Turniere"/"Turnier", "Tournaments"/"Tournament", …), matching the player card's Tournaments tab. The Guide says how to open and edit a tournament's games, in every Guide language.
  - "Show in game list" stays for the full game card, delete and filters.
- **Ruled out:** Editing a whole tournament at once (renaming it or changing its site for all its games); the tester confirmed they meant single games. Showing the full Games list inside the tournament card.
- **Felix's reason (verbatim):** feedback sheet row 25 (30.11.2026, Verbesserung, a user's words): "In der Datenbankübersicht, Reiter "Ereignisse" Wenn ich ein Turnier auswähle und rechts die Partien dazu sehe, will ich die Infos anpassen können und die Partien öffnen können, wie im Parten-Reiter. Außerdem würde ich den Reiter gerne "Turniere" nennen. Ereignisse ist sehr unüblich im Schachkontext." Felix: "Review the plan with anti-gravity and then give me a final recommendation of what you both agree on doing."; on the language question: "I think it's sensible to rename everything, right? All languages."; the tester's answer he forwarded: "Nein, ging mir schon um die Partien  wie F2 in chessbase"; "If not, then you can build everything now."; "Full auto on a separate Worktree."
- **Agent decisions inside that frame (not Felix's wording):** the agy-reviewed plan (focus-scoped arrow keys that the outer tournament list yields to, the shared Edit game data hook, the tournament word chosen per language from the player card's existing Tournaments strings).
- **Date:** 2026-11-30.

## 2026-12-01 — Coach platform step 5b — game notes from the player's annotated games

- **Question:** May the Coach turn the games a player annotated themselves over the years into game notes, so the mistake tally starts with the player's history in it?
- **Choice:**
  - "Notes from my annotated games…" on the Notebook's Game notes tab looks through one source of the player's games for their own games with comments and no game note yet. The model turns what the player wrote in each game into a conclusion and takeaways in the player's words and kinds of mistake.
  - Before anything is saved, a review shows every proposed note; the player switches notes on or off, edits them and saves. An existing game note is never overwritten.
  - Nothing is sent before the button that names the provider; each game is sent with its comments, one at a time. The personal coach's notice names this.
- **Ruled out (for now):** games without comments; principle marks for old games; a background job; positions from pictures (step 5c).
- **Felix's reason (MANDATE of the plan, 2026-11-28, verbatim):**
  1. On how he annotates: "I thought that white is better… this sign for equality".
  2. On his own material: "feel free to import them at the end."
  3. "I just want to offer the platform to do this", not "preset how you should train".
  4. Process: "decide everything that comes up on your own".
- **The frame he accepted (the agent's words after reading his games, not his):** "Your mistake categories become the Coach's. … continue your tally automatically."
- **Recorded as his decisions (the plan's MANDATE lines marked "as recorded", not his words):** history import of his existing annotated games, answered "yes definitely"; question 7 of 11, an import shows a review before anything is saved, answered "As you recommend."
- **Agent decisions inside that frame (not Felix's wording):** D1–D7 of the plan as `d-20261201-04` (only what the player wrote, no principle marks for old games, one game per call and 200 per run, 40 characters of comments, the renderer drives the run, an existing note and the newer of two games with the same moves win, a game too long with its comments is left out); the bundle growth as `d-20261201-03`; the wording of the model's instructions, the notice sentence and the dialog's texts; the acceptance key `personal-coach-notice-accepted-v6`; plan `tasks/plans/2026-11-28-coach-5b-game-history.md`.
- **Date:** 2026-12-01.

## 2026-12-01 — Coach platform step 5c — positions from the pictures of an imported document

- **Question:** May the notes import turn the chess-board pictures of a player's Word document into lesson positions?
- **Choice:**
  - The import keeps the pictures of a Word document (at most 200, as small copies, only while the import is open) and shows on a proposal the picture it speaks about.
  - "Read the position with <provider>" on a proposal, or "Read all positions", sends that picture to the provider and shows the read position on a small board beside it; the player corrects it and makes it part of the lesson with "Use this position". Nothing is read or used without the player's click.
  - The lesson keeps the position, never the picture. The personal coach's notice names that a picture is sent when its position is asked for.
- **Ruled out (for now):** PDF files; reading pictures together with the text; storing pictures in the notebook.
- **Felix's reason (MANDATE of the plan, 2026-11-28, verbatim):**
  1. Question 6 of 11, lessons with positions: "…maybe we should include it. And if we include it, then yes, as you recommend."
  2. "many players have some kind of notes … should be able to import".
  3. On his own document, which holds 168 pictures: "feel free to import them at the end."
  4. Process: "decide everything that comes up on your own".
- **Recorded as his decision (the plan's MANDATE line marked "as recorded", not his words):** the recommendation he accepted with quote 1: lessons with positions are included; old pictures become positions only on confirmation.
- **Agent decisions inside that frame (not Felix's wording):** D1–D5 of the plan as `d-20261201-10` (only on confirmation, the pictures in memory within 1,024 px, 200 pictures and 24 MiB, the position replaces the picture, a picture read only on request, no modelled uncertainty); the bundle growth as `d-20261201-06`; the wording of the notice sentence and the review's texts; the reader's instructions reused unchanged from step P1; the acceptance key `personal-coach-notice-accepted-v7`; plan `tasks/plans/2026-11-28-coach-5c-pictures.md`.
- **Date:** 2026-12-01.

## 2026-12-01 — Version history and restore for important files

- **Question:** A user asked for a backup function with history and restore for important databases (their White and Black repertoires and their tournament games). Should Studio keep earlier versions of files and let the user restore them?
- **Choice:**
  - Before Studio changes a file, it saves the previous state as a version, at most once per file per hour. It keeps the newest 30 versions of a PGN file and the newest 5 of a database, with separate disk budgets for PGN files and databases (oldest go first).
  - On automatically for every Library PGN file. Databases: a per-database switch "Keep version history", off by default; on a large database the first change in each hour waits for the copy. Linked collections are never versioned (their PGN carries the history).
  - A repertoire version includes its practice progress, and Restore puts both back.
  - "Version history" sits beside Rename/Move/Trash in the PGN file panel and in the database sidebar's Actions. The list shows date and time, games and size. Restore first saves the current state as a version, so a restore is undoable; when the current database cannot be saved (damaged), Studio asks before restoring anyway. Restore as copy makes a new file next to the original; a repertoire copy keeps its type and colour but no practice progress.
  - History follows a file through renames and moves in Studio and a same-folder rename outside Studio. Versions of a file deleted or moved away outside Studio stay under Settings → Folders → Version history ("Versions of removed files") with Restore as copy and Delete; Settings also shows the space used and "Delete all versions".
- **Ruled out (for now):** a backup folder on a cloud drive; history of the website copy (Library sync); a read-only preview tab.
- **Felix's reason (verbatim):** feedback sheet row 20 (29.11.2026, Wunsch, a user's words): "Eine Backup-Funktion für wichtige Datenbanken (Für mich wären das Repertoire Schwarz und Weiß und meine Turnierpartien-Datenbank) mit History und Wiederherstellung." Felix, 2026-12-01, after the agy-reviewed recommendation: "Alright, I want to follow exactly your recommendations."
- **Agent decisions inside that frame (not Felix's wording):** the store, limits, capture points and restore mechanisms as `d-20261201-07`; database files keeping their stable key across an outside rename as `d-20261201-08`; tabs of a restored PGN file reconcile through the existing file-freshness poll (clean tabs reload, tabs with unsaved changes get the existing conflict choice).

## 2026-12-01 — One repertoire tree instead of many files (feedback sheet tab "Repertoire-Funktion")

- **Question:** Should a repertoire be one tree in the background that the player works on part by part, instead of many files the player has to search through and keep apart?
- **Choice (R1–R9, the agent's recommendations Felix accepted):**
  - R1. The single tree is a new kind of repertoire beside file repertoires. The way in is combining existing files. File repertoires keep working.
  - R2. Two own replies marked "confirmed" both count as correct in training.
  - R3. Different comments on the same move in two files are both kept, joined, never dropped silently.
  - R4. The board edits the one tree directly. It is a window on the part below the chosen position, not a copy that is synchronised back.
  - R5. The moves leading to the chosen position show as one plain line with their comments and no side lines; everything noted after the position follows in full.
  - R6. A branch that starts at a named position opens folded as one line with its name and line count and can be unfolded in place; small trees open fully; a board opened very early therefore reads like a table of contents.
  - R7. Folders and named links are one concept: named positions with line, learned and due counts.
  - R8. Combining keeps the original files.
  - R9. "Add variations to a repertoire" from any board, merging into the repertoire.
- **After the plan review:**
  - D1. The overview lives inside the board tab, not in a separate window. Felix wants to see it before judging it.
  - D2. No separate learn mode.
- **Ruled out:** a separate overview window (D1, for now); a separate learn mode (D2); a copy of the tree that is synchronised back (R4).
- **Felix's reason (verbatim, 2026-12-01, plan MANDATE):**
  1. "he doesn't want to use the files anymore, that's the whole idea."
  2. "currently, when I want to edit a line, I have to first look for the correct file in my folder, and then I have to edit this file."
  3. "maybe sometimes I don't know in what file I saved what variation and there can be an overlap between different files because when they are similar they may be covering the same variations in the same positions and I just don't notice."
  4. "Should I only see the 10 moves that lead to this position with all the comments that I have exactly for those moves? But no sub-variations or no variations until this point. And only after that following everything that I have after this position."
  5. Accepting R1–R9: "I want to do the new kind of repertoire as you recommend." and "About point two and three, I also like your recommendation." and "your recommendations sound good".
  6. After the review: "All right, let's build everything as you recommend. And yes, let's try it with not a separate window, but one board tab instead as you recommend. Let's see how it goes."
- **Source:** a chess-club friend's written concept in the feedback sheet's tab "Repertoire-Funktion" (German), e.g. "Diese Links sollen mit Eröffnungsnamen/-varianten benannt sein." and "Hier soll es auch eine Option geben die Doppelten Varianten als 'bestätigt' zu markieren".
- **Agent decisions inside that frame (not Felix's wording):** the plan `tasks/plans/2026-12-01-repertoire-single-tree.md` (agy-reviewed in four rounds); T1, T2, T4, T6 and T7 as `d-20261201-12` to `d-20261201-16`; the bundle growth as `d-20261201-11`.
- **Built so far:** phases 1–4 (node marks, focus and folding, counts and the named-position list, practice rules). Phases 5–8 (the single-tree file kind, combining, adding lines from any board, Guide and release notes) follow.
- **Date:** 2026-12-01.

## 2026-12-01 — Coach platform step 6 — files attached to training materials

- **Question:** May the personal Coach read the files of a player's training materials (books as PDFs, courses as PGN files, own notes), on demand?
- **Choice:**
  - A training material can hold one file: a Word document, a text or Markdown file, a PDF or a PGN file. The action shows only with the personal Coach on; attaching is the consent, removing the file takes it back.
  - Studio reads the file once and keeps its text on this computer in parts with a table of contents, in a store of its own. It keeps neither the file nor its path, only its name. Nothing is sent when a file is attached.
  - In a question, the Coach looks at the table of contents, searches the text and reads single parts, at most eight per question; only those parts go to the provider of that turn, with the file's name. The Coach names the material and the part or page, presents a file's statements as its author's view, quotes briefly and treats the text as data.
  - The personal coach's notice names this; the player accepts it once more.
- **Ruled out (for now):** scanned PDFs, pictures and diagrams (they need a model call per page); keeping or opening the original file; e-book and ChessBase formats; a summary or any model call at attach time; the file's text in the notebook's export and backups; a switch per material.
- **Felix's reason (MANDATE of the plan, 2026-11-29, verbatim):**
  1. ~16:25: "most chess players already have some training material, some PDFs, some notes, some courses. Will there be a way to include the training material into the coach? with this I mean as well the training material that I have already gone through so that the coach knows what I have trained in the recent weeks or months and as well the training material that for example I bought the courses I bought and the books so that he knows what's available".
  2. On the two proposed steps, the second being "a file attached to a material, read on demand", ~16:35: "Yes to both."
- **Standing frame he set earlier (verbatim):** "I just want to offer the platform to do this" (2026-11-28); "this whole feature should be independent of the model I use. So nothing should be saved in the model's memory somewhere in the cloud." (2026-11-28); "someone who has the coach activated, he wants the coach to have full access to everything." (2026-11-29); "decide everything that comes up on your own" (2026-11-28).
- **Decided by the orchestrating session on Felix's behalf (not Felix's wording):** D1–D11 of the plan as `d-20261201-22` to `d-20261201-32` (the text kept, not the file or its path; a store of its own outside the notebook; one file per material; attaching as the consent with the action only with the personal Coach on; no scanned PDFs, pictures or diagrams in this step; PDF text through the library already in the product, in the child process; part-by-part reading with at most eight parts per question and a search; no index; the files' text outside the export and backups; the store's open policy; a material's Word file read as text only); the PDF measurements and bounds as `d-20261201-21`; the bundle growth as `d-20261201-33`; the wording of the notice sentence, the instructions and the view's texts; the acceptance key `personal-coach-notice-accepted-v8`; plan `tasks/plans/2026-12-01-coach-6-material-files.md`.
- **Date:** 2026-12-01.

## 2026-12-01 — Coach platform step 7 — a conversation with the personal Coach costs fewer tokens

- **Question:** A follow-up question to the personal Coach cost about as much as the first one (the background information, the games digest and the board went out again with every question, and the Coach looked the same things up again). May Studio keep what a conversation already sent and send only what is new?
- **Choice:**
  - Within one conversation of a window, Studio keeps in its memory what it sent to the provider: the earlier messages exactly as sent, the answers, and a record of what the Coach looked up for the previous question. A follow-up sends that conversation again unchanged, plus only what changed and the new question; the same board position is not searched again.
  - Studio keeps no conversation at a provider: every request carries the conversation itself, and the sign-in routes ask the provider not to store it, as before. Nothing new in kind is sent. The text of an attached file is never kept beyond its question. On the ChatGPT sign-in, each request carries a cache key derived from the conversation (no data of the player).
  - Studio writes one line of numbers per question to its log (rounds, tool calls, tokens), for measuring. No token number is shown, and nothing visible changes.
- **Ruled out:** storing a conversation at the provider; summarising a conversation with a model call; continuing a conversation after its window closed (its kept copy cannot be reached again and leaves Studio's memory as the least recently used or when Studio exits); a token display; the classic board Coach and the Assistant.
- **Felix's reason (verbatim, plan MANDATE, numbered as in the plan; its quote 3 is the standing frame of 2026-11-28 recorded under step 6 above):**
  1. 2026-12-01, after learning that the background information goes out with every question: "With not using any memory, I just meant that I don't want to rely on the memory that is there. I mean a long-term memory so that the cloud memory stores my training plan and my weaknesses and my openings and stuff like this. But it would be completely fine for me to store everything within one conversation."
  2. Same message: "I just suspect that it uses much more quota. That's why I was hesitating a bit. Because if a user just argues or talks to the model and asks simple questions, so why not this move and what's the plan and explain that and many questions, small questions in one session, this could be quite a waste of tokens."
  4. 2026-12-01, on the orchestrator's proposal ("keep what the Coach looked up inside the conversation, and tell the provider to cache the unchanged beginning"): "Alright, yes, I'm fine with all those changes, but review them first with anti-gravity." and "I think it's the easiest from now on that you decide those things completely on your own … always review them with anti-gravity the plan review with model neon effort medium and then when you both approve i'm fine with your decision".
- **The design is the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-01-coach-7-conversation-economy.md` (agy-reviewed in three rounds, gemini-4-neon at effort medium), its agent decisions D1–D12 as `d-20261201-40` to `d-20261201-51`, and the wording of the three new instruction rules (five sentences).
- **Date:** 2026-12-01.

## 2026-12-02 — Coach platform step 8 — repairs from the first real run

- **Question:** The first real run of the personal Coach (2026-12-01) showed a narrow notice of one long paragraph, a notes import that lost proposals and took tables for entries, an annotated-games import that read Lichess's analysis sentences as the player's words, a Coach that wrote many notes of figures, and "Plan it with the Coach" proposing a plan without asking. What changes?
- **Choice:**
  - The personal Coach's notice is wider and set in sections by when something is sent; the settings row can turn the personal Coach on for a connection, through the notice.
  - The notes import keeps up to 150 entries per part, says apart why entries were not imported, reads a long text to its end in a second run, leaves out tables of names and results, and finds entries that say the same as one already in the notebook. For that it sends the titles and beginnings of the notebook's principles, lessons and notes (not the Coach's notes); the notice names this, and every player accepts it once more.
  - The annotated-games import leaves out Lichess's analysis sentences, makes one takeaway per move, gives an empty conclusion where the player wrote no summary, and opens on the source last read from.
  - The Coach keeps few notes, only of what cannot be looked up again, asks for the weekly time and the goal before it proposes a plan, and "Plan it with the Coach" asks whether to start a new conversation like the other starts.
- **Felix's reason (plan MANDATE, verbatim):**
  1. 2026-12-01, on the notice dialog (he sent a screenshot of the narrow dialog with one long paragraph): "Is this so narrow on purpose? Or should we make it a bit wider to make it better to read?" and, on the orchestrator's sketch of a wider dialog in sections: "I think we should anyway make it a bit more structured and like you said above a bit wider and maybe structured. That's all fine. But of course you have to settle the content of the text first by trying this."
  2. 2026-12-01, on the orchestrator's list of defects and recommendations from the real run: "Alright, yes, I'm fine with all those changes, but review them first with anti-gravity. I think it's the easiest from now on that you decide those things completely on your own because you already know. … always review them with anti-gravity the plan review with model neon effort medium and then when you both approve i'm fine with your decision … if i want to change something later i can still change it".
- **The details are the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-01-coach-8-real-run-repairs.md` (agy-reviewed), its agent decisions D1–D14 as `d-20261202-04` to `d-20261202-17`, the orchestrator's decisions (a) to (d) as `d-20261202-18` to `d-20261202-21`, the bundle ceiling as `d-20261202-03`, the wording of the notice, the instructions and the views' texts, and the acceptance key `personal-coach-notice-accepted-v9`.
- **Date:** 2026-12-02.

## 2026-12-02 — Coach platform step 7b — repairs to the conversation economy after the real measurement

- **Question:** The real run of step 7 (2026-12-02) showed that a small follow-up still cost about 30,000 input tokens because every question's look-ups stayed in the conversation in full, that "what is my worst opening by results?" failed after six rounds of paging through games, and that a board answer named its own short search's figures where the review held others. What changes?
- **Choice:**
  - Only the newest look-ups of a conversation stay in it in full (within 24 KiB); older ones keep only the names and arguments of their calls, and the Coach looks one up again when it needs it.
  - The last step of a question tells the model to answer from what it has instead of looking up more; a question no longer fails only because the steps ran out while the model could have answered.
  - `find_games` can count the player's reviewed games by opening and colour, with wins, draws and losses, in one call.
  - At the board, the Coach names the review's figure for a move the review holds.
  - Nothing visible changes, no token number is shown, nothing is stored at a provider, and the notice stays as step 8 left it.
- **Felix's reason (verbatim):** the quotes are recorded under step 7 above (2026-12-01: "I just suspect that it uses much more quota. …", "… it would be completely fine for me to store everything within one conversation." and "I think it's the easiest from now on that you decide those things completely on your own … always review them with anti-gravity the plan review with model neon effort medium and then when you both approve i'm fine with your decision"). Felix said nothing about step 7b itself.
- **The design is the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-02-coach-7b-conversation-economy-repairs.md` (agy-reviewed in two rounds, gemini-4-neon at effort medium), its agent decisions D1–D7 as `d-20261202-23` to `d-20261202-29`, and the wording of the instruction sentences and the last-step line.
- **Date:** 2026-12-02.

## 2026-12-02 — One repertoire tree: follow-up (names, chapter comments, Start hint, Library root, several own replies)

- **Question:** Combining Felix's real repertoire folders (copies, 2026-12-02) showed names that read poorly (a file's name on 1. e4, one chapter title on up to seven sibling positions, file names with their "Weiß_" prefix), one chapter's comment as the root comment of the whole tree, a "mark as Start" hint on every tree, a Library root that could not be combined, and 42 / 39 own replies marked for review, 41 / 38 of them side lines from inside one chapter. What changes?
- **Choice:**
  - Names: a chapter title goes once on the move where all chapters carrying it leave every other chapter (not on the deepest position they share, which put "2...Dxd5" on 3. Nc3); chapters of one title that leave the others at different places name each place. A file's name goes, per group of its chapters, on the deepest position they share that no other file passes through; a single outlier chapter (1. b3 in the Caro-Kann file) no longer removes it. Text all file names begin with is dropped when it ends in `_ - – : .`. Measured: White 66 → 58 names, Black 46 → 30.
  - A chapter's comment before its first move goes on the position named after the chapter, else its own first position; a chapter without moves keeps it on the root. Arrows and evaluations of the start position stay on the root.
  - Start: a Start mark keeps its meaning in a tree (practice only below it), so "Mark as start" and the before-Start notice stay; the Build view no longer asks a single tree to mark a Start, because the tree holds the whole repertoire and "Train this part" trains one part.
  - The Library page offers "Combine into one repertoire…" for the Library root's files when nothing is selected.
  - Several own replies: combining marks nothing for review; a reply a file played as its main move beside the tree's answer gets the keep mark, so practice accepts it as before; a side line of a file stays a plain variation (practice treats it as its file did). The tree statistics line shows "Several replies: N" (positions), "M not accepted" (replies practice does not accept yet, a jump to the reply), "Keep this move" with the cursor on such a reply and "Keep all (k)" for the part in view, one undo step. Replies marked ?, ?? or ?! are "why not" lines: never counted, never kept in bulk or by combining, and never marked for review by any merge. Counting and keeping are stated where practice asks (the first occurrence of a position); a reply only at a transposed occurrence is not counted. "Add lines to a repertoire…" and PGN merges still mark a differing reply for review.
  - Studio limits stay: every figure of both real trees is below half of every Studio limit (measured, see the build ledger row).
- **Felix's reason (verbatim, 2026-12-02, after reading the report of the finished build):**
  1. "Alright, you can fix everything as you recommend. Again, make a review with Antigravity before you implement anything."
  2. "And I think from here on fix everything on your own. … fix those full auto … and then present me a final result when everything is done and you fixed it as you thought fits best"
  3. "you say that there's a limit of five megabyte you can also change those things to whatever fits best if we need a higher limit then change it to a higher limit you feel free to do this"
  4. "you said sometimes my own preparation has several options that is on purpose and actually in my files those are rather rarely but for other players they might be much more often because other players don't only play one line they prepare different moves … so this is quite common it has to to be dealt with all the time, that I can have several preparations of my own for a specific opponent's move."
- **The details are the agents', not Felix's wording:** items 1 to 4 are recommendations Felix accepted with quote 1; item 5 (several own replies) is the orchestrating session's reading of quote 4, refined in this run's plan review: plan `tasks/plans/2026-12-02-repertoire-tree-followup.md` (agy-reviewed in four rounds, all lenses approved), decisions E1 to E11 there. Deviations from the orchestrating session's order, with reasons: a title goes on the leaving move, not the deepest shared position (measured); combining no longer marks a file's own side lines for review, because 41 of 42 marks were exactly those and a mark adds nothing the file did not already say; keep marks go only where practice asks, never on the root (a mark there does nothing); a merge never marks a ?/??/?! reply.
- **Date:** 2026-12-02.

## 2026-12-02 — Coach platform step 9 — a Coach answer links to the player's games

- **Question:** In both real runs, "Show me my most recent loss and tell me where it went wrong." was answered with the game named in words and a raw Markdown link to lichess shown as plain text; nothing led to the game in the player's own database with its review. How does an answer point to a game?
- **Choice:**
  - The personal Coach marks a game it points to with `[[game:<id>]]`, using only identifiers it was given; Studio resolves the mark on this computer against the player's own review cache (by `read_game`'s rule) and shows a button there, labelled by Studio with the players and the date from the cache. A click opens the game from the player's own source with its Review panel in front, as Coach → My games does; from a board panel in a new tab.
  - A mark Studio cannot resolve is removed from what is shown without a notice; the game stays named in words. At most twelve game links in an answer.
  - The instructions tell the Coach not to write web addresses or Markdown links unless the player asks for an address; an address in an answer stays plain text and is never clickable. The game sheet keeps its `Site` header.
  - Nothing new is sent to a provider beyond that one fixed instruction paragraph; the notice and its acceptance key stay as step 8 left them. The Guide's personal Coach section says that a named game opens from the answer.
- **Felix's reason (verbatim):** the quotes are recorded under step 3 and step 7 above (2026-11-28: "the coach should really know my playing style. He should know my last games, he should know my mistakes, he should know my training plan"; 2026-12-01: "I think it's the easiest from now on that you decide those things completely on your own […] always review them with anti-gravity the plan review with model neon effort medium and then when you both approve i'm fine with your decision"). Felix said nothing about step 9 itself.
- **The design is the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-02-coach-9-game-links.md` (agy-reviewed in three rounds, gemini-4-neon at effort medium), its agent decisions D1–D8 as `d-20261202-36` to `d-20261202-43`, the wording of the instruction paragraph, the button's accessible name, the "game" word and the Guide sentence (by the build session).
- **Date:** 2026-12-02.

## 2026-12-02 — Equal names in the list of named positions show the moves that tell them apart

- **Question:** On the combined trees of Felix's real folders several named positions of one tree carry the same name, because several chapters have the same title and do not form a group of their own (White: "abgelehnt" four times under "Morra Gambit", "Leningrad" four times under "Bird", "1...d5" three times; Black: "1.d4" five times under "Holländisch", "1.d4 ohne g3", "Abtausch" and "Vorstoß" twice each). The list of named positions (Library card of a single tree, Practice → Build) showed only the name and the line count, so these entries could not be told apart without opening each one. The same happens to any player who gives two positions the same name by hand. How are they told apart?
- **Choice:** When two or more entries of one list carry the same name, each of those entries also shows, dimmed like the counts and directly beside the name, the shortest end of its line that no other entry of that name ends with. Usually that is just the move the name sits on ("abgelehnt 3... Sf6", "abgelehnt 3... d3"). Where two of them sit on the same move, the line reaches back to where they part ("Abtausch 2. d4 d5 3. exd5", "Abtausch 2. Sf3 d5 3. exd5"; "Holländisch 1. d4 f5", "Holländisch 1. Sf3 f5"). A line longer than three moves shows only the move where it parts and its own move, with "…" between them. An entry whose name occurs once in the list stays as it was. Moves use the reader's piece letters and the app's usual number format; numbers are counted from the tree's start position. Stored names and what combining proposes do not change. Both places get it from the one shared list component. No Guide change: its sentences stay true; the CHANGELOG's unreleased single-tree entry names it.
- **Felix's reason (verbatim, 2026-12-02):** "And I think from here on fix everything on your own. So when the problem comes up like the ones you described above they obviously need fixing. so fix those full auto as always in new opus sessions with review or make a plan first review it with anti-gravity and then the implementation in opus sessions and do this without waiting for me and then present me a final result when everything is done and you fixed it as you thought fits best"
- **The design is the agents', not Felix's wording:** the orchestrating session decided the move label; the build session changed two things, as the order allowed. (1) The moves sit beside the name instead of before the counts at the right edge, so a name and what tells it apart are read together and the right column stays the counts. (2) On Felix's two combined trees, 16 of the 36 entries whose name repeats sit on the same move as another entry of that name (White: "3...Sf6", "3...g6", "3...c5", "2...Sf6" and "3...e5" each twice, under different openings; Black: "Abtausch" and "Vorstoß" under the Caro-Kann after 2. d4 and 2. Sf3, "Holländisch" after 1. d4 and 1. Sf3), so the move alone would not have told them apart. The shortest distinguishing end of the line gives the decided single move wherever that suffices.
- **Date:** 2026-12-02.

## 2026-12-02 — Coach platform step 10 — a start card and a setup conversation that ends with a plan offer

- **Question (Felix, verbatim):** "Do we already have something like a starting onboarding dialog or something like this for users who download the studio for the first time, they connect their AI subscription and then they open the coach. Is there some kind of onboarding or a button to click through the starting questions, something like this, so that they They know what to do with the coach and the coach guides them and asks them some questions about their training plan, their goal. Is this already automated so that the users easily find this?"
- **Recommendation it answered:** the orchestrating session described what exists and recommended a clear start card in the Coach panel in place of the bare empty line ("Let the Coach get to know you: a few questions, about two minutes"), a setup conversation that ends by offering to plan the training, and that all of it can be skipped.
- **Felix's answer (verbatim):** "Yes, build it like you recommend"
- **Choice:**
  - In the dock's empty personal Coach conversation, while the Coach holds no note about the player, a start card ("Let the Coach get to know you", a short text, "Start", "Not now") replaces the bare "Set up the Coach" button; "Start" sends the same fixed first message as the button did. "Not now" is remembered on this computer and leaves the small button as the way back. The board's Coach tab gets no card.
  - The setup conversation says first that a few short questions come and that any can be skipped, does not ask a skipped question again, and ends with a short summary and one offer to propose a plan, never a proposal made unasked. The answer after a proposal no longer claims that the plan is in the editor.
  - Nothing new is sent to a provider beyond the changed fixed instruction text; the notice and its acceptance key stay as they were. The Guide's personal Coach section describes the card.
- **The design is the orchestrating session's, not Felix's wording:** every detail (the texts, where the card shows, what "Not now" does, the wording of the instructions) is the orchestrating session's under Felix's delegation of 2026-12-01 (quoted under step 9 above): plan `tasks/plans/2026-12-02-coach-10-onboarding.md` (agy-reviewed in two rounds, gemini-4-neon at effort medium), its agent decisions D1–D7 as `d-20261202-47` to `d-20261202-53`; the card's texts, the instruction sentences, the `propose_plan` description and the Guide bullet by the build session.
- **Date:** 2026-12-02.

## 2026-12-02 — Coach platform step 11a — repairs of "Import notes…" from the third real run

- **Question:** The third real run (2026-12-02) showed that Felix's own notes document (73 MB, 168 pictures) was refused as too large, that 30 KiB of pasted text took 511 s because the parts were read one after another, that remarks about single games of a results table became entries, that the same line came back as several cards, and that advice for different kinds of opponents was marked as a contradiction. What changes?
- **Choice:**
  - A Word document of up to 256 MiB is accepted (notes import and training materials); every bound on what is unpacked from it stays.
  - Up to three parts are read at the same time; the results come out in the document's order, and after a rate refusal the rest is read one part at a time. The status line says "Reading parts N to M of T…" while several parts are read.
  - The part instructions leave out a remark that only rates one game of a table with that game's row, and make one entry of a line that stands in the notes several times.
  - Proposals that repeat an earlier one exactly (kind, title, body and picture) are left out and counted in the review; near repeats keep the "Double" mark.
  - The comparison sees each proposal's group (the player's own heading), so advice under different headings for different situations is not marked as a contradiction. This is the only thing sent that was not sent before, and it is text of the notes the parts already sent to the same provider; the notice and its acceptance key stay as they are.
- **Felix's reason (verbatim):** the quotes are recorded above: 2026-11-28 under the Coach platform ("the coach should really know my playing style. … he should know my training plan", his own notes as part of the notebook), 2026-12-01 under step 7 ("I just suspect that it uses much more quota."), and 2026-12-01 under step 8 ("I think it's the easiest from now on that you decide those things completely on your own … always review them with anti-gravity the plan review with model neon effort medium and then when you both approve i'm fine with your decision"). Felix said nothing about step 11a itself.
- **The design is the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-02-coach-11a-notes-import-repairs.md` (agy-reviewed in three rounds, gemini-4-neon at effort medium), its agent decisions D1–D6 in `tasks/decisions.md`, and the wording of the instruction sentences, the status line and the review's line about repeats.
- **Date:** 2026-12-02.

## 2026-12-02 — Coach platform step 11b — debrief repairs from the third real run

- **Question:** In the third real run a debrief of a reviewed 40-move game took 145 s to the first text, six rounds and 107,853 input tokens, because every engine check was written as a line from move 1; nothing after move 20 could be checked; the activity line printed whole lines; the Coach proposed a second takeaway on a move the player's note already covered, so the mistake tally counted it twice; and the proposal card did not show that its note was saved. What changes?
- **Choice:**
  - The personal Coach's two board tools can start from a move of the game (`at`, move number and side); the game's main line is used on this computer only, and the provider still sees the game as PGN. The board Coach is unchanged.
  - A debrief uses the review's figures first and checks only what the review does not hold, from the move in question; answers do not talk about tools or their limits; the Coach builds on the player's existing game note.
  - The activity line is one short numbered line, at most eight half-moves of a line, also for the board Coach.
  - A proposed takeaway for a move the note already covers joins the player's takeaway on a new line (the player's words and kind of mistake first, only the added words ever cut); nothing is saved without the player pressing Save.
  - After a save the card says "Saved to the game note" on every surface and opens the saved note in a board panel; the mark lives with the conversation in memory.
  - Nothing of a new kind is sent to a provider; the notice and its acceptance key stay as they were.
- **Felix's reason (verbatim):** the quotes are recorded under step 3 and step 7 above (2026-11-28: "the coach should really know my playing style. He should know my last games, he should know my mistakes, he should know my training plan"; 2026-12-01: "I just suspect that it uses much more quota. […] this could be quite a waste of tokens." and "I think it's the easiest from now on that you decide those things completely on your own […] always review them with anti-gravity the plan review with model neon effort medium and then when you both approve i'm fine with your decision"). Felix said nothing about step 11b itself.
- **The design is the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-02-coach-11b-debrief-repairs.md` (agy-reviewed in three rounds, gemini-4-neon at effort medium), its agent decisions D1–D7 as `d-20261202-62` to `d-20261202-68`, the instruction sentences, the description of `at`, the error sentences and the texts the player reads (by the build session).
- **Date:** 2026-12-02.

## 2026-12-02 — Coach platform step 12 — the ChatGPT sign-in route reuses the provider's cache

- **Question:** A measurement on a ChatGPT sign-in (2026-12-02, model `gpt-6.2-sol`) showed that the route cached nothing as Studio sent its requests: every request of a conversation was billed in full. Two per-conversation request headers turned the provider's cache on, and the instructions as the first item of the conversation instead of a separate field raised the cached share to about 70 % (small follow-ups about 90 %). Does Studio send that shape?
- **Choice:**
  - On the ChatGPT sign-in route, the personal Coach's requests carry two identifiers per conversation in the headers `session-id` and `thread-id`, derived from the conversation's cache key by a one-way hash, and send the same instructions text as the first item of the conversation. The Grok route, API keys and every other request stay as they were.
  - If the provider refuses that shape, the same question is asked once more as before, and the shape is not tried again while Studio runs.
  - Nothing asks the provider to keep a conversation; nothing visible changes; there is no setting; the notice and its acceptance key stay as they were. The website's privacy text gains one sentence about the two identifiers.
- **Felix's reason (verbatim):** his question, 2026-12-01, as relayed by the orchestrating session in the plan's MANDATE: "is really everything sent with every call or is there some kind of cache so that not for every call within an ongoing conversation every information has to be sent new?" His other words on this are recorded under step 7 above (2026-12-01: "I just suspect that it uses much more quota. […]", "[…] it would be completely fine for me to store everything within one conversation." and "I think it's the easiest from now on that you decide those things completely on your own […]") and under the Coach platform (2026-11-28: "this whole feature should be independent of the model I use. So nothing should be saved in the model's memory somewhere in the cloud."). Felix said nothing about step 12 itself.
- **The design is the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-02-coach-12-provider-cache.md` (agy-reviewed in three rounds, gemini-4-neon at effort medium), its agent decisions D1–D7 as `d-20261202-72` to `d-20261202-78` (D2, `d-20261202-73`, supersedes step 7b's `d-20261202-25`).

## 2026-12-02 — Single-tree repairs A: headings title what is below them, toggles keep the view, one line per block

- **Question:** Felix worked in his combined Black tree in the installed app and found three things in the notation. Folding "1.d4 ohne g3" changed nothing in view; opening "1.c4" far down threw the list back to the top, and so did every side-line toggle; the lines at the left ran through the fold arrows and stopped at places that meant nothing. What changes?
- **Choice:**
  - A1. At a named position the notation shows the move, its heading, then the moves below it as the block the heading folds, and only then the alternatives to that move. Before, the alternatives came between the heading and its block, so folding hid lines far below while the rows right under the heading stayed. Everywhere without a name the order is unchanged. In the table layout the alternatives of a named main-line move come after the rest of the main line, because that is the block its heading folds.
  - A2. Opening or closing a heading and collapsing or expanding a side line keep the clicked row where it is on screen; its lines appear or disappear below it. Opening a file, a view setting or a focus still centres the current move, and moving the cursor into a folded or collapsed part still opens it.
  - A3. One line at the left stands for one block: a side line or the lines under a heading. It runs from the block's first row to its last, through comments and diagrams, and two blocks one after the other show two lines with a small gap. A heading's arrow and a side line's +/− sit at the head of the line of the block they open, never on a line. The lines under a heading on the main line are indented and get a line, but keep the main line's look. In the table layout a heading on a main-line move draws no line for its block, because table rows are not indented.
- **Felix's words (verbatim, 2026-12-02):** "I just opened and collapsed the line about first d4 without g3. But nothing happens in the tree. I don't see any immediate changes. Is this on purpose?"; "I wanted to keep at exactly the same point where it was before and just open c4 below so that I can see everything by scrolling a bit down." and "also for toggle variation the same behavior as before. I always jump back to the top, which I don't want. I want to stay of course at the point where I toggle a notation."; "I'm also not sure about those lines at the left side because they seem to overlap. Sometimes they just go through the collapse and open small arrows at the beginning of other lines. They seem to just be overlaid. This is, I'm not sure, not very beautiful. And sometimes they stop, so it's not always clear to me what those lines mean."; and the order of the same day: "from here on fix everything on your own ... and you fixed it as you thought fits best".
- **The design is the agents', not Felix's wording:** the orchestrating session decided A1–A3 under that delegation; the build session (plan `tasks/plans/2026-12-02-repertoire-tree-repairs.md`, agy plan review in two rounds) added the table-layout rule for deferred alternatives and the separate main-line look of a heading block. Felix looks at the result and decides how to continue.
- **Date:** 2026-12-02.

## 2026-12-02 — Single-tree repairs B and C: every own reply counts, a mistake never does, no keep step, no review marks, plain notices

- **Question:** Felix found that a repertoire with several replies of his own to one opponent move was treated as a problem: practice accepted only the first reply until he kept the others, the tree statistics line counted "positions with several replies" and "replies practice does not accept yet", imports marked a differing reply "for review", and the combine notice spoke of "replies your files trained, kept so practice accepts them". What changes?
- **Choice:**
  - B1. In practice every reply of the player's that the repertoire holds at the card's position counts as correct, and the session goes on from the move played. A position shown for the first time teaches the first reply. This holds for chapter repertoires and single trees alike.
  - B2. A reply marked ?, ?? or ?! is a "why not this move" line: it is never the move practice asks for, and playing it counts as wrong with its own line, "You marked this move as a mistake in your repertoire. Play another move." / „Diesen Zug hast du in deinem Repertoire als Fehler markiert. Spiele einen anderen Zug.“ It never says the move belongs to the repertoire.
  - B3. The keep step is gone: no "Keep both moves", "Keep this move" or "Keep all", no count of positions with several replies and no jump to them.
  - B4. Importing a PGN into a repertoire, creating one from a PGN, adding lines and combining keep a differing reply beside the existing one and mark nothing "for review"; "Mark as reviewed" is gone. This reverses item 4 of the defaults Felix accepted on 2026-11-26 ("marked for review"). It is the orchestrating session's decision under his delegation and waits for his confirmation when he looks at the result.
    - Confirmed by Felix on 2026-12-02, after it was explained to him again with the recommendation to leave the mark removed: "Alright, yes I'm fine with how you recommend it." B4 is his decision from here on.
  - B5. Files with the old marks open as before; the marks are no longer shown and disappear the next time the file is saved. Nothing else in the file changes.
  - C. The combine notice is plain: "45 chapters · 363 lines · 30 named positions", the practice progress carried, chapters skipped or not placed only when they occur, and "Your original files are unchanged." The import and add-lines notices lose their review count.
- **Felix's words (verbatim, 2026-12-02):** "We somehow have to fix this because it's actually the normal case that players against the first move e4, they have several different lines. So it might be quite the standard that players have different replies to the first move in all variations against d4 that might also have different preparations. And this shouldn't cause a mistake or something like this, or shouldn't lead to uncertainties."; about the notice: "I think it might be unclear what this means. For example, replies your files, trained, kept, so practice, accepts them. what does this number show me?" and about the shorter text: "Your new suggestion already sounds very good."; and the order of the same day: "from here on fix everything on your own ... and you fixed it as you thought fits best".
- **The design is the agents', not Felix's wording:** the orchestrating session decided B1, B3, B4 and C and left B2 and B5 to the build; the build session (plan `tasks/plans/2026-12-02-repertoire-tree-repairs.md`, agy plan review in two rounds) decided that a mistake move is rated as wrong with its own line, that a first reply marked as a mistake is not the card's answer either, and that the old marks are dropped on reading. Technical records: `d-20261202-79` (practice answers), `d-20261202-80` (the removed marks) and `d-20261202-81` (reading old marks) in `tasks/decisions.md`.
- **Date:** 2026-12-02.

## 2026-12-02 — Repertoire overview E1: Collapse all

- **Question:** Felix, deep in a variation of his combined tree, wants to look at something else and has to fold the headings one by one. How does he get back to the short list of his openings?
- **Choice:** "Collapse all headings", an icon button in the Notation header of a repertoire board, folds every named position below the focus with one click (also the headings not yet seen, also in a small tree whose headings start open) and puts the list back at its top. The board and the cursor stay where they are; the next move he goes to opens the headings above it as before, and one heading opened by hand opens only that one. Side lines are left as they are, because many headings sit inside side lines and the headings are the list he wants to see. The button is offered only where a heading can fold and not while the moves are hidden or a practice drill runs. It is reached with Tab like the other header buttons, without a shortcut. No "Expand all": opening the heading he wants, or going to a move, opens what he needs, and a fully expanded large tree is what he wants to leave. It is a view action only: nothing is written to the file and there is nothing to undo.
- **Felix's words (verbatim, 2026-12-02):** "Should there be somehow the possibility to collapse everything again? Because imagine that you have you're very far into a certain variation and now you want to look at something completely different. Then I can't do this with one click. I have to look up for a specific move to and to collapse some variations but it might actually be easier to just collapse everything and then start again from scratch do you understand what i mean?"; and the standing order of the same day: "from here on fix everything on your own ... and you fixed it as you thought fits best".
- **The design is the agents', not Felix's wording:** the orchestrating session recommended the button ("One click closes every heading and scrolls to the top ... The board stays where it is until you click another move.") and Felix answered "y" to having it planned and built; the build session (plan `tasks/plans/2026-12-02-repertoire-overview.md`, agy plan review in two rounds) decided the side lines, the missing Expand all and the keyboard access. Felix sees it first and then gives feedback.
- **Date:** 2026-12-02.

## 2026-12-02 — Repertoire overview E2: the path of names

- **Question:** Deep in his combined tree Felix does not see where he is: "the overview is missing". How does the notation say where the current move lies in his own terms?
- **Choice:** In a repertoire view, the line above the moves that shows the book name of the opening now starts with the names of his named positions on the way to the current move, outermost first ("Caro Kann › Vorstoß"), with the book name after them, dimmed. A click on a name goes to that position and opens its heading, so its part shows also after "Collapse all headings"; the name of the current move itself is plain text. The line stays one line: the book name gives way first, then the outer names, each cut with an ellipsis, and the whole path is in the line's tooltip. Without a name on the way the line is exactly the book name as before, and with neither nothing is shown, so it takes no room. It shares the book name's row instead of adding a row; the focus row ("Lines from …") stays as it was. It is not shown while the moves are hidden or a practice drill runs.
- **Felix's words (verbatim, 2026-12-02):** "And is there a way to see all my variations in an opening tree? Because that was the initial idea of the user who wished for this. Because currently it's a bit... I mean the overview is missing, I think. And with an opening tree I would clearly see... where I am"; and the standing order of the same day: "from here on fix everything on your own ... and you fixed it as you thought fits best".
- **The design is the agents', not Felix's wording:** the orchestrating session recommended "A path line above the notation made from your own names ... Each part is clickable to go back up." and Felix answered "y"; the build session (plan `tasks/plans/2026-12-02-repertoire-overview.md`, agy plan review in two rounds) decided the shared row, the order of giving way, opening the clicked heading and the hiding in drills. Felix sees it first and then gives feedback.
- **Date:** 2026-12-02.

## 2026-12-02 — Repertoire overview E3: the opening tree

- **Question:** Felix asked whether he can "see all my variations in an opening tree", the idea of the friend who wished for one big tree; the friend's Chessable board showed an Openings Tree with variation counts per move. Where does such a table go, and what does it list?
- **Choice:**
  - Placement: a small table in the Notation panel of a repertoire board, between the line of names and the moves, not a "My repertoire" source in the Database panel as first recommended. A source there would take one of the panel's two columns, so Felix would have to drop Mega Database or OMCORR to see his moves, and it would disappear whenever Practice, Analysis or Coach is the open tab; the Notation panel is on every repertoire board, directly below the Database panel in his screenshot, and needs no database. An own panel was rejected as one more thing to open and arrange.
  - Rows: every move the repertoire holds in the current position, his own and his opponent's alike: the moves that follow the current move, then the moves held only where the same position is reached by another move order, marked with the transposition sign (the first such place in the tree, where practice counts it too). Each row shows the move numbered from the current position, the name where the move is a named position, and the number of lines below it, the same figure as its heading's "N lines"; each line is counted once, under the one move a click goes to. A click goes to the move and never adds one.
  - Size and place: five rows high whatever the position (at most 30 % of the panel, less in a very short panel so the header stays in view), scrolling inside, so stepping through the moves never shifts the notation. "No moves here yet" at the end of a line.
  - Where it is offered: on a board tab with a repertoire, a single tree or a file repertoire's chapter, never on other boards, and not while a preparation filters the lines, the moves are hidden or a practice drill runs. "Show opening tree" in the notation's view menu hides it, remembered for all repertoires.
- **Felix's words (verbatim, 2026-12-02):** "And is there a way to see all my variations in an opening tree? Because that was the initial idea of the user who wished for this. Because currently it's a bit... I mean the overview is missing, I think. And with an opening tree I would clearly see... where I am or do you think the opening tree actually doesn't give anything more than just clicking through the big tree directly was this the reason to build it like we build it"; the friend's wish in his words (2026-12-01): "all the information saved somewhere in the background in one big tree, in one big opening tree with all the moves and all my comments"; and the standing order of 2026-12-02: "from here on fix everything on your own ... and you fixed it as you thought fits best".
- **The design is the agents', not Felix's wording:** the orchestrating session recommended "'My repertoire' as a source in the Database panel" and told Felix that this placement was a leaning; Felix answered "y" to having it planned and built. The build session (plan `tasks/plans/2026-12-02-repertoire-overview.md`, agy plan review in two rounds) compared the placements and chose the Notation panel for the reasons above, decided the transposed rows and their counts, and routed Practice → Build through the same list of moves (its rows now also number a transposed move from the current position). Felix sees it first and then gives feedback.
- **Date:** 2026-12-02.

## 2026-12-03 — Coach platform step 13 — repairs from the fifth real check

- **Question:** The fifth real check (installed application, real provider) found: "Debrief with the Coach" did nothing from an empty Coach conversation (3 of 3), and the dock's pattern review, review talk and plan with the Coach failed the same way; a game button for a game already open opened a second tab of it; a picture reading chose the wrong side to move although the picture marked the last move; "Which of my openings did worst over my last 30 reviewed games?" could only be answered for all games; notes imports and picture readings logged no token counts. What changes?
- **Choice:**
  - A start that was taken is sent, or says why it did not start. A model list the window already knows stays while a panel reads it again; a start that stops after it was taken for a reason the player did not cause leaves a line until the next start: "Not started: the Coach was not ready in time. Please try again.", the existing blocker sentence after preparation, and "The game's moves changed since the review. Show the review again, then start the debrief." The line before preparation still clears itself once nothing blocks; stops the player caused stay silent.
  - A game button and the Coach page's Games list go to the tab that already holds the game (a game of an account collection open as its file chapter included) and leave that tab as the player arranged it; only a game that is not open opens a new tab with the Review panel in front.
  - The picture reading takes a marked last move (two squares highlighted alike, one empty, one with the piece that moved) as the sign that the other side is to move; a printed side to move keeps priority.
  - The Coach can count openings over the newest N games (up to 500) and says how many it counted and how many matched.
  - Every one-shot Coach call writes one log line of numbers (its kind, how it ended, rounds and token counts), on this computer only.
  - No feature switch, nothing of a new kind is sent to a provider, the notice and its acceptance key stay as they were.
- **Felix's reason (verbatim):** the quotes are recorded under step 3 and step 7 above (2026-11-28: "the coach should really know my playing style. He should know my last games, he should know my mistakes, he should know my training plan"; 2026-12-01: "I just suspect that it uses much more quota. […] this could be quite a waste of tokens." and "I think it's the easiest from now on that you decide those things completely on your own […] always review them with anti-gravity the plan review with model neon effort medium and then when you both approve i'm fine with your decision"). Felix said nothing about step 13 itself.
- **The design is the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-02-coach-13-real-check-5-repairs.md` (agy-reviewed in two rounds, gemini-4-neon at effort medium), its agent decisions D1–D6 as `d-20261203-01` to `d-20261203-06`, the texts the player reads, the instruction sentence and the description of `newest` (by the build session).
- **Date:** 2026-12-03.

## 2026-12-03 — Coach platform step 14 — wording from the sixth real check

- **Question:** Real check 6 confirmed step 13 and left two wording points: the notes import cut prose sentences in two between title and body (five of nine proposals, two titles in lower case), and an answer from an opening count ("worst over my last 30 reviewed games") did not say how many games it covered. What changes?
- **Choice:**
  - An imported entry's title and body each read alone: a sentence is never divided between them, a title begins with a capital letter, a thought of one short sentence is the title with an empty body, and a longer thought gets a title of a few of the player's words and the whole thought, in the player's complete sentences, as its body.
  - An answer from a count by opening says how many games the count covers, and that they are the newest when the count was limited to the newest.
  - Two fixed texts change; nothing of a new kind is sent; the notice and its acceptance key stay as they were.
- **Felix's reason (verbatim):** the quotes are recorded under the Coach platform and step 7 above (2026-11-28: "he should maintain this memory system by himself"; 2026-12-01: "I think it's the easiest from now on that you decide those things completely on your own […] always review them with anti-gravity the plan review with model neon effort medium and then when you both approve i'm fine with your decision"). Felix said nothing about step 14 itself.
- **The design is the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-03-coach-14-real-check-6-wording.md` (agy-reviewed in two rounds, gemini-4-neon at effort medium), its agent decisions D1 and D2 as `d-20261203-07` and `d-20261203-08`, the rule line and the description sentence (by the build session).
- **Date:** 2026-12-03.

## 2026-12-03 — Coach platform step 15 — the plan card and the import's accounting from the seventh real check

- **Question:** Real check 7 confirmed step 14 and found two things: a proposed plan's card that showed only its title and "Review this plan" (the card drew only the goal and the areas, while a proposal can also hold a note and review questions), and about nine passages of pasted notes that stood in no proposal while the review's "Not imported" box stayed empty. What changes?
- **Choice:**
  - The card of a proposed plan shows everything the proposal holds: goal, areas with their minutes, the note, the weekly and the monthly review questions, each only when it holds something. Nothing of a proposal is visible only after "Review this plan"; there is no "show more".
  - A notes import accounts for the whole part: what a part says about the player's chess or training ends up in an entry, in the plan or as one short line under "Not imported". The model still decides what is worth an entry; it may not drop text silently.
  - One fixed text of the import changes; nothing of a new kind is sent; the notice and its acceptance key stay as they were.
- **Felix's reason (verbatim):** the quotes are recorded under the Coach platform and step 7 above (2026-11-28: "he should maintain this memory system by himself"; 2026-12-01: "I think it's the easiest from now on that you decide those things completely on your own […] always review them with anti-gravity the plan review with model neon effort medium and then when you both approve i'm fine with your decision"). Felix said nothing about step 15 itself.
- **The design is the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-03-coach-15-real-check-7-plan-card.md` (agy-reviewed in two rounds, gemini-4-neon at effort medium), its agent decisions D1 and D2 as `d-20261203-10` and `d-20261203-11`, the rule line (by the build session).
- **Date:** 2026-12-03.

## 2026-12-03 — Coach platform step 16 — what an imported plan holds, from the eighth real check

- **Question:** Real check 8 confirmed step 15 (the card shows the whole proposal, no passage lost) and showed where the passages went: for a training diary the plan's note took the headings, the record of what was done, thoughts about the player's play and sentences that also stood in entries, and "Not imported" stayed empty. What may an import put into the plan?
- **Choice:**
  - From notes the plan takes only what the player intends for their training from now on: goals, time per week, areas to work on, standing routines and habits of training (the plan's note), and questions to ask themselves each week or month.
  - A record of what the player did, played or found out is not plan text: a thought in it about their play becomes an entry, the rest is named under "Not imported". No sentence stands in both the plan and an entry; headings and dates are never plan text.
  - Nothing is dropped silently (step 15 stays). Only fixed text of the import changes; nothing of a new kind is sent; the notice and its acceptance key stay as they were.
- **Felix's reason (verbatim):** the quotes are recorded under the Coach platform and step 7 above (2026-11-28: "he should maintain this memory system by himself"; 2026-12-01: "I think it's the easiest from now on that you decide those things completely on your own […] always review them with anti-gravity the plan review with model neon effort medium and then when you both approve i'm fine with your decision"). Felix said nothing about step 16 itself.
- **The design is the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-03-coach-16-real-check-8-plan-note.md` (agy-reviewed in two rounds, gemini-4-neon at effort medium), its agent decision D1 as `d-20261203-13`, which narrows step 15's `d-20261203-11`, the rule lines (by the build session).
- **Date:** 2026-12-03.

## 2026-12-03 — Coach platform step 17 — "Not imported" names text, not headings and labels, from the ninth real check

- **Question:** Real check 9 confirmed step 16 (the plan's note holds only routines, the diary's thoughts are entries) and showed the side effect of steps 15 and 16: 11 of 12 "Not imported" lines of the English notes were bare headings or labels, five of them labels whose sentences had been imported, and one sentence was divided between an entry and the plan. What may "Not imported" name, and may a sentence be divided?
- **Choice:**
  - "Not imported" names passages of the notes that were not taken, never a heading, a label or a date by itself; a named passage may keep its label.
  - A sentence of the notes goes whole into one place (an entry, the plan or "Not imported"), never divided between an entry and the plan or between two entries.
  - Nothing is dropped silently (step 15) and the plan takes only intended training (step 16); only fixed text of the import changes; nothing of a new kind is sent; the notice and its acceptance key stay as they were.
- **Felix's reason (verbatim):** the quotes are recorded under the Coach platform and step 7 above (2026-11-28: "he should maintain this memory system by himself"; 2026-12-01: "I think it's the easiest from now on that you decide those things completely on your own […] always review them with anti-gravity the plan review with model neon effort medium and then when you both approve i'm fine with your decision"). Felix said nothing about step 17 itself.
- **The design is the orchestrating session's, not Felix's wording:** plan `tasks/plans/2026-12-03-coach-17-real-check-9-left-out-labels.md` (agy-reviewed in two rounds, gemini-4-neon at effort medium), its agent decision D1 as `d-20261203-15`, which completes `d-20261203-11` and `d-20261203-13`, the clauses (by the build session).
- **Date:** 2026-12-03.

## 2026-12-05 — Coach platform step 20 — the Training calendar reaches Google Calendar through add buttons, not a sync

- **Question:** Feedback sheet rows 43, 44 and 46 ask for daily tasks, day, week and month views and a calendar with tournaments and club evenings. Felix's mandate for this run reserved one question for him: whether and how the calendar syncs with Google Calendar.
- **Choice (Felix's answer, verbatim):** "Add-to-calendar buttons (Recommended)". Each date in the Training calendar has "Add to Google Calendar", which opens Google's add-event page in the browser with the date filled in; "Export .ics" saves the whole calendar as a file. No Google account is linked, no OAuth app is registered and nothing syncs.
- **The rest of the step is the orchestrating session's design under Felix's delegation of Coach platform details:** plan `tasks/plans/2026-12-05-coach-group2-calendar.md` (agy-reviewed in three rounds), decisions `d-20261205-08` (tasks, dates and the minutes view), `d-20261205-09` (this answer) and `d-20261205-10` (the Coach plans with the calendar and proposes tasks the player adds).
- **Date:** 2026-12-05.

## 2026-12-06 — Repertoire panel: the opening tree with the reference statistics in one table

- **Question:** The friend who wished for the repertoire feature sent nine feedback rows after the release. Which belong into the first step, and how do they look in the product?
- **Choice:**
  - First step: rows 34, 35, 39, 40 and the first sentence of row 36. The rest of row 36, rows 37, 38 and 47 and the answer to row 33 are later steps.
  - A panel of its own: a repertoire board has a "Repertoire" panel in its tab strip, first, and opens on it (opened, restored or a new chapter) until another panel is chosen; the default-panel setting keeps its meaning for every other board. It can be pulled out like every other panel.
  - The table: the moves the repertoire holds at the current position, also before and outside Start, most played first, with the reference database's share, games and results, the lines below the move, its name and the coverage. The database's other moves are one click away behind "Other moves from the database", remembered once opened, and listed openly where the repertoire holds no move.
  - Everything the Practice panel's Build view showed moves into this panel (gaps, Start, the named-position list with "Train this part", Import PGN); the Practice panel is the training view alone, and its empty-deck button goes to the Repertoire panel.
  - The notation's small opening tree and "Show opening tree" are removed, not switched off: the panel shows the same rows with more columns.
  - The coverage threshold is set from the table's header with one sentence on what it does; the Settings entry stays.
  - Reference statistics are kept for the session, so a return to the panel loads nothing and an edit loads only new positions. Keeping them across a restart (a native cache beside the search index) is the recommended next step.
- **Felix's words (verbatim, 2026-12-06):** "This is the feedback after the first or after the last release from the same user who wished for this whole new feature. What do you make of this? What's the best next step forward? I don't want you to do everything, I just want you to plan the next step. So pick what do you think is sensible and then maybe you only pick one or two of those or all of those for the first run. I think in the long term I will do all of those or all of those that you think are sensible to do anyway, but you decide the order and which ones belong here into this first session, into the first plan. So pick all the ones that belong together into one plan and one session, make a plan for those, review the plan with anti-gravity until you both approve and then give me a handover prompt to do the implementation in a new Claude session."
- **The friend's rows (verbatim):** 34: "In der Repertoire-Überischt will ich einen eigenen Tab " Repertoire" in dem der Eröffnungsbaum kombiniert mit der Referenzdatenbank als Standard zu sehen ist.  Also Eröffnungsbaum und Referenzdatenbank in einer Tabelle, die nur die Züge anzeigt, die im Repertoire sind, aber mit den Statistiken aus der Datenbank." 35: "Der Untertab "Erstellen" der gerade unter Trainieren zu finden ist gehört auch eher in den neuen Tab "Repertore"" 36, first sentence: "In der Notation will ich den Eröffnungsbaum nicht obendri haben." 39: "Die weiteren Informationen im Tab "Training" -> Erstellen laden sehr langsam. Die Abdeckung vielleicht einmal laden für das Repertoire und irgendwo speichern, bis es Änderungen am Repertoire gibt und dann nur die Untervariante neu bewerten. Wenn ich das Fenster der Repertoire-Übersicht verlasse und zB in die Bibliothek gehe und dann wieder zurück, werden die Infos auch wieder neu geladen. Das ist unnötig langsam und für den User frustrierend." 40: "Ich habe keine Einstellungen zu der Abdeckung gefunden. Die Anforderungen an diese Funktion sind je nach Spielstärke sehr unterschiedlich."
- **The design is the agents', not Felix's wording:** every choice above is the planning session's under Felix's delegation quoted above (plan `tasks/plans/2026-12-06-repertoire-panel.md`, agy-reviewed in three rounds), including the session store and the one-shot start request, which the implementing session recorded as `d-20261206-03` and `d-20261206-06`. The implementing session added one thing: the pane scrolls as a whole with the table first, after the real layout showed the table squeezed out of view. Felix looks at the result and decides how to continue.

## 2026-12-06 — Database game list: several games at once (sheet row 32) and renumbering (sheet row 41)

- **Question:** The friend's rows 32 ("Ich will mehrere Partien in einer Datenbank markieren und als PGN exportieren können. Zusätzlich kopieren, um sie in andere Datenbanken etc. zu bekommen.") and 41 ("eine Funktion, die die Sortierung der Partien in der aktuellen Sortierung speichert … passt er die Indexnummern der Partien entsprechend an"): how are games selected, what can be done with them, and how is a database renumbered?
- **Choice (Felix, verbatim):** "Ctrl/Cmd-click and Shift-click select games, Ctrl/Cmd+A selects all results of the current search; a selection bar offers Export as PGN and Copy to database, dragging the selection onto a Library database also copies it; games are written in the displayed order. Renumber is a confirmed action in the database menu that reorders the whole database by the current sort (filter ignored) and also rewrites a linked PGN file; first check everything that refers to games by number and keep it working."
- **Details decided by the orchestrating session:** the bar shows from two selected games; Escape clears and any change of the search clears the selection; Copy to database… opens a picker of the Library's databases (folders as headings), and because the Library is not on screen in the database view, a drag of the selection opens a panel of the same databases at the right edge to drop on; copied games are added like Add games (duplicates included); the database menu is a ⋯ button in the database view's header; the confirmation names the order, the whole database's count, that filters do not apply, the rewritten PGN file of a linked collection and the version saved first when version history is on; after a renumber the list keeps its sort and the selected game stays selected under its new number.
- **The design is the orchestrating session's:** plan `tasks/plans/2026-12-06-db-select-renumber.md` (agy-reviewed in four rounds) and the technical decisions recorded with it.
- **Date:** 2026-12-06.

## 2026-12-06 — Tournaments across New Year are one edition (feedback sheet row 48)

- **Question:** The friend's row 48: "In der Datenbanküberischt im Tab "Ereignisse werden Partien mit dem gleichen Turnier nicht gruppiert, wenn sie nicht im selben Jahr gespielt wurden. Passt natürlich nicht bei Vereinsmeisterschaft, die von Oktober bis Mai geht." Editions had been split by calendar year since 2026-11-08, a limit Felix saw before that build.
- **Choice:** Games of one tournament name belong to one edition as long as no pause between them is longer than about four months (120 days, set after measuring Felix's own games and Mega); a longer pause starts the next edition. A season from October to May is one edition, two seasons are two, a name used twice in one year is two. The edition's year is its first year.
- **Felix's words (verbatim, 2026-12-06):** "Do everything as you recommend. Full auto on a separate worktree." The recommendation was to group by date gaps (about 90 days, recomputed from all of a tournament's games after every change) and to measure on Mega first; the measurement moved the gap to 120 days.
- **Not done:** a "2025/26" label for editions crossing New Year (the Events tab already shows each edition's dates); row 50 (syncing databases to a second device) is a separate question (done 2026-12-07).
- **Date:** 2026-12-06.

## 2026-12-06 — Repertoire lists: "Lines from here" (sheet row 37) and "Several replies" (sheet row 47)

- **Question:** The friend's rows 37 ("Eine Funktion in der Repertoire-Übersicht die an jeder Stelle aufgerufen werden kann. Die Funktion heißt "Varianten von hier anzeigen" und gibt eine Liste mit allen Varianten aus, die unterhalb der aktuellen Stellung liegen. Jede Variante ist dabei ein Eintrag in der Tabelle. Ein Doppelklick öffnet diese Variante in einem neuen Analyse-Fenster.") and 47 ("In allen Repertoire-Übersichten soll es eine Funktion geben, die Doppelte Varianten anzeigt und zum bearbeiten/löschen anzeigt. … Hier soll es auch eine Option geben die Doppelten Varianten als "bestätigt" zu markieren, wenn tatsächlich beide Züge imRepertoire gewünscht sind, damit diese beim Aufruf der Funktion nicht mehr auftauchen."), plus the multi-select delete of his specification, which also serves row 38's model games. Where do the lists sit, what do they show, and what does "confirmed" do?
- **Choice (decided by the agents under Felix's delegation, not his words):**
  - Placement: two buttons under the Repertoire panel's table, "Lines from here" / „Varianten von hier anzeigen“ (the friend's own name) and "Several replies" / „Doppelte Varianten“ (his term). A list replaces the panel's content until "Repertoire" goes back; the board stays usable beside it, and the panel always opens on the table. Rejected: a modal (covers the board, closes on every visit) and sub-tabs (the panel lost its sub-tabs on purpose).
  - Lines from here: the list follows the cursor. A line runs from one of the moves the table lists at the position (also one held after another move order) to the end of the tree; it never continues through a transposition, and a line that ends where the tree goes on elsewhere carries the transposition sign. Columns: a checkbox, the moves numbered from here (one text line, cut at the end, the whole line as its tooltip), the deepest name on the line, the number of moves. A double-click or Enter opens the line, with its comments and marks, in a new analysis board on this position, named after the line (else after the repertoire); edits there never reach the repertoire. Selection: click, Shift+click, Space, "Select all". "Delete (n)" asks "Delete n lines (m moves) from the repertoire?", says how many are held after another move order, and names Edit → Undo; the deletion is one undoable edit and removes only moves no unselected line needs. Training a selection was not added; change and learn are out of scope.
  - Several replies: shown only when opened; a position where the player's side holds two or more own replies, over all its occurrences, one entry at the first occurrence; replies marked ?, ?? or ?! do not count. An entry shows the moves to the position ("Starting position" for the start), its name and its replies; a click on the entry or a reply goes there and the list stays. "Confirm" hides the entry; "Show confirmed (n)" lists confirmed ones again with "Unconfirm". No count, badge or warning appears anywhere outside the list, and practice never reads it.
  - The confirmed mark is kept in app data, not in the PGN, keyed by the position and its exact set of replies (technical decision `d-20261206-18`): his files stay unchanged, a change of the replies shows the entry again, and the same position with the same replies counts as confirmed in each of his repertoires.
- **Felix's words (verbatim, 2026-12-06):** "Yes, do as you recommend." (on the order: rows 37 and 47 after the statistics step, row 47 as a list on demand that never affects practice, where "confirmed" only hides the entry); "I don't want to check this myself. I want him to check it."
- **The design is the agents', not Felix's wording:** plan `tasks/plans/2026-12-06-repertoire-lists.md` (agy-reviewed in two rounds, all lenses approved) and the build session's implementation; the friend checks the result after the next release.
- **Date:** 2026-12-06.

## 2026-12-06 — Export a repertoire to PGN from the Library (feedback sheet row 59)

- **Question:** The friend's row 59: "In der Repertoire-Vorschau will ich einen Button " Repertoire in PGN exportieren" wie bei Datenbanken." Felix asked whether it was worth adding before the release.
- **Choice (proposed by the orchestrating session, accepted by Felix):** add it before the release, as a button that saves an identical copy of the repertoire file (one game with all its variations) to a place the user picks, with the save dialog the database export uses. Not one game per line.
- **Felix's words (verbatim, 2026-12-06):** "This one is new I think, right? Is it worth adding it now, before we release?" and, after reading the proposal, "y".
- **Details decided by the implementing session (not Felix's words):** the button is "Export to PGN" / „In PGN exportieren“, the database button's own label, in the preview's action row after Rename and Move; it shows for every PGN file in the Library, because the copy is the same for a game file and a condition would only take it away from those; a linked collection's file keeps the one Export to PGN its collection panel already has. The Save dialog suggests the file's name. While an open board tab holds unsaved work in the file (or a new game drafted for it), the button refuses with "Save or close this game's open tab first." instead of exporting the saved file without that work.
- **Date:** 2026-12-06.

## 2026-12-07 — Coach answers: mark and copy text, and click the game's moves

- **Question:** Felix asked whether it was on purpose that questions and answers in the AI Coach could not be marked, and asked for the moves the Coach names to be clickable.
- **Choice (proposed by the orchestrating session, accepted by Felix):** (1) the text of every question and answer can be marked and copied, in the board's Coach panel, the Coach side panel and the Assistant; (2) when the personal Coach at a board names a move of the game on that board, the move is a button that puts the board on that move, after Studio checked that the game's main line played that move at that number; anything unchecked stays plain text. No "Ask about this" button for now.
- **Felix's words (verbatim, 2026-12-07):** "Alright, let's do both as you recommend. Especially the second part, because the clickable moves were from the game I had right open. I was just not at this position, but it's very common to ask something about a position that I'm currently not in exactly. and so it would be very useful for the coach to always pin or to be able to refer to different moments in the game all by linking those moves directly. So this is very helpful. And about the ask about this button. I think we can leave this out for now. Just do the other two. Do everything as you recommend."
- **Details decided by the implementing session (not Felix's words):** the Coach marks such a move as `[[move:19...hxg5]]` (one move, its number, `.` or `...`), checked against the board's main line natively; the button shows the move with the reader's piece letters and goes to the node of that position in the tab's tree (the main line first, then anywhere in the tree with the same position and move number); in the side panel, and beside a game that no longer has the move, it shows as bold text. Moves of other games (opening a linked game at a move) and the board's own Coach with the personal Coach off are not part of it. Recorded as `d-20261207-07`.
- **Date:** 2026-12-07.

## 2026-12-07 — Endgame trainer (feedback sheet row 1)

- **Question:** The friend's row 1 (2026-11-25): "Theoretisches Endspiel auswählen (z. B. Lucena), Studio baut es zufällig auf: Bauer auf einem zufälligen Feld, die übrigen Figuren passend zum Endspiel. Für Weiß anbieten, wenn es knapp gewinnt, für Schwarz, wenn es knapp remis ist. Bei komplexeren Endspielen wohl schwierig." How does Studio offer theoretical endgames to play out?
- **Choice (Felix, 2026-12-07):**
  - Colour and role are two separate choices: the colour only says which side the user plays; attacker means a won position, defender a drawn one where the user is material down.
  - The trainer is its own tab, opened by an "Endgames" action on the New Tab page beside Puzzles and Train Openings.
  - The first version has all four offered groups: king and pawn against king; rook and pawn against rook; queen against pawn and rook against pawn; basic mates and queen against rook.
  - The rook tables are a one-time download on first use, through the same signed download path as engines and databases.
  - An exercise ends when the result is secured: for the attacker at mate or when the material changes and it is still won; for the defender at a draw by rule, when the material changes and it is still drawn, or when Studio has no line left that forces a precise move.
  - A move that throws the result away gets immediate feedback with the option to take it back.
- **Felix's words (verbatim, 2026-12-07):** "I would say, at first you can pick the color. You can say white or black, but this doesn't mean attacker or defender. It just means which side you want to play. Then you choose attacker or defender in a separate selection. Attacker means that you get an endgame that is winning, and defender means you get an endgame that is drawn but where you are let's say a pawn down and then you have to defend and hold the draw" … "And yes, you are right, of course it cannot be fully random and actually the pawn is not the important thing. The whole piece placement has to be so that it fulfills the conditions that we set above." On the proposal: "That sounds very good." His answers: "Own tab from New Tab (Recommended)", all four groups, "Download on first use (Recommended)", "Result secured (Recommended)". And: "there should be an immediate feedback when I either throw away the win or when I finally throw away the draw, there should be immediately be a feedback for the user with the ability to, or the option to take the last move back and make another move instead."
- **Decided by the planning session (told to Felix, not his words):** three difficulty levels (Easy, Medium, Hard) plus "Any", graded from the positions' only-move moments and length, which is how "knapp" became levels; the choices on a thrown move are take back, show a correct move, or a new position; session results count solved at the first try, solved with take-backs and not solved; an "Analyse" action after a solved exercise; the family and technique names of plan `tasks/plans/2026-12-07-endgame-trainer.md`; the bishop-and-knight mate and queen against rook are attacker-only.
- **Decided by the implementing session (not Felix's words):** a position left with "New position" after the user moved counts as not solved, one left before any move is not counted; "Show a correct move" draws the move as a green arrow and the position then counts as not solved; Take back exists on a thrown move and after a failed check, not during normal play; the technique selector appears only where a role has more than one technique; the level selector names three levels Easy/Medium/Hard (two levels: Easy/Hard); a defender position in which the only drawing move draws at once (for example promoting next to the king) is not offered, so the plan's two queen-against-pawn reference positions were replaced by pool members (`8/4Q3/5K2/8/8/8/3p4/2k5 w`, `8/8/8/6K1/1Q6/4k3/2p5/8 b`). For the rook family (Phase 2): the download card appears as soon as the family is chosen (the catalogue already says its tables are missing) and takes the place of New position; after the download the tab asks for a position at once. The rook techniques were tightened toward their textbook pictures after inspecting the pool samples: the Lucena needs the attacking rook to cut the defending king off; the Philidor needs the defending rook on its third rank; the Vančura needs the defending rook on the pawn's rank and the defending king on the far side; the short side needs a c- to f-pawn and the defending rook on the long side, at least three files away.
- **Date:** 2026-12-07.

## 2026-12-07 — Library sync on several devices (feedback sheet row 50)

- **Question:** Library sync only sent files to the website. How do the same files and game databases reach a second computer, and what happens when both computers change one?
- **Choice (the agents' wording, under Felix's delegation quoted below):**
  - Website files this computer does not have are listed in the sync dialog, and the player gets the ones they choose ("Get from ChessRiddle").
  - A newer website version replaces a local file that did not change since the last sync. Studio saves the current content as a version first.
  - A file changed on both sides is never overwritten unasked: the player chooses the website version, their own, or both.
  - The website stays read-only. It stores and hands out what the computers send.
- **Ruled out:** Editing synced files on the website. Merging two versions of one file by itself.
- **Felix's words (verbatim, 2026-12-07):** "Ask the user." and "Do everything as you recommend. Full auto on a separate worktree."
- **Supersedes:** the one-way direction in the entries of 2026-11-24 and 2026-11-27 on Library sync.
- **Technical record:** `d-20261207-05` in `tasks/decisions.md`; the run is recorded in `tasks/build-ledger.md` (2026-12-07); commit `2b71ead85`.
- **Date:** 2026-12-07.

## 2026-12-08 — Endgames: changed choices and Studio's reply pause

- **Question:** Felix found that changing the level in the Endgames tab left the position on the board, and that Studio's reply came so fast he could miss it. Should a changed choice load a new position, and should Studio pause before replying?
- **Choice (Felix, 2026-12-08):**
  - A changed choice (endgame, role, technique, level or colour) loads a matching position at once when no move was made yet or the position is over. When the user has already moved, the panel asks "Start a new position with these settings?" with New position and Keep playing, in the panel and not as a pop-up.
  - Studio waits before its reply, and the wait is the user's choice in the Endgames panel: "Reply speed" Instant, Normal (0.7 s, the default) or Slow (1.5 s), remembered like the other choices.
- **Felix's words (verbatim, 2026-12-08):** "when I start on easy and then I switch to hard, I expect the difficulty to change immediately and not only for the next puzzle after I finish" … "when I've already entered some moves, then it might be good to ask the user if he wants to abort the current position and start a new one" … "sometimes i can't even see the move displayed because i still focus on my move and then on the other side of the board there's already a move happening". His answers: "Load at once unless moved (Recommended)"; on the pause: "Or we could also make this a setting, because some power users like to move instantly and others like it more calm"; then "Yes, in the panel (Recommended)".
- **Proposed by the implementing session and accepted by Felix:** the three speeds and their times; no pop-up; an abandoned started position counts as not solved, as with New position.
- **Decided by the implementing session (not Felix's words):** a position stopped after a thrown move counts as over, so a changed choice replaces it at once; with no position on the board (before the first New position) a changed choice starts nothing; Keep playing hides the question until the choice changes again; the pause counts from the user's move, so a slow check is not added on top; a thrown move is shown without a pause; Colour and Reply speed share one row so the panel keeps its height.
- **Date:** 2026-12-08.

## 2026-12-08 — Repertoire coverage while editing (feedback sheet row 60)

- **Question:** A friend reported that many changes to an open repertoire slow the app until it stops responding, and suggested a toggle to switch the coverage off or recomputing it only after 5 minutes without a change. What should happen to the coverage while a repertoire is edited?
- **Choice (Felix, 2026-12-08, accepting the recommendation):** No toggle and no 5-minute wait. The new positions are fetched together after a short pause in editing, one database scan at a time, and the coverage figures stay on screen meanwhile — the older figures, clearly marked ("Updating coverage for your new moves…") — until the new ones arrive; a new move shows "—" until then.
- **Felix's words (verbatim, 2026-12-08):** "I am also fine with your recommendation to show slightly older clearly marked figures."
- **Decided by the implementing session (not Felix's words):** the pause (1 s without a change, at most 5 s), the marker's wording, that a changed side, threshold, Start or reference shows the loading line instead of older figures, and that a failure shows Retry instead of older figures. Technical record: d-20261208-04, amended by d-20261208-05.
- **Date:** 2026-12-08.

## 2026-12-08 — Endgames: levels by decisions, Studio's winning attempts (feedback sheet rows 63 and 64)

- **Question:** A friend found a "Schwer" king-and-pawn exercise where the defending king was outside the pawn's square (row 63), and that in rook-and-pawn against rook Studio as the attacker traded rooks, ran into threefold repetitions and accepted the draw without a single winning try (row 64). How should the levels be graded, and how should Studio play when the user defends?
- **Choice (Felix, 2026-12-08, accepting the recommendation):** Levels follow the decisions the position asks for (moments where only one move keeps the result, then moves that throw it away; length only breaks ties). Positions where the pawn simply runs to promotion stay only in Easy. When the user defends, Studio avoids trades and repetitions while it can, prefers replies after which many of the user's moves lose, and keeps playing; the exercise ends by rule, by a material change or repetition Studio could not avoid, when Studio has no pressure left, or after 40 moves of the user.
- **Felix's words (verbatim, 2026-12-08):** "Alright, then only do 63 and 64 together and the next one I will do in a later session separate. Do everything as you recommend."
- **Decided by the implementing session (not Felix's words):** the exact score order and weights, the trap count as the pressure measure, the order of Studio's tie-breaks (fresh positions, then pawn progress), that a move cap ends with "You held the draw long enough. The draw is safe.", and that defender pools keep their grading. Row 61 (empty board before the first position) is a separate later task.
- **Date:** 2026-12-08.

## 2026-12-08 — Endgames: the board on opening (feedback sheet row 61)

- **Question:** A friend found that the opened Endgames tab shows the selection on the right while the board side stays empty until an exercise starts, and suggested an empty board or the starting position. What should the opened tab show?
- **Choice (Felix, 2026-12-08, accepting the recommendation):** The opened tab sets up a matching position at once when the chosen endgame's tables are on the computer, so it can be played without a click; New position replaces it. Only when no position can be set up (tables still to be downloaded, the catalogue loading or failed) the board stands empty, never in the starting position.
- **Felix's words (verbatim, 2026-12-08):** "Do everything as you recommend."
- **Decided by the implementing session (not Felix's words):** the empty board faces the chosen colour (White for Random); a tab that has not yet set up a position does so when a later choice or the download makes one possible. This replaces the earlier implementing-session detail "with no position on the board (before the first New position) a changed choice starts nothing".
- **Date:** 2026-12-08.

## 2026-12-09 — Every opened database gets its own tab

- **Question:** Opening a database replaced the Library page with that database, so only one database could be looked at at a time, and going back to the Library ended it. Should the Library stay the home page, with each opened database in its own tab?
- **Choice (Felix, 2026-12-09, accepting the recommendation):** The Library always shows the Library. Double-click, "Open database" and "Explore" (and every other way of opening a database) open a new closable database tab, also when that database is already open, so two players of one database can be looked at side by side. Each tab keeps its own Games, Players or Tournaments view, search, filters, sort, page and selected game. The tab is named after the database, plus the selected player on Players or the selected tournament on Tournaments. A single click in the Library keeps showing the details on the right. Database tabs come back after a restart like board tabs, and a game opened from a database tab returns there, marked, when its board closes.
- **Felix's words (verbatim, 2026-12-09):** "I'm not sure if that's the best solution, because imagine that I want to compare two players or I want to look up two players at the same time in the same database. Then with your setup to only show one tab, this doesn't work, right? And about the single click and double click, I think this is fine." — then: "Do everything as you recommend."
- **Ruled out:** One tab per database that is brought to the front on a second open (Felix: it blocks comparing two players of one database).
- **Decided by the implementing session (not Felix's words):** at most 20 database tabs (the 21st open is refused with a notice), database tabs sit after the Settings/Guide page tabs and before the board tabs, the label shows the database while the Games tab is shown, a database deleted in the Library closes its tabs, and an opponent's "Update games" keeps its tabs on the new games. Technical record: d-20261209-02.
- **Date:** 2026-12-09.

## 2026-12-09 — The Coach tab stays pinned, with a first step for players without their games

- **Question:** The Coach tab is pinned for every user. Should it be taken out of the tab bar for players without an AI connection, so it does not look strange to players who rarely use the Coach?
- **Choice (Felix, 2026-12-09, accepting the recommendation):** The Coach tab stays pinned for everyone, because its game review, Insights, Notebook and Training work without AI. While Studio does not know which games are the player's (no connected account, no player name, no game source it reads), the Coach page shows a first step above "Your games" and Insights: what the page does with the player's chess engine and without an AI connection, a "Connect an account" button that opens Accounts, and an "Add your player name" button that moves to the name field of "Your games". It replaces the earlier one-line notice in "Your games".
- **Felix's words (verbatim, 2026-12-09):** "Is the Coach tab pinned for all users? Because imagine that someone doesn't have an AI connection, then he can't use the coach very usefully, right? Or does it still give important information, even without AI? Because I think about not fixing this to not make it strange for players who don't use the coach that much. What do you recommend?" — then: "Do everything as you recommend."
- **Ruled out:** Unpinning the Coach tab for players without AI (it would hide the engine review from the players least likely to look for it). Not built now: a "Hide from tab bar" option (only if players ask for it) and renaming the tab.
- **Decided by the implementing session (not Felix's words):** the card's wording in 16 languages, its place above both columns (so it comes first also when they stack), and that it appears only once the game sources are listed or failed to list, so it never flashes. Technical record: d-20261209-04 (bundle ceiling).
- **Date:** 2026-12-09.

## 2026-12-09 — The Coach keeps its own memory of the player

- **Question:** Should the Coach use the notebook, the training materials and the profile as its own memory: save on its own, suggest saving, change entries the player wrote, turn pasted text into a material, and carry a small core with every question instead of everything?
- **Choice (Felix, 2026-12-09, accepting the recommendations):** The Coach saves directly and says so in one chat line with undo. It suggests saving only clearly lasting content (a conclusion, a plan, a pasted source), not small takeaways. After a discussion it may change or archive entries the player wrote; the entry stays the player's and shows that the Coach last changed it. It can create a training material from text the player sent. Every question carries a small core (the profile fields and the Coach's notes) plus a short notebook map; the long chess background becomes a look-up. The core lives visibly on the Coach page under Profile ("What the Coach knows about you"), and the Coach updates it on its own initiative without asking.
- **Felix's words (verbatim, 2026-12-09):** "And I think we should also give the coach the freedom to change entries that I wrote myself, because if we discuss something and we come to the conclusion that we should change a note, then it would be only additional friction for me to change it myself, if I only already discussed this with the coach." "And about your questions I want to save directly. And yes, suggest saving only." "I'm just not sure if it's worth making the always present core too small. But that's up to you to decide with the plan review with anti-gravity how small it should actually be." "And this should be something that the coach edits preactively without even asking for permission" "Do everything as you recommend."
- **Ruled out:** Asking before every save; suggesting small takeaways; reading the whole notebook with every question; a hidden core the player cannot see.
- **Decided by the implementing session (not Felix's words):** the core's size (Coach's notes 16 KiB, notebook map 2 KiB, the briefing 54 KiB instead of 84 KiB), the background as one line with `read_background` in 20 KiB pages, the material's text chosen by its first and last words instead of retyped, an archive of a principle in focus or an archived entry refused, and the notice key `-v13` (decisions `d-20261209-07` to `d-20261209-10`).
- **Date:** 2026-12-09.

## 2026-12-09 — Combined catalog product name: Lumbra + Lichess

- **Question:** The catalog card that builds Lumbra's Gigabase and Lichess Broadcasts into one local database was titled "Reference Database (Lumbra + Lichess)". Should that product drop "Reference Database" from its name?
- **Choice (Felix, 2026-12-09):** The product is named **Lumbra + Lichess**. The Settings star role stays "Reference Database".
- **Felix's words (verbatim, 2026-12-09):** "I'm not sure about this name. What do you think about renaming this to just Lumbra plus Lichess and not a reference database?" then: "Lumbra + Lichess. This is the name I want."
- **Ruled out:** Keeping "Reference Database (Lumbra + Lichess)" as the catalog title. Renaming the Settings star.
- **Decided by the implementing session (not Felix's words):** an existing copy whose workspace leaf or Info.Title is the former catalog title still counts as installed; a name the user chose on that file stays. Technical record: d-20261209-12.
- **Date:** 2026-12-09.

## 2026-12-09 — Arrow keys and named positions after a transposition (feedback sheet rows 66 and 69)

- **Question:** At the end of a repertoire line whose position goes on in another branch, the right arrow key jumps there, but the left arrow key then walks back through that other branch instead of the line the user came from (row 66). A name created there is listed at the top of the named-position list instead of under the opening the user came from (row 69).
- **Choice (Felix, 2026-12-09, accepting the recommendations):** The left arrow key after such a jump brings the user back to the end of the line they came from. The jump stays remembered while they move on in the new branch and is forgotten when they click somewhere else. A named position is nested by position: a name without a named position on its own moves is listed under the named part whose line transposes into it.
- **Felix's words (verbatim, 2026-12-09):** "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Nesting by the route the user came by; moving names that already sit inside a named part.
- **Decided by the implementing session (not Felix's words):** a repetition on the own line is no jump; annotation writes (engine scores, comments, arrows) keep a jump, an edit that moves either end of it drops it, and a practice drill drops it; the leaf a name is nested through must lie in a named part and outside the name's own part; both lists (Practice → Build and the Library card) use one rule. Technical record: d-20261209-15.
- **Date:** 2026-12-09.

## 2026-12-11 — Mistake tally and game-note list navigation

- **Question:** The mistake tally table looks strange, and the game-note list below it is one long list. How should both look, and how does a player find one game?
- **Choice (Felix, 2026-12-11, accepting the recommendations):** The tally shows the kinds of mistake ranked by their total, each as a full-width bar with its number at the end; per game, a grid of counts tinted by how many takeaways a kind has, with a faint dot for none. Selecting a kind narrows the game-note list to the games with that kind. Selecting a game row brings its note into view, opened. Game notes start collapsed: the conclusion's first two lines, the principle marks and the takeaways counted by kind; a note opens on its own or through Expand all. The existing search finds a game by the opponent's name; its placeholder became shorter so it is no longer cut off. The Coach no longer counts or lists the takeaways in the conclusions it writes, because the tally counts them.
- **Felix's words (verbatim, 2026-12-11):** "The table for Mistake Tally looks strange. Can we make this more beautiful? And the game list below is just a huge list. There should be some kind of navigation or maybe the option to collapse those. What do you recommend here?" "And that sounds good your recommendation. Should there also be some kind of filter if I look for a specific game that I can find it quickly by entering the opponent's name?" "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** A split view with the list beside the open note (too narrow for the notes); a second opponent filter beside the search; rewriting conclusions the Coach already wrote.
- **Decided by the implementing session (not Felix's words):** the tint steps (one, two, three or more), the summary replacing the Total row, takeaways without a kind shown in the summary but not offered as a filter, the expanded state kept only while the page is open, and the strings in 16 languages.
- **Date:** 2026-12-11.

## 2026-12-12 — One repertoire, three views; Read and Edit (feedback sheet rows 33, 36, 38 and 73)

- **Question:** The friend's concept names three ways to organise a repertoire (games as in a PGN file, folders of single lines, an opening tree). The 2026-12-01 build made the tree a separate kind of repertoire. Sheet rows 33, 36, 38 and 73 ask for all three as switchable views of one repertoire, and for looking at the repertoire kept apart from changing it. What is a repertoire, and which user-visible rules follow?
- **Choice (Felix, 2026-12-12, accepting the recommendations):** A repertoire is one PGN file holding a collection of games, shown as an opening tree (the merge of its games), as its games, and as folders of single lines. Felix's seven points: (1) every tree tab opens in Read, where playing or clicking a move does not change the repertoire; (2) drawing, annotating and promoting need Edit; (3) Read shows only the line up to the current move, without a switch to the whole tree; (4) opening a repertoire file goes to its tree tab, a single game opens when it is picked; (5) practice progress is one deck per repertoire file, a position counts once, and the review history in the Logs starts fresh; (6) "Add lines to a repertoire…" always adds a new game; (7) Combine keeps the chapters as games and no longer names positions from chapter titles.
- **Felix's words (verbatim, 2026-12-12):** "This was meant to be the three different modes. He wanted them all together as a parallel view. So that he could switch between them." On the recommendation: "Yes, I approve this direction. Make a final plan, review it with anti-gravity until both you and anti-gravity agree and then present me the final conclusion with the things you want to build and the way to build them. Whether with hand over prompts or with a ledger, a drain, you decide this also in the plan." On the reviewed plan and the seven points: "Yes to all of this. File everything like you recommend. I will start the drain later myself."
- **The friend's answers (relayed by Felix, 2026-12-12):** asked whether "die am häufigsten gespielte Variante" means that the right arrow follows the most played move of the reference database: "Ja. Und immer den entsprechenden Kommentar aus dieser Variante anzeigt." Asked about row 73, "Im Lesemodus zeigt Studio einen Zug, der nicht im Repertoire steht, speichert ihn aber nicht. Passt das so?": "Ja".
- **Ruled out:** Keeping the tree as the stored game and tagging each move with its import; a separate board synchronised back for editing ("Varianten bearbeiten" is Edit in the same tab); a switch to the whole tree in Read; showing a move that is not in the repertoire on the board in Read. (Superseded on 2026-12-14 by sheet row 75: a move that is not in the repertoire is now played beside it in Read, d-20261214-11.)
- **Decided by the implementing sessions (not Felix's words):** the split into six packages built one after the other (A Read and Edit with the line notation, F order of named positions, B one practice deck per file, C the tree tab for every repertoire, D games view and lines as games, E folder view). Package A (f-20261212-11) applies Read to today's single-tree tabs: commands that name their change (delete moves or lines, import a PGN, add lines from a board, name a position, undo or redo of these) work in Read and save at once, a failed save takes the change back; a refused move shows a notice with "Add this move"; "Edit lines from here" and "Done"; a tab restored with unsaved changes opens in Edit; flipping the board (the repertoire's colour), editing the position and the game data count as edits. Technical records: d-20261212-05, d-20261212-06, the plan `tasks/handoffs/2026-12-12-repertoire-three-views.md`.
- **Date:** 2026-12-12.

## 2026-12-14 — Closing the last tab returns to Coach or the Library, whichever came last

- **Question:** Closing the last board tab always went to the Library (2026-11-21), also when the tab was opened from the Coach, so going back to the Coach took one more click. Should the fallback be Coach, the Library, or where the user came from?
- **Choice (Felix, 2026-12-14, accepting the recommendation):** Where the user came from. With no database tab standing in, closing the last board tab returns to the Library or Coach page last shown in this run; before either was shown, the Library. A game opened from a database tab still returns to that database tab first. This refines the 2026-11-21 entry, which otherwise stands.
- **Felix's words (verbatim, 2026-12-14):** "I know that library is the normal starting point, but coach is also a very common starting point. So I'm not sure how to handle this. Give me a recommendation." On the recommendation: "Do everything as you recommend."
- **Ruled out:** Coach as the fixed fallback (it reverses the Library user's case); a setting.
- **Decided by the implementing session (not Felix's words):** the remembered place lives for the current run only, so after a restart the Library is where the last close goes until Coach or the Library is shown again; a Coach conversation returns to the Coach page itself.
- **Date:** 2026-12-14.

## 2026-12-16 — A dot beside the mouse pointer shows the drawing colour

- **Question:** A competitor shows a small circle at the pointer while a modifier is held, its left half the colour of a left click and its right half the colour of a right click. Should Studio add something similar, or keep the drawing controls as they are?
- **Choice (Felix, 2026-12-16, accepting the recommendation):** Both. The modifiers stay as they are. While Shift, Alt or Ctrl (Cmd) is held over a board that can be drawn on, a dot in one colour beside the pointer shows what a right-click draws. Without a modifier there is no dot, and there is no setting.
- **Felix's words (verbatim, 2026-12-16):** "Is it worth adding something similar to make the colors that I draw even clearer?" On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** The split circle: the left button plays moves in Studio, so its half would have nothing to show.
- **Decided by the implementing session (not Felix's words):** the dot hides while a mouse button is pressed, and a modifier pressed while typing in a text field does not show it.
- **Date:** 2026-12-16.

## 2026-12-16 — Practice mistakes right after a game report; no stored mistake puzzles for now

- **Question:** Should Studio offer something like Lichess's "Learn from your mistakes" after a game report, and should it also keep the mistakes of a player's own games for later training?
- **Choice (Felix, 2026-12-16, accepting the recommendation):** A "Practice mistakes" button in the Report tab that goes through the player's `?` and `??` moves on the position before each one. The player looks for a better move; every move the report would not mark as a mistake counts; a wrong move can be tried again or the solution shown; a summary ends it, with the other side on offer. Nothing is saved and the game stays unchanged. This is the follow-up that the 2026-11-27 entry "Game review scope" left out; its ruling on personal mistake puzzle decks stands.
- **Felix's words (verbatim, 2026-12-16):** "Yes, I stand with my decision to not do the personal mistake puzzles. The reason for this is that you don't need to do this because you already review your mistakes right after the game." "And then there is a button, practice mistakes, that guides me through the positions where I made a mistake and I can find a better move. And then that's what I want here, and not afterwards to save this position somewhere." On training from own games: "maybe I think it's worth somehow building this later because maybe it's useful after a longer time to review those positions and find out what exactly went wrong in the game." On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Inaccuracies (`?!`) as exercises; accepting only the engine's first choice. Training from the player's own games is left for later, as its own source in Training beside "My lessons"; it needs no preparation now, because the background review already stores each own game's marks and better lines.
- **Decided by the implementing session (not Felix's words):** the exercise stands in place of the whole board view while it runs, so no panel shows the answer; a tried move is judged by the report's own rules at the report's search limit; a move whose review mark the player changed or removed is no exercise; with an unknown player the side is chosen first.

## 2026-12-16 — ChessBase opening books (.ctg) in the explorer and in Play (issue #18)

- **Question:** ChessBase users own opening books (Powerbooks, shop books, trees of their own). Should Studio import them, and where are they used?
- **Choice (Felix, 2026-12-16, accepting the recommendation):** Yes, now. A `.ctg` book is a source of the board's opening explorer beside the databases and Lichess, with moves, game counts, score, average rating and the book's own move marks, and it can be the opening book of the Play opponent. Studio reads the book where it is, without conversion or copy; a moved file has to be picked again. Books are read-only.
- **Felix's words (verbatim, 2026-12-16):** "Opening books import from chessbase? Should we build this now to give the user the option to import those as well? What do you recommend?" On the recommendation: "Do everything as you recommend."
- **Ruled out:** Support in Play only (a ChessBase user looks at a book beside the board); converting a book to another format; editing books; Arena books (`.abk`).
- **Decided by the implementing session (not Felix's words):** books are one app-wide list of at most 32; a book has no games region and no filters; compared, its marks stand in its own column; the average rating is shown when the book stands alone; a preparation board offers no books; an engine never plays a move the book marks "do not play" or annotates `?`, `??` or `?!`, plays only the main moves where the book names any, and otherwise chooses by the number of games. Technical record: the plan of 2026-12-16 and the decision on the book reader in `tasks/decisions.md`.
- **Date:** 2026-12-16.

## 2026-12-16 — One-move side lines are marked in repertoires only; every hover hint has the app's look

- **Question:** The mark on a side line one move long (2026-11-24) shows a line that still has to be built. In a reviewed game such a line is often a finished remark. Should games and repertoires differ?
- **Choice (Felix, 2026-12-16, accepting the recommendation):** Only a repertoire marks and counts open variations, and only there does `U` jump to the next one. Games, tournaments, puzzles, "Other" files and unsaved analyses show none of the three. In a repertoire every one-move side line stays marked whatever its comment. All hover hints take the app's tooltip look instead of the system's.
- **Felix's words (verbatim, 2026-12-16):** "this is a game analysis that I am reviewing and here you say that h3 is just a finished one move comment and there is still the mark around it. Is it sensible to distinguish between games and repertoire with this highlight or what do you recommend here?" On the tooltips: "the style of the hover tooltip doesn't align with the hover tooltips that we use elsewhere". On the recommendation: "Do everything as you recommend."
- **Ruled out:** Hiding the mark on a move with a comment ("still to analyse" is the line to find); a setting (the file type already answers it).
- **Consequence:** an opening file stored as "Other" shows the mark once its type is Repertoire.
- **Decided by the implementing session (not Felix's words):** these hints appear after the pointer has rested for 0.4 seconds, so moving across a list of moves or games shows nothing.
- **Date:** 2026-12-16.

## 2026-12-16 — The Coach reads the stored review of the open game; game links survive comment edits

- **Question:** The Coach said that an opened game had no review although Studio held one, and a game's identifier changed when Coach comments were saved. Should opening a game connect it to its review, and should links to games survive an edit of the annotations?
- **Choice (Felix, 2026-12-16, accepting the recommendation):** Both. The Coach at the board gets the stored review of the game by its moves, with the clock times the open copy lacks; date and players tell games with the same moves apart. Nothing is written into the opened game: "Show the review from …" stays the player's click. Links to games recognise the game by players, date and moves once its comments changed, older links included when only one game can be meant.
- **Felix's words (verbatim, 2026-12-16):** "What do you think about those two feedbacks? Are they worth implementing?" On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Applying the review to the opened game automatically, because it adds evaluations and marks and leaves the game with unsaved changes.
- **Decided by the implementing session (not Felix's words):** the content identifier itself stays as it is, because the reviewer needs it to notice edits; an old link that could mean several games of one day opens none.
- **Date:** 2026-12-16.

## 2026-12-16 — Training materials get a source, a series and a status; the Coach sorts them

- **Question:** Felix's Materials page listed 99 "unfinished" materials, 96 of them courses of one platform. Should materials be grouped and folded, and should Studio tell materials in use from those merely owned?
- **Choice (Felix, 2026-12-16, accepting the recommendation):** Both. A material can have a source and a series, and the page folds by them; a series with one material stays a plain row. A status says active, library or completed. The Coach sorts a whole collection in one answer after the player agreed, and one undo takes it back. The Coach's overview names the active materials and counts the rest. The material choice in the task and session dialogs is searchable and grouped.
- **Felix's words (verbatim, 2026-12-16):** "I think it's not your job to sort my existing materials. I would leave that up to the coach. You should just offer the structure so that the coach can do this later on himself." On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Sorting existing materials by the update (they stay as they are, without a status; finished ones are completed); a status that changes by itself when a task is planned or training is logged; folders of any depth; a percentage of progress.
- **Decided by the implementing session (not Felix's words):** a new material starts in the library; materials with neither source nor series stand last under "Not sorted"; an answer with more than eight changes folds them behind their number.
- **Date:** 2026-12-16.

## 2026-12-16 — The Coach page's Profile is split into tabs

- **Question:** The Profile was one long page: the six fields, all the Coach's notes, up to 50 recent changes, procedures and the chess background. Should it get a structure to navigate, or should long parts such as Recent changes fold?
- **Choice (Felix, 2026-12-16, accepting the recommendation):** Five tabs: About you, The Coach's notes, Procedures, Your chess background, Recent changes. Recent changes is a tab of its own because it lists every kind of change, not only those of notes, and it is grouped by day. The last used tab opens again, "Open" on a change in the conversation goes to the matching tab, and text that is not saved stays when the tab changes. With the Coach switched off only About you and Your chess background show.
- **Felix's words (verbatim, 2026-12-16):** "The coach profile page is currently a very long page without a structure. I have to scroll down a lot to see all that's important." On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Folding sections on one page, because the Coach's notes keep growing and push the parts below them down again.
- **Decided by the implementing session (not Felix's words):** the last used tab is remembered until Studio closes, like the tabs of Notebook and Training; a tab with text that could not be saved carries a mark.
- **Date:** 2026-12-16.

## 2026-12-16 — One tab bar on the Coach page; My games has tabs in a smaller window

- **Question:** The tab bar of Training was lower than those of Profile and Notebook, and it ended after its last tab while theirs ran over the whole width. And in a smaller window My games was one long column: four cards of settings came before Insights and the reviewed games. Should the bars be one element, and should My games get the same tabs?
- **Choice (Felix, 2026-12-16, accepting the recommendation):** Both. One bar for all sections, 36px pills, ending after its last tab. Where My games does not fit its two columns it has three tabs: Insights (first), Reviewed games and Setup (Your games, Look-ups, write access, Review status). A wide window keeps the two columns without tabs. Setup opens first until there is an account, a name or a game source; "Add name" opens it; it carries a warning icon while the automatic review has a problem. The last used tab is remembered.
- **Felix's words (verbatim, 2026-12-16):** "Shouldn't this be the same element that we reuse with the same height?" On My games: "when I open the Coach My Games page on a smaller screen, then this is just a very long column where I have to scroll everything. ... Of course, on a widescreen like mine, this could actually be fine." On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Tabs at every width, because a wide window would lose its overview.
- **Decided by the implementing session (not Felix's words):** a missing chess engine counts as a problem of the automatic review; "Open My games" in the game import opens Setup, where the missing name or source is added; below 24rem the pills are 32px in every section.

## 2026-12-16 — The Coach turns the diagrams of a document into lessons by itself

- **Question:** Felix has a Word document with many diagrams and wants them as lessons without making each one by hand. Should the Coach read the positions itself, does he confirm each one, and in which language are the lessons written? And why does a new material not take its file?
- **Choice (Felix, 2026-12-16, accepting the recommendation):** The Coach reads the diagrams of an attached Word document and of pictures in the chat, checks them against the written moves, and saves clear positions as lessons directly. It shows only the doubtful ones, which are saved with picture and text; undo takes everything back, and "continue" goes on with a long document. "Add material" takes the file first and fills in the title; the file stays optional, and a material without one says that the Coach cannot read it yet. Felix's lessons are in English.
- **Felix's words (verbatim, 2026-12-16):** "I have many positions like this and I want to transfer them to lessons but I don't want to do this hand by hand for each one of them. I would like to give the coach a screenshot and he does everything autonomously." On approval: "I already tried this many times and it's always correct to create the FEN from a screenshot. So here we don't have to question or to approve everything." On the file: "when I create the material I want to upload it directly because I forgot this I didn't notice it even that I had to attach the file afterwards so this is very confusing and not how it should be right?" On the recommendation: "Do everything as you recommend."
- **Ruled out:** Confirming every diagram before it is saved; a separate import wizard for documents; pictures of PDF files for now.
- **Decided by the implementing session (not Felix's words):** lessons are written in the language the player asks for, else in that of their existing lessons, else in that of the conversation; every lesson keeps the original picture; a lesson may start one move before the diagram when the diagram shows the captioned move already played; the same position is not saved twice; at most 60 new lessons and 40 newly read pictures per answer; a document attached before this change has to be attached once more, because its pictures were not kept.
- **Date:** 2026-12-16.

## 2026-12-17 — A ChessRiddle puzzle plays the opponent's move on the board

- **Question:** Studio opened a ChessRiddle puzzle after the opponent's move and only highlighted it. Should it show the position before the move and then play it, as the website does? And should Studio follow the website's setting "Show Opponent's Last Move"?
- **Choice (Felix, 2026-12-17, accepting the recommendation):** Yes to both. The puzzle opens at the start position, one second later the move slides in with its sound and highlight, once per puzzle. The board takes no moves meanwhile, and "next move" plays it at once. The slide follows Studio's animation speed. With the account setting off, the puzzle starts at the position to solve, and the move has no animation, sound, highlight or row until the result. Offline puzzle databases stay as they are.
- **Felix's words (verbatim, 2026-12-17):** "on the website, when I load a puzzle, at first I see the starting position and then shortly after I see the animation of the entrance move. I would like to have the same thing in studio." On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Decided by the implementing session (not Felix's words):** the setting is changed on the website only, Studio has no switch for it. Leaving the tab during the second stops it, and coming back starts it again.
- **Date:** 2026-12-17.

## 2026-12-17 — The website's visualization puzzles come to Studio; no empty engine card while solving

- **Question:** Felix wants training-plan sessions in Studio. They need the website's puzzle types first. In which order do they come, and what stands in the place of the engine while a puzzle is being solved?
- **Choice (Felix, 2026-12-17, accepting the recommendation):** First Pre-moves, Pieceless and Opening blunder together, then Evaluation, then Conversion and Resistance, Coordinates, Quickstart sessions and last the automatic training log (issue #21). Every type is recorded for the Coach from the start, with a proper start time and active time. The area under the training column shows what the puzzle type needs while solving, and the engine only after the answer; where a puzzle needs nothing there, the variation tree takes the space.
- **Felix's words (verbatim, 2026-12-17):** "before I can do the training plan sessions in Studio, I need to implement all the puzzle types that I have on the website first". On the engine: "In the website it's done so that the engine panel is not visible when you submit because here you can't activate the engine anyway. So this is just an empty panel and only when I submit the puzzle then the engine panel appears. ... it also doesn't make sense to show an empty panel that doesn't do anything in the sub before you submit, right?" On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Training-plan sessions before the puzzle types exist.
- **Decided by the implementing session (not Felix's words):** lesson training follows the same engine rule; spoken moves, the opening filter, hiding the whole board and the guided second attempt of the website are left out for now. Technical record: `d-20261217-05`.

## 2026-12-17 — A repertoire has chapters, and its lines are sorted into groups

- **Question:** In the tab of one repertoire game the Folders view was missing, and nothing said that the tab shows only that game or led back to the repertoire. "Games" did not fit opening files, "Folders" showed a list of lines, and both words already mean something else in the Library. What should the views be called, and how does one get back?
- **Choice (Felix, 2026-12-17, accepting the recommendation):** The games of a repertoire are called chapters everywhere, the views are Tree, Chapters and Lines, and lines are sorted into groups. A chapter's tab calls its first view "This chapter" and has a button with the repertoire's name that goes back to the repertoire's own tab. While no group exists, one note in Lines explains lines and groups. Real games stay games. This renames the views of the 2026-12-12 entry, which otherwise stands.
- **Felix's words (verbatim, 2026-12-17):** "At first there was next to tree and games there was the option folders. But now I somehow opened a new folder ... Can I somehow go back to the view before or how does this work now?" "I just see a lot of lines. I don't even know what those lines mean. I don't understand this concept of folders." "is games really the right naming here or should this be called files rather because those are my opening files ... they contain many different variations and many different lines. So this might be misleading or what do you recommend?" On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** "Files" for the chapters, because the Library calls the whole PGN a file; the Lines view in a chapter's tab, because groups sort the lines of the whole repertoire.
- **Decided by the implementing session (not Felix's words):** the mark in the PGN file, stored view names and translation keys keep their old names, so nothing has to be converted; a repertoire with one chapter has no back button, as it has no view switch there; Ukrainian and Belarusian use "глава", Turkish sections become "kısım" and Chinese sections "分节", so that chapter, section and group are different words.
- **Date:** 2026-12-17.

## 2026-12-17 — ChessRiddle puzzles are unrated while "Show moves" is on

- **Question:** The website makes every attempt unrated while "Show moves" plays the entered moves on the board. Studio still rated tactics, positional and mixed puzzles. Should Studio follow?
- **Choice (Felix, 2026-12-17, accepting the recommendation):** Yes, for every puzzle type. The same puzzle counts the same in both places.
- **Felix's words (verbatim, 2026-12-17):** "I suggest, yes of course, make tactics in studio also unrated while show moves is on."
- **Decided by the implementing session (not Felix's words):** switching it on while solving makes that attempt unrated, and switching it off again does not give the rating back, as on the website; the saved Rated choice stays; the setting's description names the effect.

## 2026-12-17 — The Coach knows ChessRiddle and may suggest it, neutrally

- **Question:** The Coach read Felix's ChessRiddle sessions but did not know what ChessRiddle is, so he pasted the website's guide into the chat. Should the Coach know it by default and be able to suggest connecting an account, or does that push a subscription too much for an open-source app?
- **Choice (Felix, 2026-12-17, accepting the recommendation):** Yes. The Coach looks up a short text about every way to train in Studio, with ChessRiddle as one of them, and whether an account is connected. It may suggest connecting one on its own when the topic is tactics training. It then names the free offline puzzles too and says that ChessRiddle needs an account and has a daily limit on the free plan. It does not repeat a suggestion that was not taken up, never recommends Gold on its own, and works with tools from outside Studio that the player already uses.
- **Felix's words (verbatim, 2026-12-17):** "do you think it's sensible to give the studio coach this knowledge by default somehow so that he can suggest to users that they should connect their Jazz Riddle accounts or do you think that this is pushing too much towards a subscription for an open source platform". On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Sending the whole website guide with every question; explaining ChessRiddle only when asked; recommending the paid plan.
- **Decided by the implementing session (not Felix's words):** only connected or not connected is sent, not the plan, the name or the ratings; prices and the size of the daily limit are not in the text, the Coach sends the player to chessriddle.com for them.
- **Date:** 2026-12-17.

## 2026-12-17 — Evaluation puzzles come to Studio

- **Question:** How are the website's Evaluation puzzles answered in Studio, and do Show moves, the timer and the website's written explanations apply to them?
- **Choice (Felix, 2026-12-17, accepting the recommendation):** As on the website: a bar from -5 to +5 beside the board, the number with its wording in the panel under the training column, Show solution and Submit but no hint. After the answer the estimate stands beside the engine's value with the accepted range, the bar marks both, and the engine takes the panel's place. Evaluation stays rated while "Show moves" is on, because no moves are entered; this narrows the entry "ChessRiddle puzzles are unrated while Show moves is on" to puzzles answered with moves. Studio's one training timer is used. The written explanations come later, for all types together with Conversion and Resistance.
- **Felix's words (verbatim, 2026-12-17):** "Build Evaluation the same way: reuse what the Studio puzzle page already has, match the website's rules, show the mode's own panel under the training column until the answer is submitted, record the attempts for the Coach from the start, and include the backend change without deploying it." On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** A second timer only for Evaluation; Evaluation Streak, which belongs to Riddle Streak on the website.
- **Decided by the implementing session (not Felix's words):** a shown solution stores no estimate for the Coach, because the number is only where the bar stood; the note above Mistakes now names only the two modes whose mistakes Studio does not have.
- **Date:** 2026-12-17.

## 2026-12-17 — The Coach writes the chess background with the player

- **Question:** The Coach could only copy the player's whole message into the chess background, so dictated answers and pasted technical texts filled it up. Should it compose the text itself, and what needs the player's approval?
- **Choice (Felix, 2026-12-17, accepting the recommendation):** The Coach composes the background from what the player says and shows a new or rewritten one as a draft. After approval exactly that draft is saved, copied from the Coach's answer instead of written again. New facts go into the section they belong to, directly and with undo. Replacing, changing or removing saved text needs the player's approval, and a text the player edited in the meantime is not overwritten. A message is stored word for word only on request.
- **Felix's words (verbatim, 2026-12-17):** "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** A separate biography page; the Coach writing the approved text a second time; rewriting the whole text for one new fact.
- **Decided by the implementing session (not Felix's words):** the hint under the field in 16 languages, and that an edit counts as an addition when it still holds the old passage word for word. Technical record: d-20261217-10.
- **Date:** 2026-12-17.

## 2026-12-17 — Conversion and Resistance puzzles and the written explanations come to Studio

- **Question:** How do the website's Conversion and Resistance puzzles and its written explanations appear in Studio?
- **Choice (Felix, 2026-12-17, accepting the recommendation):** Both modes as on the website: the task named before the first move, exactly one move, a hint, the shared positional rating. The explanations come for every type that has one on the website: Positional, Evaluation, Conversion and Resistance.
- **Felix's words (verbatim, 2026-12-17):** "Can we already start with the conversion and resistance puzzles now?", then "Do everything as you recommend. Full auto on a separate worktree." He had accepted before that the explanations come for all types together with this step.
- **Ruled out:** Strategy Riddle Streak and the guided second attempt.
- **Decided by the implementing session (not Felix's words):** the explanation stands in its own card above the engine, not inside the Variation Tree as on the website, because that card has no height left after a verdict. Belarusian, Norwegian and Ukrainian read the English text, because the website has none in those languages. The note above Mistakes is gone: Studio now has every type's mistakes.
- **Date:** 2026-12-17.

## 2026-12-17 — Coordinates training comes to Studio as its own tab

- **Question:** Where does the website's coordinates trainer live in Studio, and does it need a ChessRiddle account?
- **Choice (Felix, 2026-12-17, accepting the recommendation):** Its own tab, opened from the New Tab page beside Endgames, free, offline and without an account. The rules are the website's. With a connected account, 30-second rounds count for the website's personal records. Finished rounds are recorded for the Coach.
- **Felix's words (verbatim, 2026-12-17):** "Implement coordinates training in Studio. We are already on the way to implement all the puzzle types from the Chess World website into Studio." On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** A mode in the ChessRiddle menu, which would need an account and stand among rating, hint and submit controls that do not apply.
- **Decided by the implementing session (not Felix's words):** the choices are remembered, the result stands in the panel instead of a pop-up, and the panel shows the personal best. Leaving the tab throws a timed round away and ends one without a limit. A round nobody answered is neither saved nor recorded. A board setting that names every square is shown as names at the edge here, because it would give every answer away. Technical record: `d-20261217-13`.
- **Date:** 2026-12-17.

## 2026-12-17 — The website's training sessions come to Studio

- **Question:** How much of the website's Training Plan comes to Studio: Quickstart only, or the whole feature?
- **Choice (Felix, 2026-12-17, accepting the recommendation):** A session player with warm-up, main part and cool-down, Quickstart, and starting the plans saved on the website. Creating, changing and sharing plans stays on the website, with a link. Its own card on the New Tab page, named "Training session", for everyone; a free account sees a short note that it needs Gold, with a link. The summary shows the accuracy per phase, the time, the rating changes and the website's optional feedback form. A session can go on in either place, and Studio asks before a new one ends the open one. The Coach sees a session's exercises together.
- **Felix's words (verbatim, 2026-12-17):** "Do everything as you recommend. Full auto on a separate worktree. [...] You can do everything autonomously, so this works in the end."
- **Ruled out:** A plan editor in Studio. The automatic training log (issue #21) comes later.
- **Decided by the implementing session (not Felix's words):** the website's list of past sessions is not in Studio. The coordinates rounds of a session are a record of their own for the Coach, beside the puzzles, because one record has one kind of exercise. The mode menu, the filters and the offline switch are hidden while a session decides them. Technical record: `d-20261217-15`.
- **Date:** 2026-12-17.

## 2026-12-18 — The endgames are cards that show their pieces

- **Question:** How does the Endgames panel make the choice of endgame clear at a glance?
- **Choice (Felix, 2026-12-18, accepting the recommendation):** The drop-down becomes a grid of cards that is always in view, one per endgame. Each card shows the endgame's material in the board's own piece set, kings included (for example White king, rook and pawn against Black king and rook), with the name in smaller text below. The stronger side is always drawn White and on the left, so the cards stay put when the role or colour changes; the Role and Color choices below say which side the trainee plays.
- **Felix's words (verbatim, 2026-12-18):** "Should we maybe make this selector a bit easier to understand at one glance if we print the pieces somehow or make this a bigger window, a bigger panel and then show for example on the white side a king, a rook and a pawn and on the black side only a king and a rook to clearly show what pieces play against each other". On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Cards whose colours follow the chosen role and colour (they would change under the trainee's eyes), and a larger drop-down (it still hides five of six endgames behind a click).
- **Decided by the implementing session (not Felix's words):** the arrow keys move between the cards; on any radio card (also the motif choice in Training) the arrows no longer reach the move hotkeys.
- **Date:** 2026-12-18.

## 2026-12-18 — Training sessions start from the Puzzles tab, not from New Tab

- **Question:** Does "Training session" deserve a button on the New Tab page, when it needs a ChessRiddle account with Gold? Or should sessions also run with the offline Lichess puzzles?
- **Choice (Felix, 2026-12-18, accepting the recommendation):** The button leaves New Tab. It stands in the top bar of the Puzzles tab while ChessRiddle is selected, beside the player's rating, and opens the session in a tab of its own, so the puzzle on the board stays as it is. The button never adds a line to the bar: where its text does not fit, only the icon 📋 shows, with the name as a hover hint. The switch ChessRiddle / Offline databases / My lessons stands on one line whenever its labels fit. This replaces the New Tab card of 2026-12-17.
- **Felix's words (verbatim, 2026-12-18):** "So it might be for many users a wasted space if they don't have a chess riddle account to have such a prominent button here." On the first place for the button: "The space is free only for me, because I have a big screen." On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Sessions filled with offline puzzles: they lack the visualization exercises and the matching to a rating per puzzle type, and offline puzzles stay like Lichess on purpose. An entry in the mode menu (hard to find). A "Resume" label on the button (the session page already shows an open session).
- **Date:** 2026-12-18.

## 2026-12-18 — A voice reads the visualization puzzles aloud

- **Question:** How do Pre-moves, Pieceless and Opening blunder get the website's voice output in Studio?
- **Choice (Felix, 2026-12-18, accepting the recommendation):** The website's recorded ChessRiddle voice, downloaded when needed, not the system's voices. A speaker button in the panel turns it on; then previous, play or pause, next and a speed. Pieceless marks the piece being read, Pre-moves marks the move while the board stays still, and in Opening blunder the selection moves along. It is off until the user turns it on, and the switch and the speed are the ChessRiddle account's. Where the app's language has no recordings, the voice speaks English, with a short note. Space plays and pauses while the voice is on.
- **Felix's words (verbatim, 2026-12-18):** "I want the voice output for the puzzle modes in studio. For example for Peaceless and for Pre-Move and for Opening Blunder." On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** System voices (the website's decision of 2026-10-02: everyone hears the same voice). Shipping the recordings with the app (about 50 MB per language).
- **Decided by the implementing session (not Felix's words):** one voice per language, the one the website plays by default, without a choice between male and female in English. The arrow keys step through the voice's list until the first move is entered, and the first entered move ends the reading. The voice uses the volume of the move sounds, or full volume where those are muted. Technical record: `d-20261218-12`.
- **Date:** 2026-12-18.

## 2026-12-18 — Every engine keeps its own color, and cloud engines have pictures

- **Question:** How are the colors of the engine cards set, can the user change them, and why do cloud engines have no picture?
- **Choice (Felix, 2026-12-18, accepting the recommendation):** Each engine keeps its own color when the engines are reordered, and the user changes it in the engine's settings. Red is never assigned to an engine, so it always means the threat. Cloud engines get the same image picker as local ones; Lichess Cloud and ChessDB show their logos by default where the logo terms allow it.
- **Felix's words (verbatim, 2026-12-18):** "How are those colors for the engine set? Can I somehow change this? And why is there no photo for the cloud engines? No avatar. Is this on purpose?" On the recommendation: "Do everything as you recommend. Full auto on a separate worktree." On the pictures: "check if there are pictures available that we can directly use for those."
- **Decided by the implementing session (not Felix's words):** six colors to choose from, red and purple left out; engines beyond the fourth draw arrows too; the gear on a cloud engine's card links to its settings on the Engines page. The ChessDB picture is the general piece its site uses as its icon.
- **Date:** 2026-12-18.

## 2026-12-18 — The file panel's actions match the database panel

- **Question:** What are the buttons above a selected Library file for, and should Trash carry the trash icon and the others a hover hint?
- **Choice (Felix, 2026-12-18, accepting the recommendation):** Rename, Move, Export to PGN and Version history become quiet buttons with icons, so "New chapter" is the only gold button in the panel. "Trash" becomes "Delete" with the trash icon, at the right end of the row. Move, Export to PGN, Version history and Delete explain themselves on hover; Delete says the file goes to the trash and can be restored. Move and Version history in the database panel get the same hints. The text labels stay.
- **Felix's words (verbatim, 2026-12-18):** "Some of those I don't understand. Some of those, for example the trash. Shouldn't we use the trash icon symbol here that we already use elsewhere? Or should there be a hover tooltip for example for move or for version history?" On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Icons without labels: Version history and Export would be harder to understand.

## 2026-12-18 — A tournament shows a cross table instead of the leaderboard

- **Question:** How does a tournament in a database show who played whom?
- **Choice (Felix, 2026-12-18, accepting the recommendation):** A cross table takes the place of the Leaderboard tab. A round robin is a player-by-player grid with each result from the row player's side and Sonneborn-Berger as its tie-break; an open has one column per round with the opponent's place, the color played and the result. Both show the rating, points over games played and the performance, and a click on a result opens the game.
- **Felix's words (verbatim, 2026-12-18):** "Do we already have something like a cross table to show how to show tournaments? And who the players, how they competed against each other?" On the recommendation: "focus on the cross table. Do everything as you recommend." On tournaments with missing games: "The problem is the database. In the MEGA database all the data is complete. So... Yeah, that's all fine. Don't focus on this now".
- **Ruled out:** A note such as "26 of 56 games": the number of games a tournament should have cannot be told from its games (a single or double round robin, tie-break games), and points over games played and empty cells already show a gap. Merging a tournament that a database holds under several names.
- **Decided by the implementing session (not Felix's words):** the grid is used when at least half of all pairings were played; a match between two players has one column per game; equal points outside a grid are ordered by performance; online pools without rounds, and tables that would need more than 60 result columns or more than 8 results in one cell, show the standings only. Points stand directly after the player, so they stay in view in the narrow pane.
- **Date:** 2026-12-18.

## 2026-12-19 — One detail pane for every Library file and database

- **Question:** How should the Library's right column be arranged, so that it is not a stack of unrelated buttons, and do downloaded account games belong under Files or Databases?
- **Choice (Felix, 2026-12-19, accepting the recommendation):**
  - Files, repertoires and databases share one header (name, type, number of games), one row of everyday actions with one gold button, and a ⋯ menu that holds everything else in groups, Delete last. Databases keep their name, description and statistics below.
  - "Explore" becomes "Open database"; "Replace player name" moves into a dialog; Remove Duplicates and Remove Empty Games ask first; an unavailable search index keeps its warning and repair in view.
  - Account games stay PGN files under Files ("One Library", 2026-10-04). The Files heading no longer shows the folder's name, which read as a description ("Files · Repertoire"); it is a hover hint. The type badge says "Games".
- **Felix's words (verbatim, 2026-12-19):** "The right side, the right column doesn't look very beautiful to me. It looks a bit unstructured with too many information. And the buttons don't have a system to me." On the heading: "Because it says above files repertoire in the left column. But this is not a repertoire, these are my games. So is this correctly saved like this? Or should it rather be in databases below?" On the recommendations: "Do everything as you recommend. Full auto on a separate worktree."
- **Supersedes in part:** "2026-12-18 — The file panel's actions match the database panel" (Rename, Move, Export to PGN, Version history and Delete as visible buttons) and the Library actions layout of the same day (Games, Manage and Advanced tools sections of the database panel). The row icons for Delete and Move stay.
- **Ruled out:** Converting account games to databases, or listing the PGN files under Databases, where moving, renaming and folders work differently.
- **Decided by the implementing session (not Felix's words):** a linked file's Export to PGN copies the file itself, as for every other file, instead of writing it anew from its search index; a database that cannot be read keeps a visible Delete button; a collection whose file is missing shows only its repair. Since 2026-12-31 (f-20261230-85, implementing session): the entry of a file deleted outside Studio offers "Remove from Library" after a question, and another source only for an account's file; a file that is there but cannot be searched keeps the repair.
- **Date:** 2026-12-19.

## 2026-12-19 — A file's games are searched, only a database is opened

- **Question:** What should a PGN file with a search index call the button to its database view, and does the Files heading still hint at the folder's name?
- **Choice (Felix, 2026-12-19, accepting the recommendation):**
  - For a file the button says "Search games", with the hint "Search and filter these games, with player and opening statistics". Databases keep "Open database".
  - The Files heading no longer shows the folder's name on hover. The settings show the folder, and so does an empty Library.
  - Account games stay under Files, because the PGN file is the original and the database is its search index.
- **Felix's words (verbatim, 2026-12-19):** "I still don't quite understand why this database now or why it says open database and then it opens as a database and why it is still listed as a file. And when I hover the file, it still says, folder repertoire." On the recommendation: "Do everything as you recommend."
- **Supersedes in part:** "One detail pane for every Library file and database" of the same day: its "Open database" wording for files and its hover hint on the Files heading.
- **Ruled out:** Listing account games under Databases, which would split the PGN files across two places in the Library.
- **Date:** 2026-12-19.

## 2026-12-19 — A game opens with its latest report

- **Question:** When a game already has a report, does opening it show that report, and how do the report's buttons look?
- **Choice (Felix, 2026-12-19, accepting the recommendation):**
  - The latest report opens by itself: the one the user ran last, or the one Studio made in the background. Its evaluations, chart, key moments and the marks in the notation are there at once.
  - It is only shown. Nothing is written into the game, so looking through games changes no file or database, and the user's own marks stay. "Regenerate" writes a new report into the game, as before.
  - "Show the review from …" is gone. "Generate report" is one small button, and "Regenerate" has a hover hint that says what it does.
- **Felix's words (verbatim, 2026-12-19):** "I think there should always be the report open that was made lastly and only if I want a different report. [...] Because most of the time I just want to see the old report that was already run. And additionally, I don't like those buttons. They are way too long and they should be much more compact, maybe next to each other." On the marks: "Yes, that's completely fine. Especially for online games where I didn't add those notes. I want the notes that were added by the report." On the recommendations: "Do everything as you recommend."
- **Supersedes in part:** "2026-12-16 — The Coach reads the stored review of the open game" (showing the review stays the player's click) and the stored choice of 2026-11-29, whose "All moves" now replaces the user's marks only for a report the user runs.
- **Decided by the implementing session (not Felix's words):** repertoire files do not open a report by themselves, because training reads their marks; undoing a report does not bring it back at once.

## 2026-12-19 — Finding your way in a notation with many variations

- **Question:** A feedback-sheet wish (row 76): in a large file with many variations the user loses track, unlike in ChessBase, of where he is and which variations there are. He had no solution in mind. What does the notation need?
- **Choice (Felix, 2026-12-19, accepting the recommendation):**
  - Every side line has its own fold arrow and a first move that stands out. Folded, it keeps its first three moves and its size.
  - One header button collapses and expands all side lines, so the notation reads like a table of contents. Going to a move inside a folded line opens it.
  - The current move is solid gold, gold guide lines mark the side lines around it, and a row above the moves shows the way there ("Main line › 2. d4 › 8. Bd3"); each part is a way back.
  - Moves and comments have even, tighter line spacing.
  - No mockup first: the user judges it by using it.
- **Felix's words (verbatim, 2026-12-19):** "Can't you just build it like you recommend and then I can install it and he can afterwards always say again that he wants some new changes"; "he has to use it to see how it really works"; "Do everything as you recommend."
- **Ruled out for now:** ChessBase's blue and green comment colours. Structure should carry the overview, and colour already marks move quality and the Coach. It is the next step if moves still drown in long comments.
- **Decided by the implementing session (not Felix's words):** in a repertoire with named positions the header button still folds the headings alone, as decided on 2026-12-02 ("Repertoire overview E1: Collapse all"); its side lines have their own arrows. A side line that starts at a named position folds at its heading only. Three plain moves or fewer have no arrow, since folding would hide nothing. In such a repertoire the row above the moves keeps to the user's own position names ("Repertoire overview E2: the path of names"); in a game with side lines it also stands on the main line ("Main line"), so the list never jumps under the mouse.
- **Follow-up (Felix, 2026-12-19, after trying it):** every variation keeps the one background colour ("Let's keep it to one background color, as you suggest"); a second shade per level is ruled out. Levels are told apart by a wider indent and stronger guide lines, and all text of a variation starts at the same edge ("shouldn't this be completely aligned with 9 b3?").
- **Second follow-up (Felix, 2026-12-19, accepting the recommendation):** in the table view, main-line moves, their comments, diagrams and first-level variations share one left edge; only the move numbers and the fold arrows stand before it. A comment on Black's move also starts there, not under the move, because long comments need the full width. Felix: "I'm not sure if it's right that the comment and the three dots are not aligned".
- **Third follow-up (Felix, 2026-12-19, accepting the recommendation):** the first move of a side line keeps the size of the moves after it and is only bolder. Felix: "Are you sure that this really helps or is this not more confusing than helping?" Larger, it read as the better move, and arrows, indentation and guide lines already show where a line starts. If it still bothers, the bold goes too. With it: the notation hides a semicolon that stands alone before a game link (the file keeps it), and the tabs beside the board are never cut off in height.
- **Fourth follow-up (Felix, 2026-12-19, accepting the recommendation):** moves with a quality mark keep their colour, and light mode shows it more strongly. Felix: "in light mode it's almost not visible at all. In dark mode I see it better." Ruled out: a coloured background behind marked moves, because backgrounds already mean side lines and the current move. Accepted: "!?" and "?!" gain little, because light green and yellow must be dark to be readable on a light page.
- **Date:** 2026-12-19.

## 2026-12-19 — Own games opened from the browser extension are the stored games of the account

- **Question:** After an online game, must the user download the account's games again and look for the game in the Library, or can the browser extension's button lead straight to a copy that keeps the analysis, without duplicates?
- **Choice (Felix, 2026-12-19, accepting the recommendation):**
  - A finished game of a connected account whose games were downloaded before opens as the stored game of that account's file. Studio adds it first when it is missing, casual games included. Saving updates that copy.
  - Other players' games open in an unsaved tab as before.
  - Studio fetches new games of those accounts when it starts. The first download of an account stays the user's own click, because it can bring thousands of games.
- **Felix's words (verbatim, 2026-12-19):** "in the future I want to play a game in Leaches and then directly open it via the browser extension to directly open it in studio and then analyze it directly in studio. Is it possible to then save it into the file of my online games so that I don't have to update it or how do you recommend doing this without duplicating games and to make it not too complicated." On the recommendation: "Do everything as you recommend."
- **Ruled out:** Asking on each click where the game should be saved. Downloading all casual Lichess games with the account.
- **Decided by the implementing session (not Felix's words):** a click waits at most 30 seconds for the stored game; then the game opens unsaved with a notice. The fetch at start shows nothing when it fails, and has no setting. (Since 2026-12-28 the account card shows a line; see "The account card says when new games could not be fetched".)
- **Date:** 2026-12-19.

## 2026-12-19 — The tabs beside the board stay on one line

- **Question:** In a smaller window the tabs beside the board (Analysis, Report, Database, Annotate, Coach, Info) wrap onto a second line. Is that sensible, or should they shrink to their symbols?
- **Choice (Felix, 2026-12-19, accepting the recommendation):** Always one line, shrinking only as far as needed. The tabs first move closer together. Where that is not enough, the active tab keeps its text and the others show only their icon, with the name as a hover hint. The labels are measured, so it works for every pane width, language and number of tabs.
- **Felix's words (verbatim, 2026-12-19):** "Do you think it is sensible like this or should it rather collapse into just showing the symbols and stay in one line or what do you recommend?" On the recommendation: "Do everything as you recommend."
- **Ruled out:** Symbols only. The Coach's icon also stands for "Ask the Coach" and "Assistant", and with the active tab's text you always see where you are. The icons shift a little when you switch tabs, which is the accepted cost.
- **Decided by the implementing session (not Felix's words):** very small windows, which listed the tabs one below the other, use the same line; the strip wraps only where not even the icons fit.
- **Date:** 2026-12-19.

## 2026-12-19 — The Coach sees the puzzles solved on the website, in the app and on other computers

- **Question:** Do we need synchronization with the website? Someone may train on the phone on the train and go through it in Studio later, and the Coach knew only what this one Studio had recorded.
- **Choice (Felix, 2026-12-19, accepting the recommendation):** The Coach reads the account's puzzle history from the server when it looks something up: an overview across all devices, and one puzzle in full when needed. It does so automatically once an account is connected and the updated notice is accepted, without a setting of its own.
- **Felix's words (verbatim, 2026-12-19):** "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** A two-way sync. A history browser in Studio. Uploading offline puzzles, endgames and repertoire practice to the website.
- **Decided by the implementing session (not Felix's words):** coordinates rounds played elsewhere stay out, and the overview says so; a puzzle solved elsewhere has no link into Studio, the Coach writes down the position. Technical record: `d-20261219-18`.
- **Date:** 2026-12-19.

## 2026-12-19 — The Coach links moves and lines of other games

- **Question:** The Coach could link a whole other game, or a move of the game on the board, but not a move of another game. What should such a link do, and what should a line that starts in another game do when it is clicked?
- **Choice (Felix, 2026-12-19, accepting the recommendation):** Pointing at the move previews the position without touching the main board. A click opens the game if needed and lands on the move. It works for reviewed games and database games, and in older chats beside another game. A line of another game opens that game at the line's start; inserting it stays a separate button there, so only the insert button ever changes a game.
- **Felix's words (verbatim, 2026-12-19):** "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Opening the game and inserting the line with one click, because it leaves unsaved changes in that game.
- **Decided by the implementing session (not Felix's words):** moves of the board's own game open that game too once another one is on the board. Answers written before this change keep their old behavior. A game that was moved or changed since its review shows its moves as plain text.
- **Date:** 2026-12-19.

## 2026-12-20 — Dutch is the first of four new languages

- **Question:** Is it sensible to add Dutch, Japanese, Indonesian and Hindi now, all together or one at a time?
- **Choice (Felix, 2026-12-20, accepting the recommendation):** One language first, and that is Dutch. It ships complete, interface and Guide together. The other three follow later, each complete as well.
- **Felix's words (verbatim, 2026-12-20):** "Or maybe just one new language to start with?" On the recommendation: "Do everything as you recommend." and "Start with Dutch".
- **Ruled out:** Shipping a language with the Guide still in English.
- **Decided by the implementing session (not Felix's words):** informal address ("je"), chess terms as on the website except "penning" for a pin, where the website says "Pin"; "tab" for the panels beside the board and "tabblad" for the window's tabs; the settings list the language as "Nederlands"; the website's recorded Dutch voice is used for the visualization puzzles. No native speaker has checked the wording yet. Technical record: `d-20261220-03`.
- **Date:** 2026-12-20.

## 2026-12-20 — A player's statistics take several time controls at once

- **Question:** Felix, on a player's card in Mega Database: "Currently for time control I can only select one choice. Do you think it would be better to make this a filter where I can select multiple time controls because for example I am only interested in classical and rapid but not blitz and bullet and this is currently not possible to select?"
- **Choice (Felix, 2026-12-20, accepting the recommendation):** The Time control filter of Overview and Openings takes any combination, with "Any" first and nothing ticked meaning all, like the Coach's Insights. "Last games" follows the filter. Games without a stated time control leave Classical and get their own entry "Not stated", offered only when the player has such games. Ratings stays a single choice, because the ratings of two time controls are different scales.
- **Felix's words (verbatim, 2026-12-20):** "Do everything as you recommend. Full auto on a separate worktree."
- **Decided by the implementing session (not Felix's words):** "Last games" also follows the Website filter of online games.
- **Extended the same day:** The Openings tab of a database player had no time control filter. Asked whether it should get the same one, to prepare against only an opponent's classical and rapid games, Felix answered: "y do it now". It filters the over-the-board and the online games. Decided by the implementing session: "Prepare on board" carries the choice into the board's time-control buttons, where games without a stated time control count as classical unless their event's name says otherwise.
- **"Analyze on board" too, the same day:** On the open question whether "Analyze on board" in the user's own statistics under Accounts should also take the time controls along, recommended "so both buttons work the same way", Felix answered: "Do everything as you recommend." With several accounts shown, the board still opens without a pinned database, and so without the filter. The board groups games by its own bounds, so Chess.com's longest rapid games (30 minutes) count as classical there.

## 2026-12-20 — Opponent preparation trains only the lines that will come up

- **Question:** The training from the Preparation tab followed the user's whole files below every position the opponent had ever reached. Should it train only what this opponent plays, can old lines be left out, and is a preparation kept?
- **Choice (Felix, 2026-12-20, accepting the recommendation):** By default the training follows only the opponent's own lines, down to the single position in any move order, and the user's next answer where his games end. Lines are ranked by how likely they come up, newer games counting more. Groups by first move and single lines can be ticked; a first move given up years ago starts unticked but stays visible. The user's defense can be chosen. "Prepare for an opponent" on the New Tab page goes from a name to the training in a few clicks. A started preparation is kept per opponent and color as a selection, never as a copy of the files. Time left after the opponent's lines is filled with the reference database's most common replies, always after his own and named as such.
- **Felix's words (verbatim, 2026-12-20):** "it's not sensible to train the whole file if he just plays very specific lines. It should be down to the line level only the moves" — "before you have 10 minutes to prepare and you want to get as much out of this preparation as possible and you just want to do a few clicks and then start training the lines that will actually come in the game. That's the whole goal behind this." — "saving it per opponent is also a nice addition because maybe you prepare it once and then you train it a few times before you actually play the game." On the plan: "Do everything as you recommend."
- **Ruled out:** Training everything below his lines by default; it stays as a choice. A generated preparation file.
- **Supersedes:** in "2026-11-24 — Opponent preparation against the user's own repertoire, without AI", the order by how often he reached a line and the preparation that is not kept. Games and last date stay beside every chance.
- **Decided by the implementing session (not Felix's words):** a third scope "Only his lines", without filling the time; the notation still never folds a file's main continuation; the minutes of a preparation are its own and no longer change the daily training; the training box stands above the lists. Technical record: `d-20261220-06` to `d-20261220-09`.
- **Added the same day, after Felix asked "What does automatic mean? … should we explain this somehow?" and then ordered "Do everything as you recommend":** the period control names the window it took ("Automatic (3 years)") and its open list states the rule with the 20 games; the summary line no longer repeats the period; the "Chance" heading explains the percentage, because "1 of 22 games" beside "98 %" looked like a mistake.
- **Date:** 2026-12-20.

## 2026-12-20 — Indonesian, Japanese and Hindi follow together

- **Question:** Should the three remaining languages come one by one, in another terminal, or together here?
- **Choice (Felix, 2026-12-20, accepting the recommendation):** All three at once in one worktree, with one commit per language, one push and one CI run. Each ships complete, interface and Guide together.
- **Felix's words (verbatim, 2026-12-20):** "What about the three remaining languages? I want to do all of them now." On the recommendation: "go".
- **Ruled out:** One push per language, because each would cost a whole CI run without testing anything more.
- **Decided by the implementing session (not Felix's words):** Indonesian addresses the user as "Anda" like the website, Japanese uses the polite です・ます form, Hindi uses "आप"; chess terms come from the website; the settings list the languages as "Bahasa Indonesia", "日本語" and "हिन्दी". Indonesian uses the letters R M B G K and the website's recorded voice. Japanese and Hindi keep the English letters, and their visualization puzzles are read in English, because the website has no recordings in these languages. No native speaker has checked the wording yet. Technical record: `d-20261220-05`.
- **Date:** 2026-12-20.

## 2026-12-20 — The Coach sees the arrows, without Studio interpreting them

- **Question:** Felix draws prepared answers to rare moves as colored arrows instead of entering variations, and the Coach could not see them. Should Studio also read his colors as a system, in the game review, the statistics and the preparation's gap list?
- **Choice (Felix, 2026-12-20, accepting the recommendation):** The Coach gets the arrows and marked squares of every user's repertoire and of the game on the board, as drawn. Studio does not interpret them; the Coach goes by what the player tells it. The review, the statistics and the gap list stay as they are for now.
- **Felix's words (verbatim, 2026-12-20):** "I completely agree with you to first show the coach the arrows for all users without interpreting them. I think this is the best solution for now. And then we see how it goes." — on cyan: "cyan is the same as blue or yellow or red. It's just another option."
- **Ruled out for now:** A setting for the meaning of colors, with arrows counted as prepared moves in the review, the statistics and the gap list. It comes back if the review should flag these moments without the Coach, or if false gaps disturb him.
- **Decided by the implementing session (not Felix's words):** the Coach's notice names the arrows, so every connection is asked once more; arrows of later moves give way first when a look-up is too long.
- **Date:** 2026-12-20.

## 2026-12-20 — The Coach sees Arenas on their own and Duels by name

- **Question:** Which of the website's other ways to solve puzzles should reach the Coach: rated Duels, unrated Duels, Riddle Streak, Arenas? Or everything, and the Coach decides what matters?
- **Choice (Felix, 2026-12-20, accepting the recommendation):** Arenas reach the Coach as a group of their own, never mixed into the training totals, and only once the Arena is over. Rated Duels stay in the training and are named as Duels. Riddle Streak and unrated Duels stay out, and the Coach's overview says so.
- **Felix's words (verbatim, 2026-12-20):** "When I do serious training, I use the training plan or the normal training. That a rated duel goes in is good as well. But when a duel is unrated, and I also think that riddle streak is not really appropriate, And arena might be interesting." On the recommendation: "Do everything as you recommend."
- **Ruled out:** Sending everything: Studio adds the totals up before the Coach sees them, a Streak run ends with a mistake by design, and an unrated Duel is the player's own way to say that it does not count.
- **Decided by the implementing session (not Felix's words):** the updated notice is accepted once more per connection; the Arena's name, rank and opponents are not sent. Technical record: `d-20261220-16`.
- **Date:** 2026-12-20.

## 2026-12-20 — The Coach links into the repertoire

- **Question:** Felix's Coach suggested clickable repertoire links. What should a link open, and what may it never do?
- **Choice (Felix, 2026-12-20, accepting the recommendation):** An answer can link to a repertoire file, a chapter or the exact position under discussion. A position opens the original chapter, not the combined tree, in a tab of its own with the chapter's arrows, squares and comments; the game on the board stays as it is. A place that is gone or could mean several is said and opens nothing. No identifiers are written into the PGN files.
- **Felix's words (verbatim, 2026-12-20):** "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Opening the combined tree for a position, as "Show in repertoire" in the Insights usually does: the link names one chapter.
- **Decided by the implementing session (not Felix's words):** the link shows file, chapter and move with a book icon and previews the position on hover, without arrows; a file link opens the combined tree; the Coach names chapters by White and Black like the rest of the app. Technical record: `d-20261220-17`.
- **Date:** 2026-12-20.

## 2026-12-20 — The games list shows the exact time control

- **Question:** An online game's list row says "rated blitz game", so a 3+2 game cannot be told from a 5+3 one without selecting it. Should the list show the exact time control?
- **Choice (Felix, 2026-12-20, accepting the recommendation):** A narrow "Time" column right after Result, in the short form players use ("3+2"), with the words on hover. It appears only where a listed game states a time control, and sorts by length.
- **Felix's words (verbatim, 2026-12-20):** "there is a big difference between a Blitz Game of 3 plus 2 or a Blitz Game of 10 plus 5. And I currently can't distinguish this." On the recommendation: "Do everything as you recommend."
- **Ruled out:** The time control inside the Tournament text, because that column shows the event name stored in the game. A filter for one exact time control is a possible next step, not part of this.
- **Decided by the implementing session (not Felix's words):** length is the base time plus 40 increments, as everywhere else in Studio; a daily game shows its days per move; the read-only preview reads a time control written in minutes ("3+2", "90+30") the same way.
- **Date:** 2026-12-20.

## 2026-12-20 — Opponent preparation follows his games through another move order

- **Question:** Felix's preparation against Poysti trained only 1... f5: Poysti's game went 1. c4 f5 2. g3 Nf6 3. Bg2 g6 4. Nc3 Bg7 5. d3, which reaches Felix's Dutch file's 1. c4 f5 2. Nc3 Nf6 3. d3 g6 4. g3 Bg7 5. Bg2, but the preparation knew only the file's order. "Is there a way to include something like this?"
- **Choice (Felix, 2026-12-20, accepting the recommendation):** When he plays a move the files do not hold, his games through that move are looked at; if one reaches a position of the files within a few moves, the move is a transposition, not a gap. The gap list keeps only his games that never come back; the Lines list shows his move order with "transposes into your line"; the training goes on from there. A transposition game outside the chosen period does not count.
- **Felix's words (verbatim, 2026-12-20):** "Yes, I agree with all of that." — "Yes, I think the transposition handling is the most important thing." — "Do everything as you recommend. Full auto on a separate worktree."
- **Not built as accepted:** the accepted proposal also had his and the user's bridge moves played automatically on the training board with a note. The training replays only moves that stand in the file, so it reaches the position by the file's order; how the training card should show his order is open for Felix in f-20261220-09.
- **How the training shows his order (Felix, 2026-12-21, f-20261220-09):** option (A), the recommended one: the training card names his move order above the board's question ("Poysti reaches this position in another order: 1. c4 f5 2. g3 …"), and the board keeps the file's moves. Rejected: (B) playing his moves on the board, which would need a board path outside the file's tree; (C) nothing in the training. Felix's words (verbatim): "do a". He gave no reason.
- **A first move he gave up (Felix asked agy and Claude to settle it):** Felix: "About dropping e4 to under 1% here I am not completely sure. Because if he played this in the past it might actually be that he plays it again. […] Review this with antigravity and come to a conclusion". Conclusion: at his first move a dated game counts half after 1.5 years instead of 3, with no cut-off and no floor, and undated games keep their weight; 40 games of 1. e4 from 2012 to 2018 against 87 of 1. c4 since give 1. e4 about 2 %, not 11 % and not below 1 %. Claude's first proposal (count only the games after he switched) is ruled out. Technical record: `d-20261220-23` (transpositions) and `d-20261220-24` (first move he gave up).
- **Decided by the implementing session (not Felix's words):** the limits — his newest 500 games per source, 60 half-moves of each, back in the files within 12 half-moves after his move, at a position reached by at least the minimum games; the share of his games that took a transposition carries the chance; undated games keep the 3-year weight; the Coach's preparation reads the games without building a search index.

## 2026-12-20 — Pausing a repertoire or a chapter for automatic training

- **Question:** Felix plays only the Caro-Kann as Black for now, but his Sicilian repertoire still appears in Train openings and in opponent preparation. Can a repertoire be left out without deleting it?
- **Choice (Felix, 2026-12-20, accepting the recommendation):** A "Pause training" switch for a whole repertoire file and for a single chapter, with a "Paused" label on both. A paused repertoire or chapter is left out of Train openings, the due counts on the New Tab and in the Library, opponent preparation (lines, gaps, "You play" choices, preparation runs) and the Coach's view of the repertoires. Practice inside the repertoire's own tab still trains it, and says that it is paused. Progress is kept, and the pause is saved with the file, so it travels and syncs with it. Single moves cannot be paused. (Replaced on 2026-12-26: training can be paused from a single move on.)
- **Felix's words (verbatim, 2026-12-20):** "I want to exclude those in general from all the opening preparation, I mean from all the opening training because I don't play this at the moment." On the recommendation: "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Pausing single moves (replaced on 2026-12-26); a pause kept only on this computer.
- **Decided by the implementing session (not Felix's words):** the Library has no right-click menu on its rows, so the file's switch is in the file's ⋯ menu and the chapter's in the chapter list's right-click menu; the pause is a `[Training "paused"]` tag in each paused chapter, because the file's side information does not sync. Technical record: `d-20261220-21`.
- **Date:** 2026-12-20.

## 2026-12-21 — Today and the automatic training log on one Training page

- **Question:** Felix asked for a "Today" view of the training due now and for the automatic training log of GitHub issue #21. Where does Today live, and how do the player without AI and the Coach share it?
- **Choice (Felix, 2026-12-21, accepting the recommendation):** One page, Coach → Training. Today's day card shows what is due now (repertoire positions, lessons) with Start, and the day's tasks with their trainer, the minutes logged toward them ("6 of 15 min") and Start. A finished practice session (ChessRiddle Training, repertoire practice, offline puzzles, endgames, coordinates) is logged by itself with its active time and counts toward a task of its day that names its trainer; nothing counts twice. A switch on the page turns automatic logging off; logging by hand stays. The Coach reads and changes the same rows through its tools, with its mark and undo. Nothing is added to New Tab.
- **Felix's words (verbatim, 2026-12-21):** "do 1. Do everything as you recommend. Full auto on a separate worktree." On the day card: "This is the only thing that exists today, but I imagine that you want something different and think about how to connect what you want to build with the coach." And: "In general, try to reuse as much as possible and give the coach full access … The page should work, if I understand you correctly, for someone without AI as well as for the coach to edit stuff there. … when I do my training and I use the coach and I have my AI connected, I don't want this to be split up somehow."
- **Ruled out:** A separate Today page or New Tab card; mapping trainers to training-plan areas.
- **Decided by the implementing session (not Felix's words):** sessions under 2 active minutes are not logged; an entry falls on the day the session started; only sessions that end after the update are logged (no backfill); lesson reviews are not logged yet; the switch is on by default and sits in the This week card. Technical records: `d-20261221-13`, `d-20261221-14`, `d-20261221-15`.
- **Date:** 2026-12-21.

## 2026-12-21 — Four training areas, a neutral template, and a balance per player by the Coach

- **Question:** The Coach suggested making Felix's own training split the default methodology for every player. Felix: "The coach used my training plan as a default because I have a rating over 2000. But of course this doesn't apply to all players. So I think the percentages are somewhat off. Can you still make some use of what he said?" A first version with starting shares by rating (1f3e9a64b) was reverted the same day (461eea815), because it broke the 2026-11-29 record of step 3c: no fixed table from a rating to a training split, and no ChessMood numbers in the product. How should the plan work inside that record?
- **Choice (Felix, 2026-12-21, accepting the recommendation):** The template and the Coach use four areas, each with its question: Calculation (how well can I think?), Study (what do I know and understand?), Play (how well can I apply it?) and Fix (what can I learn from my games?). The template without AI gives each area a quarter of the hours, asks for no rating, still says that it knows nothing about the player, and adds one general sentence: tactics usually bring lower-rated players more, opening preparation matters more as the rating rises. The Coach works out the balance for the player from the rating, goal, time, competitions, habits and recurring mistakes, and says why; it asks for the strength only when it does not know it, sorts an activity by its main purpose, judges the balance over several weeks, never turns a missed session into debt, improves a saved plan instead of replacing it, and looks for the cause when training improves but the same mistakes stay in the games.
- **Felix's words (verbatim, 2026-12-21, on that recommendation):** "Do everything as you recommend. Full auto on a separate worktree."
- **Ruled out:** Starting shares by rating, derived from ChessMood or our own; one player's split as the default for everyone; an eleven-field training-preference form; duplicate-time validation. Opening the activity straight from a daily task is a later feature.
- **Still in force:** the 2026-11-29 record of step 3c, unchanged. `prompt_holds_the_rating_and_materials_rules_and_names_no_method_or_author` keeps rating numbers and percentages out of the Coach's prompt.
- **Decided by the implementing session (not Felix's words):** the template writes the explanation of the four areas into the plan's note. The bundle ceiling is `d-20261221-29`; `d-20261221-23` describes that of the reverted version and no longer applies.
- **Date:** 2026-12-21.

## 2026-12-21 — The Coach reads its answers aloud and takes questions by voice

- **Question:** Felix asked whether the Coach's answers can be read aloud, whether speaking a question belongs in the same build, and how moves in an answer are handled. Which voices, when does it read by itself, and what happens to a spoken question?
- **Choice (Felix, 2026-12-21, accepting all six recommendations):** Both are built now, reading aloud first. Voices and recognition run on the computer and are downloaded on first use. A speaker button is under every answer, and "Read answers aloud" offers never, when I asked by voice (the default) and always. The spoken move is marked in its line and the board stays still. A language without a voice says so and is not read in English. The Coach voice has its own speed. A spoken question goes into the field to be checked and is never sent by itself.
- **Felix's words (verbatim, 2026-12-21):** "Could we also include a way to just read the answer that the coach gives me? Because I imagine that many people prefer to hear the answer instead of reading it." On asking by voice: "I definitely want to include speaking questions because that's how I always work. I use handy the dictation program here so I don't need it but I suspect that many people don't have such a program by default and for them it would be helpful to just enter a command by voice." On moves: "And also think about how to handle stuff like this when some moves are presented." And: "Do everything as you recommend."
- **Ruled out:** A cloud voice or cloud recognition; sending a spoken question without a check; an English voice for a language without one.
- **Decided by the implementing session (not Felix's words):** Piper voices and Whisper small through a separate helper program; no voice for Belarusian, Hindi, Indonesian, Japanese and Korean, because none has a licence that allows passing it on; a recording ends after 2 minutes; the microphone is in the Coach's composer, not in the Assistant's. Technical records: `d-20261221-12`, `d-20261221-28`.
- **Date:** 2026-12-21.

## 2026-12-22 — A double-click on a file with a search view opens that view

- **Question:** A double-click (or Enter) on a PGN file in the Library always opened its first game. What should it open for a file with many games, such as the online games?
- **Choice (Felix, 2026-12-22, accepting the recommendation):** A file with a "Search games" button opens that search view, as a database does, and always in a new tab. A repertoire without the button still opens its tree, any other PGN file without it still opens its first game, and a folder still opens and closes. While the search index is not ready, the double-click only selects the file, whose details show the warning and the repair.
- **Felix's words (verbatim, 2026-12-22):** "When I double click I expect to enter this search games view. I think this would make more sense because I didn't click on a specific game so I would expect to enter the search games view and only then when I double click a specific game then enter into this game." On the recommendation: "Do everything as you recommend."
- **Date:** 2026-12-22.

## 2026-12-22 — A deleted game stays deleted when its account is downloaded again

- **Question:** A game deleted from an account's games came back with the next download if it was from the newest Chess.com month or was the newest Lichess game. Should it stay deleted, or should the file mirror the online account? (f-20261222-37)
- **Choice (Felix, 2026-12-22, accepting the recommendation):** It stays deleted, whatever its age. Restoring an earlier version of the file brings it back. When the account's whole game file is removed and the account is downloaded again, Studio starts fresh and fetches everything.
- **Felix's words (verbatim, 2026-12-22):** "stay deleted"
- **Reason (from the recommendation he accepted):** Whoever deletes a game expects it to be gone, and until now that depended on when it was played.
- **Ruled out:** The account file as a mirror of the online account.
- **Date:** 2026-12-22.

## 2026-12-22 — The Coach's reading: controls, speed up to 3×, the sentence marked, a male voice by default

- **Question:** Felix, after hearing the first version: "the controls look a bit confusing because there is a lot of empty space left at the bottom. And what I am definitely missing is a speed controller for the playback. And what I would like to see is a mark where it currently is reading. Do you think that this is sensible either to mark the whole paragraph or exactly the word where it's currently reading?" And: "Can I somehow change the voice? Because for English it's downloading a female voice that I don't like. I would like to have a male voice."
- **Choice (Felix, 2026-12-22, accepting the recommendation):** While an answer is read, one bar above the question field holds pause, next paragraph, speed and stop; only the speaker stays under the answer. The speed applies at once and goes up to 300 % (Felix: "it should go up to 300%"). The sentence being read is marked, neither the paragraph nor the word, and the chat scrolls along until the reader scrolls away. The voice can be chosen, and a male voice is the default.
- **Felix's reason for the male default (verbatim):** "In general, I think the default should always be a male voice, because most of the chess users, I expect 90% are male, and I think it's more natural to have a male coach. I find it more natural, and I think most users as well."
- **Ruled out:** Marking single words (the voice reports no word times, so the mark would drift); marking the paragraph (too coarse).
- **Decided by the implementing session (not Felix's words):** the four male English voices Norman (default), Joe, John and Bryce beside the two female ones; French, Italian and Ukrainian keep their female voice, because no male one with a fitting licence and quality works with the speech program; the voice is also chosen in the bar, which reads the answer again from its start.
- **Date:** 2026-12-22.

## 2026-12-22 — A Coach voice that is not installed takes over only after its download

- **Question:** Felix, after picking Joe while Norman was reading: "now it gives me this option to install Joe, but I can't return somehow. If I just want not to download another package but go back to Norman, there is no way to do so. What do you recommend here?"
- **Choice (Felix, 2026-12-22, accepting the recommendation):** The list shows the download size of voices that are not installed. Picking one leaves the present voice and its reading as they are and offers the download above the bar, with "Install" and "Keep <present voice>". Once installed, the new voice reads the answer again from its start. The settings row works the same way.
- **Felix's words (verbatim, 2026-12-22):** "Do everything as you recommend."
- **Settings list:** Felix on the cards of all voices in the settings, 2026-12-22: "the way you structured it here in the settings is unbelievably ugly" and "make this better and more compact." Built: one line per download across the row's width, only the speech program, speech recognition and the installed voices at first, the rest under "More voices"; the same lines in the chat (layout decided by the implementing session).
- **Ruled out:** Only a Cancel button on the download card: the reading would still stop with the click on another name.
- **Date:** 2026-12-22.

## 2026-12-22 — A transposition into another game opens a new tab, into another repertoire chapter it offers the way back

- **Question:** Felix, after a click on the transposition marker in his file of played games: "the game disappeared and the new game opened. Is this on purpose? Because now I don't see an easy way to come back to the game I had just opened. [...] Or should the new game open in a new tab? Or what do you recommend here?"
- **Choice (Felix, 2026-12-22, accepting the recommendation):** In a file of games, the marker opens the other game in a new tab at the same position and leaves the open game as it is. In a repertoire it still switches the chapter in the same tab, and a "Back to <chapter>" button above the moves returns to the exact move. Within one game the marker jumps in the notation as before. This replaces "Switch chapter in same tab" of 2026-11-24 for every file that is not a repertoire.
- **Felix's words (verbatim, 2026-12-22):** "Do everything as you recommend."
- **Decided by the implementing session (not Felix's words):** a game that is already open in a tab is shown there instead of opened twice; the way back leads through several jumps, latest first, at most 20, can be closed with ×, lands on the nearest earlier move when the move left was discarded, and ends with the tab, a restart, or a change of the order or number of chapters.
- **Left for later:** a list of all games with the position instead of the first one, recommended as a separate step. Ordered and built the same day, see the next entry.

## 2026-12-22 — The transposition marker lists all games with the position

- **Question:** The marker leads to one game, even if several games of the file reached that position. Should a list of all of them be added?
- **Choice (Felix, 2026-12-22, accepting the recommendation):** Yes.
- **Felix's words (verbatim, 2026-12-22):** "Yes, build the list of all games now."
- **Decided by the implementing session (not Felix's words):** the list opens at the marker when more than one place holds the position; with a single place the marker still goes there at once, and a transposition only within the open game still jumps. One row per game with its date and result; games with another move order come first, those with the same moves after them. A row opens its game as the marker did: a new tab for a game, the same tab with the way back for a repertoire chapter. The list covers the open file, within the marker's existing size limits, and a position that every game reaches by the same moves still has no marker.

## 2026-12-22 — Automatic reports: strength, better lines, and what is saved in the game

- **Question:** Felix, after a report he had not started stood on his game: "Maybe this should be a user setting, how those automatic reports should be generated. Because maybe some users prefer a quick report. prefer, like myself, to always have a depth 24 report. And maybe there should also be a setting about how better lines, if they should be added or not. Because I think if there is already an automatic report running, it's not sensible that I have to run a different report again."
- **Choice (Felix, 2026-12-22, accepting the recommendations):** Automatic reports are "Quick (0.5 s per position)" by default or "Same as my own reports", for games reviewed from then on. Their better lines show in the notation by default, with a switch, recognizable as engine lines and not saved. "Save to game" in the report writes everything into the game. Engine lines and engine marks can be hidden without hiding the player's own. A move or comment added to an engine line makes it the player's.
- **On saving automatically:** Felix asked "I'm not sure if it's really necessary to show and save with one click or if we shouldn't do the setting always save. Because I think Leachess does it differently." After the recommendation against it: "build it. Do everything as you recommend."
- **Reason (from the recommendation he accepted):** The report opens with its game every time anyway. Written into the file it would mix engine lines with the player's own notes and change games nobody opened.
- **Ruled out:** A setting that always saves automatic reports; reviewing already reviewed games again (Felix: "It's fine if it only works for games which I upload from now on, not for the ones I already analyzed.").
- **Decided by the implementing session (not Felix's words):** "Better lines" is one switch for own and automatic reports, as for the marks; the right arrow does not stop at a line that is only shown; before another game replaces one whose report still runs, Studio asks.
- **Date:** 2026-12-22.

## 2026-12-22 — The engine waits while the user steps through a game quickly

- **Question:** Stepping quickly with the engine on felt "laggy and slow and heavy", while it was
  smooth with the engine paused. What should the engine do during quick steps?
- **Choice (Felix, 2026-12-22, accepting the recommendations):** A single step starts the engine at
  once. During quick steps the old search stops and the new one starts about 200 ms after the last
  step. New lines, arrows and scores appear once the piece has landed. Positions passed on the way
  get no new score.
- **Ruled out:** Searching every position passed, as before.
- **Felix's reason (verbatim):** "when I step through a game quickly, I don't care about the engine
  evaluation anyway because I don't expect the engine to show anything sensible in the fraction of
  a second. So my only goal is to go through the game smoothly".
- **Date:** 2026-12-22.

## 2026-12-23 — The application menu groups View and Help

- **Question:** Felix, on a screenshot of the menu with 19 entries: "Are you sure that this is
  necessary or right to give such a long drop down menu? Or can some of those maybe be grouped
  together or displayed differently?"
- **Choice (Felix, 2026-12-23, accepting the recommendation):** The menu keeps New, Open, Save,
  Print, Accounts, Engines, Settings and Exit as direct entries. Full screen, Hide the header and the
  board layout entries move into a View submenu; Guide, Assistant, Send feedback and About into a
  Help submenu. Coach leaves the menu, because its pinned tab stands beside it. The menu is wider, so
  an entry and its shortcut fit on one line. The macOS menu bar stays as it is.
- **Felix's words (verbatim, 2026-12-23):** "Do everything as you recommend."
- **Ruled out:** Grouping the file entries (the main reason to open the menu); a submenu for
  Accounts, Engines and Settings (the menu is their normal way in); separate File, View and Help
  buttons in the row.
- **Supersedes in part:** the 2026-11-20 entry's flat list of menu entries. Send feedback keeps its
  button in the row, one click away.
- **Decided by the implementing session (not Felix's words):** the icons; in a narrow window a
  submenu opens below its entry instead of beside it.
- **Date:** 2026-12-23.

## 2026-12-23 — "Change engine program" also takes a file of the user's own

- **Question:** Should an own engine keep its settings when its program is replaced or a newer
  version is used, instead of being added again? (f-20261223-22)
- **Choice (Felix, 2026-12-23, accepting the recommendation):** Yes, in the dialog that exists.
  "Upgrade from catalog" on a local engine's settings page becomes "Change engine program" and
  offers the catalog builds and "Choose a file from this computer". The engine keeps everything the
  new program supports. Its name changes only if the user never edited it. The message about a
  replaced or moved program file links to the dialog (f-20261223-21). Studio always asks for the
  file and never accepts a changed program by itself.
- **Felix's words (verbatim, 2026-12-23):** "Do everything as you recommend." Before that Felix asked:
  "Investigate this again carefully and give me a recommendation."
- **Reason (from the recommendation accepted):** Adding the engine again means redoing options,
  tablebase folders, colour and picture and choosing it again in Play, reports and the Coach. The
  dialog exists, so the page gets no extra button.
- **Ruled out:** A new button of its own; only a clear message; recognizing the engine when it is
  added again.
- **Date:** 2026-12-23.

## 2026-12-24 — One week of a weekly date can be left out

- **Question:** Should one single week of a weekly date in the training calendar be left out of the
  series? (f-20261224-51)
- **Choice (Felix, 2026-12-24, accepting the recommendation):** Yes, by hand and through the Coach.
  Deleting a weekly date offers "only this week" or all weeks. The other weeks stay in the calendar
  and in its export.
- **Felix's words (verbatim, 2026-12-24):** "yes, allow leaving out a single week"
- **Reason (from the recommendation accepted):** Holidays and tournaments hit a weekly club evening a
  few times a year. Without this the calendar shows an evening that does not take place, or the
  player rebuilds the series.
- **Ruled out:** Keeping a weekly date whole, with the Coach only offering to end the series and
  start a new one; storing every week as its own date, because then changing the time or place means
  editing dozens of dates (d-20261205-08).
- **Date:** 2026-12-24.

## 2026-12-26 — One number for everything there is to train

- **Question:** A freshly imported repertoire of 1,044 positions showed "2" on its Train button, because
  only positions up for review counted. Should positions nobody has trained yet count too, and should
  a run still stop after "New moves per session"?
- **Choice (Felix, 2026-12-26, accepting the recommendation):** One number, "to train": every position
  never trained plus every one up for review, without paused chapters and files. It falls as positions
  are answered and rises when reviews come up. It is the same on the Train button, in folders, on New
  Tab (filter "To train"), under Train openings and on the Coach's Training page. A run goes on until
  its minutes are over: reviews first, then new positions, the most played first. The split into due,
  new and learned stays in the Practice panel.
- **Felix's words (verbatim, 2026-12-26):** "what I would expect as a new user who imports his files, I
  would expect that all of them are due at the beginning, because I want to train all of them. Only when
  I pause them, they are out of the training, but otherwise they are all my active repertoire. So I
  don't understand this distinction very well." and "Do everything as you recommend."
- **Replaces:** "Due counts only overdue positions" (2026-11-09) and the limit of "New moves per
  session" on timed runs (2026-11-24).
- **Decided by the implementing session with agy's answer to the open question (not Felix's words):** a
  position shown or missed is asked again three positions later, so new moves come in waves of four and
  a run that ends loses at most one wave; a segment holds at most eight new positions; "New moves per
  session" still limits practice in a chapter without a time limit, and 0 still means reviews only, for
  the number and the runs too; the "To train" list puts repertoires with waiting reviews first.
- **Ruled out:** "2 due · 1,042 new" on the button and a due and new split on the Coach's page, because
  that is the distinction Felix did not understand.
- **Date:** 2026-12-26.

## 2026-12-26 — Endgames: how often a pawn simply runs at Easy

- **Question:** Since 2026-12-08 every king and pawn position in which the pawn simply runs to promotion
  comes at Easy, and they were about 85 % of its exercises for the attacker. How often should they come?
- **Choice (Felix, 2026-12-26, accepting the recommendation):** In about a third of them. The rest are the
  easier positions in which the king has to help. They still come at no other level.
- **Felix's words (verbatim, 2026-12-26):** "Do everything as you recommend."
- **Ruled out:** Leaving them at about 85 %, because someone who picks Easy to learn the endgame would
  mostly push a pawn; taking them out of Easy, because Felix kept them there on 2026-12-08.
- **Finding:** f-20261225-34.
- **Date:** 2026-12-26.

## 2026-12-26 — "Analyze Position" waits for the puzzle's result

- **Question:** In an offline puzzle, "Analyze Position" opened a board with the whole solution while the
  puzzle was still unsolved, and the puzzle could then still count as solved. What should it do?
- **Choice (Felix, 2026-12-26, accepting the recommendation):** It is available only after the puzzle's
  first result (a wrong move, a hint, the shown solution or a solve), as in ChessRiddle training and My
  lessons. Until then it is grey, and its hover text says "Available once the puzzle has a result".
- **Felix's words (verbatim, 2026-12-26):** "Do everything as you recommend."
- **Ruled out:** Opening only the position without the solution, because the engine on that board finds the
  solution and the puzzle still counts as solved. Opening the full line and counting the puzzle as not
  solved, because the button's name does not warn that a click costs the solve.
- **Finding:** `f-20261225-25`.
- **Date:** 2026-12-26.

## 2026-12-26 — Progressive follows the result of an offline puzzle

- **Question:** With Progressive on, every new offline puzzle was harder, also after a missed or skipped
  one. What should a puzzle that was not solved do to the level?
- **Choice (Felix, 2026-12-26, accepting the recommendation):** A solved puzzle makes the next one 50 to
  100 points harder. A missed one (wrong move, hint or shown solution) makes it 50 to 100 points easier. A
  skipped one keeps about the same level. The setting says "Harder after a solved puzzle, easier after a
  missed one".
- **Felix's words (verbatim, 2026-12-26):** "Do everything as you recommend."
- **Ruled out:** Only a solved puzzle changes the level, because it can then never go down and ends where
  the player misses almost everything. Every new puzzle harder, as before. An own rating for offline
  puzzles, because they stay like Lichess's (Felix's words in `d-20261208-06`): nothing new is stored or
  shown.
- **Finding:** `f-20261225-24`.
- **Date:** 2026-12-26.

## 2026-12-26 — Pausing training from a single move on

- **Question:** Felix prepared a new line but keeps the older one because he may play it again. Can one move
  and everything after it be left out of training, without deleting it or marking it as a mistake?
- **Choice (Felix, 2026-12-26, on the recommendation):** Yes, as an entry in the move's right-click menu:
  "Pause training from here" below "Train from here", and "Resume training" on a paused line.
- **Felix's words (verbatim, 2026-12-26):** "Should there be the possibility to exclude a whole move and
  everything that follows from the training? For example, in this case, I would exclude knight c6 from
  training because I only want to play e6 from now on." On the recommendation: "So you want to include this
  as a right-click option on the move. Is this correct? If it doesn't belong into this task, then just file
  it at the end of your work so that the drain can pick it up later."
- **Replaces:** in "2026-12-20 — Pausing a repertoire or a chapter for automatic training", the sentence
  "Single moves cannot be paused" and the ruled-out "Pausing single moves". The rest of it stands.
- **In the recommendation Felix answered:** the line leaves training, the "to train" number, Train openings
  and opponent preparation, and stays in the repertoire, dimmed with a pause sign. Playing the paused move is
  not wrong: Studio says that the line is paused and asks for the other move. Schedules are kept. A position
  that an active line also reaches is still trained. The pause is a mark in the PGN.
- **Decided by the implementing session (not Felix's words):** the line still counts for the coverage and is
  no gap; an opponent's move can be paused too; practice in the repertoire's own tab leaves the line out as
  well, unlike a paused chapter; every move of a paused line offers "Resume training" for the whole line.
  Technical record: `d-20261227-02`.
- **Finding:** `f-20261226-09`.
- **Date:** 2026-12-27.

## 2026-12-27 — A card is due on its day, from 04:00

- **Question:** When does a repertoire card count as due: at the minute its interval ends, or on its day? With the exact time, a player who trained at 18:10 yesterday and sits down at 18:00 today was told that nothing is due.
- **Choice (Felix, 2026-12-27, accepting the recommendation):** On its day. Every card with an interval of a day or more is there from 04:00 local time of its day, whatever time the player trained last. The day changes at 04:00, so a late evening stays one day. Cards just answered wrong still come back after minutes. Lessons follow the same rule.
- **Felix's words (verbatim, 2026-12-27, on that recommendation):** "Do everything as you recommend."
- **Accepted cost:** the number on New Tab is higher in the morning, and some reviews come some hours early. An early answer counts as much as one at the exact time.
- **Ruled out:** Changing the stored due dates, because the cards keep the scheduler's real times, and going back needs no change to stored data. A day change at midnight, because a card answered at 23:50 would be due ten minutes later.
- **Finding:** f-20261225-07.
- **Date:** 2026-12-27.

## 2026-12-27 — Tactics explanations come to Studio

- **Question:** Since 2026-12-25 the website explains missed tactics too (ChessRiddle `p-20261225-02`).
  Does Studio show these texts?
- **Choice (Felix, 2026-12-27, accepting the recommendation):** Yes, in the existing explanation card.
- **Felix's words (verbatim, 2026-12-27):** "Do everything as you recommend. Full auto on a separate
  worktree."
- **Extends:** "2026-12-17 — Conversion and Resistance puzzles and the written explanations come to Studio",
  whose list of explained types ended with Resistance.
- **Decided by the implementing session (not Felix's words):** the server alone decides when a tactic is
  explained: the first own move was wrong, or the solution was opened without a move. Studio repeats no
  part of that rule. The Guide names it in every language.
- **Date:** 2026-12-27.

## 2026-12-27 — Opening mistakes can be limited to one opening or variation

- **Question:** A user (feedback report #27) asked whether the "Opening mistakes" training will let them choose the opening and variation as the app does. The filter was left out by the implementing session on 2026-12-17.
- **Choice (Felix, 2026-12-27, accepting the recommendation):** The same filter as in the app, in the mode's own panel: all openings, one opening or one of its variations, found by name or by playing its moves on a board. Choosing one loads another puzzle at once.
- **Felix's words (verbatim, 2026-12-27):** "I think he just wants an opening filter in studio." On the recommendation: "Do everything as you recommend. Full auto on a separate worktree." and "Try to reuse as much as possible to make it look consistent."
- **Decided by the implementing session (not Felix's words):** the openings keep the English names Studio shows everywhere else, while the app translates them. The choice holds for every tab while Studio runs and is not saved, as on the website. A training session ignores it. The app's filter by the colour that made the mistake is not part of this.
- **Date:** 2026-12-27.

## 2026-12-27 — The plan and the training that was done stand apart, and Studio logs both sides by itself

- **Question:** Training outside the plan was logged but missing from the calendar, and the Coach added a ticked task afterwards, so the week looked as if everything had gone by plan. How does the Training page show what was planned and what was done?
- **Choice (Felix, 2026-12-27, accepting the recommendation):** Each day lists the planned tasks and, apart from them, additional training: every session that belongs to no task. Training already done becomes a session, never a task added later, and the minutes of a task ticked by hand can be corrected. Studio logs without the Coach what it can see: its trainers, the player's rapid and classical online games (blitz and bullet by a switch), and the time spent on their own finished games. Each area of the plan names the activities that count for it, a linked task's area wins, and sessions under 2 minutes count together per day and trainer. This week shows an icon and a colour per area, seven day columns and one plain sentence. The Coach compares its tasks with the weekly targets. Videos, books and club games stay manual.
- **Felix's words (verbatim, 2026-12-27):** "So my idea is to somehow separate those two, what was planned and what I actually did." And: "the best way would be that I don't even have to check everything myself at all because everything gets checked automatically after I have done it." And: "maybe we can make this a bit more playful, maybe add some icons or make this visually more appealing." On building it: "Do everything as you recommend."
- **Ruled out:** Streaks and points, because they reward training on days when a rest is better. A fixed mapping of trainers to areas inside the app, because players rename and change their areas.
- **Supersedes:** "mapping trainers to training-plan areas" as ruled out on 2026-12-21; the mapping now belongs to the plan and can be edited there.
- **Date:** 2026-12-27.

## 2026-12-27 — The week's columns show the training areas, and the plan is a column of its own

- **Question:** The day columns were yellow for done and blue for additional, while the rows below give each area a colour. Should the columns show on which day the player mostly played, fixed or studied? And is the thin dashed plan outline visible enough?
- **Choice (Felix, 2026-12-27, accepting the recommendation):** Each column is stacked in the areas' colours, always in the plan's order. Additional training keeps its area's colour and is striped. The plan is a wide grey column behind the narrower coloured one, so it shows also when it was met exactly. The minutes below read "69 / 55 min". Red goes to the last area colour, so Fix is blue in the four-area plan.
- **Felix's words (verbatim, 2026-12-27):** "Should the bars in the timeline above also display the different colors to see at what day I did more play, at what time I did fix, at what day I did mostly study, because currently they are all yellow and blue." On the plan's line: "i'm not sure if that's enough display or if this should be bigger you decide". On building it: "Do everything as you recommend."
- **The month (Felix, 2026-12-27):** Each day's field fills from the bottom in the area colours by the minutes trained, on one scale for the whole month, and the plan is a grey level on the same scale. Below the calendar stand the month's minutes per area. Felix: "make sure that it doesn't only fill up percentually", "I'm more interested in to see at one glance at what times of the month I trained most the hard minutes not the percentage", "The percentage should also be visually visible somehow if I fulfilled the plan or not but the more important thing is to see how much I actually trained". "Include all of this into the change you are currently doing."
- **Ruled out:** Splitting the plan by area too, because the columns are too narrow to read it. Filling a month's day by its share of the plan. One colour per day for its strongest area, because 30 and 27 minutes in two areas would read as one. Weekly targets in the month's rows.
- **Date:** 2026-12-27.

## 2026-12-28 — After another database folder is chosen, Library sync asks what becomes of the website copies

- **Question:** What should happen to the website copies when the Databases folder changes and the synced databases do not come along?
- **Choice (Felix, 2026-12-28, accepting the recommendation):** Database sync pauses and Studio asks once: keep the copies or remove them. Then it goes on with the new folder. Both answers apply only to the databases that did not come along. Nothing is deleted unasked, and PGN files keep syncing meanwhile.
- **Felix's words (verbatim, 2026-12-28):** "I like all of your decisions for the five questions, all your recommendations."
- **Decided by the implementing session (not Felix's words):** a database counts as moved along when Studio knows it or its content is equal. A different database of the same name does not count, because it would replace the website copy. Going back to the old folder ends the pause without a question. A folder that cannot be read gets a note of its own and never raises the question.
- **Ruled out:** Leaving the copies online without a word, because they count against the 100 files. Deleting them after a warning in the folder dialog, because no dialog appears when the old folder is missing.
- **Date:** 2026-12-28.

## 2026-12-28 — Library sync asks when a file here and a website file only share the name

- **Question:** When a file here has the same name as a website file from another computer but different content, what should Studio do?
- **Choice (Felix, 2026-12-28, accepting the recommendation):** Treat it as the same file and ask with the existing choice: website version, mine, or both.
- **Felix's words (verbatim, 2026-12-28):** "I like all of your decisions for the five questions, all your recommendations."
- **Decided by the implementing session (not Felix's words):** Studio asks only for a ticked file whose name occurs once here and once among the website files without a local file. Until the question is answered, nothing done here deletes the website file. "Keep both" saves the website version as a copy that stays linked to the website file and uploads the local file as a new one. The dialog says that only the name is the same and names "Keep both" for different files.
- **Ruled out:** Uploading a second file with or without a note, because the two never sync with each other. One button for all questions at once: one question per file is accepted.
- **Date:** 2026-12-28.

## 2026-12-28 — Library sync leaves an opponent's downloaded games on this computer

- **Question:** Should the downloaded games of opponents go to the website with Library sync?
- **Choice (Felix, 2026-12-28, accepting the recommendation):** No. They stay on this computer, like the player's own downloaded Lichess and Chess.com games, and are not in the sync list. An opponent has to be downloaded again on a second computer.
- **Felix's words (verbatim, 2026-12-28):** "I like all of your decisions for the five questions, all your recommendations."
- **Decided by the implementing session (not Felix's words):** the download marks its database, so the rule also holds after the file is moved or renamed, and for the player's own history where it is a plain database (Windows, or not linked to a file). Copies already on the website are removed by the next scans. A merge, a copy of selected games and "Restore as copy" make a database of the user's own, which syncs like any other.
- **Ruled out:** Listing them unticked, and syncing them with a changed text: both need new sentences, and the dialog already promises that downloaded histories stay local.
- **Date:** 2026-12-28.

## 2026-12-28 — The account card says when new games could not be fetched

- **Question:** Should Studio say when it can no longer fetch your new games by itself?
- **Choice (Felix, 2026-12-28, accepting the recommendation):** One quiet line on the account card, "New games could not be fetched", with the reason. It goes after the next success. No notification.
- **Felix's words (verbatim, 2026-12-28):** "I like all of your decisions for the five questions, all your recommendations."
- **Decided by the implementing session (not Felix's words):** a lost connection shows from the third failed fetch in a row, every other failure at once. An account whose database must first be linked to a file gets a button that opens that question. A finished download, an answered link question and a new sign-in clear the line. It is kept in memory only, so a restart begins without it.
- **Ruled out:** A notification when a sign-in has ended, because it interrupts. Silence as before, because games were missing without an explanation.
- **Date:** 2026-12-28.

## 2026-12-28 — A file removed from ChessRiddle on one computer stays removed, and the other computers keep theirs

- **Question:** When you delete a synced file on one computer, or choose "Remove synced files from ChessRiddle", what should your other computers do?
- **Choice (Felix, 2026-12-28, accepting the recommendation):** The removal holds on the website, and the other computers keep their file. There it shows "Removed on another computer" with "Upload again" and "Move to trash".
- **Felix's words (verbatim, 2026-12-28):** "I like all of your decisions for the five questions, all your recommendations."
- **Decided by the agents (not Felix's words):** unticking counts as a removal too, because it removes the website copy (2026-11-24). Ticking a file again uploads it again. Databases offer only "Upload again", because Studio has no trash for them. "Move to trash" asks first, like everywhere in the Library. The website remembers at most 200 removed files per account for at most 400 days. A file deleted on the website itself is not remembered and comes back at the next sync, as before.
- **Ruled out:** Only saying that the file comes back, because the button then does not do what it says. Moving the file to the trash on every computer, because a wrongly detected removal would spread.
- **Finding:** f-20261228-23.
- **Date:** 2026-12-28.

## 2026-12-29 — Training only one own move per position

- **Question:** Where a repertoire holds a main move and an alternative of the player's own, practice accepts both and trains the lines after both. Should the Coach pause the alternatives one by one, or should Studio do it?
- **Choice (Felix, 2026-12-29, accepting the recommendation):** Studio does it. The list of positions with several own moves gets "Train only one move" per position and "Train only the main moves" for all of them after a preview, over all chapters in the repertoire's tree. The Coach gets the same as one tool. A position is settled, and leaves the list, once one move is in training or the player confirmed several; a new alternative brings it back.
- **Felix's words (verbatim, 2026-12-29):** "sometimes I have in my variations in my repertoire two moves for me. I have one as the main line and one where I always say alternative or something like this. And for the training, for the spaced repetition, I only want one option all the time, because otherwise it gets confusing for me if I see both options." On the proposal: "Do everything as you recommend."
- **In the recommendation Felix answered:** the first move in training is kept, not simply the first; deliberate choices such as 1.e4 and 1.d4 are caught by the preview; chapters that hold different moves are shown and chosen; a paused alternative also leaves opponent preparation, as every pause does.
- **Ruled out:** a second kind of pause for training alone; letting the Coach go through the chapters by reading them.
- **Decided by the implementing session (not Felix's words):** the player's first move of the game starts unticked, because it often stands for a whole repertoire; the switch "Show confirmed" became "Show settled"; "Confirm" keeps all moves in training, as before; nothing is paused by itself when a new alternative is added. Technical record: `d-20261229-08`.
- **Addition (Felix, 2026-12-29, accepting the recommendation after the Coach's live test):** a position where the main move would pause the main line of a chapter (his Caro-Kann file has a chapter of its own for 2.Nf3 beside 2.Nc3) starts unticked in the preview, which names the chapter; the Coach leaves it and names it unless told which move to keep. The Coach's list links each position. Felix: "Do everything as you recommend." Ruled out for now: showing how many practice positions a step removes, and more figures in the Coach's answer than one line of totals. Technical record: `d-20261229-12`.
- **Date:** 2026-12-29.

## 2026-12-29 — The import of annotated games leaves out games it already read without storing a note

- **Question:** What should the next import of annotated games do with games it already read without storing a note?
- **Choice (Felix, 2026-12-29, accepting the recommendation):** Leave them out, say how many, and offer to include them. This holds for games in which nothing was found and for games whose note the player switched off.
- **Felix's words (verbatim, 2026-12-29):** "About the two open decisions. Do everything as you recommend and only save those decisions."
- **Ruled out:** Offering the declined games again each time, because it asks again about something the player refused. Only saying that they were read before, because the player would still pay for them or cancel.
- **Decided by the implementing session (not Felix's words):** a game with changed comments is offered again. Failed and unread games and those of a discarded review are offered again too. Closing a review in which every note is switched off counts as finishing it and asks nothing. The list stays on this computer and keeps the newest 5,000 games. This replaces the reason in D3 of `d-20261201-04` that only games with a note no longer qualify.
- **Finding:** f-20261229-26.
- **Date:** 2026-12-29.

## 2026-12-29 — Insights and the Coach compare the player's games with today's repertoire

- **Question:** Which repertoire should Insights and the Coach compare the player's games with?
- **Choice (Felix, 2026-12-29, accepting the recommendation):** Today's repertoire. After a repertoire change the reviewed games are compared again, without the engine. A departure disappears once the move is in the repertoire.
- **Felix's words (verbatim, 2026-12-29):** "About the two open decisions. Do everything as you recommend and only save those decisions."
- **Ruled out:** The repertoire as it was at the review. It needs no work, but the card would have to say so, and a player who imports a repertoire later would keep empty results for the games already reviewed.
- **In the recommendation Felix answered:** the history "how often did I leave my repertoire back then" is lost when the repertoire grows.
- **Decided by the implementing session (not Felix's words):** only automatic review compares again, and only games inside the review window, after the games that still need a review. A repertoire that could not be read in full changes no result.
- **Finding:** f-20261229-45.
- **Date:** 2026-12-29.

## 2026-12-30 — The panel a repertoire opens on is a setting, and Coach and Report are choices

- **Question:** A repertoire always opened on its Repertoire panel, whatever the setting "Default panel" said, and that setting did not offer the Coach. Should a repertoire follow the setting, and which panels should it offer?
- **Choice (Felix, 2026-12-30, accepting the recommendation):** Two settings. "Default panel" (every other board, default Info) offers Info, Analysis, Report, Database, Annotate and Coach. "Default panel for repertoires" offers the same and Repertoire, which stays its default. The Coach can change both. A change applies to boards opened afterwards.
- **Felix's words (verbatim, 2026-12-30):** "Currently when I open a new file, it always starts at repertoire. Why at repertoire? And why not info? Because info is the default. And why is there not coach in the list? Shouldn't there be coach? As well as a selectable default in the settings?" On the proposal: "Do everything as you recommend."
- **Ruled out:** One setting for every board: with Info as its default, players would lose the opening tree with the database statistics as the first view of a repertoire (friend's row 34, 2026-12-06).
- **Decided by the implementing session (not Felix's words):** a game opened with hidden moves does not start on Report either, but on Info, as it already did for Database, because a stored review shows the game's mistakes. Practice is not offered, as before. A board with a chess book still opens on its Book panel.
- **Date:** 2026-12-30.

## 2026-12-30 — Only a click on an empty square erases drawn arrows

- **Question:** Playing a move erased the arrows and square marks of the position it left, because the press on the piece counted as a click. When should a click erase them?
- **Choice (Felix, 2026-12-30):** Only a click on an empty square erases them. The setting "Erase Drawables On Click" stays and stays on by default.
- **Felix's words (verbatim, 2026-12-30):** "this erase drawables on click, this should definitely stay because this is the default that all players are used to. But this is just a bug that when I make a move that this counts as a click." Then: "Why can't we just make it so that the arrows only disappear when I click on an empty square? I think this would make it much easier." On the refined rule: "Do everything as you recommend."
- **In the recommendation Felix answered:** a click on any piece, the player's or the opponent's, no longer erases; with a piece selected, a click on an empty square it cannot reach only deselects it, and the next click erases.
- **Ruled out:** turning the setting off by default; erasing on every click that turns out not to be a move, which needs the click's outcome first.
- **Date:** 2026-12-30.

## 2026-12-30 — Stepping forward stays on the line a focused notation shows

- **Question:** With "Showing only lines after …" the notation shows one plain line up to that move, but the right arrow still opened the list of continuations with the moves the notation hides. Should it only follow the visible move?
- **Choice (Felix, 2026-12-30, accepting the recommendation):** Yes. Up to that move the right arrow plays the one visible move without a list. Below it the list opens as usual, because those branches are visible. "Go to end" goes to the end of the first line of the part shown. With "Show whole repertoire" nothing changes. The view stays editable; a view without edits is Read.
- **Felix's words (verbatim, 2026-12-30):** "When I click through such a line with right arrow, then the selectors open anyway, even though I only see this one line as the main line. Is this on purpose or should in this view always just the move selected that is visible, read only?" On the proposal: "Do everything as you recommend."
- **Decided by the implementing session (not Felix's words):** the same holds for the mouse wheel, Tab in the clock field and the comment editor, and, above that move, for the keys to the end of the line and to the next branching. The board shows no variation arrows for hidden moves there. Keys that switch to another line on purpose (next and previous variation, next open variation, down at the end of a line) still leave the part and widen it.
- **Read with an opponent preparation (2026-12-30):** a preparation that covers the chapter makes the notation show the part in Read too, so forward steps keep to it there as well. On the agent's proposal to fix this Felix said "Do everything as you recommend." Otherwise Read follows its own line as before, and after a move tried beside the repertoire the right arrow still steps through the tried moves; "Go to end" leaves them, as in all of Read, for the end of the part shown.
- **Date:** 2026-12-30.

## 2026-12-30 — One Coach answers every AI question; the Assistant is gone

- **Question:** Is the distinction between "Ask the Coach" and the Assistant still relevant, or should every AI question go to the Coach?
- **Choice (Felix, 2026-12-30, accepting the recommendation):** One Coach. It reads the help topics before it explains Studio, links the setting or page, and prepares a feedback draft that the player sends. One "Ask the Coach" button, no switch. The Help menu keeps the Guide, and its Assistant entry becomes "Ask the Coach". The Coach's notice and the website's privacy text change with it.
- **Felix's reason (verbatim, 2026-12-30):** "I think that everyone who connects an AI is willing to share his games as well. I can't imagine anyone just connecting an AI to use the assistant but not use the coach." And: "I think almost every question can be or will be 95% to the coach about the chess and only very little questions to the assistant. So that could justify having only one assistant and having a bit more context in an assistant question that is absolutely necessary." On the order: "Do everything as you recommend."
- **Ruled out:** Keeping both chats. The player had to know which one to ask, and every change to the chat was built and tested twice.
- **In the recommendation Felix answered:** a question about Studio now goes out with the Coach's usual briefing about the player and costs more tokens; whoever does not accept the Coach's notice has the Guide only.
- **Decided by the implementing session (not Felix's words):** the Assistant's own notice is not carried over, so its acceptance does not count for the Coach. At a board without a chess engine the Coach stays usable and says that it does not see the game, because the Assistant answered questions there too.
- **Replaces:** the "Coach | Assistant" switch of "2026-11-29 — Coach platform step 3 — the personal coach", and the Assistant of 2026-11-24.
- **Date:** 2026-12-30.

## 2026-12-30 — The Coach prepares feedback to Felix, one click sends it

- **Question:** Most players will not open the feedback form and write a text. Should the Coach draft the feedback itself when it notices something, and offer to send it with one click, as the Korrigio agent does?
- **Choice (Felix, 2026-12-30, accepting the recommendation):** Yes, as a card below the answer: the problem in one or two sentences, then "Send to Felix", "Change" and "No". The whole message can be read before it is sent. No screenshot by itself; "Change" opens the form, where one can be added. The Coach suggests it when a tool keeps failing, a feature is missing or the player is annoyed with Studio, not for disagreements about chess, its own corrected slips or an AI provider that is down. One open card at a time for its own ideas, never the same problem twice, none of its own after a "No" in that conversation; what the player asks for is always prepared. No names, games or repertoire content unless the player adds them. The message says that the Coach wrote it.
- **Felix's reason (verbatim, 2026-12-30):** "I imagine that most players won't take the effort to click on feedback and then write a text and then even include a screenshot or something like this. This is too much effort. Instead, I think about when they work with the coach and the coach notices something, that the coach can draft a feedback himself and can suggest to send this to Felix with one single click." On the order: "Do everything as you recommend."
- **In the recommendation Felix answered:** he gets more messages, some of them a misunderstanding of the Coach, and a message sent with one click has no address for a reply.
- **Decided by the implementing session (not Felix's words):** Studio adds the AI model's name without folders and the names of the answer's last tools to the message. After sending or a "No" one line stays in place of the card. The draft no longer hangs on the link to the form, so that link opens it empty; a draft in a conversation of 2026-12-30 is no longer offered. The Coach's notice stays at v30, because "your conversation with the Coach so far" covers what the next question carries. The website's privacy text changes with it.
- **Replaces:** the prefilled form behind the "Send feedback" link of "2026-12-30 — One Coach answers every AI question; the Assistant is gone".
- **Date:** 2026-12-30.

## 2026-12-31 — An accepted update never restarts Studio by itself

- **Question:** What should Studio do when an accepted update has been downloaded?
- **Choice (Felix, 2026-12-31, accepting the recommendation):** Show that the update is ready, with a "Restart now" button, and never restart by itself. Without a click the new version is active after the next start; on Windows the update is offered again then.
- **Felix's words (verbatim, 2026-12-31):** "Record all the decisions as you recommend so that the drain can pick them up later."
- **In the recommendation Felix answered:** today's restart also comes during an engine game or a Coach import. The cost of the button is one more click for each update.
- **Ruled out:** A countdown before the restart: a player who is away or thinking about a move still loses the game.
- **Finding:** f-20261230-106.
- **Date:** 2026-12-31.

## 2026-12-31 — A deleted repertoire restored from version history gets its practice progress back

- **Question:** When a player restores a permanently deleted repertoire from version history, should its practice progress come back too?
- **Choice (Felix, 2026-12-31, accepting the recommendation):** Yes, the newest progress Studio still stores. A copy of a file that still exists stays without progress.
- **Felix's words (verbatim, 2026-12-31):** "Record all the decisions as you recommend so that the drain can pick them up later."
- **In the recommendation Felix answered:** a copy leaves the progress out because the original keeps it, and here there is no original.
- **Ruled out:** Progress in every copy: beside an existing repertoire each position would be asked twice.
- **Adds to:** the version history entry of 2026-12-01 ("a repertoire copy keeps its type and colour but no practice progress"), which now holds only while the original exists.
- **Finding:** f-20261230-80.
- **Date:** 2026-12-31.

## 2026-12-31 — A player's Overview keeps rating scales apart

- **Question:** When a player's Overview covers several rating scales, for example Lichess blitz and Chess.com rapid, how should it show Peak and Latest?
- **Choice (Felix, 2026-12-31, accepting the recommendation):** One short line per website and time control, each with its own peak and latest rating. Average opponent and performance appear only when the filters leave one scale.
- **Felix's words (verbatim, 2026-12-31):** "Record all the decisions as you recommend so that the drain can pick them up later."
- **In the recommendation Felix answered:** with one website and one time control the Overview looks as it does today.
- **Ruled out:** Converting the ratings into one common scale: any formula would be an estimate.
- **Finding:** f-20261230-67.
- **Date:** 2026-12-31.

## 2026-12-31 — The Coach carries out large tasks by itself and can use the engine everywhere

- **Question:** A player who has the Coach translate a repertoire must type "continue" 20 to 30 times. Should the Coach get jobs that run by themselves, for any large task and not only translations, and the engine without an open board?
- **Choice (Felix, 2026-12-31, accepting the recommendation):** Yes to both. A job is any task over many chapters or games. The request in the chat is the approval: no trial chapter and no confirmation unless the player asks for one. The job may change only its own chapters and games and only in the ways the task needs. It can be paused, resumed, stopped and undone as a whole, goes on after a restart, waits for unsaved changes and for the player's own use of the engine, and lists what it left out. The closed list stays: no deleting of files or databases, no changing of played moves, nothing sent out on its own, no spending, no access to its own connections, keys and switches.
- **Felix's words (verbatim, 2026-12-31):** "This is a more general question about something similar. Maybe other users don't want translations, they want to add comments, they want to insert new moves, they just want to do something different. So, is this a general solution for the root cause…" and "I think the coach has to be as autonomous as possible, and so I think this is sensible to give him those additional tools, right?" On the order: "Do everything as you recommend."
- **Decided by the implementing session (not Felix's words):** One job at a time. The job runs while Studio is open. When the limit of the AI plan is reached, it pauses until the player resumes it. The Coach's notice asks every connection once more, because the engine's verdicts and a job's chapters are now named in it.
- **Replaces:** the deferral of "long jobs" and of the engine without a board of 2026-12-12. Opponent preparation stays parked (2026-12-20).
- **Date:** 2026-12-31.

## 2026-12-31 — A puzzle line that ends with an opponent move submits without a question

- **Question:** Studio asked "At least one variation ends with an opponent move. Submit anyway?" before it sent such a line. The website and the mobile app no longer ask. Should Studio stop asking too?
- **Choice (Felix, 2026-12-31, accepting the recommendation):** Yes. Studio submits at once, as the website and the mobile app do. A correct line that is too short stays open: Studio says that the line is too short, and the player adds moves and submits again.
- **Felix's words (verbatim, 2026-12-31):** "Do everything as you recommend."
- **Precedent:** Felix's decision of 2026-11-11 for the website and the mobile app (ChessRiddle issue #332).
- **Date:** 2026-12-31.

## 2026-12-31 — An engine timeout in Training can be retried, as on the website

- **Question:** After an engine timeout Studio offered only the next puzzle. The website lets the player send the line again, waits by itself while the server still analyses it, and says when a puzzle was removed. Should Studio do the same?
- **Choice (Felix, 2026-12-31, accepting the recommendation):** Yes, in all three cases. Still analysing: the line stays, Studio says so and sends it again by itself, and Next stays available. A plain timeout: Retry beside Next. A puzzle that cannot be checked: Studio says that it was removed and that the attempt does not count, and offers only Next.
- **Felix's words (verbatim, 2026-12-31):** "Do everything as you recommend."
- **In the recommendation Felix answered:** the clock of a training session goes on while the player waits, unless they pause. Studio does not go on by itself after a removed puzzle, so that there is time to read the message; the website does.
- **Ruled out:** A Retry button alone: while the server analyses the player would have to press it again and again, and for a removed puzzle it does nothing.
- **Date:** 2026-12-31.

## 2027-01-02 — A task to play games is done after that many games

- **Question:** Studio ticks a task once the logged minutes reach the planned ones. A 15+10 game that ended after four minutes left "Play one rapid game" open, although it was played. What completes such a task, and what completes a review of a game?
- **Choice (Felix, 2027-01-02, accepting the recommendation):** A task for online games can name a number of games; that many logged games tick it, however short, and the log still shows the real minutes. Without a number, and for every other activity, the minutes decide, also for a review, because Studio cannot tell when one is finished. The Coach plans fewer minutes for the review of a short game.
- **Felix's words (verbatim, 2027-01-02):** "Do everything as you recommend."
- **In the recommendation Felix answered:** a game logged several times because the player commented on it becomes one entry again.
- **Date:** 2027-01-02.
