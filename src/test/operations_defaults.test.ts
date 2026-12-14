import { assert, describe, test } from 'vitest';
import { fs } from '@fuzdev/gro/fs.ts';
import { create_fs_paths } from '@fuzdev/gro/fs_paths.ts';
import type { SpawnOutput, SpawnProgram } from '@fuzdev/gro/spawn.ts';

import {
	create_git_operations,
	create_npm_operations,
	create_repos_operations
} from '#lib/operations_defaults.ts';

// the directory each call runs in is the fs module's own handle on it
const fs_paths = create_fs_paths(fs);

const fail_on_call = (): never => {
	throw Error('unexpected spawn');
};

/**
 * A program that answers every `out` with `output` and records its args.
 */
const create_fake_program = (output: {
	code: number;
	stdout?: string;
	stderr?: string;
}): { program: SpawnProgram; calls: Array<ReadonlyArray<string>> } => {
	const calls: Array<ReadonlyArray<string>> = [];
	const program: SpawnProgram = {
		name: 'fake',
		path: '/fake/program',
		run: fail_on_call,
		start: fail_on_call,
		out_bytes: fail_on_call,
		out: async (args): Promise<SpawnOutput> => {
			calls.push(args);
			return { kind: 'exited', stdout: '', stderr: '', truncated: false, ...output };
		}
	};
	return { program, calls };
};

describe('create_npm_operations view_version', () => {
	test('is true when `npm view` prints the version', async () => {
		const { program: npm, calls } = create_fake_program({ code: 0, stdout: '0.55.0\n' });
		const result = await create_npm_operations({ npm, fs_paths }).view_version({
			pkg: '@fuzdev/fuz_code',
			version: '0.55.0'
		});
		assert.deepEqual(result, { ok: true, value: 'listed' });
		assert.deepEqual(calls, [['view', '@fuzdev/fuz_code@0.55.0', 'version']]);
	});

	test('is false when the package exists without the version, which prints nothing', async () => {
		const { program: npm } = create_fake_program({ code: 0 });
		const result = await create_npm_operations({ npm, fs_paths }).view_version({
			pkg: 'a',
			version: '9.9.9'
		});
		assert.deepEqual(result, { ok: true, value: 'unlisted' });
	});

	test('is false for a package the registry has never seen (E404)', async () => {
		const { program: npm } = create_fake_program({
			code: 1,
			stderr: 'npm error code E404\nnpm error 404 Not Found'
		});
		const result = await create_npm_operations({ npm, fs_paths }).view_version({
			pkg: 'a',
			version: '0.1.0'
		});
		assert.deepEqual(result, { ok: true, value: 'unknown' });
	});

	test('fails when npm can not answer, so an outage never reads as unpublished', async () => {
		const { program: npm } = create_fake_program({
			code: 1,
			stderr: 'npm error code ENOTFOUND\nnpm error network request failed'
		});
		const result = await create_npm_operations({ npm, fs_paths }).view_version({
			pkg: 'a',
			version: '0.1.0'
		});
		assert.ok(!result.ok);
		assert.include(result.message, 'code 1');
		assert.include(result.message, 'ENOTFOUND');
	});
});

describe('create_npm_operations update_lockfile', () => {
	test('runs `npm install --package-lock-only` without the audit and fund noise', async () => {
		const { program: npm, calls } = create_fake_program({ code: 0 });
		const result = await create_npm_operations({ npm, fs_paths }).update_lockfile({ cwd: '.' });
		assert.deepEqual(result, { ok: true });
		assert.deepEqual(calls, [['install', '--package-lock-only', '--no-audit', '--no-fund']]);
	});

	test('fails naming the exit and the first error line, past the warnings', async () => {
		const { program: npm } = create_fake_program({
			code: 1,
			stderr: 'npm warn config something\nnpm error code ETARGET\nnpm error more\n'
		});
		const result = await create_npm_operations({ npm, fs_paths }).update_lockfile({ cwd: '.' });
		assert.ok(!result.ok);
		assert.match(result.message, /failed .*: npm error code ETARGET$/);
	});
});

describe('create_git_operations', () => {
	test('commits the files alone, in the repo', async () => {
		const { program: git, calls } = create_fake_program({ code: 0 });
		const git_ops = create_git_operations({ git, fs_paths });
		assert.deepEqual(await git_ops.commit({ message: 'm', files: ['a', 'b'], cwd: '.' }), {
			ok: true
		});
		assert.deepEqual(calls, [['commit', '-m', 'm', '--', 'a', 'b']]);
	});

	test('a missing repo fails without running git', async () => {
		const { program: git, calls } = create_fake_program({ code: 0 });
		const git_ops = create_git_operations({ git, fs_paths });
		const result = await git_ops.add({ files: 'a', cwd: '/nonexistent/repo' });
		assert.ok(!result.ok);
		assert.include(result.message, 'no directory at /nonexistent/repo');
		assert.deepEqual(calls, []);
	});
});

describe('create_repos_operations', () => {
	test('a missing `repos` is not_found', async () => {
		const result = await create_repos_operations(null).status({ keys: ['a'] });
		assert.ok(!result.ok);
		assert.strictEqual(result.kind, 'not_found');
	});

	test('returns what it printed whatever its exit code, the keys after `--`', async () => {
		const { program: repos, calls } = create_fake_program({ code: 2, stdout: '{}' });
		const result = await create_repos_operations(repos).status({
			keys: ['a'],
			registry: 'r.toml',
			fetch: true
		});
		assert.deepEqual(result, { ok: true, output: { stdout: '{}', stderr: '', exit_code: 2 } });
		assert.deepEqual(calls, [['--registry', 'r.toml', 'status', '--fetch', '--json', '--', 'a']]);
	});
});
