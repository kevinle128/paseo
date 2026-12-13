// Ported from t3code (MIT), apps/web/src/components/files/MermaidViewer.tsx @ 5769aab5. See ../LICENSE.t3code

/**
 * Mermaid lays out DOM before it sanitises its SVG, so a standalone file is refused before layout
 * when it holds resource or config syntax: config directives, front matter, any tag, resource
 * URLs and URL schemes. Node metadata is YAML, whose escaped or aliased keys a regex cannot check,
 * so any `@{` is refused.
 *
 * Front matter is matched with `^[ \t]*---`, not t3code's `^\s*---`: the two match the same
 * files, but `\s` also matches newlines, so a long run of blank lines takes quadratic time.
 */
const REFUSED_MERMAID_SYNTAX =
  /%%\s*\{|^[ \t]*---|<\/?[A-Za-z]|<[!?]|@\s*\{|\b(?:img|image)\s*:|url\s*\(|@import|(?:https?|data|blob|file):/im;

/** Whether a standalone Mermaid file uses syntax that can start a request or carry markup. */
export function isRefusedMermaidFile(text: string): boolean {
  return REFUSED_MERMAID_SYNTAX.test(text);
}
