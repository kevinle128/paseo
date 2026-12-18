import type { GetDirectorySuggestions } from "@/assistant-file-links/resolver";

/**
 * The workspace-relative path of the file that ends with `query`, or null when none does. This is
 * the same suffix lookup a bare file name in an agent message goes through.
 */
export async function findWorkspaceFileByName(input: {
  getDirectorySuggestions: GetDirectorySuggestions;
  cwd: string;
  query: string;
}): Promise<string | null> {
  try {
    const result = await input.getDirectorySuggestions({
      query: input.query,
      cwd: input.cwd,
      includeFiles: true,
      includeDirectories: false,
      matchMode: "suffix",
      limit: 1,
    });
    if (result.error) return null;
    return result.entries.find((entry) => entry.kind === "file")?.path ?? null;
  } catch {
    // The daemon refusing the lookup and the file not existing look the same to the user.
    return null;
  }
}
