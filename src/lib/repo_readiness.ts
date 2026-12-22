/**
 * Whether each configured repo sits where the registry puts it, read from the entries
 * `repos status --json` reports. `gitops_release` holds a rewrite or publish on what's
 * wrong, `gitops_sync` refuses or warns on it, and the read-only diagnostics print it.
 *
 * The Rust side decides the facts (`at_rest`, `fetch_error`, a checkout's `busy`,
 * `needs_human`). This module runs no git, and reads the facts without re-deriving them.
 *
 * Each use has its own bar: `repo_readiness_at_rest`, `repo_readiness_for_publish`, and
 * `repo_readiness_for_gen`.
 *
 * @module
 */

import type { Result } from '@fuzdev/fuz_util/result.ts';

import type {
	ReposEntryStatus,
	ReposFetchFailure,
	ReposHead,
	ReposInProgressOp,
	ReposNeedsHuman,
	ReposRelation,
	ReposSession,
	ReposStatusReport,
	ReposUncommitted,
	ReposUnavailable,
	ReposUnreachableCause
} from './repos_status.ts';

/** One way a repo isn't where the registry puts it, or isn't ready to publish. */
export type RepoReadinessProblem =
	| { kind: 'unprobed'; detail: string }
	| { kind: 'no_branch' }
	| { kind: 'off_branch'; branch: string; head: ReposHead }
	| { kind: 'dirty'; uncommitted: ReposUncommitted }
	| { kind: 'in_progress'; op: ReposInProgressOp | null }
	| { kind: 'followed'; branch: string; relation: ReposRelation | null }
	| { kind: 'fetch_failed'; failure: ReposFetchFailure }
	| { kind: 'busy'; sessions: Array<ReposSession> }
	| { kind: 'needs_human'; reason: ReposNeedsHuman };

/** A repo's readiness problems, by registry key; `entry` is `null` when the report lacks it. */
export interface RepoReadiness {
	key: string;
	entry: ReposEntryStatus | null;
	problems: Array<RepoReadinessProblem>;
}

/**
 * The ways an entry's primary checkout isn't at rest where the registry puts it: off the
 * branch the entry follows, dirty (untracked files count), or mid-operation, or that branch
 * isn't in sync with origin as of the local remote-tracking refs. An entry that follows no
 * branch gives `no_branch`. Empty when it's at rest.
 *
 * An entry with no checkout to read, such as a missing one, gives `unprobed` alone.
 */
export const repo_readiness_at_rest = (entry: ReposEntryStatus): Array<RepoReadinessProblem> => {
	const { at_rest, branch } = entry;
	const primary = entry.checkouts[0];
	if (at_rest === null || primary === undefined) {
		return [{ kind: 'unprobed', detail: unprobed_detail(entry) }];
	}
	const problems: Array<RepoReadinessProblem> = [];
	if (branch === null || at_rest.on_branch === null) {
		problems.push({ kind: 'no_branch' });
	} else if (!at_rest.on_branch) {
		problems.push({ kind: 'off_branch', branch, head: primary.head });
	}
	if (!at_rest.clean) problems.push({ kind: 'dirty', uncommitted: primary.uncommitted });
	if (!at_rest.idle) problems.push({ kind: 'in_progress', op: primary.in_progress });
	if (branch !== null && at_rest.followed?.kind !== 'in_sync') {
		problems.push({ kind: 'followed', branch, relation: at_rest.followed });
	}
	return problems;
};

/**
 * The ways an entry isn't ready for a release step to rewrite or publish it: its
 * `repo_readiness_at_rest` problems, a failed fetch, another live session in its primary
 * checkout, and its `needs_human` reasons. Empty when it's ready.
 *
 * A followed branch ahead of origin is ready. Origin's tip is an ancestor of it, so the
 * plan misses nothing and the release's push is still a fast-forward.
 *
 * A reason that restates the primary's operation or detached
 * HEAD is left out, and a `default_branch_*` reason replaces the followed-branch problem
 * it explains.
 *
 * @param entry - from a `repos status --fetch --json` report, or its relation to origin may be
 * stale
 */
export const repo_readiness_for_publish = (
	entry: ReposEntryStatus
): Array<RepoReadinessProblem> => {
	let problems = repo_readiness_at_rest(entry).filter(
		(p) => !(p.kind === 'followed' && p.relation?.kind === 'ahead')
	);
	if (entry.fetch_error !== null) {
		problems.push({ kind: 'fetch_failed', failure: entry.fetch_error });
	}
	const primary = entry.checkouts[0];
	if (primary && primary.busy.length > 0) {
		problems.push({ kind: 'busy', sessions: primary.busy });
	}
	const has = (kind: RepoReadinessProblem['kind']): boolean =>
		problems.some((p) => p.kind === kind);
	const reasons = entry.needs_human.filter((reason) => {
		switch (reason.kind) {
			case 'operation_in_progress':
				return !(reason.checkout === primary?.path && has('in_progress'));
			case 'unexpected_detached':
				return !(reason.checkout === primary?.path && has('off_branch'));
			default:
				return true;
		}
	});
	if (
		reasons.some(
			(r) =>
				r.kind === 'default_branch_missing' ||
				r.kind === 'default_branch_no_upstream' ||
				r.kind === 'default_branch_gone'
		)
	) {
		problems = problems.filter((p) => p.kind !== 'followed');
	}
	for (const reason of reasons) problems.push({ kind: 'needs_human', reason });
	return problems;
};

export interface RepoReadinessFormatOptions {
	/**
	 * The `repos` invocation a fix names, from `to_repos_command` when the run passed `--registry`.
	 *
	 * @default `'repos'`
	 */
	repos_command?: string;
}

/**
 * What a readiness problem says is wrong with the repo keyed `key`, and how to fix it, as
 * two fragments for one line.
 */
export const format_repo_readiness_problem = (
	key: string,
	problem: RepoReadinessProblem,
	options: RepoReadinessFormatOptions = {}
): { what: string; fix: string } => {
	const repos = options.repos_command ?? 'repos';
	const status_fix = `\`${repos} status ${key}\` says what it found`;
	switch (problem.kind) {
		case 'unprobed':
			return { what: `can't be read: ${problem.detail}`, fix: status_fix };
		case 'no_branch':
			return {
				what: 'its registry entry follows no branch',
				fix: 'declare its `branch` in repos.toml'
			};
		case 'off_branch': {
			const { branch, head } = problem;
			return {
				what:
					head.kind === 'branch'
						? `on \`${head.name}\`, not \`${branch}\``
						: `detached at ${head.commit.slice(0, 12)}, not on \`${branch}\``,
				fix: `switch to \`${branch}\` once the work there is committed or stashed`
			};
		}
		case 'dirty':
			return {
				what: `uncommitted changes (${format_uncommitted(problem.uncommitted)})`,
				fix: 'commit, stash, or discard them (untracked files count)'
			};
		case 'in_progress':
			return {
				what: `${problem.op === null ? 'an operation' : `a ${OP_LABELS[problem.op]}`} is in progress`,
				fix: problem.op === null ? 'finish or abort it' : OP_FIXES[problem.op]
			};
		case 'followed':
			return format_followed(key, problem.branch, problem.relation, repos);
		case 'fetch_failed':
			return {
				what: `fetching origin failed (${format_fetch_failure(problem.failure)})`,
				fix: `fix the remote, then rerun (\`${repos} status --fetch ${key}\` retries the fetch)`
			};
		case 'busy':
			return {
				what: `another live Claude Code session works in its checkout (pid ${problem.sessions.map((s) => s.pid).join(', ')})`,
				fix: 'wait for it to finish, or end it'
			};
		case 'needs_human':
			return {
				what: format_needs_human(problem.reason),
				fix: `\`${repos} status ${key}\` names the fix`
			};
	}
};

/** Why the repos a release step reads aren't ready to be rewritten or published. */
export interface ReleaseReadiness {
	/** Problems with the whole report, which hold every repo. */
	global: Array<string>;
	/** Each not-ready repo's problems, by registry key, as `what — fix` lines. */
	by_key: Map<string, Array<string>>;
}

/**
 * What keeps a release step from rewriting or publishing the repos of `keys`, read from a
 * `repos status --fetch --json` report (`repo_readiness_for_publish`). A key the report
 * lacks isn't ready.
 *
 * An unfetched report goes in `global`. So does unavailable busy detection, since a live
 * session it can't vouch for may be working in any checkout.
 */
export const check_release_readiness = (
	options: {
		report: ReposStatusReport;
		keys: ReadonlyArray<string>;
	} & RepoReadinessFormatOptions
): ReleaseReadiness => {
	const { report, keys, repos_command } = options;
	const repos = repos_command ?? 'repos';
	const by_entry = new Map(report.entries.map((e) => [e.key, e] as const));

	const global: Array<string> = [];
	if (!report.fetched) {
		global.push(`the report wasn't fetched, so "in sync" is only as fresh as the last fetch`);
	}
	if (report.sessions.kind === 'unavailable') {
		global.push(
			`busy detection is unavailable (${format_unavailable(report.sessions.reason)}), so a live session can't be ruled out of any checkout — \`${repos} status\` says why`
		);
	}

	const by_key: Map<string, Array<string>> = new Map();
	for (const key of keys) {
		const entry = by_entry.get(key);
		const problems: Array<RepoReadinessProblem> = entry
			? repo_readiness_for_publish(entry)
			: [{ kind: 'unprobed', detail: 'not in the `repos status` report' }];
		if (problems.length === 0) continue;
		by_key.set(
			key,
			problems.map((problem) => {
				const { what, fix } = format_repo_readiness_problem(key, problem, options);
				// a failed publish leaves dirt whose changesets committing or discarding would lose
				const after_failure =
					problem.kind === 'dirty'
						? ' — after a failed `gro publish`, see the troubleshooting doc first'
						: '';
				return `${what} — ${fix}${after_failure}`;
			})
		);
	}
	return { global, by_key };
};

/**
 * An entry's problems for `gitops_sync`: `refused` ones stop the run, and `warned` ones are
 * logged.
 *
 * Off its branch, dirty, or mid-operation is refused, since the site would show that
 * working tree's modules beside origin's CI. `allow_dirty` reads such a repo as it sits and
 * warns instead. An entry that can't be read or follows no branch is refused either way.
 *
 * A followed branch not in sync with origin and a failed fetch only warn. Busy sessions and
 * `needs_human` reasons are left out, since generating moves nothing in the repo.
 */
export const repo_readiness_for_gen = (
	entry: ReposEntryStatus,
	options: { allow_dirty?: boolean } = {}
): { refused: Array<RepoReadinessProblem>; warned: Array<RepoReadinessProblem> } => {
	const { allow_dirty = false } = options;
	const refused: Array<RepoReadinessProblem> = [];
	const warned: Array<RepoReadinessProblem> = [];
	for (const problem of repo_readiness_at_rest(entry)) {
		switch (problem.kind) {
			case 'unprobed':
			case 'no_branch':
				refused.push(problem);
				break;
			case 'off_branch':
			case 'dirty':
			case 'in_progress':
				(allow_dirty ? warned : refused).push(problem);
				break;
			default:
				warned.push(problem);
		}
	}
	if (entry.fetch_error !== null) {
		warned.push({ kind: 'fetch_failed', failure: entry.fetch_error });
	}
	return { refused, warned };
};

/**
 * Whether `gitops_sync` can generate the site data from the repos of `keys`, by
 * `repo_readiness_for_gen`. On failure `lines` has one per refused problem, naming the repo
 * and the fix, and `message` is the whole refusal. `warnings` has the problems that only
 * warn, either way. A key the report lacks is refused.
 *
 * @param options.now - unix seconds, for how long ago each repo was fetched (defaults to the clock)
 */
export const check_gen_readiness = (
	options: {
		report: ReposStatusReport;
		keys: ReadonlyArray<string>;
		allow_dirty?: boolean;
		now?: number;
	} & RepoReadinessFormatOptions
): Result<
	{ warnings: Array<string> },
	{ message: string; lines: Array<string>; warnings: Array<string> }
> => {
	const { report, keys, allow_dirty = false, now = Math.floor(Date.now() / 1000) } = options;
	const by_key = new Map(report.entries.map((e) => [e.key, e] as const));

	const lines: Array<string> = [];
	const warnings: Array<string> = [];
	for (const key of keys) {
		const entry = by_key.get(key);
		const { refused, warned } = entry
			? repo_readiness_for_gen(entry, { allow_dirty })
			: {
					refused: [{ kind: 'unprobed', detail: 'not in the `repos status` report' } as const],
					warned: []
				};
		for (const problem of refused) {
			const { what, fix } = format_repo_readiness_problem(key, problem, options);
			lines.push(`${key}: ${what} — ${fix}`);
		}
		for (const problem of warned) {
			const { what, fix } = format_repo_readiness_problem(key, problem, options);
			warnings.push(`${key}: ${what}${format_as_of(entry, problem, now)} — ${fix}`);
		}
	}

	if (lines.length === 0) return { ok: true, warnings };
	const message =
		"not generating the site data: it pairs each repo's working tree with origin's CI, " +
		'so each must be on its registry branch, clean, and idle — or pass `--allow_dirty` ' +
		`to read them as they sit:\n  ${lines.join('\n  ')}`;
	return { ok: false, message, lines, warnings };
};

/** The repos not at rest (`repo_readiness_at_rest`), in the order given. */
export const repos_not_at_rest = (entries: ReadonlyArray<ReposEntryStatus>): Array<RepoReadiness> =>
	entries
		.map((entry) => ({ key: entry.key, entry, problems: repo_readiness_at_rest(entry) }))
		.filter((r) => r.problems.length > 0);

/**
 * The read-only diagnostics' readiness block as lines: a header, then one per problem.
 * Empty when every repo is at rest.
 *
 * @param not_ready - from `repos_not_at_rest`
 * @param now - unix seconds, for how long ago each repo was fetched
 */
export const format_readiness_block = (
	not_ready: ReadonlyArray<RepoReadiness>,
	now: number
): Array<string> => {
	if (not_ready.length === 0) return [];
	const lines = [
		'not at rest, so read as they sit (a release step holds all but a branch ahead of origin):'
	];
	for (const { key, entry, problems } of not_ready) {
		for (const problem of problems) {
			const { what } = format_repo_readiness_problem(key, problem);
			lines.push(`  ${key}: ${what}${format_as_of(entry, problem, now)}`);
		}
	}
	return lines;
};

const OP_LABELS: Record<ReposInProgressOp, string> = {
	rebase: 'rebase',
	merge: 'merge',
	cherry_pick: 'cherry-pick',
	revert: 'revert',
	bisect: 'bisect',
	sequencer: 'cherry-pick or revert sequence',
	am: '`git am`'
};

const OP_FIXES: Record<ReposInProgressOp, string> = {
	rebase: 'finish or abort it (`git rebase --continue` or `--abort`)',
	merge: 'finish or abort it (`git merge --continue` or `--abort`)',
	cherry_pick: 'finish or abort it (`git cherry-pick --continue` or `--abort`)',
	revert: 'finish or abort it (`git revert --continue` or `--abort`)',
	bisect: 'end it (`git bisect reset`)',
	sequencer: 'finish or abort it (`git cherry-pick` or `git revert`, `--continue` or `--abort`)',
	am: 'finish or abort it (`git am --continue` or `--abort`)'
};

const format_followed = (
	key: string,
	branch: string,
	relation: ReposRelation | null,
	repos: string
): { what: string; fix: string } => {
	const b = `\`${branch}\``;
	if (relation === null) {
		return {
			what: `${b} isn't compared with origin`,
			fix: `\`${repos} status ${key}\` says why`
		};
	}
	switch (relation.kind) {
		case 'in_sync':
			return { what: `${b} is in sync with origin`, fix: 'nothing' };
		case 'ahead':
			return {
				what: `${b} is ${plural(relation.commits, 'commit')} ahead of origin (unpushed)`,
				fix: `\`${repos} sync ${key}\` pushes it`
			};
		case 'behind':
			return {
				what: `${b} is ${plural(relation.commits, 'commit')} behind origin`,
				fix: `\`${repos} sync ${key}\` fast-forwards it`
			};
		case 'diverged':
			return {
				what: `${b} has diverged from origin (${relation.ahead} ahead, ${relation.behind} behind)`,
				fix: `\`${repos} sync ${key}\` rebases it onto origin and pushes it when it's sync's to rebase (\`${repos} status ${key}\` says) and its commits replay cleanly; otherwise rebase or merge it by hand, then push`
			};
		case 'shallow':
			return {
				what: `${b} is shallow and not at origin's tip`,
				fix: `\`${repos} sync ${key}\` moves it`
			};
		case 'gone':
			return {
				what: `${b} tracks an upstream gone from origin`,
				fix: 'repoint its upstream by hand'
			};
		case 'unmapped':
			return {
				what: `${b} tracks an upstream origin's fetch refspec doesn't map`,
				fix: "fix origin's fetch refspec by hand"
			};
		case 'untracked':
			return {
				what: `${b} tracks no upstream on origin`,
				fix: `set it (\`git branch -u origin/${branch} ${branch}\`)`
			};
	}
};

const format_needs_human = (reason: ReposNeedsHuman): string => {
	switch (reason.kind) {
		case 'not_a_repo':
			return `isn't a repo: ${reason.detail}`;
		case 'operation_in_progress':
			return `a ${OP_LABELS[reason.op]} is in progress in ${reason.checkout}`;
		case 'origin_mismatch':
			return `origin isn't the registry's repo (${reason.expected})`;
		case 'origin_not_https':
			return `origin isn't the registry's repo over HTTPS (${reason.expected})`;
		case 'fetch_url_mismatch':
			return `origin's fetch reaches ${reason.fetch_url}, not ${reason.expected}`;
		case 'worktree_unreadable':
			return `a worktree's git dir can't be read (${reason.path})`;
		case 'default_branch_missing':
			return `has no local \`${reason.branch}\`, the branch its entry follows`;
		case 'default_branch_no_upstream':
			return `\`${reason.branch}\` tracks no upstream on origin`;
		case 'default_branch_gone':
			return `\`${reason.branch}\`'s upstream is gone from origin`;
		case 'unexpected_detached':
			return `${reason.checkout} is detached`;
		case 'checkout_unresolvable':
			return `a checkout's path can't be resolved (${reason.path}: ${reason.error}), so a session there can't be ruled out`;
		case 'unlisted_git_dir':
			return `a git dir no worktree list names shares its refs (${reason.git_dir})`;
		case 'push_url_mismatch':
			return `origin's push URL isn't the registry's repo (${reason.expected})`;
		case 'clone_shares_repo':
			return `shares its repo with \`${reason.with}\``;
		case 'cloned_unregistered':
			return `an unregistered dir clones it (${reason.dir})`;
	}
};

/**
 * A fetch failure in words, kept the same as Rust's `RemoteFailure::words` with its detail,
 * so these messages and `repos status --verbose` agree.
 */
const format_fetch_failure = (failure: ReposFetchFailure): string => {
	switch (failure.kind) {
		case 'ref_gone':
			return `origin has no ${failure.refname}`;
		case 'unreachable':
			return `${UNREACHABLE_WORDS[failure.cause]} — ${failure.message}`;
		case 'repo_not_found':
			return `repo not found — ${failure.message}`;
		case 'timed_out':
			return `timed out after ${failure.after_secs}s`;
		case 'failed':
			return failure.message;
		case 'refspec_outside_origin':
			return `not run — refspec ${failure.refspec} writes outside refs/remotes/origin/`;
		case 'origin_refs_shared':
			return `not run — remote ${failure.remote}'s refspec ${failure.refspec} can write under refs/remotes/origin/, which pruning origin may empty`;
		case 'legacy_remotes_unreadable':
			return `not run — the legacy remote ${failure.path} couldn't be read, and may share origin's refs`;
	}
};

const UNREACHABLE_WORDS: Record<ReposUnreachableCause, string> = {
	dns: 'host not found',
	connection: 'no connection',
	host_key: 'host not trusted',
	auth: 'access denied'
};

const format_unavailable = (reason: ReposUnavailable): string => {
	switch (reason.kind) {
		case 'home_unknown':
			return 'HOME is unset';
		case 'relative_config_dir':
			return `a relative CLAUDE_CONFIG_DIR, ${reason.path}`;
		case 'unreadable':
		case 'unparseable':
			return `${reason.kind}: ${reason.path}: ${reason.error}`;
		case 'foreign_pid_domain':
			return `a session from another machine or pid namespace: ${reason.path}`;
	}
};

const unprobed_detail = (entry: ReposEntryStatus): string => {
	if (entry.probe_error !== null) return `probing failed: ${entry.probe_error.message}`;
	switch (entry.presence.kind) {
		case 'missing':
			return 'missing';
		case 'not_a_repo':
			return 'not a git repo';
		case 'present':
			return 'no checkout was probed';
	}
};

const format_uncommitted = (u: ReposUncommitted): string =>
	(
		[
			['staged', u.staged],
			['unstaged', u.unstaged],
			['untracked', u.untracked],
			['conflicted', u.conflicted]
		] as const
	)
		.filter(([, n]) => n > 0)
		.map(([label, n]) => `${n} ${label}`)
		.join(', ');

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/**
 * How old the remote-tracking refs behind a followed-branch problem are, as a suffix for its
 * line. Empty for any other problem.
 */
const format_as_of = (
	entry: ReposEntryStatus | null | undefined,
	problem: RepoReadinessProblem,
	now: number
): string => (problem.kind === 'followed' && entry ? ` (${format_fetched_at(entry, now)})` : '');

const format_fetched_at = (entry: ReposEntryStatus, now: number): string =>
	entry.fetched_at === null ? 'never fetched' : `fetched ${format_age(now - entry.fetched_at)} ago`;

const format_age = (seconds: number): string => {
	const s = Math.max(0, seconds);
	if (s < 60) return 'under a minute';
	if (s < 3600) return `${Math.floor(s / 60)}m`;
	if (s < 86400) return `${Math.floor(s / 3600)}h`;
	return `${Math.floor(s / 86400)}d`;
};
