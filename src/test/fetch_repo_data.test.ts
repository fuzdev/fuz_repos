import { assert, describe, test } from 'vitest';
import type { Logger } from '@fuzdev/fuz_util/log.ts';
import { assert_rejects } from '@fuzdev/fuz_util/testing.ts';

import { fetch_repo_data } from '#lib/fetch_repo_data.ts';
import type { LocalRepoWithLibrary } from '#lib/local_repo_library.ts';
import {
	create_mock_repo_with_library,
	create_mock_repos_entry,
	create_stream_log
} from './test_helpers.ts';

const json_response = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * A `fetch` answering each repo's pulls with none and its check runs from
 * `check_runs` by repo name (a status number fails the request), recording
 * each URL.
 */
const create_fetch = (
	check_runs: Record<string, Array<{ status: string; conclusion: string | null }> | number>
): typeof globalThis.fetch & { urls: Array<string> } => {
	const urls: Array<string> = [];
	const fetch = async (input: string | URL | Request): Promise<Response> => {
		const url = String(input instanceof Request ? input.url : input);
		urls.push(url);
		if (new URL(url).pathname.endsWith('/pulls')) return json_response([]);
		const name = /\/repos\/test\/([^/]+)\//.exec(url)![1]!;
		const runs = check_runs[name] ?? [];
		if (typeof runs === 'number') return json_response({ message: 'nope' }, runs);
		return json_response({ total_count: runs.length, check_runs: runs });
	};
	return Object.assign<typeof globalThis.fetch, { urls: Array<string> }>(fetch, { urls });
};

const create_repo = (name: string, ci = true): LocalRepoWithLibrary => {
	const repo = create_mock_repo_with_library({ name });
	repo.entry = create_mock_repos_entry({ key: name, ci });
	return repo;
};

test("asks GitHub for the registry URL's repo, not the package's name", async () => {
	const repo = create_mock_repo_with_library({ name: '@scope/pkg' });
	repo.entry = create_mock_repos_entry({ key: 'repo_key' });
	const fetch = create_fetch({});
	await fetch_repo_data({ local_repos: [repo], delay: 0, fetch });
	assert.deepEqual(fetch.urls, [
		'https://api.github.com/repos/test/repo_key/commits/main/check-runs?per_page=100',
		'https://api.github.com/repos/test/repo_key/pulls?per_page=100'
	]);
});

describe('fetch_repo_data CI status', () => {
	test('a repo without CI is not asked for check runs, and nothing is logged', async () => {
		const fetch = create_fetch({});
		const log = create_stream_log();
		const [repo] = await fetch_repo_data({
			local_repos: [create_repo('a', false)],
			log,
			delay: 0,
			fetch
		});
		assert.strictEqual(repo!.check_runs, null);
		assert.ok(fetch.urls.every((u) => !u.includes('check-runs')));
		assert.deepEqual(log.stderr, []);
	});

	test('a branch with no check runs is null, not a failure', async () => {
		const log = create_stream_log();
		const [repo] = await fetch_repo_data({
			local_repos: [create_repo('a')],
			log,
			delay: 0,
			fetch: create_fetch({ a: [] })
		});
		assert.strictEqual(repo!.check_runs, null);
		assert.deepEqual(log.stderr, []);
	});

	test('check runs reduce to one status, read for the entry branch', async () => {
		const fetch = create_fetch({ a: [{ status: 'completed', conclusion: 'success' }] });
		const [repo] = await fetch_repo_data({
			local_repos: [create_repo('a')],
			delay: 0,
			fetch
		});
		assert.deepEqual(repo!.check_runs, { status: 'completed', conclusion: 'success' });
		assert.ok(fetch.urls.some((u) => u.includes('/repos/test/a/commits/main/check-runs')));
	});

	test('a failed fetch is logged as an error and the rest still fetch', async () => {
		const log = create_stream_log();
		const repos = await fetch_repo_data({
			local_repos: [create_repo('a'), create_repo('b')],
			log,
			delay: 0,
			fetch: create_fetch({ a: 500, b: [{ status: 'completed', conclusion: 'success' }] })
		});
		assert.strictEqual(repos[0]!.check_runs, null);
		assert.isNotNull(repos[1]!.check_runs);
		assert.ok(log.stderr.some((l) => l.includes('failed to fetch CI status (500)')));
	});

	const passed = { status: 'completed', conclusion: 'success' };

	/** `create_fetch({a: [passed], b: [passed]})`, with `fail` answering for `a`'s `path`. */
	const create_failing_fetch = (path: string, fail: () => Response): typeof globalThis.fetch => {
		const fetch = create_fetch({ a: [passed], b: [passed] });
		return async (input) => {
			const { pathname } = new URL(input instanceof Request ? input.url : input);
			return pathname === `/repos/test/a/${path}` ? fail() : fetch(input);
		};
	};
	const failures: Array<[label: string, fail: () => Response, reason: string]> = [
		[
			'a network failure',
			() => {
				throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND') });
			},
			'fetch failed'
		],
		['a body of an unexpected shape', () => json_response({ nope: true }), 'expected'],
		[
			'a body that is not JSON',
			() => new Response('<html>', { headers: { 'content-type': 'application/json' } }),
			'JSON'
		]
	];

	test.each(failures)('%s is logged and the rest still fetch', async (_label, fail, reason) => {
		const local_repos = [create_repo('a'), create_repo('b')];

		const ci_log = create_stream_log();
		const ci = await fetch_repo_data({
			local_repos,
			log: ci_log,
			delay: 0,
			fetch: create_failing_fetch('commits/main/check-runs', fail)
		});
		assert.deepEqual(
			ci.map((r) => [r.check_runs, r.pull_requests]),
			[
				[null, []],
				[passed, []]
			]
		);
		const [ci_line] = ci_log.stderr;
		assert.include(ci_line, 'failed to fetch CI status (');
		assert.include(ci_line, reason);
		assert.include(ci_line, 'https://github.com/test/a');

		const pulls_log = create_stream_log();
		const pulls = await fetch_repo_data({
			local_repos,
			log: pulls_log,
			delay: 0,
			fetch: create_failing_fetch('pulls', fail)
		});
		assert.deepEqual(
			pulls.map((r) => [r.check_runs, r.pull_requests]),
			[
				[passed, null],
				[passed, []]
			]
		);
		const [pulls_line] = pulls_log.stderr;
		assert.include(pulls_line, 'failed to fetch pull requests (');
		assert.include(pulls_line, reason);
		assert.include(pulls_line, 'https://github.com/test/a');
	});

	test.each([401, 429])('a %i ends the fetch, sending no further request', async (status) => {
		const fetch = create_fetch({ a: status, b: [passed] });
		await assert_rejects(
			() => fetch_repo_data({ local_repos: [create_repo('a'), create_repo('b')], delay: 0, fetch }),
			status === 401 ? /SECRET_GITHUB_API_TOKEN/ : /ratelimit/
		);
		assert.lengthOf(fetch.urls, 1);
	});
});

describe('fetch_repo_data over the whole run', () => {
	/** Fails each request whose path ends with one of `failing`, and answers the rest with nothing. */
	const fetch_with = (
		local_repos: Array<LocalRepoWithLibrary>,
		failing: Array<string>,
		log?: Logger
	) => {
		const fetch = create_fetch({});
		return fetch_repo_data({
			local_repos,
			log,
			delay: 0,
			fetch: async (input) => {
				const { pathname } = new URL(input instanceof Request ? input.url : input);
				if (!failing.some((f) => pathname.endsWith(f))) return fetch(input);
				if (pathname.includes('/a/')) throw new TypeError('fetch failed');
				return json_response({ message: 'nope' }, 500);
			}
		});
	};
	const all = ['/check-runs', '/pulls'];
	const refusal = /^not generating the site data: every GitHub request failed$/;

	test('throws when every request failed', async () => {
		await assert_rejects(() => fetch_with([create_repo('a'), create_repo('b')], all), refusal);
		await assert_rejects(() => fetch_with([create_repo('a')], all), refusal);
		// its only request is for pull requests
		await assert_rejects(() => fetch_with([create_repo('a', false)], all), refusal);
	});

	test('returns when one kind of request failed and the other did not', async () => {
		const local_repos = [create_repo('a'), create_repo('b')];
		// the branches have no check runs, so both fields are `null` though CI was answered
		const no_pulls = await fetch_with(local_repos, ['/pulls']);
		assert.deepEqual(
			no_pulls.map((r) => [r.check_runs, r.pull_requests]),
			[
				[null, null],
				[null, null]
			]
		);
		const no_ci = await fetch_with(local_repos, ['/check-runs']);
		assert.deepEqual(
			no_ci.map((r) => [r.check_runs, r.pull_requests]),
			[
				[null, []],
				[null, []]
			]
		);
	});

	test('ends with one warning that counts the failed requests by what they were for', async () => {
		const local_repos = [create_repo('a'), create_repo('b'), create_repo('c', false)];
		const last_warning = async (failing: Array<string>) => {
			const log = create_stream_log();
			await fetch_with(local_repos, failing, log);
			assert.lengthOf(
				log.stderr.filter((l) => l.includes('GitHub requests failed')),
				failing.length > 0 ? 1 : 0
			);
			return log.stderr.at(-1);
		};
		assert.isUndefined(await last_warning([]));
		assert.include(
			await last_warning(['/a/commits/main/check-runs', '/pulls']),
			'4 of 5 GitHub requests failed, so the site lacks: CI status (1), pull requests (3)'
		);
		const ci_alone = await last_warning(['/check-runs']);
		assert.include(ci_alone, '2 of 5 GitHub requests failed, so the site lacks: CI status (2)');
		assert.notInclude(ci_alone, 'pull requests');
	});

	test('returns nothing for no repos', async () => {
		assert.deepEqual(await fetch_with([], all), []);
	});
});
