import type { Logger } from '@fuzdev/fuz_util/log.ts';
import { st } from '@fuzdev/fuz_util/print.ts';

/**
 * What the registry shows for one package version:
 *
 * - `listed`: the version is there
 * - `unlisted`: the package is there without the version, which is still propagating or was never
 *   published
 * - `unknown`: the package isn't there. It was never published, it's a first publish still
 *   propagating, or it's restricted and npm isn't logged in to read it
 */
export type RegistryVersion = 'listed' | 'unlisted' | 'unknown';

export interface WaitOptions {
	log?: Logger;
	/**
	 * How many times to ask the registry. With the default delays, the default runs out after about
	 * 22 minutes, so a longer `timeout` needs more, or `Infinity`.
	 * @default 30
	 */
	max_attempts?: number;
	/**
	 * Milliseconds before the second attempt. Each later delay is 1.5 times the last, and every
	 * delay takes up to 10% of jitter.
	 * @default 1000
	 */
	initial_delay?: number;
	/**
	 * The most milliseconds between attempts.
	 * @default 60_000
	 */
	max_delay?: number;
	/**
	 * Milliseconds to wait in all. It's checked before each attempt, so a wait can overrun it by
	 * one delay and one attempt.
	 * @default 300_000
	 */
	timeout?: number;
}

/**
 * The side effects of the registry checks — running npm, sleeping, and reading
 * the clock — injected so tests drive them with plain objects.
 */
export interface NpmRegistryDeps {
	/**
	 * Runs `npm` with `args` and resolves to its stdout, whatever its exit code. A throw reads as
	 * the version not being there.
	 */
	run_npm: (args: Array<string>) => Promise<string>;
	/** Sleeps for `ms` milliseconds. */
	wait: (ms: number) => Promise<void>;
	/** The current time in milliseconds, as `Date.now`. */
	now: () => number;
}

/**
 * Checks whether `pkg@version` is on the npm registry, by `npm view`.
 *
 * @returns `true` when the registry reports that exact version, `false` when it doesn't or npm
 * fails, an outage included
 */
export const check_package_available = async (
	pkg: string,
	version: string,
	options: { log?: Logger },
	deps: NpmRegistryDeps
): Promise<boolean> => {
	const { log } = options;
	try {
		// npm's config can set `json`, which prints the version as JSON
		const stdout = await deps.run_npm(['view', `${pkg}@${version}`, 'version', '--no-json']);
		return stdout.trim() === version;
	} catch (error) {
		log?.debug(`Failed to check ${pkg}@${version}: ${error}`);
		return false;
	}
};

/**
 * Waits for a package version to show on the npm registry, polling with exponential backoff and
 * jitter. An outage reads as the version not being there yet.
 *
 * @throws Error if the timeout or the attempts run out
 */
export const wait_for_package = async (
	pkg: string,
	version: string,
	options: WaitOptions,
	deps: NpmRegistryDeps
): Promise<void> => {
	const {
		log,
		max_attempts = 30,
		initial_delay = 1000,
		max_delay = 60000,
		timeout = 300000 // 5 minutes default
	} = options;

	const start_time = deps.now();
	let attempt = 0;
	let delay = initial_delay;

	while (attempt < max_attempts) {
		attempt++;

		if (deps.now() - start_time > timeout) {
			throw new Error(`Timeout waiting for ${pkg}@${version} after ${timeout}ms`);
		}

		if (await check_package_available(pkg, version, { log }, deps)) {
			log?.info(st('green', `    ✓ ${pkg}@${version} is now available on NPM`));
			return;
		}

		// Log progress occasionally
		if (attempt % 5 === 0) {
			const of_max = max_attempts === Infinity ? '' : `/${max_attempts}`;
			log?.info(st('dim', `    Still waiting... (attempt ${attempt}${of_max})`));
		}

		// Wait with exponential backoff + jitter
		const jitter = Math.random() * delay * 0.1; // 10% jitter
		const actual_delay = Math.min(delay + jitter, max_delay);
		await deps.wait(actual_delay);

		// Exponential backoff
		delay = Math.min(delay * 1.5, max_delay);
	}

	throw new Error(`${pkg}@${version} not available after ${max_attempts} attempts`);
};
