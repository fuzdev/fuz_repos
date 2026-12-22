/**
 * The identity fields of a Rust repo's `Cargo.toml`. The dashboard shows `version` and
 * `description`, and takes the name and URL from the registry. Everything is optional: a workspace
 * root may have no `name`, and any field may be absent or inherited.
 */
export interface CargoMetadata {
	name?: string;
	version?: string;
	description?: string;
	repository?: string;
}

/** The `Cargo.toml` tables that carry package identity (single-crate vs workspace root). */
const CARGO_METADATA_SECTIONS: ReadonlySet<string> = new Set(['package', 'workspace.package']);
const CARGO_METADATA_KEYS = ['name', 'version', 'description', 'repository'] as const;
type CargoMetadataKey = (typeof CARGO_METADATA_KEYS)[number];

/**
 * Extracts `name`/`version`/`description`/`repository` from the `[package]` and
 * `[workspace.package]` tables of a `Cargo.toml`.
 *
 * Deliberately not a full TOML parser: it scans for one-line `key = "value"` entries in those two
 * tables. Any other value is ignored, an inherited one (`version.workspace = true`) included. The
 * first value for a key wins, whichever table comes first in the file.
 *
 * Escapes aren't decoded: a value ends at its first quote, escaped or not, and a multi-line string
 * reads as empty.
 */
export const cargo_toml_parse = (contents: string): CargoMetadata => {
	const metadata: CargoMetadata = {};
	let in_metadata_section = false;
	for (const raw_line of contents.split('\n')) {
		const line = raw_line.trim();
		if (line === '' || line.startsWith('#')) continue;
		// Section header — only `[package]`/`[workspace.package]` arm value capture.
		if (line.startsWith('[')) {
			const end = line.indexOf(']');
			in_metadata_section = end !== -1 && CARGO_METADATA_SECTIONS.has(line.slice(1, end).trim());
			continue;
		}
		if (!in_metadata_section) continue;
		const eq = line.indexOf('=');
		if (eq === -1) continue;
		const key = line.slice(0, eq).trim();
		if (!CARGO_METADATA_KEYS.includes(key as CargoMetadataKey)) continue;
		if (metadata[key as CargoMetadataKey] !== undefined) continue; // first value wins
		const value = cargo_toml_string_value(line.slice(eq + 1).trim());
		if (value !== null) metadata[key as CargoMetadataKey] = value;
	}
	return metadata;
};

/**
 * Reads a simple single- or double-quoted TOML string, ignoring any trailing
 * inline comment. Returns `null` for non-string values (inline tables, arrays,
 * booleans, numbers), which the caller skips.
 */
const cargo_toml_string_value = (raw: string): string | null => {
	const quote = raw[0];
	if (quote !== '"' && quote !== "'") return null;
	const end = raw.indexOf(quote, 1);
	if (end === -1) return null;
	return raw.slice(1, end);
};
