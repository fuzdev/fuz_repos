import { assert, describe, test } from 'vitest';
import { assert_rejects } from '@fuzdev/fuz_util/testing.ts';
import { TaskError } from '@fuzdev/gro';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fs } from '@fuzdev/gro/fs.ts';
import { create_fs_paths } from '@fuzdev/gro/fs_paths.ts';

import type { GitopsConfig } from '#lib/gitops_config.ts';
import { get_gitops_ready, resolve_gitops_repos } from '#lib/gitops_task_helpers.ts';
import { basic_publishing } from './fixtures/repo_fixtures/basic_publishing.ts';
import {
	create_mock_repos_entry,
	create_mock_repos_ops,
	create_mock_repos_report,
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

describe('get_gitops_ready', () => {
	test('loads each npm repo without the module analysis', async () => {
		const workspace = mkdtempSync(join(tmpdir(), 'gitops-ready-'));
		try {
			// each repo has a module, a tsconfig extending `$app/tsconfig`, and no `node_modules`
			for (const key of KEYS) {
				const dir = join(workspace, key);
				mkdirSync(join(dir, 'src/lib'), { recursive: true });
				writeFileSync(
					join(dir, 'package.json'),
					JSON.stringify({
						name: `@test/${key}`,
						version: '1.0.0',
						repository: `https://github.com/test/${key}`
					})
				);
				writeFileSync(join(dir, 'tsconfig.json'), '{"extends": "$app/tsconfig"}');
				writeFileSync(join(dir, 'src/lib/a.ts'), 'export const a = 1;\n');
			}
			const { local_repos } = await get_gitops_ready(
				{
					repos_ops: create_mock_repos_ops(
						create_mock_repos_report(
							KEYS.map((key) => create_mock_repos_entry({ key })),
							{ workspace }
						)
					),
					fs_paths: create_fs_paths(fs)
				},
				{
					config: CONFIG
				}
			);
			assert.deepEqual(
				local_repos.map((r) => r.package_json.name),
				KEYS.map((key) => `@test/${key}`)
			);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});
});
