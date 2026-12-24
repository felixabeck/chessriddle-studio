---
name: verify-ui
description: Verify ChessRiddle Studio UI changes. Pixels are Playwright e2e; the real product is driven off-screen by `pnpm verify:app`; only native GTK chrome is left to Felix. Chrome MCP is never a valid verifier for this desktop app.
---

# Verify UI (ChessRiddle Studio)

This file is the source of truth.

TypeScript + vitest catch code correctness, not layout. Chrome MCP cannot
attach to the Tauri webview and never will: the window is WebKitGTK, which
speaks no Chrome DevTools Protocol. That is an engine difference, not a
configuration gap.

**It does not follow that only Felix can check the real product.** Until
2026-08-30 this file said "there is no documented remote-devtools path", and
that was wrong — Tauri documents WebDriver testing, and on Linux it drives the
real window through `WebKitWebDriver`. Nobody had tried it. `pnpm verify:app`
now does (proof 2 below).

## What counts as proof

1. **Automated visual matrix:** `pnpm test:e2e:container`. Playwright
   builds the renderer, serves preview on `http://127.0.0.1:4173`, and
   mocks native commands. That is the committed screenshot suite. Do not
   invent a second login or Tauri-mock driver.

   **Run it in the container, not natively.** `pnpm test:e2e` runs the same
   specs on the host, and the committed screenshots match what
   `mcr.microsoft.com/playwright:v<version>-noble` renders - measured
   2026-08-29, 8/8 green in the image with no snapshot rewritten. Natively on
   `tuxedo-atlas` the same specs fail on text rasterization alone - 47-680
   pixels differing along glyph edges, every box and control aligned to the
   pixel. That is not a layout regression and re-recording is not the fix;
   see `tasks/decisions.md`, `d-20260829-01`. `scripts/run-e2e-container.mjs`
   derives the image tag from the installed `@playwright/test` version, runs
   as the invoking user so nothing lands root-owned, and needs docker.
   Locally it first waits for a free machine-wide heavy-gate slot through
   `agent-gate` (`d-20261125-13`), so a wait behind other sessions' gates is
   expected, not a hang; exit 125 means the slot was refused and nothing ran.

   Snapshots are re-recorded with `pnpm test:e2e:update`, which runs inside
   the same image — there is deliberately no script that re-records them on
   the host, and a direct `playwright ... --update-snapshots` is denied in the
   project settings, because host-rendered images would overwrite the
   canonical ones. The container form is open to every agent
   (`d-20260919-13`), under one rule that binds all of them:

   * Run `pnpm test:e2e:container` **first** and read every `*-diff.png` it
     writes. Re-record only when each moved snapshot differs solely where the
     change was meant to show. A difference anywhere else is a regression to
     fix, never evidence to refresh.
   * Predict which snapshots will move before re-recording, and stop if the
     run rewrites any other.
   * Name every moved snapshot in the commit message and in the report.
2. **The real application, driven:** `pnpm verify:app`. It starts an
   off-screen compositor (`kwin_wayland --virtual`), then `tauri-driver` ->
   `WebKitWebDriver` -> the release binary, and drives the actual product: real
   Rust backend, real IPC, real WebKitGTK. It runs the app under a throwaway
   `HOME`, because `tauri-plugin-window-state` persists geometry on exit and a
   headless run must not resize the window Felix uses. `scripts/app-driver.mjs`
   is the harness; the WebDriver wire protocol is JSON over HTTP, so it needs no
   npm dependency. `--screenshot <path>` writes a PNG of the page.

   **What it reaches:** anything in the page, plus process-level facts — that
   the app starts, answers script, exits through its own close control, and
   leaves no child behind. In the default run it also asserts full workspace
   restore across titlebar close (with no quit dialog), SIGTERM, and SIGKILL
   (>= 2 s after the last edit) — same tabs, tab order, active tab, move list,
   and current move — plus "Close without saving" leaf removal and a running puzzle's time stored
   by the close. `pnpm verify:app --scoresheet-paste`
   starts a private D-Bus session bus (`dbus-daemon`) with its own headless `gnome-keyring-daemon`
   Secret Service inside the throwaway profile (never touching the user's real session bus or
   keyring), places a 64×64 PNG on the private compositor's clipboard (`wl-copy`), proves the native
   clipboard route (`scoresheet_paste_photo` returning a `data:image/jpeg;base64,...` image rendered
   in WebKitGTK under the real CSP), creates a real Coach API connection via
   `coach_save_api_connection`, verifies the private Secret Service item, restarts the app so
   startup credential reconciliation keeps the connection (`coach_connection_handles` is non-empty), and
   proves the "Photo" pane route (`SP-P1`–`SP-P3`, clicking "Paste from clipboard" and
   rendering the thumbnail). It exits `0` only when all checks pass and `1` on any failure or
   missing prerequisite. `pnpm verify:app --board-paste` puts text on the private compositor's
   clipboard (`wl-copy`) and drives the board paste: Ctrl+V on a focused analysis board opens a
   two-game PGN's first game in the same tab with the several-games notice (`BP1`), text that is
   no chess shows its message and leaves the board (`BP2`), and the ⋯ menu pastes a FEN (`BP3`).
   It needs no keyring.
   `pnpm verify:app --endgame-training` opens New Tab → Endgames, starts a pawn endgame as attacker
   against the built-in tables, finds a move the real judge calls thrown (`endgame_judge_move`), plays
   it on the board and sees the stop and its reason (`EG2`), takes it back, then plays on with
   "Show a correct move" arrows until the exercise is solved and the session counts it as not
   solved (`EG3`). It needs no network.
   `pnpm verify:app --play-tab-switch` starts a two-human game on New Tab → Play, plays 1. e4,
   switches to a new tab and back, and asserts that the game is still running and takes 1... e5
   and 2. Nf3 (`PT1`–`PT3`): a tab switch must not end a running game. It needs no engine or network.
   `pnpm verify:app --endgame-table-set` picks Rook and pawn against rook in a fresh profile, sees the
   download card instead of New position (`ET1`), installs the rook table set from the hosted data
   release through the signed catalog and checks `endgame-tables/krpkr.tables` in the app data
   directory, then sees a rook exercise start without a restart (`ET2`) and one move judged by the
   downloaded tables (`ET3`). It needs the network (34 MB).
   `pnpm verify:app --coach-voice` saves a conversation with a German answer (prose, a line of two
   moves), opens it in the Coach's dock, presses the speaker and sees exactly the speech program
   and the German voice offered (`CV2`), installs both from the hosted data release through the
   signed speech catalog, checks the executable helper and the `.sha256` of each tree, sees the
   answer read with the line's move marked (`CV3`) and the reading end by itself (`CV4`). It then
   asks by voice: the microphone offers the recognizer first (`CV5`), a question played into a
   PipeWire null sink of the run is written into the field and not sent (`CV6`), and a page reload
   closes the microphone (`CV7`). The app never hears the room. Last it closes the app with no
   process left, the helper included. It needs the network (about 360 MB), PipeWire's `pactl` and
   `pw-play`,
   and `gnome-keyring-daemon` for the private Secret Service that holds its placeholder Coach
   connection, and plays the reading at the move sounds' volume, set to 2 %.
   `pnpm verify:app --endgame-tab-switch` installs the catalog Stockfish, opens Endgames (on the rook
   family when this machine has `krpkr.tables` installed, copied read-only into the throwaway
   profile), then four times plays a move, leaves the tab while it is judged (a blank New Tab, a
   new game against Stockfish, the still running game with dragged moves at Slow and Instant replies),
   returns and plays the next move (`ES2A`–`ES2D`). It then checks the notation's top bar and table
   view (`ES3`), and that a dragged move stays on its square frame by frame while the move and
   Studio's reply each play one sound (`ES4`). It needs the network for Stockfish.

   **What it cannot reach, permanently:** native GTK chrome. The menu bar, the
   window decorations and every file dialog are drawn by GTK, not by the page,
   and WebDriver only sees the page. `issue_engine_binary`
   (`src-tauri/src/main.rs`) always opens a native picker and takes no path
   argument, so that picker route cannot be driven. A catalog install through the
   fallback button can be driven with `pnpm verify:app --fallback-engine-install`,
   which performs a real download and registers the engine. `pnpm verify:app --game-report`
   does that install, plays a short game on an Analysis Board, runs a real game report
   with it and practices its blunder, where the engine judges a good and a bad try (`GR6p`); Import Game cannot be driven on a fresh profile because it needs a library folder
   from the native picker. `pnpm verify:app --library-drag`
   proves a real WebKitGTK pointer drag of a game onto a database and of a file onto a folder,
   then makes a database folder, drags the database into it, opens it, and moves it back
   through the Move dialog. `pnpm verify:app --database-selection` selects games on a real
   database page with a click, Shift-click and Ctrl-click, copies them into a second database
   through the selection bar, and renumbers the database in the White sort; Export as PGN needs
   the native save dialog and is left to e2e.
   `pnpm verify:app --repertoire-scale` opens a generated White single-tree repertoire
   (`[RepertoireLayout "tree"]`) of about 6,500 moves with nine named positions and a reference
   database: the Library card must list the named positions, the board must open the tree in Read
   (a board move the tree does not hold is played beside it, with the trial notice and no write),
   show them folded once switched to Edit, and
   on its Repertoire panel, which must list them; returning to the panel from another panel,
   another board tab and the Library must show the coverage without a loading line (`RS2c`); it
   then steps through the tree reading the panel's move table, deletes the main line's last move
   five times with the Repertoire panel open and five times with the Info tab open, saves
   through Done (back to Read) and reloads, and prints the card, open, coverage-request, return, per-edit, save and reload
   timings (`RS1`–`RS5`); after the reload it imports a line with a new position through "Import
   PGN" and asserts that the coverage figures stay on screen with the updating marker ("Updating
   coverage for your new moves..."), that the loading line never shows and that the marker clears
   (`RS6`). Each edit must stay within
   the edit bounds of `scripts/verify-app.mjs` (longest frame gap and notation frame, move-count
   frame; f-20261201-06), and `RS3c` asserts that the tree storage flush compressed in its worker.
   Open, save and reload have no time limit. Run it against a release build of the change.
   `pnpm verify:app --repertoire-combine` combines a fixture folder of three repertoire files
   (overlapping chapters, a conflicting own reply, a chapter of the other color, one from another
   start position, CRLF and a byte-order mark, one reviewed practice card) through the Library's
   "Combine into one repertoire…" dialog and checks the new file (one game, the RepertoireLayout
   tag, names, both differing own replies with no review or keep mark), the byte-identical
   originals, the carried deck, the plain closing report, the new file's Library card, a Repertoire
   panel without reply counts, Add lines adding an own reply unmarked, and the Library preview's
   Export to PGN button with a byte-identical copy of the CRLF/BOM file through `export_pgn_file`
   into a Library file, since the button's native Save dialog cannot be driven (`RC1`–`RC9`).
   Last it selects a fixture folder of two repertoire files and checks the folder pane's summary,
   each file's due practice (a seeded card due in the past), its Combine with the explanatory line,
   and that Train starts a timed run in the due file (`RC11`).
   `pnpm verify:app --training-pause` seeds a folder of two Black repertoires with one due card
   each and checks that the folder pane counts both (`TP1`), that Pause training in Sicilian's ⋯
   menu writes `[Training "paused"]` into each of its chapters and labels its row and chapters
   (`TP2`), that the pane then counts only Caro and marks Sicilian paused (`TP3`), that Pause
   training in a chapter's right-click menu writes the tag into that chapter only while the shared
   first move stays due (`TP4`), that Train openings counts and starts only the unpaused card
   (`TP5`), that Train still opens the paused repertoire with the Practice panel's note and its
   card due (`TP6`), that tags and labels survive a restart (`TP7`), and that Resume training
   removes the tags (`TP8`). Opponent preparation and the Coach are left to unit tests.
   `pnpm verify:app --book-reader` opens a generated PDF from the New Tab page's recent books and
   checks whole pages turned by the wheel, Ctrl+wheel zoom (an event made in the page: the driver's
   scrolls carry no pressed key), the contents, a search, the same page
   after a restart, and the position dialog's hint on hover over its disabled action (`BB1`–`BB7`).

   Prerequisites, both one-off and named in the failure message if missing:
   `sudo apt install webkit2gtk-driver` (must match the installed
   `libwebkit2gtk-4.1-0`), `cargo install tauri-driver --locked`,
   GStreamer's `fakeaudiosink` (`sudo apt install gstreamer1.0-plugins-bad
   gstreamer1.0-tools`), which keeps the off-screen window's move sounds off
   the desktop's audio output, and for `--scoresheet-paste` only: `dbus-daemon`
   (`sudo apt install dbus-daemon`), `gnome-keyring` (`sudo apt install gnome-keyring`),
   and `busctl` (from `systemd`). It needs
   `agent-gate pnpm build` first, because it drives the release binary (the
   release `rustc` outgrows an agent session's 8 GiB scope, f-20261116-03). Not a push gate:
   CI has no compositor and it wants a release build.
3. **Live product window:** `pnpm dev` opens the Tauri webview. This is still
   Felix's check, and still the only route for native menus, native dialogs and
   window chrome. Do not report the Tauri window as browser-verified.
4. **Invalid evidence:** `pnpm start-vite` on `http://localhost:1420`
   plus any Chrome MCP. Vite-only has no Tauri backend. `src/components/tabs/NavigationRow.tsx` calls
   `getCurrentWebviewWindow()` at module scope and crashes with
   `Cannot read properties of undefined (reading 'metadata')`. A blank
   page is not a layout check.

There is no authenticated local page. Do not invent a login driver. This
repo has no `scripts/dev-up.sh`.

## After a visible UI change

5. Run `pnpm test:e2e:container` (add `--project=<name>` for a single
   affected project; no `--` separator — the wrapper tolerates one, but this
   is the canonical form). Keep the snapshots. Missing snapshots are not
   evidence that layout is correct.
6. For responsive work, the committed matrix already includes 320px and
   200% font-scale. As of 2026-10-11, the clipped-heading finding
   `f-20260829-02` in `tasks/findings.md` is handled.
7. If the behaviour only exists in the real product — lifecycle, IPC, process
   teardown, anything the mocked container suite cannot answer — run
   `pnpm verify:app` and report what it asserted.
8. Only if the change can be judged nowhere but in native GTK chrome (menus,
   dialogs, decorations), start `pnpm dev` and name the window check as
   Felix's, not the agent's. That set is now much smaller than it was.

## Report

Name the commands and results, which snapshots moved, and whether a native GTK
check is still needed. Do not claim Chrome MCP verified the app, and do not
claim `pnpm verify:app` verified a menu, a dialog or a window decoration.

## Project UI prerequisites


`.claude/skills/verify-ui/SKILL.md` is the canonical contract. **Read it before verifying any
visible change.** Chrome MCP cannot attach to the Tauri webview — the window is WebKitGTK and speaks no CDP — and `pnpm start-vite` plus a browser is not evidence,
because `src/components/tabs/NavigationRow.tsx` calls `getCurrentWebviewWindow()` at module scope and the page crashes without
a Tauri backend.

There are two automated proofs, answering different questions. `pnpm test:e2e:container` pins
renderer **pixels** in Chromium against a mocked IPC surface. `pnpm verify:app` pins **behaviour**
in the actual product: it drives the real window off-screen through `kwin_wayland --virtual` →
`tauri-driver` → `WebKitWebDriver` → the release binary, with the real Rust backend and real IPC
(`scripts/app-driver.mjs`). Use it for lifecycle, IPC and process-teardown claims. It needs
`webkit2gtk-driver` and `gstreamer1.0-plugins-bad` (apt) and `tauri-driver` (cargo), plus a
`agent-gate pnpm build`, and is not a push gate.

What remains Felix's is now only **native GTK chrome** — menus, file dialogs, window decorations.
WebDriver sees the page, not the GTK widgets around it, and `issue_engine_binary` always opens a
native picker, so that picker route cannot be driven. A catalog install through the fallback
button can be driven with `pnpm verify:app --fallback-engine-install`, which performs a real
download and registers the engine. `--game-report` adds a real game report on top of that install.


## Other-agent UI verification


`.claude/skills/verify-ui/SKILL.md` is the canonical contract. **Read it before verifying any UI
change.** Chrome MCP cannot attach to the Tauri webview, and `pnpm start-vite` plus a browser is not evidence — `src/components/tabs/NavigationRow.tsx` calls
`getCurrentWebviewWindow()` at module scope and the page crashes without a Tauri backend. Automated
proof for pixels is `pnpm test:e2e:container`, which runs the suite inside the pinned Playwright
image so the committed screenshots do not depend on which machine recorded them. Never re-record
snapshots natively.

For behaviour in the real product, `pnpm verify:app` drives the actual Tauri window off-screen
through `tauri-driver` and `WebKitWebDriver` — real backend, real IPC, real WebKitGTK. Native GTK
chrome (menus, dialogs, decorations) is outside both and stays Felix's.

Historical verifier evidence lives in `docs/context/RULE-HISTORY.md`.
