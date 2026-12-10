/**
 * Modes that let an internal recap run answer without acting, by provider. A provider that is not
 * listed has no mode known to be safe, so it never writes recaps. Antigravity has no read-only
 * mode, and its plugin runs with auto-approve when no mode is given, so `default` (ask for every
 * action, which an internal run never answers) is the safe choice. Codex `read-only` is accepted
 * only on the direct create path that internal runs use.
 */
export const SESSION_RECAP_SAFE_MODES: Readonly<Record<string, string>> = {
  claude: "plan",
  codex: "read-only",
  antigravity: "default",
};

export function isSessionRecapProviderSupported(provider: string): boolean {
  return Object.hasOwn(SESSION_RECAP_SAFE_MODES, provider);
}
