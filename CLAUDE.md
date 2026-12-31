# fuz_repos

> multi-repo management - alternative to monorepo pattern

fuz_repos (`@fuzdev/fuz_repos`) loosely couples repos with cascade publishing
and cross-repo automation.

It has two halves: TS Gro tasks (`gitops_*`) and a dashboard, published to npm,
and the Rust `repos` tool under `crates/`, which is installed from a checkout
and which every task runs to read git state. It's pre-1.0 and in use.

Conventions and standing rules: the [fuz-stack skill](https://docs.fuz.dev/skills/fuz-stack).

```bash
gro check  # typecheck, test, gen and format checks: the TS half alone
```

`gro check` neither lints nor builds, and CI does both (`--lint --build`). Gro
never invokes cargo, so a change under `crates/` needs these too, which CI's
`rust` job runs:

```bash
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
RUSTDOCFLAGS="-D warnings" cargo doc --workspace --no-deps --all-features --document-private-items
```

The tests need git 2.44 or newer on `PATH`, and Linux.

Read before changing:

- what a command may write, or which half does a job:
  [Scope and boundaries](#scope-and-boundaries)
- a `repos` command, its output, or its exit codes: [docs/repos.md](docs/repos.md),
  the command reference, then the rustdoc of the module that does it
- a release step, the plan, changesets, or readiness:
  [docs/publishing.md](docs/publishing.md)
- a message a TS task prints: [docs/troubleshooting.md](docs/troubleshooting.md),
  whose headings quote many of them, so change the two together
- how a project installs and wires the tasks: [README.md](README.md#usage)

**Agents push through `repos push`**, never raw `git push` — a Claude Code
deny rule on the latter is guidance, not a boundary
([docs/repos.md](docs/repos.md#agents-push-through-repos-push)). That covers a
push inside `gitops_run` too: it runs any shell command in every owned repo of
the registry with none of the gateway's checks, so its tier is whatever the command
writes. A push of a diverged registry branch rebases it first, from a clean
checkout: the report's `rebased` line means earlier commit ids are stale and
earlier checks ran on the old base.

## Scope and boundaries

fuz_repos runs **deterministic, config-driven operations over a declared set
of repos — and is the gateway agents use for sensitive git operations.**

- **deterministic** — no LLM in the loop. The same registry plus the same repo
  states produce the same plan. Everything here is reproducible and reviewable.
- **config-driven** — the repo set comes from a declared list, the `repos.toml`
  registry, not from scanning a directory. Scanning only reports what the
  list misses. The TS tasks that plan, release, validate, analyze and run work
  over every owned repo in it that isn't archived. A project's
  `gitops.config.ts` names the subset of its keys a dashboard renders, and only
  `gitops_sync` reads it.
- **operations** — it acts, or faithfully previews acting. Observation that
  never leads to an action belongs in whatever tool owns your policy checks.
- **the gateway** — agents push through the tool instead of raw git, so write
  policy lives in one place. Write authority is derived from the registry's
  owner accounts, never declared per repo.

The package is **fuz_repos**, with a `repos` binary. Its Gro tasks, their
identifiers and the config file are named `gitops` (`gitops_*`, `Gitops*`,
`gitops.config.ts`).

### Capability tiers

Multi-repo work doesn't carry uniform risk, so the tiers are keyed by what a
command may write, ordered by blast radius. A command maps onto every row it
writes: `repos sync` fetches, converges, and pushes; `repos push` fetches and
pushes, and converges the one branch it's asked to push when that branch
diverged.

| Writes | Tier | Commands |
| --- | --- | --- |
| nothing in git | **observe** | `repos status` (local refs), `repos status --brief`; `gitops_analyze`, `gitops_plan`, `gitops_validate`, `gitops_sync --check`, `gitops_run` with read-only commands |
| remote-tracking refs only, plus the objects, `FETCH_HEAD`, and shallow boundary a fetch writes | **observe** (refreshed) | `repos status --fetch`; the fetch that starts `repos push` and `gitops_release` (without `--wetrun`, all it writes), and `gitops_sync`'s fetch before it writes its host's site data |
| local branches, working trees, new clones, the commit objects a rebase replays, and tags origin has that are missing locally | **converge** | `repos sync` (its fetch, which also creates the missing tags git's auto-follow brings and never moves or deletes one; fast-forwards, shallow moves, a diverged registry branch's local-only commits replayed onto its fetched upstream, clones of missing entries, references refreshed when named or under `--references`); `repos push` only rebases, and only the branch checked out at a target when it diverged and that checkout is clean; it never fast-forwards, moves, or clones |
| local commits: dependency-range rewrites and their auto-changesets | **rewrite** | `gitops_release --wetrun`, in ready repos only: one commit per dependent of `package.json`, its `package-lock.json` (`npm install --package-lock-only`, which leaves `node_modules` alone, with `--ignore-scripts`, so no install script runs, the repo's own included), and its `.changeset/dependency-updates.md`, on the branch it's on |
| remote branches, under policy | **gateway** | `repos push`, and the push step of `repos sync` (a rebased branch's included, under either): fast-forwards only, under a lease, to the registry's SSH URL, owned entries only, no tags or force; a new remote branch is `repos push --new-branch`, the user's |
| releases: npm, git commits and tags, deploys | **publish** | `gro publish` and `gro deploy`, run by the user in the repos `gitops_release` names — the user's |

"Nothing in git" is exact for `repos status` and for the TS observe tasks:
they read each repo's files as they sit (`package.json`, changesets, workflow
files), without gro's module analysis, and write nothing in it; `--outfile`
writes where it's told. `gitops_sync` writes its own host's site data
(`repos.json`, `repos.ts`, in the routes dir or `--outdir`), the host's
generated files when `repos.json` changed (it runs `gro gen`), and its GitHub
fetch cache under the host's `.gro/`; in the other repos it writes only the
library metadata cache of its module analysis (gro's
`library_load_from_repo`), at `.gro/library.json` inside each repo, only at a
clean commit, and gro's `git status` there may refresh a repo's index. A fetch
stays in **observe**: it refreshes the view of origin and moves no branch
anyone works on.

### The authoring rule

`repos` moves refs it didn't author — it fetches, fast-forwards, moves
shallow branches, clones, and pushes commits that already exist — and reports
git state. The one thing it rewrites is a diverged registry branch's
local-only commits, which `repos sync` — and `repos push`, for the branch
it's asked to push — replays onto the fetched upstream:
new commit objects carrying the same changes, messages, authors, and author
dates, committed by whoever runs the tool, and no content of its own. The TS
tasks and gro author content — commits, changesets, release
tags — and own package meaning: npm, changesets, the dependency graph, the
GitHub API, library analysis, the dashboard. Release pushes (`gro publish`'s
push with `--follow-tags`, `gro deploy`'s push to the deploy branch) stay
gro's, in the publish tier.

### What `repos` never does

Each is structural, in the code (the rustdoc of `sync.rs`, `push.rs`,
`clone.rs`, `probe.rs` (fetch confinement), the `fuz_git` crate's `runner.rs`,
and `busy.rs` and `sessions.rs` (busy detection) says how):

- never `pull`s, merges anything but a fast-forward, or resolves a conflict.
  The one history change is a rebase (`repos sync`'s, and `repos push`'s for
  the branch it's asked to push): a diverged registry branch's local-only
  commits are replayed onto the fetched upstream (`git replay`, in memory).
  Any conflict stops it with nothing moved, and no merge driver settles one,
  the user's or git's `union`. It never rewrites a commit a remote holds (a
  branch ahead by one any remote-tracking ref holds is a person's), so what
  it pushes is still a fast-forward of linear history, and host repo rules
  never need modelling. Any other diverged branch stops and reports
- never creates a commit of new content, a tag, or a changeset: a rebase's
  replayed commits are new objects with the changes, messages, authors, and
  author dates of the ones they replace, and the tags `repos sync`'s fetch
  and an owned entry's clone create are origin's, missing locally — it
  never moves or deletes a tag
- never force-pushes: a push is a fast-forward of exactly the tip the fetch
  saw, under a lease, and sends no tags or push options; a remote branch is
  created only by the user's `repos push --new-branch`, refused in an agent's
  shell
- never deletes a branch, local or remote — the fetch's `--prune` deletes
  only remote-tracking refs gone upstream
- never prunes or removes a worktree, and never switches a checkout to
  another branch: a fast-forward, move, or rebase in a checkout runs only
  after reading it on that branch and clean (a switch by another hand in the
  instant between is the window left; `sync.rs` says what each action checks
  after). `repos push` touches a working tree only to rebase: a branch ahead
  pushes from a dirty checkout, and a diverged one in a dirty checkout is
  held, nothing moved
- never touches a pin once it's cloned, refreshes a third-party reference
  only when the run names it or passes `--references`, and writes to a remote
  only for owned entries
- never acts on a branch checked out where it finds another live Claude Code
  session working (busy — [what it can't see](docs/repos.md#busy-detection)),
  and holds every branch action when it can't vouch for the sessions — a
  clone of a missing entry still runs, since it only creates a dir
- never runs hooks, an fsmonitor, or background maintenance — Git LFS's
  `pre-push` upload among them, so a push that would send Git LFS pointers
  is held until the user uploads them and runs `repos push --lfs-uploaded`.
  Programs the user's own git config names (filter drivers, the gpg
  program, credential helpers, SSH) run as in any git call, with one
  exception: a rebase's replay runs no merge driver — git is handed a
  command that fails in its place — since merging a path is settling a
  conflict
- never installs, builds, calls the GitHub API, or reads env files: git is
  the only program it runs (and `kill`, to stop a timed-out call), and it
  holds no credential of its own

What each command writes, exactly — the fetch's confinement, sync's writes,
a push's rebase, clone placement, `--new-branch`'s upstream config, partial
clones' lazy fetching — is in docs/repos.md: [status](docs/repos.md#repos-status),
[Fetching](docs/repos.md#fetching), [sync](docs/repos.md#repos-sync),
[push](docs/repos.md#repos-push-the-gateway),
[`--new-branch`](docs/repos.md#--new-branch), and
[clones](docs/repos.md#cloning-missing-entries).

### Out of scope

- **Single-repo work** — build, check, publish, gen, format. That's `gro`. (A
  single-repo *push* by an agent is the exception: it goes through the gateway.)
  fuz_repos orchestrates gro across many repos and delegates hard: it carries
  no install or cache-healing logic of its own because gro's install path
  already self-heals npm's stale-cache failure. If gro can do it for one repo,
  fuz_repos's job is ordering and reporting, not reimplementation.
- **Work that needs judgment per repo** — a refactor whose resolution differs
  in each repo, a migration with per-repo edge cases. The rule that follows:
  **where a plan would have to guess, it must stop and report rather than
  guess.** A tool that resolves ambiguity on your behalf across many repos
  multiplies its mistakes.
- **Secrets and env files.** fuz_repos never stores, transports, or reads
  secret material as data — not as a convenience, not behind a flag. Its own
  operating credential (`SECRET_GITHUB_API_TOKEN`, read from the environment, `.env`, or
  `../.env`, and sent only to the GitHub API) is the tool authenticating itself, not fleet secrets
  passing through it. A gitops config is committed and often public-adjacent;
  a tool that reads it should never be somewhere secrets could land. Reporting
  an env file's *presence* is legitimate fleet state; its contents never are.
- **Machine and server state.** Provisioning and deployment convergence is a
  different target with its own tooling.

### The TS and Rust halves

Every TS entry point is a Gro task. `src/lib/gitops_*_task.ts` each export a
factory, like `create_gitops_sync_task(get_deps)`, and a project calls it in a
task file of its own, as this repo does in `src/tasks/`. That file is the root.
It opens the filesystem, imports the project's `gitops.config.ts` where the
task is the dashboard's, and picks
which programs run and what environment each sees, so the library imports no
granted host module and no `node:` builtin. Gro runs a project task only by
path, so `gro task src/tasks/gitops_*.task.ts` (e.g. `gro task
src/tasks/gitops_sync.task.ts`) is the supported invocation — a bare `gro
gitops_sync` fails, since Gro looks a bare name up only among its builtins.

The Rust side lives in this repo as two crates, `crates/fuz_git` (the git
runner) and `crates/fuz_repos` (a library plus the `repos` binary), and moves
refs under the authoring rule above — git only, no API calls.

The structured model of each repo's git state — every local branch against
its upstream, dirt by kind, local-only work, stashes, operations in progress,
missing clones — is the Rust tool's alone. The TS side has no git-state model
of its own: it consumes `repos status --json` rather than growing
`GitOperations` or parsing `git status` porcelain.

TS keeps everything else: the dashboard, its data step (GitHub metadata and
svelte-docinfo library analysis, which only `gitops_sync` runs), and the
release step. No TS task clones a repo, switches a branch, pulls, or installs:
moving repos is `repos sync`'s, and installing dependencies is out of scope.

## Architecture

```
dashboard:    gitops.config.ts (registry keys) -> repos status --json -> local repos -> GitHub API -> repos.ts -> UI components
release step: repos.toml (owned, unarchived) -> repos status --fetch --json -> manifests + changesets -> npm registry -> plan -> rewrites (--wetrun), the wave to publish
```

### Key files

The TS files are under `src/lib/`.

- `gitops_task_helpers.ts` - `GitopsTaskDeps`, what every factory takes;
  `resolve_registry_repos` (every owned repo that isn't archived → `repos status`
  → checkouts), for the tasks that plan, release, validate, analyze and run, and
  `get_registry_ready` (plus loading each repo's manifest, no module analysis),
  for all of those but run; `resolve_gitops_repos` (config keys → checkouts), for
  the dashboard's sync; `log_readiness_block`
- `repo_readiness.ts` - pure readiness predicates over the report's entries: at
  rest (the diagnostics' block), ready to rewrite or publish
  (`check_release_readiness`, the release step's holds), and ready to generate
  (`gitops_sync`)
- `local_repo.ts` - resolves the whole registry, or a config's keys, against
  the report (`local_repos_resolve_registry`, `local_repos_resolve`) and loads
  each repo's `package.json` as it sits
- `local_repo_library.ts` - loads a repo with its library metadata too
  (svelte-docinfo analysis, for the dashboard), which only `gitops_sync` does
- `repos_status.ts` - fuz_schema mirror of the `repos status --json` document
  (report and error document), guarded by the goldens
- `publishing_plan.ts` - Plan generation: the one-pass cascade, waves, and the
  registry states (`awaiting_registry`, `never_published`)
- `release_state.ts` - Pure: a plan and each repo's readiness in, the step out
  (`to_release_state`: rewrites, holds, the packages to publish now, done)
- `dependency_updater.ts` - One dependent's `package.json` rewrite and commit,
  with its auto-changeset when it republishes and a prod/peer range moved
- `operations.ts` - Dependency injection interfaces for testability;
  `operations_defaults.ts` holds the real implementations and
  `git_operations.ts` the throwing git helpers under them
- `crates/fuz_git/` - the hardened git runner, shared across the ecosystem:
  synchronous, no async runtime (callers on one use `spawn_blocking`),
  `thiserror` its only dependency
- `crates/fuz_repos/` - the Rust `repos` tool: a library — registry, probe,
  unregistered scan, busy detection, classification, sync, push, and the entry
  points that load a registry and return a finished report (`status_report`,
  `sync_report`, `push_report`) — and the `repos` binary, which parses
  arguments, renders, and owns exit codes

Other repos build against both crates by path
([zzz](https://github.com/fuzdev/zzz) does), and nothing here compiles them:
after changing a public item, run `cargo check --all-targets` in each that uses
it.

### Changing a `--json` document

Any change to a document's shape, a new field or variant included, moves these
together:

1. its version in `crates/fuz_repos/src/lib.rs`: a status bump bumps the sync
   and push versions too, since both embed the status report
2. for the status document, the mirror in `src/lib/repos_status.ts` and its
   `REPOS_STATUS_FORMAT_VERSION`
3. the goldens in `src/test/fixtures/repos_status/`, built by
   `crates/fuz_repos/tests/golden/docs.rs`, where a new variant needs a
   document that carries it. `UPDATE_GOLDEN=1 cargo test --test golden` writes
   them, never a hand edit
4. the installed `repos`: the tasks refuse one whose status version isn't
   theirs, until it's reinstalled (`cargo install --path crates/fuz_repos --locked`)

### Releases

A release proceeds in steps, each derived from observed state, with publishing
left to the user. There's no state between steps and no frozen plan to drift
from: a step that runs early, a wave published by hand, or a cascade stopped
partway all read the same way. The next step looks at what is released and which
dependents still trail it.

The dependency-driven bump rule (pre-1.0 → minor for a breaking dep, else patch;
1.0+ → major or patch) lives once in `required_bump_for_dependency_update`
(`version_utils.ts`), shared by the plan and the auto-changeset generator so the
two never disagree.

- Packages with `"private": true` never publish. A private package that depends
  on a released one has its ranges rewritten and committed _without_ a changeset
- When npm can't answer, the step stops before writing anything, so an outage
  never reads as unpublished
- fuz_repos does not support rollback of published packages, since npm does not
  support reliable unpublishing. If a publish fails, you publish forward (fix the
  issue and publish again)
- Running two `gro task src/tasks/gitops_release.task.ts --wetrun` at once is not
  supported: both would rewrite the same dependents' `package.json` and
  changeset files

### Non-npm repos

A repo with a Rust `Cargo.toml`, and either no `package.json` or a
private one with no `version` (a development root, e.g. `tsv`), loads as a
`kind: 'cargo'` `LocalRepo`. These repos are still rendered on the dashboard
(CI status, PRs, identity) but are excluded from publishing and dependency
analysis: `generate_publishing_plan`, `analyze_repos`, and the release step
filter to `repo_is_npm` first. A repo with neither manifest fails a load
by key (`local_repo_load`), and the tasks that plan, release, validate and
analyze leave it out and name it in a log line (`gitops_run` runs there too). A
private `package.json` may leave out `name` and `version`, and the repo then
goes by its registry key.

### Machine-readable stdout

Under `--format json` or `markdown` without `--outfile` (`gitops_analyze`,
`gitops_plan`; `gitops_run --format json`), each task routes its logger to
stderr (`route_human_output` in `output_helpers.ts`) — the plan, the readiness
block, and gro's lines after the task — so stdout carries the document alone,
apart from Gro's two lines before a task runs (`invoking`, `→ <task>`). Those are
out of the task's reach and stay on stdout; `--outfile` gives a file free of them.

## Configuration

The config lists the dashboard's repos by their `repos.toml` key and nothing else: each
repo's dir, URL, branch, visibility, `ci`, and `archived` come from the
registry through `repos status --json`, so the tasks need the `repos`
binary on `PATH` (`cargo install --path crates/fuz_repos --locked`, from a
fuz_repos checkout — the npm package doesn't carry it; git 2.44+, and busy
detection needs Linux) and a registry `repos` can find from the cwd, or
`--registry <path>`. An owned repo that isn't cloned fails a run over the whole
registry (`resolve_registry_repos`), unless it's archived.

A public package's config can't list a repo the registry declares private, since
the generated `repos.json` would publish its metadata. `gitops_sync` refuses one
(`gitops_config_leaked_private_repos`).

For packages you control, use `>=` instead of `^` for peer dependencies, and
keep `^` for third-party ones ([why](docs/publishing.md#peer-dependency-ranges)).

## Testability & Operations Pattern

This project uses **dependency injection** for its side effects, making it
testable without mocking libraries. Each task file in `src/tasks/` opens the
handles, gro's `FsPaths` and a `SpawnProgram` per tool, and the factory it
calls builds the operations from them. Modules that only read or write files
(`changeset_reader.ts`, `local_repo.ts`, `ci_reconcile.ts`,
`fs_fetch_value_cache.ts`, `output_helpers.ts`) take `fs_paths` as their first
parameter instead of an operations interface. They open a file by its path
(`fs_path_helpers.ts`), or a directory they list, never through a handle on the
repo, because a repo's `package.json` may be a symlink out of it, which a
handle refuses.

`src/lib/operations.ts` defines the interfaces for changesets, git writes, npm,
the filesystem, and the `repos` binary. Other side effects are injected where
they're used, like `fetch` in `fetch_repo_data.ts` and the shell in
`gitops_run_task.ts`. Tests provide mock implementations;
`create_mock_repos_ops` injects a `repos status --json` document, so no test
spawns the binary.

See `src/lib/operations_defaults.ts` for real implementations,
`src/test/test_helpers.ts` and `src/test/fixtures/mock_operations.ts` for the
mock factories.

**When writing new code:**

- Reach a new side effect through a small `*Deps` interface (as
  `NpmRegistryDeps` in `npm_registry.ts` is) rather than another `*Operations`
  group. The existing groups in `operations.ts` are legacy: add a method to one
  only for more of what it already covers, like another git write in
  `GitOperations`
- Import a granted host module (`fs.ts`, `spawn.ts`, `env.ts`, `cwd.ts`) only in
  `src/tasks/` and tests; `src/lib/` takes only types from one (`import type`).
  A new program is a new member of the task's
  `Gitops*TaskDeps`, its TSDoc saying what environment it needs and why
- Call side effects through the injected deps: `await deps.git_ops.commit(...)`
- Tests inject fake operations that return controlled data

## Testing

Uses vitest with **no mocking libraries** in the domain tests — they inject
plain-object operations (see above), and `npm_registry.test.ts` drives the
npm wait through `NpmRegistryDeps` with a fake registry and clock.
`operations_defaults.test.ts` tests the real `npm view` handling through
`create_npm_operations` over a plain-object `npm` program.

Each module's tests are `src/test/<module>.test.ts`, split by aspect where one
file would sprawl (`repo_readiness.publish.test.ts`,
`local_repo.resolve.test.ts`). The task tests (`gitops_release.test.ts`,
`gitops_sync.test.ts`, `gitops_validate.test.ts`, …) drive a task's `run_*`
function (`prepare_gitops_sync` for sync) through its injected `Gitops*Deps`,
which is where the order of reads, gates, and writes is pinned.

### Fixture Testing

The fixture system builds `LocalRepo`s in memory from fixture data, with mock
operations standing in for git, npm, and the fs:

1. Define fixture data with expected outcomes in `src/test/fixtures/repo_fixtures/*.ts`
2. Add it to `REPO_FIXTURES` in `src/test/fixtures/load_repo_fixtures.ts`, which
   `check.test.ts` and `repo_fixtures.test.ts` both run (per-fixture assertions
   on the generated plan)
3. Run `gro test src/test/fixtures/` to validate the plan and release
   step against expected outcomes

The Rust test harness is described in [docs/repos.md](docs/repos.md#testing),
along with the `repos --json` golden documents.
`src/test/repos_status.golden.test.ts` parses the status goldens with the
strict schemas of `src/lib/repos_status.ts`, and the TS consumer's own tests
take them as inputs: the parser (`repos_status_load.test.ts`, each error
document mapped to its message) and the key resolution
(`local_repo.resolve.test.ts`).

## Generated Files

`gro task src/tasks/gitops_sync.task.ts` writes `repos.json` + `repos.ts` to
the SvelteKit routes dir (`src/routes/` by default, overridable with
`--outdir`). These are committed (the site renders from them), and never edited
by hand.
