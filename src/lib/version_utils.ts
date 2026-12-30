// TODO: candidate for extraction to `@fuzdev/fuz_util`

export type BumpType = 'major' | 'minor' | 'patch';

export const is_wildcard = (version: string): boolean => {
	return version === '*';
};

/**
 * A range without its leading operator (`^`, `~`, `>=`, `<=`, `>`, `<`, or `=`) and any whitespace
 * before it, the rest as is.
 */
export const strip_version_prefix = (version: string): string => {
	return version.replace(/^\s*(>=|<=|>|<|=|\^|~)/, '');
};

/** The leading operator `strip_version_prefix` removes, or `''` with none. */
export const get_version_prefix = (version: string): string => {
	const match = /^\s*(>=|<=|>|<|=|\^|~)/.exec(version);
	return match ? match[1]! : '';
};

/**
 * A range's base version, for comparing with another: `^1.2.3` gives `1.2.3`, and `*` stays `*`.
 * A compound range keeps the rest, so `>=1.0.0 <2` gives `1.0.0 <2`.
 */
export const normalize_version_for_comparison = (version: string): string => {
	// Handle wildcards
	if (is_wildcard(version)) return version;

	// npm allows a space on either side of the operator
	return strip_version_prefix(version).trim();
};

/**
 * Whether a dependency range must move to name `new_version`. A wildcard always does, and so
 * does a range whose base version is older. A range already naming it, or a newer version (one
 * staged ahead of a publish), doesn't, so a rewrite never moves it backward.
 *
 * When either version isn't `x.y.z`, as in a prerelease or a compound range, the range moves
 * whenever they differ, backward included. A protocol range (`file:`, `workspace:`, `npm:`)
 * never moves, and neither does an exact pin (`is_exact_pin`): whoever pinned it moves it.
 *
 * @example
 * ```ts
 * needs_update('^0.54.0', '0.55.0') // => true
 * needs_update('>=0.56.0', '0.55.0') // => false
 * needs_update('0.54.0', '0.55.0') // => false
 * ```
 */
export const needs_update = (current: string, new_version: string): boolean => {
	// a protocol range (`file:`, `workspace:`, `npm:` alias) names no registry version to move
	if (current.includes(':')) return false;
	if (is_wildcard(current)) return true;
	if (is_exact_pin(current)) return false;
	const base = normalize_version_for_comparison(current);
	const next = normalize_version_for_comparison(new_version);
	if (base === next) return false;
	const order = compare_versions(base, next);
	return order === null || order < 0;
};

const VERSION_REGEX = /^(\d+)\.(\d+)\.(\d+)$/;

const EXACT_PIN_REGEX = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Whether a dependency range is an exact pin: one whole version with no operator, like `1.2.3`
 * or `1.2.3-beta.1`. A pin says the dependency is upgraded by hand, so a release never moves
 * it. `=1.2.3`, `1.x`, and `1.2` aren't pins.
 */
export const is_exact_pin = (range: string): boolean => EXACT_PIN_REGEX.test(range.trim());

/**
 * Compares two `x.y.z` versions.
 *
 * @returns negative when `a` is older, positive when newer, `0` when equal, or `null` when either
 * isn't `x.y.z`
 */
export const compare_versions = (a: string, b: string): number | null => {
	const pa = VERSION_REGEX.exec(a);
	const pb = VERSION_REGEX.exec(b);
	if (!pa || !pb) return null;
	for (let i = 1; i <= 3; i++) {
		const diff = Number(pa[i]) - Number(pb[i]);
		if (diff !== 0) return diff;
	}
	return 0;
};

/**
 * The bump a dependency range's move to `new_version` amounts to, and whether it's breaking. It's
 * measured from the range's base version, so a range lagging behind its dependency's last release
 * counts what it skips.
 *
 * @example
 * ```ts
 * to_range_update_bump('^0.54.0', '0.55.1') // => {bump_type: 'minor', breaking: true}
 * ```
 * @returns the bump, or `null` when `new_version` or the range's base isn't `x.y.z` (a wildcard, a
 * compound range)
 */
export const to_range_update_bump = (
	current: string,
	new_version: string
): { bump_type: BumpType; breaking: boolean } | null => {
	const base = normalize_version_for_comparison(current);
	if (!VERSION_REGEX.test(base) || !VERSION_REGEX.test(new_version)) return null;
	const bump_type = detect_bump_type(base, new_version);
	return { bump_type, breaking: is_breaking_change(base, bump_type) };
};

/**
 * The prefix a rewritten range takes: the current range's own when it has one, `^` for a wildcard
 * whatever the default, else `default_strategy`.
 */
export const get_update_prefix = (
	current_version: string,
	default_strategy: '^' | '~' | '' | '>=' = '^'
): string => {
	// Use caret for wildcard replacements
	if (is_wildcard(current_version)) {
		return '^';
	}

	// Preserve existing prefix if present
	const existing_prefix = get_version_prefix(current_version);
	if (existing_prefix) {
		return existing_prefix;
	}

	return default_strategy;
};

/**
 * How a rewritten range is prefixed when the current one has no leading operator, as in `1.x`.
 * An existing prefix is kept, a wildcard (`*`) takes `^` whatever the strategy, and an exact
 * pin like `1.2.3` is never rewritten (`needs_update`).
 */
export type VersionStrategy = 'exact' | 'caret' | 'tilde' | 'gte';

export const to_version_strategy_prefix = (strategy: VersionStrategy): '' | '^' | '~' | '>=' =>
	strategy === 'exact' ? '' : strategy === 'caret' ? '^' : strategy === 'gte' ? '>=' : '~';

/**
 * The range a dependency entry is rewritten to when `version` publishes, prefixed as
 * `get_update_prefix` says.
 *
 * Only the prefix is kept: a compound range loses the rest, `>=1.0.0 <2` becoming `>=1.1.0` for
 * `1.1.0`.
 *
 * @example
 * ```ts
 * to_updated_range('>=0.78.0', '0.79.0') // => '>=0.79.0'
 * ```
 */
export const to_updated_range = (
	current: string,
	version: string,
	strategy: VersionStrategy = 'caret'
): string => get_update_prefix(current, to_version_strategy_prefix(strategy)) + version;

/** Whether a bump is breaking: a minor or major one from a version before 1.0, else a major one. */
export const is_breaking_change = (old_version: string, bump_type: BumpType): boolean => {
	const [major] = old_version.split('.').map(Number);
	const is_pre_1_0 = major === 0;

	if (is_pre_1_0) {
		// In 0.x.x, minor bumps are breaking changes
		return bump_type === 'minor' || bump_type === 'major';
	} else {
		// In 1.x.x+, only major bumps are breaking
		return bump_type === 'major';
	}
};

/**
 * The bump a package must take when one of its prod/peer dependencies updates: `patch`, or when an
 * update is breaking, `minor` before 1.0 and `major` from then on.
 *
 * @param current_version - the version of the package itself, not of the dependency
 */
export const required_bump_for_dependency_update = (
	current_version: string,
	has_breaking_deps: boolean
): BumpType => {
	const [major] = current_version.split('.').map(Number);
	const is_pre_1_0 = major === 0;
	if (has_breaking_deps) {
		return is_pre_1_0 ? 'minor' : 'major';
	}
	return 'patch';
};

/**
 * The bump that leads from an older `x.y.z` version to a newer one: its first part that grew. Equal
 * versions read as `patch`. A downgrade isn't detected: `2.0.0` to `1.5.0` reads as `minor`.
 */
export const detect_bump_type = (old_version: string, new_version: string): BumpType => {
	const old_parts = old_version.split('.').map(Number);
	const new_parts = new_version.split('.').map(Number);

	if (new_parts[0]! > old_parts[0]!) return 'major';
	if (new_parts[1]! > old_parts[1]!) return 'minor';
	return 'patch';
};

/** Compares bump types. Returns positive if a > b, negative if a < b, 0 if equal. */
export const compare_bump_types = (a: BumpType, b: BumpType): number => {
	const order: Record<BumpType, number> = {
		major: 3,
		minor: 2,
		patch: 1
	};
	return order[a] - order[b];
};

/**
 * The version a bump leads to from an `x.y.z` one.
 *
 * @throws Error if `current_version` isn't `x.y.z`, a prerelease included
 */
export const calculate_next_version = (current_version: string, bump_type: BumpType): string => {
	if (!VERSION_REGEX.test(current_version)) {
		throw new Error(`Invalid version format: ${current_version}`);
	}

	const [major, minor, patch] = current_version.split('.').map(Number);

	switch (bump_type) {
		case 'major':
			return `${major! + 1}.0.0`;
		case 'minor':
			return `${major!}.${minor! + 1}.0`;
		case 'patch':
			return `${major!}.${minor!}.${patch! + 1}`;
		default:
			throw new Error(`Invalid bump type: ${bump_type}`);
	}
};
