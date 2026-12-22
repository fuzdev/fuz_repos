/**
 * The gitops tasks' defaults, named `GITOPS_{NAME}_DEFAULT`.
 *
 * @module
 */

/** How many repos are processed at once by default. */
export const GITOPS_CONCURRENCY_DEFAULT = 5;

/**
 * How long `gitops_release --wait` waits by default for published versions to show on the
 * registry, in milliseconds. npm's CDN is eventually consistent, so one can take minutes.
 */
export const GITOPS_NPM_WAIT_TIMEOUT_DEFAULT = 600_000; // 10 minutes
