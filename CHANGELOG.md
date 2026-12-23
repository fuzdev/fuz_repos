# @fuzdev/fuz_repos

## 0.100.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([3e353b0](https://github.com/fuzdev/fuz_repos/commit/3e353b0))
  
  Breaking dependency changes:
  - @fuzdev/fuz_util: 0.88.0 → 0.89.0 (minor)
  - @fuzdev/fuz_css: 0.85.0 → 0.89.0 (minor)
  - @fuzdev/gro: 0.245.0 → 0.248.0 (minor)
  - @fuzdev/fuz_ui: 0.242.0 → 0.246.0 (minor)

### Patch Changes

- fix: read a changeset bump with a YAML comment after it, and a changeset file that ends at its closing `---`, as `changeset version` does ([706131a](https://github.com/fuzdev/fuz_repos/commit/706131a))
- fix: show the worst check run conclusion whatever the order of the runs, so none hides a failure, and count skipped and neutral runs as passing ([04727b6](https://github.com/fuzdev/fuz_repos/commit/04727b6))
- fix: accept any check run `status` and `conclusion`, widening both to `string` in `GithubCheckRunsItem` ([04727b6](https://github.com/fuzdev/fuz_repos/commit/04727b6))
- fix: log a network failure or unexpected response in `fetch_repo_data` and fetch the rest, instead of throwing ([04727b6](https://github.com/fuzdev/fuz_repos/commit/04727b6))
  
  When every request failed it throws, error statuses included, so an outage leaves `repos.json` alone. When only some did, it ends with a warning that counts them.
- fix: read up to 100 pull requests and check runs per repo, and warn when there may be more ([04727b6](https://github.com/fuzdev/fuz_repos/commit/04727b6))
- fix: `gitops_release --wetrun` updates a dependent's lockfile with `--ignore-scripts`, so npm no longer runs the dependent's own install and `prepare` scripts ([706131a](https://github.com/fuzdev/fuz_repos/commit/706131a))
- fix: `gitops_release --wait` polls until `--max_wait`, where it gave up after 30 attempts, about 22 minutes ([706131a](https://github.com/fuzdev/fuz_repos/commit/706131a))
- fix: a package whose changeset files give it no bump counts as awaiting the registry, or never published, when its current version isn't out, so its dependents aren't rewritten to a missing version ([706131a](https://github.com/fuzdev/fuz_repos/commit/706131a))
- fix: read and wait for versions on the registry when npm's config sets `json=true` ([706131a](https://github.com/fuzdev/fuz_repos/commit/706131a))
- fix: `generate_publishing_plan` puts a prerelease package that must take a bump in `errors` instead of throwing ([706131a](https://github.com/fuzdev/fuz_repos/commit/706131a))
- fix: say `Failed to load repo` in a load error, not `library metadata`, which most loads don't read ([04727b6](https://github.com/fuzdev/fuz_repos/commit/04727b6))
- fix: stop `gitops_sync` refusing a cargo repo with a private `package.json` for a missing `node_modules` ([04727b6](https://github.com/fuzdev/fuz_repos/commit/04727b6))
- fix: `gitops_sync` names a repo that isn't on GitHub and refuses it before any request, instead of failing partway ([04727b6](https://github.com/fuzdev/fuz_repos/commit/04727b6))
- fix: `view_version` reads a published package's missing version as `unlisted`, not `unknown`, so a failed or propagating publish holds the release step instead of reading as done ([706131a](https://github.com/fuzdev/fuz_repos/commit/706131a))
- fix: the npm operations' `wait_for_package` logs to `wait_options.log` when it's given no `log` ([706131a](https://github.com/fuzdev/fuz_repos/commit/706131a))

## 0.99.0

### Minor Changes

- deps: peer on `@fuzdev/fuz_schema` `>=0.8.0` (its `literals`, renamed from `one_of`, builds the status and task schemas), with `@fuzdev/fuz_util` `>=0.88.0`, the first that reads it ([19bdb80](https://github.com/fuzdev/fuz_repos/commit/19bdb80))
- feat!: make the gitops tasks from factories a project calls with its config and handles, so fuz_repos imports no `node:` builtin and picks no program's environment ([ae345a0](https://github.com/fuzdev/fuz_repos/commit/ae345a0))
  
  - replace each `export * from '@fuzdev/fuz_repos/gitops_plan.task.ts'` with a task file that calls `create_gitops_plan_task` from `gitops_plan_task.ts`, and so on for the six tasks; the README has an example
  - drop `--config` from commands; the task file imports the config. A config exported as a function is refused, so export the object
  - `gitops_config.ts` loses `load_gitops_config`, `validate_gitops_config_module`, `GitopsConfigModule`, and `CreateGitopsConfig`, `gitops_constants.ts` loses `GITOPS_CONFIG_PATH_DEFAULT`, and `parse_gitops_config` takes the config alone
  - `LocalRepo` has no `library`: its name is `package_json.name`, and its URL `entry.url`. `LocalRepoWithLibrary` from `local_repo_library.ts` adds `library_json`
  - the `default_*_operations` are replaced by `create_*_operations` factories over `fs_paths` and programs, and the functions that read or write files take `fs_paths` first
  - a changeset file that can't be read fails the plan, where it was skipped
  - peer on `@fuzdev/gro` `>=0.245.0`, whose `create_fs_paths(fs)` needs no `HOME`

## 0.98.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([1a75624](https://github.com/fuzdev/fuz_repos/commit/1a75624))
  
  Breaking dependency changes:
  - @fuzdev/fuz_util: 0.83.0 → 0.87.0 (minor)
  - @fuzdev/fuz_css: 0.83.0 → 0.85.0 (minor)
  - @fuzdev/gro: 0.239.0 → 0.242.0 (minor)
  - @fuzdev/fuz_ui: 0.231.0 → 0.242.0 (minor)
- **breaking** feat: each `gitops_release --wetrun` rewrite commits its dependent's `package-lock.json` too, brought in line by `npm install --package-lock-only` (no install scripts, `node_modules` untouched), since a lockfile trailing its `package.json` fails `npm ci` and `gro publish`; a failed lockfile update restores `package.json` and fails that rewrite. `NpmOperations` takes `update_lockfile`, so an implementation of it must add one ([60cc910](https://github.com/fuzdev/fuz_repos/commit/60cc910))

### Patch Changes

- fix: load a Rust repo whose `package.json` is a private, versionless dev root as a dashboard-only `cargo` repo, instead of failing the whole load ([9b5ed83](https://github.com/fuzdev/fuz_repos/commit/9b5ed83))

## 0.97.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([02f7a54](https://github.com/fuzdev/fuz_repos/commit/02f7a54))
  
  Breaking dependency changes:
  - @fuzdev/gro: 0.238.0 → 0.239.0 (minor)
  - @fuzdev/fuz_ui: 0.230.0 → 0.231.0 (minor)

## 0.96.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([e44bcfd](https://github.com/fuzdev/fuz_repos/commit/e44bcfd))
  
  Breaking dependency changes:
  - @fuzdev/fuz_util: 0.81.0 → 0.83.0 (minor)
  - @fuzdev/fuz_css: 0.81.0 → 0.83.0 (minor)
  - @fuzdev/gro: 0.237.0 → 0.238.0 (minor)
  - @fuzdev/fuz_ui: 0.227.0 → 0.230.0 (minor)
- **breaking** deps: peer `@fuzdev/gro` `>=0.237.0`; the tasks read `task_args`, and failures print through `format_error_detail`, so a host module error's cause shows ([aef20c8](https://github.com/fuzdev/fuz_repos/commit/aef20c8))
- **breaking** feat: require gro 0.230, delete `spawn_capture` for `SpawnProgram.out` with `stdin: 'inherit'`; `gitops_run` caps each stream at 64 MiB, a command past it failing with an output limit error, and adds `truncated` to its results ([d0f1ea2](https://github.com/fuzdev/fuz_repos/commit/d0f1ea2))
- **breaking** feat: `repos` refuses a discovered root whose own `.git` is a symlink (`root_git_symlink`, exit 2) — a symlinked `.git` further up, like a dotfiles repo's at `$HOME`, is passed over, unless it's the nearest `.git` above the root and a `repos.toml` above that repo links the registry, which is refused too (a registry not linked above that repo, in a subdirectory of it, still runs, and a sync there clones into the checkout) — and discovery's git calls stop below a symlinked `.git` past one git can't use; the error documents carry the new kind (breaking: the `--json` formats are `repos status` 21, `repos sync` 15, and `repos push` 13 — reinstall the `repos` binary with `cargo install --path crates/fuz_repos --locked`) ([5bc5e84](https://github.com/fuzdev/fuz_repos/commit/5bc5e84))

### Patch Changes

- fix: declaration maps resolve to the shipped source, so go-to-definition lands in `src/lib` ([abc3e6b](https://github.com/fuzdev/fuz_repos/commit/abc3e6b))
- deps: peer '@fuzdev/fuz_schema' `>=0.5.7`, admitting 0.6: the floor is the version whose named schema types (`ObjectSchema`, `StringSchema`, …) this package's declarations print when built against it, and 0.6.0's type changes compile here unchanged ([83308ca](https://github.com/fuzdev/fuz_repos/commit/83308ca))
- fix: `gitops_sync` passes `create_fs_paths` the working directory and `$HOME`, as gro 0.238 requires ([92bc07d](https://github.com/fuzdev/fuz_repos/commit/92bc07d))

## 0.95.0

### Minor Changes

- **breaking** feat: move git, npm, repos, and shell spawning onto gro's spawn host module: `git_add` and `git_commit` take a `git` `SpawnProgram` first and a `cwd` handle, `check_package_available` and `wait_for_package` require their deps, `default_npm_registry_deps` is gone in favor of `create_npm_operations`, and `spawn_capture` is added ([6db0000](https://github.com/fuzdev/fuz_repos/commit/6db0000))

## 0.94.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([e27a1f2](https://github.com/fuzdev/fuz_repos/commit/e27a1f2))
  
  Breaking dependency changes:
  - @fuzdev/fuz_util: 0.80.0 → 0.81.0 (minor)
  - @fuzdev/gro: 0.227.0 → 0.229.0 (minor)
  - @fuzdev/fuz_css: 0.79.0 → 0.81.0 (minor)
  - @fuzdev/fuz_ui: 0.226.0 → 0.227.0 (minor)
- **breaking** feat: `local_repo_load` and `local_repos_load` with `modules: true` require a `git` program ([1d6d98a](https://github.com/fuzdev/fuz_repos/commit/1d6d98a))

## 0.93.0

### Minor Changes

- break: require `@fuzdev/gro` >=0.227.0: `local_repo_load` and `local_repos_load` take `fs_paths` with `modules: true`, `GitopsSyncDeps.load_token` is async, and `LocalRepoLoadOptions` is now a union rather than an interface, so a `boolean` variable for `modules` without `fs_paths`, or an `interface X extends` of it, no longer compiles ([9e4bbac](https://github.com/fuzdev/fuz_repos/commit/9e4bbac))
  
  `gitops_sync` reads `SECRET_GITHUB_API_TOKEN` from `process.env`, the project's `.env`, then `../.env`
- `FsError` is now exported from `operations.ts` instead of imported from `@fuzdev/fuz_util/fs.ts` ([57238d2](https://github.com/fuzdev/fuz_repos/commit/57238d2))

## 0.92.0

### Minor Changes

- Update dependencies (BREAKING CHANGES) ([47958d6](https://github.com/fuzdev/fuz_repos/commit/47958d6))
  
  Breaking dependency changes:
  - @fuzdev/fuz_util: 0.79.0 → 0.80.0 (minor)
  - @fuzdev/fuz_css: 0.78.0 → 0.79.0 (minor)
  - @fuzdev/gro: 0.223.0 → 0.226.0 (minor)
  - @fuzdev/fuz_ui: 0.224.0 → 0.226.0 (minor)
- break: upgrade to fuz_css 0.78 - the `@fuzdev/fuz_css` peer is `>=0.78.0` ([2c6b236](https://github.com/fuzdev/fuz_repos/commit/2c6b236))
  
  fuz_css 0.77 and 0.78 hold raised surfaces like `shade_10` nearer the ground, derive the default control border by mixing `shade_30` toward `shade_50` (a quarter of the way at no contrast, all the way at high contrast), and move the neutral `.selected` fill to `shade_70`. None of the fuz_css APIs fuz_repos imports changed, but its components render on the new surfaces, borders, and selected fill.

## 0.91.0

### Minor Changes

- break: upgrade to fuz_css 0.76 and fuz_ui 0.224 - the `@fuzdev/fuz_css` peer is `>=0.76.0` and the `@fuzdev/fuz_ui` peer `>=0.224.0` ([3ddb32c](https://github.com/fuzdev/fuz_repos/commit/3ddb32c))

## 0.90.1

### Patch Changes

- fix: a Rust-only repo takes its name and URL from the registry, not its root `Cargo.toml`, so a root crate named unlike the repo no longer breaks its CI and pull request fetches ([95024d5](https://github.com/fuzdev/fuz_repos/commit/95024d5))

## 0.90.0

### Minor Changes

- **breaking** feat: `fetch_repo_data`, `fetch_github_pull_requests`, and `fetch_github_check_runs` require `fetch`, no longer defaulting to `globalThis.fetch` ([7b3bd58](https://github.com/fuzdev/fuz_repos/commit/7b3bd58))
- break: `ReposTree` renders the selected repo with `LibrarySummary` since `LibraryDetail` is removed from fuz_ui ([9f3f03c](https://github.com/fuzdev/fuz_repos/commit/9f3f03c))

### Patch Changes

- fix: hints, errors, and docs name the `gro task src/lib/gitops_*.task.ts` form, since gro 0.224 runs a project task only by path and a bare `gro gitops_sync` is taken as a builtin name ([6a1aacf](https://github.com/fuzdev/fuz_repos/commit/6a1aacf))

## 0.89.0

### Minor Changes

- fix: a dependency that is both a peer and a dev dependency moves in both sections in one commit, each keeping its prefix, and the plan's diffs show each range as it will be written ([268e248](https://github.com/fuzdev/fuz_repos/commit/268e248))

  break: remove `update_all_repos` and `find_updates_needed` (`dependency_updater.ts`); `VersionStrategy` moves to `version_utils.ts`; the plan's `verbose_data.propagation_chains` is `propagations` (`VerbosePropagation`, its `chain` now `dependents`)

- Update dependencies (BREAKING CHANGES) ([90878c6](https://github.com/fuzdev/fuz_repos/commit/90878c6))

  Breaking dependency changes:

  - @fuzdev/fuz_util: 0.78.0 → 0.79.0 (minor)
  - @fuzdev/fuz_css: 0.71.1 → 0.72.0 (minor)
  - @fuzdev/gro: 0.222.0 → 0.223.0 (minor)
  - @fuzdev/fuz_ui: 0.220.0 → 0.221.0 (minor)

- feat: a dependent keeps one auto-changeset, `.changeset/dependency-updates.md`, each rewrite of its ranges merging into it, and each rewrite's commit names the versions it moved to (`update dependencies: <name> <version>`) ([bf0d56e](https://github.com/fuzdev/fuz_repos/commit/bf0d56e))

  break: `create_changeset_for_dependency_updates` is renamed `write_dependency_updates_changeset`

- feat: `gro gitops_release` steps a multi-repo release from observed state — it fetches the repos, asks the registry which current versions are out, rewrites the ranges of released dependencies' dependents (with their auto-changesets, under `--wetrun`), and names the wave to publish; publishing is yours, `gro publish` in each named repo inside one 2FA window, and `--wait` waits out the registry before a step. A cascade stopped partway or published by hand is picked up the same way. A repo that isn't ready is held, and with it what depends on it, since its checkout may hide a changeset ([6bdd249](https://github.com/fuzdev/fuz_repos/commit/6bdd249))

  feat: the plan groups the packages that publish into `waves` (a wave's packages don't depend on each other), resolves the cascade in one pass in dependency order, and, given registry observations, reports `awaiting_registry` and `never_published`; `gitops_analyze` shows dependency `levels`

  fix: a range moves only forward (a range staged ahead of its dependency is left alone), and whether a move is breaking is measured from the range's base version, so a range lagging a dependency's last release takes the bump it skipped

  break: remove `gro gitops_publish` and the executor behind it (`multi_repo_publisher.ts`, `publish_gate.ts`, `publish_steps.ts`, `publishing_event.ts`, `publishing_event_handler.ts`, `preflight_checks.ts`), with `--emit_json`, `--preview`, `--deploy`, and the `PreflightOperations`, `BuildOperations`, and `ProcessOperations` groups, `GitopsOperations`, `default_gitops_operations`, and `GitOperations.current_commit_hash`; consumers re-export `gitops_release.task.ts` in place of `gitops_publish.task.ts`

  break: the plan's `publishing_order` is `waves` (publishing packages only), `DependencyUpdate` gains `breaking`, `verbose_data` drops its iterations, and `GITOPS_MAX_ITERATIONS_DEFAULT` is gone; `validate_dependency_graph`'s `publishing_order` is `order` beside `levels`, and `analyze_repos` returns `levels`; `gitops_plan --format json` and `gitops_analyze --format json` follow

  break: `NpmOperations` is `view_version` (`RegistryVersion`) and `wait_for_package`, without `check_auth` and `check_registry`; `update_package_json` takes the plan's `DependencyUpdate`s and a `changeset` flag in place of a version map and `published_versions`, and `create_dependency_updates` is `to_dependency_version_changes`; `check_publish_readiness`, `format_readiness_ahead`, and `gate_publish_readiness` give way to `check_release_readiness`

- feat: `repos` text summaries list each group's items one to a line, a run's later items hanging under its first; `COLUMNS` is no longer read ([9f030b7](https://github.com/fuzdev/fuz_repos/commit/9f030b7))
- chore: upgrade fuz_css 0.71.1, fuz_ui 0.220.0, fuz_util 0.78.0 and gro 0.222.0 ([e726430](https://github.com/fuzdev/fuz_repos/commit/e726430))

### Patch Changes

- fix: a release step's rewrite keeps `package.json`'s indentation instead of writing tabs ([0184fab](https://github.com/fuzdev/fuz_repos/commit/0184fab))

## 0.88.0

### Minor Changes

- feat: `repos push` and `repos sync` hold a push that would send Git LFS pointers, since `repos` runs no hook and so no Git LFS upload; `repos push --lfs-uploaded` pushes it once `git lfs push origin <branch>` has uploaded them (breaking: the `repos status --json` format is 20 — reinstall the `repos` binary with `cargo install --path crates/fuz_repos --locked`) ([7762314](https://github.com/fuzdev/fuz_repos/commit/7762314))

  - a branch's `held` verdict may be held by `lfs_objects` or `lfs_unscanned`; `ReposBranchHold` in `repos_status.ts` carries them

## 0.87.0

### Minor Changes

- chore: upgrade deps ([14190e3](https://github.com/fuzdev/fuz_repos/commit/14190e3))
- **breaking** chore: peer '@fuzdev/fuz_schema' `^0.5.0`, which caps a parse at a hundred issues (a `SchemaError` lists the first ten and `and N more`), labels every issue beneath a `message`, and refuses a `pipe` action narrower than the step before it ([b558a25](https://github.com/fuzdev/fuz_repos/commit/b558a25))

## 0.86.0

### Minor Changes

- **breaking** feat: every schema is a `@fuzdev/fuz_schema` schema, and `zod` is no longer a peer (`@fuzdev/fuz_schema` peer `^0.4.0`, `@fuzdev/fuz_util` `>=0.76.0`, `@fuzdev/gro` `>=0.219.0`, the first on that fuz_schema) ([5d3ad66](https://github.com/fuzdev/fuz_repos/commit/5d3ad66))

  - `repos_status.ts`, `github.ts`, `gitops_config.ts`, and `publishing_event.ts` export fuz_schema schemas instead of zod; their inferred types are unchanged
  - code that parses one itself, such as `ReposStatusReport.parse(value)`, calls `s.parse_or_throw(ReposStatusReport, value)` or `s.parse(ReposStatusReport, value)` with `* as s` from `@fuzdev/fuz_schema/schema.ts`
  - the same documents, GitHub responses, and configs are accepted and refused: the `repos status --json` mirror stays strict, and the GitHub objects still drop the fields they don't name
  - a parse failure in `parse_repos_status_output`, `parse_gitops_config`, and the GitHub fetches is fuz_schema's `format_issue` text, like `entries.0.stashes: expected safe_integer, received number`, instead of zod's

## 0.85.0

### Minor Changes

- **breaking** chore: support fuz_util `0.74.0`, whose `PackageJson` is a `@fuzdev/fuz_schema` schema, and Gro `0.218.0` (`@fuzdev/fuz_util` peer `>=0.74.0`, `@fuzdev/gro` peer `>=0.218.0`, `@fuzdev/fuz_schema` peer `^0.2.2`) ([286ff58](https://github.com/fuzdev/fuz_repos/commit/286ff58))

  - install fuz_util `>=0.74.0` with Gro `>=0.218.0` and `@fuzdev/fuz_schema` `^0.2.2`; Gro 0.217 doesn't start with fuz_util 0.74
  - the `gitops_*` tasks that read a `package.json` without module analysis (`gitops_analyze`, `gitops_plan`, `gitops_publish`, `gitops_validate`) validate it with fuz_schema, so a malformed manifest fails with `format_issue` text like `dependencies.x: expected string, received number` instead of Zod's
  - `LocalRepo.package_json` and `RepoJson.package_json` narrow the record form of `exports` from `Record<string, unknown>` to fuz_util's `Record<string, ExportValue>`
  - with fuz_util 0.74, `gitops_sync`'s GitHub fetch cache under `.gro/build/fetch/` survives a reload on any Zod version, where fuz_util 0.73 under Zod 4.4.3 and later refused any cache holding a request without params and the whole file was deleted
  - the `zod` peer stays, for the schemas of `repos` output, the GitHub data, the config, and the publishing events

## 0.84.0

### Minor Changes

- **breaking** feat: the `gitops_*` tasks' `Args` are `@fuzdev/fuz_schema` schemas instead of zod, for Gro `0.217.0`, which parses task args with them (`@fuzdev/gro` peer `>=0.217.0`, `@fuzdev/fuz_util` peer `>=0.73.0`, and a new `@fuzdev/fuz_schema` peer `^0.2.0`) ([9404d0a](https://github.com/fuzdev/fuz_repos/commit/9404d0a))

  - install `@fuzdev/fuz_schema` `^0.2.0` beside Gro `>=0.217.0` and fuz_util `>=0.73.0`
  - code that parses an exported `Args` itself, such as `Args.parse(value)` on `gitops_publish`'s, calls `s.parse_or_throw(Args, value)` with `* as s` from `@fuzdev/fuz_schema/schema.ts`; the `Args` types are unchanged
  - `--help` quotes an enum arg's values as JSON, so `"stdout" | "json" | "markdown"` where it printed `'stdout' | 'json' | 'markdown'`, and an args validation error is fuz_schema's `format_issue` text, like `concurrency: expected >= 1, received number`
  - zod stays a peer, for the schemas of `repos` output, the GitHub data, the config, and the publishing events

## 0.83.0

### Minor Changes

- **breaking** perf: `gitops_analyze`, `gitops_plan`, `gitops_publish`, and `gitops_validate` read each npm repo's `package.json` alone, without the svelte-docinfo module analysis they never read, so loading them is faster, needs no `node_modules`, and writes no `.gro/library.json` (a `--wetrun` still builds each repo); `gitops_sync` still analyzes, for the dashboard ([d641959](https://github.com/fuzdev/fuz_repos/commit/d641959))

  - `local_repo_load` and `local_repos_load` take a required `modules: boolean` (`LocalRepoLoadOptions`): `true` runs gro's `library_load_from_repo`, `false` builds the `Library` from the `package.json` with no modules
  - `GitopsSyncDeps.load_repos` receives `modules`

- **breaking** fix: `gitops_sync` refuses, before any network, an npm repo with no `node_modules` or with no `node_modules/$app/tsconfig.json` its tsconfig extends, rather than warning and caching a library analysis that reads external types as `any` ([8df0939](https://github.com/fuzdev/fuz_repos/commit/8df0939))

  - gro can cache the analysis at `.gro/library.json` keyed on the repo's commit, so the degraded library could outlive `npm install` and `gro sync` until the next commit; each refusal line names the repo, what it lacks, and the fix (`npm install`, `gro sync`, or both, in that repo)
  - `--check` reports it and exits non-zero; `--allow_dirty` doesn't reach it
  - a `.gro/library.json` already cached without the dependencies stays at its commit — delete it to re-analyze

## 0.82.0

### Minor Changes

- **breaking** feat: support SvelteKit 3 (`@sveltejs/kit` peer `^3`, `@fuzdev/gro` peer `>=0.214.0`, the first Gro that supports SvelteKit 3) ([a4916b6](https://github.com/fuzdev/fuz_repos/commit/a4916b6))

  - `gitops_sync` warns on an npm repo whose `tsconfig.json` extends `$app/tsconfig` but lacks SvelteKit's generated `node_modules/$app/tsconfig.json` (was `.svelte-kit/tsconfig.json`), and reports only the missing `node_modules` when that's absent

## 0.81.0

### Minor Changes

- feat: require fuz_css 0.65 (breaking: the `@fuzdev/fuz_css` peer is `>=0.65.0`, was `>=0.62.0`) and fuz_ui 0.210.0 ([#52](https://github.com/fuzdev/fuz_repos/pull/52))

  - `ModulesDetail` colors its file-type links and declaration kinds from fuz_css's renamed `--palette_X_50` variables (was `--color_X_50`), which an older fuz_css doesn't define

- feat: `repos sync` rebases a diverged registry branch onto its fetched upstream and pushes it, and `repos push` does the same for the branch it's asked to push, stopping with nothing moved on any conflict (breaking: the `--json` formats are `repos status` 19, `repos sync` 13, and `repos push` 11 — reinstall the `repos` binary with `cargo install --path crates/fuz_repos --locked`) ([7e4f8b0](https://github.com/fuzdev/fuz_repos/commit/7e4f8b0))

  - only the registry's branch of an owned entry, neither archived nor pinned, tracking origin's branch of the same name outside a partial clone, is rebased, and only when its commits ahead are on no remote, with no merge or tag among them; a branch's `verdict` action may be `rebase` (`ahead`, `behind`), and any other diverged branch stays a person's, reading `diverged`, `diverged_published`, `diverged_merge`, or `diverged_tagged` (`ReposSyncAction` and `ReposBranchNeedsHuman` in `repos_status.ts`)
  - whatever holds a fast-forward or a push holds the rebase: a diverged branch in a dirty checkout (untracked files count) is held, nothing moved — commit, or `git stash -u`, and run again; `repos push` still pushes a branch ahead from a dirty checkout
  - a rebase commits as you: with no `user.name` and `user.email` configured, it fails saying to set them
  - nothing settles a conflict: no merge driver or `rerere` runs during the replay, so a path a `merge=union` (or any other driver) attribute would have merged conflicts and stops the rebase; `repos sync` exits `0` (the branch is a person's), `repos push` exits `1`, as any push that didn't land
  - the reports say what moved: `repos push`'s `rebased` line names how many upstream commits the branch now sits on, its new tip, and the tip replaced; in `--json`, a branch outcome may be `rebased` (`from`, `to`, `onto`, `push`) or `rebase_refused` (`why`)
  - the readiness fix for a diverged branch names `repos sync <key>` before the by-hand rebase or merge; a diverged branch still isn't ready to publish or in sync with origin

### Patch Changes

- fix: `gitops_publish --format json` carries each failure's message as a string in `failed[]`, secrets masked, and `gitops_sync` compacts only the library data in `repos.json`, keeping a pull request's `draft: false`, an empty `pull_requests`, and the `package.json`'s false values and empty arrays ([2a9f30e](https://github.com/fuzdev/fuz_repos/commit/2a9f30e))
- fix: `repos` reads a cherry-pick or revert in progress in a reftable repo, which it read as idle, so `repos sync` and the publish readiness gate no longer treat such a checkout as at rest (reinstall the `repos` binary with `cargo install --path crates/fuz_repos --locked`) ([7e4f8b0](https://github.com/fuzdev/fuz_repos/commit/7e4f8b0))

## 0.80.0

### Minor Changes

- rename the package to `@fuzdev/fuz_repos` from `@fuzdev/fuz_gitops`, and move ([1683309](https://github.com/fuzdev/fuz_repos/commit/1683309))
  the site to repos.fuz.dev from gitops.fuz.dev. Consumers change the dependency
  name and every `@fuzdev/fuz_gitops/*` import; the `gitops_*` task names, the
  `Gitops*` identifiers and the `gitops.config.ts` filename are unchanged.

## 0.79.0

### Minor Changes

- feat: the gitops tasks read repo state from the `repos` binary and never move a repo; `gitops.config.ts` lists `repos.toml` registry keys (breaking) ([#59](https://github.com/fuzdev/fuz_repos/pull/59))

  **Config and the `repos` binary**

  - `gitops.config.ts` exports `{repos: Array<string>}` of registry keys, each listed once (or a no-argument `CreateGitopsConfig` returning it); each repo's dir, URL, branch, visibility, `ci`, and `archived` come from the registry — URL and object entries and `repos_dir` are gone
  - the tasks need the `repos` binary on `PATH` (`cargo install --path crates/fuz_repos --locked` from a fuz_repos checkout) and a registry it finds from the cwd, or `--registry <path>`; `--dir` and `gitops_sync --download` are removed (`repos sync <key>` clones a missing repo)
  - every task fails, naming each problem, on an empty config or a key that's unknown, a third-party reference, missing, not a repo, or unprobed; `gitops_run` no longer skips missing repos
  - `gitops_sync` refuses to run when a public host package's config lists repos the registry declares private (`gitops_config_leaked_private_repos`)

  **No task moves a repo**

  - no task switches a branch, pulls, or installs: `gitops_analyze`, `gitops_plan`, `gitops_validate`, and `gitops_publish` drop `--sync` (`repos sync` moves repos), read repos as they sit, and warn naming each npm repo not at rest
  - `gitops_sync` refuses, before any network, a repo off its registry branch, dirty, or mid-operation (`--allow_dirty` reads them as they sit, warning), then fetches and warns on a branch not in sync with origin, a failed fetch, or an npm repo missing `node_modules` or `.svelte-kit/tsconfig.json`; `--check` is that readiness report from local refs — no fetch, no `SECRET_GITHUB_API_TOKEN`, nothing written — exiting non-zero when a run would refuse
  - `gitops_publish --wetrun` gates instead of syncing: before the confirmation prompt it runs `repos status --fetch` and refuses, changing nothing, unless every npm repo is on its registry branch, clean (untracked files count), with no operation in progress, in sync with origin or ahead, fetched without error, free of other live Claude Code sessions with busy detection available, and has no `needs_human` reason
  - the executor re-checks each repo right before its `gro publish`, aborting before any npm side effect with the new `not_ready` failure code

  **Task output**

  - under `--emit_json`, or `--format json` or `markdown` without `--outfile`, `gitops_analyze`, `gitops_plan`, `gitops_publish`, and `gitops_run --format json` send their log to stderr — the plan, the readiness block and gate, the executor's progress, and gro's lines after the task — so stdout carries the document or the JSON-lines events alone (gro's two lines before the task runs still lead it); `gro publish` and `gro deploy` send their stdout to stderr then too, and `gitops_publish`'s confirmation prompt is always on stderr
  - `gitops_run --format json` reports a command killed by a signal, or one that never started, with `exit_code: null` (it said `0` for a signal, `-1` for a spawn error), and each result gains `signal`; the text format says `Killed by <signal>`; a runner that throws is reported under its own repo rather than `unknown`

  **Publishing executor**

  - the executor runs `gro publish --no-build --no-pull --branch <entry branch>`, and its dependency-update commits take only the `package.json` and changeset they staged
  - `gro publish` and `gro deploy` run in the foreground — output live, stdin the terminal's so npm can prompt for a one-time password
  - a failed step's message says why on its first line, which the log shows alone, then the end of its stderr, secrets redacted (the markdown report fences it); a failed `gro publish`'s message drops its `Failed to publish <pkg>:` prefix
  - preflight takes the plan and checks no git state (clean workspace, branch, remote — the readiness gate's now): it builds exactly the packages the plan publishes — auto-generated ones too, which it skipped before though `gro publish --no-build` then published them unbuilt — and no others, reads no changesets, drops the per-repo "has no changesets" warnings and the publish-time estimate, and decides its npm registry check by `npm ping`'s exit status, no longer warning on every run; a build logs its "Building" line once
  - secrets are masked in every `--emit_json` event, in the `--format json` report's `events`, and in the `--format markdown` report's failures
  - `gitops_publish --peer_strategy` accepts `gte`, and its help says what it sets: the prefix of a rewritten dependency of any type whose range has none (a wildcard still becomes `^`)

  **Plan**

  - `PublishingPlan` gains `no_changes`, the package names with nothing to publish, and its `info` carries only informational sentences (excluded non-npm repos, dev dependency cycles); `gitops_plan`'s JSON gains `no_changes`, and its markdown lists the info sentences apart from the packages
  - one classification of a version change (`version_change_kind`: `explicit`, `escalation`, `auto`) is shared by the plan's log, markdown, and `--preview`, so the preview labels a publish `explicit` or `auto` where it said `changeset` or `auto_changeset`
  - an auto-generated version change that a later pass raises stays auto, with `needs_bump_escalation`, `existing_bump`, and `required_bump` unset: a dependent listed before its dependency is no longer reported as an escalation too, double-listed in the plan; an escalation's `existing_bump` stays the changesets' bump across passes
  - the plan warns, naming the repo and why, on changeset files that yield no bump for their package — none parses, or none that parses names it — where it skipped the repo silently; its max-iterations warning names the packages one more pass would change in place of a made-up estimate of the iterations left, and no longer fires when the last allowed pass converged the plan
  - `gitops_plan`'s markdown marks breaking changes in a "Breaking" column and summary count, pre-1.0 breaking bumps included, where a "Major" column counted only major bumps

  **Dashboard**

  - `RepoJson` gains an optional `branch`, which `gitops_sync` writes as the registry branch it fetched CI status for, and `Repo` gains `branch` (`main` when the data has none); the table's CI link and the modules page's file links point at that branch rather than `main`
  - `fetch_repo_data` skips the check-runs request for a repo whose registry entry has `ci: false`, and no longer logs "failed to fetch CI status" for a branch with no check runs — only for a failed request, now with its status
  - the pull requests page and `to_pull_requests` list the pull requests of repos without a `homepage` (a cargo repo like `tsv`), which they dropped
  - the pull requests page keys each row by its repo and number, so pull requests sharing a number across repos no longer collide, and the modules nav marks the repo named in the URL hash as selected, which it never matched
  - `PageHeader`'s `repo` prop drops its `{url; pkg_json: null}` variant; the page components no longer wrap `PageFooter` in a second `section`; `ReposTable`, `ReposTree`, `ReposTreeNav`, and `ModulesDetail` drop the branches for a repo without a `package_json` or `repo_url`, which a loaded repo always has (including `ReposTree`'s "failed to load library metadata" summary)
  - the generated `repos.ts` imports `RepoJson` from `repo.svelte.ts` rather than `repo.svelte.js`

  **API (breaking), by module**

  - `gitops_config.ts`
    - `GitopsConfig` is a zod schema as well as a type; adds `parse_gitops_config` and `gitops_config_leaked_private_repos`
    - removes `GitopsRepoConfig`, `RawGitopsConfig`, `RawGitopsRepoConfig`, `GitopsRepoVisibility`, `normalize_gitops_config`, and `create_empty_gitops_config`
  - `local_repo.ts`
    - `LocalRepo` and `LocalRepoPath` carry the registry `entry` (`ReposEntryStatus`) in place of `repo_config` and `repo_git_ssh_url`; `LocalRepoPath` drops `type`, and its `repo_name` is the registry key
    - `local_repos_load` and `local_repo_load` drop `sync`, `allow_dirty`, `git_ops`, and `npm_ops` and load each repo as it sits (both synced by default before)
    - adds `local_repos_resolve`; removes `local_repos_ensure`, `local_repo_locate`, and `LocalRepoMissing`
  - `gitops_task_helpers.ts`
    - `get_gitops_ready` takes `ResolveGitopsReposOptions` (`config`, `registry`, `host`, `log`, `repos_ops`) in place of `GetGitopsReadyOptions`, and returns only `local_repos`
    - adds `resolve_gitops_repos`, `gate_publish_readiness` with `GatePublishReadinessOptions`, and `log_readiness_block`
    - removes `import_gitops_config`, `resolve_gitops_paths`, and `ResolveGitopsPathsOptions`
  - `operations.ts` / `operations_defaults.ts`
    - `GitopsOperations` gains `repos`: adds `ReposOperations` and `ReposCommandOutput` (`operations.ts`) and `default_repos_operations` (`operations_defaults.ts`)
    - `ProcessOperations.spawn` is replaced by `run_interactive` (its `stdout` option routes the child's stdout to ours or our stderr; a failure carries `stderr_tail`, the end of its stderr, cut by `output_tail` to `OUTPUT_TAIL_MAX_LINES` and `OUTPUT_TAIL_MAX_CHARS`, all three added to `operations_defaults.ts`)
    - `GitOperations` keeps only `current_commit_hash` (without `branch`), `add`, and `commit` (which takes the `files` to commit): removes `current_branch_name`, `check_clean_workspace`, `checkout`, `pull`, `switch_branch`, `has_remote`, `add_and_commit`, `has_changes`, `list_uncommitted_files`, `tag`, `push_tag`, `stash`, `stash_pop`, and `has_file_changed`
    - `NpmOperations.install` is removed, and `NpmOperations.wait_for_package`'s failure drops `timeout`
    - `BuildOperations.build_package` drops `log`
    - `PreflightOperations.run_preflight_checks` takes `RunPreflightChecksOptions`, without `git_ops`
  - `git_operations.ts`
    - `git_commit` takes the files to commit, and `git_current_commit_hash_required` drops its `branch` parameter
    - removes `git_add_and_commit`, `git_tag`, `git_push_tag`, `git_has_changes`, `git_has_file_changed`, `git_list_uncommitted_files`, `git_stash`, `git_stash_pop`, `git_switch_branch`, `git_current_branch_name_required`, `git_check_clean_workspace_as_boolean`, and `git_has_remote`
  - `preflight_checks.ts`
    - `run_preflight_checks` takes the plan's `version_changes` and drops `git_ops`; `RunPreflightChecksOptions` drops `changeset_ops` and `preflight_options` for a top-level `log`
    - `PreflightOptions` is removed (`skip_changesets`, `skip_build_validation`, `estimate_time`, and the `required_branch` and `check_remote` it had)
    - `PreflightResult` drops `repos_with_changesets`, `repos_without_changesets`, `estimated_duration`, and `npm_username`
  - `multi_repo_publisher.ts`
    - `PublishingOptions` gains `registry` and `child_stdout`
  - `npm_registry.ts`
    - removes `get_package_info`, `package_exists`, and `PackageInfo`
    - `check_package_available` and `wait_for_package` take a trailing `NpmRegistryDeps` (`run_npm`, `wait`, `now`), defaulting to `default_npm_registry_deps`
  - `publishing_event.ts` / `publishing_event_handler.ts`
    - `PublishingErrorCode` gains `not_ready` and drops `auth`, `dependency`, `build`, and `other`, which were never emitted
    - removes `null_handler`; `masking_handler` drops its `mask` parameter, always masking with `mask_secrets`; `stdout_handler` takes an optional line writer
  - `publishing_plan.ts` / `publish_steps.ts`
    - adds `version_change_kind` and `VersionChangeKind`; `PublishStep`'s `via` is a `VersionChangeKind`, and `PublishStepVia` is removed
    - `publishing_plan.ts` no longer re-exports `log_publishing_plan` and `LogPlanOptions`; import them from `publishing_plan_logging.ts`
  - `dependency_graph.ts` / `graph_validation.ts`
    - `DependencyGraph`'s constructor takes the repos in place of `init_from_repos`, and `analyze` is its method, returning `DependencyAnalysis` (moved from `graph_validation.ts` to `dependency_graph.ts`) without `missing_peers`, which listed every external peer dependency; the formatters and loggers in `log_helpers.ts` take a `DependencyAnalysis`
    - removes `DependencyGraphBuilder` (`build_from_repos`, `analyze`, and `compute_publishing_order`, which is `graph.topological_sort(true)`), `get_dependents`, `get_dependencies`, `DependencySpec`'s `resolved`, and `DependencyNode`'s `repo` and `publishable`; `gitops_analyze`'s JSON drops each node's `publishable` (`DependencyGraphJson`) and the analysis's `missing_peers`
    - `validate_dependency_graph` takes only the repos and never throws or logs, reporting cycles and a failed sort in its result: drops the `log`, `throw_on_prod_cycles`, `log_cycles`, and `log_order` options
  - `ci_reconcile.ts`
    - `CiReconcileInput` drops `checkable`: a configured repo that isn't present fails the load
  - `fetch_repo_data.ts` / `github.ts`
    - `fetch_repo_data` takes one `FetchRepoDataOptions` object (`local_repos`, `token`, `cache`, `log`, `delay`, `github_api_version`, `fetch`) in place of six positional parameters
    - `fetch_github_check_runs` returns a `Result` whose `value` is `null` for no check runs, apart from a failure (`status`, `message`), and it and `fetch_github_pull_requests` take a `fetch` option
  - `output_helpers.ts`
    - adds `route_human_output`, `output_is_machine`, and `WriteStdout`; `OutputOptions` gains `write_stdout`
  - the task modules
    - `gitops_run.task.ts`'s `Args` and `task` are `@nodocs` like every other task's
    - the task bodies are exported, `@nodocs`, as test seams: `run_gitops_run` (`GitopsRunDeps`, with `GitopsRunOutcome`, `GitopsRunCommandOutput`, and `GitopsRunResult`), `run_gitops_plan` (`GitopsPlanDeps`), `run_gitops_analyze` (`GitopsAnalyzeDeps`), `run_gitops_publish` (`GitopsPublishDeps`, with `to_child_stdout` and `format_failure_markdown`), and `prepare_gitops_sync` (`GitopsSyncDeps`)

  **Added modules**

  - `repos_status.ts` — zod schemas for the `repos status --json` document (`ReposStatusDocument`, `ReposStatusReport`, `ReposStatusErrorReport`, `ReposEntryStatus`, and the shapes inside them) and `REPOS_STATUS_FORMAT_VERSION`
  - `repos_status_load.ts` — `load_repos_status`, `parse_repos_status_output`, `to_repos_command`, `REPOS_INSTALL_COMMAND`, and `ReposStatusLoadFailure`
  - `repo_readiness.ts` — the readiness predicates (`repo_readiness_at_rest`, `repo_readiness_for_publish`, `repo_readiness_for_gen`, `check_publish_readiness`, `check_gen_readiness`, `repos_not_at_rest`) and formatters (`format_repo_readiness_problem`, `format_readiness_ahead`, `format_readiness_block`), with `RepoReadiness`, `RepoReadinessProblem`, `RepoReadinessFormatOptions`, and `ReadinessAhead`

  **Removed modules**

  - `repo_ops.ts` (`walk_repo_files`, `collect_repo_files`, `should_exclude_path`, `get_repo_paths`, `RepoPath`, `WalkOptions`, `DEFAULT_EXCLUDE_DIRS`, `DEFAULT_EXCLUDE_EXTENSIONS`)
  - `resolved_gitops_config.ts` (`resolve_gitops_config`, `ResolvedGitopsConfig`)
  - `config_reconcile.ts` (`reconcile_configs`, `ConfigDrift`, `ConfigDriftKind`, `IntrinsicField`, `NamedRepos`): the registry is the one source of each repo's facts, so there are no configs to reconcile
  - `paths.ts` (`DEFAULT_REPOS_DIR`)

## 0.78.1

### Patch Changes

- fix: format generated JSON ([0524412](https://github.com/fuzdev/fuz_gitops/commit/0524412))

## 0.78.0

### Minor Changes

- feat: handle cargo repos ([6cab850](https://github.com/fuzdev/fuz_gitops/commit/6cab850))

## 0.77.0

### Minor Changes

- add host-state fields to repo config (groundwork) ([#49](https://github.com/fuzdev/fuz_gitops/pull/49))
  - `RawGitopsRepoConfig` accepts optional `visibility` (`'public' | 'private'`, defaults to `'public'`), `ci`, and `archived` (defaults to `false`)
  - `ci` defaults to `true` for public repos and `false` for private ones, overridable per-repo
  - `reconcile_ci` flags drift between a repo's declared `ci` and its actual workflow files, skipping archived repos
  - `gro gitops_validate` now runs `ci_reconcile` and hard-fails (throws) on any error from any step — a production dependency cycle, a plan error, or CI drift — instead of completing with a warning; warnings stay non-fatal
  - not yet consumed by sync/publish

## 0.76.0

### Minor Changes

- chore: bump fuz_ui peer dep ([36284ac](https://github.com/fuzdev/fuz_gitops/commit/36284ac))

## 0.75.0

### Minor Changes

- deps: upgrade `@fuzdev/fuz_ui@0.203.0` ([3b96872](https://github.com/fuzdev/fuz_gitops/commit/3b96872))

## 0.74.0

### Minor Changes

- chore: upgrade peer deps ([a5525f8](https://github.com/fuzdev/fuz_gitops/commit/a5525f8))

### Patch Changes

- fix: pull correct branch ([ca6f6cd](https://github.com/fuzdev/fuz_gitops/commit/ca6f6cd))

## 0.73.0

### Minor Changes

- fix: rework installing ([d661949](https://github.com/fuzdev/fuz_gitops/commit/d661949))
- feat: rework publishing flows ([2b9e284](https://github.com/fuzdev/fuz_gitops/commit/2b9e284))

## 0.72.0

### Minor Changes

- feat: publishing events ([b0a46a1](https://github.com/fuzdev/fuz_gitops/commit/b0a46a1))

## 0.71.0

### Minor Changes

- chore: upgrade peer deps ([47db18e](https://github.com/fuzdev/fuz_gitops/commit/47db18e))
- feat: add `RepoLibraryDetail.svelte` ([c155491](https://github.com/fuzdev/fuz_gitops/commit/c155491))

## 0.70.1

### Patch Changes

- fix: use `compactReplacer` in `gitops_sync.task.ts` ([c08face](https://github.com/fuzdev/fuz_gitops/commit/c08face))

## 0.70.0

### Minor Changes

- bump node@24.14 ([7dd40b7](https://github.com/fuzdev/fuz_gitops/commit/7dd40b7))
- chore: upgrade deps ([330a502](https://github.com/fuzdev/fuz_gitops/commit/330a502))

## 0.69.0

### Minor Changes

- chore: improve styling patterns ([57fbd1f](https://github.com/fuzdev/fuz_gitops/commit/57fbd1f))
- chore: rework some interfaces ([0215a5d](https://github.com/fuzdev/fuz_gitops/commit/0215a5d))
- feat: rework some interfaces and upgrade fuz_util ([5398f74](https://github.com/fuzdev/fuz_gitops/commit/5398f74))

### Patch Changes

- fix: improve some errors ([c63b1b7](https://github.com/fuzdev/fuz_gitops/commit/c63b1b7))

## 0.68.0

### Minor Changes

- upgrade peer deps ([4be343f](https://github.com/fuzdev/fuz_gitops/commit/4be343f))

## 0.67.0

### Minor Changes

- upgrade `fuz_util` and `gro` ([98f8fe1](https://github.com/fuzdev/fuz_gitops/commit/98f8fe1))

## 0.66.1

### Patch Changes

- fix gro peer dep ([afb8263](https://github.com/fuzdev/fuz_gitops/commit/afb8263))

## 0.66.0

### Minor Changes

- refactor to use fs ops pattern more ([c342a0a](https://github.com/fuzdev/fuz_gitops/commit/c342a0a))

## 0.65.2

### Patch Changes

- - replace topological sort with `@fuzdev/fuz_util/sort.js` ([9f49904](https://github.com/fuzdev/fuz_gitops/commit/9f49904))
  - remove unused `detect_cycles()` method
  - deduplicate DFS cycle detection into `#find_cycles` helper

## 0.65.1

### Patch Changes

- fix some component styles ([72226e8](https://github.com/fuzdev/fuz_gitops/commit/72226e8))

## 0.65.0

### Minor Changes

- migrate to @fuzdev/gro from @ryanatkn/gro ([7d3bd02](https://github.com/fuzdev/fuz_gitops/commit/7d3bd02))

## 0.64.0

### Minor Changes

- switch to `wetrun` ([4fdc869](https://github.com/fuzdev/fuz_gitops/commit/4fdc869))

## 0.63.0

### Minor Changes

- upgrade fuz_css ([#45](https://github.com/fuzdev/fuz_gitops/pull/45))

## 0.62.0

### Minor Changes

- upgrade deps ([#44](https://github.com/fuzdev/fuz_gitops/pull/44))

## 0.61.1

### Patch Changes

- change `gitops_sync` to output `repos.json` too ([fb2d0ca](https://github.com/fuzdev/fuz_gitops/commit/fb2d0ca))

## 0.61.0

### Minor Changes

- upgrade peer deps ([896380a](https://github.com/fuzdev/fuz_gitops/commit/896380a))

## 0.60.0

### Minor Changes

- rename some interfaces ([677f7d4](https://github.com/fuzdev/fuz_gitops/commit/677f7d4))

## 0.59.0

### Minor Changes

- add `gitops_run` task, tweak some interfaces ([#43](https://github.com/fuzdev/fuz_gitops/pull/43))

## 0.58.0

### Minor Changes

- migrate to fuzdev ([#42](https://github.com/fuzdev/fuz_gitops/pull/42))

## 0.57.0

### Minor Changes

- move to fuzdev ([248b256](https://github.com/fuzdev/fuz_gitops/commit/248b256))

## 0.56.0

### Minor Changes

- add `verbose` option and rework some interfaces ([#41](https://github.com/ryanatkn/fuz_gitops/pull/41))

## 0.55.0

### Minor Changes

- rework some interfaces ([#40](https://github.com/ryanatkn/fuz_gitops/pull/40))

## 0.54.0

### Minor Changes

- rename `PascalCase` from `Upper_Snake_Case` (lol) ([#39](https://github.com/ryanatkn/fuz_gitops/pull/39))

## 0.53.0

### Minor Changes

- support `>=` in peer deps ([#37](https://github.com/ryanatkn/fuz_gitops/pull/37))
- upgrade peer deps ([#37](https://github.com/ryanatkn/fuz_gitops/pull/37))
- upgrade deps ([#37](https://github.com/ryanatkn/fuz_gitops/pull/37))

## 0.52.0

### Minor Changes

- heal npm install cache ([#38](https://github.com/ryanatkn/fuz_gitops/pull/38)) ([aa3e917](https://github.com/ryanatkn/fuz_gitops/commit/aa3e917))

## 0.51.0

### Minor Changes

- reorder args of `get_gitops_ready` ([#33](https://github.com/ryanatkn/fuz_gitops/pull/33))
- sync git with remote in `load_local_repo` ([#33](https://github.com/ryanatkn/fuz_gitops/pull/33))
- add publishing support ([#36](https://github.com/ryanatkn/fuz_gitops/pull/36))
- update peer deps ([#36](https://github.com/ryanatkn/fuz_gitops/pull/36))

## 0.50.1

### Patch Changes

- fix two links in repos components ([62e09f6](https://github.com/ryanatkn/fuz_gitops/commit/62e09f6))

## 0.50.0

### Minor Changes

- upgrade deps ([#35](https://github.com/ryanatkn/fuz_gitops/pull/35))

## 0.49.0

### Minor Changes

- upgrade zod@4 ([#34](https://github.com/ryanatkn/fuz_gitops/pull/34))

## 0.48.0

### Minor Changes

- upgrade moss ([42e6ece](https://github.com/ryanatkn/fuz_gitops/commit/42e6ece))

## 0.47.0

### Minor Changes

- upgrade gro ([f7aadf0](https://github.com/ryanatkn/fuz_gitops/commit/f7aadf0))
- bump node@22.15 from 22.11 ([b7bc4af](https://github.com/ryanatkn/fuz_gitops/commit/b7bc4af))

## 0.46.0

### Minor Changes

- upgrade deps ([bc730f7](https://github.com/ryanatkn/fuz_gitops/commit/bc730f7))

## 0.45.2

### Patch Changes

- bump gro in https://github.com/ryanatkn/fuz_gitops/commit/36cc42838b3102b9967e7871ef717db80fe6d98b ([4554517](https://github.com/ryanatkn/fuz_gitops/commit/4554517))

## 0.45.1

### Patch Changes

- migrate to $app/state from $app/stores ([2f880dd](https://github.com/ryanatkn/fuz_gitops/commit/2f880dd))

## 0.45.0

### Minor Changes

- bump node@22.11 ([#32](https://github.com/ryanatkn/fuz_gitops/pull/32))

## 0.44.0

### Minor Changes

- run `gro sync` only if the branch changes ([1180456](https://github.com/ryanatkn/fuz_gitops/commit/1180456))

### Patch Changes

- sync at start of `gro gitops` with optional `--no-sync` arg ([3cf5142](https://github.com/ryanatkn/fuz_gitops/commit/3cf5142))

## 0.43.0

### Minor Changes

- rework local resolution and separate repo loading ([2476be1](https://github.com/ryanatkn/fuz_gitops/commit/2476be1))

## 0.42.0

### Minor Changes

- check current repo in `get_gitops_ready` instead of the task ([0d8cce5](https://github.com/ryanatkn/fuz_gitops/commit/0d8cce5))

## 0.41.1

### Patch Changes

- run `gro gen` after `gro gitops` if there are changes ([eb3ca42](https://github.com/ryanatkn/fuz_gitops/commit/eb3ca42))

## 0.41.0

### Minor Changes

- rename to `SECRET_GITHUB_API_TOKEN` from `GITHUB_TOKEN_SECRET` ([bea3232](https://github.com/ryanatkn/fuz_gitops/commit/bea3232))

## 0.40.1

### Patch Changes

- fix repo url to use ssh when cloning ([a7ceea8](https://github.com/ryanatkn/fuz_gitops/commit/a7ceea8))

## 0.40.0

### Minor Changes

- rename `SECRET_GITHUB_TOKEN` from `GITHUB_TOKEN_SECRET` ([fb306be](https://github.com/ryanatkn/fuz_gitops/commit/fb306be))

## 0.39.0

### Minor Changes

- add `gro gitops_ready` task ([#31](https://github.com/ryanatkn/fuz_gitops/pull/31))

## 0.38.0

### Minor Changes

- upgrade to use `create_context` ([deab96d](https://github.com/ryanatkn/fuz_gitops/commit/deab96d))

## 0.37.0

### Minor Changes

- bump required node version to `20.17` ([e114227](https://github.com/ryanatkn/fuz_gitops/commit/e114227))

## 0.36.0

### Minor Changes

- upgrade `@ryanatkn/fuz@0.119` from `0.118.2` and `@ryanatkn/moss@0.12` from `0.11.1` ([df573dc](https://github.com/ryanatkn/fuz_gitops/commit/df573dc))

## 0.35.0

### Minor Changes

- upgrade deps ([117e0f4](https://github.com/ryanatkn/fuz_gitops/commit/117e0f4))

## 0.34.0

### Minor Changes

- loosen peer deps temporarily ([a7dc4c7](https://github.com/ryanatkn/fuz_gitops/commit/a7dc4c7))

## 0.33.0

### Minor Changes

- change the gitops config source of truth from a deployment url to the repo url ([#30](https://github.com/ryanatkn/fuz_gitops/pull/30))

## 0.32.0

### Minor Changes

- pin peer deps ([#29](https://github.com/ryanatkn/fuz_gitops/pull/29))
- rename `Repo` from `Deployment` ([#29](https://github.com/ryanatkn/fuz_gitops/pull/29))

## 0.31.1

### Patch Changes

- format repos with multiline strings ([7799fc2](https://github.com/ryanatkn/fuz_gitops/commit/7799fc2))

## 0.31.0

### Minor Changes

- upgrade `@ryanatkn/fuz@0.110.4` from `0.108.4` ([acb7bb4](https://github.com/ryanatkn/fuz_gitops/commit/acb7bb4))

## 0.30.2

### Patch Changes

- add tsconfig `sourceRoot` ([b50c370](https://github.com/ryanatkn/fuz_gitops/commit/b50c370))
- publish src files ([68129cc](https://github.com/ryanatkn/fuz_gitops/commit/68129cc))
- enable tsconfig `declaration` and `declarationMap` ([936beb5](https://github.com/ryanatkn/fuz_gitops/commit/936beb5))

## 0.30.1

### Patch Changes

- improve `gro gitops` path handling and add a banner to the generated `repos.ts` ([f18720d](https://github.com/ryanatkn/fuz_gitops/commit/f18720d))

## 0.30.0

### Minor Changes

- change `$routes/repos.ts` from `$lib/deployments.json` and add `outdir` to `gro gitops` to customize it ([#28](https://github.com/ryanatkn/fuz_gitops/pull/28))

### Patch Changes

- add `sideEffects` to `package.json` ([c91c043](https://github.com/ryanatkn/fuz_gitops/commit/c91c043))

## 0.29.1

### Patch Changes

- upgrade gro with correctly formatted exports ([28379ed](https://github.com/ryanatkn/fuz_gitops/commit/28379ed))

## 0.29.0

### Minor Changes

- support `node@20.12` and later ([46b804b](https://github.com/ryanatkn/fuz_gitops/commit/46b804b))

## 0.28.0

### Minor Changes

- upgrade `node@22.3` and `@fuzdev/gro@0.120.0` ([eca969a](https://github.com/ryanatkn/fuz_gitops/commit/eca969a))

## 0.27.0

### Minor Changes

- throw on 401s in GitHub fetch helpers to abort on invalid tokens ([#24](https://github.com/ryanatkn/fuz_gitops/pull/24))

## 0.26.0

### Minor Changes

- set peer deps for `svelte` and `@sveltejs/kit` ([#23](https://github.com/ryanatkn/fuz_gitops/pull/23)) ([287df05](https://github.com/ryanatkn/fuz_gitops/commit/287df05))

## 0.25.0

### Minor Changes

- upgrade to svelte 5 ([#21](https://github.com/ryanatkn/fuz_gitops/pull/21))
- rename `ModulesNav` from `ModulesMenu` ([#21](https://github.com/ryanatkn/fuz_gitops/pull/21))

### Patch Changes

- add `PageHeader` and `PageFooter` ([#21](https://github.com/ryanatkn/fuz_gitops/pull/21))

## 0.24.0

### Minor Changes

- upgrade deps ([1e0ef29](https://github.com/ryanatkn/fuz_gitops/commit/1e0ef29))

## 0.23.1

### Patch Changes

- format URLs correctly with pathname ([89c315f](https://github.com/ryanatkn/fuz_gitops/commit/89c315f))

## 0.23.0

### Minor Changes

- upgrade `@ryanatkn/fuz@0.91.0` ([1a5a0f7](https://github.com/ryanatkn/fuz_gitops/commit/1a5a0f7))

## 0.22.0

### Minor Changes

- upgrade deps ([32be3d9](https://github.com/ryanatkn/fuz_gitops/commit/32be3d9))

## 0.21.0

### Minor Changes

- upgrade deps ([d6e8234](https://github.com/ryanatkn/fuz_gitops/commit/d6e8234))

## 0.20.1

### Patch Changes

- fix imports ([cf7aecd](https://github.com/ryanatkn/fuz_gitops/commit/cf7aecd))

## 0.20.0

### Minor Changes

- gitops.fuz.dev ([#20](https://github.com/ryanatkn/fuz_gitops/pull/20))

## 0.19.0

### Minor Changes

- upgrade ([205563c](https://github.com/ryanatkn/fuz_gitops/commit/205563c))

## 0.18.0

### Minor Changes

- republish ([9cc181e](https://github.com/ryanatkn/fuz_gitops/commit/9cc181e))

## 0.17.0

### Minor Changes

- upgrade @grogarden/util and switch to use its `fetch_value` ([#18](https://github.com/ryanatkn/fuz_gitops/pull/18))

## 0.16.3

### Patch Changes

- use `selected` instead of `active` for link classes ([1cdc18f](https://github.com/ryanatkn/fuz_gitops/commit/1cdc18f))

## 0.16.2

### Patch Changes

- fix `parse_deployments` to require a `homepage_url` ([d1bccb4](https://github.com/ryanatkn/fuz_gitops/commit/d1bccb4))

## 0.16.1

### Patch Changes

- fix tree nav flex direction ([a1cc247](https://github.com/ryanatkn/fuz_gitops/commit/a1cc247))

## 0.16.0

### Minor Changes

- fix local package `gro gitops` ([#15](https://github.com/ryanatkn/fuz_gitops/pull/15))

### Patch Changes

- add `PageFooter`, `PageHeader`, and page components ([#16](https://github.com/ryanatkn/fuz_gitops/pull/16))
- add tree nav component ([#12](https://github.com/ryanatkn/fuz_gitops/pull/12))

## 0.15.0

### Minor Changes

- query and display CI status ([#17](https://github.com/ryanatkn/fuz_gitops/pull/17))

### Patch Changes

- fix pull request links ([523131f](https://github.com/ryanatkn/fuz_gitops/commit/523131f))

## 0.14.0

### Minor Changes

- rename `DeploymentsTable` from `RepoTable` ([70d4b0d](https://github.com/ryanatkn/fuz_gitops/commit/70d4b0d))

## 0.13.3

### Patch Changes

- make DeploymentsTree full the available width ([19809e1](https://github.com/ryanatkn/fuz_gitops/commit/19809e1))

## 0.13.2

### Patch Changes

- fix local package ([fb802a2](https://github.com/ryanatkn/fuz_gitops/commit/fb802a2))

## 0.13.1

### Patch Changes

- fix deployments.json type ([3bb681a](https://github.com/ryanatkn/fuz_gitops/commit/3bb681a))

## 0.13.0

### Minor Changes

- upgrade gro with src_json ([#13](https://github.com/ryanatkn/fuz_gitops/pull/13))

## 0.12.0

### Minor Changes

- upgrade deps ([b25acb6](https://github.com/ryanatkn/fuz_gitops/commit/b25acb6))

## 0.11.0

### Minor Changes

- rename `ModulesDetail` slot `"nav"` from `"menu"` ([#11](https://github.com/ryanatkn/fuz_gitops/pull/11))

### Patch Changes

- add `DeploymentsTree` ([#11](https://github.com/ryanatkn/fuz_gitops/pull/11))
- add breadcrumb to `ModulesDetail` ([6088428](https://github.com/ryanatkn/fuz_gitops/commit/6088428))

## 0.10.9

### Patch Changes

- fix whitespace ([7de4255](https://github.com/ryanatkn/fuz_gitops/commit/7de4255))

## 0.10.8

### Patch Changes

- add `gitops.task.ts` ([1e2dc8f](https://github.com/ryanatkn/fuz_gitops/commit/1e2dc8f))
- use `if-modified-since` and `last-modified` headers ([68e4f47](https://github.com/ryanatkn/fuz_gitops/commit/68e4f47))

## 0.10.7

### Patch Changes

- improve `PullRequestsDetail` ([9887469](https://github.com/ryanatkn/fuz_gitops/commit/9887469))

## 0.10.6

### Patch Changes

- add `PullRequestsDetail` ([#10](https://github.com/ryanatkn/fuz_gitops/pull/10))

## 0.10.5

### Patch Changes

- fix `ModulesDetail` layout ([c6d69c3](https://github.com/ryanatkn/fuz_gitops/commit/c6d69c3))

## 0.10.4

### Patch Changes

- improve `ModulesDetail` ([4e379a1](https://github.com/ryanatkn/fuz_gitops/commit/4e379a1))

## 0.10.3

### Patch Changes

- fix a link ([00b94f0](https://github.com/ryanatkn/fuz_gitops/commit/00b94f0))

## 0.10.2

### Patch Changes

- show only published deployments ([e61c437](https://github.com/ryanatkn/fuz_gitops/commit/e61c437))

## 0.10.1

### Patch Changes

- rearrange repo table columns ([6041e50](https://github.com/ryanatkn/fuz_gitops/commit/6041e50))

## 0.10.0

### Minor Changes

- upgrade deps ([b6b7f7b](https://github.com/ryanatkn/fuz_gitops/commit/b6b7f7b))

## 0.9.0

### Minor Changes

- upgrade deps ([#9](https://github.com/ryanatkn/fuz_gitops/pull/9))

## 0.8.2

### Patch Changes

- publish sample data ([#8](https://github.com/ryanatkn/fuz_gitops/pull/8))
- add `ModulesDetail.svelte` and `ModulesNav.svelte` ([#8](https://github.com/ryanatkn/fuz_gitops/pull/8))

## 0.8.1

### Patch Changes

- add `package.ts` ([7e888d3](https://github.com/ryanatkn/fuz_gitops/commit/7e888d3))

## 0.8.0

### Minor Changes

- upgrade deps ([2c0164c](https://github.com/ryanatkn/fuz_gitops/commit/2c0164c))

## 0.7.1

### Patch Changes

- log package cache status ([fe97baf](https://github.com/ryanatkn/fuz_gitops/commit/fe97baf))

## 0.7.0

### Minor Changes

- add cache for `gro gitops` ([#7](https://github.com/ryanatkn/fuz_gitops/pull/7))
- snake_case everywhere ([#7](https://github.com/ryanatkn/fuz_gitops/pull/7))

## 0.6.2

### Patch Changes

- add favicon to `DeploymentsTable` ([9c0e326](https://github.com/ryanatkn/fuz_gitops/commit/9c0e326))

## 0.6.1

### Patch Changes

- make `GithubPullRequest` `body` nullable ([77f0ad6](https://github.com/ryanatkn/fuz_gitops/commit/77f0ad6))

## 0.6.0

### Minor Changes

- extract `$lib/github.ts` ([#6](https://github.com/ryanatkn/fuz_gitops/pull/6))
- add `GithubPullRequest` schema and parse fetch response ([#6](https://github.com/ryanatkn/fuz_gitops/pull/6))

## 0.5.2

### Patch Changes

- fix package fetching error handling ([b7cb0df](https://github.com/ryanatkn/fuz_gitops/commit/b7cb0df))

## 0.5.1

### Patch Changes

- add peer dep for @octokit/request ([8dbc32a](https://github.com/ryanatkn/fuz_gitops/commit/8dbc32a))

## 0.5.0

### Minor Changes

- support `pull_requests` for public repos ([#5](https://github.com/ryanatkn/fuz_gitops/pull/5))

## 0.4.0

### Minor Changes

- parse `GitopsConfig` ([1ed8dc4](https://github.com/ryanatkn/fuz_gitops/commit/1ed8dc4))

### Patch Changes

- strict config ([1ed8dc4](https://github.com/ryanatkn/fuz_gitops/commit/1ed8dc4))

## 0.3.0

### Minor Changes

- rename `GitopsConfig` `deployments` from `repos` ([0e16e6f](https://github.com/ryanatkn/fuz_gitops/commit/0e16e6f))

## 0.2.1

### Patch Changes

- fix generated type file path ([49f61b1](https://github.com/ryanatkn/fuz_gitops/commit/49f61b1))

## 0.2.0

### Minor Changes

- update exports ([fb9de5d](https://github.com/ryanatkn/fuz_gitops/commit/fb9de5d))

## 0.1.1

### Patch Changes

- upgrade gro to fix default svelte exports ([33f0f77](https://github.com/ryanatkn/fuz_gitops/commit/33f0f77))

## 0.1.0

### Minor Changes

- init ([408f471](https://github.com/ryanatkn/fuz_gitops/commit/408f471))
