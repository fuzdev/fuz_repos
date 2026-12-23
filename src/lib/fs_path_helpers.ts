/**
 * Reads and writes single files by path through gro's `FsPaths`, which follows
 * a file that's a symlink out of its directory, as a handle on the directory wouldn't.
 *
 * @module
 */

import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';

/**
 * Reads a file as UTF-8.
 *
 * @param path - absolute, or relative to the project
 * @returns the contents, or `null` when nothing is at `path`
 * @throws `FsError` - gro's, if it can't be read for another reason, such as a file in place of a
 * directory
 */
export const read_path_if_exists = async (
	fs_paths: Pick<FsPaths, 'open_path'>,
	path: string
): Promise<string | null> => {
	const opened = await fs_paths.open_path(path);
	return opened.dir.read_text_if_exists(opened.path);
};

/**
 * Writes a file, replacing what's there.
 *
 * @param path - absolute, or relative to the project
 * @throws `FsError` - gro's, if it can't be written, its directory missing included
 */
export const write_path = async (
	fs_paths: Pick<FsPaths, 'open_path'>,
	path: string,
	contents: string
): Promise<void> => {
	const opened = await fs_paths.open_path(path);
	await opened.dir.write(opened.path, contents);
};
