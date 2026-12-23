/**
 * Changeset parsing and version prediction from `.changeset/*.md` files. The changesets a release
 * writes for dependency updates are `changeset_generator.ts`'s.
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
	/** The file's name in `.changeset/`, extension included. */
	filename: string;
	packages: Array<{ name: string; bump_type: BumpType }>;
	summary: string;
}

/**
 * Parses a changeset file's contents, in this format:
 *
 * ```
 * ---
 * "package-name": patch
 * "@scope/package": minor
 * ---
 *
 * Summary of changes
 * ```
 *
 * Package names must be quoted, though the YAML of a changeset doesn't require it. A YAML comment
 * can follow the bump. A frontmatter line in any other form is skipped, one with a `none` bump
 * included.
 *
 * @param filename - becomes the result's `filename`
 * @returns `null` when no line names a package, or the `---` markers aren't there as shown
 */
export const parse_changeset_content = (
	content: string,
	filename = 'changeset.md'
): ChangesetInfo | null => {
	// Match frontmatter between --- markers
	const frontmatter_match = /^---\s*\n([\s\S]*?)\n---\s*(?:\n([\s\S]*)|$)/.exec(content);
	if (!frontmatter_match) {
		return null;
	}

	const frontmatter = frontmatter_match[1]!;
	const summary = frontmatter_match[2]?.trim() ?? ''; // the file can end at the closing marker

	// Parse package entries
	const packages: Array<{ name: string; bump_type: BumpType }> = [];

	// Match lines like: "package-name": patch
	// or: '@scope/package': minor
	// Allow leading whitespace, and a YAML comment after the bump
	const package_regex = /^\s*["']([^"']+)["']\s*:\s*(major|minor|patch)(?:[ \t]+#.*)?\s*$/gm;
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
 * @throws `FsError` - gro's, if the directory can't be opened or listed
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
 * @throws `FsError` - gro's, if the directory or a changeset can't be read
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

/** The largest bump the changesets give a package, or `null` when none names it. */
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
 * Whether a repo has any changeset files, `README.md` aside. A file counts even when it doesn't
 * parse or names another package. `false` when the repo has no `.changeset/`.
 *
 * @throws `FsError` - gro's, if the directory can't be opened or listed
 */
export const has_changesets = async (
	fs_paths: Pick<FsPaths, 'open_dir_path'>,
	repo: LocalRepo
): Promise<boolean> => {
	const opened = await open_changesets(fs_paths, repo);
	return opened !== null && opened.filenames.length > 0;
};

/**
 * Predicts the version a repo's changesets lead to, by the largest bump they give its package. A
 * repo with no version counts as `0.0.0`.
 *
 * @returns `null` when none of the changesets that parse names the repo's package
 * @throws `FsError` - gro's, if the directory or a changeset can't be read
 * @throws Error if there's a bump and the current version isn't `x.y.z`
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
