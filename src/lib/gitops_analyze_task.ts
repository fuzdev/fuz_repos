import type { Task } from '@fuzdev/gro';
import type { FsPaths } from '@fuzdev/gro/fs_paths.ts';
import * as s from '@fuzdev/fuz_schema/schema.ts';
import { meta } from '@fuzdev/fuz_schema/meta.ts';
import { st } from '@fuzdev/fuz_util/print.ts';
import type { Logger } from '@fuzdev/fuz_util/log.ts';

import {
	get_gitops_ready,
	log_readiness_block,
	type GitopsTaskDeps,
	type LoadGitopsReposOptions
} from './gitops_task_helpers.ts';
import type { DependencyAnalysis, DependencyGraph } from './dependency_graph.ts';
import { repo_is_npm, type LocalRepo } from './local_repo.ts';
import { analyze_repos } from './graph_validation.ts';
import { create_repos_operations } from './operations_defaults.ts';
import {
	format_wildcard_dependencies,
	format_dev_cycles,
	format_production_cycles
} from './log_helpers.ts';
import {
	format_and_output,
	output_is_machine,
	route_human_output,
	type OutputFormatters
} from './output_helpers.ts';

/** The args of the task made by `create_gitops_analyze_task`. */
export const GitopsAnalyzeTaskArgs = s.object({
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
	outfile: s.optional(meta(s.string, { description: 'write output to file instead of logging' }))
});
export type GitopsAnalyzeTaskArgs = s.Infer<typeof GitopsAnalyzeTaskArgs>;

/**
 * Makes the task that outputs the repos' dependency levels, cycles, and wildcards.
 *
 * @param get_deps - opens the task's handles, called when it runs, so its help needs none
 */
export const create_gitops_analyze_task = (
	get_deps: () => GitopsTaskDeps
): Task<GitopsAnalyzeTaskArgs> => ({
	summary: 'analyze dependency structure and relationships across repos',
	Args: GitopsAnalyzeTaskArgs,
	run: async ({ task_args, log }) => {
		const { config, fs_paths, repos } = get_deps();
		const repos_ops = create_repos_operations(repos);
		await run_gitops_analyze(task_args, log, {
			load_repos: (options) => get_gitops_ready({ repos_ops, fs_paths }, { ...options, config }),
			fs_paths
		});
	}
});

/**
 * The side effects `run_gitops_analyze` reaches through, injectable for tests.
 *
 * @nodocs
 */
export interface GitopsAnalyzeDeps {
	/** Loads the configured repos as they sit (`get_gitops_ready`). */
	load_repos: (options: LoadGitopsReposOptions) => Promise<{ local_repos: Array<LocalRepo> }>;
	/** Opens `--outfile`. */
	fs_paths: Pick<FsPaths, 'open_path'>;
}

/**
 * The body of `create_gitops_analyze_task`: loads the repos as they sit,
 * logs the readiness block, and outputs the dependency analysis. Under
 * `--format json` or `markdown` without `--outfile`, the log goes to stderr
 * and stdout carries the document alone (`route_human_output`).
 *
 * @nodocs
 */
export const run_gitops_analyze = async (
	args: GitopsAnalyzeTaskArgs,
	log: Logger,
	deps: GitopsAnalyzeDeps
): Promise<void> => {
	const { load_repos, fs_paths } = deps;
	const { registry, format, outfile } = args;
	const write_stdout = route_human_output(log, output_is_machine(format, outfile));

	// Read the working trees as they sit, and say which aren't at rest
	const { local_repos } = await load_repos({ registry, log });
	log_readiness_block(local_repos, log);

	// Only npm packages form the dependency graph; note any non-npm repos (e.g. cargo)
	// that are excluded so the omission isn't silent.
	const non_npm_repos = local_repos.filter((r) => !repo_is_npm(r));
	if (non_npm_repos.length > 0) {
		log.info(
			st(
				'dim',
				`excluding ${non_npm_repos.length} non-npm repo(s) from analysis (dashboard-only): ` +
					non_npm_repos.map((r) => r.package_json.name).join(', ')
			)
		);
	}

	// Build the dependency graph and analyze cycles/wildcards (tolerating cycles)
	const { graph, analysis, levels } = analyze_repos(local_repos);

	// Format and output using output_helpers
	const data = {
		graph,
		analysis,
		levels
	};

	await format_and_output(fs_paths, data, create_formatters(), {
		format,
		outfile,
		log,
		write_stdout
	});
};

// Data type for analysis output
interface AnalysisData {
	graph: DependencyGraph;
	analysis: DependencyAnalysis;
	/** The packages grouped by prod/peer dependency depth, or `null` under a production cycle. */
	levels: Array<Array<string>> | null;
}

// Create formatters for output_helpers
const create_formatters = (): OutputFormatters<AnalysisData> => ({
	json: (data) => format_json(data.graph, data.analysis, data.levels),
	markdown: (data) => format_markdown(data.graph, data.analysis, data.levels),
	stdout: (data, log) => format_stdout(data.graph, data.analysis, data.levels, log)
});

// Helper to calculate common statistics
const calculate_stats = (graph: DependencyGraph) => {
	const total_deps = Array.from(graph.nodes.values()).reduce(
		(sum, node) => sum + node.dependencies.size,
		0
	);
	const internal_deps = Array.from(graph.nodes.values()).reduce(
		(sum, node) =>
			sum + Array.from(node.dependencies.keys()).filter((name) => graph.nodes.has(name)).length,
		0
	);
	return { total_deps, internal_deps };
};

const format_json = (
	graph: DependencyGraph,
	analysis: DependencyAnalysis,
	levels: Array<Array<string>> | null
): string => {
	const output = {
		graph: graph.toJSON(),
		analysis,
		levels
	};
	return JSON.stringify(output, null, 2);
};

const format_markdown = (
	graph: DependencyGraph,
	analysis: DependencyAnalysis,
	levels: Array<Array<string>> | null
): Array<string> => {
	const lines: Array<string> = ['# Dependency Analysis'];

	// Summary stats
	const { total_deps, internal_deps } = calculate_stats(graph);

	lines.push('', '## Summary', '');
	lines.push(`- **Total packages**: ${graph.nodes.size}`);
	lines.push(`- **Total dependencies**: ${total_deps}`);
	lines.push(`- **Internal dependencies**: ${internal_deps}`);
	lines.push(`- **Wildcard dependencies**: ${analysis.wildcard_deps.length}`);
	lines.push(`- **Production/peer cycles**: ${analysis.production_cycles.length}`);
	lines.push(`- **Dev cycles**: ${analysis.dev_cycles.length}`);

	// Dependency levels
	if (levels) {
		lines.push('', '## Dependency Levels', '');
		lines.push(
			"*Each level depends only on the levels before it, so a level's packages publish together:*"
		);
		lines.push('');
		levels.forEach((level, i) => {
			const names = level.map((name) => {
				const node = graph.get_node(name);
				return node ? `\`${name}\` v${node.version}` : `\`${name}\``;
			});
			lines.push(`${i + 1}. ${names.join(', ')}`);
		});
	}

	// Cycles (show problems first)
	if (analysis.production_cycles.length > 0) {
		lines.push('', '## ❌ Production/Peer Circular Dependencies', '');
		lines.push('> **These block publishing and must be resolved!**');
		lines.push('');
		for (const cycle of analysis.production_cycles) {
			lines.push(`- ${cycle.map((n) => `\`${n}\``).join(' → ')}`);
		}
	}

	if (analysis.dev_cycles.length > 0) {
		lines.push('', '## ⚠️ Dev Circular Dependencies', '');
		lines.push('> These are normal and do not block publishing.');
		lines.push('');
		for (const cycle of analysis.dev_cycles) {
			lines.push(`- ${cycle.map((n) => `\`${n}\``).join(' → ')}`);
		}
	}

	// Wildcard dependencies
	if (analysis.wildcard_deps.length > 0) {
		lines.push('', '## ⚠️ Wildcard Dependencies', '');
		lines.push('| Package | Dependency | Version |');
		lines.push('|---------|------------|---------|');
		for (const { pkg, dep, version } of analysis.wildcard_deps) {
			lines.push(`| \`${pkg}\` | \`${dep}\` | \`${version}\` |`);
		}
	}

	// Dependency graph (simplified)
	lines.push('', '## Internal Dependencies', '');
	for (const node of graph.nodes.values()) {
		const internal_deps = Array.from(node.dependencies.entries()).filter(([name]) =>
			graph.nodes.has(name)
		);
		if (internal_deps.length > 0) {
			lines.push(`- **${node.name}**`);
			for (const [dep_name, spec] of internal_deps) {
				const badge = spec.type === 'peer' ? '(peer)' : spec.type === 'dev' ? '(dev)' : '';
				lines.push(`  - ${dep_name} ${badge}`);
			}
		}
	}

	return lines;
};

const format_stdout = (
	graph: DependencyGraph,
	analysis: DependencyAnalysis,
	levels: Array<Array<string>> | null,
	log: Logger
): void => {
	log.info(st('cyan', `📊 Analyzing ${graph.nodes.size} repositories...`));

	// Dependency levels
	if (levels) {
		log.info(st('yellow', 'Dependency levels (each depends only on the ones above):'));
		levels.forEach((level, i) => {
			const names = level.map((name) => {
				const node = graph.get_node(name);
				return `${name} ${st('dim', `(${node ? node.version : 'unknown'})`)}`;
			});
			log.info(`  ${st('dim', `${i + 1}.`)} ${names.join(', ')}`);
		});
		log.info('');
	}

	// Dependencies summary
	log.info(st('yellow', 'Dependency relationships:'));
	for (const node of graph.nodes.values()) {
		const internal_deps = Array.from(node.dependencies.entries()).filter(([name]) =>
			graph.nodes.has(name)
		);
		if (internal_deps.length > 0) {
			log.info(`  ${st('cyan', node.name)}`);
			for (const [dep_name, spec] of internal_deps) {
				const type_color = spec.type === 'peer' ? 'magenta' : spec.type === 'dev' ? 'dim' : 'white';
				log.info(
					`    ${st(type_color, '→')} ${dep_name} ${st('dim', `(${spec.type}: ${spec.version})`)}`
				);
			}
		}
	}
	log.info('');

	// Dependency analysis
	for (const line of format_wildcard_dependencies(analysis)) {
		log.info(line);
	}
	for (const line of format_production_cycles(analysis)) {
		log.info(line);
	}
	for (const line of format_dev_cycles(analysis)) {
		log.info(line);
	}

	// Success message based on cycle detection
	const has_prod_cycles = analysis.production_cycles.length > 0;
	const has_dev_cycles = analysis.dev_cycles.length > 0;

	if (!has_prod_cycles && !has_dev_cycles) {
		log.info(st('green', '✅ No circular dependencies detected'));
	} else if (!has_prod_cycles) {
		log.info(st('green', '✓ Dependency levels computed successfully (dev deps excluded)'));
	}

	// Summary
	const { total_deps, internal_deps } = calculate_stats(graph);

	log.info('');
	log.info(st('cyan', 'Summary:'));
	log.info(`  Total packages: ${graph.nodes.size}`);
	log.info(`  Total dependencies: ${total_deps}`);
	log.info(`  Internal dependencies: ${internal_deps}`);
	log.info(`  Wildcard dependencies: ${analysis.wildcard_deps.length}`);
	log.info(`  Production/peer circular dependencies: ${analysis.production_cycles.length}`);
	log.info(`  Dev circular dependencies: ${analysis.dev_cycles.length}`);
};
