/**
 * The gitops config: which repos a project's dashboard renders (`gitops_sync`), as a flat
 * list of `repos.toml` registry keys. The other gitops tasks take no list: they work over
 * every owned repo in the registry.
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

/**
 * What a project's `gitops.config.ts` exports. `parse_gitops_config` also refuses a key that's
 * repeated or contains a `/`, which this schema doesn't.
 */
export const GitopsConfig = s.object({
	repos: meta(s.array(s.pipe(s.string, s.min_length(1))), {
		description: 'repos.toml registry keys of owned repos, in the order the dashboard lists them'
	})
});
export type GitopsConfig = s.Infer<typeof GitopsConfig>;

/**
 * The private repos a public host package must not publish, empty when the host is private.
 * `gitops_sync` writes every configured repo's metadata into the host's generated
 * `repos.json`, which is a public site's data when the host is public, so a private repo in
 * its config would leak.
 *
 * @param entries - the configured repos' registry entries
 * @param host_is_private - whether the host's `package.json` sets `private: true`
 */
export const gitops_config_leaked_private_repos = (
	entries: ReadonlyArray<ReposEntryStatus>,
	host_is_private: boolean
): Array<ReposEntryStatus> =>
	host_is_private ? [] : entries.filter((e) => e.visibility === 'private');

/**
 * Validates a config (`GitopsConfig`), without looking its keys up in the registry.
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
