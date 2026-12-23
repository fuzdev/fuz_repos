import type { Logger } from '@fuzdev/fuz_util/log.ts';
import { fetch_value, type FetchValueCache } from '@fuzdev/fuz_util/fetch.ts';
import type { Result } from '@fuzdev/fuz_util/result.ts';
import * as s from '@fuzdev/fuz_schema/schema.ts';

/**
 * The repo a GitHub call reads, both names as in its GitHub URL. The calls throw when
 * `owner_name` is `null`, as it is for a repo that isn't on GitHub.
 */
export interface GithubRepoInfo {
	owner_name: string | null;
	repo_name: string;
}

// GitHub's responses carry many more fields than these, and add fields over
// time, so the objects accept unknown keys and drop them: what's kept is
// written into the generated `repos.json`, which carries only these.
// It adds values over time too, so a run's status and conclusion are any string

/** The most items GitHub returns in one page. */
const PER_PAGE = 100;

/**
 * @see https://docs.github.com/en/rest/pulls/pulls?apiVersion=2022-11-28#list-pull-requests
 */
export const GithubPullRequest = s.strip_object({
	number: s.number,
	title: s.string,
	user: s.strip_object({
		login: s.string
	}),
	draft: s.boolean
});
export type GithubPullRequest = s.Infer<typeof GithubPullRequest>;
export const GithubPullRequests = s.array(GithubPullRequest);
export type GithubPullRequests = s.Infer<typeof GithubPullRequests>;

/**
 * Fetches a repo's pull requests, or `null` when the response has an error status other than
 * 401 or 429. It sends no `state`, so GitHub's default decides which come back. It reads only
 * the first page, of up to 100, and logs a warning when that page is full.
 *
 * @throws {Error} on a 401 (check `SECRET_GITHUB_API_TOKEN`) or 429 response, a network failure, or
 * a response of an unexpected shape
 * @see https://docs.github.com/en/rest/pulls/pulls?apiVersion=2022-11-28#list-pull-requests
 */
export const fetch_github_pull_requests = async (
	repo_info: GithubRepoInfo,
	options: {
		cache?: FetchValueCache;
		log?: Logger;
		token?: string;
		api_version?: string;
		fetch: typeof globalThis.fetch;
	}
): Promise<GithubPullRequests | null> => {
	const { cache, log, token, api_version, fetch } = options;
	if (!repo_info.owner_name) throw Error('owner_name is required');
	const headers = api_version ? new Headers({ 'x-github-api-version': api_version }) : undefined;
	const url = `https://api.github.com/repos/${repo_info.owner_name}/${repo_info.repo_name}/pulls?per_page=${PER_PAGE}`;
	const fetched = await fetch_value(url, {
		request: { headers },
		parse: (v) => s.parse_or_throw(GithubPullRequests, v),
		token,
		cache,
		log,
		fetch
	});
	if (!fetched.ok) {
		// TODO @many this is messy but I think it's the main case we need to worry about?
		if (fetched.status === 401) {
			throw Error(
				'401 response fetching github pull requests - check your SECRET_GITHUB_API_TOKEN'
			);
		}
		return null;
	}
	// the response has no total, so a full page is the only sign of a next one
	if (fetched.value.length >= PER_PAGE) {
		log?.warn(`read only the first ${PER_PAGE} pull requests: ${url}`);
	}
	return fetched.value;
};

/**
 * @see
 * https://docs.github.com/en/rest/checks/runs?apiVersion=2022-11-28#list-check-runs-for-a-git-reference
 */
export const GithubCheckRunsItem = s.strip_object({
	/** `completed` once the run is over, any other while it isn't. */
	status: s.string,
	/**
	 * How a completed run ended, like `success` or `failure`, and `null` before that. Reduced from
	 * several runs, it can be set while `status` isn't `completed`.
	 */
	conclusion: s.nullable(s.string)
});
export type GithubCheckRunsItem = s.Infer<typeof GithubCheckRunsItem>;
export const GithubCheckRuns = s.strip_object({
	total_count: s.number,
	check_runs: s.array(GithubCheckRunsItem)
});
export type GithubCheckRuns = s.Infer<typeof GithubCheckRuns>;

/**
 * Fetches the check runs on `ref` and reduces them to one overall status and conclusion. The
 * value is `null` when the ref has none, as in a repo without CI. A response with an error
 * status other than 401 or 429 is a failed `Result`.
 *
 * The status is the first that isn't `completed`, else `completed`. The conclusion is the worst
 * any run has: `failure`, `timed_out`, `startup_failure`, `action_required`, `cancelled`,
 * `stale`, then the first other that isn't `success`, `neutral`, or `skipped`. When no run has
 * one of those it's `success`, or `null` while a run has no conclusion yet. It reads only the first
 * page, of up to 100 runs, and logs a warning when GitHub counts more.
 *
 * @param options.ref - the git ref to read, `main` by default
 * @throws {Error} on a 401 (check `SECRET_GITHUB_API_TOKEN`) or 429 response, a network failure, or
 * a response of an unexpected shape
 * @see
 * https://docs.github.com/en/rest/checks/runs?apiVersion=2022-11-28#list-check-runs-for-a-git-reference
 */
export const fetch_github_check_runs = async (
	repo_info: GithubRepoInfo,
	options: {
		cache?: FetchValueCache;
		log?: Logger;
		token?: string;
		api_version?: string;
		ref?: string;
		fetch: typeof globalThis.fetch;
	}
): Promise<Result<{ value: GithubCheckRunsItem | null }, { status: number; message: string }>> => {
	const { cache, log, token, api_version, ref = 'main', fetch } = options;
	if (!repo_info.owner_name) throw Error('owner_name is required');
	const headers = api_version ? new Headers({ 'x-github-api-version': api_version }) : undefined;
	const url = `https://api.github.com/repos/${repo_info.owner_name}/${repo_info.repo_name}/commits/${ref}/check-runs?per_page=${PER_PAGE}`;
	const fetched = await fetch_value(url, {
		request: { headers },
		// cached unreduced, because a 304 returns the cached value without calling this.
		// A change to `GithubCheckRuns` still needs a new key
		parse: (v) => s.parse_or_throw(GithubCheckRuns, v),
		token,
		cache,
		log,
		fetch
	});
	if (!fetched.ok) {
		// TODO @many this is messy but I think it's the main case we need to worry about?
		if (fetched.status === 401) {
			throw Error('401 response fetching github CI status - check your SECRET_GITHUB_API_TOKEN');
		}
		return { ok: false, status: fetched.status, message: fetched.message };
	}
	const { total_count, check_runs } = fetched.value;
	if (total_count > check_runs.length) {
		log?.warn(`read ${check_runs.length} of ${total_count} check runs: ${url}`);
	}
	return { ok: true, value: reduce_check_runs(check_runs) };
};

/** The conclusions that don't fail a ref's checks. */
const PASSING = new Set(['success', 'neutral', 'skipped']);

/** The conclusions that fail a ref's checks, worst first. One in neither list does too, ranked last. */
const FAILING = [
	'failure',
	'timed_out',
	'startup_failure',
	'action_required',
	'cancelled',
	'stale'
];

const reduce_check_runs = (check_runs: Array<GithubCheckRunsItem>): GithubCheckRunsItem | null => {
	if (!check_runs.length) return null;
	const status = check_runs.find((r) => r.status !== 'completed')?.status ?? 'completed';
	const conclusions = check_runs.map((r) => r.conclusion);
	const failed =
		FAILING.find((c) => conclusions.includes(c)) ??
		conclusions.find((c) => c !== null && !PASSING.has(c));
	const conclusion = failed ?? (conclusions.includes(null) ? null : 'success');
	return { status, conclusion };
};
