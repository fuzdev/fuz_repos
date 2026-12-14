/**
 * Changeset parsing and version prediction from `.changeset/*.md` files.
 *
 * Reads changesets to determine which packages need publishing and their version bumps.
 * For auto-generating changesets during publishing, see `changeset_generator.ts`.
 *
 * @module
 */

import type { Logger } from '@fuzdev/fuz_util/log.ts';
import type { FsReadDir } from '@fuzdev/gro/fs.ts';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';
import { posix_join } from '@fuzdev/fuz_util/path.ts';

import type { LocalRepo } from './local_repo.ts';
import { compare_bump_types, calculate_next_version, type BumpType } from './version_utils.ts';

export interface ChangesetInfo {
	filename: string;
	packages: Array<{ name: string; bump_type: BumpType }>;
	summary: string;
}

/**
 * Parses changeset content string from markdown format.
 *
 * Pure function for testability - no file I/O, just string parsing.
 * Extracts package names, bump types, and summary from YAML frontmatter format.
 * Returns null if format is invalid or no packages found.
 *
 * Expected format:
 * ```
 * ---
 * "package-name": patch
 * "@scope/package": minor
 * ---
 *
 * Summary of changes
 * ```
 *
 * @param content - changeset markdown with YAML frontmatter
 * @param filename - optional filename for error reporting context
 * @returns parsed changeset info or null if invalid format
 */
export const parse_changeset_content = (
	content: string,
	filename = 'changeset.md'
): ChangesetInfo | null => {
	// Match frontmatter between --- markers
	const frontmatter_match = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)/.exec(content);
	if (!frontmatter_match) {
		return null;
	}

	const frontmatter = frontmatter_match[1]!;
	const summary = frontmatter_match[2]!.trim();

	// Parse package entries
	const packages: Array<{ name: string; bump_type: BumpType }> = [];

	// Match lines like: "package-name": patch
	// or: '@scope/package': minor
	// Allow leading whitespace
	const package_regex = /^\s*["']([^"']+)["']\s*:\s*(major|minor|patch)\s*$/gm;
	let match;

	while ((match = package_regex.exec(frontmatter)) !== null) {
		packages.push({
			name: match[1]!,
			bump_type: match[2]! as BumpType
		});
	}

	if (packages.length === 0) {
		return null;
	}

	return {
		filename,
		packages,
		summary
	};
};

/**
 * Opens a repo's `.changeset/` and lists its changeset files, sorted, leaving out `README.md`.
 *
 * @returns the directory and its changesets' names, or `null` when the repo has no `.changeset/`
 * @throws `FsError` - if the directory can't be opened or listed
 */
const open_changesets = async (
	fs_paths: Pick<FsPaths, 'open_dir_path'>,
	repo: LocalRepo
): Promise<{ dir: FsReadDir; filenames: Array<string> } | null> => {
	const dir = await fs_paths.open_dir_path(posix_join(repo.repo_dir, '.changeset'));
	if (dir === null) return null;
	const filenames: Array<string> = [];
	for await (const { name } of dir.list()) {
		if (name.endsWith('.md') && name !== 'README.md') filenames.push(name);
	}
	return { dir, filenames: filenames.sort() };
};

/**
 * Reads a repo's changesets, warning on and leaving out each whose format is invalid.
 *
 * @returns the changesets, none when the repo has no `.changeset/`
 * @throws `FsError` - if one can't be read, so a changeset never goes missing from a plan unsaid
 */
export const read_changesets = async (
	fs_paths: Pick<FsPaths, 'open_dir_path'>,
	repo: LocalRepo,
	log?: Logger
): Promise<Array<ChangesetInfo>> => {
	const opened = await open_changesets(fs_paths, repo);
	if (opened === null) return [];
	const changesets: Array<ChangesetInfo> = [];
	for (const filename of opened.filenames) {
		const changeset = parse_changeset_content(await opened.dir.read_text(filename), filename);
		if (changeset) {
			changesets.push(changeset);
		} else {
			log?.warn(`  Invalid changeset format in ${posix_join(opened.dir.path, filename)}`);
		}
	}
	return changesets;
};

/**
 * Determines the bump type for a package from its changesets.
 *
 * When multiple changesets exist for the same package, returns the highest
 * bump type (major > minor > patch) to ensure the most significant change
 * is reflected in the version bump.
 *
 * @returns the highest bump type, or null if package has no changesets
 */
export const determine_bump_from_changesets = (
	changesets: Array<ChangesetInfo>,
	package_name: string
): BumpType | null => {
	let highest_bump: BumpType | null = null;

	for (const changeset of changesets) {
		for (const pkg of changeset.packages) {
			if (pkg.name === package_name) {
				if (!highest_bump || compare_bump_types(pkg.bump_type, highest_bump) > 0) {
					highest_bump = pkg.bump_type;
				}
			}
		}
	}

	return highest_bump;
};

/**
 * Checks if a repo has any changeset files (excluding README.md).
 *
 * Used by the publishing plan to determine which packages need to be
 * published. Returns false if `.changeset` directory doesn't exist
 * or contains only `README.md`.
 *
 * @returns true if repo has unpublished changesets
 * @throws `FsError` - if the directory can't be opened or listed
 */
export const has_changesets = async (
	fs_paths: Pick<FsPaths, 'open_dir_path'>,
	repo: LocalRepo
): Promise<boolean> => {
	const opened = await open_changesets(fs_paths, repo);
	return opened !== null && opened.filenames.length > 0;
};

/**
 * Predicts the next version by analyzing all changesets in a repo.
 *
 * Reads all changesets, determines the highest bump type for the package,
 * and calculates the next version. Returns null if no changesets found.
 *
 * Critical for dry-run mode accuracy - allows simulating publishes without
 * actually running `gro publish` which consumes changesets.
 *
 * @returns predicted version and bump type, or null if no changesets
 */
export const predict_next_version = async (
	fs_paths: Pick<FsPaths, 'open_dir_path'>,
	repo: LocalRepo,
	log?: Logger
): Promise<{ version: string; bump_type: BumpType } | null> => {
	const changesets = await read_changesets(fs_paths, repo, log);
	if (changesets.length === 0) {
		return null;
	}

	const bump_type = determine_bump_from_changesets(changesets, repo.package_json.name);
	if (!bump_type) {
		return null;
	}

	const current_version = repo.package_json.version || '0.0.0';
	const next_version = calculate_next_version(current_version, bump_type);

	log?.debug(
		`  Predicted ${repo.package_json.name}: ${current_version} → ${next_version} (${bump_type})`
	);

	return {
		version: next_version,
		bump_type
	};
};
