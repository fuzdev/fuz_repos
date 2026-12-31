import { assert, describe, test } from 'vitest';
import * as s from '@fuzdev/fuz_schema/schema.ts';
import { assert_rejects } from '@fuzdev/fuz_util/testing.ts';
import { join } from 'node:path';

import {
	GitopsReleaseTaskArgs,
	run_gitops_release,
	type GitopsReleaseDeps,
	type GitopsReleaseResult
} from '#lib/gitops_release_task.ts';
import { parse_changeset_content } from '#lib/changeset_reader.ts';
import type { LocalRepo } from '#lib/local_repo.ts';
import { wait_for_package as wait_for_package_real } from '#lib/npm_registry.ts';
import type { ChangesetOperations, FsOperations } from '#lib/operations.ts';
import type { ReposEntryStatus } from '#lib/repos_status.ts';
import { calculate_next_version, compare_bump_types, type BumpType } from '#lib/version_utils.ts';
import {
	AT_REST,
	create_mock_git_ops,
	create_mock_repo,
	create_mock_repos_entry,
	create_mock_repos_report,
	create_stream_log,
	entry_with
} from './test_helpers.ts';

interface PackageJsonData {
	name: string;
	version: string;
	private?: boolean;
	dependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
}

/**
 * An in-memory workspace: each repo's `package.json` and changesets as files,
 * the registry as the set of versions it shows, and the commits made — enough
 * to step a release from start to done the way a person would, publishing
 * each wave by hand between steps.
 */
const create_world = (
	packages: Array<PackageJsonData>,
	changesets: Record<string, string> = {}
) => {
	const files: Map<string, string> = new Map();
	const dir_of = (name: string): string => `/test/${name}`;
	const package_json_path = (name: string): string => join(dir_of(name), 'package.json');
	const lockfile_path = (name: string): string => join(dir_of(name), 'package-lock.json');
	/** A stand-in lockfile: the ranges npm resolved it from. */
	const to_lockfile = (pkg: PackageJsonData): string =>
		JSON.stringify([pkg.dependencies, pkg.peerDependencies, pkg.devDependencies]);
	for (const pkg of packages) {
		files.set(package_json_path(pkg.name), JSON.stringify(pkg, null, '\t'));
		files.set(lockfile_path(pkg.name), to_lockfile(pkg));
	}
	for (const [name, bump] of Object.entries(changesets)) {
		files.set(
			join(dir_of(name), '.changeset', 'change.md'),
			`---\n"${name}": ${bump}\n---\n\nchange\n`
		);
	}
	const registry: Set<string> = new Set(packages.map((p) => `${p.name}@${p.version}`));
	const commits: Array<{ cwd: string; message: string; files: Array<string> }> = [];
	const entries: Map<string, ReposEntryStatus> = new Map();

	const read_package = (name: string): PackageJsonData =>
		JSON.parse(files.get(package_json_path(name))!);
	const changeset_files = (name: string): Array<[string, string]> =>
		Array.from(files).filter(([path]) => path.startsWith(join(dir_of(name), '.changeset') + '/'));

	const fs_ops: FsOperations = {
		readFile: async ({ path }) => {
			const value = files.get(path);
			return value === undefined
				? { ok: false, kind: 'not_found', message: `no ${path}` }
				: { ok: true, value };
		},
		writeFile: async ({ path, content }) => {
			files.set(path, content);
			return { ok: true };
		},
		mkdir: async () => ({ ok: true }),
		exists: async ({ path }) =>
			files.has(path) || Array.from(files.keys()).some((p) => p.startsWith(path + '/'))
	};

	/** The bump each package's changeset files give it, as `changeset version` would. */
	const changeset_bump = (name: string): BumpType | null => {
		let bump: BumpType | null = null;
		for (const [path, content] of changeset_files(name)) {
			const info = parse_changeset_content(content, path);
			for (const p of info?.packages ?? []) {
				if (p.name === name && (!bump || compare_bump_types(p.bump_type, bump) > 0)) {
					bump = p.bump_type;
				}
			}
		}
		return bump;
	};

	const changeset_ops: ChangesetOperations = {
		has_changesets: async ({ repo }) => ({
			ok: true,
			value: changeset_files(repo.package_json.name).length > 0
		}),
		read_changesets: async () => ({ ok: true, value: [] }),
		predict_next_version: async ({ repo }) => {
			const bump = changeset_bump(repo.package_json.name);
			if (!bump) return null;
			const current = repo.package_json.version || '0.0.0';
			return { ok: true, version: calculate_next_version(current, bump), bump_type: bump };
		}
	};

	const to_local_repo = (name: string): LocalRepo => {
		const pkg = read_package(name);
		const repo = create_mock_repo({
			name,
			version: pkg.version,
			private: pkg.private,
			deps: pkg.dependencies,
			peer_deps: pkg.peerDependencies,
			dev_deps: pkg.devDependencies
		});
		repo.entry = entries.get(name) ?? create_mock_repos_entry({ key: name });
		return repo;
	};

	const deps: GitopsReleaseDeps = {
		load_repos: async () => {
			const local_repos = packages.map((p) => to_local_repo(p.name));
			return {
				local_repos,
				report: create_mock_repos_report(
					local_repos.map((r) => r.entry),
					{ fetched: true }
				)
			};
		},
		load_status: async ({ keys }) => ({
			ok: true,
			report: create_mock_repos_report(keys.map((key) => to_local_repo(key).entry))
		}),
		changeset_ops,
		npm_ops: {
			view_version: async ({ pkg, version }) => ({
				ok: true,
				value: registry.has(`${pkg}@${version}`)
					? 'listed'
					: Array.from(registry).some((v) => v.startsWith(`${pkg}@`))
						? 'unlisted'
						: 'unknown'
			}),
			wait_for_package: async ({ pkg, version }) =>
				registry.has(`${pkg}@${version}`) ? { ok: true } : { ok: false, message: 'timed out' },
			update_lockfile: async ({ cwd }) => {
				const name = packages.find((p) => dir_of(p.name) === cwd)!.name;
				files.set(lockfile_path(name), to_lockfile(read_package(name)));
				return { ok: true };
			}
		},
		git_ops: create_mock_git_ops({
			commit: async ({ message, files: committed, cwd }) => {
				commits.push({ cwd: cwd ?? '', message, files: committed });
				return { ok: true };
			}
		}),
		fs_ops,
		cwd: '/test/host'
	};

	/**
	 * Publishes a package by hand, as `gro publish` would: bumps its version per
	 * its changesets, consumes them, and (unless `visible` is false, still
	 * propagating) puts the version on the registry.
	 */
	const publish = (name: string, visible = true): string => {
		const bump = changeset_bump(name);
		assert.ok(bump, `${name} has nothing to publish`);
		const pkg = read_package(name);
		pkg.version = calculate_next_version(pkg.version, bump);
		files.set(package_json_path(name), JSON.stringify(pkg, null, '\t'));
		for (const [path] of changeset_files(name)) files.delete(path);
		if (visible) registry.add(`${name}@${pkg.version}`);
		return pkg.version;
	};

	return {
		deps,
		files,
		registry,
		commits,
		entries,
		read_package,
		publish,
		show: (name: string): void => {
			registry.add(`${name}@${read_package(name).version}`);
		},
		step: async (args: Partial<GitopsReleaseTaskArgs> = {}): Promise<GitopsReleaseResult> =>
			run_gitops_release(
				s.parse_or_throw(GitopsReleaseTaskArgs, { wetrun: true, ...args }),
				create_stream_log(),
				deps
			)
	};
};

/** core ← ui ← app, with docs dev-depending on core and a private site on ui. */
const create_cascade = () =>
	create_world(
		[
			{ name: 'core', version: '0.1.0' },
			{ name: 'ui', version: '0.1.0', peerDependencies: { core: '>=0.1.0' } },
			{ name: 'app', version: '0.1.0', dependencies: { ui: '^0.1.0' } },
			{ name: 'docs', version: '0.1.0', devDependencies: { core: '^0.1.0' } },
			{ name: 'site', version: '0.0.1', private: true, dependencies: { ui: '^0.1.0' } }
		],
		{ core: 'minor' }
	);

describe('run_gitops_release', () => {
	test('steps a breaking cascade to done, a wave at a time', async () => {
		const world = create_cascade();

		// 1: core has changesets; nothing is released yet, so it publishes alone
		let step = await world.step();
		assert.deepEqual(step.state.publish_now, ['core']);
		assert.deepEqual(step.rewritten, []);
		assert.deepEqual(step.plan.waves, [['core'], ['ui'], ['app']]);
		world.publish('core');

		// 2: core 0.2.0 is out, so its dependents' ranges move, ui's with a changeset
		step = await world.step();
		assert.deepEqual(step.rewritten.sort(), ['docs', 'ui']);
		assert.strictEqual(world.read_package('ui').peerDependencies!.core, '>=0.2.0');
		assert.strictEqual(world.read_package('docs').devDependencies!.core, '^0.2.0');
		assert.ok(world.files.has('/test/ui/.changeset/dependency-updates.md'));
		assert.ok(!world.files.has('/test/docs/.changeset/dependency-updates.md'));
		assert.deepEqual(step.state.publish_now, ['ui']);
		world.publish('ui');

		// 3: ui 0.2.0 (breaking, from core) is out: app and the private site move
		step = await world.step();
		assert.deepEqual(step.rewritten.sort(), ['app', 'site']);
		assert.strictEqual(world.read_package('app').dependencies!.ui, '^0.2.0');
		assert.strictEqual(world.read_package('site').dependencies!.ui, '^0.2.0');
		assert.ok(!world.files.has('/test/site/.changeset/dependency-updates.md'));
		assert.deepEqual(step.state.publish_now, ['app']);
		world.publish('app');

		// 4: done, and a step more changes nothing
		step = await world.step();
		assert.strictEqual(step.state.done, true);
		const commits = world.commits.length;
		await world.step();
		assert.strictEqual(world.commits.length, commits);

		assert.strictEqual(world.read_package('core').version, '0.2.0');
		assert.strictEqual(world.read_package('ui').version, '0.2.0');
		assert.strictEqual(world.read_package('app').version, '0.2.0');
		assert.strictEqual(world.read_package('docs').version, '0.1.0'); // dev-only, no republish
	});

	test('a version still propagating holds its dependents until the registry shows it', async () => {
		const world = create_cascade();
		await world.step();
		world.publish('core', false);

		let step = await world.step();
		assert.deepEqual(step.plan.awaiting_registry, [{ name: 'core', version: '0.2.0' }]);
		assert.deepEqual(step.rewritten, []);
		assert.deepEqual(step.state.publish_now, []);
		assert.deepEqual(
			step.state.publish_held.map((h) => h.name),
			['ui']
		);

		world.show('core');
		step = await world.step();
		assert.deepEqual(step.rewritten.sort(), ['docs', 'ui']);
	});

	test('--wait waits out the registry, then reads the state again', async () => {
		const world = create_cascade();
		await world.step();
		world.publish('core', false);
		const deps = world.deps;
		const wait_for_package = deps.npm_ops.wait_for_package;
		deps.npm_ops.wait_for_package = async (options) => {
			world.show(options.pkg);
			return wait_for_package(options);
		};

		const step = await world.step({ wait: true });
		assert.deepEqual(step.plan.awaiting_registry, []);
		assert.deepEqual(step.rewritten.sort(), ['docs', 'ui']);
	});

	test('--wait fails at once on a plan error, which waiting can not clear', async () => {
		// `app` must take a bump, which a prerelease version can't, while `lib` is propagating
		const prerelease = create_world(
			[
				{ name: 'lib', version: '0.1.0' },
				{ name: 'core', version: '0.2.0' },
				{ name: 'app', version: '1.0.0-beta.1', dependencies: { core: '^0.1.0' } }
			],
			{ lib: 'minor' }
		);
		prerelease.publish('lib', false);
		// `lib` has a changeset that can't be read, and its version isn't out
		const unreadable = create_world([{ name: 'lib', version: '0.1.0' }], { lib: 'minor' });
		unreadable.registry.clear();
		unreadable.registry.add('lib@0.0.9');
		unreadable.deps.changeset_ops.predict_next_version = async () => ({
			ok: false,
			message: 'unreadable'
		});

		for (const { deps, step } of [prerelease, unreadable]) {
			const waited: Array<string> = [];
			deps.npm_ops.wait_for_package = async ({ pkg }) => {
				waited.push(pkg);
				return { ok: false, message: 'timed out' };
			};
			await assert_rejects(() => step({ wait: true }), /the plan has errors/);
			assert.deepEqual(waited, []);
		}
	});

	test('--max_wait is the only limit on the wait, however many polls it takes', async () => {
		const world = create_world([{ name: 'core', version: '0.1.0' }], { core: 'minor' });
		const version = world.publish('core', false);
		// the version shows after 50 minutes on a fake clock
		let clock = 0;
		const run_npm = async (): Promise<string> => {
			if (clock < 50 * 60_000) return '';
			world.registry.add(`core@${version}`);
			return version;
		};
		world.deps.npm_ops.wait_for_package = async ({ pkg, version, wait_options }) => {
			try {
				await wait_for_package_real(pkg, version, wait_options ?? {}, {
					run_npm,
					wait: async (ms) => {
						clock += ms;
					},
					now: () => clock
				});
				return { ok: true };
			} catch (error) {
				return { ok: false, message: String(error) };
			}
		};

		const step = await world.step({ wait: true, max_wait: 60 * 60_000 });

		assert.deepEqual(step.plan.awaiting_registry, []);
		assert.strictEqual(step.state.done, true);
	});

	test('picks up a cascade stopped after a publish, rewriting the dependents it missed', async () => {
		// core 0.2.0 went out by hand earlier; nothing has changesets and the ranges still lag
		const world = create_world([
			{ name: 'core', version: '0.2.0' },
			{ name: 'ui', version: '0.1.0', peerDependencies: { core: '>=0.1.0' } }
		]);
		const step = await world.step();
		assert.deepEqual(step.rewritten, ['ui']);
		assert.ok(world.files.has('/test/ui/.changeset/dependency-updates.md'));
		assert.deepEqual(step.state.publish_now, ['ui']);
	});

	test('commits each rewrite with its lockfile, private and dev-only dependents included', async () => {
		const world = create_cascade();
		await world.step();
		world.publish('core');
		await world.step();
		world.publish('ui');
		await world.step();
		const rewrite_commits = world.commits.filter((c) =>
			c.message.startsWith('update dependencies')
		);
		assert.deepEqual(rewrite_commits.map((c) => c.cwd).sort(), [
			'/test/app',
			'/test/docs',
			'/test/site',
			'/test/ui'
		]);
		for (const commit of rewrite_commits) {
			assert.include(commit.files, 'package-lock.json', commit.cwd);
		}
	});

	test('without --wetrun it writes and commits nothing', async () => {
		const world = create_cascade();
		await world.step();
		world.publish('core');
		const before = new Map(world.files);

		const step = await world.step({ wetrun: false });

		assert.deepEqual(step.rewritten, []);
		assert.deepEqual(step.state.rewrites.map((r) => r.name).sort(), ['docs', 'ui']);
		assert.deepEqual(world.files, before);
		assert.strictEqual(world.commits.length, 0);
	});

	test('a dependent that is not ready is held, and the others still move', async () => {
		const world = create_cascade();
		await world.step();
		world.publish('core');
		world.entries.set(
			'ui',
			entry_with('ui', {
				checkout: { uncommitted: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0 } },
				at_rest: { ...AT_REST, clean: false }
			})
		);

		const step = await world.step();

		assert.deepEqual(step.rewritten, ['docs']);
		assert.deepEqual(
			step.state.rewrites_held.map((h) => h.name),
			['ui']
		);
		assert.include(step.state.rewrites_held[0]!.reasons[0], 'uncommitted changes');
		assert.deepEqual(step.state.publish_now, []);
	});

	/** Makes `name` dirty as soon as the step has read the repos. */
	const dirty_after_first_read = (world: ReturnType<typeof create_world>, name: string): void => {
		const { load_repos } = world.deps;
		world.deps.load_repos = async (options) => {
			const loaded = await load_repos(options);
			world.entries.set(
				name,
				entry_with(name, {
					checkout: { uncommitted: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0 } },
					at_rest: { ...AT_REST, clean: false }
				})
			);
			return loaded;
		};
	};

	test('a dependent that stops being ready after the first read is held', async () => {
		const world = create_cascade();
		await world.step();
		world.publish('core');
		const before = world.files.get('/test/ui/package.json');
		dirty_after_first_read(world, 'ui');

		const log = create_stream_log();
		const step = await run_gitops_release(
			s.parse_or_throw(GitopsReleaseTaskArgs, { wetrun: true }),
			log,
			world.deps
		);

		assert.deepEqual(step.rewritten, ['docs']);
		assert.deepEqual(
			step.state.rewrites_held.map((h) => h.name),
			['ui']
		);
		assert.deepEqual(step.state.publish_now, []);
		assert.strictEqual(world.files.get('/test/ui/package.json'), before);
		assert.isFalse(world.commits.some((c) => c.cwd === '/test/ui'));
		const lines = log.lines.join('\n');
		assert.include(lines, "held rewrite of ui's ranges:\n    uncommitted changes (1 unstaged)");
		assert.notInclude(lines, 'cd ../ui && gro publish');
	});

	test('a dependent held after the first read holds the publish of its own dependents', async () => {
		const world = create_world(
			[
				{ name: 'core', version: '0.2.0' },
				{ name: 'x', version: '0.1.0', devDependencies: { core: '^0.1.0' } },
				{ name: 'y', version: '0.1.0', dependencies: { x: '^0.1.0' } },
				{ name: 'z', version: '0.1.0' }
			],
			{ y: 'patch', z: 'patch' }
		);
		dirty_after_first_read(world, 'x');

		const step = await world.step();

		assert.deepEqual(step.rewritten, []);
		assert.deepEqual(step.state.publish_now, ['z']);
		assert.deepEqual(
			step.state.publish_held.map((h) => h.name),
			['y']
		);
	});

	test('reads a dependent again by its registry key, in the registry of the step', async () => {
		const world = create_world([
			{ name: 'core', version: '0.2.0' },
			{ name: 'docs', version: '0.1.0', devDependencies: { core: '^0.1.0' } }
		]);
		world.entries.set('docs', create_mock_repos_entry({ key: 'docs.key' }));
		const asked: Array<unknown> = [];
		world.deps.load_status = async (options) => {
			asked.push(options);
			return {
				ok: true,
				report: create_mock_repos_report([create_mock_repos_entry({ key: 'docs.key' })])
			};
		};

		const step = await world.step({ registry: '/other/repos.toml' });

		assert.deepEqual(step.rewritten, ['docs']);
		assert.deepEqual(asked, [{ keys: ['docs.key'], registry: '/other/repos.toml' }]);
	});

	test("a dependent whose state can't be read again fails, and the others still move", async () => {
		const world = create_cascade();
		await world.step();
		world.publish('core');
		const { load_status } = world.deps;
		world.deps.load_status = async (options) =>
			options.keys.includes('ui')
				? { ok: false, message: 'repos was killed' }
				: load_status(options);

		await assert_rejects(
			() => world.step(),
			/ui: Failed to read its state again: repos was killed/
		);

		assert.deepEqual(
			world.commits.map((c) => c.cwd),
			['/test/docs']
		);
	});

	test('a first publish still propagating holds its dependents until it shows', async () => {
		const world = create_world(
			[
				{ name: 'new', version: '0.0.1' },
				{ name: 'app', version: '0.1.0', dependencies: { new: '^0.0.1' } }
			],
			{ new: 'minor' }
		);
		world.registry.delete('new@0.0.1');

		let step = await world.step();
		assert.deepEqual(step.state.publish_now, ['new']);
		world.publish('new', false);

		// npm answers E404 until the first publish shows: not done, app held
		step = await world.step();
		assert.deepEqual(step.plan.never_published, []);
		assert.deepEqual(step.plan.awaiting_registry, [{ name: 'new', version: '0.1.0' }]);
		assert.deepEqual(step.rewritten, []);
		assert.deepEqual(
			step.state.publish_held.map((h) => h.name),
			['app']
		);
		assert.strictEqual(step.state.done, false);

		world.show('new');
		step = await world.step();
		assert.deepEqual(step.rewritten, ['app']);
		assert.strictEqual(world.read_package('app').dependencies!.new, '^0.1.0');
		assert.deepEqual(step.state.publish_now, ['app']);
	});

	test('a dependency that is not ready holds its dependents with it', async () => {
		// core 0.2.0 is out, but its checkout is dirty and may hide a changeset
		const world = create_world([
			{ name: 'core', version: '0.2.0' },
			{ name: 'ui', version: '0.1.0', peerDependencies: { core: '>=0.1.0' } }
		]);
		world.entries.set(
			'core',
			entry_with('core', {
				checkout: { uncommitted: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0 } },
				at_rest: { ...AT_REST, clean: false }
			})
		);

		const step = await world.step();

		assert.deepEqual(step.rewritten, []);
		assert.strictEqual(world.commits.length, 0);
		assert.deepEqual(
			step.state.rewrites_held.map((h) => h.name),
			['ui']
		);
		assert.include(step.state.rewrites_held[0]!.reasons[0], "core's repo isn't ready");
		assert.deepEqual(step.state.publish_now, []);
		assert.strictEqual(step.state.done, false);
	});

	test('a never-published package with nothing to publish lets the release finish', async () => {
		const world = create_world([
			{ name: 'core', version: '0.1.0' },
			{ name: 'site', version: '0.0.1', dependencies: { core: '^0.1.0' } }
		]);
		world.registry.delete('site@0.0.1');
		const step = await world.step();
		assert.deepEqual(step.plan.never_published, ['site']);
		assert.strictEqual(step.state.done, true);
	});

	test('a registry that can not answer stops the step before any write', async () => {
		const world = create_cascade();
		world.deps.npm_ops.view_version = async () => ({ ok: false, message: 'ENOTFOUND' });
		await assert_rejects(() => world.step(), /couldn't read the registry/);
		assert.strictEqual(world.commits.length, 0);
	});

	test('names each repo to publish with its command, from the cwd', async () => {
		const world = create_world(
			[
				{ name: 'a', version: '0.1.0' },
				{ name: 'b', version: '0.1.0' }
			],
			{ a: 'patch', b: 'patch' }
		);
		world.entries.set('b', create_mock_repos_entry({ key: 'b', branch: 'next' }));
		const log = create_stream_log();
		await run_gitops_release(s.parse_or_throw(GitopsReleaseTaskArgs, {}), log, world.deps);
		const lines = log.lines.join('\n');
		assert.include(lines, 'cd ../a && gro publish');
		assert.include(lines, 'cd ../b && gro publish --branch next');
		assert.include(lines, '(cd ../a && gro publish) && (cd ../b && gro publish --branch next)');
	});
});
