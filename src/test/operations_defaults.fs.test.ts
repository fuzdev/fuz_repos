import { afterEach, assert, beforeEach, describe, test } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fs } from '@fuzdev/gro/fs.ts';
import { FsError } from '@fuzdev/gro/fs_error.ts';
import { create_fs_paths } from '@fuzdev/gro/fs_paths.ts';

import { create_changeset_operations, create_fs_operations } from '#lib/operations_defaults.ts';
import { create_mock_repo, create_stream_log } from './test_helpers.ts';

const fs_paths = create_fs_paths(fs);

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'gitops-ops-'));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

/** An `open_path` that fails with `error`. */
const failing = (error: unknown): Parameters<typeof create_fs_operations>[0] => ({
	open_path: async () => {
		throw error;
	}
});

describe('create_fs_operations', () => {
	const fs_ops = create_fs_operations(fs_paths);

	test('writes, reads back, and finds a file outside the project', async () => {
		const path = join(dir, '.changeset/a.md');
		assert.isFalse(await fs_ops.exists({ path }));
		assert.deepEqual(await fs_ops.mkdir({ path: join(dir, '.changeset'), recursive: true }), {
			ok: true
		});
		assert.deepEqual(await fs_ops.writeFile({ path, content: 'hi' }), { ok: true });
		assert.deepEqual(await fs_ops.readFile({ path }), { ok: true, value: 'hi' });
		assert.isTrue(await fs_ops.exists({ path }));
	});

	test('a file that is a symlink out of its directory is written through', async () => {
		mkdirSync(join(dir, 'repo'));
		writeFileSync(join(dir, 'shared.json'), 'old');
		symlinkSync('../shared.json', join(dir, 'repo/package.json'));
		const path = join(dir, 'repo/package.json');
		assert.deepEqual(await fs_ops.writeFile({ path, content: 'new' }), { ok: true });
		assert.strictEqual(readFileSync(join(dir, 'shared.json'), 'utf8'), 'new');
	});

	test('a missing file is not_found, and a directory read as a file is io_error', async () => {
		const missing = await fs_ops.readFile({ path: join(dir, 'missing') });
		assert.strictEqual(!missing.ok && missing.kind, 'not_found');
		mkdirSync(join(dir, 'sub'));
		const directory = await fs_ops.readFile({ path: join(dir, 'sub') });
		assert.strictEqual(!directory.ok && directory.kind, 'io_error');
	});

	test.each([
		['not_found', 'not_found'],
		['already_exists', 'already_exists'],
		['permission_denied', 'permission_denied'],
		['not_granted', 'permission_denied'],
		['not_a_directory', 'io_error']
	] as const)('a thrown %s is %s', async (thrown, kind) => {
		const failing_ops = create_fs_operations(failing(new FsError(thrown, '/a')));
		const read = await failing_ops.readFile({ path: '/a' });
		const written = await failing_ops.writeFile({ path: '/a', content: '' });
		const made = await failing_ops.mkdir({ path: '/a' });
		for (const result of [read, written, made]) {
			assert.strictEqual(!result.ok && result.kind, kind);
		}
	});

	test('a thrown value that is no `FsError` is io_error', async () => {
		for (const error of [new Error('boom'), 'boom']) {
			const result = await create_fs_operations(failing(error)).readFile({ path: '/a' });
			assert.ok(!result.ok);
			assert.strictEqual(result.kind, 'io_error');
			assert.include(result.message, 'boom');
		}
	});
});

describe('create_changeset_operations', () => {
	const changeset_ops = create_changeset_operations(fs_paths);
	const create_repo = () => ({
		...create_mock_repo({ name: 'pkg', version: '0.1.0' }),
		repo_dir: dir
	});
	const write_changeset = (name: string, content: string): void => {
		mkdirSync(join(dir, '.changeset'), { recursive: true });
		writeFileSync(join(dir, '.changeset', name), content);
	};

	test('a repo with no `.changeset/`, or only its README, has none', async () => {
		const repo = create_repo();
		assert.deepEqual(await changeset_ops.has_changesets({ repo }), { ok: true, value: false });
		assert.deepEqual(await changeset_ops.read_changesets({ repo }), { ok: true, value: [] });
		write_changeset('README.md', 'hi');
		write_changeset('config.json', '{}');
		assert.deepEqual(await changeset_ops.has_changesets({ repo }), { ok: true, value: false });
		assert.isNull(await changeset_ops.predict_next_version({ repo }));
	});

	test('reads each in order, warning on an invalid one, and predicts the highest bump', async () => {
		const repo = create_repo();
		write_changeset('b.md', '---\n"pkg": minor\n---\n\nsecond\n');
		write_changeset('a.md', '---\n"pkg": patch\n---\n\nfirst\n');
		write_changeset('c.md', 'not a changeset');
		const log = create_stream_log();
		const read = await changeset_ops.read_changesets({ repo, log });
		assert.ok(read.ok);
		assert.deepEqual(
			read.value.map((c) => [c.filename, c.summary]),
			[
				['a.md', 'first'],
				['b.md', 'second']
			]
		);
		assert.include(log.stderr.join('\n'), 'c.md');
		assert.deepEqual(await changeset_ops.predict_next_version({ repo }), {
			ok: true,
			version: '0.2.0',
			bump_type: 'minor'
		});
	});

	test('one that cannot be read fails rather than going missing', async () => {
		const repo = create_repo();
		// a directory named like a changeset
		mkdirSync(join(dir, '.changeset/a.md'), { recursive: true });
		const read = await changeset_ops.read_changesets({ repo });
		assert.isFalse(read.ok);
		const predicted = await changeset_ops.predict_next_version({ repo });
		assert.isFalse(predicted?.ok);
	});
});
