---
paths:
  - "src/components/**"
  - "src/state/**"
  - "src/utils/coach/**"
  - "src-tauri/src/coach/**"
  - "docs/coach.md"
---

# Coach Access Rule

> **Relevant when working on:** any feature the player uses by hand, and the personal Coach's
> tools. Decision: `d-20261220-20` in `tasks/decisions.md`; Felix's words: "I want the coach to
> have god-like access to create everything, to edit everything" (2026-12-20).

## The single rule

**The Coach may do everything the player can do by hand in Studio, except the closed list below.
A feature the player can use by hand ships with its Coach tool in the same change, or names the
gap in `docs/coach.md` → "What the Coach cannot do yet" with the reason.**

## The closed list — never a Coach tool

* Deleting files or databases.
* Changing the moves a stored game was played with (comments, variations, details and repertoire
  lines are open).
* Sending data out of Studio or spending money. One exception (`d-20261229-06`): the Coach may start
  the ChessDB check of the repertoire when the player asks for it, and nothing is sent before the
  player accepted the notice in Studio.
* The Coach's own connections, keys and its write and look-up switches.

## DO

* Route every Coach write through the change log (`CoachChanges`) with undo, as the existing write
  tools do; a setting the player changes back by hand (`studio_settings`) is the one exception.
* Treat the player's request as the approval: no extra confirmation step, no "do it yourself". This
  holds for a job over many chapters or games too: the request approves every item.
* Let a new write into games pass `write_game_items`, where a job's limits (`JobScope`) are enforced,
  and decide for every new tool whether a job's step may have it (`step_tools`, a closed list).
* Name new data the Coach reads in the privacy notice (`PersonalCoach.Notice.*`, next
  `personal-coach-notice-accepted-vN`) and the website's privacy text in the same change.
* Describe a change in `docs/coach.md` in the section of its subject, replacing what it makes false;
  never add a section for a step, a check or a date.

## DO NOT

* Add a tool that reaches anything on the closed list, or widen one to it.
* Ship a by-hand feature without its tool or its line in the gap list.
