---
paths:
  - "scripts/**"
  - ".github/workflows/**"
  - "package.json"
  - "pnpm-workspace.yaml"
  - "stryker.config.mjs"
  - "*coverage-*.json"
  - "bundle-budgets.json"
  - ".claude/skills/push/**"
  - "mutants.out/**"
  - "src-tauri/Cargo.toml"
  - "src-tauri/src/lib.rs"
---

# Gate tooling

> **Relevant when:** running, changing or recovering a gate, including a gate command typed before any file is opened.

## Scheduling and placement

`pnpm gates:push` and `pnpm checks:pre-review` run `node scripts/run-push-gates.mjs` in the
caller's scope; only Rust-compiling commands and the `related-tests` Vitest command take a
machine-wide heavy-gate slot through `agent-gate` (`d-20261124-02`, superseding `d-20261002-01`'s
placement clause for those two scripts; `d-20261125-13` adds the Vitest command).

The push skill's §2 runs every final local gate through one command,
`pnpm gates:push -- [--rust] [--frontend] [--bindings] [--base <commit>]`
(`scripts/run-push-gates.mjs`; no flags is the contract-only run; `--base` replaces `@{u}` as the
`related-tests` diff base for a proof of an already-published range; an empty changed-path set
fails `related-tests` rather than passing with zero commands). For the selected blocks, it runs the mutation guard first (always), then
the advisory `rust-target-eviction` step and `setup-rust` for Rust or bindings, then rebuilds
`dist/` (`pnpm build-vite`) for every `dist/` consumer and runs `bindings:check` with `--bindings`.
Contract and bundle run concurrently with rust-lint in the light stage. Every selected light lane
must terminate green before `related-tests` starts (when `--rust`, `--frontend`, or `--bindings` is
selected), preserving fail-fast ordering and exclusive Rust admission. Full Rust tests, both
coverage ratchets, and e2e run in CI (`.github/workflows/test.yml`); frontend mutation runs daily
in `.github/workflows/mutation.yml`, and the macOS targets and tests in
`.github/workflows/macos.yml`.

In both push and pre-review mode, the first failed step or lane blocks every further step, lane
and lane command. Advisory warnings do not latch. Every selected gate that never started is
reported once as skipped with a reason naming the first red gate. Running commands finish under
their existing supervision. A running multi-command lane starts no further command and records
stopped with that reason and no exit code. Its own command failure remains failed. Signals and
unconfirmed child cleanup retain their existing outcomes and reason precedence. Exit-code
precedence is unchanged. Pre-review retains its single concurrent lane stage
(d-20261105-04, d-20261105-05).

The shared [gate-performance reference](~/.claude/references/gate-performance.md) owns machine-wide
slot admission and scope caps. The slot-taking set is declared per command and is exactly the
Rust-compiling commands: P1 `bindings-check` (`pnpm bindings:check`), `rust-lint`'s `cargo clippy`
and `pnpm rust:windows:check`, pre-review `windows-clippy` (`pnpm rust:windows:check`), and the
`related-tests` `cargo test` command, plus the `related-tests` Vitest command, which loads every
core (one worker per two logical CPUs) and so queues instead of oversubscribing the host beside
the Rust commands (`f-20261125-07`, `d-20261125-13`). Each Rust slot-taking command is spawned
through `agent-gate` via the in-scope sizing mode (`node scripts/run-push-gates.mjs
--run-rust-command -- <cmd>`), so it takes one shared slot, runs in its own
`agents.slice/agent-gate-*.scope`, computes `CARGO_BUILD_JOBS` from that scope's cgroup chain, and
releases the slot when it exits. The Vitest command runs as `agent-gate pnpm exec vitest related …`
without the sizing mode (`commandSpec` option `rustSizing: false`): `vitestMaxWorkers` sizes it
inside the same kind of scope. The runner
serialises slot-taking commands run-wide so one run never has two `agent-gate` calls alive at once;
non-slot lanes continue running concurrently in the caller's scope. `agent-gate` fails closed: exit
125 (`agent-gate: REFUSED — …`) means nothing started and a retry is safe; a missing launcher fails
that command and latches with no in-place fallback. Never wrap a gate command in another `flock` on
`heavy-gate.lock`: it deadlocks against the launcher's own lock. A nested `agent-gate` is safe and
runs in place. `scripts/gate-parallelism.mjs` sizes workers from the active scope's complete cgroup
chain, including the `agents.slice` budget. Frontend consumers retain the conservative 8 GiB scope /
7 GiB usable fallback if an ancestor limit cannot be read or no finite limit exists.

Non-Rust placement measurement (2026-11-24, host `tuxedo-felix` laptop: 20 logical CPUs, one
heavy-gate slot, `agents.slice` `MemoryHigh` 24 GiB; base `bb9d374f6` + `d-20261124-02`; each item
in its own fresh `systemd-run --user --scope --slice=agents.slice -p MemoryMax=8G` scope,
threshold ≤ 6 GiB with `oom_kill` 0 and `memory.swap.peak` 0):
* pre-review, every non-Rust lane from a cold `dist/` (P1 `frontend-build`, then `format-lint`,
  `coverage-mapping-frontend`, `bundle`, plus `coverage-mapping-backend` concurrently):
  `memory.peak` 2,420,289,536 B (2.25 GiB), 14 s, `oom_kill` 0, `memory.swap.peak` 0;
* push `--frontend` light part (P1 `frontend-build`, then `contract` [`gates:contract:check` +
  `findings:kit:check`] and `bundle` concurrently): `memory.peak` 1,618,771,968 B (1.51 GiB),
  117 s, `oom_kill` 0, `memory.swap.peak` 0;
* `related-tests` Vitest `vitest related --run --passWithNoTests src/utils/chess.ts
  src/utils/treeReducer.ts` (246 files, 7600 tests, workers sized by `vitestMaxWorkers` from the
  8 GiB scope): `memory.peak` 4,260,466,688 B (3.97 GiB), 54 s, `oom_kill` 0, `memory.swap.peak` 0.
All three stayed under 6 GiB, so no light command was promoted into the slot-taking set.

The shared Rust allocator runs inside each Rust-compiling command's `agent-gate` scope (P1 bindings
exporter, `rust-lint`'s `cargo clippy` and `pnpm rust:windows:check`, `related-tests` `cargo test`,
and pre-review `windows-clippy`). It charges 10 GiB per compiler
job plus 1 GiB Rust overhead, beside the existing 1 GiB generic reserve. The largest process is the
`rustc` of the library's test binary, 8237088768 bytes (7.7 GiB) in a cold compile on 2026-12-28;
the measurements are recorded on `RUST_COMPILER_JOB_BYTES`. One job is admitted from 9 GiB usable.
Known budgets below that refuse before compilation. Unavailable
detection uses a one-job Rust fallback assuming that minimum, which requires 10 GiB including the
reserve and does not establish that an unknown machine has sufficient memory. `src-tauri/Cargo.toml`
limits this package's debug info to line tables in debug and test builds (`f-20261225-50`).

The backend is two crates of one package, so that no compiler process holds the whole application
(`f-20261227-07`): the library `src-tauri/src/lib.rs` (databases, PGN, engines, files, infra) and
the application `src-tauri/src/main.rs` (Coach, accounts, start). A new module goes into the library
unless it needs one of the application's. The application's tests reach the library's test helpers
through the `test-support` feature, `#[cfg(any(test, feature = "test-support"))]`; everything else
that is test-only stays `#[cfg(test)]`. Building any test turns that feature on, so
`cargo clippy --lib --bins` beside `--all-targets` is the only check of the library as it ships, and
R5 refuses any other mention of the feature in the manifest. CPU sizing and
lower valid inherited `CARGO_BUILD_JOBS` limits still apply, including Cargo's negative/default
semantics. Ordinary Cargo configuration cannot raise the computed bound. Libtest concurrency is
unchanged.
This removes observed cold compiler collisions at the cost of slower cold gates or explicit
insufficient-budget refusal, without omitting proof. Replace the exclusive admission or sizing
costs only after comparable cold measurements support the replacement with identical proof and
containment, and delete this operative prose with the replaced mechanism.

The e2e container (`pnpm test:e2e:container`, CI-only for pushes and manual for `$verify-ui`)
takes a heavy-gate slot when run locally: with `CI` empty, its entrypoint re-runs itself under
`agent-gate` with `CHESSFABLE_E2E_GATE_SLOT` set, so the marked inner run starts the container in
place, and signals pass through unchanged so the container cleanup finishes. Without `agent-gate`
on PATH (a contributor machine) it runs in place and says so; exit 125 propagates. CI takes no
slot (`d-20261125-13`). It runs with a 7 GiB limit (`E2E_CONTAINER_MEMORY_BYTES`), sized 2026-11-30 at the smallest whole GiB
at or above 1.2x the largest shard's anon + kernel peak measured at an uncommitted 12 GiB limit
(f-20261130-04, d-20261130-56, superseding d-20261122-05's 5 GiB). The placement and reserve constants are
`d-20260930-03`, `d-20261124-02` (per-Rust-command placement, superseding `d-20261002-01`'s
placement clause for `gates:push` and `checks:pre-review`), and `d-20261002-03` (reserve). This
Rust admission replaces only the concurrent Rust and Rust-related frontend-share clauses of
`d-20260930-04`.

## Mutation gate routing

Frontend mutation is not a push gate (neither locally nor in `.github/workflows/test.yml`).
`.github/workflows/mutation.yml` runs the forced full frontend sweep daily (02:17 UTC) and
publishes per-package baseline artifacts. Manual `pnpm mutation:frontend` runs outside CI reuse
each package's last successful daily sweep from today or yesterday (UTC) unless `--full` is passed,
so Stryker retests only mutants whose source or covering tests changed; missing, old, or unreadable
results run that package in full, and a failing sweep publishes nothing. Stryker runs all related
tests for a mutant of module-level code until one fails, so `scripts/vitest-mutation-config.mjs` puts the
test files named after the mutated file first. Test module-level constants and defaults there: a
mutant that only another file notices costs thousands of tests. The backend suite stays in
`.github/workflows/mutation.yml` weekly, with the eight packages as a matrix over
`BACKEND_MUTATION_PACKAGE`.

The backend runner builds only the library's unit-test target (`--lib`) and sets
`CARGO_INCREMENTAL=1` over the `0` that the CI cache action exports. Without both, every mutant
compiled the crate twice from scratch, 7 to 10 minutes on a hosted runner, and the packages never
finished (f-20261226-12). A run refuses a package that lists a function without any mutant, so
rename or remove the entry in `scripts/run-backend-mutation.mjs` together with the function.
`pnpm ci:remote:check` prints red backend jobs as `Not blocking: Mutation/…`.

## Backend mutation snapshot and recovery

`pnpm mutation:backend` runs `cargo-mutants --in-place` inside a verified private
snapshot under the system temporary directory, outside the checkout. It copies tracked
working-tree inputs and the required built `dist/` as independent files, refuses symlinks
or an inconsistent capture, and requires `pnpm build-vite` first. Cargo uses the reusable
`mutants.out/backend/cargo-target` cache, never the live `src-tauri/target`. Reports stay at
`mutants.out/backend/<package>/`. Mutation therefore cannot inject source or build output
into a checkout being read by another gate.

The runner still refuses a dirty `src-tauri` or failing Git, and holds an exclusive durable
regular-file fence at `mutants.out/backend/.mutation-in-progress`. Whole atomic owner records
name the runner, snapshot, cache and Linux Python 3 subreaper. Cleanup requires its terminal
evidence proving all descendants have been reaped across groups/sessions, then checks the live
tree for legacy cargo-mutants markers before removing the snapshot and fence. Missing evidence
or an unsafe cleanup retains owned state. The cache remains for the next run.

The next run or `pnpm mutation:guard:check`, which `$push` runs before any other gate, refuses
an existing fence and prints ordered recovery: stop every relevant mutation descendant,
restore **only** live files marked by a legacy interrupted in-place run, remove the recorded
snapshot only when its path is valid, then remove the fence.

## Rust build output eviction

`d-20261031-04`, cap value `d-20261129-40`. An advisory P0 step `rust-target-eviction` (`pnpm rust:target:evict`) runs after
the mutation guard and before `setup-rust` when the push gate selects `rust` or `bindings`. It
is not a pre-review step.

The unit is a cargo build directory that contains `.cargo-lock`, found at most three levels
below `src-tauri/target` or `mutants.out/backend/cargo-target` of every checkout from
`git worktree list`. Size is allocated 512-byte blocks from `lstat`, each inode counted once.

The gating checkout keeps at most 64 GiB per target root (largest evictable units first; nothing
is evicted when the cap is unreachable). Every other checkout loses units with no cargo write
for 7 days (mtime of the unit and its `deps`, `.fingerprint`, `build`, `incremental` children).
A unit in use (a Cargo lock held, or a same-user process running an executable from it), a
fenced mutation cache, or any undetermined observation is skipped, never evicted. Removal
empties the unit in place under `flock -n` on every Cargo lock file present, `.fingerprint`
first, lock files kept.

The step records status `warning` on a non-zero exit, spawn failure or crash, and never changes
the run's exit code or later admission. Unconfirmed child termination stays `failed` and latches
cleanup as for any other step. Each unit and each target root gets one outcome line.
