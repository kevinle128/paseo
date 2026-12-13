// Ported from t3code (MIT), apps/server/src/workspace/WorkspaceFileSystem.ts @ 5769aab5. See ../LICENSE.t3code

/**
 * t3code reads at most this many bytes of a workspace text file, so its Mermaid preview never
 * shows more. The Preview keeps the same limit; Source keeps the whole text.
 */
export const MERMAID_PREVIEW_MAX_BYTES = 1024 * 1024;

/** The text a Mermaid preview renders. */
export type MermaidPreviewText =
  | { readonly text: string; readonly truncated: false }
  | {
      /** The first MERMAID_PREVIEW_MAX_BYTES of the whole text as UTF-8. */
      readonly text: string;
      readonly truncated: true;
      /** UTF-8 length of the whole text. */
      readonly byteLength: number;
    };

/**
 * Cuts a text to its first MERMAID_PREVIEW_MAX_BYTES as UTF-8. A character that the cut splits is
 * dropped, as t3code's streaming decode does. `byteLength` is the length of the decoded text: the
 * app's decode strips a leading BOM, so for a file with a BOM it is 3 bytes below the file size.
 */
export function limitMermaidPreviewText(text: string): MermaidPreviewText {
  // A UTF-16 code unit takes at most 3 bytes in UTF-8, so a shorter text cannot pass the limit and
  // needs no encode.
  if (text.length * 3 <= MERMAID_PREVIEW_MAX_BYTES) return { text, truncated: false };
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= MERMAID_PREVIEW_MAX_BYTES) return { text, truncated: false };
  return {
    // The text came from a successful UTF-8 read, so the decode needs no `fatal`.
    text: new TextDecoder("utf-8").decode(bytes.subarray(0, MERMAID_PREVIEW_MAX_BYTES), {
      stream: true,
    }),
    truncated: true,
    byteLength: bytes.length,
  };
}
