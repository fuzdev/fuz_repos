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
// written into the generated `repos.json`, which carries only these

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
 * 401 or 429. It sends no `state` or `per_page`, so GitHub's defaults decide which come back,
 * and it reads one response, following no later page.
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
	const url = `https://api.github.com/repos/${repo_info.owner_name}/${repo_info.repo_name}/pulls`;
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
	return fetched.value;
};

/**
 * @see
 * https://docs.github.com/en/rest/checks/runs?apiVersion=2022-11-28#list-check-runs-for-a-git-reference
 */
export const GithubCheckRunsItem = s.strip_object({
	status: s.literals(['queued', 'in_progress', 'completed']),
	conclusion: s.nullable(
		s.literals([
			'success',
			'failure',
			'neutral',
			'cancelled',
			'skipped',
			'timed_out',
			'action_required'
		])
	)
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
 * The status is the first that isn't `completed`, else `completed`. The conclusion is the first
 * that isn't `success` or `null`, else the last run's, so a `skipped` run listed before a failed
 * one hides the failure. It sends no `per_page` and reads one response, so runs GitHub leaves to
 * a later page aren't counted.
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
	const url = `https://api.github.com/repos/${repo_info.owner_name}/${repo_info.repo_name}/commits/${ref}/check-runs`;
	const fetched = await fetch_value(url, {
		request: { headers },
		parse: (v) => reduce_check_runs(s.parse_or_throw(GithubCheckRuns, v).check_runs),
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
	return { ok: true, value: fetched.value };
};

const reduce_check_runs = (check_runs: Array<GithubCheckRunsItem>): GithubCheckRunsItem | null => {
	if (!check_runs.length) return null;
	// TODO fix these types and remove the eslint disable, `GithubCheckRunsItem` should maybe have nullable properties?
	let status!: GithubCheckRunsItem['status'];
	let conclusion!: GithubCheckRunsItem['conclusion'];
	for (const check_run of check_runs) {
		if (!status || status === 'completed') {
			status = check_run.status;
		}
		if (!conclusion || conclusion === 'success') {
			conclusion = check_run.conclusion;
		}
	}
	return { status, conclusion };
};
