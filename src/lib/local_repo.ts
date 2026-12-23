import { format_error_detail } from '@fuzdev/gro/error_detail.ts';
import { PackageJson } from '@fuzdev/fuz_util/package_json.ts';
import * as s from '@fuzdev/fuz_schema/schema.ts';
import type { Result } from '@fuzdev/fuz_util/result.ts';
import { posix_join } from '@fuzdev/fuz_util/path.ts';
import { TaskError } from '@fuzdev/gro';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';
import { map_concurrent_settled } from '@fuzdev/fuz_util/async.ts';

import { gitops_config_leaked_private_repos } from './gitops_config.ts';
import type { ReposEntryStatus, ReposStatusReport } from './repos_status.ts';
import { GITOPS_CONCURRENCY_DEFAULT } from './gitops_constants.ts';
import { cargo_toml_parse } from './cargo_toml.ts';
import { read_path_if_exists } from './fs_path_helpers.ts';
import { to_repos_command } from './repos_status_load.ts';

/**
 * A configured repo with its package data. Its name is `package_json.name`, and its URL is
 * the registry's, `entry.url`.
 */
export interface LocalRepo {
	/**
	 * Which packaging ecosystem the repo belongs to. An `npm` repo takes part in publishing
	 * and dependency analysis. A `cargo` repo is only rendered on the dashboard: it has a
	 * `Cargo.toml`, and either no `package.json` or a private one with no `version`.
	 */
	kind: 'npm' | 'cargo';
	/**
	 * The repo's full `package.json`, or for a `cargo` repo one made from its registry entry
	 * and `Cargo.toml`.
	 */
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
 * A configured repo that `local_repos_resolve` found on disk, before its `package.json` is
 * loaded.
 */
export interface LocalRepoPath {
	/** The repo's registry key. */
	repo_name: string;
	/** The workspace root joined with the entry's `dir`. */
	repo_dir: string;
	/** The registry's HTTPS URL for the repo. */
	repo_url: string;
	/** The repo's registry entry as `repos status --json` reported it. */
	entry: ReposEntryStatus;
}

/**
 * Resolves a gitops config's registry keys against a `repos status` report, in config order.
 * Every key must name an owned repo that's present and was probed. If any doesn't, the whole
 * resolve fails, with a line for each in `problems` and all of them in `message`.
 *
 * @param options.host - the package whose generated data the run writes; when it's public, a
 * private repo is a problem (`gitops_config_leaked_private_repos`)
 * @param options.registry - the `--registry` the report was made with, repeated in the fixes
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
		const repo_dir = posix_join(report.workspace, entry.dir);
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
 * Loads a resolved repo from its `package.json` as its working tree sits. It writes nothing
 * and runs no module analysis, which `local_repo_load_with_library` adds.
 *
 * A repo with a `Cargo.toml` loads as a `cargo` repo when it has no `package.json`, or a private
 * one with no `version` (a development root).
 *
 * @throws {TaskError} if the repo has neither manifest, one can't be read, or an npm repo's
 * `package.json` is invalid or has no `name` or `version`
 */
export const local_repo_load = async (
	fs_paths: Pick<FsPaths, 'open_path'>,
	local_repo_path: LocalRepoPath
): Promise<LocalRepo> => {
	const { entry, repo_dir } = local_repo_path;

	// A Rust repo whose `package.json` is absent, or only a private dev root with no `version`
	// (tsv's), isn't an npm package. Load it as a dashboard-only `cargo` repo (CI, PRs, identity)
	// that publishing/analysis skips. Anything else falls through to the npm loader below, whose
	// error covers a genuinely missing, unreadable, or versionless manifest.
	let package_json: PackageJson;
	try {
		const package_json_path = posix_join(repo_dir, 'package.json');
		const [manifest, cargo_toml] = await Promise.all([
			read_path_if_exists(fs_paths, package_json_path),
			read_path_if_exists(fs_paths, posix_join(repo_dir, 'Cargo.toml'))
		]);
		if (cargo_toml !== null && manifest_is_absent_or_dev_root(manifest)) {
			return to_cargo_local_repo(local_repo_path, cargo_toml);
		}
		package_json = parse_npm_manifest(manifest, package_json_path);
	} catch (err) {
		throw to_local_repo_load_error(local_repo_path, err);
	}

	const local_repo: LocalRepo = { kind: 'npm', package_json, repo_dir, entry };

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

/** The error for a repo whose `package.json` or library can't be loaded, naming the repo. */
export const to_local_repo_load_error = (local_repo_path: LocalRepoPath, err: unknown): TaskError =>
	new TaskError(
		`Failed to load repo "${local_repo_path.repo_name}" in ${local_repo_path.repo_dir}: ${format_error_detail(err)}`
	);

/**
 * Whether a repo has no `package.json`, or one that's `private` with no
 * `version`: a development root that never publishes. A malformed manifest is
 * neither, so the npm loader reports it.
 *
 * @param manifest - the text of the repo's `package.json`, or `null` when it has none
 * @nodocs
 */
export const manifest_is_absent_or_dev_root = (manifest: string | null): boolean => {
	if (manifest === null) return true;
	let parsed: unknown;
	try {
		parsed = JSON.parse(manifest);
	} catch {
		return false;
	}
	if (typeof parsed !== 'object' || parsed === null) return false;
	const { private: is_private, version } = parsed as Record<string, unknown>;
	return is_private === true && version === undefined;
};

/**
 * Parses an npm repo's `package.json`, validated as gro's `library_load_from_repo`
 * validates it.
 */
const parse_npm_manifest = (manifest: string | null, path: string): PackageJson => {
	if (manifest === null) throw Error(`missing ${path}`);
	const package_json = s.parse_or_throw(PackageJson, JSON.parse(manifest));
	if (!package_json.name) throw Error(`missing \`name\` in ${path}`);
	if (!package_json.version) throw Error(`missing \`version\` in ${path}`);
	return package_json;
};

/** Whether a repo takes part in publishing and dependency analysis (`LocalRepo.kind`). */
export const repo_is_npm = (repo: LocalRepo): boolean => repo.kind === 'npm';

/**
 * Makes a `cargo` repo's `LocalRepo`, with a `package_json` for the dashboard to render: its
 * name and URL are the registry's, and its version and description the root `Cargo.toml`'s
 * when it has them. It's `private`, so it never reads as an npm publish target.
 */
const to_cargo_local_repo = (local_repo_path: LocalRepoPath, cargo_toml: string): LocalRepo => {
	const { entry, repo_dir, repo_name, repo_url } = local_repo_path;

	const cargo = cargo_toml_parse(cargo_toml);

	// Identity is the registry's: a root `Cargo.toml` may name a crate other
	// than the repo (a workspace root's own test package).
	const package_json: PackageJson = {
		name: repo_name,
		version: cargo.version ?? '0.0.0',
		repository: repo_url,
		private: true,
		...(cargo.description ? { description: cargo.description } : null)
	};

	return { kind: 'cargo', package_json, repo_dir, entry };
};

/**
 * Loads each resolved repo, at most `GITOPS_CONCURRENCY_DEFAULT` at once, and returns them in
 * the order given.
 *
 * @param load - loads one repo: `local_repo_load`, or a loader that adds to what it reads
 * @throws {TaskError} naming every repo that failed to load
 */
export const local_repos_load = async <T extends LocalRepo>(
	local_repo_paths: Array<LocalRepoPath>,
	load: (local_repo_path: LocalRepoPath) => Promise<T>
): Promise<Array<T>> => {
	const results = await map_concurrent_settled(local_repo_paths, GITOPS_CONCURRENCY_DEFAULT, load);

	// Check for failures and collect successes
	const loaded: Array<T> = [];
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
