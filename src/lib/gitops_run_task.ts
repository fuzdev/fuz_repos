import { TaskError, type Task } from '@fuzdev/gro';
import type { Logger } from '@fuzdev/fuz_util/log.ts';
import * as s from '@fuzdev/fuz_schema/schema.ts';
import { meta } from '@fuzdev/fuz_schema/meta.ts';
import { map_concurrent_settled } from '@fuzdev/fuz_util/async.ts';
import { format_error_detail } from '@fuzdev/gro/error_detail.ts';
import { to_spawn_result_message } from '@fuzdev/gro/cli.ts';
import type { FsReadDir } from '@fuzdev/gro/fs.ts';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';
import type { SpawnProgram } from '@fuzdev/gro/spawn.ts';
import { st } from '@fuzdev/fuz_util/print.ts';

import { write_path } from './fs_path_helpers.ts';
import type { GitopsConfig } from './gitops_config.ts';
import { resolve_gitops_repos, type GitopsTaskDeps } from './gitops_task_helpers.ts';
import { GITOPS_CONCURRENCY_DEFAULT } from './gitops_constants.ts';
import type { ReposOperations } from './operations.ts';
import { create_repos_operations } from './operations_defaults.ts';
import { output_is_machine, route_human_output } from './output_helpers.ts';

/** The args of the task made by `create_gitops_run_task`. */
export const GitopsRunTaskArgs = s.object({
	// Positional rest args (gro convention) so
	// `gro task src/tasks/gitops_run.task.ts "npm test"` works; joined with spaces
	// and passed to `sh -c`, so quote commands that contain flags.
	_: s.with_default_fn(
		meta(s.array(s.string), { description: 'shell command to run in each repo' }),
		() => []
	),
	registry: s.optional(
		meta(s.string, {
			description:
				'path to the repos.toml registry, when `repos` would not find it walking up from the cwd'
		})
	),
	concurrency: s.with_default(
		meta(s.pipe(s.number, s.safe_integer, s.min_value(1)), {
			description: 'maximum number of repos to run in parallel'
		}),
		GITOPS_CONCURRENCY_DEFAULT
	),
	format: s.with_default(
		meta(s.literals(['text', 'json']), { description: 'output format' }),
		'text'
	),
	outfile: s.optional(
		meta(s.string, {
			description: 'with --format json, write clean JSON to this file instead of stdout'
		})
	)
});
export type GitopsRunTaskArgs = s.Infer<typeof GitopsRunTaskArgs>;

/**
 * How a command run in one repo ended: it exited with a code, a signal killed
 * it, or it hit an error: it never started, or passed the output limit.
 *
 * @nodocs
 */
export type GitopsRunOutcome =
	| { kind: 'exited'; code: number }
	| { kind: 'signaled'; signal: string }
	| { kind: 'error'; message: string };

/**
 * What a command run in one repo printed, and how it ended.
 *
 * @nodocs
 */
export interface GitopsRunCommandOutput {
	outcome: GitopsRunOutcome;
	stdout: string;
	stderr: string;
	/** Whether output may be missing from the end of `stdout` or `stderr`. */
	truncated: boolean;
}

/**
 * One repo's result, as the JSON output carries it.
 *
 * @nodocs
 */
export interface GitopsRunResult {
	repo_name: string;
	repo_dir: string;
	status: 'success' | 'failure';
	/** The command's exit code; `null` when a signal killed it or it never started. */
	exit_code: number | null;
	/** The signal that killed the command, else `null`. */
	signal: string | null;
	stdout: string;
	stderr: string;
	duration_ms: number;
	/**
	 * Whether output may be missing from the end of `stdout` or `stderr`: the command passed the
	 * output limit, or a process it left running held a pipe past the wait for it.
	 */
	truncated: boolean;
	/** Why the command never started, or that it passed the output limit and was killed. */
	error?: string;
}

/**
 * The side effects `run_gitops_run` reaches through, injectable for tests.
 *
 * @nodocs
 */
export interface GitopsRunDeps {
	/** The project's gitops config. */
	config: GitopsConfig;
	/** Runs `repos status` to resolve the config's repos. */
	repos_ops: ReposOperations;
	/** Runs `command` through `sh -c` in `cwd`, capturing its output. */
	run_command: (options: { command: string; cwd: string }) => Promise<GitopsRunCommandOutput>;
	/** Opens `--outfile`. */
	fs_paths: Pick<FsPaths, 'open_path'>;
}

/** The most bytes kept of each of a command's stdout and stderr. */
const GITOPS_RUN_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

const to_byte_length = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Runs `command` through `sh`, so pipes, redirects, and globs work. The command is the user's,
 * so `sh` should carry their whole environment, and it stays in the terminal's session.
 *
 * @param sh - the shell program
 * @param command - the shell command
 * @param cwd - the directory to run it in
 * @returns how it ended, and its output
 * @throws `SpawnError` - if the shell can't start
 * @nodocs
 */
export const gitops_run_in_shell = async (
	sh: SpawnProgram,
	command: string,
	cwd: FsReadDir
): Promise<GitopsRunCommandOutput> => {
	const output = await sh.out(['-c', command], {
		cwd,
		stdin: 'inherit',
		max_bytes: GITOPS_RUN_MAX_OUTPUT_BYTES
	});
	const { stdout, stderr, truncated } = output;
	// the limit's kill isn't the command failing on its own. The cap keeps exactly `max_bytes` and
	// decoding never shrinks them, so a `SIGKILL` short of it came from elsewhere, the output cut by
	// a background process holding a pipe, and it keeps the command's own ending
	if (
		truncated &&
		output.kind === 'signaled' &&
		output.signal === 'SIGKILL' &&
		(to_byte_length(stdout) >= GITOPS_RUN_MAX_OUTPUT_BYTES ||
			to_byte_length(stderr) >= GITOPS_RUN_MAX_OUTPUT_BYTES)
	) {
		const message = 'output limit hit: stdout or stderr passed 64 MiB, so the command was killed';
		return { outcome: { kind: 'error', message }, stdout, stderr, truncated };
	}
	const outcome: GitopsRunOutcome =
		output.kind === 'exited'
			? { kind: 'exited', code: output.code }
			: output.kind === 'signaled'
				? { kind: 'signaled', signal: output.signal }
				: { kind: 'error', message: to_spawn_result_message(output) };
	return { outcome, stdout, stderr, truncated };
};

const create_run_command =
	(sh: SpawnProgram, fs_paths: Pick<FsPaths, 'open_dir_path'>): GitopsRunDeps['run_command'] =>
	async ({ command, cwd }) => {
		try {
			const dir = await fs_paths.open_dir_path(cwd);
			if (dir === null) throw Error(`no directory at ${cwd}`);
			return await gitops_run_in_shell(sh, command, dir);
		} catch (error) {
			return {
				outcome: { kind: 'error', message: format_error_detail(error) },
				stdout: '',
				stderr: '',
				truncated: false
			};
		}
	};

/**
 * What the task made by `create_gitops_run_task` takes from the project's task file.
 */
export interface GitopsRunTaskDeps extends GitopsTaskDeps {
	/**
	 * The shell that runs the command, which is the user's own, so pass the whole environment.
	 */
	sh: SpawnProgram;
}

/**
 * Makes the task that runs a shell command in each configured repo.
 *
 * @param get_deps - opens the task's handles, called when it runs, so its help needs none
 */
export const create_gitops_run_task = (
	get_deps: () => GitopsRunTaskDeps
): Task<GitopsRunTaskArgs> => ({
	summary: 'run a shell command across all repos in parallel',
	Args: GitopsRunTaskArgs,
	run: async ({ task_args, log }) => {
		const { config, fs_paths, repos, sh } = get_deps();
		await run_gitops_run(task_args, log, {
			config,
			repos_ops: create_repos_operations(repos),
			run_command: create_run_command(sh, fs_paths),
			fs_paths
		});
	}
});

/**
 * The body of `create_gitops_run_task`: resolves the config's repos
 * through `repos status`, refusing a missing one, runs the command in each,
 * `concurrency` at a time, and reports every result. Under `--format json`
 * without `--outfile`, the log goes to stderr and stdout carries the JSON
 * alone (`route_human_output`).
 *
 * @throws {TaskError} when no command is given, resolving the repos fails, or the command fails in any repo (after reporting)
 * @nodocs
 */
export const run_gitops_run = async (
	args: GitopsRunTaskArgs,
	log: Logger,
	deps: GitopsRunDeps
): Promise<void> => {
	const { config, repos_ops, run_command, fs_paths } = deps;
	const { _, registry, concurrency, format, outfile } = args;
	const write_stdout = route_human_output(log, output_is_machine(format, outfile));

	const command = _.join(' ').trim();
	if (!command) {
		throw new TaskError(
			'No command provided, run this task again with one, quoted, e.g. "npm test"'
		);
	}

	// Resolve repo paths through `repos status` (no library-metadata loading needed);
	// a configured repo that's missing or not a repo fails the run, naming it
	const { local_repo_paths: repos } = await resolve_gitops_repos(repos_ops, {
		config,
		registry,
		log
	});

	log.info(
		`Running ${st('cyan', command)} across ${repos.length} repos (concurrency: ${concurrency})`
	);

	const start_time = performance.now();

	const settled = await map_concurrent_settled(
		repos,
		concurrency,
		async ({ repo_name, repo_dir }): Promise<GitopsRunResult> => {
			const repo_start = performance.now();
			const { outcome, stdout, stderr, truncated } = await run_command({
				command,
				cwd: repo_dir
			});
			return {
				repo_name,
				repo_dir,
				status: outcome.kind === 'exited' && outcome.code === 0 ? 'success' : 'failure',
				exit_code: outcome.kind === 'exited' ? outcome.code : null,
				signal: outcome.kind === 'signaled' ? outcome.signal : null,
				stdout,
				stderr,
				truncated,
				duration_ms: performance.now() - repo_start,
				...(outcome.kind === 'error' && { error: outcome.message })
			};
		}
	);

	const total_duration_ms = performance.now() - start_time;

	// Process results; a rejection is `run_command` throwing, which the default never does
	const successes: Array<GitopsRunResult> = [];
	const failures: Array<GitopsRunResult> = [];
	settled.forEach((result, i) => {
		if (result.status === 'fulfilled') {
			(result.value.status === 'success' ? successes : failures).push(result.value);
		} else {
			const { repo_name, repo_dir } = repos[i]!;
			failures.push({
				repo_name,
				repo_dir,
				status: 'failure',
				exit_code: null,
				signal: null,
				stdout: '',
				stderr: '',
				truncated: false,
				duration_ms: 0,
				error: format_error_detail(result.reason)
			});
		}
	});

	// Output results based on format
	if (format === 'json') {
		const json_output = {
			command,
			concurrency,
			repos: [...successes, ...failures],
			summary: {
				total: repos.length,
				success: successes.length,
				failure: failures.length,
				duration_ms: Math.round(total_duration_ms)
			}
		};
		const json = JSON.stringify(json_output, null, 2);
		if (outfile) {
			// Clean machine-readable output, free of gro's logging prefixes.
			await write_path(fs_paths, outfile, json);
			log.info(`wrote JSON output to ${outfile}`);
		} else {
			write_stdout(json);
		}
	} else {
		log_text_results({ successes, failures, total: repos.length, total_duration_ms }, log);
	}

	// Exit with error if any failures (so CI fails)
	if (failures.length > 0) {
		throw new TaskError(`${failures.length} repos failed`);
	}
};

const TRUNCATED_WARNING =
	'    output may be incomplete: it passed the output limit, or a process left running held a pipe';

const log_text_results = (
	data: {
		successes: Array<GitopsRunResult>;
		failures: Array<GitopsRunResult>;
		total: number;
		total_duration_ms: number;
	},
	log: Logger
): void => {
	const { successes, failures, total, total_duration_ms } = data;
	log.info(''); // blank line

	// Show successes, including the command's output so read-only commands
	// (`git rev-parse`, `cat package.json`, …) are useful without `--format json`.
	if (successes.length > 0) {
		log.info(st('green', `✓ ${successes.length} succeeded:`));
		for (const result of successes) {
			const duration = st('blue', `(${Math.round(result.duration_ms)}ms)`);
			const label = st('gray', `  ${result.repo_name}`);
			const out = result.stdout.trim();
			const out_lines = out ? out.split('\n') : [];
			if (out_lines.length <= 1) {
				// single-line (or empty) output inline after the repo name
				log.info(out ? `${label} ${out} ${duration}` : `${label} ${duration}`);
			} else {
				// multi-line output indented under the repo
				log.info(`${label} ${duration}`);
				for (const line of out_lines) {
					log.info(st('gray', `    ${line}`));
				}
			}
			if (result.truncated) log.warn(st('yellow', TRUNCATED_WARNING));
		}
	}

	// Show failures with details
	if (failures.length > 0) {
		log.info(''); // blank line
		log.error(st('red', `✗ ${failures.length} failed:`));
		for (const result of failures) {
			const duration = `${Math.round(result.duration_ms)}ms`;
			log.error(st('gray', `  ${result.repo_name} ${st('blue', `(${duration})`)}`));

			if (result.error) {
				log.error(st('gray', `    Error: ${result.error}`));
			} else if (result.signal) {
				log.error(st('gray', `    Killed by ${result.signal}`));
			} else if (result.exit_code !== null) {
				log.error(st('gray', `    Exit code: ${result.exit_code}`));
			}

			// the limit's own error already says so
			if (result.truncated && !result.error) log.warn(st('yellow', TRUNCATED_WARNING));

			if (result.stderr) {
				// Show first few lines of stderr
				const stderr_lines = result.stderr.trim().split('\n');
				const preview_lines = stderr_lines.slice(0, 3);
				for (const line of preview_lines) {
					log.error(st('gray', `    ${line}`));
				}
				if (stderr_lines.length > 3) {
					log.error(st('gray', `    ... (${stderr_lines.length - 3} more lines)`));
				}
			}
		}
	}

	// Summary
	log.info(''); // blank line
	const success_rate = ((successes.length / total) * 100).toFixed(0);
	const duration = `${Math.round(total_duration_ms)}ms`;

	if (failures.length === 0) {
		log.info(
			st('green', `✓ All ${total} repos succeeded in ${duration} (${success_rate}% success rate)`)
		);
	} else {
		log.info(
			st(
				'yellow',
				`⚠ ${successes.length}/${total} repos succeeded in ${duration} (${success_rate}% success rate)`
			)
		);
	}
};
