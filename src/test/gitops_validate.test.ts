import { assert, describe, test } from 'vitest';
import * as s from '@fuzdev/fuz_schema/schema.ts';
import { assert_rejects } from '@fuzdev/fuz_util/testing.ts';

import {
	GitopsValidateTaskArgs,
	run_gitops_validate,
	type GitopsValidateDeps
} from '#lib/gitops_validate_task.ts';
import type { LocalRepo } from '#lib/local_repo.ts';
import { create_mock_gitops_ops, create_mock_repo, create_stream_log } from './test_helpers.ts';

const create_deps = (local_repos: Array<LocalRepo>): GitopsValidateDeps => ({
	load_repos: async () => ({ local_repos }),
	changeset_ops: create_mock_gitops_ops().changeset,
	// no repo has a `.github/workflows`
	fs_paths: { open_dir_path: async () => null }
});

const without_ci = (repo: LocalRepo): LocalRepo => ({
	...repo,
	entry: { ...repo.entry, ci: false }
});

const args = s.parse_or_throw(GitopsValidateTaskArgs, {});

describe('run_gitops_validate', () => {
	test('passes when no check finds an error', async () => {
		const log = create_stream_log();
		const repos = [
			create_mock_repo({ name: 'a' }),
			create_mock_repo({ name: 'b', deps: { a: '^1.0.0' } })
		].map(without_ci);
		await run_gitops_validate(args, log, create_deps(repos));
		assert.ok(log.lines.some((l) => l.includes('All validation checks passed')));
	});

	test('a warning passes', async () => {
		const log = create_stream_log();
		const repos = [
			create_mock_repo({ name: 'a' }),
			create_mock_repo({ name: 'b', deps: { a: '*' } })
		].map(without_ci);
		await run_gitops_validate(args, log, create_deps(repos));
		assert.ok(log.lines.some((l) => l.includes('wildcard dependencies')));
	});

	test('fails on a production cycle, after running every check', async () => {
		const log = create_stream_log();
		const repos = [
			create_mock_repo({ name: 'a', deps: { b: '^1.0.0' } }),
			create_mock_repo({ name: 'b', deps: { a: '^1.0.0' } })
		].map(without_ci);
		const error = await assert_rejects(() => run_gitops_validate(args, log, create_deps(repos)));
		assert.strictEqual(error.message, 'Validation failed');
		assert.ok(log.lines.some((l) => l.includes('✗ gitops_analyze')));
		assert.ok(log.lines.some((l) => l.includes('✓ ci_reconcile')));
	});

	test('fails when a repo declares CI and has no workflow', async () => {
		const log = create_stream_log();
		const repo = without_ci(create_mock_repo({ name: 'a' }));
		const repos = [{ ...repo, entry: { ...repo.entry, ci: true } }];
		await assert_rejects(() => run_gitops_validate(args, log, create_deps(repos)));
		assert.ok(log.lines.some((l) => l.includes('ci=true but no workflow files')));
	});
});
