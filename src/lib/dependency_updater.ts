import type { Logger } from '@fuzdev/fuz_util/log.ts';
import { posix_join } from '@fuzdev/fuz_util/path.ts';

import type { LocalRepo } from './local_repo.ts';
import type { DependencyUpdate } from './publishing_plan.ts';
import {
	write_dependency_updates_changeset,
	to_dependency_version_changes
} from './changeset_generator.ts';
import { needs_update, to_updated_range, type VersionStrategy } from './version_utils.ts';
import type { GitOperations, FsOperations, NpmOperations } from './operations.ts';

export interface UpdatePackageJsonOptions {
	/**
	 * The prefix for a range that has none, `*` aside (`VersionStrategy`).
	 * @default 'caret'
	 */
	strategy?: VersionStrategy;
	/**
	 * Whether the dependent republishes, so its prod/peer updates go in its
	 * auto-changeset. A dev-only rewrite or a private dependent takes none.
	 * @default false
	 */
	changeset?: boolean;
	log?: Logger;
	git_ops: GitOperations;
	fs_ops: FsOperations;
	npm_ops: NpmOperations;
}

const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies'] as const;

/**
 * The indentation of a JSON document's first indented line, or a tab. The rewrite keeps it so
 * the file isn't reindented, nor the lockfile, whose indentation npm takes from `package.json`.
 */
const to_json_indent = (content: string): string => /^([ \t]+)\S/m.exec(content)?.[1] ?? '\t';

/**
 * Rewrites one dependent's `package.json` for its dependency updates and commits it. Its
 * `package-lock.json`, when it has one, is brought in line in the same commit, along with its
 * auto-changeset under `UpdatePackageJsonOptions.changeset`. The commit holds those files alone.
 *
 * Each updated name moves in each of the prod, peer, and dev sections that lists it, so a package
 * that is both a peer and a dev dependency moves in one commit. A range that `needs_update` leaves
 * alone stays, and when all of them do, nothing is written.
 *
 * When the lockfile update fails, `package.json` is restored. When something else changes
 * `package.json` during that update, it's left as it is, and the auto-changeset is written beside
 * it, unstaged. Any other failure leaves what was already written, some of it maybe staged.
 *
 * @param repo - the dependent
 * @param updates - must all name `repo` as the dependent, which isn't checked; with none, nothing
 * happens
 * @throws Error if a file, npm, or git operation fails, if `package.json` changes during the
 * lockfile update, or if no range moves under `UpdatePackageJsonOptions.changeset`, since the
 * dependent would republish without its changeset
 */
export const update_package_json = async (
	repo: LocalRepo,
	updates: ReadonlyArray<DependencyUpdate>,
	options: UpdatePackageJsonOptions
): Promise<void> => {
	const { strategy = 'caret', changeset = false, log, git_ops, fs_ops, npm_ops } = options;
	if (updates.length === 0) return;
	const versions: Map<string, string> = new Map(
		updates.map((u) => [u.updated_dependency, u.new_version])
	);

	const package_json_path = posix_join(repo.repo_dir, 'package.json');

	// Read current package.json
	const content_result = await fs_ops.readFile({ path: package_json_path });
	if (!content_result.ok) {
		throw new Error(`Failed to read package.json: ${content_result.message}`);
	}
	const package_json = JSON.parse(content_result.value);

	// the versions some entry actually moved to, for the commit message
	const moved: Map<string, string> = new Map();
	for (const section of DEPENDENCY_SECTIONS) {
		const deps: Record<string, string> | undefined = package_json[section];
		if (!deps) continue;
		for (const [name, version] of versions) {
			if (!(name in deps)) continue;
			// each section on its own: a range staged ahead in one never moves back for another
			if (!needs_update(deps[name]!, version)) continue;
			const next = to_updated_range(deps[name]!, version, strategy);
			if (next === deps[name]) continue;
			deps[name] = next;
			moved.set(name, version);
		}
	}

	if (moved.size === 0) {
		if (changeset) {
			throw new Error(
				`${repo.package_json.name}'s package.json already names every updated version, so it ` +
					`would republish without its auto-changeset — it changed since the plan read it`
			);
		}
		return;
	}

	// Write updated package.json
	const content = JSON.stringify(package_json, null, to_json_indent(content_result.value)) + '\n';
	const write_result = await fs_ops.writeFile({ path: package_json_path, content });
	if (!write_result.ok) {
		throw new Error(`Failed to write package.json: ${write_result.message}`);
	}

	const write_changeset = async (): Promise<string | null> => {
		const dependency_updates = changeset ? to_dependency_version_changes(updates) : [];
		if (dependency_updates.length === 0) return null;
		return write_dependency_updates_changeset(repo, dependency_updates, { log, fs_ops });
	};

	const staged: Array<string> = [];

	// the lockfile follows the ranges into the same commit
	const lockfile_path = posix_join(repo.repo_dir, 'package-lock.json');
	const lockfile_before = await fs_ops.readFile({ path: lockfile_path });
	if (!lockfile_before.ok && lockfile_before.kind !== 'not_found') {
		throw new Error(`Failed to read package-lock.json: ${lockfile_before.message}`);
	}
	if (lockfile_before.ok) {
		const lockfile_result = await npm_ops.update_lockfile({ cwd: repo.repo_dir });
		// npm took a while and doesn't write package.json itself, so a difference is someone's edit
		const package_json_after = await fs_ops.readFile({ path: package_json_path });
		if (!package_json_after.ok || package_json_after.value !== content) {
			// with its changeset on disk, committing what's there doesn't drop the republish
			await write_changeset();
			throw new Error(
				'package.json was changed by something else during the rewrite, so nothing was committed ' +
					"and it's left as it is" +
					(lockfile_result.ok
						? ''
						: ` (package-lock.json failed to update too: ${lockfile_result.message})`)
			);
		}
		if (!lockfile_result.ok) {
			const restored = await fs_ops.writeFile({
				path: package_json_path,
				content: content_result.value
			});
			throw new Error(
				`Failed to update package-lock.json, so package.json is restored: ${lockfile_result.message}` +
					(restored.ok ? '' : ` (restoring it failed too: ${restored.message})`)
			);
		}
		const lockfile_after = await fs_ops.readFile({ path: lockfile_path });
		if (!lockfile_after.ok) {
			throw new Error(`Failed to read package-lock.json: ${lockfile_after.message}`);
		}
		if (lockfile_after.value !== lockfile_before.value) {
			const add_lockfile_result = await git_ops.add({
				files: 'package-lock.json',
				cwd: repo.repo_dir
			});
			if (!add_lockfile_result.ok) {
				throw new Error(`Failed to stage package-lock.json: ${add_lockfile_result.message}`);
			}
			staged.push('package-lock.json');
		}
	}

	const changeset_path = await write_changeset();
	if (changeset_path !== null) {
		// Add changeset to git
		const add_result = await git_ops.add({ files: changeset_path, cwd: repo.repo_dir });
		if (!add_result.ok) {
			throw new Error(`Failed to stage changeset: ${add_result.message}`);
		}
		staged.push(changeset_path);
	}

	// Commit the changes (package.json, the lockfile when it moved, and the changeset)
	const add_pkg_result = await git_ops.add({ files: 'package.json', cwd: repo.repo_dir });
	if (!add_pkg_result.ok) {
		throw new Error(`Failed to stage package.json: ${add_pkg_result.message}`);
	}
	staged.push('package.json');

	// commit only what this staged, so nothing else in the index rides along
	const commit_result = await git_ops.commit({
		message: to_dependency_update_commit_message(moved),
		files: staged,
		cwd: repo.repo_dir
	});
	if (!commit_result.ok) {
		throw new Error(`Failed to commit: ${commit_result.message}`);
	}
};

/**
 * The commit message for a dependency rewrite, naming each dependency and the
 * version it moved to, so the history says what each of a cascade's commits did.
 *
 * @example
 * ```ts
 * to_dependency_update_commit_message(new Map([['fuz_util', '0.79.0']]))
 * // => 'update dependencies: fuz_util 0.79.0'
 * ```
 */
export const to_dependency_update_commit_message = (updates: Map<string, string>): string =>
	`update dependencies: ${Array.from(updates, ([name, version]) => `${name} ${version}`).join(', ')}`;
