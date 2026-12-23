import { assert, describe, test } from 'vitest';
import type { FetchValueCache } from '@fuzdev/fuz_util/fetch.ts';

import {
	fetch_github_check_runs,
	fetch_github_pull_requests,
	type GithubCheckRunsItem,
	type GithubRepoInfo
} from '#lib/github.ts';
import { create_stream_log } from './test_helpers.ts';

const REPO: GithubRepoInfo = { owner_name: 'test', repo_name: 'a' };

const json_response = (body: unknown, headers: Record<string, string> = {}): Response =>
	new Response(JSON.stringify(body), {
		headers: { 'content-type': 'application/json', ...headers }
	});

const completed = (conclusion: GithubCheckRunsItem['conclusion']): GithubCheckRunsItem => ({
	status: 'completed',
	conclusion
});
const in_progress: GithubCheckRunsItem = { status: 'in_progress', conclusion: null };

describe('fetch_github_check_runs', () => {
	const cases: Array<
		[label: string, runs: Array<GithubCheckRunsItem>, expected: GithubCheckRunsItem | null]
	> = [
		['no runs', [], null],
		['all passed', [completed('success'), completed('success')], completed('success')],
		[
			'a skipped run before a failure',
			[completed('skipped'), completed('failure')],
			completed('failure')
		],
		[
			'a neutral run before a failure',
			[completed('neutral'), completed('failure')],
			completed('failure')
		],
		[
			'a failure before a skipped run',
			[completed('failure'), completed('skipped')],
			completed('failure')
		],
		[
			'a skipped run after a success',
			[completed('success'), completed('skipped')],
			completed('success')
		],
		[
			'only skipped and neutral runs',
			[completed('neutral'), completed('skipped')],
			completed('success')
		],
		[
			'a cancelled run before a failure',
			[completed('cancelled'), completed('failure')],
			completed('failure')
		],
		[
			'the first of two that did not pass',
			[completed('timed_out'), completed('cancelled')],
			completed('timed_out')
		],
		['a run in progress after a success', [completed('success'), in_progress], in_progress],
		['a run in progress before a success', [in_progress, completed('success')], in_progress],
		[
			'a run that did not pass with one in progress',
			[in_progress, completed('cancelled')],
			{ status: 'in_progress', conclusion: 'cancelled' }
		],
		[
			'the first status that is not completed',
			[{ status: 'queued', conclusion: null }, in_progress],
			{ status: 'queued', conclusion: null }
		],
		[
			'the first of two conclusions with no rank',
			[completed('new_b'), completed('new_a')],
			completed('new_b')
		],
		[
			'a failure with a run in progress',
			[in_progress, completed('failure')],
			{ status: 'in_progress', conclusion: 'failure' }
		]
	];
	test.each(cases)('reduces %s', async (_label, runs, expected) => {
		const fetched = await fetch_github_check_runs(REPO, {
			fetch: async () => json_response({ total_count: runs.length, check_runs: runs })
		});
		assert.deepEqual(fetched, { ok: true, value: expected });
	});

	test('reduces to the worst conclusion, whatever the order of the runs', async () => {
		const worst_first = [
			'failure',
			'timed_out',
			'startup_failure',
			'action_required',
			'cancelled',
			'stale',
			'new_conclusion',
			'success'
		];
		for (const [i, worse] of worst_first.entries()) {
			for (const better of worst_first.slice(i + 1)) {
				for (const conclusions of [
					[worse, better],
					[better, worse]
				]) {
					const fetched = await fetch_github_check_runs(REPO, {
						fetch: async () =>
							json_response({ total_count: 2, check_runs: conclusions.map(completed) })
					});
					assert.deepEqual(fetched, { ok: true, value: completed(worse) }, conclusions.join());
				}
			}
		}
	});

	test('takes a status and a conclusion it does not know', async () => {
		const fetch_runs = (run: object) =>
			fetch_github_check_runs(REPO, {
				fetch: async () => json_response({ total_count: 1, check_runs: [run] })
			});
		const stale = { status: 'completed', conclusion: 'stale' };
		assert.deepEqual(await fetch_runs(stale), { ok: true, value: stale });
		const waiting = { status: 'waiting', conclusion: null };
		assert.deepEqual(await fetch_runs(waiting), { ok: true, value: waiting });
	});

	test('caches the runs, not what they reduce to, so a 304 is reduced as the code is now', async () => {
		const cache: FetchValueCache = new Map();
		const runs = [completed('skipped'), completed('failure')];
		let requests = 0;
		const fetch = async (input: string | URL | Request): Promise<Response> => {
			requests++;
			assert(input instanceof Request);
			return input.headers.get('if-none-match') === 'e'
				? new Response(null, { status: 304 })
				: json_response({ total_count: 2, check_runs: runs }, { etag: 'e' });
		};
		await fetch_github_check_runs(REPO, { cache, fetch });
		const [item] = cache.values();
		assert.deepEqual(item!.value, { total_count: 2, check_runs: runs });
		assert.deepEqual(await fetch_github_check_runs(REPO, { cache, fetch }), {
			ok: true,
			value: completed('failure')
		});
		assert.strictEqual(requests, 2);
	});

	test('asks for the most a page holds, and warns when GitHub has more', async () => {
		const urls: Array<string> = [];
		const fetch_total = async (total_count: number) => {
			const log = create_stream_log();
			await fetch_github_check_runs(REPO, {
				log,
				fetch: async (input) => {
					urls.push(input instanceof Request ? input.url : String(input));
					return json_response({ total_count, check_runs: [completed('success')] });
				}
			});
			return log.stderr.join('\n');
		};
		assert.strictEqual(await fetch_total(1), '');
		assert.include(
			await fetch_total(101),
			'read 1 of 101 check runs: https://api.github.com/repos/test/a/commits/main/check-runs'
		);
		assert.strictEqual(new URL(urls[0]!).searchParams.get('per_page'), '100');
	});

	test('warns again on a 304', async () => {
		const cache: FetchValueCache = new Map();
		const fetch = async (input: string | URL | Request): Promise<Response> =>
			(input as Request).headers.has('if-none-match')
				? new Response(null, { status: 304 })
				: json_response({ total_count: 101, check_runs: [completed('success')] }, { etag: 'e' });
		await fetch_github_check_runs(REPO, { cache, fetch });
		const log = create_stream_log();
		await fetch_github_check_runs(REPO, { cache, log, fetch });
		assert.include(log.stderr.join('\n'), 'read 1 of 101 check runs');
	});

	test('never matches an entry cached when the reduced value was', async () => {
		const url = 'https://api.github.com/repos/test/a/commits/main/check-runs';
		const key = `GET::${url}`;
		const old = { key, url, value: completed('skipped'), etag: 'old', last_modified: null };
		const cache: FetchValueCache = new Map([[key, old]]);
		const fetched = await fetch_github_check_runs(REPO, {
			cache,
			fetch: async (input) => {
				assert.isFalse((input as Request).headers.has('if-none-match'));
				return json_response({ total_count: 1, check_runs: [completed('failure')] });
			}
		});
		assert.deepEqual(fetched, { ok: true, value: completed('failure') });
	});
});

describe('fetch_github_pull_requests', () => {
	test('asks for the most a page holds, and warns when it is full', async () => {
		const urls: Array<string> = [];
		const fetch_count = async (count: number) => {
			const log = create_stream_log();
			const pulls = Array.from({ length: count }, (_, i) => ({
				number: i + 1,
				title: 't',
				user: { login: 'u' },
				draft: false
			}));
			const fetched = await fetch_github_pull_requests(REPO, {
				log,
				fetch: async (input) => {
					urls.push(input instanceof Request ? input.url : String(input));
					return json_response(pulls);
				}
			});
			assert.lengthOf(fetched!, count);
			return log.stderr.join('\n');
		};
		assert.strictEqual(await fetch_count(99), '');
		assert.include(
			await fetch_count(100),
			'read only the first 100 pull requests: https://api.github.com/repos/test/a/pulls'
		);
		assert.strictEqual(new URL(urls[0]!).searchParams.get('per_page'), '100');
	});
});
