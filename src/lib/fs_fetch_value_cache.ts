import { posix_dirname, posix_join } from '@fuzdev/fuz_util/path.ts';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';
import { create_paths } from '@fuzdev/gro/paths.ts';
import { format_file } from '@fuzdev/gro/format_file.ts';
import {
	deserialize_cache,
	serialize_cache,
	type FetchValueCache,
	type FetchValueCacheItem
} from '@fuzdev/fuz_util/fetch.ts';

import { read_path_if_exists, write_path } from './fs_path_helpers.ts';

// TODO upstream to Gro probably, and rename/redesign?

/** A `fetch_value` cache loaded from disk, whose changes `save` writes back. */
export interface FetchCache {
	name: string;
	data: FetchValueCache; // TODO probably expose an API for this instead of passing the map directly
	/**
	 * Writes the entries of `data` that were read with `get` or written with `set` since the load,
	 * and drops the rest from the file, though not from `data`. Creates the file's directory.
	 *
	 * Resolves to whether it wrote, `false` when those entries are the same as last loaded or saved.
	 */
	save: () => Promise<boolean>;
}

/**
 * Loads a cache for fuz_util's `fetch_value` from `<dir>/<name>.json`, empty when there's no
 * file. A file that doesn't parse is deleted, and the cache starts empty.
 *
 * @param name - the cache's filename, without the `.json`
 * @param dir - absolute, or relative to the project (defaults to `.gro/fetch` in the project)
 */
export const create_fs_fetch_value_cache = async (
	fs_paths: Pick<FsPaths, 'open_path' | 'project'>,
	name: string,
	dir = posix_join(create_paths(fs_paths.project.path).build, 'fetch')
): Promise<FetchCache> => {
	const data_path = posix_join(dir, name + '.json');
	let loaded: FetchValueCache;
	const cached = await read_path_if_exists(fs_paths, data_path);
	if (cached !== null) {
		try {
			loaded = deserialize_cache(cached); // TODO pass schema to parse so failures invalidate the cache
		} catch (_err) {
			// something went wrong, maybe the data format changed, so clear the cache
			loaded = new Map();
			const opened = await fs_paths.open_path(data_path);
			await opened.dir.remove(opened.path);
		}
	} else {
		loaded = new Map();
	}
	const data = new UsedMap(loaded);
	let saved = serialize_cache(loaded);
	return {
		name,
		data,
		save: async () => {
			const used: FetchValueCache = new Map([...data].filter(([key]) => data.used_keys.has(key)));
			const serialized = serialize_cache(used);
			if (serialized === saved) {
				return false; // no changes to save
			}
			const opened = await fs_paths.open_path(posix_dirname(data_path));
			if (opened.path) await opened.dir.mkdir(opened.path, { recursive: true });
			await write_path(fs_paths, data_path, format_file(serialized, { lang: 'json' }));
			saved = serialized;
			return true;
		}
	};
};

/** A copy of a cache that records the keys passed to `get` and `set` after it's made. */
class UsedMap extends Map<string, FetchValueCacheItem> {
	readonly used_keys: Set<string> = new Set();

	constructor(entries: FetchValueCache) {
		super(); // given the entries, it would call `set` before `used_keys` exists
		for (const [key, item] of entries) super.set(key, item);
	}

	override get(key: string): FetchValueCacheItem | undefined {
		this.used_keys.add(key);
		return super.get(key);
	}

	override set(key: string, item: FetchValueCacheItem): this {
		this.used_keys.add(key);
		return super.set(key, item);
	}
}
