import { assert, describe, test } from 'vitest';
import { assert_rejects } from '@fuzdev/fuz_util/testing.ts';
import { TaskError } from '@fuzdev/gro';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fs } from '@fuzdev/gro/fs.ts';
import { create_fs_paths } from '@fuzdev/gro/fs_paths.ts';

import type { GitopsConfig } from '#lib/gitops_config.ts';
import {
	get_registry_ready,
	refuse_gitops_config,
	resolve_gitops_repos,
	resolve_registry_repos
} from '#lib/gitops_task_helpers.ts';
import { basic_publishing } from './fixtures/repo_fixtures/basic_publishing.ts';
import {
	create_mock_repos_entry,
	create_mock_repos_ops,
	create_mock_repos_report,
	create_stream_log,
	read_golden
} from './test_helpers.ts';

const KEYS = basic_publishing.repos.map((r) => r.repo_name);
const CONFIG: GitopsConfig = { repos: KEYS };

/** A report on `KEYS`, in reverse, as `repos` needn't keep config order. */
const create_report = (
	overrides: Record<string, Parameters<typeof create_mock_repos_entry>[0]> = {}
) =>
	create_mock_repos_report(
		[...KEYS].reverse().map((key) => create_mock_repos_entry(overrides[key] ?? { key }))
	);

describe('resolve_gitops_repos', () => {
	test('runs `repos status` on the config keys and resolves them in config order', async () => {
		const repos_ops = create_mock_repos_ops(create_report());
		const { keys, local_repo_paths } = await resolve_gitops_repos(repos_ops, {
			config: CONFIG,
			registry: '/elsewhere/repos.toml'
		});
		assert.deepEqual(keys, KEYS);
		assert.deepEqual(repos_ops.calls, [{ keys: KEYS, registry: '/elsewhere/repos.toml' }]);
		assert.deepEqual(
			local_repo_paths.map((p) => p.repo_name),
			KEYS
		);
		assert.deepEqual(
			local_repo_paths.map((p) => p.repo_dir),
			KEYS.map((k) => `/test/${k}`)
		);
	});

	test('an error document fails with its message', async () => {
		const error_doc = JSON.parse(read_golden('error_report_unknown_entry.json'));
		await assert_rejects(
			() => resolve_gitops_repos(create_mock_repos_ops(error_doc), { config: CONFIG }),
			/the gitops config lists `mta`, which the registry \(repos\.toml\) doesn't name — did you mean `meta`\?/
		);
	});

	test('a missing repo fails the load, naming it', async () => {
		const repos_ops = create_mock_repos_ops(
			create_report({
				repo_c: {
					key: 'repo_c',
					presence: { kind: 'missing' },
					checkouts: [],
					at_rest: null,
					layout: null
				}
			})
		);
		await assert_rejects(
			() => resolve_gitops_repos(repos_ops, { config: CONFIG }),
			/`repo_c` is missing at \/test\/repo_c — `repos sync repo_c` clones it/
		);
	});

	test('the missing-repo hint repeats `--registry`', async () => {
		const repos_ops = create_mock_repos_ops(
			create_report({
				repo_c: {
					key: 'repo_c',
					presence: { kind: 'missing' },
					checkouts: [],
					at_rest: null,
					layout: null
				}
			})
		);
		await assert_rejects(
			() => resolve_gitops_repos(repos_ops, { config: CONFIG, registry: '../repos.toml' }),
			/`repos --registry \.\.\/repos\.toml sync repo_c` clones it/
		);
	});

	test('an old URL config fails as a TaskError with the migration message', async () => {
		const config = {
			repos: [
				'https://github.com/fuzdev/gro',
				{ repo_url: 'https://github.com/fuzdev/fuz_repos', repo_dir: '../fuz_repos' }
			]
		} as unknown as GitopsConfig;
		const repos_ops = create_mock_repos_ops(create_report());
		const err = await assert_rejects(() => resolve_gitops_repos(repos_ops, { config }));
		assert.ok(
			err instanceof TaskError,
			'an invalid config is a TaskError, not an unexpected error'
		);
		assert.include(err.message, 'Invalid gitops config');
		assert.include(err.message, 'come from the registry');
		assert.deepEqual(repos_ops.calls, []);
	});

	test('a public host refuses a private repo', async () => {
		const repos_ops = create_mock_repos_ops(
			create_report({ repo_b: { key: 'repo_b', visibility: 'private', ci: false } })
		);
		await assert_rejects(
			() =>
				resolve_gitops_repos(repos_ops, {
					config: CONFIG,
					host: { name: '@test/site', private: false }
				}),
			/`repo_b` is private, and @test\/site is a public package/
		);
	});

	test('a config listing no repos fails before running `repos`', async () => {
		const repos_ops = create_mock_repos_ops(create_report());
		await assert_rejects(
			() => resolve_gitops_repos(repos_ops, { config: { repos: [] } }),
			/No repos are configured/
		);
		assert.deepEqual(repos_ops.calls, []);
	});
});

const missing_entry = (key: string) =>
	create_mock_repos_entry({
		key,
		presence: { kind: 'missing' },
		checkouts: [],
		at_rest: null,
		layout: null
	});

describe('resolve_registry_repos', () => {
	test('runs `repos status` with no targets and resolves every owned repo in its order', async () => {
		const repos_ops = create_mock_repos_ops(
			create_mock_repos_report([
				create_mock_repos_entry({ key: 'b' }),
				create_mock_repos_entry({ key: 'ref', kind: 'reference' }),
				create_mock_repos_entry({ key: 'old', archived: true }),
				create_mock_repos_entry({ key: 'a' })
			])
		);
		const { local_repo_paths } = await resolve_registry_repos(repos_ops, {
			registry: '/elsewhere/repos.toml'
		});
		assert.deepEqual(repos_ops.calls, [{ keys: [], registry: '/elsewhere/repos.toml' }]);
		assert.deepEqual(
			local_repo_paths.map((p) => p.repo_name),
			['b', 'a']
		);
	});

	test('fetches when asked', async () => {
		const repos_ops = create_mock_repos_ops(
			create_mock_repos_report([create_mock_repos_entry({ key: 'a' })])
		);
		await resolve_registry_repos(repos_ops, { fetch: true });
		assert.deepEqual(repos_ops.calls, [{ keys: [], registry: undefined, fetch: true }]);
	});

	test('an owned repo that is not cloned fails, naming it', async () => {
		const repos_ops = create_mock_repos_ops(
			create_mock_repos_report([create_mock_repos_entry({ key: 'a' }), missing_entry('b')])
		);
		const err = await assert_rejects(
			() => resolve_registry_repos(repos_ops),
			/`b` is missing at \/test\/b — `repos sync b` clones it/
		);
		assert.ok(err instanceof TaskError);
	});

	test('a registry whose owned repos are all archived fails', async () => {
		const repos_ops = create_mock_repos_ops(
			create_mock_repos_report([create_mock_repos_entry({ key: 'old', archived: true })])
		);
		await assert_rejects(() => resolve_registry_repos(repos_ops), /no owned repo/);
	});

	test('a registry with no owned repo fails', async () => {
		const repos_ops = create_mock_repos_ops(
			create_mock_repos_report([create_mock_repos_entry({ key: 'ref', kind: 'reference' })])
		);
		await assert_rejects(() => resolve_registry_repos(repos_ops), /no owned repo/);
	});
});

describe('get_registry_ready', () => {
	const write_workspace = (): string => {
		const workspace = mkdtempSync(join(tmpdir(), 'registry-ready-'));
		for (const key of ['npm_repo', 'cargo_repo', 'bare_repo']) {
			mkdirSync(join(workspace, key), { recursive: true });
		}
		writeFileSync(
			join(workspace, 'npm_repo/package.json'),
			JSON.stringify({ name: '@test/npm_repo', version: '1.0.0' })
		);
		writeFileSync(
			join(workspace, 'cargo_repo/Cargo.toml'),
			'[package]\nname = "cargo_repo"\nversion = "0.1.0"\n'
		);
		writeFileSync(join(workspace, 'bare_repo/README.md'), '# bare\n');
		return workspace;
	};

	test('loads the repos that have a manifest, and names the ones it leaves out', async () => {
		const workspace = write_workspace();
		try {
			const log = create_stream_log();
			const { local_repos } = await get_registry_ready(
				{
					repos_ops: create_mock_repos_ops(
						create_mock_repos_report(
							['npm_repo', 'bare_repo', 'cargo_repo'].map((key) =>
								create_mock_repos_entry({ key })
							),
							{ workspace }
						)
					),
					fs_paths: create_fs_paths(fs)
				},
				{ log }
			);
			assert.deepEqual(
				local_repos.map((r) => [r.entry.key, r.kind]),
				[
					['npm_repo', 'npm'],
					['cargo_repo', 'cargo']
				]
			);
			assert.ok(
				log.lines.some((line) =>
					line.includes('leaving out a repo with no package.json or Cargo.toml: bare_repo')
				),
				log.lines.join('\n')
			);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});

	test('says nothing of leaving any out when every repo has a manifest', async () => {
		const workspace = write_workspace();
		try {
			const log = create_stream_log();
			await get_registry_ready(
				{
					repos_ops: create_mock_repos_ops(
						create_mock_repos_report([create_mock_repos_entry({ key: 'npm_repo' })], { workspace })
					),
					fs_paths: create_fs_paths(fs)
				},
				{ log }
			);
			assert.notOk(log.lines.some((line) => line.includes('leaving out')));
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});

	test('two repos with one package name fail, naming both', async () => {
		const workspace = write_workspace();
		try {
			mkdirSync(join(workspace, 'copy_repo'));
			writeFileSync(
				join(workspace, 'copy_repo/package.json'),
				JSON.stringify({ name: '@test/npm_repo', version: '0.0.1', private: true })
			);
			await assert_rejects(
				() =>
					get_registry_ready({
						repos_ops: create_mock_repos_ops(
							create_mock_repos_report(
								['npm_repo', 'cargo_repo', 'copy_repo'].map((key) =>
									create_mock_repos_entry({ key })
								),
								{ workspace }
							)
						),
						fs_paths: create_fs_paths(fs)
					}),
				/a package name is shared by more than one repo[^]*`@test\/npm_repo`: npm_repo, copy_repo/
			);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});

	test('an owned repo that is not cloned fails before anything is loaded', async () => {
		const workspace = write_workspace();
		try {
			await assert_rejects(
				() =>
					get_registry_ready({
						repos_ops: create_mock_repos_ops(
							create_mock_repos_report(
								[create_mock_repos_entry({ key: 'npm_repo' }), missing_entry('gone')],
								{ workspace }
							)
						),
						fs_paths: create_fs_paths(fs)
					}),
				/`gone` is missing/
			);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});
});

describe('refuse_gitops_config', () => {
	test('lets through deps with no config', () => {
		refuse_gitops_config({ fs_paths: {}, repos: null }, 'gitops_plan');
	});

	test('refuses deps that still carry one, naming the task and the fix', () => {
		assert.throws(
			() => refuse_gitops_config({ config: { repos: ['a'] }, repos: null }, 'gitops_release'),
			/gitops_release takes no `config`.*every owned repo in the registry.*Drop `config` from the task file/
		);
	});
});
