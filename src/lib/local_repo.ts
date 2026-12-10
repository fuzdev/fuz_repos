import { format_error_detail } from '@fuzdev/gro/error_detail.ts';
import { library_json_from_modules, type LibraryJson } from '@fuzdev/fuz_util/library_json.ts';
import { PackageJson } from '@fuzdev/fuz_util/package_json.ts';
import * as s from '@fuzdev/fuz_schema/schema.ts';
import type { Result } from '@fuzdev/fuz_util/result.ts';
import { Library } from '@fuzdev/fuz_ui/library.svelte.ts';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TaskError } from '@fuzdev/gro';
import { library_load_from_repo } from '@fuzdev/gro/library_load.ts';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';
import type { SpawnProgram } from '@fuzdev/gro/spawn.ts';
import type { Logger } from '@fuzdev/fuz_util/log.ts';
import { map_concurrent_settled } from '@fuzdev/fuz_util/async.ts';

import { gitops_config_leaked_private_repos } from './gitops_config.ts';
import type { ReposEntryStatus, ReposStatusReport } from './repos_status.ts';
import { GITOPS_CONCURRENCY_DEFAULT } from './gitops_constants.ts';
import { cargo_toml_load } from './cargo_toml.ts';
import { to_repos_command } from './repos_status_load.ts';

/**
 * Fully loaded local repo with `Library` and extracted dependency data.
 * Does not extend `LocalRepoPath` - `Library` is source of truth for name/repo_url/etc.
 */
export interface LocalRepo {
	/**
	 * Which packaging ecosystem the repo belongs to. `npm` repos (with a
	 * `package.json`) take part in the changeset publishing cascade; `cargo` repos
	 * (a Rust `Cargo.toml`, no `package.json`) are dashboard-only — fetched and
	 * rendered like any repo but excluded from publishing/analysis. See
	 * `repo_is_npm`.
	 */
	kind: 'npm' | 'cargo';
	library: Library;
	/** The repo's full `package.json` (with `dependencies`/`devDependencies`). */
	package_json: PackageJson;
	repo_dir: string;
	/**
	 * The repo's registry entry as `repos status --json` reported it: its
	 * `branch`, `visibility`, `ci`, and `archived`, and its git state.
	 */
	entry: ReposEntryStatus;
	dependencies?: Map<string, string>;
	dev_dependencies?: Map<string, string>;
	peer_dependencies?: Map<string, string>;
}

/**
 * A configured repo resolved through `repos status`: present on disk, before
 * its library is loaded. See `local_repos_resolve`.
 */
export interface LocalRepoPath {
	/** The repo's registry key (for display/logging before `Library` is loaded). */
	repo_name: string;
	/** The workspace root joined with the entry's `dir`. */
	repo_dir: string;
	/** The registry's HTTPS URL for the repo. */
	repo_url: string;
	/** The repo's registry entry as `repos status --json` reported it. */
	entry: ReposEntryStatus;
}

/**
 * Resolves a gitops config's registry keys against a `repos status` report,
 * in config order. Every key must name an owned repo that's present and was
 * probed; each that doesn't is a problem, and any problem fails the whole
 * resolve, naming them all.
 *
 * @param options.keys - the config's registry keys, in config order
 * @param options.report - `repos status <keys…> --json`'s report
 * @param options.host - the package whose generated data the run writes; when public, a private repo is a problem (`gitops_config_leaked_private_repos`)
 * @param options.registry - the `--registry` the report was made with, repeated in the hints
 * @returns the repos in config order, or a message listing every problem
 */
export const local_repos_resolve = (options: {
	keys: ReadonlyArray<string>;
	report: ReposStatusReport;
	host?: { name: string; private: boolean };
	registry?: string;
}): Result<{ value: Array<LocalRepoPath> }, { message: string; problems: Array<string> }> => {
	const { keys, report, host, registry } = options;
	const repos_command = to_repos_command(registry);
	const by_key = new Map(report.entries.map((e) => [e.key, e] as const));

	const problems: Array<string> = [];
	const resolved: Array<LocalRepoPath> = [];
	for (const key of keys) {
		const entry = by_key.get(key);
		if (!entry) {
			// `repos` also takes a dir name or path as a target, reporting the entry by its key
			const by_dir = report.entries.find((e) => e.dir === key);
			problems.push(
				by_dir
					? `\`${key}\` is the dir of \`${by_dir.key}\`, not a registry key — list \`${by_dir.key}\``
					: `\`${key}\` isn't in the \`repos status\` report — is it a registry key?`
			);
			continue;
		}
		const repo_dir = join(report.workspace, entry.dir);
		if (entry.kind === 'reference') {
			problems.push(`\`${key}\` is a third-party reference, not an owned repo`);
		} else if (entry.presence.kind === 'missing') {
			problems.push(
				`\`${key}\` is missing at ${repo_dir} — \`${repos_command} sync ${key}\` clones it`
			);
		} else if (entry.presence.kind === 'not_a_repo') {
			problems.push(`\`${key}\`: ${repo_dir} isn't a git repo`);
		} else if (entry.probe_error !== null) {
			problems.push(`\`${key}\`: probing ${repo_dir} failed: ${entry.probe_error.message}`);
		} else {
			resolved.push({ repo_name: key, repo_dir, repo_url: entry.url, entry });
		}
	}

	if (host) {
		const configured = keys.map((k) => by_key.get(k)).filter((e) => e !== undefined);
		for (const leaked of gitops_config_leaked_private_repos(configured, host.private)) {
			problems.push(
				`\`${leaked.key}\` is private, and ${host.name} is a public package whose generated repos.json would publish its metadata`
			);
		}
	}

	if (problems.length) {
		return {
			ok: false,
			message: `${problems.length === 1 ? 'a configured repo' : 'configured repos'} can't be loaded:\n  ${problems.join('\n  ')}`,
			problems
		};
	}
	return { ok: true, value: resolved };
};

/**
 * Options for loading resolved repos (`local_repo_load`, `local_repos_load`).
 */
export type LocalRepoLoadOptions = {
	log?: Logger;
} & (
	| {
			/**
			 * Whether an npm repo's library carries its modules. `true` runs gro's
			 * `library_load_from_repo` — the svelte-docinfo analysis, cached at
			 * `.gro/library.json` in the repo at a clean commit — for the dashboard,
			 * which renders each repo's `source_json`. A `cargo` repo never has modules.
			 */
			modules: true;
			/** Reads each repo's files and writes the analysis cache, from the task's root. */
			fs_paths: FsPaths;
			/** Reads each repo's commit and status for the analysis cache, built at the task's root. */
			git: SpawnProgram;
	  }
	| {
			/**
			 * Reads the `package.json` alone into a `Library` with no modules, analyzing
			 * and writing nothing: the publishing and dependency tasks read only the
			 * package's name, version, and dependencies.
			 */
			modules: false;
	  }
);

/**
 * Loads a resolved repo as its working tree sits (the tasks read where each
 * repo sits from `repos status`, and `repos sync` moves them). Moves no ref.
 *
 * 1. Loads `library_json`, with the module analysis or without it (`modules`)
 * 2. Creates `Library` and extracts dependency maps
 *
 * A repo with a Rust `Cargo.toml` and no `package.json`, or only a private,
 * versionless one (a development root), loads as a dashboard-only `cargo`
 * repo instead.
 *
 * @throws {TaskError} if the `package.json` or the analysis fails
 */
export const local_repo_load = async (
	options: LocalRepoLoadOptions & { local_repo_path: LocalRepoPath }
): Promise<LocalRepo> => {
	const { local_repo_path, log } = options;
	const { entry, repo_dir, repo_name } = local_repo_path;

	// A Rust repo whose `package.json` is absent, or only a private dev root with no `version`
	// (tsv's), isn't an npm package and can't be analyzed as a library. Load it as a
	// dashboard-only `cargo` repo (CI, PRs, identity) that publishing/analysis skips. Anything
	// else falls through to the npm loader below, whose error covers a genuinely missing,
	// unreadable, or versionless manifest.
	if (
		existsSync(join(repo_dir, 'Cargo.toml')) &&
		(await package_json_is_absent_or_dev_root(repo_dir))
	) {
		return local_repo_load_cargo({ local_repo_path });
	}

	let library_json: LibraryJson;
	let package_json: PackageJson;
	try {
		({ library_json, package_json } = options.modules
			? await library_load_from_repo({ fs_paths: options.fs_paths, git: options.git }, repo_dir, {
					log
				})
			: await library_load_manifest(repo_dir));
	} catch (err) {
		throw new TaskError(
			`Failed to load library metadata for repo "${repo_name}" in ${repo_dir}: ${format_error_detail(err)}`
		);
	}
	const library = new Library(library_json);

	const local_repo: LocalRepo = {
		kind: 'npm',
		library,
		package_json,
		repo_dir,
		entry
	};

	// Extract dependencies from the full package_json
	if (package_json.dependencies) {
		local_repo.dependencies = new Map(Object.entries(package_json.dependencies));
	}
	if (package_json.devDependencies) {
		local_repo.dev_dependencies = new Map(Object.entries(package_json.devDependencies));
	}
	if (package_json.peerDependencies) {
		local_repo.peer_dependencies = new Map(Object.entries(package_json.peerDependencies));
	}

	return local_repo;
};

/**
 * Whether a repo has no `package.json`, or one that's `private` with no
 * `version`: a development root that never publishes. An unreadable or
 * malformed manifest is neither, so the npm loader reports it.
 */
const package_json_is_absent_or_dev_root = async (repo_dir: string): Promise<boolean> => {
	const package_json_path = join(repo_dir, 'package.json');
	if (!existsSync(package_json_path)) return true;
	let parsed: unknown;
	try {
		parsed = JSON.parse(await readFile(package_json_path, 'utf8'));
	} catch {
		return false;
	}
	if (typeof parsed !== 'object' || parsed === null) return false;
	const { private: is_private, version } = parsed as Record<string, unknown>;
	return is_private === true && version === undefined;
};

/**
 * Reads an npm repo's `package.json` into a `LibraryJson` with no modules,
 * validated as gro's `library_load_from_repo` validates it, without the
 * analysis or its cache.
 */
const library_load_manifest = async (
	repo_dir: string
): Promise<{ library_json: LibraryJson; package_json: PackageJson }> => {
	const package_json_path = join(repo_dir, 'package.json');
	const package_json = s.parse_or_throw(
		PackageJson,
		JSON.parse(await readFile(package_json_path, 'utf8'))
	);
	if (!package_json.name) throw Error(`missing \`name\` in ${package_json_path}`);
	if (!package_json.version) throw Error(`missing \`version\` in ${package_json_path}`);
	return { library_json: library_json_from_modules(package_json, []), package_json };
};

/**
 * Whether a repo is an npm package and so participates in publishing and
 * dependency analysis. Non-npm repos (e.g. Rust `cargo` repos) are still
 * rendered on the dashboard, but excluded from the changeset cascade.
 */
export const repo_is_npm = (repo: LocalRepo): boolean => repo.kind === 'npm';

/**
 * Loads a non-npm Rust repo as a dashboard-only `LocalRepo`. It has no
 * `package.json`, so there's no `svelte-docinfo` analysis and no npm dependency
 * graph — a lightweight `Library` is synthesized from its registry key and URL
 * (the identity the GitHub fetches use) plus the root `Cargo.toml`'s
 * best-effort version and description, which is what the dashboard renders
 * (CI status, PRs, identity). Marked `private` so it
 * never reads as an npm publish target, and tagged `cargo` so the publishing and
 * analysis paths skip it (see `repo_is_npm`).
 */
const local_repo_load_cargo = async ({
	local_repo_path
}: {
	local_repo_path: LocalRepoPath;
}): Promise<LocalRepo> => {
	const { entry, repo_dir, repo_name, repo_url } = local_repo_path;

	const cargo = await cargo_toml_load(repo_dir);

	// Identity is the registry's: a root `Cargo.toml` may name a crate other
	// than the repo (a workspace root's own test package), and the GitHub
	// fetches derive the repo from this name.
	const package_json: PackageJson = {
		name: repo_name,
		version: cargo?.version ?? '0.0.0',
		repository: repo_url,
		private: true,
		...(cargo?.description ? { description: cargo.description } : null)
	};

	const library = new Library(library_json_from_modules(package_json, []));

	return {
		kind: 'cargo',
		library,
		package_json,
		repo_dir,
		entry
	};
};

/**
 * Loads each resolved repo (`local_repo_load`), in order.
 *
 * @throws {TaskError} naming every repo that failed to load
 */
export const local_repos_load = async ({
	local_repo_paths,
	parallel = true,
	concurrency = GITOPS_CONCURRENCY_DEFAULT,
	...load_options
}: LocalRepoLoadOptions & {
	local_repo_paths: Array<LocalRepoPath>;
	parallel?: boolean;
	concurrency?: number;
}): Promise<Array<LocalRepo>> => {
	if (!parallel) {
		// sequential loading
		const loaded: Array<LocalRepo> = [];
		for (const local_repo_path of local_repo_paths) {
			loaded.push(await local_repo_load({ ...load_options, local_repo_path }));
		}
		return loaded;
	}

	// Parallel loading with concurrency limit
	const results = await map_concurrent_settled(
		local_repo_paths,
		concurrency,
		async (local_repo_path) => {
			return local_repo_load({ ...load_options, local_repo_path });
		}
	);

	// Check for failures and collect successes
	const loaded: Array<LocalRepo> = [];
	const errors: Array<{ repo_name: string; error: string }> = [];

	for (let i = 0; i < results.length; i++) {
		const result = results[i]!;
		if (result.status === 'fulfilled') {
			loaded.push(result.value);
		} else {
			const repo_path = local_repo_paths[i]!;
			errors.push({
				repo_name: repo_path.repo_name,
				error: String(result.reason)
			});
		}
	}

	// If any repos failed to load, throw with details
	if (errors.length > 0) {
		const error_details = errors.map((e) => `  ${e.repo_name}: ${e.error}`).join('\n');
		throw new TaskError(`Failed to load ${errors.length} repos:\n${error_details}`);
	}

	return loaded;
};
