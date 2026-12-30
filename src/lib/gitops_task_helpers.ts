/**
 * How the gitops tasks get their repos: the handles a project's task file passes in, and the
 * steps from registry entries to checkouts and loaded packages. The tasks that plan, release,
 * validate, analyze and run work over every owned repo in the registry
 * (`resolve_registry_repos`). The dashboard's sync works over the keys its config lists
 * (`resolve_gitops_repos`). Nothing here moves a branch or a working tree.
 *
 * @module
 */

import { TaskError } from '@fuzdev/gro';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';
import type { SpawnProgram } from '@fuzdev/gro/spawn.ts';
import { st } from '@fuzdev/fuz_util/print.ts';
import type { Logger } from '@fuzdev/fuz_util/log.ts';
import { format_error_detail } from '@fuzdev/gro/error_detail.ts';

import { parse_gitops_config, type GitopsConfig } from './gitops_config.ts';
import {
	local_repo_has_manifest,
	local_repo_load,
	local_repos_find_shared_names,
	local_repos_load,
	local_repos_resolve,
	local_repos_resolve_registry,
	repo_is_npm,
	type LocalRepo,
	type LocalRepoPath
} from './local_repo.ts';
import { load_repos_status } from './repos_status_load.ts';
import { format_readiness_block, repos_not_at_rest } from './repo_readiness.ts';
import type { ReposStatusReport } from './repos_status.ts';
import type { ReposOperations } from './operations.ts';

/**
 * What every gitops task takes from the project's task file, which opens each handle in the
 * `get_deps` it passes. That's called when the task runs, so its help needs no handles.
 */
export interface GitopsTaskDeps {
	/** Opens the repos' files and any `--outfile`; `create_fs_paths(fs)`. */
	fs_paths: FsPaths;
	/**
	 * The `repos` binary, `null` when it isn't on `PATH`, which the task reports with how to
	 * install it.
	 *
	 * The sync and release tasks have it fetch, running git with the user's ssh agent and
	 * credential helpers, so pass it the whole environment there.
	 * `spawn.find('repos', REPOS_PROGRAM_OPTIONS)` is enough for the others.
	 */
	repos: SpawnProgram | null;
}

export interface ResolveGitopsReposOptions {
	config: GitopsConfig;
	/** A `repos.toml` to use instead of the one `repos` finds from the cwd. */
	registry?: string;
	/**
	 * Fetch each repo from origin first (`repos status --fetch`), so the report's relations to
	 * origin are current where the fetch succeeds. It updates remote-tracking refs and moves no
	 * branch.
	 */
	fetch?: boolean;
	/**
	 * The package whose generated data the run writes; when it's public, a
	 * private repo in the config fails the resolve.
	 */
	host?: { name: string; private: boolean };
	log?: Logger;
}

/**
 * Refuses a task file that still passes a `config` to a task that works over the whole
 * registry. A config used to pick the task's repos, and gro runs a task file without
 * typechecking it, so without this a leftover one would be ignored and the task would reach
 * every owned repo with no word of it.
 *
 * @param task_name - the task, as its file is named, like `gitops_plan`
 * @throws {TaskError} if `deps` has a `config`
 */
export const refuse_gitops_config = (deps: object, task_name: string): void => {
	if ('config' in deps) {
		throw new TaskError(
			`${task_name} takes no \`config\`: it works over every owned repo in the registry that isn't archived, where it took the config's list. Drop \`config\` from the task file, and the import of gitops.config.ts with it. Only gitops_sync takes one.`
		);
	}
};

/** How a task's `load_repos` loads the registry's repos (`get_registry_ready`). */
export interface LoadRegistryReposOptions {
	/** A `repos.toml` to use instead of the one `repos` finds from the cwd. */
	registry?: string;
	/**
	 * Fetch each repo from origin first (`repos status --fetch`), so the report's relations to
	 * origin are current where the fetch succeeds. It updates remote-tracking refs and moves no
	 * branch.
	 */
	fetch?: boolean;
	log?: Logger;
}

/**
 * Resolves every owned repo in the registry to its checkout through `repos status` with no
 * targets, in the report's order, which is by key (`local_repos_resolve_registry`). It writes nothing but
 * what a `fetch` does.
 *
 * @throws {TaskError} if `repos status` fails, a repo isn't cloned or can't be probed, or the
 * registry has no owned repo
 */
export const resolve_registry_repos = async (
	repos_ops: ReposOperations,
	options: LoadRegistryReposOptions = {}
): Promise<{ report: ReposStatusReport; local_repo_paths: Array<LocalRepoPath> }> => {
	const { registry, fetch, log } = options;
	log?.info(
		fetch
			? "fetching the registry's repos and reading their state from `repos status --fetch`"
			: "reading the state of the registry's repos from `repos status`"
	);
	const loaded = await load_repos_status({ registry, fetch, repos_ops });
	if (!loaded.ok) {
		throw new TaskError(loaded.message);
	}
	const { report } = loaded;

	const resolved = local_repos_resolve_registry({ report, registry });
	if (!resolved.ok) {
		throw new TaskError(resolved.message);
	}
	if (resolved.value.length === 0) {
		throw new TaskError('The registry has no owned repo that is not archived');
	}
	return { report, local_repo_paths: resolved.value };
};

/**
 * Resolves the registry's repos (`resolve_registry_repos`) and loads each from its manifest
 * as its working tree sits (`local_repo_load`), with no module analysis. A repo with neither a
 * `package.json` nor a `Cargo.toml` is left out and named in a log line, since it can take no
 * part in a plan.
 *
 * @throws {TaskError} if resolving the repos or loading one fails, or two repos have one
 * package name
 */
export const get_registry_ready = async (
	{ repos_ops, fs_paths }: { repos_ops: ReposOperations; fs_paths: Pick<FsPaths, 'open_path'> },
	options: LoadRegistryReposOptions = {}
): Promise<{ local_repos: Array<LocalRepo>; report: ReposStatusReport }> => {
	const { local_repo_paths, report } = await resolve_registry_repos(repos_ops, options);
	const has_manifest = await Promise.all(
		local_repo_paths.map((p) => local_repo_has_manifest(fs_paths, p))
	);
	const with_manifest = local_repo_paths.filter((_, i) => has_manifest[i]);
	const skipped = local_repo_paths.filter((_, i) => !has_manifest[i]);
	if (skipped.length) {
		options.log?.info(
			`leaving out ${skipped.length === 1 ? 'a repo' : `${skipped.length} repos`} with no package.json or Cargo.toml: ${skipped.map((p) => p.repo_name).join(', ')}`
		);
	}
	const local_repos = await local_repos_load(with_manifest, (local_repo_path) =>
		local_repo_load(fs_paths, local_repo_path)
	);
	const shared = local_repos_find_shared_names(local_repos);
	if (shared.length) {
		throw new TaskError(
			`${shared.length === 1 ? 'a package name is' : 'package names are'} shared by more than one repo, and a plan keys each repo by its package name:\n  ${shared.map((s) => `\`${s.name}\`: ${s.keys.join(', ')}`).join('\n  ')}`
		);
	}
	return { local_repos, report };
};

/**
 * Resolves the gitops config's registry keys to their checkouts through `repos status`, in
 * config order. It writes nothing but what a `fetch` does.
 *
 * @throws {TaskError} if the config is invalid or lists no repos, `repos status` fails, or
 * `local_repos_resolve` refuses a repo
 */
export const resolve_gitops_repos = async (
	repos_ops: ReposOperations,
	options: ResolveGitopsReposOptions
): Promise<{
	keys: Array<string>;
	report: ReposStatusReport;
	local_repo_paths: Array<LocalRepoPath>;
}> => {
	const { config, registry, fetch, host, log } = options;
	const keys = to_config_keys(config);
	if (keys.length === 0) {
		throw new TaskError('No repos are configured in the gitops config');
	}

	log?.info(
		fetch
			? `fetching ${keys.length} repos and reading their state from \`repos status --fetch\``
			: `reading the state of ${keys.length} repos from \`repos status\``
	);
	log?.debug('repos status targets', keys);
	const loaded = await load_repos_status({ keys, registry, fetch, repos_ops });
	if (!loaded.ok) {
		throw new TaskError(loaded.message);
	}
	const { report } = loaded;

	const resolved = local_repos_resolve({ keys, report, host, registry });
	if (!resolved.ok) {
		throw new TaskError(resolved.message);
	}

	return { keys, report, local_repo_paths: resolved.value };
};

/**
 * Logs each npm repo that isn't at rest, and how, or nothing when every one is. The lines are
 * warnings, which go to stderr, so a document on stdout stays clean.
 *
 * @param now - unix seconds (defaults to the clock)
 */
export const log_readiness_block = (
	local_repos: ReadonlyArray<LocalRepo>,
	log: Logger,
	now: number = Math.floor(Date.now() / 1000)
): void => {
	const not_ready = repos_not_at_rest(local_repos.filter(repo_is_npm).map((r) => r.entry));
	for (const line of format_readiness_block(not_ready, now)) {
		log.warn(st('yellow', line));
	}
};

const to_config_keys = (config: GitopsConfig): Array<string> => {
	try {
		return parse_gitops_config(config).repos;
	} catch (err) {
		// an invalid config is the user's to fix, not an unexpected task failure
		throw new TaskError(format_error_detail(err));
	}
};
