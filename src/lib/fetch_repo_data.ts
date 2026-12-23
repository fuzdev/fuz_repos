import { TaskError } from '@fuzdev/gro';
import { format_error_detail } from '@fuzdev/gro/error_detail.ts';
import { SchemaError } from '@fuzdev/fuz_schema/schema.ts';
import type { Logger } from '@fuzdev/fuz_util/log.ts';
import { wait } from '@fuzdev/fuz_util/async.ts';
import type { FetchValueCache } from '@fuzdev/fuz_util/fetch.ts';
import { repo_url_github_owner } from '@fuzdev/fuz_util/package_helpers.ts';

import {
	fetch_github_check_runs,
	fetch_github_pull_requests,
	type GithubCheckRunsItem,
	type GithubPullRequests,
	type GithubRepoInfo
} from './github.ts';
import type { RepoJson } from './repo.svelte.ts';
import type { LocalRepoWithLibrary } from './local_repo_library.ts';

export interface FetchRepoDataOptions {
	local_repos: Array<LocalRepoWithLibrary>;
	token?: string;
	/**
	 * The parsed values of past responses, which `fetch_value` revalidates with GitHub by
	 * conditional requests. It's updated in place.
	 */
	cache?: FetchValueCache;
	log?: Logger;
	/**
	 * Milliseconds to wait before each API request.
	 *
	 * @default 33
	 */
	delay?: number;
	/** Replaces the `x-github-api-version` header that `fetch_value` sends by default. */
	github_api_version?: string;
	fetch: typeof globalThis.fetch;
}

/**
 * Fetches each repo's CI status and pull requests from GitHub, in the order given. Requests
 * go one at a time with a delay before each, to respect its rate limits.
 *
 * CI status is read only for a repo whose registry entry declares `ci`, on the branch the
 * entry follows, or `main` when it names none.
 *
 * A failed request is logged and leaves `null` for that repo's `check_runs` or
 * `pull_requests`, and the rest still fetch. That covers a network failure, an error status
 * other than 401 or 429, and a response of an unexpected shape. A last warning counts the
 * failures, since the dashboard shows a `null` as if there were nothing to report. When every
 * request failed it throws, so an outage can't replace the site's data with `null`s.
 *
 * @throws {Error} on a 401 (check `SECRET_GITHUB_API_TOKEN`) or 429 response, or a repo that isn't
 * on GitHub
 * @throws {TaskError} if there are repos and every request failed
 */
export const fetch_repo_data = async (options: FetchRepoDataOptions): Promise<Array<RepoJson>> => {
	const { local_repos, token, cache, log, delay = 33, github_api_version, fetch } = options;
	const repos: Array<RepoJson> = [];
	// counted apart from `repos`, where `null` can also mean no CI or no check runs
	let requests = 0;
	let ci_failures = 0;
	let pull_request_failures = 0;
	for (const { library_json, package_json, entry } of local_repos) {
		const repo_url = entry.url;
		const repo_info: GithubRepoInfo = {
			owner_name: repo_url_github_owner(repo_url),
			repo_name: repo_url.slice(repo_url.lastIndexOf('/') + 1)
		};
		const branch = entry.branch ?? 'main';

		// CI status, for repos the registry says run CI
		let check_runs: GithubCheckRunsItem | null = null;
		if (entry.ci) {
			await wait(delay);
			requests++;
			try {
				const fetched = await fetch_github_check_runs(repo_info, {
					cache,
					log,
					token,
					api_version: github_api_version,
					ref: branch,
					fetch
				});
				if (fetched.ok) {
					check_runs = fetched.value;
					if (!check_runs) log?.debug(`no check runs on \`${branch}\`: ${repo_url}`);
				} else {
					ci_failures++;
					log?.error(`failed to fetch CI status (${fetched.status}): ${repo_url}`);
				}
			} catch (err) {
				const reason = to_failure_reason(err);
				ci_failures++;
				log?.error(`failed to fetch CI status (${reason}): ${repo_url}`);
			}
		}

		// pull requests
		await wait(delay);
		requests++;
		let pull_requests: GithubPullRequests | null = null;
		try {
			pull_requests = await fetch_github_pull_requests(repo_info, {
				cache,
				log,
				token,
				api_version: github_api_version,
				fetch
			});
			if (!pull_requests) {
				pull_request_failures++;
				log?.error(`failed to fetch pull requests: ${repo_url}`);
			}
		} catch (err) {
			const reason = to_failure_reason(err);
			pull_request_failures++;
			log?.error(`failed to fetch pull requests (${reason}): ${repo_url}`);
		}

		repos.push({
			library_json,
			package_json,
			branch,
			check_runs,
			pull_requests
		});
	}

	const failures = ci_failures + pull_request_failures;
	if (failures > 0) {
		if (failures === requests) {
			throw new TaskError('not generating the site data: every GitHub request failed');
		}
		const lacks: Array<string> = [];
		if (ci_failures > 0) lacks.push(`CI status (${ci_failures})`);
		if (pull_request_failures > 0) lacks.push(`pull requests (${pull_request_failures})`);
		log?.warn(
			`${failures} of ${requests} GitHub requests failed, so the site lacks: ${lacks.join(', ')}`
		);
	}
	return repos;
};

/**
 * Why one request failed: the network, which `fetch` reports as a `TypeError`, or a body that
 * isn't JSON or has an unexpected shape. Rethrows anything else, which ends the whole fetch.
 */
const to_failure_reason = (err: unknown): string => {
	if (err instanceof TypeError || err instanceof SyntaxError || err instanceof SchemaError) {
		return format_error_detail(err);
	}
	throw err;
};
