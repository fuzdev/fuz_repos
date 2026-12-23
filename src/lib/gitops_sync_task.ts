import { TaskError, type Task } from '@fuzdev/gro';
import * as s from '@fuzdev/fuz_schema/schema.ts';
import { meta } from '@fuzdev/fuz_schema/meta.ts';
import { format_file } from '@fuzdev/gro/format_file.ts';
import { repo_url_github_owner } from '@fuzdev/fuz_util/package_helpers.ts';
import { posix_join, posix_resolve } from '@fuzdev/fuz_util/path.ts';
import { print_path } from '@fuzdev/gro/paths.ts';
import type { Env } from '@fuzdev/gro/env.ts';
import { load_from_env } from '@fuzdev/gro/env_files.ts';
import { package_json_load } from '@fuzdev/gro/package_json.ts';
import type { SpawnProgram } from '@fuzdev/gro/spawn.ts';
import { st } from '@fuzdev/fuz_util/print.ts';
import type { Logger } from '@fuzdev/fuz_util/log.ts';
import type { Result } from '@fuzdev/fuz_util/result.ts';
import { compactReplacer } from 'svelte-docinfo';

import { fetch_repo_data } from './fetch_repo_data.ts';
import type { RepoJson } from './repo.svelte.ts';
import { create_fs_fetch_value_cache } from './fs_fetch_value_cache.ts';
import { read_path_if_exists, write_path } from './fs_path_helpers.ts';
import type { GitopsConfig } from './gitops_config.ts';
import { resolve_gitops_repos, type GitopsTaskDeps } from './gitops_task_helpers.ts';
import {
	local_repos_load,
	local_repos_resolve,
	manifest_is_absent_or_dev_root,
	type LocalRepoPath
} from './local_repo.ts';
import { local_repo_load_with_library, type LocalRepoWithLibrary } from './local_repo_library.ts';
import { load_repos_status, to_repos_command } from './repos_status_load.ts';
import { check_gen_readiness } from './repo_readiness.ts';
import type { ReposOperations } from './operations.ts';
import { create_repos_operations } from './operations_defaults.ts';

// TODO add flag to ignore or invalidate cache -- no-cache? clean?

export const GitopsSyncTaskArgs = s.object({
	registry: s.optional(
		meta(s.string, {
			description:
				'path to the repos.toml registry, when `repos` would not find it walking up from the cwd'
		})
	),
	outdir: s.optional(
		meta(s.string, {
			description:
				'path to the directory for the generated files, defaults to the SvelteKit routes directory'
		})
	),
	check: s.with_default(
		meta(s.boolean, {
			description:
				'report whether the repos are ready to generate from, as of the local refs and installed dependencies, and exit non-zero if a real run would refuse; fetches nothing, needs no token, and writes nothing'
		}),
		false
	),
	allow_dirty: s.with_default(
		meta(s.boolean, {
			description:
				'read repos off their registry branch, dirty, or mid-operation as they sit, warning instead of refusing'
		}),
		false
	)
});
export type GitopsSyncTaskArgs = s.Infer<typeof GitopsSyncTaskArgs>;

/** What the task made by `create_gitops_sync_task` takes from the project's task file. */
export interface GitopsSyncTaskDeps extends GitopsTaskDeps {
	/**
	 * Reads each repo's commit and status for the library analysis's cache, so the variables a
	 * local git reads are enough, gro's `GIT_LOCAL_PASS_ENV`.
	 */
	git: SpawnProgram;
	/**
	 * Holds `SECRET_GITHUB_API_TOKEN` when the process has it. The project's `.env` is read
	 * next, then `../.env`.
	 */
	env: Pick<Env, 'get'>;
}

/**
 * Makes the task that generates the dashboard's site data (`repos.json` and `repos.ts`) from
 * each configured repo's working tree and its GitHub CI status and pull requests, then runs
 * `gen` when `repos.json` changed. It never moves a repo, and refuses one that isn't ready to
 * generate from (`check_gen_readiness`). It also refuses one that isn't on GitHub, or without the
 * installed dependencies the library analysis reads. When every GitHub request failed it fails
 * too, leaving the site data as it was.
 *
 * Its `repos` fetches, running git against the remotes with the user's ssh agent and
 * credential helpers, so pass that program the whole environment.
 *
 * @param get_deps - opens the task's handles, called when it runs, so its help needs none
 */
export const create_gitops_sync_task = (
	get_deps: () => GitopsSyncTaskDeps
): Task<GitopsSyncTaskArgs> => ({
	// a task and not a `.gen.` file because it makes network calls
	summary: 'generates UI data from repo metadata, reading each repo as it sits',
	Args: GitopsSyncTaskArgs,
	run: async (ctx) => {
		const { task_args, log, invoke_task } = ctx;
		const task_deps = get_deps();
		const { config, fs_paths } = task_deps;
		const root = fs_paths.project.path;
		// `ctx.svelte_config` is a lazy getter, so it's only read when `outdir` isn't provided
		const {
			registry,
			outdir = (await ctx.svelte_config).routes_path,
			check,
			allow_dirty
		} = task_args;

		// The generated `repos.json` is the host project's site data, so a public host
		// must never carry a private repo's metadata: `host` refuses the private repos
		// the registry declares, before any fetch.
		const package_json = await package_json_load(fs_paths);

		const prepared = await prepare_gitops_sync(
			{
				config,
				registry,
				host: { name: package_json.name, private: package_json.private === true },
				check,
				allow_dirty,
				log
			},
			create_gitops_sync_deps(task_deps)
		);
		if (!prepared) return;
		const { local_repos, token } = prepared;

		const outfile_json = posix_join(posix_resolve(root, outdir), 'repos.json');
		const outfile_ts = posix_join(posix_resolve(root, outdir), 'repos.ts');

		const cache = await create_fs_fetch_value_cache(fs_paths, 'repos');

		log.info('fetching remote repo data');
		const repos_json = await fetch_repo_data({
			local_repos,
			token,
			cache: cache.data,
			log,
			fetch: globalThis.fetch
		});

		// TODO should package_json be provided in the Gro task/gen contexts? check if it's always loaded
		const repo_specifier =
			package_json.name === '@fuzdev/fuz_repos'
				? '#lib/repo.svelte.ts'
				: '@fuzdev/fuz_repos/repo.svelte.ts';

		log.info(`generating ${outfile_json} and ${outfile_ts}`);

		// Generate repos.json with the raw data
		const json_contents = format_file(serialize_repos_json(repos_json), {
			lang: 'json'
		});
		const existing_json = await read_path_if_exists(fs_paths, outfile_json);
		const json_changed = existing_json !== json_contents;
		if (json_changed) {
			log.info(`writing changes to ${print_path(outfile_json, root)}`);
			await write_path(fs_paths, outfile_json, json_contents);
		} else {
			log.info(`no changes to ${print_path(outfile_json, root)}`);
		}

		// Generate repos.ts that imports from repos.json
		const ts_contents = `
			// generated by gitops_sync - do not edit

			import type {RepoJson} from '${repo_specifier}';

			import json from './repos.json' with {type: 'json'};

			export const repos_json: Array<RepoJson> = json as unknown as Array<RepoJson>;
		`;
		// TODO think about possibly using the `gen` functionality in this task, not sure what the API design could look like
		const formatted_ts = format_file(ts_contents, { filepath: outfile_ts });
		const existing_ts = await read_path_if_exists(fs_paths, outfile_ts);
		if (existing_ts === formatted_ts) {
			log.info(`no changes to ${print_path(outfile_ts, root)}`);
		} else {
			log.info(`writing changes to ${print_path(outfile_ts, root)}`);
			await write_path(fs_paths, outfile_ts, formatted_ts);
		}

		if (json_changed) {
			await invoke_task('gen');
		}

		const changed = await cache.save();
		if (changed) {
			log.info('repos cache updated');
		} else {
			log.info('repos cache did not change');
		}
	}
});

/**
 * Serializes the site data for `repos.json`, unformatted. Each repo's `library_json` is
 * compacted with svelte-docinfo's `compactReplacer`, the format its schema reads back.
 *
 * Only `library_json` is compacted. The replacer drops `false` and empty arrays, which
 * elsewhere would strip a pull request's `draft: false`, an empty `pull_requests`, and
 * `package.json` fields like `private: false`.
 *
 * `library_json` round-trips on its own rather than in one replacer pass, because its
 * `pkg_json` shares nested objects (`exports`, `repository`) with the full `package_json`. A
 * replacer keyed on object identity would compact those there too.
 *
 * @nodocs
 */
export const serialize_repos_json = (repos_json: Array<RepoJson>): string =>
	JSON.stringify(
		repos_json.map((repo_json) => ({
			...repo_json,
			library_json: JSON.parse(JSON.stringify(repo_json.library_json, compactReplacer))
		}))
	);

/**
 * The side effects `prepare_gitops_sync` reaches through, injectable for tests.
 *
 * @nodocs
 */
export interface GitopsSyncDeps {
	/** Runs `repos status`. */
	repos_ops: ReposOperations;
	/** Loads each resolved repo with its library as it sits (`local_repo_load_with_library`). */
	load_repos: (options: {
		local_repo_paths: Array<LocalRepoPath>;
		log?: Logger;
	}) => Promise<Array<LocalRepoWithLibrary>>;
	/** Reads `SECRET_GITHUB_API_TOKEN`; `undefined` when it isn't set. */
	load_token: () => Promise<string | undefined>;
	/** Whether a path exists, for the analysis-setup check. */
	exists: (path: string) => Promise<boolean>;
	/** Reads a file as UTF-8, for the analysis-setup check. */
	read_file: (path: string) => Promise<string>;
}

const create_gitops_sync_deps = ({
	fs_paths,
	repos,
	git,
	env
}: GitopsSyncTaskDeps): GitopsSyncDeps => ({
	repos_ops: create_repos_operations(repos),
	load_repos: ({ local_repo_paths, log }) =>
		local_repos_load(local_repo_paths, (local_repo_path) =>
			local_repo_load_with_library({ fs_paths, git }, local_repo_path, log)
		),
	// searches the process env, the project's `.env`, then the parent directory's `.env`,
	// which SvelteKit's env modules don't, so it doesn't use them
	load_token: () =>
		load_from_env(
			fs_paths,
			{ SECRET_GITHUB_API_TOKEN: env.get('SECRET_GITHUB_API_TOKEN') },
			'SECRET_GITHUB_API_TOKEN',
			['.env', '../.env']
		),
	exists: async (path) => {
		const opened = await fs_paths.open_path(path);
		return opened.dir.exists(opened.path);
	},
	read_file: async (path) => {
		const opened = await fs_paths.open_path(path);
		return opened.dir.read_text(opened.path);
	}
});

/**
 * Everything `gitops_sync` does before it fetches from GitHub, in order:
 *
 * 1. resolves the config's repos from local refs (`resolve_gitops_repos`)
 * 2. refuses, before any network, a repo that isn't ready to generate from
 *    (`check_gen_readiness`), that isn't on GitHub, or that lacks the installed dependencies the
 *    library analysis reads; `allow_dirty` excuses neither of the last two
 * 3. reads `SECRET_GITHUB_API_TOKEN`
 * 4. fetches the repos from origin, then resolves them and checks their readiness again
 * 5. loads each repo as it sits, with its library
 *
 * With `check` it stops after step 2: it logs the warnings, and throws if that step refuses.
 *
 * @returns the loaded repos and the token, or `null` when `check` passed
 * @throws {TaskError} if resolving, fetching, or loading fails, a repo isn't ready, isn't on GitHub,
 * or lacks its dependencies, or the token is missing
 * @nodocs
 */
export const prepare_gitops_sync = async (
	options: {
		config: GitopsConfig;
		registry?: string;
		host?: { name: string; private: boolean };
		check?: boolean;
		allow_dirty?: boolean;
		log: Logger;
	},
	deps: GitopsSyncDeps
): Promise<{ local_repos: Array<LocalRepoWithLibrary>; token: string } | null> => {
	const { config, registry, host, check = false, allow_dirty = false, log } = options;
	const { repos_ops, load_repos, load_token, exists, read_file } = deps;
	const repos_command = to_repos_command(registry);

	const { keys, report, local_repo_paths } = await resolve_gitops_repos(repos_ops, {
		config,
		registry,
		host,
		log
	});

	const local = check_gen_readiness({ report, keys, allow_dirty, repos_command });
	const setup = await check_analysis_setup({ local_repo_paths, exists, read_file });
	const refusals: Array<string> = [];
	if (!local.ok) refusals.push(local.message);
	const not_on_github = local_repo_paths.filter((r) => repo_url_github_owner(r.repo_url) === null);
	if (not_on_github.length > 0) {
		const lines = not_on_github.map((r) => `${r.repo_name}: ${r.repo_url}`);
		refusals.push(
			`not generating the site data: these repos aren't on GitHub:\n  ${lines.join('\n  ')}`
		);
	}
	if (!setup.ok) refusals.push(setup.message);
	if (check) {
		log_gen_warnings(local.warnings, log);
		if (refusals.length > 0) throw new TaskError(refusals.join('\n'));
		log.info(st('green', `all ${keys.length} repos are ready to generate the site data from`));
		return null;
	}
	if (refusals.length > 0) throw new TaskError(refusals.join('\n'));

	const token = await load_token();
	if (!token) {
		throw new TaskError('the env var SECRET_GITHUB_API_TOKEN was not found');
	}

	log.info(`fetching ${keys.length} repos from origin`);
	const fetched = await load_repos_status({ keys, registry, fetch: true, repos_ops });
	if (!fetched.ok) {
		throw new TaskError(`fetching the repos failed: ${fetched.message}`);
	}
	const resolved = local_repos_resolve({ keys, report: fetched.report, host, registry });
	if (!resolved.ok) {
		throw new TaskError(resolved.message);
	}
	const checked = check_gen_readiness({
		report: fetched.report,
		keys,
		allow_dirty,
		repos_command
	});
	log_gen_warnings(checked.warnings, log);
	if (!checked.ok) throw new TaskError(checked.message);

	const local_repos = await load_repos({ local_repo_paths: resolved.value, log });
	return { local_repos, token };
};

const log_gen_warnings = (warnings: Array<string>, log: Logger): void => {
	if (warnings.length === 0) return;
	log.warn(st('yellow', "read as they sit, beside origin's CI:"));
	for (const line of warnings) log.warn(st('yellow', `  ${line}`));
};

/**
 * Refuses each npm repo whose dependencies the library analysis couldn't
 * read (`analysis_setup_gap`), since it would read their types as `any`. gro can cache the
 * analysis at `.gro/library.json` keyed on the repo's commit, so a degraded one can outlive
 * the fix until the repo's next commit.
 */
const check_analysis_setup = async (options: {
	local_repo_paths: ReadonlyArray<LocalRepoPath>;
	exists: GitopsSyncDeps['exists'];
	read_file: GitopsSyncDeps['read_file'];
}): Promise<Result<object, { message: string; lines: Array<string> }>> => {
	const { local_repo_paths, exists, read_file } = options;
	const lines: Array<string> = [];
	for (const { repo_name, repo_dir } of local_repo_paths) {
		const gap = await analysis_setup_gap(repo_dir, exists, read_file);
		if (gap) lines.push(`${repo_name}: no ${gap.missing} — run ${gap.fix} in ${repo_dir}`);
	}
	if (lines.length === 0) return { ok: true };
	const message =
		"not generating the site data: the library analysis would read these repos' external types as `any`, " +
		"and gro can cache it at `.gro/library.json` until the repo's next commit, so each must have its " +
		`dependencies installed:\n  ${lines.join('\n  ')}\n` +
		'A `.gro/library.json` already cached at the current commit by an analysis without them ' +
		'stays after the fix — delete it to re-analyze.';
	return { ok: false, message, lines };
};

/**
 * What a repo lacks for the library analysis to resolve its dependencies' types, and the fix:
 * `node_modules`, or, when its `tsconfig.json` extends `$app/tsconfig`, SvelteKit's generated
 * `node_modules/$app/tsconfig.json` (written by `svelte-kit sync`, which `gro sync` runs). The
 * second lives inside the first, so a repo without `node_modules` reports only that, with both
 * fixes when it needs both. `null` when nothing is missing, or for a repo that's never analyzed:
 * one without a `package.json`, or one `local_repo_load` loads as a `cargo` repo.
 */
const analysis_setup_gap = async (
	repo_dir: string,
	exists: GitopsSyncDeps['exists'],
	read_file: GitopsSyncDeps['read_file']
): Promise<{ missing: string; fix: string } | null> => {
	const package_json_path = posix_join(repo_dir, 'package.json');
	if (!(await exists(package_json_path))) return null;
	if (
		(await exists(posix_join(repo_dir, 'Cargo.toml'))) &&
		manifest_is_absent_or_dev_root(await read_file(package_json_path))
	) {
		return null;
	}
	const tsconfig_path = posix_join(repo_dir, 'tsconfig.json');
	const extends_kit =
		(await exists(tsconfig_path)) && (await read_file(tsconfig_path)).includes('$app/tsconfig');
	if (!(await exists(posix_join(repo_dir, 'node_modules')))) {
		return {
			missing: '`node_modules`',
			fix: extends_kit ? '`npm install` then `gro sync`' : '`npm install`'
		};
	}
	const kit_tsconfig = 'node_modules/$app/tsconfig.json';
	if (extends_kit && !(await exists(posix_join(repo_dir, kit_tsconfig)))) {
		return { missing: `\`${kit_tsconfig}\``, fix: '`gro sync`' };
	}
	return null;
};
