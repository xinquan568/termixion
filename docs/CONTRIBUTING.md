# Contributing

## Toolchain (A-2 — pinned)

| Tool | Pin | Where |
|---|---|---|
| Rust | **1.94.1** + `rustfmt`, `clippy` | `rust-toolchain.toml` (auto-selected by rustup) |
| Node | **24.12.0** | `.nvmrc` (`nvm use`) |
| pnpm | **11.6.0** | `package.json#packageManager` (Corepack) |
| Tauri CLI | **2.11.3** | bootstrap below |

### Bootstrap `cargo tauri` (load-bearing — §2.4)

`cargo tauri` is a **separately installed binary**; a workspace/toolchain pin alone does **not** provide
the subcommand. Install it once (dev) — and every CI job that calls `cargo tauri` runs the same:

```sh
cargo install tauri-cli --version 2.11.3 --locked
```

Verify: `cd crates/termixion-tauri && cargo tauri --version` → `tauri-cli 2.11.3`.

## Build (§2.4)

The Tauri project root is `crates/termixion-tauri/`. Build from there:

```sh
cd crates/termixion-tauri && cargo tauri build --debug   # debug (sidecar-free)
cd crates/termixion-tauri && cargo tauri build            # release (sidecar-free)
# Bundling WITH the Starship sidecar (trmx-207): fetch once, then pass the overlay —
#   bash scripts/fetch-starship.sh
#   cd crates/termixion-tauri && cargo tauri build --debug --config tauri.sidecar.conf.json
# `cargo tauri dev` and plain cargo build/test are deliberately sidecar-free (PATH fallback).
```

Or use the helper **`scripts/rebuild.sh`** (`[--release] [--no-launch] [--dev]`) — it builds from the
right directory and, by default, quits any running instance and relaunches the fresh `.app`:

```sh
scripts/rebuild.sh             # debug build + relaunch
scripts/rebuild.sh --release   # release build + relaunch
scripts/rebuild.sh --dev       # cargo tauri dev (hot reload)
```

(Frontend wiring lives in `tauri.conf.json`: `frontendDist: ../../app/dist`,
`beforeBuildCommand: pnpm --filter app build`.)

## Git hooks (A-4)

Install once after cloning:

```sh
bash scripts/install-hooks.sh   # sets core.hooksPath = .claude/hooks; makes the hooks executable
```

The hooks enforce the §2.2 guardrails locally (see `.claude/rules/architecture.md`):

- **pre-commit** → `scripts/secret-scan.sh` + `scripts/check-core-seam.sh` +
  `scripts/check-isc-headers.sh` + `cargo fmt --all --check` + `pnpm --filter app lint`.
- **commit-msg** → Conventional Commits (`<type>(<scope>): <subject>`).
- **pre-push** → `cargo clippy --workspace --all-targets -- -D warnings` + `cargo test --workspace`
  + `pnpm --filter app test`.

Clippy sits at pre-push rather than pre-commit: a cold run is minutes, and a commit hook slow enough
to get bypassed protects nothing.

They are the fast local copy; **CI (E-1) mirrors every load-bearing check**, so a `--no-verify` bypass
still fails the gate. The list above is pinned by `.claude/hooks/hooks.test.sh` — see
[Claims and gates](#claims-and-gates-trmx-239).

## Claims and gates (trmx-239)

The 2026-08-26 review found **five** places where a document said something was checked and nothing
checked it. One is a slip; five is a pattern — **claims get written faster than gates.**

The five, as the worked example:

| Claim | Reality | Closed by |
| ----- | ------- | --------- |
| `.claude/hooks/README.md`: pre-commit runs `cargo fmt --check`, clippy, `pnpm lint` | it ran none of them | trmx-239 |
| CI runs a secret scan over the diff | it did not | trmx-234 |
| R1: only `termixion-platform` may use platform crates | `termixion-tauri` declared `libc` and called `geteuid` | trmx-239 |
| `themeSpecGolden.test.ts`: the app fixture "MUST NOT drift" from core's | it had already drifted; the test only checked required keys | trmx-239 |
| R3: no panics in core | true, but enforced by review alone | trmx-239 |

So, when you write that something is checked:

**Either add the check in the same PR, or write the sentence as an intention.** "Should", not "is
enforced in CI". An unenforced rule stated as enforced is worse than an unstated one — it buys false
confidence and it decays silently, because nothing fails when it stops being true.

Two habits follow:

- Every R-rule in `.claude/rules/architecture.md` names **which gate enforces it**, or says
  `review rule` outright. An unenforced rule should be visibly unenforced.
- If your PR adds a claim about enforcement, it adds the enforcement. There is a line for this in
  the PR checklist (`.github/pull_request_template.md`).

There is deliberately **no CI job checking for ungated claims** — a gate that checks for missing
gates would be its own joke. This is a documentation and review habit, and the count going 5 → 0 is
the evidence it worked.

## File line budgets (trmx-243)

`scripts/check-file-budgets.sh` fails CI when a watched file grows past an explicit budget, counted
in **non-test lines** — for a `.rs` file, the body before its inline `#[cfg(test)]` module; for
`App.tsx`, whose tests live in sibling `*.test.tsx` files, the whole file. A test-heavy PR is never
punished by it. Two files are watched today: `crates/termixion-tauri/src/main.rs` and
`app/src/App.tsx`. It runs in the cheap `shell integration` job.

The reason it exists: `main.rs` reached 1969 non-test lines because every new handler landed there by
default, and nobody decided that — it just drifted. trmx-243 split it into five modules; this stops
it coming back.

**It is a ratchet, not a wall.** When it fails, two responses are equally legitimate:

1. **Split the file** — move a cohesive concern into its own module. trmx-243 is the worked example.
2. **Raise the budget in the same PR**, with a one-line reason beside the number in the script's
   `WATCHED` table.

The second is not a defeat, and reviewers should not treat it as one. A budget is a claim about the
size a file *should* be, and that claim is allowed to change — deliberately, visibly, and with a
reason attached. What the gate prevents is neither response: growth nobody decided on. Budgets are
set at the actual plus a little headroom, so lower them as files shrink — an over-generous budget
never fires, and one set exactly at the truth fires on the next honest line.

## Dependency updates (trmx-234, trmx-266)

Review the manifest **and the resolved lockfile** at the latest PR head. Record the tested
commit, CI results, smoke checks and any untested paths in the PR. Recheck after a rebase.
During release preparation defer nonessential upgrades until after publication. Prioritize
confirmed security fixes after checking exposure, the fixed version and affected behavior.

| Update | Review before merge |
|---|---|
| GitHub Actions patch/minor | Verify pinned SHAs and required CI. If release steps changed, review artifact upload and download together. |
| Ordinary Rust patch | Check transitive changes and required CI. Review larger resolved changes separately. |
| Tauri or plugins, Rust or JS | Require green CI and a manual macOS smoke test with the actual Rust/JS pair. |
| React runtime | Review React and React DOM together, independently of other runtime packages. Run component and browser tests. |
| Test framework major or core Rust major | One migration per PR. Keep tightly coupled packages together, such as Vitest and its coverage provider. Explain failures before changing assertions. |

For the macOS smoke test, open the packaged app, create and close a terminal, and try
copy/paste, opening a link and checking for updates. For watcher changes, save config,
theme and script files by atomic replacement and confirm the running app reloads them.
Record skipped cases explicitly. A successful updater check alone does not establish that a
signed upgrade installs and relaunches correctly.

[Dependabot](../.github/dependabot.yml) scheduled version updates are disabled with
`open-pull-requests-limit: 0` for every configured ecosystem. Dependabot security updates
remain active. Batch routine dependency upgrades manually before each release, using the
configured groups as a guide for risk and keeping lockfile changes reviewable. The review
steps above are maintainer policy; grouping does not enable automatic merging or enforce checks.

Keep the default Dependabot branch prefix for the R9 bot exemption. The two major holds
are TypeScript (typescript-eslint compatibility) and @types/node (match the runtime in
`.nvmrc` and CI). Lift a hold in the same PR as its companion upgrades and remove the
corresponding ignore rule. Test xterm and its addons together when their APIs change,
including the custom scrollbar in `app/src/terminal/scrollbar.ts`. Before lifting a hold,
run `pnpm --filter app lint`, `pnpm --filter app test`, `pnpm --filter app build` and
`pnpm --filter app test:e2e` with the updated lockfile.

## Changelog (A-5)

`CHANGELOG.md` is generated from Conventional Commits by [git-cliff](https://git-cliff.org)
(config: `cliff.toml`). Install + regenerate:

```sh
cargo install git-cliff --version 2.13.1 --locked   # once
bash scripts/gen-changelog.sh                        # regenerate from the commit history
bash scripts/gen-changelog.sh --tag v0.0.1           # at release: stamp the version
```

(`gen-changelog.sh` runs `git cliff` and trims the trailing blank line so the EOF stays clean.)

This is why the `commit-msg` hook (R6) is load-bearing — well-formed commits produce a clean changelog.

## License & headers (A-5)

- The repo is **ISC** (`LICENSE`, © Eric Y. Liu). Any incorporated third-party code/asset is recorded
  in `THIRD_PARTY.md` per the authority §7.5 format (none copied yet).
- **ISC header snippet** — every new `.rs` / `.ts` / `.tsx` source file starts with (enforced by
  `scripts/check-isc-headers.sh`, R4):

  ```text
  // SPDX-License-Identifier: ISC
  // Copyright (c) 2026 Eric Y. Liu
  ```

## Logging (trmx-236)

A Finder-launched `.app` has no stderr, so runtime diagnostics go through the `log` facade
(`log::info!` / `warn!` / `error!`) into `tauri-plugin-log`: **stdout** (dev console / CI log) and the
file **`~/Library/Logs/dev.termixion.terminal/termixion.log`** (rotates at 2 MiB; the current file plus
one dated archive are kept). Settings → About → Logs → "Open log folder" opens it. The binary's own
records log at `Info`+, third-party crates at `Warn`+. The sink is installed at the top of `setup` from a
caught path: if the directory cannot be used, the app still launches with stdout only and says so at
`warn`; `TERMIXION_LOG_NO_FILE=1` makes that deliberate.

- **Never log** PTY input/output, environment values, clipboard contents, or `send-text` payloads.
  Settings keys/values and error messages are fine.
- The webview forwards `console.error/warn/info` through `app/src/ipc/logSink.ts` (`log.error(ctx, err)`)
  → the app-owned, bounded (64 KiB) `log_message` command; `debug` stays local.
- `println!`/`eprintln!` are for **stdio contracts only** (the `ctl` JSON reply, `--version`/`--help`,
  the pre-builder usage errors, the fatal's stderr branch). The shell crate denies
  `clippy::print_stdout` / `print_stderr`; only `run_ctl` and `main` carry an allowance, each with a
  `stdio-contract` comment — use `log::*` anywhere else.
- Unified logging (`os_log` / Console.app streaming) is a follow-up: the plugin has no such target and it
  belongs behind a `termixion-platform` seam (R1).

### Reporting a bug (trmx-264)

Bug reports go through **[the bug form](https://github.com/xinquan568/termixion/issues/new/choose)**,
which asks for the version, the OS, the repro — and the log, because that is usually the difference
between a fix and a guess. Issues filed through it carry the `has-log` label, which measures **bug-form
use** — that is, whether a reporter was asked for a log. It does not measure whether one was attached or
whether it is diagnosable: GitHub applies a template's labels unconditionally, and a required textarea
accepts any non-empty text, so those still take a human look.

Blank issues stay enabled: the maintainer files `trmx-N` specifications by hand (R9), and those have no
version, no repro and no log. The form is an offer to reporters, never a wall.

The form repeats the guarantee this section makes — Termixion **never logs** PTY input/output,
environment values, clipboard contents, or `send-text` payloads — and its counterpart: logs **may
include** settings keys/values and error messages, which can contain a username or a path, so a reporter
should look over the tail before posting. The form necessarily restates that in reporter-facing words —
a GitHub issue form cannot transclude — so it links back to this section, which stays canonical. Change
the list here first, then update the form to match.

## Test-driven development (R8 — fundamental)

**Write tests first.** Every behavioral change follows **RED → GREEN → REFACTOR**:

1. **RED** — write a failing test for the new behavior; confirm it fails for the right reason.
2. **GREEN** — implement the minimum to pass.
3. **REFACTOR** — tidy up with tests green.

No behavioral change merges without a covering test (Rust unit/integration; **golden tests** for
cross-platform/seam behavior; Vitest for the frontend). The pre-push `cargo test` hook + CI gate test
*passage*; the `issue2pr` review verifies the diff is covered. See `.claude/rules/architecture.md` R8.

## Workflow

- **Every change traces to a GitHub issue (R9).** The **maintainer creates the issue up-front** and
  hands you the number. Reference it as **`trmx-<N>`** (`<N>` = the issue number) in the branch
  (`xinquan568/ai/trmx-<N>-<slug>`), the run folder (`runs/trmx-<N>-<slug>/`), and the PR title
  (`… (trmx-<N>)`); link it in the PR body with `Closes #<N>`. **Machine-enforced** by the
  `r9-issue-link` CI check (the `commit-msg` hook gives fast local feedback). See
  `.claude/rules/architecture.md` R9.
- **Adding a *new* required check?** A status check must **run once on a PR** before GitHub will let you
  add it to branch protection — neither the Settings search box nor the API accepts a check name it has
  never seen report. So: land the workflow on the default branch, **open a PR to trigger the check once**,
  then mark it required. (Doubly so for `r9-issue-link`: it runs on `pull_request_target`, so it only
  fires for PRs opened *after* it's on the default branch.)
- **One PR per task**, conventional-commits messages.
- **Changelog (R10) is auto-generated, curated, user-facing.** `CHANGELOG.md` comes from git-cliff
  (`git cliff -o CHANGELOG.md`) — never hand-edited. Only `feat`/`fix`/`perf` and `(security)`-scoped
  fixes reach it (a breaking one is flagged **(breaking)**); internal types (incl. `docs`) are omitted. So
  your **commit `type` is the in/out decision** — pick it deliberately. See
  `.claude/rules/architecture.md` R10.
- **`A-1` and `P0-5` are done directly; `A-2` through `E` are driven through the `issue2pr` skill**
  (manifest mode + the `termixion` profile, `--reviewer-backend codex`). *(A-2 itself was done directly
  because P0-5 — the issue2pr adaptation — was not yet validated; R-6 fallback.)*
