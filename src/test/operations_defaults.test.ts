import { assert, describe, test } from 'vitest';
import { fs } from '@fuzdev/gro/fs.ts';
import { create_fs_paths } from '@fuzdev/gro/fs_paths.ts';
import { RecordingLogger } from '@fuzdev/fuz_util/recording_logger.ts';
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

interface FakeOutput {
	code: number;
	stdout?: string;
	stderr?: string;
}

/**
 * A program that answers every `out` with `output`, or with what it returns for the args, and
 * records its args.
 */
const create_fake_program = (
	output: FakeOutput | ((args: ReadonlyArray<string>) => FakeOutput)
): { program: SpawnProgram; calls: Array<ReadonlyArray<string>> } => {
	const calls: Array<ReadonlyArray<string>> = [];
	const program: SpawnProgram = {
		name: 'fake',
		path: '/fake/program',
		run: fail_on_call,
		start: fail_on_call,
		out_bytes: fail_on_call,
		out: async (args): Promise<SpawnOutput> => {
			calls.push(args);
			return {
				kind: 'exited',
				stdout: '',
				stderr: '',
				truncated: false,
				...(typeof output === 'function' ? output(args) : output)
			};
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
		assert.deepEqual(calls, [['view', '@fuzdev/fuz_code@0.55.0', 'version', '--no-json']]);
	});

	test('reads a listed version when npm is configured with `json=true`', async () => {
		// npm 12.2 then prints an array, unless a flag overrides the config
		const { program: npm } = create_fake_program((args) => ({
			code: 0,
			stdout: args.includes('--no-json') ? '1.0.0\n' : '[\n  "1.0.0"\n]\n'
		}));
		const npm_ops = create_npm_operations({ npm, fs_paths });
		assert.deepEqual(await npm_ops.view_version({ pkg: 'a', version: '1.0.0' }), {
			ok: true,
			value: 'listed'
		});
		assert.deepEqual(
			await npm_ops.wait_for_package({
				pkg: 'a',
				version: '1.0.0',
				wait_options: { max_attempts: 1, initial_delay: 0 }
			}),
			{ ok: true }
		);
	});

	test('is unlisted when npm exits 0 without printing the version', async () => {
		const { program: npm } = create_fake_program({ code: 0 });
		const result = await create_npm_operations({ npm, fs_paths }).view_version({
			pkg: 'a',
			version: '9.9.9'
		});
		assert.deepEqual(result, { ok: true, value: 'unlisted' });
	});

	test('is unlisted when npm says the package lacks the version, whatever its tags say', async () => {
		// what npm 11.18 and 12.2 print, here for a `latest` tag on a missing version too
		const { program: npm } = create_fake_program({
			code: 1,
			stderr: 'npm error code E404\nnpm error 404 No match found for version 9.9.9'
		});
		const result = await create_npm_operations({ npm, fs_paths }).view_version({
			pkg: 'a',
			version: '9.9.9'
		});
		assert.deepEqual(result, { ok: true, value: 'unlisted' });
	});

	// an E404 whose message doesn't say whether the version or the package is missing
	const version_e404: FakeOutput = { code: 1, stderr: 'npm error code E404' };

	test('is unlisted when npm answers E404 for the version alone', async () => {
		const { program: npm, calls } = create_fake_program(([, spec]) =>
			spec === 'a@9.9.9' ? version_e404 : { code: 0, stdout: 'a\n' }
		);
		const result = await create_npm_operations({ npm, fs_paths }).view_version({
			pkg: 'a',
			version: '9.9.9'
		});
		assert.deepEqual(result, { ok: true, value: 'unlisted' });
		// not the bare name, since npm's config can name another default tag
		assert.strictEqual(calls[1]?.[1], 'a@latest');
	});

	test('fails when npm can not answer for the package after an E404 for the version', async () => {
		const { program: npm } = create_fake_program(([, spec]) =>
			spec === 'a@9.9.9' ? version_e404 : { code: 1, stderr: 'npm error code E500' }
		);
		const result = await create_npm_operations({ npm, fs_paths }).view_version({
			pkg: 'a',
			version: '9.9.9'
		});
		assert.ok(!result.ok);
		assert.include(result.message, 'E500');
	});

	test('is unknown for a package the registry does not show (E404)', async () => {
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

describe('create_npm_operations wait_for_package', () => {
	test('logs to `wait_options.log` unless `log` is given', async () => {
		const { program: npm } = create_fake_program({ code: 0, stdout: '1.0.0\n' });
		const npm_ops = create_npm_operations({ npm, fs_paths });
		const inner = new RecordingLogger();
		const outer = new RecordingLogger();
		const options = { pkg: 'a', version: '1.0.0', wait_options: { log: inner } };

		await npm_ops.wait_for_package(options);
		assert.strictEqual(inner.texts('info').length, 1);

		await npm_ops.wait_for_package({ ...options, log: outer });
		assert.strictEqual(inner.texts('info').length, 1);
		assert.strictEqual(outer.texts('info').length, 1);
	});
});

describe('create_npm_operations update_lockfile', () => {
	test('runs `npm install --package-lock-only` with no scripts, audit, or fund noise', async () => {
		const { program: npm, calls } = create_fake_program({ code: 0 });
		const result = await create_npm_operations({ npm, fs_paths }).update_lockfile({ cwd: '.' });
		assert.deepEqual(result, { ok: true });
		assert.deepEqual(calls, [
			['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund']
		]);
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
