/**
 * Loads local repos with the library metadata the dashboard renders. It's apart
 * from `local_repo.ts` because gro's analysis loads svelte-docinfo, which only
 * `gitops_sync` needs.
 *
 * @module
 */

import { library_json_from_modules, type LibraryJson } from '@fuzdev/fuz_util/library_json.ts';
import type { Logger } from '@fuzdev/fuz_util/log.ts';
import { repo_url_parse } from '@fuzdev/fuz_util/package_helpers.ts';
import { library_load_from_repo, type LibraryLoadDeps } from '@fuzdev/gro/library_load.ts';

import {
	local_repo_load,
	repo_is_npm,
	to_local_repo_load_error,
	type LocalRepo,
	type LocalRepoPath
} from './local_repo.ts';

/**
 * A `LocalRepo` with its library metadata, which carries an npm repo's modules.
 * A `cargo` repo never has modules.
 */
export interface LocalRepoWithLibrary extends LocalRepo {
	library_json: LibraryJson;
}

/**
 * Loads a resolved repo (`local_repo_load`) with its library metadata. An npm repo's
 * comes from gro's `library_load_from_repo`, the svelte-docinfo analysis, cached at
 * `.gro/library.json` in the repo at a clean commit.
 *
 * @throws {TaskError} if the `package.json` or the analysis fails, or the `package.json` has no `repository` URL, which the dashboard links to
 */
export const local_repo_load_with_library = async (
	deps: LibraryLoadDeps,
	local_repo_path: LocalRepoPath,
	log?: Logger
): Promise<LocalRepoWithLibrary> => {
	const local_repo = await local_repo_load(deps.fs_paths, local_repo_path);
	if (!repo_is_npm(local_repo)) {
		return { ...local_repo, library_json: library_json_from_modules(local_repo.package_json, []) };
	}
	try {
		if (repo_url_parse(local_repo.package_json.repository) === null) {
			throw Error('the `package.json` has no `repository` URL, which the dashboard links to');
		}
		const { library_json } = await library_load_from_repo(deps, local_repo.repo_dir, { log });
		return { ...local_repo, library_json };
	} catch (err) {
		throw to_local_repo_load_error(local_repo_path, err);
	}
};
