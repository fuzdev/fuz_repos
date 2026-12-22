import type { Logger } from '@fuzdev/fuz_util/log.ts';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';

import { write_path } from './fs_path_helpers.ts';

export type OutputFormat = 'stdout' | 'json' | 'markdown';

/**
 * Writes one machine-readable document, or one line of a stream, to stdout,
 * ending it with a newline.
 */
export type WriteStdout = (content: string) => void;

export interface OutputOptions {
	format: OutputFormat;
	/**
	 * The file a `json` or `markdown` document goes to instead of stdout, absolute or relative
	 * to the project. Its directory must exist.
	 */
	outfile?: string;
	/** Required for the `stdout` format. */
	log?: Logger;
	/**
	 * Where a `json` or `markdown` document goes without `outfile`; the one
	 * `route_human_output` returns, so the document reaches stdout while the
	 * logger's lines go to stderr.
	 *
	 * @default `console.log`
	 */
	write_stdout?: WriteStdout;
}

export interface OutputFormatters<T> {
	json: (data: T) => string;
	/** Returns the document's lines. */
	markdown: (data: T) => Array<string>;
	/** Logs the data itself, through `log`. */
	stdout: (data: T, log: Logger) => void;
}

/**
 * Whether a task's stdout carries a machine-readable document: a `json` or `markdown` report
 * not sent to `outfile`.
 */
export const output_is_machine = (format: string, outfile: string | undefined): boolean =>
	(format === 'json' || format === 'markdown') && !outfile;

/**
 * Keeps a task's stdout for its machine-readable document or stream when `machine` is set. The
 * logger's `info` and `debug` lines go to stderr, where its warnings and errors go, and child
 * loggers inherit that.
 *
 * The two lines gro logs before the task runs (`invoking`, `→ <task>`) stay on stdout.
 *
 * @returns a writer to the stdout the logger wrote to before, for the document
 * @mutates log - overrides its `console` when `machine` is set
 */
export const route_human_output = (log: Logger, machine: boolean): WriteStdout => {
	const stdout = log.console;
	if (machine) {
		log.console = {
			log: (...args) => stdout.error(...args),
			warn: (...args) => stdout.warn(...args),
			error: (...args) => stdout.error(...args)
		};
	}
	return (content) => stdout.log(content);
};

/**
 * Outputs `data` in one format. `stdout` logs it through `log`. `json` and `markdown` go to
 * `outfile`, or to `write_stdout` without one.
 *
 * @throws {Error} if the `stdout` format is used with `outfile`, or without `log`
 */
export const format_and_output = async <T>(
	fs_paths: Pick<FsPaths, 'open_path'>,
	data: T,
	formatters: OutputFormatters<T>,
	options: OutputOptions
): Promise<void> => {
	const { format, outfile, log, write_stdout = write_console_log } = options;

	// Handle stdout format (special case - uses logger directly)
	if (format === 'stdout') {
		if (outfile) {
			throw new Error('--outfile is not supported with stdout format, use json or markdown');
		}
		if (!log) {
			throw new Error('Logger is required for stdout format');
		}
		formatters.stdout(data, log);
		return;
	}

	// Format data
	const content = format === 'json' ? formatters.json(data) : formatters.markdown(data).join('\n');

	// Output to file or stdout
	if (outfile) {
		await write_path(fs_paths, outfile, content);
		log?.info(`Output written to ${outfile}`);
	} else {
		// Write raw to stdout in one shot. Routing through `log` would prefix every
		// line with `[taskname]`, corrupting JSON and cluttering markdown — keep the
		// machine-readable formats unprefixed and pipeable (use `--outfile` for output
		// fully free of Gro's own preamble).
		write_stdout(content);
	}
};

// eslint-disable-next-line no-console
const write_console_log: WriteStdout = (content) => console.log(content);
