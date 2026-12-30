import { assert, describe, test } from 'vitest';
import { assert_rejects } from '@fuzdev/fuz_util/testing.ts';
import { TaskError, type Task } from '@fuzdev/gro';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fs } from '@fuzdev/gro/fs.ts';
import { create_fs_paths } from '@fuzdev/gro/fs_paths.ts';

import { create_gitops_analyze_task } from '#lib/gitops_analyze_task.ts';
import { create_gitops_plan_task } from '#lib/gitops_plan_task.ts';
import { create_gitops_release_task } from '#lib/gitops_release_task.ts';
import { create_gitops_run_task } from '#lib/gitops_run_task.ts';
import { create_gitops_validate_task } from '#lib/gitops_validate_task.ts';
import {
	create_mock_repos_entry,
	create_mock_repos_report,
	create_stream_log
} from './test_helpers.ts';

// the five tasks that work over the whole registry, each made as a project's task file makes it
const FACTORIES: Array<[name: string, create: (get_deps: () => any) => Task<any>]> = [
	['gitops_plan', create_gitops_plan_task],
	['gitops_analyze', create_gitops_analyze_task],
	['gitops_validate', create_gitops_validate_task],
	['gitops_release', create_gitops_release_task],
	['gitops_run', create_gitops_run_task]
];

const run_task = (task: Task<any>, task_args: object, log = create_stream_log()): Promise<void> =>
	task.run({ task_args, log } as unknown as Parameters<typeof task.run>[0]) as Promise<void>;

describe('the tasks over the whole registry', () => {
	test.each(FACTORIES)(
		'%s refuses a task file that still passes a config',
		async (name, create) => {
			const task = create(() => ({
				config: { repos: ['a'] },
				fs_paths: create_fs_paths(fs),
				repos: null
			}));
			const err = await assert_rejects(
				() => run_task(task, { _: ['true'], format: 'stdout' }),
				new RegExp(`${name} takes no \`config\``)
			);
			assert.ok(err instanceof TaskError);
		}
	);

	test('gitops_plan asks `repos status` for every entry, with no targets', async () => {
		const workspace = mkdtempSync(join(tmpdir(), 'gitops-factory-'));
		try {
			mkdirSync(join(workspace, 'a'));
			writeFileSync(
				join(workspace, 'a/package.json'),
				JSON.stringify({ name: '@test/a', version: '1.0.0' })
			);
			const report = create_mock_repos_report([create_mock_repos_entry({ key: 'a' })], {
				workspace
			});
			const calls: Array<Array<string>> = [];
			const task = create_gitops_plan_task(() => ({
				fs_paths: create_fs_paths(fs),
				repos: {
					out: async (args: Array<string>) => {
						calls.push(args);
						return { kind: 'exited', code: 0, stdout: JSON.stringify(report), stderr: '' };
					}
				} as any
			}));
			await run_task(task, { format: 'stdout', verbose: false });
			// nothing follows the `--`, which is how `repos` is asked for the whole registry
			assert.deepEqual(calls, [['status', '--json', '--']]);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});
});
