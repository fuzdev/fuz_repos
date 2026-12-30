/**
 * Reads fleet git state from the Rust `repos` binary: runs `repos status <keys…> --json`
 * through the injected `ReposOperations`, and parses what it printed with the schemas of
 * `repos_status.ts`. A failure is a message for the user.
 *
 * @module
 */

import type { Result } from '@fuzdev/fuz_util/result.ts';
import { format_issue, parse, type SchemaIssue } from '@fuzdev/fuz_schema/schema.ts';

import {
	REPOS_STATUS_FORMAT_VERSION,
	ReposStatusErrorReport,
	ReposStatusReport,
	type ReposStatusErrorBody
} from './repos_status.ts';
import type { ReposCommandOutput, ReposOperations } from './operations.ts';

/**
 * How to install the `repos` binary, run in a `fuz_repos` checkout. The npm
 * package doesn't carry the binary, so the two are installed separately.
 */
export const REPOS_INSTALL_COMMAND = 'cargo install --path crates/fuz_repos --locked';

/**
 * The `repos` invocation a suggested fix names, ready for a subcommand: `repos` alone, or
 * `repos --registry <path>` when the run passed one, the path quoted for a POSIX shell when
 * it needs it.
 */
export const to_repos_command = (registry: string | undefined): string =>
	registry === undefined ? 'repos' : `repos --registry ${shell_quote(registry)}`;

const shell_quote = (arg: string): string =>
	/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;

/** Why `repos status` gave no report. */
export interface ReposStatusLoadFailure {
	/** What went wrong, and what to change when that's known. */
	message: string;
	/** The error document `repos` printed, when it printed one that parses. */
	error?: ReposStatusErrorBody;
}

/**
 * Parses what `repos status --json` printed into its report.
 *
 * The format version is checked before the schema, so a binary and npm package out of
 * step fail with both versions and the install command, not schema issues. A document with
 * `error` is `repos`'s own failure, so it fails here too, with its kind's message.
 */
export const parse_repos_status_output = (
	output: ReposCommandOutput
): Result<{ report: ReposStatusReport }, ReposStatusLoadFailure> => {
	const { stdout, stderr, exit_code } = output;

	let json: unknown;
	try {
		json = JSON.parse(stdout);
	} catch {
		// exit 1 is a fatal I/O error, which may print no JSON
		const detail = stderr.trim() || stdout.trim() || 'no output';
		return {
			ok: false,
			message: `\`repos status --json\` exited ${exit_code} without a JSON document: ${detail}`
		};
	}

	if (typeof json !== 'object' || json === null || Array.isArray(json)) {
		return { ok: false, message: '`repos status --json` printed JSON that is not a document' };
	}

	const version = 'version' in json ? json.version : undefined;
	if (version !== REPOS_STATUS_FORMAT_VERSION) {
		const fix =
			typeof version === 'number' && version > REPOS_STATUS_FORMAT_VERSION
				? "upgrade @fuzdev/fuz_repos to match the binary, or install the binary from a fuz_repos checkout at this package's version"
				: "install the binary from a fuz_repos checkout at this package's version";
		return {
			ok: false,
			message:
				`the \`repos\` binary prints status format ${JSON.stringify(version ?? null)}, ` +
				`but this @fuzdev/fuz_repos parses format ${REPOS_STATUS_FORMAT_VERSION}: ` +
				`${fix} (\`${REPOS_INSTALL_COMMAND}\`) — the npm package and the binary are installed separately`
		};
	}

	if ('error' in json) {
		const parsed = parse(ReposStatusErrorReport, json);
		if (!parsed.ok) {
			return {
				ok: false,
				message: `\`repos status --json\` printed an error document this package can't parse:\n${format_issues(parsed.issues)}`
			};
		}
		return {
			ok: false,
			message: format_repos_status_error(parsed.value.error),
			error: parsed.value.error
		};
	}

	const parsed = parse(ReposStatusReport, json);
	if (!parsed.ok) {
		return {
			ok: false,
			message: `\`repos status --json\` printed a report this package can't parse:\n${format_issues(parsed.issues)}`
		};
	}
	return { ok: true, report: parsed.value };
};

/** One issue to a line, indented under the message. */
const format_issues = (issues: Array<SchemaIssue>): string =>
	issues.map((issue) => `  ${format_issue(issue)}`).join('\n');

const format_repos_status_error = (error: ReposStatusErrorBody): string => {
	switch (error.kind) {
		case 'unknown_entry': {
			const suggestions = error.suggestions.length
				? ` — did you mean ${error.suggestions.map((s) => `\`${s}\``).join(', ')}?`
				: '';
			return `the gitops config lists \`${error.name}\`, which the registry (repos.toml) doesn't name${suggestions}`;
		}
		case 'registry_not_found':
			return (
				`${error.message}: the gitops tasks read repo state from a repos.toml registry — ` +
				`run inside its workspace, or pass \`--registry <path>\``
			);
		default: {
			const hint = error.hint ? `\n  hint: ${error.hint}` : '';
			return `\`repos status\` failed (${error.kind}): ${error.message}${hint}`;
		}
	}
};

/**
 * Runs `repos status <keys…> --json` and parses its report (`parse_repos_status_output`).
 *
 * @param options.keys - the entries to report on; left out, every entry in the registry. An
 * empty list fails, so a list that came up empty never reads as "all of them"
 * @param options.registry - a `repos.toml` to use instead of the one `repos` finds from the cwd
 * @param options.fetch - fetch from origin first, which updates remote-tracking refs and moves no branch
 */
export const load_repos_status = async (options: {
	keys?: Array<string>;
	registry?: string;
	fetch?: boolean;
	repos_ops: ReposOperations;
}): Promise<Result<{ report: ReposStatusReport }, ReposStatusLoadFailure>> => {
	const { registry, fetch, repos_ops } = options;
	if (options.keys?.length === 0) {
		// `repos status` with no targets reports every entry, which a caller asks for by
		// leaving `keys` out, never by a list that came up empty
		return { ok: false, message: 'no registry keys to report on' };
	}
	const keys = options.keys ?? [];
	const ran = await repos_ops.status(fetch ? { keys, registry, fetch } : { keys, registry });
	if (!ran.ok) {
		return {
			ok: false,
			message:
				ran.kind === 'not_found'
					? `the \`repos\` binary was not found on PATH: install it from a fuz_repos checkout with \`${REPOS_INSTALL_COMMAND}\` — the npm package doesn't carry it`
					: `\`repos status\` didn't run: ${ran.message}`
		};
	}
	return parse_repos_status_output(ran.output);
};
