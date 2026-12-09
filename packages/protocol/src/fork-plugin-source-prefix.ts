/**
 * Install references use this prefix because `host/owner/slug` addresses the host root and would
 * miss the `/paseo-plugins` path on the project site. It lives apart from the schemas so the thin
 * client does not pull zod just to read it.
 */
export const FORK_SOURCE_PREFIX = "fork:";
