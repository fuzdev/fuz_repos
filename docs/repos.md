# The `repos` tool

`repos` reports and converges the git state of every repo a `repos.toml`
registry declares, and is the gateway agents push through. It lives in this
repo as the `crates/fuz_repos` crate (a library plus the `repos` binary), a
Cargo workspace beside the SvelteKit app; gro never invokes cargo.

What it may write, what it never does, and how it divides the work with the
TS tasks and gro: [CLAUDE.md](../CLAUDE.md#scope-and-boundaries). This doc is
the per-command reference.

## Table of Contents

- [Install](#install)
- [Commands](#commands)
- [Finding the registry](#finding-the-registry)
- [The registry file](#the-registry-file)
- [`repos status`](#repos-status)
- [At rest](#at-rest)
- [`repos status --brief`](#repos-status---brief)
- [Fetching](#fetching)
- [Busy detection](#busy-detection)
- [`repos sync`](#repos-sync)
- [`repos push`, the gateway](#repos-push-the-gateway)
- [Third-party references](#third-party-references)
- [Cloning missing entries](#cloning-missing-entries)
- [Exit codes](#exit-codes)
- [Versions](#versions)
- [Testing](#testing)

## Install

```bash
cargo install --path crates/fuz_repos --locked # install the `repos` binary
```

`rust-toolchain.toml` pins the toolchain, which rustup fetches on the first
build. Git must be 2.44 or newer. That's the oldest with `GIT_NO_LAZY_FETCH`,
which keeps a local `status` on a partial clone off the network, and with
`git replay`, which a rebase runs.

The tool is Unix-only. Busy detection reads `/proc`, so it works on Linux
alone. Elsewhere, with any session recorded, it fails closed.

## Commands

```bash
repos status                 # git state of every repos.toml entry, local refs only, plus unregistered clones
repos status gro .           # narrow to targets: a key, a dir name, or a path inside a checkout (each names its entry); a named reference previews its refresh
repos status --verbose       # plus stash counts, unscoped sessions, each dirty worktree's own uncommitted item, and a block per entry and unregistered dir
repos status --json          # the versioned report
NO_COLOR=1 repos status      # text lists each group's items one to a line; color only on a terminal without NO_COLOR
repos status --fetch         # fetch owned entries (and references asked for) from origin first (writes remote-tracking refs), and check private repos
repos status --references    # preview refreshing every third-party reference, as sync --references would (no targets with it)
repos status --jobs 4 --timings # parallelism (default 16), and per-phase timings on stderr
repos status --brief [<path>] # one line on the checkout holding the path (default: the cwd), or nothing — a SessionStart hook's nudge
repos sync                   # fetch as status --fetch does, plus the tags a plain git fetch would bring, then fast-forward, move, rebase, push, and clone what's safe; report outcomes
repos sync gro --json        # narrowed to targets; --json prints the versioned outcome report
repos sync --verbose         # plus stash counts, unscoped sessions, each dirty worktree's own uncommitted item, the names of the tags created, and a block per entry: the state sync acted on
repos sync --jobs 4 --timings # as under status; push takes both too
repos sync typescript prettier # a named third-party reference is refreshed: fetched over HTTPS, then ff'd or moved where clean
repos sync --references      # refresh every third-party reference too (never a pin); alone — with targets it's a usage error
repos push                   # the gateway: fetch, then push the branch checked out here as a fast-forward of what was fetched, rebasing a diverged registry branch first; exit 1 unless it ends in sync
repos push app ../wt --json  # targets: a key or dir name (the entry's own checkout), or a path (the checkout holding it); --json prints the versioned outcome report
repos push --new-branch      # the user's (refused under CLAUDECODE): create the branch on origin when it has no upstream there, and track it as git push -u does
repos push --lfs-uploaded    # push a branch held for the Git LFS pointers it would send, once git lfs push origin <branch> has uploaded their objects
repos --version              # the crate version, the commit the binary was built from, and each --json document's format version
repos --registry <file> --root <dir> status # a registry kept outside the workspace
```

## Finding the registry

Unless `--registry` names it, `repos` finds its registry by walking up from the
cwd (its physical path) to the first `repos.toml`. When that walk finds none and
the cwd is in a linked worktree, it walks up again from the repo's main
checkout.

The **workspace root** is the directory that entry dirs resolve against. It
depends on where the registry was found:

- **outside any checkout** — the root is the directory holding the `repos.toml`
  as found. When that file is a symlink, its target's directory doesn't matter
- **inside a checkout** — the root is the nearest directory above that checkout
  whose `repos.toml` is the same file. When there is none, the root is the
  directory holding the registry, and the checks below may refuse it

The checkout is the nearest directory at or above the registry whose `.git` is
a directory or a regular file, by `lstat`. A `.git` that is a symlink, or any
other kind of file, makes no checkout and is passed over. Discovery never runs
git through a symlinked `.git`. Two `repos.toml` paths are the same file when
they have the same device and inode, followed through symlinks. One that can't
be looked up (a dangling link, say) is passed over.

So you can keep the registry in one of the workspace's own repos, with a
symlink to it at the workspace root. From inside that repo, the root is still
the symlink's directory. The same holds from the repo's linked worktrees: each
has its own committed copy of the registry, and the main checkout's copy is
read in its place.

The nearest match is taken, so the innermost workspace wins:

- a stray link further out never captures it
- a link inside the repo doesn't root it
- a different registry above it neither roots it nor stops the search

**Refused roots.** A root found by walking up is refused, exit `2`, in two
cases:

- `root_in_entry` — the root is in a checkout whose `origin` names one of the
  registry's entries, as when there's no link at the workspace root yet. Rooted
  there, a sync would clone the fleet into that checkout
- `root_git_symlink` — the root's own `.git` is a symlink, or a symlinked
  `.git` further up kept the walk from reaching a link to the same registry
  above it

Any other symlinked `.git` above the root, such as a dotfiles repo's at
`$HOME`, is passed over, and the command runs.

**The gap left.** One bad root still runs: a registry in a subdirectory of a
repo whose `.git` is a symlink, with no link to the registry above that repo.
From inside that subdirectory, a sync clones into the checkout. Without running
git through the symlink, the tool can't tell this from a workspace under a
dotfiles `$HOME`. The rustdoc of `discover.rs` has the cases.

**Naming the root.** `--registry <file>` skips the search, and the root is that
file's directory unless `--root <dir>` names it. With `--root` alone, the
registry is still found by walking up. Either flag skips the checks for a
refused root.

## The registry file

```toml
owners = ["me"] # accounts whose repos the tool may write to

[repos.app]
url = "https://github.com/me/app"
visibility = "public"
purpose = "what it is, in a line"

[references.lib]
url = "https://github.com/them/lib"
purpose = "why it's here"
shallow = true
```

`[repos.<key>]` holds owned repos: the account in its `url` must be in `owners`.
`[references.<key>]` holds checkouts kept to read: third-party clones, which are
read-only, and owned forks. Write authority comes from `owners` alone. A `url` is
`https://<host>/<account>/<name>`; owned repos are cloned and pushed over SSH all
the same.

- both tables: `url` and `purpose` (required), `dir` (default: the `url`'s last
  segment), `upstream` (what a fork forked; never fetched), and `branch` (the
  branch the entry follows: `main` by default for a repo, none for a reference)
- repos: `visibility` (required, `public` or `private`), `ci` (default: true when
  public), `archived` (never pushed), and `requires` and `consults` (keys of the
  other entries it needs, or is read against)
- references: `pinned` (cloned when missing, then never fetched, moved, or
  pushed), `shallow` (cloned with `--depth 1`), and `sparse` (the one subtree to
  check out)

Parsing is strict. Each of these is an error:

- an unknown field
- an entry whose `dir` isn't one plain name
- two entries with one dir
- a key in both tables, or a key that is another entry's dir
- a reference with an `upstream` whose own `url` isn't owned
- a `requires` or `consults` target that names no entry, names the repo itself,
  or is in both lists

A file that doesn't parse reports its first error. Once it parses, every broken
rule is reported at once. Either way it exits `2`. The rustdoc of `registry.rs`
has the details.

## `repos status`

`repos status` reports, grouped by what to do next:

- every registry entry's branches and their relation to origin
- uncommitted work in each checkout, linked worktrees included
- what needs a human
- which checkouts another live Claude Code session is working in
- the clones at the workspace root that the registry doesn't name

It reads local refs alone, and `--fetch` refreshes them first (see
[Fetching](#fetching)). Without `--fetch` it writes nothing: optional locks are
off (`GIT_OPTIONAL_LOCKS=0`), and so is lazy fetching.

The text's groups print in this order, each only when it has something:

- `visibility` — a repo declared private that anyone can read, checked only on a
  run that fetches
- `failed` — a probe, a fetch, or a visibility check that failed, busy detection
  unavailable, and in sync's report a push, a clone, or another action that failed
- `needs human` — what sync leaves to a person, a diverged branch it doesn't
  rebase among them
- `origin drift` — an `origin` that isn't the registry's repo, and how to fix it
- `sync would` — what `repos sync` would do: `refresh` (a
  [reference](#third-party-references)), `push`, `ff`, `move`, `rebase` (a
  diverged registry branch: see [`repos sync`](#repos-sync)), `clone`. In sync's
  own report it's `synced`, what it did
- `held` — what it would do but for a hold
- `local-only` — branches with commits on no remote that sync never pushes
- `uncommitted` — dirty checkouts
- `cleanup` — branches likely merged (each with its worktree, when that can go
  too), and worktrees whose dir is gone. Each says what to do about it, or what
  removing it would discard. The tool removes none of them
- `unregistered` — dirs directly under the workspace root that hold a checkout
  no entry names: a clone, a worktree, one moved by hand (with the repair, when
  it's safe), or one whose git dir is gone or is another checkout's. Any clone a
  sync didn't finish is here too. The group is left out when the run names
  targets
- `stashes`, and `unscoped` (live sessions in no entry's checkout) — under
  `--verbose` alone

The other entries are only counted, at the start of the last line
([At rest](#at-rest) says how).

**How fresh the remote view is.** An entry's `fetched_at` is the time of the
newest non-empty `FETCH_HEAD` across the repo's git dirs. The footer's oldest
fetch and its `never` count come from it.

- A fresh clone writes no `FETCH_HEAD`. A repo with none at all is dated by the
  `clone: from` entry git writes as the first line of its `logs/HEAD`. There's no
  such entry for a clone of an empty repo, or for one whose refs are in the
  reftable format, so both read as never fetched.
- An empty `FETCH_HEAD` doesn't count: the last fetch in that git dir failed, or
  found an empty remote. When every `FETCH_HEAD` is empty, the repo reads as
  never fetched, even when it has a clone entry.

**Uncommitted work.** In the default view, each entry's `uncommitted` item
starts with the total for its primary checkout. Then it names the entry's other
dirty worktree, or, when there are several, gives their count and summed dirt.
`--verbose` lists every dirty checkout with its dirt by kind.

## At rest

Each entry's `at_rest` in the `--json` report says whether its own checkout
(the primary, `checkouts[0]`) sits where the registry puts it. It's decided
with the verdicts, so a consumer reads readiness instead of re-deriving it from
the checkout and its branches:

- `on_branch` — HEAD is on the branch the entry follows (its `branch`). It's
  `false` when HEAD is detached or on another branch, and `null` when the entry
  follows none (a reference declaring no `branch`)
- `clean` — nothing staged, unstaged, untracked, or conflicted
- `idle` — no operation in progress
- `followed` — the followed branch's relation to origin, as its entry in
  `branches` carries it. It's `null` when the entry follows no branch, when it
  has no local branch of that name, and when the entry is a third-party
  reference the run doesn't refresh. That last kind is never compared against a
  remote, which is why its branches with local work read `untracked`

`at_rest` itself is `null` exactly when `checkouts` is empty: the entry is
missing or not a repo, or its probe failed (`probe_error`). A pinned entry's
facts are decided as any entry's are, and that it's pinned is a field of its
own.

A consumer deciding readiness should check `followed` too. A followed branch
with no commit yet reads `on_branch` true, clean, idle, and `followed` `null`.
Unless the entry is pinned, a `default_branch_missing` reason is beside it.

Two things `at_rest` doesn't say:

- **live sessions** — those are in `checkouts[0].busy`
- **how fresh `followed` is** — it's as fresh as the remote-tracking refs, as
  `branches` is. Its age is `fetched_at`, and it's stale after a failed
  `--fetch`

The gitops tasks read readiness from these facts:

- `gro task src/tasks/gitops_release.task.ts` holds a rewrite or publish in a
  repo not at rest, unless its branch is only ahead of origin (see
  [Publishing](publishing.md#readiness))
- `gro task src/tasks/gitops_sync.task.ts` refuses a repo off its branch, dirty,
  or mid-operation (see [Troubleshooting](troubleshooting.md))
- the diagnostics list the repos not at rest

The text summary's `clean · on branches · pinned` counts cover only the entries
that no group lists (`stashes` aside). Pinned entries are counted first, then
those whose `on_branch` says they're on another branch, and the rest are
`clean`.

**Failed probes.** A failed probe's `probe_error` is an object with a `message`
for display, which the text output prints, and a `kind`:

- `path_unreadable`, `non_utf8_path` — the entry's path couldn't be looked up,
  or isn't UTF-8
- `config_unreadable`, `fetch_url_unreadable`, `push_urls_unreadable` — that
  read failed, however it failed
- `git_not_run`, `git_timed_out`, `git_failed`, `unexpected_output` — another
  git call couldn't start, timed out, failed, or printed what the probe can't
  read

**Unread HEADs.** An unprobed worktree's HEAD, or an unlisted git dir's, is
`null` when it can't be read. A readable one is `branch` or `detached`, as a
probed checkout's is.

## `repos status --brief`

`repos status --brief [<path>]` is a nudge for a new session. A user-scope
`SessionStart` hook runs it as `repos status --brief "$CLAUDE_PROJECT_DIR"`, and
its stdout lands in the session's context. So it prints nothing unless the
checkout holding the path has something that session should know. When it does, it
prints one plain line, `repos: <key> — …`, naming in order:

1. the other live sessions working in that checkout itself, placed there by
   where they are or by the lock Claude Code put on it for them. A session
   elsewhere in the repo isn't named, though sync still counts it busy in the
   `.claude/worktrees/` checkouts, for the subagents it may have there
2. an operation in progress there
3. its branch behind or diverged from its origin upstream, with how long ago
   the repo was fetched
4. its branch ahead of that upstream (unpushed)

Behind and ahead are said only for an owned entry that isn't pinned. Dirt is
never said, since the session sees its own working tree.

It probes that entry alone, from local refs: it doesn't fetch, scan for
unregistered clones, or write anything. It finds the registry by walking up
from the path (its physical path) instead of the cwd. The caller is left out of
the sessions as anywhere, through `CLAUDE_PID`, which Claude Code sets for its
hooks too. With busy detection unavailable, it says nothing of sessions.

It never fails its hook. It exits `0` in silence when there's no registry, the
root is refused, git is missing, the probe fails, or the path is in no entry
(the workspace root, an unregistered clone, or outside the workspace). Only a
flag it can't take (`--json`, `--fetch`, `--verbose`, `--references`) or a
second path is a usage error, exit `2`.

## Fetching

`status --fetch` fetches from origin before probing. It covers owned entries
that aren't pinned, and the references the run refreshes. `sync` and `push` run
the same fetch first, and `sync`'s also follows tags.

**Tags.** `sync`'s fetch of an owned entry, not pinned and not shallow, follows
tags as a plain `git fetch` does. It creates each tag that origin has on a
commit the repo then holds, when no local tag has that name. Those are the
release tags a `gro publish` on another machine pushed.

- It never moves a local tag. One that differs from origin's stays as it is,
  unreported.
- It never deletes a tag, whatever `fetch.pruneTags` says.
- A repo whose `remote.origin.tagOpt` is set gets none. `--no-tags` asks for
  none, and `--tags` would fetch every tag and fail the whole fetch on one that
  differs locally.

The sync report's `tags` names the tags it created, and the text summary counts
them (`tag app +2`, named under `--verbose`). `status --fetch` and `push` fetch
no tags, and third-party references get none. What a clone takes is under
[Cloning missing entries](#cloning-missing-entries).

**Failures.** Each failed fetch gets a kind (`ref_gone`, `unreachable`,
`repo_not_found`, `timed_out`, …, else `failed` with git's line).

**Visibility.** Every run that fetches (`status --fetch`, `sync`, `push`) also
checks each `[repos]` entry it covers that is declared private. It runs an
anonymous `git ls-remote` of the entry's HTTPS URL, with no credential in reach.
If that can read the repo, the repo leaked, and it's printed first, as
`visibility`.

**What it writes.** The fetch writes remote-tracking refs, the objects behind
them, `FETCH_HEAD`, and a shallow boundary. Whatever the repo's config says, it
writes nothing else: no submodule, no commit-graph, and no tag except those
`sync`'s fetch follows.

**What isn't fetched.** An entry isn't fetched when a refspec of its origin
could write outside `refs/remotes/origin/`, or when another remote's could
write inside it. Neither is an owned entry whose fetch wouldn't reach the
registry's repo, since it would bring in another repo's history. That's judged
by the URL git resolves, with `insteadOf` applied:

- an origin set to another URL isn't fetched, and its origin-drift line says so
- an origin set to the registry's URL that a rewrite sends elsewhere isn't
  fetched. It's a needs-human `fetch_url_mismatch`, naming the rewrite
- an origin spelled otherwise that a rewrite sends to the registry's repo (an
  alias, `gh:me/app`) is fetched, and its origin drift still holds the rest

**URLs.** Origin URLs are redacted wherever they're shown. Registry URLs are
strict: a plain DNS host, with no userinfo or port.

An origin or push URL is read the way git connects for it. The host runs to the
first `/` after `scheme://`, or to the first `:` in scp-like `user@host:path`.
The URL names the registry's repo when that host is the registry's, with no
port, and the path on it is `<account>/<name>`. Case is folded, and a `.git` or
trailing `/` is dropped. A URL with any of these never matches:

- an `@` past the host
- an escape, which git decodes before it splits the URL
- a bracket anywhere, which git unwraps into the host
- a user with anything but ASCII letters, digits, and `._+-`
- an IP literal as the host

The details live in the rustdoc of `remote.rs` and `probe.rs`, and of the
`fuz_git` crate's `url.rs`.

## Busy detection

A checkout is **busy** when another live Claude Code session works in it, or
when a session's subagents may be working in it, the caller's included. A busy
checkout holds every action on the branch it has checked out, pushes included.

**What it reads.** Busy detection reads the live Claude Code sessions recorded
under `$CLAUDE_CONFIG_DIR` and `~/.claude`: the `sessions/<pid>.json` files and
the workers in the daemon's roster. A record counts as live only when its start
time matches `/proc/<pid>/stat`'s.

**Where a session works.** A session has up to three places:

- its recorded cwd, Claude Code's `originalCwd`, which entering or exiting a
  worktree rewrites
- a roster worker's `worktreePath`
- its process's current cwd (`/proc/<pid>/cwd`)

From those places, it marks busy:

- the checkout each place sits in
- the checkout whose git dir is named by the nearest `.git` above each place. A
  worktree moved or copied by hand is then busy wherever its files are
- every checkout under `.claude/worktrees/` in the repo's main checkout. Claude
  Code puts subagent worktrees there, and their sessions keep the parent's cwd.
  For a bare or `--separate-git-dir` repo, the common dir's
  `.claude/worktrees/` counts too, and for a moved worktree, its own

It also marks every checkout whose lock names it. Claude Code locks each
worktree it creates with the reason `claude <agent|session> <name> (pid <pid>
start <start>)`, which is matched against the session's pid and start time.

**The caller.** The caller is the session `CLAUDE_PID` names, and only when
that process is an ancestor of `repos`. It doesn't hold its own work: its own
places and the checkout `repos` runs in aren't busy on its account.

Its other marks still hold: its repo's `.claude/worktrees/`, and the worktrees
whose lock names it. The caller's subagents run in its process, under its pid,
so those checkouts may be theirs. A subagent running `repos` from its own
worktree acts there, and its siblings' worktrees stay held.

To act on such a worktree's branch, run `repos` from inside the worktree. Once
its work is merged, you can remove the worktree instead. Claude Code locks it,
so run `git worktree unlock` on it first. The hold also ends when the session
does.

A `repos` detached from the session's process tree (`setsid`, or `nohup` with a
double fork) isn't recognized as the caller's, so the caller's own checkout
holds. Run it in the foreground or through the harness's background shell.

**What it can't see.**

- **Agent worktrees in a repo the session `cd`ed to.** Claude Code roots them at
  its tracked cwd. The Bash tool's `cd` moves that without moving the process or
  the session file, so such a worktree is caught by its lock alone.
- **Worktrees Claude Code doesn't lock**, such as a `WorktreeCreate` hook's or
  another tool's. They're caught through the session's places alone.
- **Work through `GIT_DIR` or `git -C`.** It's placed by the session's places
  alone.
- **A Claude process that writes no session file**, such as an agent-team
  teammate or a session started inside another's environment. It's invisible,
  and so are its locks. So is one under a `CLAUDE_CONFIG_DIR` the tool doesn't
  read.
- **A new lock format.** If Claude Code changes the lock reason's format, the
  lock signal drops silently.

**It fails closed.** When detection is unavailable, every action on a branch is
held, and that prints on the `failed` line. A missing entry is
[still cloned](#cloning-missing-entries). Any of these makes it unavailable:

- a live session the tool can't vouch for: its file won't parse, it's from
  another machine or pid namespace, there's no `/proc`, or a path of it can't
  be resolved
- a session file or dir the tool can't read
- a relative `CLAUDE_CONFIG_DIR` or `HOME`, or `HOME` unset

Some doubts hold only the branches they touch:

- a checkout whose path can't be resolved may be busy, so the branches checked
  out there are held. It shows as a `needs_human` reason
- a git dir that no worktree list names can still share the repo's refs (a
  hand-made `commondir`, or `git-new-workdir`). With a session in it, the
  branch its HEAD names is held, or every branch when that HEAD can't be read.
  It shows as a `needs_human` reason too
- a branch that git says is checked out in a worktree the probe didn't find is
  held

Sessions in no checkout hold nothing, and show only under `--verbose` and in
the JSON.

The details live in the rustdoc of `sessions.rs` (the reader) and `busy.rs`
(the scoping).

## `repos sync`

`repos sync` is `status --fetch` followed by acting on each branch's verdict.
Beyond the fetch, it writes:

- the branch it acts on, and the checkout that branch is on
- the commit objects a rebase replays
- the remote branch a push moves, and its remote-tracking ref
- new clones

**Re-checks.** The live sessions are read after the fetch, and again right
before each action. Each action also re-checks what it relies on right before
it runs, and checks after the fact what git can't refuse. When git refuses an
action, it's `failed`, exit `1`. So is a failed probe, and a fetch that failed
or that the tool refused to run.

**Fast-forwards.** A branch behind is fast-forwarded:

- **in place**, when no checkout has it. This is a confined `git fetch .` of the
  exact upstream commit, so git refuses anything but a fast-forward, and refuses
  a branch checked out anywhere
- **in its checkout**, with `merge --ff-only --no-overwrite-ignore`, and only
  when that checkout is still on the branch and clean

The merge moves whatever branch HEAD is on when git runs. If HEAD is switched
in the instant after sync read the checkout, the branch switched to may move
forward instead. The action then fails, naming what moved.

**Shallow moves.** A shallow branch with no local commits moves to the fetched
tip. In place, that's an `update-ref` compare-and-swap. In a clean checkout,
it's `switch -C --no-overwrite-ignore`.

**Pushes.** A branch ahead is pushed to its upstream's branch on the registry's
repo. The push runs only once all of these still hold:

- the branch reads as it was classified
- origin's push URL (`git remote get-url --push --all`, with `pushurl` and
  `pushInsteadOf` applied) is exactly one URL, the registry's repo over SSH
- the fetched tip is an ancestor of the commit, the same count behind it

It's a `git send-pack` of the commit classified, over SSH only, with no tags or
push options. It goes straight to the registry's SSH URL, never through
`origin`, so no `insteadOf`, `pushInsteadOf`, or `remote.<url>` config written
in the meantime can redirect it. It's under a lease on the fetched tip
(`--force-with-lease=<ref>:<fetched>`).

The lease is a compare-and-swap, never a force over unseen work. Git refuses
unless the remote's branch is exactly what the fetch saw, and the ancestor check
keeps the push a fast-forward.

Some branches ahead are left to a person or held:

- **an archived entry's** is `needs_human` (`archived_ahead`), since its host
  refuses writes. The entry is still fetched and fast-forwarded like any owned
  one
- **one whose upstream is `origin/HEAD`**, or is outside `refs/heads/`, is
  `needs_human`
- **any other push URL** holds the entry's pushes, and is a `needs_human`
  reason

A push can also stop at the remote:

- **The remote branch moved or was deleted since the fetch.** The lease fails
  and the push is `held`: rerun. A deleted branch then reads gone, so no push
  recreates it. Only the user's [`repos push --new-branch`](#--new-branch) can,
  and only while the branch has commits on no remote.
- **The lease passed, but the remote's own compare-and-swap refused the
  update.** Its message is `cannot lock ref '<ref>': is at <X> but expected
  <fetched>` or `…: unable to resolve reference '<ref>'`, or newer git's
  `incorrect old value provided` / `reference does not exist`. The push is
  `held` too, unless the remote's words put the ref at the very commit pushed.
  That reads as already there.
- **The remote refused it for its own reasons, or is unreachable.** It's
  `push_failed`, exit `1`.

After a push, the remote-tracking ref moves to the commit, by compare-and-swap
on the fetched tip, so `status` reads the branch in sync without a refetch. The
same happens when the commit was already there, pushed by another hand since the
fetch. This write is best effort. When a fetch moved the ref in the meantime,
the fetch's value stands. When git can't write the ref (a stale lock), the
outcome doesn't change, and the branch reads ahead until a fetch can write it.

**Rebases.** A registry branch diverged from origin's has local-only commits
here and new commits there, as when two machines commit to the same `main`. It's
rebased, then pushed as any branch ahead is. `status` shows it under
`sync would` as `rebase <key> +<ahead> −<behind>`. It predicts that from the
facts alone and never runs a replay, since it writes nothing. So
`sync would rebase` means sync would try.

Sync rebases a diverged branch only when all of these hold:

- it's the branch the registry names for the entry
- the entry is owned, and neither archived nor pinned
- its upstream is origin's branch of the same name
- the repo isn't a partial clone
- none of the commits it's ahead by is on a remote-tracking ref
- none of those commits is a merge, and none has a tag on it

Any other diverged branch stays `needs human`, by why:

- `diverged` — one of the first four rules it out: it isn't the registry's
  branch, its entry is archived or third-party, its upstream has another name on
  origin, or the repo is a partial clone. A diverged feature branch is as likely
  a local rebase waiting on a force-push, which the tool never makes
- `diverged_published` — a commit it's ahead by is on another remote branch (a
  pushed `feat`, merged into `main` here by fast-forward). A rebase would
  rewrite a commit a remote holds
- `diverged_merge` — a merge commit is among its local-only commits, which a
  replay doesn't carry
- `diverged_tagged` — one of them has a tag (a release whose push was refused,
  say). A rebase would leave the tag on a commit the branch no longer holds

A pinned entry is the exception, since its remote-tracking refs are stale by
design. A diverged branch there reads `local-only` when it has commits on no
remote, and otherwise isn't reported.

Whatever holds a fast-forward holds a rebase: a dirty checkout (untracked files
count), an unprobed worktree, the branch checked out in several checkouts, a
live session, busy detection unavailable, a reason that holds the whole entry
(an operation in progress, origin drift), or a failed fetch. So does whatever
holds a push: origin's push URL elsewhere, or the
[Git LFS pointers](#repos-push-the-gateway) it would send.

**The replay.** The rebase is
`git replay --onto <fetched tip> <fetched tip>..<branch>`, a merge made in
memory. It writes new commit objects, and no ref, index, or working tree, and it
runs no hook. Only commits on no remote are replayed, so nothing published is
rewritten.

- The new commits have the same changes, messages, authors, and author dates.
- The committer is whoever runs the tool, by the identity they configured. With
  no `user.name` and `user.email` (in config or the environment), the rebase
  fails, saying to set them. Git would otherwise guess from the login and host
  name.
- The new commits are unsigned, whatever `commit.gpgSign` says. On a host that
  requires signed commits, the push after a rebase is refused (`push_failed`),
  and refused again by later runs until you sign the commits.

Nothing is ever resolved. The replay takes no merge strategy option, `rerere`
is off, and no merge driver runs, neither the ones your config defines nor git's
built-in `union`. A path that a `merge=` attribute would have merged conflicts
like any other. Two things stop a rebase with nothing moved and no rebase left
in progress:

- **a conflict** — the branch stays `needs human`, reading `diverged +n −m,
  rebase conflicts`
- **a local commit whose change origin already has** (`<commit> is already
  upstream`) — the replay leaves it empty, and git keeps or drops an empty
  commit depending on its version. The tool makes neither choice

**The move.** Next, the checkout and the branch are read again, and the branch
moves to the replayed commits. In place, that's an `update-ref` compare-and-swap
on the commit replayed. In its clean checkout, it's the shallow move's
`switch -C --no-overwrite-ignore`, where git refuses to replace an ignored file
that the upstream now tracks (`failed`, nothing moved). The old commits stay in
the branch's reflog, which is written whatever `core.logAllRefUpdates` says.

Then the branch is pushed, with the push's own re-checks and lease: a
fast-forward of linear history, never a force. When the push is held or fails
(origin moved again since the fetch, or a ruleset refused it), the branch stays
rebased and ahead. The next run pushes it, or rebases it again.

**An agent's sync pushes and rebases as a person's does.** Under `CLAUDECODE`
(Claude Code's agent shells), nothing is held for being an agent's. Every branch
ahead or diverged that nothing else holds is pushed or rebased, including
commits that other, finished sessions made. Busy detection keeps it off the
checkouts live sessions work in.

**What it leaves.** Sync never:

- resolves a conflict, or merges anything but a fast-forward
- rewrites a commit a remote holds
- deletes a branch or prunes a worktree. Its fetch prunes only remote-tracking
  refs gone upstream
- touches a pin once it's cloned
- acts on a branch that's a symbolic ref

A branch whose upstream is gone reads as cleanup, to delete by hand. The branch
the entry follows is the exception: when its upstream is gone (the remote's
default renamed, say), it needs a person.

A failed fetch holds every action on that entry's branches, since its
remote-tracking refs weren't refreshed. A branch on HEAD in several checkouts
holds its fast-forward, move, or rebase, but not its push.

**Sync outcomes.** It exits `0` when the run acted or held as its report says,
and `1` when something failed: a fetch, a probe, an action git refused, or a
push that failed at the remote, a rebased branch's included. A hold is no
failure. Neither is a rebase its replay stopped (a conflict, or a commit already
upstream), since the branch is a person's, like any diverged branch left alone.

`--json` prints each branch's outcome, beside the entries as they were after the
fetch. That's the state sync acted on, not the state it left: a branch
`rebased`, `pushed`, or `fast_forwarded` still reads `diverged`, `ahead`, or
`behind` there. A rebase is one of:

- `rebased` — with `from`, `to`, `onto` (the fetched tip), and `push`: `pushed`,
  `already_there`, `held`, `push_failed`, or `failed`
- `rebase_refused` — with `why`: `conflicts`, or `already_upstream` with the
  `commit`

The rustdoc of `sync.rs` has the details.

## `repos push`, the gateway

`repos push` is what an agent runs instead of `git push`. It runs for an agent
as for a person, the rebase included, except that
[`--new-branch`](#--new-branch) is the user's.

**Targets.** Without targets, it pushes the branch checked out in the checkout
holding the cwd. A target is one of:

- a registry key or dir name, for the entry's own checkout
- a path, for the checkout holding it, a linked worktree's own included

A third-party reference or a pin is a usage error, whether it's a target or
holds the cwd.

**Pipeline.** For the targets' entries alone, it runs what sync runs before
acting: the same fetch, a re-probe, the live sessions read (the caller excluded
as [above](#busy-detection)), and classification. Then it acts on the branch
checked out at each target:

- a branch ahead is pushed through sync's own push, with the lease, the direct
  URL, the compare-and-swap, and every re-check right before
- a diverged branch goes through sync's own rebase, and then that push
- a branch behind is only reported, for `repos sync` to fast-forward

It never force-pushes, pushes a tag, fast-forwards or moves a local branch,
clones, or touches a branch other than the one checked out at a target.

**A diverged branch is rebased, then pushed**, when it's one [sync
rebases](#repos-sync). The rules, guards, and re-checks are the same, and so are
the reasons when it isn't. The checkout moved is the target's own, a linked
worktree's too. Beyond its fetch and the remote-tracking ref a push records,
`repos push` writes locally only what a rebase needs: the commit objects the
replay makes, that one branch, and the checkout it's on.

A rebase changes what you knew before the push:

- the branch's commits are new ones, so commit ids read before it are stale
- whatever was checked before it (tests, a build) was checked on the old base

The report says what moved. The text's `rebased` line says how many upstream
commits the branch now sits on, its new tip, and the tip replaced. The JSON's
`rebased` outcome carries `from`, `to`, and `onto`. When the push that follows
is held or fails (origin moved again since the fetch, or a ruleset refused it),
the branch stays rebased and ahead. The next `repos push` pushes it, or rebases
it again.

**Dirt matters only when the push must rebase.** A branch ahead pushes from a
dirty checkout, since a push moves refs alone. A diverged one is held
(`dirty_checkout`) by any uncommitted change in its checkout: staged, unstaged,
or untracked, as sync's rebase reads clean. Nothing has moved, so commit, or
`git stash -u`, then `repos push` again. A diverged branch checked out in
several checkouts is held too (`several_checkouts`).

**Git LFS pointers hold it.** `repos` runs no hook, so Git LFS's `pre-push`
upload never runs. A push is held when it would send a Git LFS pointer
(`lfs_objects`), and when its objects are too many, or too slow, to read for
pointers (`lfs_unscanned`). A rebase whose push would send one is held too, with
nothing moved, and so is a `--new-branch` creation. `sync` holds the same, and
`status` previews it.

To push the branch:

1. Upload the objects: `git lfs push origin <branch>` (Git LFS must be
   installed).
2. Run `repos push --lfs-uploaded` with the branch checked out. It lifts the Git
   LFS holds and no other, for an agent too. `sync` never lifts them.

Pointers are looked for among the objects the branch's commit reaches past
origin's remote-tracking refs. They're read from the objects alone, never from
`.gitattributes`. A pointer is a blob under 1024 bytes whose first non-blank
line is `version https://git-lfs.github.com/spec/v1` (or one of the two older
spec URLs Git LFS still reads), followed by an `oid` and a `size` line.

**What else holds it.** Whatever holds a push holds the rebase before it:

- `busy` — another live session, or a session's subagents, may be working in a
  checkout the branch is on
- `busy_unknown` — busy detection is unavailable, or can't rule a session out
  there
- `push_url` — origin's push URL isn't the registry's repo over SSH
- `fetch_failed` — the fetch failed or was refused
- `entry` — a reason holds the whole entry: origin drift, or an operation in
  progress in any of the repo's checkouts, among them
- `changed` — something moved since the run read it. Run it again

`fetch_failed` and `entry` hold even a branch that reads in sync, since its refs
may not be origin's.

Without `--new-branch`, a branch with no upstream configured reads `no_upstream`
even after a failed fetch, since that's its config and not the fetch's to say.

### `--new-branch`

A branch with no upstream on origin reads `no_upstream`. **Creating the remote
branch is the user's**, with `repos push --new-branch`. An agent's shell
(`CLAUDECODE`) is refused it, exit `2`.

Unless something holds it, the flag creates the branch in two cases:

- the branch has no upstream configured (`branch.<b>.merge` is unset)
- its upstream is origin's branch of the same name, which is gone, the branch
  has commits on no remote, and it isn't the branch the entry follows

Two things stop a creation, with nothing created:

- **origin already has a branch of its name, at another commit** —
  `remote_branch_exists`. It's never adopted, so set the upstream by hand
- **the fetch refspec leaves it out** — `needs_human` (`unmapped`), as for a
  branch whose configured upstream the refspec leaves out

With the flag, a branch in neither case ends one of these ways:

- **its upstream on origin is live**, whatever its name there — it's handled as
  without the flag
- **its same-named upstream is gone, and it has no commits on no remote** (it
  was merged, say) — `no_upstream`. Recreate it by hand only
- **it's the branch the entry follows, and its upstream is gone** —
  `no_upstream`, even with commits on no remote. The remote's default was
  renamed or deleted, so repoint the branch by hand
- **it tracks another remote**, or a differently named branch of origin's that
    is gone — `no_upstream`

The branch is created as `refs/heads/<b>` on the registry's repo, by the same
send-pack as any push. Its lease is that no such ref exists
(`--force-with-lease=<ref>:`), so a branch created there since the fetch is
held, never overwritten. Then, as `git push -u` does, it writes the
remote-tracking ref (by compare-and-swap on none). When the branch had no
upstream configured, it also sets `branch.<b>.remote` to `origin`, replacing any
value there, and `branch.<b>.merge`. The branch reads `created`.

When a run stops between creating the branch and setting its upstream, the next
`--new-branch` finishes it. The branch is on origin at the very commit, so the
lease reads it up to date, and the upstream is set.

### Push outcomes

`repos push` exits:

- `0` when every target's branch ends in sync with its upstream: pushed, rebased
  and pushed, created, or already there
- `1` when any didn't, as `git push` exits on a rejected ref:
  - held, behind, detached, or with no upstream
  - diverged and left to a person, or a rebase its replay stopped
  - rebased, but its push was held or failed
  - a remote branch in the way, a checkout not read, or a failed fetch or push
- `2` for usage: an unknown target, the cwd in no entry's checkout, a
  third-party or pinned target, or `--new-branch` in an agent's shell

So a rebase a conflict stopped exits `1` here, where `repos sync` exits `0` on
the same. Sync reports a branch left to a person, and a push reports a branch
that wasn't pushed.

`--json` prints its own versioned outcome report: one outcome per target
checkout, beside the targets' entries as they were after the fetch. That's the
state the push acted on, not the state it left: a branch `rebased` or `pushed`
still reads `diverged` or `ahead` there.

A rebase is `rebased` or `rebase_refused`, as in sync's report. The commits
replayed and the upstream commits under them are the branch's `diverged`
relation in the entry (`ahead`, `behind`).

A `no_upstream` outcome carries `why`, which is what `--new-branch` would make
of the branch: `creatable` (only without the flag, which creates it), `merged`,
`default_gone`, or `other_upstream`. The hint the text prints after it words
that reading. A branch the flag would create in an archived repo reads
`needs_human` (`archived_ahead`) with or without the flag.

The rustdoc of `push.rs` has the details.

### Agents push through `repos push`

The recommended Claude Code settings deny raw `git push` (a `Bash(git push:*)`
prefix rule, with `Bash(repos push --new-branch:*)` beside it) and allow
`Bash(repos:*)`, and agents are instructed to push with `repos push`. Permission
rules hold in every permission mode, but they match a command's prefix alone, so
a push spelled another way slips past them. They're guidance, not a boundary:
the host's own rules are the floor.

A push may rebase the branch first. The report's `rebased` line is an agent's
cue that it did, and [what that changes](#repos-push-the-gateway) is above.

## Third-party references

**Third-party references are like locked dependencies**: unless a run asks to
refresh them, they're left as they are. They aren't fetched, no branch is
compared against a remote, and only local work is reported.

A run asks by naming a reference as a target (a path inside a checkout names its
entry), or by passing `--references` for every one. `--references` takes no
targets: with them it's a usage error, exit `2`.

**Refresh.** A reference the run refreshes (its `refresh` verdict `act`) is
fetched from origin over HTTPS alone, with the same confined fetch. Each branch
is then fast-forwarded, or moved when shallow, as an owned one would be where
clean. It's never pushed, so a branch ahead is local-only work. One diverged, or
shallow with local commits, is left to a person.

`status` takes the same targets and `--references` to preview a refresh from
local refs, and fetches it under `--fetch`.

**What holds a refresh.** A reference isn't fetched when:

- **it's a pin** — named, it's refused (`refresh` held `pinned`), and
  `--references` passes it over
- **its `origin` isn't the registry's repo** (a fork, or no URL) — `refresh held
  (origin drift)`, held by `entry`. Its origin-drift line says the fix
- **its `origin` doesn't reach that repo over HTTPS**, as git resolves it with
  `insteadOf` applied: it's SSH, `http://`, or `git://`, or a rewrite sends it
  elsewhere — `refresh held (origin not HTTPS)`, held by `origin_not_https`. A
  needs-human line says the `set-url` fix or names the rewrite

**Partial clones.** A partial clone (a `sparse` reference, cloned
`--filter=blob:none`) lacks the blobs a new tip's checkout needs. A fast-forward
or move in its checkout fetches them on demand, writing objects and no ref.
Every other call keeps lazy fetching off.

That fetch is from origin alone, so it runs only when no other remote is a
promisor. It uses the one transport origin's URL names as git resolves it
(`insteadOf` applied): SSH or HTTPS, whoever owns the repo. An owned partial
clone whose origin resolves to neither is a needs-human `fetch_url_mismatch`.

Both are read again right before. The action is held (`changed`) if origin no
longer names the registry's repo over that transport, or if another promisor
appeared.

## Cloning missing entries

**Each missing entry is cloned**, in an agent's run too. It's cloned even when
busy detection can't vouch for every session, since a clone only creates a dir.

**The recipe.** Owned entries clone over SSH and third-party ones over HTTPS,
and each is allowed that transport alone. The clone is:

- on the entry's `branch` (`--branch`), else the remote's default
- `--depth 1` when `shallow`
- cone-mode sparse with `--filter=blob:none` when `sparse`. The path is checked
  when the registry is parsed: plain relative directory names, no globs
- without submodules, and with no hooks run

An owned entry, not pinned and not shallow, takes origin's tags as any clone
does. Those are the entries whose tags `sync`'s fetch follows. Any other clone
is `--no-tags`, and two things are corrected before it's placed:

- the `tagOpt` that `--no-tags` records is unset, so your own `git fetch` there
  follows tags
- the tags that a git 2.56 `--branch` clone fetches regardless are deleted

**Placement.** The clone is made in a temp dir beside the entry's, and moved
into place only when whole. The move claims the path first, so nothing there is
ever cloned over. A failure or timeout deletes the temp dir.

The temp dir is `.<dir>.repos-clone-<pid>-<nonce>`. The nonce is random per
process, so runs in separate pid namespaces never share one. The unregistered
scan names any it finds as an unfinished clone. A killed run left it, or a
running one is still using it, so remove it once no `repos sync` is running.

**What holds a clone.** Anything at the path that isn't a repo (a file, an empty
dir, a dangling symlink) makes the entry read as not a repo, never as missing,
so nothing is cloned. A missing entry's clone is held by:

- another live session working at or under the path
- another entry's gone worktree recorded at the path
- another entry with the same `url`, a `needs_human` reason. The missing dir may
  have been a worktree of that repo
- an unregistered dir at the root that already clones the repo, a `needs_human`
  reason. It's likely the entry's checkout under another name. Its origin names
  the repo, or a rename of it differing only in case and `-` against `_`. An
  origin that names it by an unrelated old name isn't caught

To find that last one, the unregistered scan runs before anything is cloned,
whenever the run includes a missing entry, named or not. That holds in `sync`
and in `status`. A run with targets doesn't report what the scan found.

**Read back.** The clone is read back in place: on its branch, tracking
origin's, and clean. Then it's reported `cloned`. When git's clone fails, it's
`clone_failed`, classified as a fetch failure is. Any other failure is `failed`,
and a clone that doesn't read back that way stays in place for you to look at.
Both exit `1`.

The rustdoc of `clone.rs` has the recipe.

## Exit codes

- `0` when the command ran. What the report says is data, not failure
- `1` for a runtime failure:
  - under `sync`, anything that failed: a probe, an action git refused, or a
    fetch, whether git failed or the tool refused one whose refspec it can't
    confine. A rebase a conflict stopped is not a failure (see
    [Sync outcomes](#repos-sync))
  - under `push`, any target whose branch didn't end in sync with its upstream,
    a rebase held or stopped by a conflict among them (see
    [Push outcomes](#push-outcomes))
  - under any command, a fatal I/O error
- `2` when the caller must change something: usage, a missing or invalid
  registry, git missing or too old, an unknown target, a `--root` that isn't a
  directory, a refused root (`root_in_entry`, `root_git_symlink`), or one of
  `push`'s usage cases

A fatal error prints `error: …` and `hint: …` on stderr. Under `--json` it also
prints one error document on stdout, in place of the report. A usage error
caught before the command runs prints text alone: an argument the parser
rejects, one that isn't UTF-8, or a flag `--brief` can't take.

## Versions

`repos --version` prints one line: the crate version, the commit the binary was
built from, and the version of each `--json` document it prints:

```
repos <crate> (<commit>[, dirty]) · formats: status <n>, sync <n>, push <n>
```

Each document carries its own version as `version`. The `sync` and `push`
documents embed a status report, which carries the status version, so their own
versions move with every status bump.

A version is bumped on any change to its document's shape, new fields and
variants included, since consumers parse with strict objects and closed unions.
An absent value is `null`, never an omitted key.

The crate version doesn't track the formats, so a consumer checks the version of
the document it parses. The `gitops_*` tasks parse one status version and stop
on any other, older or newer, with nothing rewritten, generated, or run. Install
the `repos` built from the release you use
([Troubleshooting](troubleshooting.md#common-errors)).

## Testing

`cargo test --workspace` runs integration tests over hermetic fixture
workspaces (`crates/fuz_repos/tests/support`): real repos in a tempdir, each
cloned from a local bare remote, with git's environment cleared (no global or
system config, fixed identities and dates) and no network:

- the `ssh` on `PATH` is the fixture's own, serving fetches and pushes to the
  registry's SSH URLs from the local bare remotes and refusing anything else,
  and SSH failures come from fakes too
- `GIT_EXEC_PATH` is the fixture's — git's own programs, but a
  `git-remote-https` that refuses every URL unless a test serves the bare
  remotes through it (`serve_https`)
- the visibility check reads `file://` repos and a loopback HTTP server
- busy detection reads fixture config dirs whose session files name the
  tests' own child processes

The test files split by command and aspect: `status_*.rs`, `sync.rs` and
`sync_*.rs` (`sync_rebase*.rs` the rebase: its outcomes, its races, and
what the replay writes and refuses), `push_*.rs` (`push_rebase*.rs` a
push's rebase), `cli_*.rs` (the binary's documents, text, and exit
codes), `targets.rs`, `registry_real.rs`, and `golden.rs` with its
`golden/` modules. Helpers a family shares sit beside `support/mod.rs` in
`support/` (`busy`, `cli`, `push`, `rebase`, `remote`, `sync`,
`unregistered`, `worktrees`).

The tests need git 2.44 or newer on `PATH`, and Linux (`/proc`,
`/etc/machine-id`). CI runs them, with the other cargo checks in
[CLAUDE.md](../CLAUDE.md), in the `rust` job of `.github/workflows/check.yml`,
beside the gro check.

`src/test/fixtures/repos_status/*.json` are the golden documents of
`repos status --json`, `repos sync --json`, and `repos push --json`: report,
narrowed report, busy-detection states, sync report, push report, and error
documents. `crates/fuz_repos/tests/golden.rs` writes them, as the contract TS
consumers parse against. Regenerate them with
`UPDATE_GOLDEN=1 cargo test --test golden`, never by hand.

Each error `repos status --json` can print has its own document,
`error_report_<kind>.json`. `sync_error_report.json` and
`push_error_report.json` show the same document shape at those commands'
versions. The status documents' TS mirror, `src/lib/repos_status.ts`, is
checked by parsing every status golden with its strict schemas
(`src/test/repos_status.golden.test.ts`); the sync and push documents have
no TS consumer yet.

Every report the goldens build is checked for its structure, and together they
cover every variant of every closed enum the documents carry
(`crates/fuz_repos/tests/golden/`, whose rustdoc has the rules). Each enum's
variants are listed once, a list an exhaustive `match` checks, and the
coverage test counts that list: a new variant fails to compile until it's
listed, and fails that test until a golden covers it.
