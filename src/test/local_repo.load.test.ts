import { assert, describe, test } from 'vitest';
import { assert_rejects } from '@fuzdev/fuz_util/testing.ts';
import { fs } from '@fuzdev/gro/fs.ts';
import { create_fs_paths } from '@fuzdev/gro/fs_paths.ts';
import { GIT_LOCAL_PASS_ENV, to_git_program } from '@fuzdev/gro/git.ts';
import { spawn } from '@fuzdev/gro/spawn.ts';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	local_repo_load,
	local_repos_find_shared_names,
	local_repos_load,
	repo_is_npm,
	type LocalRepo,
	type LocalRepoPath
} from '#lib/local_repo.ts';
import { local_repo_load_with_library } from '#lib/local_repo_library.ts';
import { create_mock_repos_entry } from './test_helpers.ts';

const fs_paths = create_fs_paths(fs);
const library_deps = {
	fs_paths,
	git: to_git_program(spawn, { pass_env: GIT_LOCAL_PASS_ENV })
};

/** Builds a `LocalRepoPath` pointing at a real temp dir. */
const temp_local_repo_path = (repo_dir: string, name = 'rust-repo'): LocalRepoPath => ({
	repo_name: name,
	repo_dir,
	repo_url: `https://github.com/test/${name}`,
	entry: create_mock_repos_entry({ key: name })
});

// -- non-npm (cargo) repos --
describe('local_repo_load', () => {
	test('loads a workspace Cargo.toml (no package.json) as a cargo repo, falling back to the key and URL', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-cargo-'));
		try {
			// A workspace root has no `name` and (here) no `repository` — both fall back to the entry's.
			writeFileSync(join(dir, 'Cargo.toml'), '[workspace.package]\nversion = "0.4.2"\n');

			const repo = await local_repo_load(fs_paths, temp_local_repo_path(dir));

			assert.strictEqual(repo.kind, 'cargo');
			assert.strictEqual(repo_is_npm(repo), false);
			assert.strictEqual(repo.package_json.name, 'rust-repo'); // the registry key, not Cargo.toml
			assert.strictEqual(repo.package_json.repository, 'https://github.com/test/rust-repo');
			assert.strictEqual(repo.package_json.version, '0.4.2');
			assert.strictEqual(repo.package_json.private, true);
			// No npm dependency maps on a cargo repo.
			assert.strictEqual(repo.dependencies, undefined);
			assert.strictEqual(repo.dev_dependencies, undefined);
			assert.strictEqual(repo.peer_dependencies, undefined);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('takes identity from the registry, version and description from Cargo.toml [package]', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-cargo-'));
		try {
			writeFileSync(
				join(dir, 'Cargo.toml'),
				'[package]\nname = "my_crate"\nversion = "1.2.3"\ndescription = "does a thing"\nrepository = "https://github.com/owner/my_crate"\n'
			);

			const repo = await local_repo_load(fs_paths, temp_local_repo_path(dir));

			assert.strictEqual(repo.kind, 'cargo');
			// A root crate named unlike its repo (a workspace's test package) doesn't rename it.
			assert.strictEqual(repo.package_json.name, 'rust-repo');
			assert.strictEqual(repo.package_json.repository, 'https://github.com/test/rust-repo');
			assert.strictEqual(repo.package_json.version, '1.2.3');
			assert.strictEqual(repo.package_json.description, 'does a thing');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('loads a Cargo.toml beside a private, versionless package.json (a dev root) as a cargo repo', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-cargo-'));
		try {
			writeFileSync(join(dir, 'Cargo.toml'), '[workspace.package]\nversion = "0.9.0"\n');
			writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'dev-root', private: true }));

			const repo = await local_repo_load(fs_paths, temp_local_repo_path(dir));

			assert.strictEqual(repo.kind, 'cargo');
			assert.strictEqual(repo_is_npm(repo), false);
			assert.strictEqual(repo.package_json.name, 'rust-repo');
			assert.strictEqual(repo.package_json.version, '0.9.0');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('a versioned package.json beside a Cargo.toml stays an npm repo', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-cargo-'));
		try {
			writeFileSync(join(dir, 'Cargo.toml'), '[workspace.package]\nversion = "0.9.0"\n');
			writeFileSync(
				join(dir, 'package.json'),
				JSON.stringify({
					name: '@test/both',
					version: '0.1.0',
					private: true,
					repository: 'https://github.com/test/both'
				})
			);

			const repo = await local_repo_load(fs_paths, temp_local_repo_path(dir));

			assert.strictEqual(repo.kind, 'npm');
			assert.strictEqual(repo.package_json.version, '0.1.0');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('a repo with neither package.json nor Cargo.toml fails to load', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-empty-'));
		try {
			const local_repo_path = temp_local_repo_path(dir);
			await assert_rejects(
				() => local_repo_load_with_library(library_deps, local_repo_path),
				/Failed to load repo/
			);
			await assert_rejects(() => local_repo_load(fs_paths, local_repo_path), /Failed to load repo/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

// -- npm repos without the module analysis --
describe('local_repo_load without modules', () => {
	/**
	 * Writes an npm repo the analysis couldn't fully read: a module, a tsconfig
	 * extending `$app/tsconfig`, and no `node_modules`.
	 */
	const write_npm_repo = (dir: string, package_json: Record<string, unknown>): void => {
		writeFileSync(join(dir, 'package.json'), JSON.stringify(package_json));
		writeFileSync(join(dir, 'tsconfig.json'), '{"extends": "$app/tsconfig"}');
		mkdirSync(join(dir, 'src/lib'), { recursive: true });
		writeFileSync(join(dir, 'src/lib/a.ts'), 'export const a = 1;\n');
	};

	test('reads the package.json alone', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-npm-'));
		try {
			write_npm_repo(dir, {
				name: '@test/npm_repo',
				version: '0.3.1',
				repository: 'https://github.com/test/npm_repo',
				dependencies: { '@test/dep': '^1.0.0' },
				devDependencies: { '@test/dev': '>=0.2.0' },
				peerDependencies: { '@test/peer': '>=0.1.0' }
			});
			const repo = await local_repo_load(fs_paths, temp_local_repo_path(dir, 'npm_repo'));
			assert.strictEqual(repo.kind, 'npm');
			assert.strictEqual(repo.package_json.name, '@test/npm_repo');
			assert.strictEqual(repo.package_json.version, '0.3.1');
			assert.deepEqual([...repo.dependencies!], [['@test/dep', '^1.0.0']]);
			assert.deepEqual([...repo.dev_dependencies!], [['@test/dev', '>=0.2.0']]);
			assert.deepEqual([...repo.peer_dependencies!], [['@test/peer', '>=0.1.0']]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('fails a package.json without a version and no Cargo.toml', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-npm-'));
		try {
			write_npm_repo(dir, { name: '@test/npm_repo', repository: 'https://github.com/test/x' });
			await assert_rejects(
				() => local_repo_load(fs_paths, temp_local_repo_path(dir, 'npm_repo')),
				/Failed to load repo "npm_repo".*missing `version`/
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('a private package.json with no name or version goes by its registry key', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-npm-'));
		try {
			write_npm_repo(dir, { private: true, devDependencies: { '@test/dev': '^0.2.0' } });
			const repo = await local_repo_load(fs_paths, temp_local_repo_path(dir, 'dev_root'));
			assert.strictEqual(repo.kind, 'npm');
			assert.strictEqual(repo.package_json.name, 'dev_root');
			assert.strictEqual(repo.package_json.version, '0.0.0');
			assert.strictEqual(repo.package_json.private, true);
			assert.deepEqual([...repo.dev_dependencies!], [['@test/dev', '^0.2.0']]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('a private package.json keeps the name and version it has', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-npm-'));
		try {
			write_npm_repo(dir, { private: true, name: '@test/site', version: '0.4.0' });
			const repo = await local_repo_load(fs_paths, temp_local_repo_path(dir, 'site'));
			assert.strictEqual(repo.package_json.name, '@test/site');
			assert.strictEqual(repo.package_json.version, '0.4.0');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('a repo the registry declares private loads as a private package', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-npm-'));
		try {
			write_npm_repo(dir, { name: '@test/quiet', version: '0.0.1' });
			const local_repo_path: LocalRepoPath = {
				...temp_local_repo_path(dir, 'quiet'),
				entry: create_mock_repos_entry({ key: 'quiet', visibility: 'private', ci: false })
			};
			const repo = await local_repo_load(fs_paths, local_repo_path);
			assert.strictEqual(repo.package_json.private, true);
			assert.strictEqual(repo.package_json.name, '@test/quiet');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('a public repo keeps what its package.json says of private', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-npm-'));
		try {
			write_npm_repo(dir, { name: '@test/open', version: '0.0.1' });
			const repo = await local_repo_load(fs_paths, temp_local_repo_path(dir, 'open'));
			assert.notOk(repo.package_json.private);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('a package.json that is not private still needs a name', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-npm-'));
		try {
			write_npm_repo(dir, { version: '0.1.0' });
			await assert_rejects(
				() => local_repo_load(fs_paths, temp_local_repo_path(dir, 'npm_repo')),
				/Failed to load repo "npm_repo"/
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test('a package.json without a repository loads, and fails only with the library', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'gitops-npm-'));
		try {
			write_npm_repo(dir, { name: '@test/npm_repo', version: '0.1.0' });
			const local_repo_path = temp_local_repo_path(dir, 'npm_repo');
			const repo = await local_repo_load(fs_paths, local_repo_path);
			assert.strictEqual(repo.package_json.name, '@test/npm_repo');
			await assert_rejects(
				() => local_repo_load_with_library(library_deps, local_repo_path),
				/Failed to load repo "npm_repo".*no `repository` URL/
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('local_repos_load', () => {
	test('aggregates the failures, naming each repo', async () => {
		const root = mkdtempSync(join(tmpdir(), 'gitops-load-'));
		try {
			// `ok` loads as a cargo repo; neither `bad-a` nor `bad-b` has a manifest
			for (const name of ['ok', 'bad-a', 'bad-b']) mkdirSync(join(root, name));
			writeFileSync(join(root, 'ok', 'Cargo.toml'), '[package]\nname = "ok"\n');
			const err = await assert_rejects(
				() =>
					local_repos_load(
						['ok', 'bad-a', 'bad-b'].map((name) => temp_local_repo_path(join(root, name), name)),
						(local_repo_path) => local_repo_load(fs_paths, local_repo_path)
					),
				/Failed to load 2 repos/
			);
			assert.include(err.message, 'bad-a: ');
			assert.include(err.message, 'bad-b: ');
			assert.notInclude(err.message, 'ok: ');
			assert.include(err.message, 'Failed to load repo');
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('local_repos_find_shared_names', () => {
	const repo = (key: string, name: string, kind: LocalRepo['kind'] = 'npm'): LocalRepo => ({
		kind,
		package_json: { name, version: '0.0.1' },
		repo_dir: `/test/${key}`,
		entry: create_mock_repos_entry({ key })
	});

	test('finds none when every npm repo has its own name', () => {
		assert.deepEqual(
			local_repos_find_shared_names([repo('a', '@test/a'), repo('b', '@test/b')]),
			[]
		);
	});

	test('names each shared name with its keys, in the order given', () => {
		assert.deepEqual(
			local_repos_find_shared_names([
				repo('b', '@test/x'),
				repo('c', '@test/c'),
				repo('a', '@test/x')
			]),
			[{ name: '@test/x', keys: ['b', 'a'] }]
		);
	});

	test('leaves a cargo repo out, since a plan drops it', () => {
		assert.deepEqual(
			local_repos_find_shared_names([repo('a', 'same'), repo('b', 'same', 'cargo')]),
			[]
		);
	});
});
