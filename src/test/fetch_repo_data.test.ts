import { assert, describe, test } from 'vitest';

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
		if (url.endsWith('/pulls')) return json_response([]);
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
		'https://api.github.com/repos/test/repo_key/commits/main/check-runs',
		'https://api.github.com/repos/test/repo_key/pulls'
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
		assert.ok(fetch.urls.includes('https://api.github.com/repos/test/a/commits/main/check-runs'));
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
});
