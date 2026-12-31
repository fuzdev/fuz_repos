# Publishing Guide

This guide covers multi-repo releases: the release step, changeset semantics,
and the plan behind them.

## Table of Contents

- [Quick Start](#quick-start)
- [The Release Step](#the-release-step)
- [Changeset Semantics](#changeset-semantics)
- [The Plan](#the-plan)
- [Readiness](#readiness)
- [Planning Algorithms](#planning-algorithms)
- [Private Packages](#private-packages)
- [Peer Dependency Ranges](#peer-dependency-ranges)
- [Output Formats](#output-formats)
- [Examples](#examples)

## Quick Start

```bash
# 1. Fetch, fast-forward what's behind, rebase what diverged where it's safe, push what's ahead (repos off their branch or dirty are yours to move)
repos sync

# 2. Validate: the dependency analysis, the plan, and the CI check (writes nothing in git)
gro task src/tasks/gitops_validate.task.ts

# 3. Review the waves the release will publish in
gro task src/tasks/gitops_plan.task.ts

# 4. Preview the first step (commits nothing)
gro task src/tasks/gitops_release.task.ts

# 5. Step the release: rewrite released dependencies, name the wave to publish
gro task src/tasks/gitops_release.task.ts --wetrun

# 6. Publish the named wave yourself, inside one 2FA window, then step again
gro task src/tasks/gitops_release.task.ts --wetrun --wait
```

## The Release Step

A release publishes in **waves**: a wave's packages depend directly
only on earlier waves, never on each other, so they publish together.
Publishing is yours —
`gro publish` in each repo the step names, inside one npm 2FA window — and the
tool does the rest between waves. Each `gro task src/tasks/gitops_release.task.ts` derives where the
release stands from what it observes, so it keeps no state between steps and
is safe to run any time:

1. **Observe.** It fetches the registry's owned repos that aren't pinned
   (`repos status --fetch`, which moves only remote-tracking refs), takes the
   `[repos]` entries that aren't archived, leaves out any with neither a
   `package.json` nor a `Cargo.toml` and says which, loads each `package.json` and its
   changesets, and asks the registry (`npm view`) whether each publishable
   package's current version is out.
2. **Plan.** It plans the rest of the release from that (see
   [The Plan](#the-plan)).
3. **Rewrite.** For each dependency that is **released** — nothing left to
   publish, and the registry shows its current version — it moves the ranges
   of every dependent that still trails it, one commit per dependent
   (`update dependencies: <name> <version>`), its `package-lock.json` brought
   in line by `npm install --package-lock-only` in the same commit, so the
   commit passes `npm ci` and `gro publish`'s install check. A dependent that
   republishes gets its auto-changeset in that commit too, when a prod/peer range
   moved. Only under `--wetrun`; without it the step says what it would write and
   commits nothing.
4. **Name the wave.** It prints the commands for the packages to publish now —
   the plan's first wave, less any held — with a line that runs them all, and
   the later waves as a forecast.

So the loop is: step, publish the wave, step again. A wave's versions take
minutes to show on the registry; a step before then reports them as
**awaiting the registry** and holds their dependents. `--wait` waits them out
(polling, up to `--max_wait`, 10 minutes by default) and then reads the state
again.

Each package lands in one state per step:

| State | Meaning | What the step does |
| --- | --- | --- |
| released | nothing to publish; the registry shows its current version | rewrites dependents still trailing it |
| pending | changesets, or a dependency forces a bump | publishes in its wave |
| awaiting the registry | its current version isn't on the registry yet, with no bump from its changesets: still propagating, or a publish that failed — a first publish too, when another package in the registry depends on it for prod or peer (npm answers E404 until it shows) | holds its dependents; `--wait` waits |
| never published | the registry doesn't show the package at all, it has no bump from its changesets, and nothing in the registry depends on it for prod or peer | an update-only leaf like a private package: its own ranges move, and no range moves for it — mark it `private` if it never will publish |

The step holds a rewrite or a publish in a repo that isn't ready (see
[Readiness](#readiness)), naming why, along with what depends on it, and
carries on with the others.

The printed command is plain `gro publish` (naming `--branch` when the
registry entry follows a branch other than `main`): gro checks out the branch,
pulls, installs (healing npm's stale-cache ETARGET when a just-published
version isn't visible yet), runs `gro check` against the rewritten ranges,
builds, publishes, and pushes the release commit and tag — which carries the
step's rewrite commits with it.

A step changes no version and publishes nothing. It reaches the network for
the fetch, for `npm view`, and under `--wetrun` for the lockfile updates.
`npm view` reads the registry npm's own config names.
When npm can't answer for a package, the step stops before writing anything,
so an outage never reads as unpublished.

## Changeset Semantics

Packages can publish in four distinct scenarios:

### 1. Explicit Changesets (Normal Publishing)

- Package has `.changeset/*.md` files
- Dependency updates don't require higher bump
- Behavior: Published with version bump from changesets
- Reported as: "Version Changes (from changesets)"

### 2. Explicit Changesets with Bump Escalation

- Package has `.changeset/*.md` files specifying bump type
- BUT dependency updates require a HIGHER bump
- Behavior: Published with escalated bump (e.g., `patch` → `minor` for breaking
  dep)
- Reported as: "Version Changes (bump escalation)"
- Example: You write `patch` changeset, but `gro` (breaking) forces `minor`

### 3. Auto-Generated Changesets

- Package has NO `.changeset/*.md` files
- BUT has production/peer dependency updates
- Behavior: Changeset auto-generated by the step that rewrites its ranges, package republished
- Reported as: "Version Changes (auto-generated)"
- Example: `gro` publishes → `fuz` depends on `gro` → auto-changeset for `fuz`
- One file per dependent, `.changeset/dependency-updates.md`: each rewrite
  merges into it (its first `from`, its latest `to`, the bump recomputed), so
  the release notes carry one entry listing every dependency that moved
- A package with changesets of its own gets the same file beside them when a
  prod/peer dependency is released

### 4. No Changes to Publish

- Package has NO `.changeset/*.md` files
- Package has NO production/peer dependency updates
- Behavior: Skipped (not published)
- Reported as: "Nothing to publish", the plan's `no_changes` package list
  (not a warning) — a package there may still take dependency-only updates
- This is normal: Only packages with changes should publish

A package with changeset files that yield no bump for it — none parses, or
none that parses names it — takes no bump from them — it publishes only as an
auto-generated change if a dependency update requires one — and the plan warns,
naming the repo and why. The release step checks its current version on the
registry as if it had no changesets.

### Dependency Update Behavior

A range moves when its dependency's version after the release is newer than
the range's base version. A range already naming it, or staged ahead of it, is
left alone. When either version isn't `x.y.z` (a prerelease, `^2`,
`>=1.0.0 <2`), the range moves whenever they differ, backward included.

- **Production/peer deps**: Package must republish (triggers auto-changeset if
  needed)
- **Dev deps**: Package.json updated, NO republish (dev-only changes)

Every lagging range counts, not just ones a release in progress moves: the
first step over a workspace rewrites each prod/peer range behind its
dependency's current version — `>=` floors included — and auto-bumps the
dependent. Protocol ranges (`file:`, `workspace:`, `npm:` aliases) never move.

An exact pin never moves either: a range that is one whole version with no
operator, like `0.6.0`. A pin says the dependency is upgraded by hand, so the
plan leaves it, names it in a note with the version the release leaves its
dependency at, if that differs from the pin, and gives the dependent no bump
for it. `=0.6.0`, `1.x` and `1.2` aren't pins.

Whether a move is **breaking** is measured from the range's base version, not
just from the dependency's own release: a dependent naming `^0.54.0` whose
dependency goes `0.55.0 → 0.55.1` skips a breaking minor, so it takes the
bump that requires. This is what makes a range that lagged — a cascade stopped
partway, or a release made by hand — come out right. When either version isn't
`x.y.z`, as with a `*` range, the dependency's own release decides.

When a package appears in both production/peer and dev dependencies,
production/peer takes priority for dependency graph calculations. A rewrite
moves each prod, peer, and dev range on the dependency that is due by the rules
above, each keeping its own prefix (`>=0.79.0` beside `^0.79.0`), in one commit;
an exact pin in one of the sections stays. A range with no prefix that isn't a
pin, like `1.x`, takes `--range_strategy`'s (`^` by default), and `*` always
takes `^`. The plan's diffs show the ranges as they'll be written with the
default `--range_strategy`.

## The Plan

### `gro task src/tasks/gitops_plan.task.ts`

- **Offline prediction** of the whole release: the waves, the version changes,
  and the dependency rewrites
- Shows every publishing scenario: explicit changesets, bump escalation,
  auto-generated changesets, and no changes. A package whose changesets give it
  no bump, when no dependency update requires one, or a private one with a
  changeset, is in none of them: the warnings name it
- Asks no registry, so it counts every current version as released: a range
  trailing one shows as a rewrite (with the bump it implies), and nothing is
  awaiting the registry. `gro task src/tasks/gitops_release.task.ts` plans the same way from what the
  registry shows
- `--format json` carries `waves`, `no_changes` (package names) apart from
  `info` (informational sentences: excluded non-npm repos, dev dependency
  cycles, exact pins the release leaves at another version), and the registry
  fields `awaiting_registry` and `never_published`
- Read-only - moves no ref and writes nothing in git
- Reads each repo's `package.json` (name, version, dependencies) and its
  changesets, with no module analysis, so it needs no `node_modules` and
  writes no library cache
- Reads each repo's working tree **as-is** (whatever branch is checked out, even
  with uncommitted changes), and prints a readiness block naming each npm repo not
  at rest (see [Readiness](#readiness)), so a plan over a feature branch says
  so. Run `repos sync` beforehand so the plan reflects the canonical branches
  rather than your local checkout.

### Waves

```
Waves (each publishes together, after the ones above):
  1. @fuzdev/fuz_util
  2. @fuzdev/fuz_css, @fuzdev/gro, @fuzdev/mdz
  3. @fuzdev/fuz_app, @fuzdev/fuz_code
  4. @fuzdev/fuz_ui
```

A package's wave is one past the deepest wave among the packages it depends on
(prod/peer) that also publish; a dependency that doesn't publish doesn't
count. So a wave's packages never depend directly on each other, and the
waves are as few as the dependency chains allow. Within a wave, packages follow the
order of their registry keys. `gro task src/tasks/gitops_analyze.task.ts` shows the same grouping over every package, as
dependency levels.

## Readiness

A step commits rewrites in dependents and names packages to publish, so it
reads each npm repo's state from the fetch and holds a repo unless it's ready:

- on the branch its registry entry follows, clean (untracked files count), and
  with no rebase, merge, or other operation in progress
- that branch in sync with origin, as the fetch just saw it, or ahead of it —
  not behind or diverged — and the fetch didn't fail
- no other live Claude Code session working in its checkout, and busy
  detection able to vouch for every session
- nothing `repos status` leaves to a person (`needs_human`: origin drift, a
  branch with no upstream, …)

With `--wetrun` the step reads a dependent's state again, without fetching, just
before it rewrites it, and holds it, with its dependents' publishes, if it's no
longer ready.

The plan reads every repo as it sits, so one that isn't ready may hide a
changeset, and what it says of its package can't be trusted. Its dependents
are held with it: their rewrites to its version, and the publish of every
package depending on it for prod or peer, however deep. Their other
rewrites go ahead.

A held repo is named with what's wrong and the fix; the step never moves a
repo. `repos sync` fast-forwards what's behind and rebases a diverged registry
branch where that's safe ([when](repos.md#repos-sync)); the rest (switching
branch, committing, stashing, or discarding changes, finishing a rebase, any
other divergence) is yours.

A branch **ahead** of origin is ready: origin's tip is an ancestor, so the
plan misses nothing, and `gro publish`'s push is still a fast-forward that
carries those commits. The step's own rewrite commits leave a dependent ahead
this way; one that doesn't publish (a dev-only rewrite, a private or
never-published leaf) keeps them unpushed until `repos sync`, `repos push`, or
its next release.

The diagnostics (`gitops_plan`, `gitops_analyze`, `gitops_validate`) read the
same facts from local refs, without fetching, and print a readiness block as
warnings on stderr, naming each npm repo not at rest. They still run: a plan
over a feature branch is useful, it just isn't the release a step would make.

## Planning Algorithms

### One Pass in Dependency Order

The plan resolves the whole cascade in one pass over the prod/peer topological
order:

1. Each package's version after the release is its predicted one when it
   publishes, its current one otherwise.
2. Reaching a package, every dependency it has (prod/peer) is already settled,
   so its ranges' updates — and whether each is breaking — are final.
3. Its version change follows: its changesets' bump, escalated when its
   dependency updates require more, or an auto-changeset bump when it has no
   changesets and an update requires one.
4. After the pass, the dev-dependency updates are computed against the final
   versions, and the packages that publish are grouped into waves.

Production cycles are errors, so the order always exists when the plan has no
errors, and the pass needs no iteration.

### Cycle Detection Strategy

The order is a topological sort on prod/peer dependencies only, so dependencies
publish before dependents:

- **Production/peer cycles** block publishing: a plan error, resolved by moving
  one dependency to `devDependencies` or restructuring
- **Dev cycles** are allowed and normal, reported as info and not a warning,
  such as shared test utilities

## Private Packages

Packages with `"private": true` in package.json never publish:

- Excluded from the plan's version changes and waves — no publish, bump
  escalation, or auto-changeset
- A private package depending on a released one is updated as a leaf: its
  dependency ranges are rewritten and committed without a changeset (it won't
  republish)
- A private package carrying its own changeset is flagged in the plan's warnings,
  since that changeset can't be published
- Dependents can still publish normally
- A private `package.json` may leave out `name` and `version`: the repo then goes
  by its registry key, at `0.0.0`
- A repo the registry declares private is private here whatever its
  `package.json` says: it's never named to publish, and npm is never asked
  about it
- Use for internal tools, test utilities, dev-only packages, and sites

## Peer Dependency Ranges

For packages you control, use `>=` instead of `^` for peer dependencies, and
keep `^` for third-party ones:

```json
"peerDependencies": {
  "@my/core": ">=0.38.0",
  "svelte": "^5"
}
```

- `^0.37.0` means `>=0.37.0 <0.38.0` in 0.x semver, so it excludes the next
  minor. When you publish `@my/core@0.38.0`, a package that still names
  `^0.37.0` as its peer conflicts with it, and one that names `>=0.37.0`
  doesn't. So publishing in sequence hits no npm peer resolution conflict, and
  needs no `--legacy-peer-deps`.
- You don't control when a third-party package makes a breaking change, so `^`
  protects your users from an incompatible one.

A rewrite keeps a range's prefix: `>=0.38.0` becomes `>=0.39.0`, and `^1.0.0`
becomes `^1.1.0`.

## Output Formats

Save analysis or plans to files for review:

```bash
gro task src/tasks/gitops_analyze.task.ts --format json --outfile analysis.json
gro task src/tasks/gitops_plan.task.ts --format markdown --outfile plan.md
```

Without `--outfile`, a `--format json` or `markdown` report goes to stdout, and
so do `gitops_run --format json`'s results, with everything meant for a person
on stderr. Gro's own lines before the task still lead stdout, so use `--outfile`
for a file holding the document alone, or
[skip them](troubleshooting.md#extra-lines-before-the-json-on-stdout) when
piping.

## Examples

### Publishing a single package with changesets

```bash
# Create a changeset for your package
cd ../my-package
gro changeset
# Follow prompts to describe changes
git add .changeset
git commit -m "add changeset"  # the step holds a repo with uncommitted changes
cd -  # back to the project with the gitops tasks

# See what the step would do
gro task src/tasks/gitops_release.task.ts
# Publish now (one 2FA window):
#   cd ../my-package && gro publish

(cd ../my-package && gro publish)

# Rewrite its dependents once it shows on the registry, and name the next wave
gro task src/tasks/gitops_release.task.ts --wetrun --wait
```

### Publishing a cascade

```bash
# You have changesets in @my/core; @my/ui depends on @my/core

gro task src/tasks/gitops_plan.task.ts
# Waves (each publishes together, after the ones above):
#   1. @my/core
#   2. @my/ui
#   [1/2] @my/core: 1.0.0 → 2.0.0 (major) BREAKING
#   [2/2] @my/ui: 1.5.0 → 2.0.0 (major) [auto-changeset] BREAKING
#         triggered by: @my/core (BREAKING)

gro task src/tasks/gitops_release.task.ts --wetrun   # names @my/core
# publish @my/core
gro task src/tasks/gitops_release.task.ts --wetrun --wait   # rewrites @my/ui with its changeset, names it
# publish @my/ui
gro task src/tasks/gitops_release.task.ts --wetrun --wait   # nothing to release
```

### Picking up a release

```bash
# A wave went out, but the step after it never ran — or a package was published by hand
gro task src/tasks/gitops_release.task.ts --wetrun
# The registry shows the released versions, so the dependents still trailing
# them are rewritten (with their auto-changesets), and the next wave is named.
```

### Bump escalation

```bash
# You created a patch changeset for @my/app
# But @my/core (dependency) has a breaking change

gro task src/tasks/gitops_plan.task.ts
# Output:
#   [1/2] @my/core: 1.0.0 → 2.0.0 (major) BREAKING
#   [2/2] @my/app: 2.0.0 → 3.0.0 (major) [patch → major] BREAKING
#         changesets specify patch, dependencies require major

# The step that rewrites @my/app's range writes the auto-changeset at major
# beside your patch one, so `gro publish` releases 3.0.0
```
