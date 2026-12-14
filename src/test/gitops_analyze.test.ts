import { assert, describe, test } from 'vitest';
import * as s from '@fuzdev/fuz_schema/schema.ts';
import { fs } from '@fuzdev/gro/fs.ts';
import { create_fs_paths } from '@fuzdev/gro/fs_paths.ts';

import {
	GitopsAnalyzeTaskArgs,
	run_gitops_analyze,
	type GitopsAnalyzeDeps
} from '#lib/gitops_analyze_task.ts';
import { create_mock_repo, create_stream_log } from './test_helpers.ts';

const create_deps = (): GitopsAnalyzeDeps => ({
	load_repos: async () => ({
		local_repos: [
			create_mock_repo({ name: 'a' }),
			create_mock_repo({ name: 'b', deps: { a: '^1.0.0' } }),
			create_mock_repo({ name: 'c', kind: 'cargo' })
		]
	}),
	fs_paths: create_fs_paths(fs)
});

describe('run_gitops_analyze machine output', () => {
	test('--format json: stdout carries the analysis document alone', async () => {
		const log = create_stream_log();
		await run_gitops_analyze(
			s.parse_or_throw(GitopsAnalyzeTaskArgs, { format: 'json' }),
			log,
			create_deps()
		);
		assert.strictEqual(log.stdout.length, 1);
		assert.deepEqual(JSON.parse(log.stdout[0]!).levels, [['a'], ['b']]);
		// the non-npm exclusion note went to stderr
		assert.ok(log.stderr.some((l) => l.includes('excluding 1 non-npm repo(s)')));
	});

	test('--format markdown: stdout carries the markdown alone', async () => {
		const log = create_stream_log();
		await run_gitops_analyze(
			s.parse_or_throw(GitopsAnalyzeTaskArgs, { format: 'markdown' }),
			log,
			create_deps()
		);
		assert.strictEqual(log.stdout.length, 1);
		assert.ok(log.stdout[0]!.startsWith('# Dependency Analysis'));
	});

	test('the human format logs on stdout', async () => {
		const log = create_stream_log();
		await run_gitops_analyze(s.parse_or_throw(GitopsAnalyzeTaskArgs, {}), log, create_deps());
		assert.ok(log.stdout.some((l) => l.includes('excluding 1 non-npm repo(s)')));
		assert.ok(log.stdout.some((l) => l.includes('Dependency levels')));
	});
});
