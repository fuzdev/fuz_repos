import { assert, describe, test } from 'vitest';

import {
	is_wildcard,
	strip_version_prefix,
	get_version_prefix,
	normalize_version_for_comparison,
	is_exact_pin,
	needs_update,
	compare_versions,
	to_range_update_bump,
	get_update_prefix,
	is_breaking_change,
	detect_bump_type,
	required_bump_for_dependency_update,
	to_updated_range
} from '#lib/version_utils.ts';

describe('version_utils', () => {
	describe('to_updated_range', () => {
		test('keeps an existing prefix', () => {
			assert.strictEqual(to_updated_range('>=0.78.0', '0.79.0'), '>=0.79.0');
			assert.strictEqual(to_updated_range('^0.78.0', '0.79.0', 'exact'), '^0.79.0');
			assert.strictEqual(to_updated_range('~1.2.0', '1.3.0', 'gte'), '~1.3.0');
		});

		test("gives an unprefixed range the strategy's prefix, caret by default", () => {
			assert.strictEqual(to_updated_range('1.0.0', '1.1.0'), '^1.1.0');
			assert.strictEqual(to_updated_range('1.0.0', '1.1.0', 'exact'), '1.1.0');
			assert.strictEqual(to_updated_range('1.0.0', '1.1.0', 'tilde'), '~1.1.0');
			assert.strictEqual(to_updated_range('1.0.0', '1.1.0', 'gte'), '>=1.1.0');
		});

		test('keeps an operator with a space before it', () => {
			assert.strictEqual(to_updated_range(' ~1.0.0', '1.1.0'), '~1.1.0');
			assert.strictEqual(to_updated_range(' >=1.0.0', '1.1.0', 'exact'), '>=1.1.0');
		});

		test('replaces a wildcard with a caret range', () => {
			assert.strictEqual(to_updated_range('*', '2.0.0', 'exact'), '^2.0.0');
		});
	});

	describe('is_wildcard', () => {
		test('detects wildcard versions', () => {
			assert.strictEqual(is_wildcard('*'), true);
			assert.strictEqual(is_wildcard('^1.0.0'), false);
			assert.strictEqual(is_wildcard('1.0.0'), false);
		});
	});

	describe('strip_version_prefix', () => {
		test('removes caret prefix', () => {
			assert.strictEqual(strip_version_prefix('^1.2.3'), '1.2.3');
		});

		test('removes tilde prefix', () => {
			assert.strictEqual(strip_version_prefix('~1.2.3'), '1.2.3');
		});

		test('removes comparison prefixes', () => {
			assert.strictEqual(strip_version_prefix('>1.2.3'), '1.2.3');
			assert.strictEqual(strip_version_prefix('<1.2.3'), '1.2.3');
			assert.strictEqual(strip_version_prefix('=1.2.3'), '1.2.3');
		});

		test('removes multi-character comparison prefixes', () => {
			assert.strictEqual(strip_version_prefix('>=1.2.3'), '1.2.3');
			assert.strictEqual(strip_version_prefix('<=1.2.3'), '1.2.3');
		});

		test('leaves exact versions unchanged', () => {
			assert.strictEqual(strip_version_prefix('1.2.3'), '1.2.3');
		});
	});

	describe('get_version_prefix', () => {
		test('extracts caret prefix', () => {
			assert.strictEqual(get_version_prefix('^1.2.3'), '^');
		});

		test('extracts tilde prefix', () => {
			assert.strictEqual(get_version_prefix('~1.2.3'), '~');
		});

		test('extracts single-character comparison prefixes', () => {
			assert.strictEqual(get_version_prefix('>1.2.3'), '>');
			assert.strictEqual(get_version_prefix('<1.2.3'), '<');
			assert.strictEqual(get_version_prefix('=1.2.3'), '=');
		});

		test('extracts multi-character comparison prefixes', () => {
			assert.strictEqual(get_version_prefix('>=1.2.3'), '>=');
			assert.strictEqual(get_version_prefix('<=1.2.3'), '<=');
		});

		test('returns empty string for exact versions', () => {
			assert.strictEqual(get_version_prefix('1.2.3'), '');
		});
	});

	describe('normalize_version_for_comparison', () => {
		test('preserves wildcards', () => {
			assert.strictEqual(normalize_version_for_comparison('*'), '*');
		});

		test('handles >= ranges', () => {
			assert.strictEqual(normalize_version_for_comparison('>=1.2.3'), '1.2.3');
		});

		test('strips other prefixes', () => {
			assert.strictEqual(normalize_version_for_comparison('^1.2.3'), '1.2.3');
			assert.strictEqual(normalize_version_for_comparison('~1.2.3'), '1.2.3');
		});

		test('drops a space on either side of any operator', () => {
			for (const operator of ['>=', '<=', '>', '<', '=', '^', '~']) {
				assert.strictEqual(
					normalize_version_for_comparison(`${operator} 1.2.3`),
					'1.2.3',
					operator
				);
				assert.strictEqual(
					normalize_version_for_comparison(` ${operator} 1.2.3`),
					'1.2.3',
					operator
				);
			}
		});

		test('leaves exact versions unchanged', () => {
			assert.strictEqual(normalize_version_for_comparison('1.2.3'), '1.2.3');
		});
	});

	describe('is_exact_pin', () => {
		test('a whole version with no operator is a pin', () => {
			for (const range of ['1.2.3', '0.6.0', ' 1.2.3 ', '1.2.3-beta.1', '1.2.3+build.5']) {
				assert.isTrue(is_exact_pin(range), range);
			}
		});

		test('an operator, a partial version, a wildcard, or a compound range is none', () => {
			const ranges = ['^1.2.3', '~1.2.3', '>=1.2.3', '=1.2.3', '1.x', '1.2', '*', ''];
			for (const range of [...ranges, '1.0.0 || 2.0.0', 'file:../a']) {
				assert.isFalse(is_exact_pin(range), range);
			}
		});
	});

	describe('needs_update', () => {
		test('only moves a range forward', () => {
			assert.strictEqual(needs_update('^0.54.0', '0.55.0'), true);
			assert.strictEqual(needs_update('>=0.56.0', '0.55.0'), false);
			assert.strictEqual(needs_update('^1.10.0', '1.9.0'), false);
		});

		test('only moves a range forward with a space around its operator or version', () => {
			assert.strictEqual(needs_update('^ 2.0.0', '1.0.0'), false);
			assert.strictEqual(needs_update(' ^2.0.0', '1.0.0'), false);
			assert.strictEqual(needs_update('^2.0.0 ', '1.0.0'), false);
			assert.strictEqual(needs_update('^ 1.0.0', '1.0.0'), false);
			assert.strictEqual(needs_update('^ 1.0.0', '2.0.0'), true);
		});

		test('never moves a protocol range', () => {
			assert.strictEqual(needs_update('file:../lib', '1.0.0'), false);
		});

		test('never moves an exact pin, forward or back', () => {
			assert.strictEqual(needs_update('1.0.0', '1.1.0'), false);
			assert.strictEqual(needs_update('1.0.0', '2.0.0'), false);
			assert.strictEqual(needs_update('2.0.0', '1.0.0'), false);
			assert.strictEqual(needs_update('1.0.0-beta.1', '1.0.0'), false);
			// a partial version is no pin
			assert.strictEqual(needs_update('1.x', '1.1.0'), true);
			assert.strictEqual(needs_update('workspace:*', '1.0.0'), false);
			assert.strictEqual(needs_update('npm:other@^1.0.0', '2.0.0'), false);
		});

		test('always updates wildcards', () => {
			assert.strictEqual(needs_update('*', '1.0.0'), true);
			assert.strictEqual(needs_update('*', '2.0.0'), true);
		});

		test('updates when normalized versions differ', () => {
			assert.strictEqual(needs_update('^1.0.0', '1.1.0'), true);
			assert.strictEqual(needs_update('~1.0.0', '1.0.1'), true);
		});

		test('does not update when normalized versions are same', () => {
			assert.strictEqual(needs_update('^1.0.0', '1.0.0'), false);
			assert.strictEqual(needs_update('~1.2.3', '1.2.3'), false);
		});

		test('handles different prefixes with same version', () => {
			assert.strictEqual(needs_update('^1.0.0', '~1.0.0'), false); // normalized to same
		});
	});

	describe('get_update_prefix', () => {
		test('uses caret for wildcard replacements', () => {
			assert.strictEqual(get_update_prefix('*', '^'), '^');
			assert.strictEqual(get_update_prefix('*', '~'), '^'); // always caret for wildcards
			assert.strictEqual(get_update_prefix('*', '>='), '^'); // always caret for wildcards
		});

		test('preserves existing prefix', () => {
			assert.strictEqual(get_update_prefix('^1.0.0'), '^');
			assert.strictEqual(get_update_prefix('~1.0.0'), '~');
		});

		test('preserves >= prefix', () => {
			assert.strictEqual(get_update_prefix('>=1.0.0'), '>=');
			assert.strictEqual(get_update_prefix('>=0.38.0'), '>=');
		});

		test('preserves other comparison prefixes', () => {
			assert.strictEqual(get_update_prefix('<=1.0.0'), '<=');
			assert.strictEqual(get_update_prefix('>1.0.0'), '>');
			assert.strictEqual(get_update_prefix('<1.0.0'), '<');
		});

		test('uses default strategy when no prefix', () => {
			assert.strictEqual(get_update_prefix('1.0.0'), '^'); // default is caret
			assert.strictEqual(get_update_prefix('1.0.0', '~'), '~');
			assert.strictEqual(get_update_prefix('1.0.0', ''), '');
			assert.strictEqual(get_update_prefix('1.0.0', '>='), '>=');
		});
	});

	describe('is_breaking_change', () => {
		describe('pre-1.0 versions (0.x.x)', () => {
			test('treats minor bumps as breaking', () => {
				assert.strictEqual(is_breaking_change('0.1.0', 'minor'), true);
				assert.strictEqual(is_breaking_change('0.5.10', 'minor'), true);
			});

			test('treats major bumps as breaking', () => {
				assert.strictEqual(is_breaking_change('0.1.0', 'major'), true);
				assert.strictEqual(is_breaking_change('0.5.10', 'major'), true);
			});

			test('does not treat patch bumps as breaking', () => {
				assert.strictEqual(is_breaking_change('0.1.0', 'patch'), false);
				assert.strictEqual(is_breaking_change('0.5.10', 'patch'), false);
			});
		});

		describe('1.0+ versions', () => {
			test('treats only major bumps as breaking', () => {
				assert.strictEqual(is_breaking_change('1.0.0', 'major'), true);
				assert.strictEqual(is_breaking_change('2.5.10', 'major'), true);
			});

			test('does not treat minor bumps as breaking', () => {
				assert.strictEqual(is_breaking_change('1.0.0', 'minor'), false);
				assert.strictEqual(is_breaking_change('2.5.10', 'minor'), false);
			});

			test('does not treat patch bumps as breaking', () => {
				assert.strictEqual(is_breaking_change('1.0.0', 'patch'), false);
				assert.strictEqual(is_breaking_change('2.5.10', 'patch'), false);
			});
		});
	});

	describe('detect_bump_type', () => {
		test('detects major bumps', () => {
			assert.strictEqual(detect_bump_type('1.2.3', '2.0.0'), 'major');
			assert.strictEqual(detect_bump_type('0.5.0', '1.0.0'), 'major');
		});

		test('detects minor bumps', () => {
			assert.strictEqual(detect_bump_type('1.2.3', '1.3.0'), 'minor');
			assert.strictEqual(detect_bump_type('0.5.0', '0.6.0'), 'minor');
		});

		test('detects patch bumps', () => {
			assert.strictEqual(detect_bump_type('1.2.3', '1.2.4'), 'patch');
			assert.strictEqual(detect_bump_type('0.5.0', '0.5.1'), 'patch');
		});

		test('handles complex version changes', () => {
			// Major takes precedence even with other changes
			assert.strictEqual(detect_bump_type('1.2.3', '2.5.10'), 'major');
			// Minor takes precedence over patch
			assert.strictEqual(detect_bump_type('1.2.3', '1.5.0'), 'minor');
		});
	});

	describe('required_bump_for_dependency_update', () => {
		// the single source of truth for the dependency-driven bump rule, shared by the
		// publishing plan and the auto-changeset generator — if these two diverge,
		// wetrun fail-loud-on-drift would false-positive on auto-changeset packages
		test('pre-1.0: breaking dependency forces a minor bump', () => {
			assert.strictEqual(required_bump_for_dependency_update('0.5.0', true), 'minor');
			assert.strictEqual(required_bump_for_dependency_update('0.0.1', true), 'minor');
		});

		test('pre-1.0: non-breaking dependency is a patch', () => {
			assert.strictEqual(required_bump_for_dependency_update('0.5.0', false), 'patch');
		});

		test('1.0+: breaking dependency forces a major bump', () => {
			assert.strictEqual(required_bump_for_dependency_update('1.0.0', true), 'major');
			assert.strictEqual(required_bump_for_dependency_update('2.5.10', true), 'major');
		});

		test('1.0+: non-breaking dependency is a patch', () => {
			assert.strictEqual(required_bump_for_dependency_update('1.0.0', false), 'patch');
			assert.strictEqual(required_bump_for_dependency_update('2.5.10', false), 'patch');
		});
	});
});

describe('compare_versions', () => {
	test('orders x.y.z numerically, null otherwise', () => {
		assert.ok(compare_versions('0.9.0', '0.10.0')! < 0);
		assert.ok(compare_versions('1.0.0', '0.99.99')! > 0);
		assert.strictEqual(compare_versions('1.2.3', '1.2.3'), 0);
		assert.strictEqual(compare_versions('1.0.0-next.1', '1.0.0'), null);
	});
});

describe('to_range_update_bump', () => {
	test('measures from the range base, prefix stripped', () => {
		assert.deepEqual(to_range_update_bump('^0.54.0', '0.55.1'), {
			bump_type: 'minor',
			breaking: true
		});
		assert.deepEqual(to_range_update_bump('>=0.55.0', '0.55.1'), {
			bump_type: 'patch',
			breaking: false
		});
		assert.deepEqual(to_range_update_bump('^1.2.0', '1.3.0'), {
			bump_type: 'minor',
			breaking: false
		});
		assert.deepEqual(to_range_update_bump('^1.2.0', '2.0.0'), {
			bump_type: 'major',
			breaking: true
		});
	});

	test('measures from the base of a range with a space after its operator', () => {
		assert.deepEqual(to_range_update_bump('^ 1.0.0', '2.0.0'), {
			bump_type: 'major',
			breaking: true
		});
	});

	test('null without an x.y.z base', () => {
		assert.strictEqual(to_range_update_bump('*', '1.0.0'), null);
		assert.strictEqual(to_range_update_bump('^1.0.0 || ^2.0.0', '2.1.0'), null);
	});
});
