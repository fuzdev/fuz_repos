import type { Logger } from '@fuzdev/fuz_util/log.ts';
import { wait } from '@fuzdev/fuz_util/async.ts';
import type { FetchValueCache } from '@fuzdev/fuz_util/fetch.ts';
import { repo_url_github_owner } from '@fuzdev/fuz_util/package_helpers.ts';

import {
	fetch_github_check_runs,
	fetch_github_pull_requests,
	type GithubCheckRunsItem,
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
 * Any error status but a 401 or 429 is logged and leaves `null` for that repo's `check_runs`
 * or `pull_requests`, and the rest still fetch.
 *
 * @throws {Error} on a 401 (check `SECRET_GITHUB_API_TOKEN`) or 429 response, a network failure, a
 * response of an unexpected shape, or a repo that isn't on GitHub
 */
export const fetch_repo_data = async (options: FetchRepoDataOptions): Promise<Array<RepoJson>> => {
	const { local_repos, token, cache, log, delay = 33, github_api_version, fetch } = options;
	const repos: Array<RepoJson> = [];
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
				log?.error(`failed to fetch CI status (${fetched.status}): ${repo_url}`);
			}
		}

		// pull requests
		await wait(delay);
		const pull_requests = await fetch_github_pull_requests(repo_info, {
			cache,
			log,
			token,
			api_version: github_api_version,
			fetch
		});
		if (!pull_requests) log?.error('failed to fetch pull requests: ' + repo_url);

		repos.push({
			library_json,
			package_json,
			branch,
			check_runs,
			pull_requests
		});
	}
	return repos;
};
