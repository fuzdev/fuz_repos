/**
 * The gitops config: which repos a project's gitops tasks work over, as a flat
 * list of `repos.toml` registry keys.
 *
 * Every other fact about a repo — its dir, URL, branch, visibility, `ci`, and
 * `archived` — comes from the registry, through `repos status --json`, so the
 * config declares nothing that could drift from it.
 *
 * @module
 */

import * as s from '@fuzdev/fuz_schema/schema.ts';
import { meta } from '@fuzdev/fuz_schema/meta.ts';

import type { ReposEntryStatus } from './repos_status.ts';

/** A project's gitops config. */
export const GitopsConfig = s.object({
	repos: meta(s.array(s.pipe(s.string, s.min_length(1))), {
		description: 'repos.toml registry keys of owned repos, in the order tasks list them'
	})
});
export type GitopsConfig = s.Infer<typeof GitopsConfig>;

/**
 * The private repos a public host package must not publish. `gitops_sync` writes
 * every configured repo's GitHub metadata into the host project's generated
 * `repos.json` — a public site's data when the host package is public — so a
 * private repo in that config would leak. Empty when the host is private.
 *
 * @param entries - the configured repos' registry entries
 * @param host_is_private - whether the host `package.json` sets `private: true`
 */
export const gitops_config_leaked_private_repos = (
	entries: ReadonlyArray<ReposEntryStatus>,
	host_is_private: boolean
): Array<ReposEntryStatus> =>
	host_is_private ? [] : entries.filter((e) => e.visibility === 'private');

/**
 * Validates a config: registry keys, each listed once.
 *
 * @throws {Error} saying what's wrong with it
 */
export const parse_gitops_config = (raw: unknown): GitopsConfig => {
	const parsed = s.parse(GitopsConfig, raw);
	if (!parsed.ok) {
		const hint =
			"\n  `repos` lists repos.toml registry keys; a repo's url, dir, branch, visibility, ci, and archived come from the registry";
		throw Error(
			`Invalid gitops config:\n  ${parsed.issues.map(s.format_issue).join('\n  ')}${hint}`
		);
	}
	const config = parsed.value;
	const problems: Array<string> = [];
	const seen: Set<string> = new Set();
	for (const key of config.repos) {
		if (key.includes('/')) {
			problems.push(`\`${key}\` isn't a registry key — list repos by their repos.toml key`);
		} else if (seen.has(key)) {
			problems.push(`\`${key}\` is listed more than once`);
		}
		seen.add(key);
	}
	if (problems.length) {
		throw Error(`Invalid gitops config:\n  ${problems.join('\n  ')}`);
	}
	return config;
};
