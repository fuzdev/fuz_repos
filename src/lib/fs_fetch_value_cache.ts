import { posix_dirname, posix_join } from '@fuzdev/fuz_util/path.ts';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';
import { create_paths } from '@fuzdev/gro/paths.ts';
import { format_file } from '@fuzdev/gro/format_file.ts';
import {
	deserialize_cache,
	serialize_cache,
	type FetchValueCache
} from '@fuzdev/fuz_util/fetch.ts';

import { read_path_if_exists, write_path } from './fs_path_helpers.ts';

// TODO upstream to Gro probably, and rename/redesign?

export interface FetchCache {
	name: string;
	data: FetchValueCache; // TODO probably expose an API for this instead of passing the map directly
	/**
	 * @returns true if anything changed, false if no-op
	 */
	save: () => Promise<boolean>;
}

/**
 * Creates file-system backed cache for `fuz_util`'s `fetch.js` API responses.
 *
 * Cache invalidation strategy: If cache file can't be read or parsed, entire
 * cache is cleared (delete file) and starts fresh. This handles format changes.
 *
 * Uses `structuredClone` to track changes - only writes to disk if data modified.
 * Formatted with gro's `format_file` before writing for version control friendliness.
 *
 * @param fs_paths - opens the cache file
 * @param name - cache filename (without .json extension)
 * @param dir - cache directory (defaults to `.gro/build/fetch/`)
 * @returns cache object with Map-based data and `save()` method
 */
export const create_fs_fetch_value_cache = async (
	fs_paths: Pick<FsPaths, 'open_path' | 'project'>,
	name: string,
	dir = posix_join(create_paths(fs_paths.project.path).build, 'fetch')
): Promise<FetchCache> => {
	const data_path = posix_join(dir, name + '.json');
	let data: FetchValueCache;
	const cached = await read_path_if_exists(fs_paths, data_path);
	if (cached !== null) {
		try {
			data = deserialize_cache(cached); // TODO pass schema to parse so failures invalidate the cache
		} catch (_err) {
			// something went wrong, maybe the data format changed, so clear the cache
			data = new Map();
			const opened = await fs_paths.open_path(data_path);
			await opened.dir.remove(opened.path);
		}
	} else {
		data = new Map();
	}
	const initial = structuredClone(data);
	return {
		name,
		data,
		save: async () => {
			if (deep_equal_maps(initial, data)) {
				return false; // no changes to save
			}
			const opened = await fs_paths.open_path(posix_dirname(data_path));
			if (opened.path) await opened.dir.mkdir(opened.path, { recursive: true });
			await write_path(fs_paths, data_path, format_file(serialize_cache(data), { lang: 'json' }));
			return true;
		}
	};
};

// TODO this is quick and dirty, but fine because it's only expected to be called during development
const deep_equal_maps = (a: Map<unknown, unknown>, b: Map<unknown, unknown>): boolean => {
	if (a.size !== b.size) {
		return false;
	}
	for (const [key, value] of a) {
		if (!b.has(key) || JSON.stringify(b.get(key)) !== JSON.stringify(value)) {
			return false;
		}
	}
	return true;
};
