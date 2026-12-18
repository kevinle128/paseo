import { ASSISTANT_FILE_EXTENSIONS } from "@/assistant-file-links/extensions";
import { normalizeBrowserUrl } from "@/desktop/browser/store/state";

export type LauncherSearchIntent = { kind: "url"; url: string } | { kind: "file"; query: string };

const SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;
const HOST_WITH_OPTIONAL_PORT = /^((?:[a-z\d-]+\.)*[a-z\d-]+)(?::(\d+))?(?:[/?#].*)?$/i;
const HOST_PORT = /^(?:[a-z\d-]+\.)*[a-z\d-]+:\d+(?:[/?#]|$)/i;
const IPV4_LABEL = /^\d{1,3}$/;
const ALPHABETIC_TLD = /^[a-z]{2,}$/i;

function looksLikeUrl(value: string): boolean {
  if (SCHEME.test(value)) return true;
  const match = HOST_WITH_OPTIONAL_PORT.exec(value);
  if (!match) return false;
  const [, host, port] = match;
  const labels = host.split(".");
  if (host.toLowerCase() === "localhost") return true;
  if (labels.length === 1) return port !== undefined;
  if (labels.every((label) => IPV4_LABEL.test(label))) return true;
  const topLevel = labels[labels.length - 1];
  // A dotted name that ends in a source-file extension (README.md, index.ts) is a file.
  return ALPHABETIC_TLD.test(topLevel) && !ASSISTANT_FILE_EXTENSIONS.has(topLevel.toLowerCase());
}

/**
 * What the launcher search box means by what was typed: a web address when the browser can open
 * one, otherwise a file name to look up in the workspace.
 */
export function classifyLauncherSearch(
  raw: string,
  options: { browserAvailable: boolean },
): LauncherSearchIntent | null {
  const value = raw.trim();
  if (!value) return null;
  if (options.browserAvailable && !/\s/.test(value) && looksLikeUrl(value)) {
    // normalizeBrowserUrl reads `devbox:8080` or `dev.example.com:8080` as a scheme, so a bare host with a port gets http here.
    const url = HOST_PORT.test(value) ? `http://${value}` : normalizeBrowserUrl(value);
    return { kind: "url", url };
  }
  return { kind: "file", query: value };
}
