import type { Task } from '@fuzdev/gro';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';
import type { Logger } from '@fuzdev/fuz_util/log.ts';
import * as s from '@fuzdev/fuz_schema/schema.ts';
import { meta } from '@fuzdev/fuz_schema/meta.ts';
import { st } from '@fuzdev/fuz_util/print.ts';

import {
	get_gitops_ready,
	log_readiness_block,
	type GitopsTaskDeps,
	type LoadGitopsReposOptions
} from './gitops_task_helpers.ts';
import type { LocalRepo } from './local_repo.ts';
import type { ChangesetOperations } from './operations.ts';
import { create_changeset_operations, create_repos_operations } from './operations_defaults.ts';
import {
	generate_publishing_plan,
	version_change_kind,
	type PublishingPlan
} from './publishing_plan.ts';
import {
	format_waves,
	log_publishing_plan,
	to_dependency_type_label,
	type LogPlanOptions
} from './publishing_plan_logging.ts';
import { to_updated_range } from './version_utils.ts';
import {
	format_and_output,
	output_is_machine,
	route_human_output,
	type OutputFormatters
} from './output_helpers.ts';

/** The args of the task made by `create_gitops_plan_task`. */
export const GitopsPlanTaskArgs = s.object({
	registry: s.optional(
		meta(s.string, {
			description:
				'path to the repos.toml registry, when `repos` would not find it walking up from the cwd'
		})
	),
	format: s.with_default(
		meta(s.literals(['stdout', 'json', 'markdown']), { description: 'output format' }),
		'stdout'
	),
	outfile: s.optional(meta(s.string, { description: 'write output to file instead of logging' })),
	verbose: s.with_default(meta(s.boolean, { description: 'show additional details' }), false)
});
export type GitopsPlanTaskArgs = s.Infer<typeof GitopsPlanTaskArgs>;

/**
 * Makes the task that shows what a release would publish, offline: the
 * waves, version changes, dependency updates, and breaking change cascades.
 * It asks no registry, so every current version counts as released;
 * `create_gitops_release_task`'s plans from what the registry shows.
 *
 * @param get_deps - opens the task's handles, called when it runs, so its help needs none
 */
export const create_gitops_plan_task = (
	get_deps: () => GitopsTaskDeps
): Task<GitopsPlanTaskArgs> => ({
	summary: 'generate a publishing plan based on changesets',
	Args: GitopsPlanTaskArgs,
	run: async ({ task_args, log }) => {
		const { config, fs_paths, repos } = get_deps();
		const repos_ops = create_repos_operations(repos);
		await run_gitops_plan(task_args, log, {
			load_repos: (options) => get_gitops_ready({ repos_ops, fs_paths }, { ...options, config }),
			changeset_ops: create_changeset_operations(fs_paths),
			fs_paths
		});
	}
});

/**
 * The side effects `run_gitops_plan` reaches through, injectable for tests.
 *
 * @nodocs
 */
export interface GitopsPlanDeps {
	/** Loads the configured repos as they sit (`get_gitops_ready`). */
	load_repos: (options: LoadGitopsReposOptions) => Promise<{ local_repos: Array<LocalRepo> }>;
	/** Reads each repo's changesets for the plan. */
	changeset_ops: ChangesetOperations;
	/** Opens `--outfile`. */
	fs_paths: Pick<FsPaths, 'open_path'>;
}

/**
 * The body of `create_gitops_plan_task`: loads the repos as they sit,
 * logs the readiness block, generates the plan, and outputs it. Under
 * `--format json` or `markdown` without `--outfile`, the log goes to stderr
 * and stdout carries the document alone (`route_human_output`).
 *
 * @throws {Error} when the plan has errors that would block publishing, after outputting it
 * @nodocs
 */
export const run_gitops_plan = async (
	args: GitopsPlanTaskArgs,
	log: Logger,
	deps: GitopsPlanDeps
): Promise<void> => {
	const { load_repos, changeset_ops, fs_paths } = deps;
	const { registry, format, outfile, verbose } = args;
	const write_stdout = route_human_output(log, output_is_machine(format, outfile));

	log.info(st('cyan', 'Generating multi-repo publishing plan...'));

	// Load local repos as they sit, and say which aren't at rest
	const { local_repos } = await load_repos({ registry, log });
	log_readiness_block(local_repos, log);

	log.info(`  Found ${local_repos.length} local repos`);

	// Generate publishing plan
	const plan = await generate_publishing_plan(local_repos, { log, verbose, ops: changeset_ops });

	// Format and output using output_helpers
	await format_and_output(fs_paths, plan, create_plan_formatters({ verbose }), {
		format,
		outfile,
		log,
		write_stdout
	});

	// Exit with error if there are blocking issues
	if (plan.errors.length > 0) {
		throw new Error('Publishing plan found errors that would block publishing');
	}
};

const create_plan_formatters = (
	options: LogPlanOptions = {}
): OutputFormatters<PublishingPlan> => ({
	json: (plan) => {
		const output = {
			waves: plan.waves,
			version_changes: plan.version_changes,
			dependency_updates: plan.dependency_updates,
			breaking_cascades: Object.fromEntries(plan.breaking_cascades),
			awaiting_registry: plan.awaiting_registry,
			never_published: plan.never_published,
			warnings: plan.warnings,
			info: plan.info,
			no_changes: plan.no_changes,
			errors: plan.errors
		};
		return JSON.stringify(output, null, 2);
	},
	markdown: (plan) => format_plan_as_markdown(plan),
	stdout: (plan, log) => log_publishing_plan(plan, log, options)
});

const format_plan_as_markdown = (plan: PublishingPlan): Array<string> => {
	const lines: Array<string> = [];
	const {
		waves,
		version_changes,
		dependency_updates,
		breaking_cascades,
		warnings,
		info,
		no_changes,
		errors
	} = plan;

	lines.push('# Publishing Plan');
	lines.push('');

	// Errors
	if (errors.length > 0) {
		lines.push('## ❌ Errors');
		lines.push('');
		for (const error of errors) {
			lines.push(`- ${error}`);
		}
		lines.push('');
	}

	// Waves
	if (waves.length > 0) {
		lines.push('## Waves');
		lines.push('');
		lines.push("*Each wave's packages publish together, after the waves before it:*");
		lines.push('');
		lines.push(...format_waves(waves.map((wave) => wave.map((p) => `\`${p}\``))));
		lines.push('');
	}

	// Version changes
	if (version_changes.length > 0) {
		const with_changesets = version_changes.filter((vc) => version_change_kind(vc) === 'explicit');
		const with_escalation = version_changes.filter(
			(vc) => version_change_kind(vc) === 'escalation'
		);
		const with_auto_changesets = version_changes.filter((vc) => version_change_kind(vc) === 'auto');

		if (with_changesets.length > 0) {
			lines.push('## Version Changes (from changesets)');
			lines.push('');
			lines.push('| Package | From | To | Bump | Breaking |');
			lines.push('|---------|------|----|------|----------|');
			for (const change of with_changesets) {
				const breaking = change.breaking ? '💥 Yes' : 'No';
				lines.push(
					`| \`${change.package_name}\` | ${change.from} | ${change.to} | ${change.bump_type} | ${breaking} |`
				);
			}
			lines.push('');
		}

		if (with_escalation.length > 0) {
			lines.push('## Version Changes (bump escalation required)');
			lines.push('');
			lines.push('| Package | From | To | Changesets Bump | Required Bump | Breaking |');
			lines.push('|---------|------|-----|-----------------|---------------|----------|');
			for (const change of with_escalation) {
				const breaking = change.breaking ? '💥 Yes' : 'No';
				lines.push(
					`| \`${change.package_name}\` | ${change.from} | ${change.to} | ${change.existing_bump} | ${change.required_bump} | ${breaking} |`
				);
			}
			lines.push('');
			lines.push(
				'> ⬆️ These packages have changesets, but dependencies require a larger version bump.'
			);
			lines.push('');
		}

		if (with_auto_changesets.length > 0) {
			lines.push('## Version Changes (auto-generated for dependency updates)');
			lines.push('');
			lines.push('| Package | From | To | Bump | Breaking |');
			lines.push('|---------|------|-----|------|----------|');
			for (const change of with_auto_changesets) {
				const breaking = change.breaking ? '💥 Yes' : 'No';
				lines.push(
					`| \`${change.package_name}\` | ${change.from} | ${change.to} | ${change.bump_type} | ${breaking} |`
				);
			}
			lines.push('');
		}
	} else {
		lines.push('## No Packages to Publish');
		lines.push('');
		lines.push('No packages have changesets to publish.');
		lines.push('');
	}

	// Dependency cascades
	if (breaking_cascades.size > 0) {
		lines.push('## Dependency Cascades');
		lines.push('');
		for (const [pkg, affected] of breaking_cascades) {
			lines.push(`- \`${pkg}\` affects: ${affected.map((a) => `\`${a}\``).join(', ')}`);
		}
		lines.push('');
	}

	// Dependency updates - show diff-style
	if (dependency_updates.length > 0) {
		// Group by package
		const updates_by_package: Map<string, typeof dependency_updates> = new Map();
		for (const update of dependency_updates) {
			const updates = updates_by_package.get(update.dependent_package) || [];
			updates.push(update);
			updates_by_package.set(update.dependent_package, updates);
		}

		lines.push('## Dependency Updates');
		lines.push('');
		for (const [pkg, updates] of updates_by_package) {
			const has_version_change = version_changes.some((vc) => vc.package_name === pkg);
			const label = has_version_change ? '' : ' (no republish)';
			lines.push(`### ${pkg}${label}`);
			lines.push('');
			lines.push('```diff');
			for (const update of updates) {
				const type_label = to_dependency_type_label(update.type);
				const next = to_updated_range(update.current_version, update.new_version);
				lines.push(
					`- "${update.updated_dependency}": "${update.current_version}"  # ${type_label}`
				);
				lines.push(`+ "${update.updated_dependency}": "${next}"  # ${type_label}`);
			}
			lines.push('```');
			lines.push('');
		}
	}

	// Warnings (actual issues requiring attention)
	if (warnings.length > 0) {
		lines.push('## ⚠️ Warnings');
		lines.push('');
		lines.push('*Issues that require attention:*');
		lines.push('');
		for (const warning of warnings) {
			lines.push(`- ${warning}`);
		}
		lines.push('');
	}

	// Info (normal status, not warnings)
	if (info.length > 0) {
		lines.push('## ℹ️ Info');
		lines.push('');
		for (const line of info) {
			lines.push(`- ${line}`);
		}
		lines.push('');
	}

	// Packages with nothing to publish (normal status)
	if (no_changes.length > 0) {
		lines.push('## No Changes to Publish');
		lines.push('');
		lines.push('*These packages have no changesets and nothing to publish:*');
		lines.push('');
		for (const pkg of no_changes) {
			lines.push(`- \`${pkg}\``);
		}
		lines.push('');
	}

	// Summary
	const breaking_count = version_changes.filter((vc) => vc.breaking).length;
	lines.push('## Summary');
	lines.push('');
	lines.push(`- **Packages to publish**: ${version_changes.length}`);
	lines.push(`- **Dependency updates**: ${dependency_updates.length}`);
	lines.push(`- **Breaking changes**: ${breaking_count}`);
	lines.push(`- **Warnings**: ${warnings.length}`);
	lines.push(`- **Errors**: ${errors.length}`);

	return lines;
};
