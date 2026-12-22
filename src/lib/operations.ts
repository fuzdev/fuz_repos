/**
 * The interfaces the gitops tasks reach their side effects through: changesets, git, npm, the
 * filesystem, and the `repos` binary. `operations_defaults.ts` has the real implementations, and
 * a test passes plain objects.
 *
 * An implementation must not throw or reject. It returns a failure as a `Result` with `ok: false`
 * and a `message` to show a person. `FsOperations.exists` returns no `Result`, so it answers
 * `false`.
 *
 * @example
 * ```ts
 * const changeset_ops: ChangesetOperations = {
 *   has_changesets: async () => ({ok: true, value: false}),
 *   read_changesets: async () => ({ok: true, value: []}),
 *   predict_next_version: async () => null
 * };
 * const plan = await generate_publishing_plan(repos, {ops: changeset_ops});
 * ```
 *
 * @module
 */

import type { Result } from '@fuzdev/fuz_util/result.ts';
import type { Logger } from '@fuzdev/fuz_util/log.ts';
import type { LocalRepo } from './local_repo.ts';
import type { ChangesetInfo } from './changeset_reader.ts';
import type { BumpType } from './version_utils.ts';
import type { RegistryVersion, WaitOptions } from './npm_registry.ts';

/** Reads a repo's `.changeset/*.md` files, and predicts the version they lead to. */
export interface ChangesetOperations {
	/**
	 * Whether a repo has any changeset files, `README.md` aside. A file counts even when it doesn't
	 * parse or names another package, so `predict_next_version` can still be `null`.
	 */
	has_changesets: (options: {
		repo: LocalRepo;
	}) => Promise<Result<{ value: boolean }, { message: string }>>;

	/**
	 * Reads a repo's changesets, none when it has no `.changeset/`. A file that doesn't parse is
	 * left out with a warning to `log`, and one that can't be read fails the call.
	 */
	read_changesets: (options: {
		repo: LocalRepo;
		log?: Logger;
	}) => Promise<Result<{ value: Array<ChangesetInfo> }, { message: string }>>;

	/**
	 * Predicts the version a repo's changesets lead to, by the largest bump they give its package.
	 * Returns `null` when none of the changesets that parse names it. Fails when a file can't be
	 * read, or when there's a bump and the current version isn't `x.y.z`.
	 */
	predict_next_version: (options: {
		repo: LocalRepo;
		log?: Logger;
	}) => Promise<Result<{ version: string; bump_type: BumpType }, { message: string }> | null>;
}

/**
 * The git operations that write: staging and committing dependency rewrites and auto-changesets.
 * Where each repo sits (branch, dirt, relation to origin) is `ReposOperations`'s to report.
 *
 * Files are relative to `cwd`, or absolute. `cwd` defaults to the project root.
 */
export interface GitOperations {
	/** Stages files, new ones included. */
	add: (options: {
		files: string | Array<string>;
		cwd?: string;
	}) => Promise<Result<object, { message: string }>>;

	/**
	 * Commits `files` alone, as they are in the working tree (`git commit -- <files>`), leaving
	 * anything else staged out of the commit. A new file must be staged with `add` first.
	 *
	 * Fails when `files` is empty, and when none of them changed.
	 */
	commit: (options: {
		message: string;
		files: Array<string>;
		cwd?: string;
	}) => Promise<Result<object, { message: string }>>;
}

/** What a `repos` command printed and how it exited, unparsed. */
export interface ReposCommandOutput {
	stdout: string;
	stderr: string;
	/**
	 * `0` for a report, `2` when the caller must change something, `1` for a fatal I/O error. A
	 * failure usually prints an error document, not always.
	 */
	exit_code: number;
}

/**
 * Operations running the Rust `repos` binary, which owns fleet git state.
 * Parsing its output is `repos_status_load.ts`'s, not the runner's.
 */
export interface ReposOperations {
	/**
	 * Runs `repos [--registry <path>] status [--fetch] --json -- <keys…>` in the project root and
	 * returns what it printed, whatever its exit code. With `fetch`, `repos` first fetches the
	 * owned entries that aren't pinned, and any reference named in `keys`, from origin, which
	 * updates remote-tracking refs and moves no branch. With no `keys` it reports every entry in
	 * the registry.
	 *
	 * Fails only when the binary didn't run to an exit: `not_found` when it isn't on `PATH`, else
	 * `failed`.
	 */
	status: (options: {
		keys: Array<string>;
		registry?: string;
		fetch?: boolean;
	}) => Promise<
		Result<{ output: ReposCommandOutput }, { kind: 'not_found' | 'failed'; message: string }>
	>;
}

/**
 * npm operations: whether a version is out, waiting for one to propagate, and updating a repo's
 * lockfile. npm's own config picks the registry, so a scope pointed elsewhere is read there.
 */
export interface NpmOperations {
	/**
	 * What the registry shows for `pkg@version`. Fails when npm can't answer (offline, an auth
	 * error, a crash), so an outage never reads as unpublished.
	 */
	view_version: (options: {
		pkg: string;
		version: string;
	}) => Promise<Result<{ value: RegistryVersion }, { message: string }>>;

	/**
	 * Waits until the registry shows `pkg@version`, polling as `wait_options` says. Fails when the
	 * timeout or the attempts run out. An outage reads as not there yet. Logs to `log`, not
	 * `wait_options.log`.
	 */
	wait_for_package: (options: {
		pkg: string;
		version: string;
		wait_options?: WaitOptions;
		log?: Logger;
	}) => Promise<Result<object, { message: string }>>;

	/**
	 * Brings the lockfile in `cwd` in line with its `package.json`
	 * (`npm install --package-lock-only`), creating it if missing and leaving `node_modules` alone.
	 * Dependencies' install scripts don't run, but npm does run the install and `prepare` scripts
	 * of the `package.json` itself, unless its config sets `ignore-scripts`.
	 */
	update_lockfile: (options: { cwd: string }) => Promise<Result<object, { message: string }>>;
}

/** The error of a failed `FsOperations` call. Anything without a kind of its own is `io_error`. */
export type FsError =
	| { kind: 'not_found'; message: string }
	| { kind: 'permission_denied'; message: string }
	| { kind: 'already_exists'; message: string }
	| { kind: 'io_error'; message: string };

/**
 * Filesystem operations. A path is absolute, or relative to the project root. Callers branch on
 * the `kind` of a failure (`FsError`), so a missing file must be `not_found`.
 */
export interface FsOperations {
	/** Reads a file as UTF-8. */
	readFile: (options: { path: string }) => Promise<Result<{ value: string }, FsError>>;

	/** Writes a file, replacing what's there. Its directory must exist, else `not_found`. */
	writeFile: (options: { path: string; content: string }) => Promise<Result<object, FsError>>;

	/**
	 * Creates a directory. With `recursive`, its missing parents are created too, and a directory
	 * that's already there is no error. Without it, that's `already_exists`, and a missing parent
	 * is `not_found`.
	 */
	mkdir: (options: { path: string; recursive?: boolean }) => Promise<Result<object, FsError>>;

	/** Whether something is at a path, following symlinks. A path that can't be read is `false`. */
	exists: (options: { path: string }) => Promise<boolean>;
}
