/**
 * Utilities for loading in-memory fixture data as LocalRepo objects.
 */

import type { LocalRepo } from '#lib/local_repo.ts';
import { create_mock_repos_entry } from '../test_helpers.ts';
import { basic_publishing } from './repo_fixtures/basic_publishing.ts';
import { deep_cascade } from './repo_fixtures/deep_cascade.ts';
import { circular_dev_deps } from './repo_fixtures/circular_dev_deps.ts';
import { three_way_dev_cycle } from './repo_fixtures/three_way_dev_cycle.ts';
import { private_packages } from './repo_fixtures/private_packages.ts';
import { major_bumps } from './repo_fixtures/major_bumps.ts';
import { peer_deps_only } from './repo_fixtures/peer_deps_only.ts';
import { circular_prod_deps_error } from './repo_fixtures/circular_prod_deps_error.ts';
import { isolated_packages } from './repo_fixtures/isolated_packages.ts';
import { multiple_dep_types } from './repo_fixtures/multiple_dep_types.ts';
import type { RepoFixtureSet, RepoFixtureData } from './repo_fixture_types.ts';

/** Every fixture set. A new one is added here, and each suite over the fixtures runs it. */
export const REPO_FIXTURES: Array<RepoFixtureSet> = [
	basic_publishing,
	deep_cascade,
	circular_dev_deps,
	three_way_dev_cycle,
	private_packages,
	major_bumps,
	peer_deps_only,
	circular_prod_deps_error,
	isolated_packages,
	multiple_dep_types
];

/**
 * Convert fixture data to LocalRepo objects that can be used with publishing functions.
 */
export const fixture_to_local_repos = (fixture: RepoFixtureSet): Array<LocalRepo> => {
	return fixture.repos.map((repo_data) => fixture_repo_to_local_repo(repo_data));
};

/**
 * Convert a single fixture repo to a LocalRepo object.
 */
export const fixture_repo_to_local_repo = (repo_data: RepoFixtureData): LocalRepo => {
	const { repo_name, repo_url, package_json } = repo_data;

	const local_repo: LocalRepo = {
		kind: 'npm',
		package_json,
		repo_dir: `/fixtures/${repo_name}`, // Fake path - not used in tests
		entry: create_mock_repos_entry({ key: repo_name, url: repo_url })
	};

	// Add dependency maps if present
	if (package_json.dependencies) {
		local_repo.dependencies = new Map(Object.entries(package_json.dependencies));
	}
	if (package_json.devDependencies) {
		local_repo.dev_dependencies = new Map(Object.entries(package_json.devDependencies));
	}
	if (package_json.peerDependencies) {
		local_repo.peer_dependencies = new Map(Object.entries(package_json.peerDependencies));
	}

	return local_repo;
};
