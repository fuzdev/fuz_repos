import type { Task } from '@fuzdev/gro';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';
import * as s from '@fuzdev/fuz_schema/schema.ts';
import { meta } from '@fuzdev/fuz_schema/meta.ts';
import { st } from '@fuzdev/fuz_util/print.ts';
import type { Logger } from '@fuzdev/fuz_util/log.ts';

import {
	get_registry_ready,
	refuse_gitops_config,
	log_readiness_block,
	type GitopsTaskDeps,
	type LoadRegistryReposOptions
} from './gitops_task_helpers.ts';
import { analyze_repos } from './graph_validation.ts';
import type { LocalRepo } from './local_repo.ts';
import type { ChangesetOperations } from './operations.ts';
import type { DependencyAnalysis } from './dependency_graph.ts';
import { generate_publishing_plan } from './publishing_plan.ts';
import { log_publishing_plan } from './publishing_plan_logging.ts';
import { log_dependency_analysis } from './log_helpers.ts';
import { create_changeset_operations, create_repos_operations } from './operations_defaults.ts';
import { reconcile_ci, repo_has_workflows } from './ci_reconcile.ts';

export const GitopsValidateTaskArgs = s.object({
	registry: s.optional(
		meta(s.string, {
			description:
				'path to the repos.toml registry, when `repos` would not find it walking up from the cwd'
		})
	),
	verbose: s.with_default(meta(s.boolean, { description: 'show additional details' }), false)
});
export type GitopsValidateTaskArgs = s.Infer<typeof GitopsValidateTaskArgs>;

/**
 * Makes the task that runs the read-only checks over the repos: the dependency analysis, the
 * publishing plan, and each repo's declared `ci` against its workflow files. The task runs
 * them all, then fails if any found an error. Warnings don't fail it.
 */
export const create_gitops_validate_task = (
	get_deps: () => GitopsTaskDeps
): Task<GitopsValidateTaskArgs> => ({
	summary:
		"validate the registry's repos by running all read-only commands and checking for issues",
	Args: GitopsValidateTaskArgs,
	run: async ({ task_args, log }) => {
		const deps = get_deps();
		refuse_gitops_config(deps, 'gitops_validate');
		const { fs_paths, repos } = deps;
		const repos_ops = create_repos_operations(repos);
		await run_gitops_validate(task_args, log, {
			load_repos: (options) => get_registry_ready({ repos_ops, fs_paths }, options),
			changeset_ops: create_changeset_operations(fs_paths),
			fs_paths
		});
	}
});

/**
 * The side effects `run_gitops_validate` reaches through, injectable for tests.
 *
 * @nodocs
 */
export interface GitopsValidateDeps {
	/** Loads the registry's repos as they sit (`get_registry_ready`). */
	load_repos: (options: LoadRegistryReposOptions) => Promise<{ local_repos: Array<LocalRepo> }>;
	changeset_ops: ChangesetOperations;
	/** Finds the repos' workflow files. */
	fs_paths: Pick<FsPaths, 'open_dir_path'>;
}

/**
 * The body of `create_gitops_validate_task`.
 *
 * @throws Error when a check finds an error
 * @nodocs
 */
export const run_gitops_validate = async (
	args: GitopsValidateTaskArgs,
	log: Logger,
	deps: GitopsValidateDeps
): Promise<void> => {
	const { load_repos, changeset_ops, fs_paths } = deps;
	const { registry, verbose } = args;

	log.info(st('cyan', 'Running Gitops Validation Suite'));
	log.info(st('dim', 'This runs all read-only commands and checks for consistency.'));

	const results: Array<{
		command: string;
		success: boolean;
		warnings: number;
		errors: number;
		duration: number;
		warning_details?: Array<string>;
		info_details?: Array<string>;
		analysis?: DependencyAnalysis;
	}> = [];

	const start_time = Date.now();

	// Load repos once (shared by all commands), as they sit, and say which aren't at rest
	log.info(st('dim', 'Loading repositories...'));
	const { local_repos } = await load_repos({ registry, log });
	log.info(st('dim', `   Found ${local_repos.length} local repos`));
	log_readiness_block(local_repos, log);

	// 1. Run gitops_analyze
	log.info(st('yellow', 'Running gitops_analyze...'));
	const analyze_start = Date.now();
	try {
		// Build dependency graph and analyze cycles/wildcards (tolerating cycles)
		const { analysis } = analyze_repos(local_repos);

		const analyze_duration = Date.now() - analyze_start;

		// Collect warnings, info, and errors
		const warning_details: Array<string> = [];
		const info_details: Array<string> = [];
		if (analysis.wildcard_deps.length > 0) {
			warning_details.push('wildcard dependencies');
		}
		if (analysis.dev_cycles.length > 0) {
			info_details.push('dev circular dependencies');
		}
		const warnings = warning_details.length;
		const errors = analysis.production_cycles.length > 0 ? 1 : 0;

		results.push({
			command: 'gitops_analyze',
			success: errors === 0,
			warnings,
			errors,
			duration: analyze_duration,
			warning_details,
			info_details,
			analysis
		});

		log.info(st('green', `  ✓ gitops_analyze completed in ${analyze_duration}ms`));

		// Print detailed analysis
		log_dependency_analysis(analysis, log, '  ');

		if (errors > 0) {
			log.error(st('red', `  ❌ Found ${errors} error(s)`));
		}
	} catch (error) {
		const analyze_duration = Date.now() - analyze_start;
		results.push({
			command: 'gitops_analyze',
			success: false,
			warnings: 0,
			errors: 1,
			duration: analyze_duration
		});
		log.error(st('red', `  ✗ gitops_analyze failed: ${error}`));
	}

	// 2. Run gitops_plan
	log.info(st('yellow', 'Running gitops_plan...'));
	const plan_start = Date.now();
	try {
		const plan = await generate_publishing_plan(local_repos, { verbose, ops: changeset_ops });
		const plan_duration = Date.now() - plan_start;

		const warnings = plan.warnings.length;
		const errors = plan.errors.length;

		results.push({
			command: 'gitops_plan',
			success: errors === 0,
			warnings,
			errors,
			duration: plan_duration
		});

		log.info(st('green', `  ✓ gitops_plan completed in ${plan_duration}ms`));
		if (verbose) {
			log_publishing_plan(plan, log, { verbose });
		}
		if (warnings > 0) {
			log.warn(st('yellow', `  ⚠️  Found ${warnings} warning(s)`));
		}
		if (errors > 0) {
			log.error(st('red', `  ❌ Found ${errors} error(s)`));
		}
	} catch (error) {
		const plan_duration = Date.now() - plan_start;
		results.push({
			command: 'gitops_plan',
			success: false,
			warnings: 0,
			errors: 1,
			duration: plan_duration
		});
		log.error(st('red', `  ✗ gitops_plan failed: ${error}`));
	}

	// 3. Reconcile each repo's registry-declared `ci` against actual workflow files on disk.
	log.info(st('yellow', 'Running ci_reconcile...'));
	const ci_start = Date.now();
	try {
		const ci_drift = reconcile_ci(
			await Promise.all(
				local_repos.map(async (r) => ({
					repo_url: r.entry.url,
					ci: r.entry.ci,
					has_workflows: await repo_has_workflows(fs_paths, r.repo_dir),
					archived: r.entry.archived
				}))
			)
		);
		const ci_duration = Date.now() - ci_start;
		const drift_details = ci_drift.map((d) =>
			d.kind === 'missing_ci'
				? `${d.repo_url}: ci=true but no workflow files`
				: `${d.repo_url}: ci=false but workflow files present`
		);
		results.push({
			command: 'ci_reconcile',
			success: ci_drift.length === 0,
			warnings: 0,
			errors: ci_drift.length,
			duration: ci_duration
		});
		if (ci_drift.length === 0) {
			log.info(st('green', `  ✓ ci_reconcile completed in ${ci_duration}ms`));
		} else {
			log.error(st('red', `  ❌ ci_reconcile found ${ci_drift.length} drift(s)`));
			for (const detail of drift_details) {
				log.error(st('red', `    - ${detail}`));
			}
		}
	} catch (error) {
		const ci_duration = Date.now() - ci_start;
		results.push({
			command: 'ci_reconcile',
			success: false,
			warnings: 0,
			errors: 1,
			duration: ci_duration
		});
		log.error(st('red', `  ✗ ci_reconcile failed: ${error}`));
	}

	// Summary
	const total_duration = Date.now() - start_time;
	const all_success = results.every((r) => r.success);
	const total_warnings = results.reduce((sum, r) => sum + r.warnings, 0);
	const total_errors = results.reduce((sum, r) => sum + r.errors, 0);

	log.info(st('cyan', 'Validation Summary'));
	log.info(`  Total duration: ${(total_duration / 1000).toFixed(1)}s`);
	log.info(`  Commands run: ${results.length}`);
	log.info(`  Commands succeeded: ${results.filter((r) => r.success).length}`);
	log.info(`  Commands failed: ${results.filter((r) => !r.success).length}`);
	log.info(`  Total warnings: ${total_warnings}`);
	log.info(`  Total errors: ${total_errors}`);

	// Individual command results
	log.info(st('cyan', 'Command Results:'));
	for (const result of results) {
		const status_icon = result.success ? '✓' : '✗';
		const status_color = result.success ? 'green' : 'red';
		const duration = (result.duration / 1000).toFixed(1);

		log.info(st(status_color, `  ${status_icon} ${result.command} (${duration}s)`));
		if (result.warnings > 0) {
			const details = result.warning_details?.length
				? ` (${result.warning_details.join(', ')})`
				: '';
			log.info(st('yellow', `    ⚠️  ${result.warnings} warning(s)${details}`));
		}
		if (result.info_details && result.info_details.length > 0) {
			log.info(st('dim', `    ℹ️  ${result.info_details.join(', ')}`));
		}
		if (result.errors > 0) {
			log.info(st('red', `    ❌ ${result.errors} error(s)`));
		}
	}

	// Final verdict
	log.info('');
	if (all_success && total_errors === 0) {
		log.info(st('green', '✓ All validation checks passed'));
		if (total_warnings > 0) {
			log.warn(st('yellow', `⚠️  Note: ${total_warnings} warning(s) found - review output above.`));
		}
	} else {
		log.error(st('red', '❌ Validation failed - review the errors above.'));
		throw new Error('Validation failed');
	}
};
