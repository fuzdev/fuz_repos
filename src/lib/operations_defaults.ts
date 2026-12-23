/**
 * The real implementations of the interfaces in `operations.ts`, each built from the
 * handles it reaches: a program, or the paths it reads and writes. Nothing here
 * imports a granted host module, so the project's task file decides
 * which binary runs and with what environment.
 *
 * @module
 */

import { spawn_result_is_ok, to_spawn_result_message } from '@fuzdev/gro/cli.ts';
import { format_error_detail } from '@fuzdev/gro/error_detail.ts';
import { is_fs_error } from '@fuzdev/gro/fs_error.ts';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';
import type { SpawnCallOptions, SpawnProgram, SpawnProgramOptions } from '@fuzdev/gro/spawn.ts';
import { wait } from '@fuzdev/fuz_util/async.ts';
import type { Result } from '@fuzdev/fuz_util/result.ts';

import { has_changesets, read_changesets, predict_next_version } from './changeset_reader.ts';
import { wait_for_package, type NpmRegistryDeps } from './npm_registry.ts';
import { git_add, git_commit } from './git_operations.ts';
import type {
	ChangesetOperations,
	GitOperations,
	NpmOperations,
	FsError,
	FsOperations,
	ReposOperations
} from './operations.ts';

/**
 * The options for a `repos` that reads local state alone. `repos` excludes the calling agent
 * session from a checkout's `busy` by `CLAUDE_PID`, and finds the others' records in
 * `CLAUDE_CONFIG_DIR`.
 */
export const REPOS_PROGRAM_OPTIONS = {
	pass_env: ['CLAUDE_PID', 'CLAUDE_CONFIG_DIR']
} as const satisfies SpawnProgramOptions;

const wrap_with_value = async <T>(
	fn: () => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false; message: string }> => {
	try {
		const value = await fn();
		return { ok: true, value };
	} catch (error) {
		return { ok: false, message: format_error_detail(error) };
	}
};

const wrap_void = async (
	fn: () => Promise<unknown>
): Promise<{ ok: true } | { ok: false; message: string }> => {
	try {
		await fn();
		return { ok: true };
	} catch (error) {
		return { ok: false, message: format_error_detail(error) };
	}
};

/** The changeset operations over each repo's `.changeset/`. */
export const create_changeset_operations = (
	fs_paths: Pick<FsPaths, 'open_dir_path'>
): ChangesetOperations => ({
	has_changesets: async (options) => {
		const { repo } = options;
		return wrap_with_value(() => has_changesets(fs_paths, repo));
	},

	read_changesets: async (options) => {
		const { repo, log } = options;
		return wrap_with_value(() => read_changesets(fs_paths, repo, log));
	},

	predict_next_version: async (options) => {
		const { repo, log } = options;
		try {
			const result = await predict_next_version(fs_paths, repo, log);
			if (result === null) {
				return null;
			}
			return { ok: true, ...result };
		} catch (error) {
			return { ok: false, message: format_error_detail(error) };
		}
	}
});

/**
 * The options that run a program in `cwd`, or `undefined` for the project root.
 *
 * @throws Error if nothing is at `cwd`, so a repo that's gone fails before the program starts
 */
const to_call_options = async (
	fs_paths: Pick<FsPaths, 'open_dir_path'>,
	cwd: string | undefined
): Promise<SpawnCallOptions | undefined> => {
	if (cwd === undefined) return undefined;
	const dir = await fs_paths.open_dir_path(cwd);
	if (dir === null) throw Error(`no directory at ${cwd}`);
	return { cwd: dir };
};

/** What the operations that run a program in a repo reach beside the program. */
export interface ProgramOperationsDeps {
	/** Opens the repo a call runs in. */
	fs_paths: Pick<FsPaths, 'open_dir_path'>;
}

/** The git operations over a `git` program. */
export const create_git_operations = ({
	git,
	fs_paths
}: ProgramOperationsDeps & { git: SpawnProgram }): GitOperations => ({
	add: async (options) => {
		const { files, cwd } = options;
		return wrap_void(async () => git_add(git, files, await to_call_options(fs_paths, cwd)));
	},

	commit: async (options) => {
		const { message, files, cwd } = options;
		return wrap_void(async () =>
			git_commit(git, message, files, await to_call_options(fs_paths, cwd))
		);
	}
});

/**
 * The `repos` operations over a `repos` program, `null` when it isn't on `PATH`, which each
 * operation reports as `not_found`.
 */
export const create_repos_operations = (repos: SpawnProgram | null): ReposOperations => ({
	status: async (options) => {
		const { keys, registry, fetch } = options;
		const args = [...(registry === undefined ? [] : ['--registry', registry]), 'status'];
		if (fetch) args.push('--fetch');
		// `--` so a key can never read as a flag
		args.push('--json', '--', ...keys);
		if (!repos) return { ok: false, kind: 'not_found', message: 'repos not found on PATH' };
		try {
			// `repos` fetches non-interactively, so `out`'s new session costs nothing
			const output = await repos.out(args);
			if (output.kind === 'signaled') {
				return { ok: false, kind: 'failed', message: `repos was killed by ${output.signal}` };
			}
			if (output.kind !== 'exited') {
				return { ok: false, kind: 'failed', message: to_spawn_result_message(output) };
			}
			return {
				ok: true,
				output: { stdout: output.stdout, stderr: output.stderr, exit_code: output.code }
			};
		} catch (error) {
			return { ok: false, kind: 'failed', message: format_error_detail(error) };
		}
	}
});

/** The npm operations over an `npm` program. */
export const create_npm_operations = ({
	npm,
	fs_paths
}: ProgramOperationsDeps & { npm: SpawnProgram }): NpmOperations => {
	const registry_deps: NpmRegistryDeps = {
		run_npm: async (args) => (await npm.out(args)).stdout,
		wait,
		now: () => Date.now()
	};
	/**
	 * One field of `npm view`: empty when npm says the package lacks the version, and `null` on any
	 * other E404. Fails when npm can't answer.
	 */
	const view_field = async (
		spec: string,
		field: string
	): Promise<Result<{ value: string | null }, { message: string }>> => {
		const spawned = await npm.out(['view', spec, field, '--no-json']);
		if (spawn_result_is_ok(spawned)) return { ok: true, value: spawned.stdout.trim() };
		// the package is there without the version, whatever its tags say
		if (spawned.stderr.includes('No match found for version')) return { ok: true, value: '' };
		if (spawned.stderr.includes('E404')) return { ok: true, value: null };
		const stderr = spawned.stderr.trim();
		return {
			ok: false,
			message:
				`\`npm view ${spec}\` failed (${to_spawn_result_message(spawned)})` +
				(stderr ? `: ${stderr.split('\n', 1)[0]}` : '')
		};
	};
	return {
		view_version: async (options) => {
			const { pkg, version } = options;
			try {
				const viewed = await view_field(`${pkg}@${version}`, 'version');
				if (!viewed.ok) return viewed;
				if (viewed.value === version) return { ok: true, value: 'listed' };
				if (viewed.value !== null) return { ok: true, value: 'unlisted' };
				// the E404 doesn't say that only the version is missing, so ask for the package. `latest`
				// is explicit because npm's config can name another default tag, which it may lack.
				const known = await view_field(`${pkg}@latest`, 'name');
				if (!known.ok) return known;
				return { ok: true, value: known.value === null ? 'unknown' : 'unlisted' };
			} catch (error) {
				return { ok: false, message: format_error_detail(error) };
			}
		},

		wait_for_package: async (options) => {
			const { pkg, version, wait_options, log = wait_options?.log } = options;
			try {
				await wait_for_package(pkg, version, { ...wait_options, log }, registry_deps);
				return { ok: true };
			} catch (error) {
				return { ok: false, message: format_error_detail(error) };
			}
		},

		update_lockfile: async (options) => {
			try {
				// without `--ignore-scripts`, npm runs the package's own install and `prepare` scripts
				const spawned = await npm.out(
					['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'],
					await to_call_options(fs_paths, options.cwd)
				);
				if (spawn_result_is_ok(spawned)) return { ok: true };
				// npm leads with its warnings; the error line says what failed
				const lines = spawned.stderr.split('\n').map((l) => l.trim());
				const reason = lines.find((l) => l.startsWith('npm error')) ?? lines.find((l) => l);
				return {
					ok: false,
					message:
						`\`npm install --package-lock-only\` failed (${to_spawn_result_message(spawned)})` +
						(reason ? `: ${reason}` : '')
				};
			} catch (error) {
				return { ok: false, message: format_error_detail(error) };
			}
		}
	};
};

/**
 * Classifies a thrown filesystem error by its kind. A `not_granted` one reads as
 * `permission_denied`. What isn't a gro `FsError`, or is one of any other kind, is `io_error`.
 */
const fs_classify_error = (error: unknown): FsError => {
	const message = format_error_detail(error);
	if (is_fs_error(error)) {
		switch (error.kind) {
			case 'not_found':
			case 'already_exists':
			case 'permission_denied':
				return { kind: error.kind, message };
			case 'not_granted':
				return { kind: 'permission_denied', message };
			default:
				return { kind: 'io_error', message };
		}
	}
	return { kind: 'io_error', message };
};

/** The fs operations over paths, each opened as a handle. */
export const create_fs_operations = (fs_paths: Pick<FsPaths, 'open_path'>): FsOperations => ({
	readFile: async (options) => {
		try {
			const { dir, path } = await fs_paths.open_path(options.path);
			return { ok: true, value: await dir.read_text(path) };
		} catch (error) {
			return { ok: false, ...fs_classify_error(error) };
		}
	},

	writeFile: async (options) => {
		try {
			const { dir, path } = await fs_paths.open_path(options.path);
			await dir.write(path, options.content);
			return { ok: true };
		} catch (error) {
			return { ok: false, ...fs_classify_error(error) };
		}
	},

	mkdir: async (options) => {
		try {
			const { dir, path } = await fs_paths.open_path(options.path);
			await dir.mkdir(path, { recursive: options.recursive });
			return { ok: true };
		} catch (error) {
			return { ok: false, ...fs_classify_error(error) };
		}
	},

	exists: async (options) => {
		try {
			const { dir, path } = await fs_paths.open_path(options.path);
			return await dir.exists(path);
		} catch {
			return false;
		}
	}
});
