import { assert, describe, test } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	deserialize_cache,
	fetch_value,
	type FetchValueCacheItem
} from '@fuzdev/fuz_util/fetch.ts';
import { fs } from '@fuzdev/gro/fs.ts';
import { create_fs_paths } from '@fuzdev/gro/fs_paths.ts';

import { create_fs_fetch_value_cache, type FetchCache } from '#lib/fs_fetch_value_cache.ts';

const fs_paths = create_fs_paths(fs);

const create_item = (key: string, value: unknown = key): FetchValueCacheItem => ({
	key,
	url: 'https://example.com/' + key,
	value,
	etag: '"e"',
	last_modified: null
});

/** Runs `fn` with a loader of the same cache file, and a reader of the keys the file holds. */
const with_cache_file = async (
	fn: (load: () => Promise<FetchCache>, read_keys: () => Promise<Array<string>>) => Promise<void>
): Promise<void> => {
	const dir = await mkdtemp(join(tmpdir(), 'fs_fetch_value_cache_test_'));
	try {
		await fn(
			() => create_fs_fetch_value_cache(fs_paths, 'c', dir),
			async () => [...deserialize_cache(await readFile(join(dir, 'c.json'), 'utf8')).keys()]
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
};

/** Saves a cache file that holds `keys`. */
const seed = async (load: () => Promise<FetchCache>, keys: Array<string>): Promise<void> => {
	const cache = await load();
	for (const key of keys) cache.data.set(key, create_item(key));
	assert.isTrue(await cache.save());
};

describe('create_fs_fetch_value_cache', () => {
	test('save drops the entries that were neither read nor written', async () => {
		await with_cache_file(async (load, read_keys) => {
			await seed(load, ['read', 'written', 'untouched']);
			const cache = await load();
			assert.strictEqual(cache.data.get('read')?.value, 'read');
			cache.data.set('written', create_item('written', 'new'));
			cache.data.set('added', create_item('added'));
			assert.isTrue(await cache.save());
			assert.deepEqual(await read_keys(), ['read', 'written', 'added']);
			assert.strictEqual((await load()).data.get('written')?.value, 'new');
		});
	});

	test('a new token leaves no entries of the old one', async () => {
		await with_cache_file(async (load, read_keys) => {
			const run = async (token: string): Promise<Array<string>> => {
				const cache = await load();
				const fetched = await fetch_value('https://example.com/a', {
					token,
					cache: cache.data,
					fetch: async () => Response.json(1, { headers: { etag: '"e"' } })
				});
				assert.ok(fetched.ok);
				await cache.save();
				return read_keys();
			};
			const before = await run('old');
			const after = await run('new');
			assert.lengthOf(before, 1);
			assert.lengthOf(after, 1);
			assert.notDeepEqual(after, before);
		});
	});

	test('save writes nothing when every entry was read and none changed', async () => {
		await with_cache_file(async (load, read_keys) => {
			await seed(load, ['a', 'b']);
			const cache = await load();
			cache.data.get('a');
			cache.data.get('b');
			assert.isFalse(await cache.save());
			assert.deepEqual(await read_keys(), ['a', 'b']);
		});
	});

	test('an entry read after one save is in the next', async () => {
		await with_cache_file(async (load, read_keys) => {
			await seed(load, ['a', 'b']);
			const cache = await load();
			cache.data.get('a');
			assert.isTrue(await cache.save());
			assert.deepEqual(await read_keys(), ['a']);
			cache.data.get('b');
			assert.isTrue(await cache.save());
			assert.deepEqual(await read_keys(), ['a', 'b']);
			assert.isFalse(await cache.save());
		});
	});
});
