# fuz_repos

[<img src="/static/logo.svg" alt="a friendly blue spider facing you" align="right" width="192" height="192">](https://repos.fuz.dev/)

> tool for managing many repos 🪄 [repos.fuz.dev](https://repos.fuz.dev/)

fuz_repos is an alternative to the monorepo pattern that more loosely couples repos:

- enables automations across repos without requiring them to be in the same monorepo
- allows each repo to be managed from multiple fuz_repos projects
- runs automations locally on your machine, giving you full control and visibility
  (big tradeoffs in both directions compared to GitHub actions)

With fuz_repos you can:

- dynamically compose repos
- fetch metadata about collections of repos and import it as typesafe JSON (`repos.ts`, written by `gro task src/tasks/gitops_sync.task.ts`)
- publish a generated docs website for your collections of repos
- import its components to view and interact with repo collection metadata
- publish metadata about your collections of repos to the web for other users and tools
- publish multiple interdependent packages in dependency order with automatic dependency updates

fuz_repos is part of the [Fuz stack](https://www.fuz.dev/stack)
([intro post](https://www.fuz.dev/blog/1-fuz-is-a-free-software-stack-for-human-agency), [@fuzdev](https://github.com/fuzdev)).

## Scope

fuz_repos runs **deterministic, config-driven operations over a declared set
of repos** — no LLM in the loop, and the repo set comes from a declared list
(a `repos.toml` registry, which the release tasks work over whole, and a `gitops.config.ts`
naming the keys a dashboard renders). Publishing is its flagship capability, not its whole
identity. The Rust `repos` tool in this repo (`crates/fuz_repos`) reports
every declared repo's git state (`repos status`), syncs them (`repos sync`),
and is the gateway agents push through (`repos push`).

Deliberately out of scope: single-repo build work (that's [gro](https://github.com/fuzdev/gro)),
work whose resolution differs per repo and needs judgment, machine and server
state, and **secrets** — fuz_repos never stores, transports, or reads secret
material as data, including env-file contents. Its own GitHub API token
(noted below) is the one credential it uses, to authenticate itself.

See [CLAUDE.md](CLAUDE.md#scope-and-boundaries) for the capability tiers, what
`repos` never does, and the TS/Rust split.

## Usage

```bash
npm i -D @fuzdev/fuz_repos
```

- install the `repos` binary, which the tasks read repo state from — it isn't in the npm
  package: in a checkout of this repo, `cargo install --path crates/fuz_repos --locked`
- for a dashboard, configure [`gitops.config.ts`](/gitops.config.ts) as the list of `repos.toml`
  registry keys it renders ([the registry's format](docs/repos.md#the-registry-file)) — each
  repo's dir, URL, branch, visibility, and CI come from the registry. Only `gitops_sync` reads it. The other tasks work over every owned repo in the
  registry that isn't archived, private ones included, so no list of them is kept in a project:

  ```ts
  import type { GitopsConfig } from '@fuzdev/fuz_repos/gitops_config.ts';

  const config: GitopsConfig = { repos: ['fuz_util', 'gro', 'fuz_ui'] };

  export default config;
  ```

  The tasks find the registry the way `repos` does, walking up from the cwd, or take
  `--registry <path>`; a repo the registry has but the disk lacks is cloned by `repos sync <key>`.
- fuz_repos calls the GitHub API using the environment variable `SECRET_GITHUB_API_TOKEN` for authorization,
  which is a [classic GitHub token](https://github.com/settings/tokens)
  (with "public access" for public repos, no options selected)
  or a [fine-grained GitHub token (beta)](https://github.com/settings/tokens?type=beta)
  (with `"Public Repositories (read-only)"` selected)
  in either `process.env`, a project-local `.env`, or the parent directory at `../.env`
  (`gro task src/tasks/gitops_sync.task.ts` requires it, and you'll need to select options to support private repos)
- make the tasks you want in files under `src/tasks/`, each passing the handles the task works
  through, so your own code decides which programs run and what environment they see:

  ```ts
  // src/tasks/gitops_plan.task.ts
  import { fs } from '@fuzdev/gro/fs.ts';
  import { create_fs_paths } from '@fuzdev/gro/fs_paths.ts';
  import { spawn } from '@fuzdev/gro/spawn.ts';
  import { create_gitops_plan_task } from '@fuzdev/fuz_repos/gitops_plan_task.ts';
  import { REPOS_PROGRAM_OPTIONS } from '@fuzdev/fuz_repos/operations_defaults.ts';

  export const task = create_gitops_plan_task(() => ({
  	fs_paths: create_fs_paths(fs),
  	repos: spawn.find('repos', REPOS_PROGRAM_OPTIONS)
  }));
  ```

  `gitops_analyze` and `gitops_validate` take the same, and [`src/tasks/`](/src/tasks) has all six
  to copy, with `#lib/` in place of `@fuzdev/fuz_repos/`. `gitops_run` also takes a shell,
  `gitops_release` takes git and npm, and `gitops_sync` takes your config, git and the GitHub token.
  Those two fetch, so they open `repos` with `{ pass_env: 'all' }`, for your SSH agent and
  credential helpers

- run `gro task src/tasks/gitops_sync.task.ts` to generate the dashboard's data from the repos

## Architecture

```
dashboard:    gitops.config.ts (registry keys) → repos status --json → local repos → GitHub API → repos.ts → UI components
release step: repos.toml (owned, unarchived) → repos status --fetch --json → manifests + changesets → npm registry → plan → rewrites (--wetrun), the wave to publish
```

- **Operations pattern**: Dependency injection for side effects (git, npm, fs, `repos`)
- **Fixture testing**: In-memory fixture repos with expected publishing outcomes
- **Changeset-driven**: Automatic version bumps and dependency updates

See [CLAUDE.md](CLAUDE.md#architecture) for the main modules and the rules between them.

## Quick Start

### Running commands across repos

```bash
gro task src/tasks/gitops_run.task.ts "git status --short"                      # in every owned repo (parallel, concurrency: 5)
gro task src/tasks/gitops_run.task.ts "git log -1 --oneline" --concurrency 3    # limit parallelism
gro task src/tasks/gitops_run.task.ts "[ ! -f package.json ] || npm test"       # npm only where there's a package.json
gro task src/tasks/gitops_run.task.ts "git status --short" --format json        # JSON output for scripting
```

**Features:**

- Parallel execution with configurable concurrency (default: 5)
- Continue-on-error behavior (shows all results)
- Structured output formats (text or JSON)
- Runs in every owned repo of the registry that isn't archived, resolved through
  `repos status`; one that isn't cloned fails the run, naming it

### Generating the dashboard's data

```bash
gro task src/tasks/gitops_sync.task.ts               # fetch, check each repo, then write repos.json + repos.ts
gro task src/tasks/gitops_sync.task.ts --check       # the readiness report alone: no fetch, no token, nothing written
gro task src/tasks/gitops_sync.task.ts --allow_dirty # read repos off their branch, dirty, or mid-operation as they sit, warning instead
```

It reads each repo as it sits and never moves or installs one (`repos sync`
moves them), so it refuses a repo off its registry branch, dirty, or
mid-operation — the site would show that tree's modules beside origin's CI —
or missing the installed dependencies its library analysis reads, and warns on
one behind origin.

### Diagnostic commands (read-only)

```bash
gro task src/tasks/gitops_validate.task.ts           # run all validation checks (analyze + plan + CI reconcile)
gro task src/tasks/gitops_analyze.task.ts            # analyze dependency graph, levels, and cycles
gro task src/tasks/gitops_plan.task.ts               # the release's waves, version changes, and cascades, offline
```

These read each repo's working tree exactly as it sits on disk — no branch
switching, pulling, or installing — so they're safe to run with feature
branches checked out and uncommitted changes. Each prints the repos that
aren't at rest (off their registry branch, dirty, mid-rebase, or not in sync
with origin as of the last fetch); run `repos sync` first to read them at
rest.

### Releasing packages

A release publishes in waves — a wave's packages don't depend on each other —
and the publishing is yours: `gro publish` in each repo, inside one npm 2FA
window. The tool steps between waves:

```bash
gro task src/tasks/gitops_release.task.ts                  # preview the step: fetches, then shows the rewrites it would commit and the wave to publish
gro task src/tasks/gitops_release.task.ts --wetrun         # rewrite released dependencies' dependents, name the wave to publish
# publish the wave it names
gro task src/tasks/gitops_release.task.ts --wetrun --wait  # wait out the registry, then the same for the next wave
```

Each step derives where the release stands from what it observes — changesets,
each `package.json`, and what the registry shows — so it keeps no state and
picks up wherever things are, a release made by hand included. It fetches the
repos first and holds a rewrite or publish in one that isn't on its registry
branch, clean, idle, and in sync with origin or ahead of it, naming the fix;
it moves no repo to get there (see [docs/publishing.md](docs/publishing.md)).

### The `repos` tool

A Rust CLI over the repos a `repos.toml` registry declares. It moves refs it
didn't author — fetch, fast-forward, clone, push — and rebases a diverged
registry branch onto its fetched upstream where that's safe
([docs/repos.md](docs/repos.md#repos-sync) says when), stopping on any
conflict. It never commits new content, resolves a conflict, merges
anything but a fast-forward, force-pushes, or pushes tags. It needs git
2.44 or newer, and Linux for its detection of live Claude Code sessions.

```bash
cargo install --path crates/fuz_repos --locked # install the `repos` binary
repos status          # git state of every entry, from local refs
repos status --fetch  # fetch from origin first (remote-tracking refs only)
repos sync            # fetch, then fast-forward, rebase, push, and clone what's safe
repos push            # push the branch checked out here, as a fast-forward (rebased first if it diverged)
```

**Documentation:**

- [CLAUDE.md](CLAUDE.md) - Scope, architecture, testing patterns
- [fuz-stack skill](https://docs.fuz.dev/skills/fuz-stack) - Coding conventions shared across the Fuz stack
- [docs/publishing.md](docs/publishing.md) - The release step, changeset
  semantics, examples
- [docs/troubleshooting.md](docs/troubleshooting.md) - Common errors and their fixes
- [docs/repos.md](docs/repos.md) - The `repos` command reference

Getting started as a dev? Start with [Gro](https://github.com/fuzdev/gro)
and the [Fuz template](https://github.com/fuzdev/fuz_template).

TODO

- figure out better automation than manually running `gro task src/tasks/gitops_sync.task.ts`
- show the rate limit info
- think about how fuz_repos could use both GitHub Actions and
  [Forgejo Actions](https://forgejo.org/docs/v1.20/user/actions/)

## Contributing

[fuz.dev/contributing](https://www.fuz.dev/contributing)

## License [🐦](https://wikipedia.org/wiki/Free_and_open-source_software)

[0BSD](LICENSE)
