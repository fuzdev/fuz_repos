---
'@fuzdev/fuz_repos': minor
---

feat!: make the gitops tasks from factories a project calls with its config and handles, so fuz_repos imports no `node:` builtin and picks no program's environment

- replace each `export * from '@fuzdev/fuz_repos/gitops_plan.task.ts'` with a task file that calls `create_gitops_plan_task` from `gitops_plan_task.ts`, and so on for the six tasks; the README has an example
- drop `--config` from commands; the task file imports the config. A config exported as a function is refused, so export the object
- `gitops_config.ts` loses `load_gitops_config`, `validate_gitops_config_module`, `GitopsConfigModule`, and `CreateGitopsConfig`, `gitops_constants.ts` loses `GITOPS_CONFIG_PATH_DEFAULT`, and `parse_gitops_config` takes the config alone
- `LocalRepo` has no `library`: its name is `package_json.name`, and its URL `entry.url`. `LocalRepoWithLibrary` from `local_repo_library.ts` adds `library_json`
- the `default_*_operations` are replaced by `create_*_operations` factories over `fs_paths` and programs, and the functions that read or write files take `fs_paths` first
- a changeset file that can't be read fails the plan, where it was skipped
- peer on `@fuzdev/gro` `>=0.245.0`, whose `create_fs_paths(fs)` needs no `HOME`
