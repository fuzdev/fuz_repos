import { assert, describe, test, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as s from '@fuzdev/fuz_schema/schema.ts';
import { assert_rejects } from '@fuzdev/fuz_util/testing.ts';
import type { ExportValue } from '@fuzdev/fuz_util/package_json.ts';
import { TaskError } from '@fuzdev/gro';
import { fs } from '@fuzdev/gro/fs.ts';
import { create_fs_paths, type FsPaths } from '@fuzdev/gro/fs_paths.ts';

import type { GitopsConfig } from '#lib/gitops_config.ts';
import {
	create_gitops_sync_task,
	prepare_gitops_sync,
	serialize_repos_json,
	type GitopsSyncDeps,
	type GitopsSyncTaskDeps
} from '#lib/gitops_sync_task.ts';
import { fetch_repo_data } from '#lib/fetch_repo_data.ts';
import { GithubPullRequests } from '#lib/github.ts';
import type { RepoJson } from '#lib/repo.svelte.ts';
import type { ReposEntryStatus } from '#lib/repos_status.ts';
import { basic_publishing } from './fixtures/repo_fixtures/basic_publishing.ts';
import {
	AT_REST,
	create_mock_repo_with_library,
	create_mock_repos_entry,
	create_mock_repos_report,
	create_ready_repos_ops,
	create_stream_log,
	entry_with
} from './test_helpers.ts';

const KEYS = basic_publishing.repos.map((r) => r.repo_name);
const CONFIG: GitopsConfig = { repos: KEYS };

const OFF_BRANCH = (key: string): ReposEntryStatus =>
	entry_with(key, {
		checkout: { head: { kind: 'branch', name: 'feature' } },
		at_rest: { ...AT_REST, on_branch: false }
	});

const DIRTY = (key: string): ReposEntryStatus =>
	entry_with(key, {
		checkout: { uncommitted: { staged: 0, unstaged: 2, untracked: 0, conflicted: 0 } },
		at_rest: { ...AT_REST, clean: false }
	});

const REBASING = (key: string): ReposEntryStatus =>
	entry_with(key, {
		checkout: { in_progress: 'rebase' },
		at_rest: { ...AT_REST, idle: false }
	});

/**
 * Deps recording each step in `steps`: each `repos status` run (with
 * `--fetch` or not), the token read, and the library load. Every repo dir
 * holds a `package.json` and `node_modules` unless `missing` names the path.
 */
const create_recording_deps = (
	options: {
		/** Entries the local `repos status` reports, by key; the rest are ready. */
		local?: Record<string, ReposEntryStatus>;
		/** Entries the fetched `repos status` reports, by key; defaults to `local`'s. */
		fetched?: Record<string, ReposEntryStatus>;
		token?: string;
		missing?: Array<string>;
		files?: Record<string, string>;
	} = {}
): { deps: GitopsSyncDeps; steps: Array<string> } => {
	const { local = {}, fetched = local, token = 'token', missing = [], files = {} } = options;
	const steps: Array<string> = [];
	const inner = create_ready_repos_ops(local, fetched);
	return {
		steps,
		deps: {
			repos_ops: {
				status: async (status_options) => {
					steps.push(`repos status${status_options.fetch ? ' --fetch' : ''}`);
					return inner.status(status_options);
				}
			},
			load_repos: async ({ local_repo_paths }) => {
				steps.push('load');
				return local_repo_paths.map((p) => {
					const repo = create_mock_repo_with_library({ name: p.repo_name });
					repo.entry = p.entry;
					return repo;
				});
			},
			load_token: async () => {
				steps.push('token');
				return token || undefined;
			},
			// every repo has a `package.json` and `node_modules`; other paths exist only in `files`
			exists: async (path) =>
				!missing.includes(path) &&
				(path in files || path.endsWith('/package.json') || path.endsWith('/node_modules')),
			read_file: async (path) => files[path] ?? ''
		}
	};
};

describe('prepare_gitops_sync', () => {
	test('a ready set fetches, then loads', async () => {
		const fetched = Object.fromEntries(
			KEYS.map((key) => [key, create_mock_repos_entry({ key, fetched_at: 1234 })])
		);
		const { deps, steps } = create_recording_deps({ fetched });
		const log = create_stream_log();
		const prepared = await prepare_gitops_sync({ config: CONFIG, log }, deps);
		assert.ok(prepared);
		assert.strictEqual(prepared.token, 'token');
		assert.deepEqual(
			prepared.local_repos.map((r) => r.entry.key),
			KEYS
		);
		// the loaded repos carry the fetched report's entries
		assert.ok(prepared.local_repos.every((r) => r.entry.fetched_at === 1234));
		assert.deepEqual(steps, ['repos status', 'token', 'repos status --fetch', 'load']);
		assert.deepEqual(log.stderr, []);
	});

	test('refuses a repo off its branch, dirty, or mid-operation before any network, naming each', async () => {
		const { deps, steps } = create_recording_deps({
			local: { repo_a: OFF_BRANCH('repo_a'), repo_b: DIRTY('repo_b'), repo_c: REBASING('repo_c') }
		});
		const err = await assert_rejects(() =>
			prepare_gitops_sync({ config: CONFIG, log: create_stream_log() }, deps)
		);
		assert.ok(err instanceof TaskError);
		assert.include(err.message, 'repo_a: on `feature`, not `main` — switch to `main`');
		assert.include(err.message, 'repo_b: uncommitted changes (2 unstaged)');
		assert.include(err.message, 'repo_c: a rebase is in progress — finish or abort it');
		assert.include(err.message, '`--allow_dirty`');
		assert.notInclude(err.message, 'repo_d');
		// no token read, no fetch, no load
		assert.deepEqual(steps, ['repos status']);
	});

	test('refuses what the fetched report finds not ready', async () => {
		const { deps, steps } = create_recording_deps({ fetched: { repo_d: DIRTY('repo_d') } });
		await assert_rejects(
			() => prepare_gitops_sync({ config: CONFIG, log: create_stream_log() }, deps),
			/repo_d: uncommitted changes/
		);
		assert.deepEqual(steps, ['repos status', 'token', 'repos status --fetch']);
	});

	test('--allow_dirty proceeds, warning on each', async () => {
		const local = {
			repo_a: OFF_BRANCH('repo_a'),
			repo_b: DIRTY('repo_b'),
			repo_c: REBASING('repo_c')
		};
		const { deps, steps } = create_recording_deps({ local });
		const log = create_stream_log();
		const prepared = await prepare_gitops_sync({ config: CONFIG, allow_dirty: true, log }, deps);
		assert.ok(prepared);
		assert.deepEqual(steps, ['repos status', 'token', 'repos status --fetch', 'load']);
		const warned = log.stderr.join('\n');
		assert.include(warned, 'repo_a: on `feature`, not `main`');
		assert.include(warned, 'repo_b: uncommitted changes (2 unstaged)');
		assert.include(warned, 'repo_c: a rebase is in progress');
	});

	test('behind origin warns', async () => {
		const behind = create_mock_repos_entry({
			key: 'repo_e',
			at_rest: {
				on_branch: true,
				clean: true,
				idle: true,
				followed: { kind: 'behind', commits: 3 }
			}
		});
		const { deps } = create_recording_deps({ fetched: { repo_e: behind } });
		const log = create_stream_log();
		assert.ok(await prepare_gitops_sync({ config: CONFIG, log }, deps));
		assert.include(
			log.stderr.join('\n'),
			'repo_e: `main` is 3 commits behind origin (never fetched) — `repos sync repo_e` fast-forwards it'
		);
	});

	test('a failed fetch warns', async () => {
		const failed = create_mock_repos_entry({
			key: 'repo_b',
			fetch_error: { kind: 'timed_out', after_secs: 60 }
		});
		const { deps } = create_recording_deps({ fetched: { repo_b: failed } });
		const log = create_stream_log();
		assert.ok(await prepare_gitops_sync({ config: CONFIG, log }, deps));
		assert.include(log.stderr.join('\n'), 'repo_b: fetching origin failed (timed out after 60s)');
	});

	test('a missing token fails before fetching', async () => {
		const { deps, steps } = create_recording_deps({ token: '' });
		await assert_rejects(
			() => prepare_gitops_sync({ config: CONFIG, log: create_stream_log() }, deps),
			/SECRET_GITHUB_API_TOKEN/
		);
		assert.deepEqual(steps, ['repos status', 'token']);
	});

	test('refuses each npm repo the analysis can not fully read before any network, naming each and its fix', async () => {
		const { deps, steps } = create_recording_deps({
			missing: [
				'/test/repo_a/node_modules',
				'/test/repo_b/node_modules/$app/tsconfig.json',
				'/test/repo_e/node_modules'
			],
			files: {
				'/test/repo_a/tsconfig.json': '{"extends": "$app/tsconfig"}',
				'/test/repo_b/tsconfig.json': '{"extends": "$app/tsconfig"}',
				'/test/repo_c/tsconfig.json': '{"extends": "$app/tsconfig"}',
				'/test/repo_c/node_modules/$app/tsconfig.json': '{}',
				'/test/repo_d/tsconfig.json': '{"compilerOptions": {}}'
			}
		});
		const err = await assert_rejects(() =>
			prepare_gitops_sync({ config: CONFIG, log: create_stream_log() }, deps)
		);
		assert.ok(err instanceof TaskError);
		const lines = err.message.split('\n').filter((l) => l.includes(': no '));
		assert.deepEqual(lines, [
			'  repo_a: no `node_modules` — run `npm install` then `gro sync` in /test/repo_a',
			'  repo_b: no `node_modules/$app/tsconfig.json` — run `gro sync` in /test/repo_b',
			'  repo_e: no `node_modules` — run `npm install` in /test/repo_e'
		]);
		assert.include(err.message, '`.gro/library.json`');
		assert.notInclude(err.message, '`--allow_dirty`');
		// no token read, no fetch, no load
		assert.deepEqual(steps, ['repos status']);
	});

	test('refuses an unready repo and a missing dependency in one report', async () => {
		const { deps, steps } = create_recording_deps({
			local: { repo_a: DIRTY('repo_a') },
			missing: ['/test/repo_b/node_modules']
		});
		const err = await assert_rejects(() =>
			prepare_gitops_sync({ config: CONFIG, log: create_stream_log() }, deps)
		);
		assert.ok(err instanceof TaskError);
		assert.include(err.message, 'repo_a: uncommitted changes');
		assert.include(err.message, 'repo_b: no `node_modules`');
		assert.deepEqual(steps, ['repos status']);
	});

	test('--allow_dirty still refuses a missing dependency', async () => {
		const { deps, steps } = create_recording_deps({ missing: ['/test/repo_a/node_modules'] });
		await assert_rejects(
			() =>
				prepare_gitops_sync({ config: CONFIG, allow_dirty: true, log: create_stream_log() }, deps),
			/repo_a: no `node_modules`/
		);
		assert.deepEqual(steps, ['repos status']);
	});

	test('a repo without a package.json is not refused', async () => {
		const { deps, steps } = create_recording_deps({
			missing: ['/test/repo_a/package.json', '/test/repo_a/node_modules']
		});
		const log = create_stream_log();
		assert.ok(await prepare_gitops_sync({ config: CONFIG, log }, deps));
		assert.deepEqual(steps, ['repos status', 'token', 'repos status --fetch', 'load']);
		assert.deepEqual(log.stderr, []);
	});
});

describe('prepare_gitops_sync on a repo that is not on GitHub', () => {
	const url = 'https://codeberg.org/test/repo_b';
	const local = { repo_b: create_mock_repos_entry({ key: 'repo_b', url }) };
	const refusal = `not generating the site data: these repos aren't on GitHub:\n  repo_b: ${url}`;

	test.each([false, true])(
		'refuses it before any network, naming it (check: %s)',
		async (check) => {
			const { deps, steps } = create_recording_deps({ local });
			const err = await assert_rejects(() =>
				prepare_gitops_sync({ config: CONFIG, check, log: create_stream_log() }, deps)
			);
			assert.ok(err instanceof TaskError);
			assert.strictEqual(err.message, refusal);
			assert.deepEqual(steps, ['repos status']);
		}
	);

	test('--allow_dirty still refuses it, beside a missing dependency', async () => {
		const { deps } = create_recording_deps({ local, missing: ['/test/repo_a/node_modules'] });
		const err = await assert_rejects(() =>
			prepare_gitops_sync({ config: CONFIG, allow_dirty: true, log: create_stream_log() }, deps)
		);
		assert.include(err.message, refusal);
		assert.include(err.message, 'repo_a: no `node_modules`');
	});
});

// a `cargo` repo is never analyzed, and `local_repo_load` decides which repos are
describe('prepare_gitops_sync on a repo with a Cargo.toml and no node_modules', () => {
	const prepare_with = (package_json: string, cargo_toml = true) => {
		const { deps } = create_recording_deps({
			missing: ['/test/repo_a/node_modules'],
			files: {
				'/test/repo_a/package.json': package_json,
				...(cargo_toml ? { '/test/repo_a/Cargo.toml': '[workspace]\n' } : null)
			}
		});
		return prepare_gitops_sync({ config: CONFIG, log: create_stream_log() }, deps);
	};

	test('a private package.json with no version is not refused', async () => {
		assert.ok(await prepare_with('{"name": "a", "private": true}'));
	});

	test('a package.json that loads as an npm repo is refused', async () => {
		const missing = /repo_a: no `node_modules`/;
		await assert_rejects(() => prepare_with('{"private": true, "version": "0.1.0"}'), missing);
		await assert_rejects(() => prepare_with('{"version": "0.1.0"}'), missing);
		await assert_rejects(() => prepare_with('{"private": true}', false), missing);
	});
});

describe('prepare_gitops_sync --check', () => {
	test('reports from local refs alone: no token, no fetch, no load', async () => {
		const behind = create_mock_repos_entry({
			key: 'repo_e',
			at_rest: {
				on_branch: true,
				clean: true,
				idle: true,
				followed: { kind: 'behind', commits: 1 }
			}
		});
		const { deps, steps } = create_recording_deps({ local: { repo_e: behind }, token: '' });
		const log = create_stream_log();
		const prepared = await prepare_gitops_sync({ config: CONFIG, check: true, log }, deps);
		assert.strictEqual(prepared, null);
		assert.deepEqual(steps, ['repos status']);
		assert.include(log.stderr.join('\n'), 'repo_e: `main` is 1 commit behind origin');
		assert.include(log.stdout.join('\n'), 'ready to generate');
	});

	test('fails naming what a real run would refuse', async () => {
		const { deps, steps } = create_recording_deps({
			local: { repo_a: OFF_BRANCH('repo_a'), repo_b: DIRTY('repo_b') },
			token: ''
		});
		const err = await assert_rejects(() =>
			prepare_gitops_sync({ config: CONFIG, check: true, log: create_stream_log() }, deps)
		);
		assert.ok(err instanceof TaskError);
		assert.include(err.message, 'repo_a: on `feature`');
		assert.include(err.message, 'repo_b: uncommitted changes');
		assert.deepEqual(steps, ['repos status']);
	});

	test('fails naming a repo missing its dependencies', async () => {
		const { deps, steps } = create_recording_deps({
			missing: ['/test/repo_c/node_modules/$app/tsconfig.json'],
			files: { '/test/repo_c/tsconfig.json': '{"extends": "$app/tsconfig"}' },
			token: ''
		});
		await assert_rejects(
			() => prepare_gitops_sync({ config: CONFIG, check: true, log: create_stream_log() }, deps),
			/repo_c: no `node_modules\/\$app\/tsconfig.json` — run `gro sync`/
		);
		assert.deepEqual(steps, ['repos status']);
	});

	test('with --allow_dirty passes what a real run with it would, warning', async () => {
		const { deps, steps } = create_recording_deps({
			local: { repo_a: OFF_BRANCH('repo_a') },
			token: ''
		});
		const log = create_stream_log();
		const prepared = await prepare_gitops_sync(
			{ config: CONFIG, check: true, allow_dirty: true, log },
			deps
		);
		assert.strictEqual(prepared, null);
		assert.deepEqual(steps, ['repos status']);
		assert.include(log.stderr.join('\n'), 'repo_a: on `feature`, not `main`');
	});

	test('keeps the public-host guard', async () => {
		const { deps, steps } = create_recording_deps({
			local: { repo_c: create_mock_repos_entry({ key: 'repo_c', visibility: 'private' }) }
		});
		await assert_rejects(
			() =>
				prepare_gitops_sync(
					{
						config: CONFIG,
						check: true,
						host: { name: '@test/host', private: false },
						log: create_stream_log()
					},
					deps
				),
			/`repo_c` is private, and @test\/host is a public package/
		);
		assert.deepEqual(steps, ['repos status']);
	});

	test('with --allow_dirty still fails on a missing dependency', async () => {
		const { deps, steps } = create_recording_deps({
			local: { repo_a: OFF_BRANCH('repo_a') },
			missing: ['/test/repo_b/node_modules'],
			token: ''
		});
		await assert_rejects(
			() =>
				prepare_gitops_sync(
					{ config: CONFIG, check: true, allow_dirty: true, log: create_stream_log() },
					deps
				),
			/repo_b: no `node_modules`/
		);
		assert.deepEqual(steps, ['repos status']);
	});
});

describe('serialize_repos_json', () => {
	const json_response = (body: unknown): Response =>
		new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

	/**
	 * The document written for one repo whose open pull requests are `pulls`,
	 * or whose pull request fetch fails with `null`.
	 */
	const write_and_read = async (pulls: Array<unknown> | null): Promise<Array<RepoJson>> => {
		const repo = create_mock_repo_with_library({ name: 'a' });
		repo.package_json = { ...repo.package_json, private: false, files: [] };
		const repos_json = await fetch_repo_data({
			local_repos: [repo],
			delay: 0,
			fetch: async (input) =>
				new URL(input instanceof Request ? input.url : input).pathname.endsWith('/pulls')
					? pulls
						? json_response(pulls)
						: new Response('', { status: 500 })
					: json_response({ total_count: 0, check_runs: [] })
		});
		return JSON.parse(serialize_repos_json(repos_json));
	};

	test('a non-draft pull request parses with its schema', async () => {
		const pulls = [
			{ number: 1, title: 'ready', user: { login: 'u' }, draft: false },
			{ number: 2, title: 'wip', user: { login: 'u' }, draft: true }
		];
		const [written] = await write_and_read(pulls);
		assert.deepEqual(s.parse_or_throw(GithubPullRequests, written!.pull_requests), pulls);
	});

	test('no open pull requests stays an empty array, apart from a failed fetch', async () => {
		const [written] = await write_and_read([]);
		assert.deepEqual(written!.pull_requests, []);
		const [failed] = await write_and_read(null);
		assert.strictEqual(failed!.pull_requests, null);
	});

	test('the package.json keeps its false values and empty arrays', async () => {
		const [written] = await write_and_read([]);
		assert.strictEqual(written!.package_json.private, false);
		assert.deepEqual(written!.package_json.files, []);
	});

	test('a package.json object the library data shares stays whole', () => {
		const repo = create_mock_repo_with_library({ name: 'a' });
		// `pkg_json_from_package_json` picks shallowly, so `exports` is one object in both
		// `false` and `[]` aren't export values, they're what the replacer drops
		const exports = {
			'./a.ts': { svelte: false, default: './a.js' },
			'./b.ts': []
		} as unknown as Record<string, ExportValue>;
		const package_json = { ...repo.package_json, exports };
		const library_json = {
			...repo.library_json,
			pkg_json: { ...repo.library_json.pkg_json, exports }
		};
		const [written] = JSON.parse(
			serialize_repos_json([{ library_json, package_json, check_runs: null, pull_requests: null }])
		);
		assert.deepEqual(written.package_json.exports, exports);
		assert.deepEqual(written.library_json.pkg_json.exports, { './a.ts': { default: './a.js' } });
	});

	test('the library data stays compact', () => {
		const repo = create_mock_repo_with_library({ name: 'a' });
		const library_json = {
			...repo.library_json,
			source_json: {
				...repo.library_json.source_json,
				modules: [{ path: 'a.ts', declarations: [], dependencies: [] }]
			}
		};
		const [written] = JSON.parse(
			serialize_repos_json([
				{
					library_json,
					package_json: repo.package_json,
					check_runs: null,
					pull_requests: null
				}
			])
		);
		assert.deepEqual(written.library_json.source_json.modules, [{ path: 'a.ts' }]);
	});
});

describe('create_gitops_sync_task', () => {
	/** Runs the task on a temp host project over one cargo repo, with `fetch` for the global. */
	const run_with_fetch = async (fetch: typeof globalThis.fetch) => {
		const root = mkdtempSync(join(tmpdir(), 'gitops-sync-'));
		vi.stubGlobal('fetch', fetch);
		try {
			writeFileSync(join(root, 'package.json'), '{"name": "host", "version": "0.0.1"}');
			writeFileSync(join(root, 'repos.json'), 'before');
			mkdirSync(join(root, 'a'));
			writeFileSync(join(root, 'a/Cargo.toml'), '[package]\nname = "a"\n');

			const base = create_fs_paths(fs);
			const project = (await base.open_dir_path(root))!;
			const open_path: FsPaths['open_path'] = (path) => base.open_path(resolve(root, path));
			const report = create_mock_repos_report([create_mock_repos_entry({ key: 'a' })], {
				workspace: root
			});
			const invoked: Array<string> = [];
			const task = create_gitops_sync_task(
				() =>
					({
						config: { repos: ['a'] },
						fs_paths: { ...base, project, open_path },
						repos: {
							out: async () => ({
								kind: 'exited',
								code: 0,
								stdout: JSON.stringify(report),
								stderr: ''
							})
						},
						env: { get: () => 'token' }
					}) as unknown as GitopsSyncTaskDeps
			);
			const log = create_stream_log();
			let error: unknown;
			try {
				await task.run({
					task_args: { outdir: root, check: false, allow_dirty: false },
					log,
					invoke_task: async (name: string) => {
						invoked.push(name);
					}
				} as unknown as Parameters<typeof task.run>[0]);
			} catch (err) {
				error = err;
			}
			return { error, invoked, log, repos_json: readFileSync(join(root, 'repos.json'), 'utf8') };
		} finally {
			vi.unstubAllGlobals();
			rmSync(root, { recursive: true, force: true });
		}
	};

	test('writes repos.json and runs gen', async () => {
		const { error, invoked, repos_json } = await run_with_fetch(async (input) =>
			(input as Request).url.includes('/pulls')
				? Response.json([])
				: Response.json({ total_count: 0, check_runs: [] })
		);
		assert.isUndefined(error);
		assert.deepEqual(JSON.parse(repos_json)[0].pull_requests, []);
		assert.deepEqual(invoked, ['gen']);
	});

	test('fails and leaves repos.json alone when every GitHub request failed', async () => {
		const { error, invoked, log, repos_json } = await run_with_fetch(async () => {
			throw new TypeError('fetch failed');
		});
		assert.strictEqual(repos_json, 'before');
		assert.deepEqual(invoked, []);
		assert.ok(error instanceof TaskError);
		assert.strictEqual(error.message, 'not generating the site data: every GitHub request failed');
		assert.include(log.stderr.join('\n'), 'failed to fetch pull requests (fetch failed)');
	});
});
