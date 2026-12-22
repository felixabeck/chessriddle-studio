# Full code review, area by area: handoff

Started 2026-12-22. The pilot (files and workspace) is finished. Continue with the next open area.

## Mandate

Felix, 2026-12-22: "I want to make a review of my code and I want you to file anything that's worth filing. So, I want you to look at bugs of code quality improvements, refactor opportunities, everything that comes to mind that could somehow improve the code, the readability for you, of course you are the only one reading the code and everything that makes it better and safer." File only, fix nothing during the review.

Felix, 2026-12-22, after the pilot: "I think it's also sensible to continue, since you discovered a lot of valuable things."

## Areas

| Area | State |
| --- | --- |
| Files and workspace | Done at 1e658387: f-20261222-01 to f-20261222-33 |
| Database and PGN | Next: `src-tauri/src/db/`, `native_databases/`, `pgn.rs`, `lexer.rs`, `opening.rs`, `chesscom.rs`; `src/components/databases/`, `src/components/panels/database/`, `src/utils/db.ts`, PGN import |
| Engines and analysis | Open |
| Game tree and notation | Open |
| Coach backend | Open |
| Coach UI | Open |
| Training and practice | Open |
| Library sync and accounts | Open; includes the LibrarySync files in `src/components/library/`, left out of the pilot |
| App state and tabs | Open; includes the shared backend helpers in `src-tauri/src/infra/` that the pilot left out (operations, blocking, net, locks, game links) |
| Remaining UI | Open |
| Scripts | Open; mind rule 4d, tooling hygiene is not a finding |
| Pass across all areas | Last: duplicated logic, wrong-way dependencies and inconsistent patterns between areas |

Not read in the pilot although it touches them: `src-tauri/src/db/version_restore.rs`, `useDatabaseLibrary.ts`, `DatabaseLibraryDetail.tsx`, `CombineRepertoireModal.tsx`. Take them with the database area.

## Method that worked

1. Freeze HEAD with `git archive` into the session scratchpad. All reviewers read that copy only.
2. Write one shared brief. Start about five reviewers with file-disjoint parts, plus one for structure across the area. Each writes one file with its candidates and an honest coverage section.
3. For each reviewer's file, a second agent tries to DISPROVE every candidate. It opens every cited line, walks the scenario, searches the ledger by mechanism rather than by id, reads the tests that may pin the behaviour, and corrects the fix direction. Verdicts: CONFIRMED, NARROWED, REFUTED.
4. Read all verdicts, merge duplicates, then file with `./scripts/findings.py file <entry>`. One filing takes up to about ten seconds, so file a batch from a script in the background.
5. Run `./scripts/findings.py check`, push through the push skill (records-only range), and update the table above in the same push.

Reviewers and verifiers change no project code, run no builds or tests, start no further agents and never read `.env*`.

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

## Report to Felix after each area

In plain language: what matters most to users, what they notice most often, how many candidates became findings and why the others did not, open product questions with a recommendation, token use.
